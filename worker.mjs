// CSP script-src (CSP_SCRIPT_SRC wrangler var):
//   unset / anything else -> no script-src of either kind (the default). The
//                            enforced header still carries base-uri,
//                            object-src, frame-src, frame-ancestors and
//                            form-action on every response.
//   "enforce"             -> script-src joins the enforced header, by an
//                            explicit per-site decision.
// The default used to be Content-Security-Policy-Report-Only with no report
// endpoint: it enforced nothing, reported nowhere, and every browser logged a
// console error about it on every page, which the QA tester reported as the
// site's defect (Mashup Creator run_0a7bd2d5-2e9-infra-qa, 2026-11-14).
// Enforcing by default is not safe yet: the sites' ad and analytics tags load
// scripts the allowlist cannot foresee, and a blocked script is a broken tool
// or lost revenue that nothing on the page reports.
// The enforce allowlist comes from dist/__shipsite/csp.json (written by the
// postbuild generate-csp-manifest.mjs): per-route sha256 hashes for inline
// scripts plus the sanctioned external script hosts, with 'wasm-unsafe-eval'
// and blob: for the in-browser tools (WebAssembly decoders, blob-URL workers
// and audio worklets). A missing manifest or an unmapped route fails open: no
// script-src is sent for that response, with a console note so the gap is
// observable.
const cspManifestCache = new WeakMap();
/** Short-lived play URL plus the page cookie TikTok's CDN requires. */
const MEDIA_COOKIE = new Map();

function loadCspManifest(env, requestUrl) {
  let cached = cspManifestCache.get(env.ASSETS);
  if (!cached) {
    cached = env.ASSETS.fetch(new URL("/__shipsite/csp.json", requestUrl))
      .then(async (response) => {
        if (!response.ok) throw new Error(`status_${response.status}`);
        const manifest = await response.json();
        if (!manifest || typeof manifest !== "object" || typeof manifest.routes !== "object" || manifest.routes === null) {
          throw new Error("malformed_manifest");
        }
        return manifest;
      })
      .catch((error) => {
        console.warn(`csp-manifest-unavailable: withholding script-src (fail-open): ${error?.message ?? error}`);
        return null;
      });
    cspManifestCache.set(env.ASSETS, cached);
  }
  return cached;
}

// Request pathname -> manifest route key. Must stay behavior-identical to
// routeKeyForDistPath in scripts/generate-csp-manifest.mjs.
export function cspRouteKey(pathname) {
  let path = pathname;
  if (path.endsWith("/index.html")) path = path.slice(0, -"/index.html".length);
  else if (path.endsWith(".html")) path = path.slice(0, -".html".length);
  while (path.length > 1 && path.endsWith("/")) path = path.slice(0, -1);
  return path === "" ? "/" : path;
}

// huggingface.co answers a model download whose Referer is a *.workers.dev
// page with a 404 and no CORS header, while the same request with no Referer,
// or with a custom-domain or pages.dev Referer, gets its CDN redirect and
// Access-Control-Allow-Origin (measured 2026-11-17). Under
// strict-origin-when-cross-origin every preview's on-device model failed to
// load and the tool fell back silently (Mashup Creator HTDemucs). A page on
// workers.dev (previews, dev Workers, a site with no domain yet) therefore
// sends no Referer off its own origin; a site on its own domain keeps the
// default policy, so ad networks, partners' referral reports and API keys
// restricted by referrer still see where the visitor came from. Must stay
// behavior-identical to referrerPolicyFor in worker.backend.mjs.
export function referrerPolicyFor(requestUrl) {
  let host = "";
  try { host = new URL(requestUrl).hostname.toLowerCase(); } catch { /* unparsable: strictest */ return "same-origin"; }
  return host === "workers.dev" || host.endsWith(".workers.dev") ? "same-origin" : "strict-origin-when-cross-origin";
}

// Search hygiene the asset layer leaves out (claude-seo audit of Beat Maker,
// 2026-11-18). Must stay behavior-identical to the same functions in
// worker.backend.mjs.
// - A visitor or crawler on plain http is sent to https once, permanently.
//   HSTS only works after a first https visit, and http answered 200, so
//   every page also existed at a second, insecure URL. Local hosts
//   (wrangler dev, the local stack) keep http.
export function httpsRedirectFor(requestUrl) {
  let url;
  try { url = new URL(requestUrl); } catch { return null; }
  if (url.protocol !== "http:") return null;
  const host = url.hostname.toLowerCase();
  if (host === "localhost" || host.endsWith(".localhost") || /^[\d.]+$/.test(host) || host.startsWith("[")) return null;
  url.protocol = "https:";
  return url.toString();
}

// - A page or crawler request is moved with 301. Any other method (a
//   webhook or form POST sent to http) gets 308, because a 301 lets the
//   client resend it as a GET without its body.
export function httpsRedirectStatus(method) {
  return method === "GET" || method === "HEAD" ? 301 : 308;
}

// - The asset layer's trailing-slash redirect (/pricing -> /pricing/) is a
//   307, which says "temporary"; the slash URL is the canonical one for
//   good, so the redirect says so (308 keeps the method like 307 does).
export function permanentRedirectStatus(status) {
  return status === 307 ? 308 : status;
}

// - Next's hashed build output (/_next/static/), and the platform files
//   emit-static-assets.mjs names by their hash (/__shipsite/static/), never
//   change under their name, yet they were served max-age=0, so every page
//   view re-checked every script and stylesheet. Hashed files are cached for
//   a year, on a 304 too, since a revalidation answer replaces the cached
//   headers.
export function cacheControlFor(pathname, status) {
  return (status === 200 || status === 304) && (pathname.startsWith("/_next/static/") || pathname.startsWith("/__shipsite/static/")) ? "public, max-age=31536000, immutable" : null;
}

import { authConfig, authLogout, authMe, finishGoogle, sessionFromRequest, startGoogle } from "./backend/google-auth.mjs";
import { accountEntitlements, confirmCheckout, ensureWebhook, payStatus, payWebhook, PLAN_CATALOG, startCheckout, startPortal } from "./backend/waffo-payments.mjs";

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });

function apiWantsJson(request) {
  if (request.method === "POST") return true;
  const accept = request.headers.get("accept") || "";
  const dest = request.headers.get("sec-fetch-dest") || "";
  if (dest === "document") return false;
  if (accept.includes("application/json") && !accept.includes("text/html")) return true;
  if (request.headers.get("x-requested-with")) return true;
  return false;
}

function payErrorHtml(title, detail, backHref = "/pricing/") {
  const esc = (v) => String(v || "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  return new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${esc(title)}</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#12343a;color:#f3efe4;font:16px/1.6 system-ui,sans-serif;padding:24px}main{max-width:34rem;background:#1c464d;border:1px solid #2f5c63;border-radius:14px;padding:24px}h1{margin:0 0 8px;font-size:1.35rem}p{color:#c9d5cf;margin:0 0 16px}a{display:inline-block;background:#e2f26b;color:#142226;text-decoration:none;font-weight:650;padding:10px 18px;border-radius:10px}</style></head><body><main><h1>${esc(title)}</h1><p>${esc(detail)}</p><a href="${esc(backHref)}">Back to pricing</a></main></body></html>`,
    { status: 502, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } },
  );
}

function stampMs(sec) {
  const ms = Math.max(0, Math.round(Number(sec) * 1000));
  const h = Math.floor(ms / 3600000);
  const m = Math.floor((ms % 3600000) / 60000);
  const s = Math.floor((ms % 60000) / 1000);
  const milli = ms % 1000;
  const p = (n, w) => String(n).padStart(w, "0");
  return `${p(h, 2)}:${p(m, 2)}:${p(s, 2)},${p(milli, 3)}`;
}

async function handleCloud(request, env) {
  const key = env.DEEPGRAM_API_KEY;
  if (!key) return json({ error: "deepgram_not_connected" }, 503);
  const form = await request.formData().catch(() => null);
  if (!form) return json({ error: "audio_required" }, 400);
  const audio = form.get("audio");
  const duration = Number(form.get("duration_seconds"));
  const idem = String(form.get("idempotency_key") ?? "");
  const label = String(form.get("link_label") ?? "");
  if (!(audio instanceof File) || audio.size < 1) return json({ error: "audio_required" }, 400);
  if (!Number.isFinite(duration) || duration <= 0) return json({ error: "duration_required" }, 400);
  if (!idem) return json({ error: "idempotency_key_required" }, 400);
  if (duration > 1800) return json({ error: "item_too_long" }, 400);
  if (audio.size > 25 * 1024 * 1024) return json({ error: "file_too_large" }, 413);
  const bytes = await audio.arrayBuffer();
  const dg = await fetch("https://api.deepgram.com/v1/listen?model=nova-3&language=en&smart_format=true&punctuate=true&utterances=true", {
    method: "POST",
    headers: { Authorization: `Token ${key}`, "Content-Type": audio.type || "application/octet-stream" },
    body: bytes,
  });
  if (!dg.ok) return json({ error: "provider_failed" }, 502);
  const payload = await dg.json();
  const utterances = payload?.results?.utterances ?? [];
  const lines = utterances.map((u) => ({
    start: stampMs(u.start),
    end: stampMs(u.end),
    text: String(u.transcript ?? "").trim(),
  })).filter((l) => l.text);
  const transcript = String(payload?.results?.channels?.[0]?.alternatives?.[0]?.transcript ?? "").trim();
  const heard = Number(payload?.metadata?.duration ?? duration);
  if (!lines.length && transcript) {
    lines.push({ start: stampMs(0), end: stampMs(heard), text: transcript });
  }
  if (!lines.length) return json({ error: "no_speech", status: "no_speech" }, 200);
  const id = `job_${crypto.randomUUID()}`;
  const charged = Math.ceil(heard);
  const body = { id, status: "done", lines, duration_seconds: Math.round(heard), charged_seconds: charged, link_label: label };
  if (env.DB) {
    await env.DB.prepare("INSERT INTO cloud_jobs (id, status, lines_json, duration_seconds, charged_seconds, link_label, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .bind(id, "done", JSON.stringify(lines), body.duration_seconds, charged, label, new Date().toISOString())
      .run();
  }
  return json(body);
}

const TT_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

function tiktokHostsOk(hostname) {
  const h = hostname.toLowerCase().replace(/^www\./, "");
  return h === "tiktok.com" || h.endsWith(".tiktok.com") || h === "tiktokv.com" || h.endsWith(".tiktokv.com") || h === "tiktokcdn.com" || h.endsWith(".tiktokcdn.com") || h.endsWith(".tiktokcdn-us.com") || h.endsWith(".tiktokcdn-eu.com");
}

function isPublicTikTokUrl(value) {
  let u;
  try { u = new URL(String(value ?? "").trim()); } catch { return false; }
  if (u.protocol !== "https:" && u.protocol !== "http:") return false;
  const h = u.hostname.toLowerCase().replace(/^www\./, "");
  if (h !== "tiktok.com" && h !== "vm.tiktok.com" && h !== "vt.tiktok.com") return false;
  return /\/video\/\d+/.test(u.pathname) || h === "vm.tiktok.com" || h === "vt.tiktok.com" || /^\/t\/[\w-]+/.test(u.pathname);
}

function stampFromMs(ms) {
  const n = Math.max(0, Math.round(Number(ms) || 0));
  const h = Math.floor(n / 3600000);
  const m = Math.floor((n % 3600000) / 60000);
  const s = Math.floor((n % 60000) / 1000);
  const milli = n % 1000;
  const p = (v, w) => String(v).padStart(w, "0");
  return `${p(h, 2)}:${p(m, 2)}:${p(s, 2)}.${p(milli, 3)}`;
}

function linesFromUtterances(utterances) {
  const lines = [];
  for (const u of utterances) {
    const text = String(u?.text ?? "").replace(/\s+/g, " ").trim();
    if (!text) continue;
    const startMs = Number(u.start_time ?? u.start ?? 0);
    const endMs = Number(u.end_time ?? u.end ?? startMs);
    lines.push({
      start: Math.max(0, startMs / 1000),
      end: Math.max(startMs, endMs) / 1000,
      text,
    });
  }
  return lines;
}

function vttClockToMs(clock) {
  const parts = String(clock).trim().split(":");
  const last = parts.pop() ?? "0";
  const [sec, frac = "0"] = last.split(/[.,]/);
  const min = Number(parts.pop() ?? 0);
  const hour = Number(parts.pop() ?? 0);
  return hour * 3600000 + min * 60000 + Number(sec) * 1000 + Number(frac.padEnd(3, "0").slice(0, 3));
}

function linesFromVtt(body) {
  const lines = [];
  const blocks = String(body).replace(/\r/g, "").split(/\n\s*\n/);
  for (const block of blocks) {
    const rows = block.split("\n").map((r) => r.trim()).filter(Boolean);
    const time = rows.find((r) => r.includes("-->"));
    if (!time) continue;
    const [a, b] = time.split("-->");
    const text = rows.slice(rows.indexOf(time) + 1).join(" ").replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
    if (!text) continue;
    const start = vttClockToMs(a);
    const end = vttClockToMs(b);
    lines.push({ start: Math.max(0, start / 1000), end: Math.max(start, end) / 1000, text });
  }
  return lines;
}

function captionCandidates(node, out, seen) {
  if (!node || typeof node !== "object") return;
  if (Array.isArray(node)) {
    for (const item of node) captionCandidates(item, out, seen);
    return;
  }
  const url = node.Url ?? node.url ?? node.subtitleUrl ?? node.subtitle_url;
  const source = String(node.Source ?? node.source ?? node.Format ?? node.format ?? "").toLowerCase();
  const lang = String(node.LanguageCodeName ?? node.language ?? node.language_code ?? "");
  if (typeof url === "string" && /^https?:\/\//.test(url) && !seen.has(url)) {
    const kind = source.includes("creator") ? "creator_caption" : source.includes("vtt") || url.includes(".vtt") ? "webvtt" : source || "caption";
    // TikTok caption file URLs are unsigned CDN paths with no "subtitle" or
    // "caption" in the string. The parent field (subtitleInfos) and Source
    // (creator_caption, MU, ASR) are what mark them.
    const marked = source.includes("caption") || source.includes("vtt") || source === "mu" || source === "asr" || /subtitle|caption|webvtt/.test(url);
    if (marked) {
      seen.add(url);
      out.push({ url, kind, lang, rank: kind === "creator_caption" ? 0 : kind === "webvtt" ? 1 : 2 });
    }
  }
  for (const value of Object.values(node)) captionCandidates(value, out, seen);
}

async function fetchTikTok(url, extra = {}) {
  return fetch(url, {
    redirect: "follow",
    headers: {
      "user-agent": TT_UA,
      accept: "text/html,application/json;q=0.9,*/*;q=0.8",
      "accept-language": "en-US,en;q=0.9",
      ...extra,
    },
  });
}

function pageFromHtml(html) {
  const match = html.match(/<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__"[^>]*>([\s\S]*?)<\/script>/);
  if (!match) return null;
  try { return JSON.parse(match[1]); } catch { return null; }
}

function cookieHeader(res) {
  const list = typeof res.headers.getSetCookie === "function" ? res.headers.getSetCookie() : [];
  return list.map((row) => row.split(";")[0]).filter(Boolean).join("; ");
}

async function resolveTikTokPage(rawUrl) {
  const first = await fetchTikTok(rawUrl);
  const finalUrl = first.url || rawUrl;
  const html = await first.text();
  const cookie = cookieHeader(first);
  const data = pageFromHtml(html);
  if (data) return { data, url: finalUrl, cookie };
  const id = (finalUrl.match(/\/video\/(\d+)/) || rawUrl.match(/\/video\/(\d+)/) || [])[1];
  if (!id) return { data: null, url: finalUrl, cookie };
  const mobile = await fetchTikTok(`https://www.tiktok.com/@/video/${id}`, {
    "user-agent": "Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36",
  });
  return { data: pageFromHtml(await mobile.text()), url: mobile.url || finalUrl, cookie: cookieHeader(mobile) || cookie };
}

async function linesFromCaptionUrl(captionUrl) {
  let parsed;
  try { parsed = new URL(captionUrl); } catch { return []; }
  if (!tiktokHostsOk(parsed.hostname)) return [];
  const res = await fetchTikTok(parsed.toString(), { accept: "application/json,text/vtt,*/*" });
  if (!res.ok) return [];
  const body = await res.text();
  if (body.trim().startsWith("{") || body.trim().startsWith("[")) {
    try {
      const jsonBody = JSON.parse(body);
      const utterances = jsonBody.utterances ?? jsonBody.Utterances ?? [];
      if (Array.isArray(utterances) && utterances.length) return linesFromUtterances(utterances);
    } catch { /* fall through to VTT */ }
  }
  if (body.includes("-->") || /^WEBVTT/m.test(body)) return linesFromVtt(body);
  return [];
}

function playableCandidates(node, out, seen) {
  if (!node || typeof node !== "object") return;
  if (Array.isArray(node)) {
    for (const item of node) playableCandidates(item, out, seen);
    return;
  }
  for (const [key, value] of Object.entries(node)) {
    if (typeof value === "string" && /^https?:\/\//.test(value) && !seen.has(value)) {
      const name = key.toLowerCase();
      const playable = /playaddr|downloadaddr|play_addr|download_addr|playurl|downloadurl/.test(name)
        || /mime_type=video_|mime_type=audio_/.test(value);
      if (playable) {
        let hostOk = false;
        try { hostOk = tiktokHostsOk(new URL(value).hostname); } catch { hostOk = false; }
        if (hostOk) {
          seen.add(value);
          out.push({ url: value, rank: /playaddr|play_addr|playurl/.test(name) ? 0 : 1 });
        }
      }
    } else {
      playableCandidates(value, out, seen);
    }
  }
}

async function handleLinkTranscript(request) {
  const body = await request.json().catch(() => null);
  const raw = String(body?.url ?? "").trim();
  // A press with no public link is a refusal the visitor can read, not a broken
  // request. 4xx here would disagree with the on-page message.
  if (!isPublicTikTokUrl(raw)) return json({ ok: false, error: "invalid_url" }, 200);
  let page;
  try {
    page = await resolveTikTokPage(raw);
  } catch {
    return json({ ok: false, error: "unreachable" }, 502);
  }
  if (!page.data) return json({ ok: false, error: "no_captions" }, 200);
  const found = [];
  captionCandidates(page.data, found, new Set());
  found.sort((a, b) => a.rank - b.rank || (a.lang.startsWith("eng") ? -1 : 1));
  for (const cand of found.slice(0, 4)) {
    try {
      const lines = await linesFromCaptionUrl(cand.url);
      if (lines.length) return json({ ok: true, source: "captions", lines });
    } catch { /* try the next caption URL */ }
  }
  // Free path: no captions on the page. Hand the visitor a same-origin playable
  // URL so the browser can transcribe the speech itself. The file never goes
  // to a paid speech API.
  const media = [];
  playableCandidates(page.data, media, new Set());
  media.sort((a, b) => a.rank - b.rank);
  const first = media[0];
  if (!first) return json({ ok: false, error: "no_captions" }, 200);
  // TikTok's CDN answers 403 unless the request carries the cookie the page
  // just set. Keep that cookie here; the browser only sees a same-origin id.
  const id = crypto.randomUUID().replace(/-/g, "").slice(0, 16);
  const now = Date.now();
  for (const [key, row] of MEDIA_COOKIE) {
    if (now - row.at > 10 * 60 * 1000) MEDIA_COOKIE.delete(key);
  }
  MEDIA_COOKIE.set(id, { url: first.url, cookie: page.cookie || "", referer: page.url || raw, at: now });
  return json({ ok: true, source: "audio", audioUrl: `/api/transcript/media?id=${id}` });
}

async function handleTranscriptMedia(request, url) {
  const id = url.searchParams.get("id") ?? "";
  const held = MEDIA_COOKIE.get(id);
  // Older clients posted the CDN URL directly. Accept that only for a TikTok host.
  let src = held?.url || url.searchParams.get("src") || "";
  let parsed;
  try { parsed = new URL(src); } catch { return json({ error: "invalid_url" }, 400); }
  if ((parsed.protocol !== "https:" && parsed.protocol !== "http:") || !tiktokHostsOk(parsed.hostname)) {
    return json({ error: "invalid_url" }, 400);
  }
  // TikTok's CDN answers 403 unless the request carries the page cookie and a
  // tiktok.com referer. The browser only sees a same-origin id.
  const headers = { accept: "video/mp4,audio/*,*/*", referer: held?.referer || "https://www.tiktok.com/" };
  if (held?.cookie) headers.cookie = held.cookie;
  const upstream = await fetchTikTok(parsed.toString(), headers);
  if (!upstream.ok || !upstream.body) return json({ error: "unreachable" }, 502);
  const out = new Headers();
  out.set("content-type", upstream.headers.get("content-type") || "video/mp4");
  out.set("cache-control", "private, max-age=300");
  const length = upstream.headers.get("content-length");
  if (length) out.set("content-length", length);
  return new Response(upstream.body, { status: 200, headers: out });
}

async function cloudStatus(id, env) {
  if (!env.DB) return json({ error: "not_found" }, 404);
  const row = await env.DB.prepare("SELECT * FROM cloud_jobs WHERE id = ?").bind(id).first();
  if (!row) return json({ error: "not_found" }, 404);
  return json({
    id: row.id,
    status: row.status,
    lines: JSON.parse(row.lines_json),
    duration_seconds: row.duration_seconds,
    charged_seconds: row.charged_seconds,
    link_label: row.link_label,
  });
}

const SERVER_EVENT_NAMES = new Set(["purchase", "refund", "checkout_started", "checkout_completed"]);

function eventId() {
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  return `evt_${Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")}`;
}

const CONTACT_RATE = new Map();

function contactRateOk(ip, visit) {
  const now = Date.now();
  const windowMs = 60_000;
  const key = visit || ip || "unknown";
  const hits = (CONTACT_RATE.get(key) || []).filter((t) => now - t < windowMs);
  if (hits.length >= 8) {
    CONTACT_RATE.set(key, hits);
    return false;
  }
  hits.push(now);
  CONTACT_RATE.set(key, hits);
  return true;
}

async function handleContact(request, env, url) {
  if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
  const ip = request.headers.get("cf-connecting-ip") || request.headers.get("x-forwarded-for") || "";
  const visit = request.headers.get("x-shipsite-qa-visit") || "";
  if (!contactRateOk(ip, visit)) return json({ ok: false, error: "rate_limited" }, 429);
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object") return json({ ok: false, error: "Write an email and a message." }, 400);
  const email = String(body.email ?? "").trim();
  const message = String(body.message ?? "").trim();
  const name = String(body.name ?? "").trim();
  if (!email.includes("@") || !message) return json({ ok: false, error: "Write an email and a message." }, 400);
  if (!env.DB) return json({ ok: false, error: "The inbox is not ready." }, 503);
  const id = `msg_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
  const pagePath = typeof body.path === "string" && body.path.startsWith("/") ? body.path.slice(0, 512) : `${url.pathname}`;
  const payload = { name, email, message };
  for (const [key, value] of Object.entries(body)) {
    if (key === "name" || key === "email" || key === "message" || key === "path") continue;
    if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") payload[key] = value;
  }
  await env.DB.prepare("INSERT INTO shipsite_contact_messages (id, path, payload, created_at) VALUES (?, ?, ?, ?)")
    .bind(id, pagePath || "/contact/", JSON.stringify(payload), new Date().toISOString())
    .run();
  return json({ ok: true, stored: true });
}

const EVENT_RATE = new Map();
let eventsTableReady = false;

async function ensureEventsTable(env) {
  if (eventsTableReady) return;
  await env.DB.prepare(
    "CREATE TABLE IF NOT EXISTS shipsite_events (id TEXT PRIMARY KEY, name TEXT, path TEXT, props TEXT, occurred_at TEXT, sid TEXT)",
  ).run();
  eventsTableReady = true;
}

function eventRateOk(ip, visit) {
  const now = Date.now();
  const windowMs = 60_000;
  const key = visit || ip || "unknown";
  const hits = (EVENT_RATE.get(key) || []).filter((t) => now - t < windowMs);
  if (hits.length >= 60) {
    EVENT_RATE.set(key, hits);
    return false;
  }
  hits.push(now);
  EVENT_RATE.set(key, hits);
  if (EVENT_RATE.size > 2000) {
    for (const [k, times] of EVENT_RATE) {
      if (!times.some((t) => now - t < windowMs)) EVENT_RATE.delete(k);
    }
  }
  return true;
}

async function handleSiteEvent(request, env) {
  if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
  const ip = request.headers.get("cf-connecting-ip") || request.headers.get("x-forwarded-for") || "";
  const visit = request.headers.get("x-shipsite-qa-visit") || "";
  if (!eventRateOk(ip, visit)) return json({ error: "rate_limited" }, 429);
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object") return json({ error: "invalid_body" }, 400);
  const name = typeof body.name === "string" ? body.name.trim() : "";
  if (!/^[a-z][a-z0-9_]{1,39}$/.test(name)) return json({ error: "invalid_name" }, 400);
  if (SERVER_EVENT_NAMES.has(name)) return json({ error: "server_event" }, 400);
  if (!env.DB) return json({ error: "store_unavailable" }, 503);
  await ensureEventsTable(env);
  const pagePath = typeof body.path === "string" && body.path.startsWith("/") ? body.path.slice(0, 512) : "/";
  const props = body.props && typeof body.props === "object" && !Array.isArray(body.props) ? body.props : {};
  // The page sends the visit id as sid (16 hex). Keep that, or the QA visit
  // header when the page did not send one. Anything else is not a visit id.
  const postedSid = typeof body.sid === "string" ? body.sid.trim() : "";
  const sid = /^[0-9a-f]{16}$/i.test(postedSid) ? postedSid : (/^[0-9a-f]{16}$/i.test(visit) ? visit : null);
  const id = eventId();
  const occurredAt = new Date().toISOString();
  const cutoff = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000).toISOString();
  await env.DB.prepare("DELETE FROM shipsite_events WHERE occurred_at < ?").bind(cutoff).run();
  await env.DB.prepare("INSERT INTO shipsite_events (id, name, path, props, occurred_at, sid) VALUES (?, ?, ?, ?, ?, ?)")
    .bind(id, name, pagePath, JSON.stringify(props), occurredAt, sid)
    .run();
  return json({ ok: true, id, occurred_at: occurredAt });
}

async function api(request, env, url) {
  const path = url.pathname;
  if (path === "/api/_site/events") return handleSiteEvent(request, env);
  if (path === "/api/_site/contact" || path === "/api/contact") {
    return handleContact(request, env, url);
  }
  if (path === "/api/pay/plan") {
    const session = await sessionFromRequest(request, env).catch(() => null);
    let current = session?.email ? await accountEntitlements(env, session.email) : { plan: "free", planName: "Free", subscription: false, status: "free", minutes: 0, currentPeriodEnd: null };
    if (session?.email && current.plan === "free") {
      const refreshed = await confirmCheckout(env, session.email).catch(() => null);
      if (refreshed && !refreshed.error) current = refreshed;
    }
    return json({
      project: env.SHIPSITE_PROJECT_ID ?? null,
      current,
      plans: Object.values(PLAN_CATALOG).map((p) => ({
        id: p.id,
        name: p.name,
        priceUsd: p.priceUsd,
        ...(p.period ? { period: p.period } : {}),
        minutes: p.minutes,
      })),
    });
  }
  if (path === "/api/pay/status") {
    const status = payStatus(env);
    if (url.searchParams.get("ensure_webhook") === "1") {
      status.webhook = await ensureWebhook(env, url.origin);
    }
    return json(status);
  }
  if (path === "/api/pay/checkout") {
    const jsonMode = apiWantsJson(request);
    let planKey = url.searchParams.get("plan") || url.searchParams.get("product") || url.searchParams.get("productId") || "";
    if (request.method === "POST") {
      const body = await request.json().catch(() => null);
      if (body && typeof body === "object") {
        planKey = String(body.plan || body.productId || body.product || planKey || "");
      }
    }
    const session = await sessionFromRequest(request, env);
    if (!session || !session.email) {
      const returnPath = planKey ? `/api/pay/checkout?plan=${encodeURIComponent(planKey)}` : "/pricing/";
      const loginUrl = `/api/auth/google/start?returnTo=${encodeURIComponent(returnPath)}`;
      if (jsonMode) return json({ error: "auth_required", signInUrl: loginUrl }, 401);
      return new Response(null, { status: 302, headers: { Location: loginUrl, "cache-control": "no-store" } });
    }
    const res = await startCheckout(env, planKey, session, url.origin);
    if (!res.ok) {
      if (jsonMode) return json({ error: res.error, detail: res.detail }, res.status || 400);
      return payErrorHtml("Checkout is not ready", res.detail || "Unable to start Waffo checkout right now.");
    }
    if (jsonMode) return json({ url: res.checkoutUrl, sessionId: res.sessionId, plan: res.plan, mode: res.mode });
    return new Response(null, { status: 302, headers: { Location: res.checkoutUrl, "cache-control": "no-store" } });
  }
  if (path === "/api/pay/return") {
    const state = url.searchParams.get("checkout") || "success";
    const plan = url.searchParams.get("plan") || "";
    const target = `/pricing/?checkout=${encodeURIComponent(state)}${plan ? `&plan=${encodeURIComponent(plan)}` : ""}`;
    return new Response(null, { status: 302, headers: { Location: target, "cache-control": "no-store" } });
  }
  if (path === "/api/pay/confirm") {
    const session = await sessionFromRequest(request, env);
    if (!session || !session.email) return json({ error: "auth_required" }, 401);
    const ent = await confirmCheckout(env, session.email);
    if (ent?.error) return json(ent, ent.status || 400);
    return json({ ok: true, ...ent });
  }
  if (path === "/api/pay/portal") {
    const jsonMode = apiWantsJson(request);
    const session = await sessionFromRequest(request, env);
    if (!session || !session.email) {
      const loginUrl = `/api/auth/google/start?returnTo=${encodeURIComponent("/api/pay/portal")}`;
      if (jsonMode) return json({ error: "auth_required", signInUrl: loginUrl }, 401);
      return new Response(null, { status: 302, headers: { Location: loginUrl, "cache-control": "no-store" } });
    }
    const res = await startPortal(env, session.email);
    if (!res.ok) {
      if (jsonMode) return json({ error: res.error, detail: res.detail }, res.status || 400);
      return payErrorHtml("Billing portal unavailable", res.detail || "Unable to open the billing portal right now.");
    }
    if (jsonMode) return json({ url: res.portalUrl, portalUrl: res.portalUrl, mode: res.mode });
    return new Response(null, { status: 302, headers: { Location: res.portalUrl, "cache-control": "no-store" } });
  }
  if (path === "/api/pay/webhook") {
    const res = await payWebhook(request, env);
    if (res?.error) return json(res, res.status || 400);
    return json(res, 200);
  }
  if (path === "/api/transcript/link" && request.method === "POST") {
    return handleLinkTranscript(request);
  }
  if (path === "/api/transcript/media" && request.method === "GET") {
    return handleTranscriptMedia(request, url);
  }
  if (path === "/api/transcript/cloud" && request.method === "POST") {
    return handleCloud(request, env);
  }
  if (path.startsWith("/api/transcript/cloud/")) {
    return cloudStatus(path.slice("/api/transcript/cloud/".length), env);
  }
  if (path === "/api/auth/config") return authConfig(env);
  if (path === "/api/auth/google/start") return startGoogle(request, env, url);
  if (path === "/api/auth/google/callback") return finishGoogle(request, env, url);
  if (path === "/api/auth/me") return authMe(request, env);
  if (path === "/api/auth/logout") return authLogout(request, env);
  return json({ error: "not_found" }, 404);
}

export default {
  async fetch(request, env) {
    const secureUrl = httpsRedirectFor(request.url);
    if (secureUrl) return new Response(null, { status: httpsRedirectStatus(request.method), headers: { Location: secureUrl, "Cache-Control": "public, max-age=3600" } });
    const url = new URL(request.url);
    if (url.pathname.startsWith("/api/")) {
      return api(request, env, url);
    }
    const response = await env.ASSETS.fetch(request);
    const headers = new Headers(response.headers);
    const cacheControl = cacheControlFor(new URL(request.url).pathname, response.status);
    if (cacheControl) headers.set("Cache-Control", cacheControl);
    // The assets layer answers a miss (404) with no Content-Type header at
    // all. Paired with the nosniff header this worker always sets, firefox
    // reports any such script/style miss as `blocked due to MIME type ("")
    // mismatch` — which reads like a serving bug and buried a propagation
    // 404 behind a MIME mystery (run_2873ca24-9c0-infra, 2026-08-12). A body
    // without a declared type is served as plain text, so the block message
    // names an honest type and the 404 stays diagnosable as a 404.
    if (!headers.has("Content-Type")) headers.set("Content-Type", "text/plain; charset=utf-8");
    const preview = env.SHIPSITE_ENVIRONMENT === "preview";
    headers.set("Content-Security-Policy", `base-uri 'self'; object-src 'none'; frame-src 'self' https://www.youtube-nocookie.com; frame-ancestors ${preview ? "https://shipsite.ai https://www.shipsite.ai" : "'none'"}; form-action 'self' https://accounts.google.com https://pancake.waffo.ai https://checkout.waffo.ai`);
    headers.set("Strict-Transport-Security", "max-age=31536000; includeSubDomains; preload");
    headers.set("X-Content-Type-Options", "nosniff");
    if (!preview) headers.set("X-Frame-Options", "DENY");
    else headers.delete("X-Frame-Options");
    headers.set("Referrer-Policy", referrerPolicyFor(request.url));
    headers.set("Permissions-Policy", "camera=(), microphone=(self), geolocation=()");
    if (env.CF_VERSION_METADATA?.id) headers.set("X-Shipsite-Worker-Version", env.CF_VERSION_METADATA.id);
    const enforceScriptSrc = String(env.CSP_SCRIPT_SRC ?? "").toLowerCase() === "enforce";
    if (enforceScriptSrc && (headers.get("Content-Type") ?? "").toLowerCase().includes("text/html")) {
      const manifest = await loadCspManifest(env, request.url);
      // Unknown paths serve the exported 404 page, so its hashes are the
      // right ones for every 404 response regardless of the requested path.
      const routeKey = response.status === 404 ? "/404" : cspRouteKey(new URL(request.url).pathname);
      const hashes = manifest?.routes?.[routeKey];
      if (Array.isArray(hashes)) {
        const hosts = Array.isArray(manifest.hosts) ? manifest.hosts : [];
        const scriptSrc = ["script-src 'self' 'wasm-unsafe-eval' blob:", ...hosts, ...hashes.map((hash) => `'${hash}'`)].join(" ");
        headers.set("Content-Security-Policy", `${headers.get("Content-Security-Policy")}; ${scriptSrc}; worker-src 'self' blob:`);
      } else if (manifest) {
        console.warn(`csp-route-unmapped:${routeKey} — withholding script-src (fail-open)`);
      }
    }
    const status = permanentRedirectStatus(response.status);
    return new Response(response.body, { status, statusText: status === response.status ? response.statusText : "Permanent Redirect", headers });
  },
};
