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

import { authLogout, authMe, finishGoogle, startGoogle } from "./backend/google-auth.mjs";
import { handleCheckout, handlePortal, handleWebhook, payStatus } from "./backend/waffo-pay.mjs";

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json; charset=utf-8" } });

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

/** Real counts and consented comments only. A missing table or a failed query is zero, never a typed number. */
async function handleConversionProof(_request, env) {
  const empty = { usage: { results_7d: 0 }, testimonials: [], showcase: [] };
  if (!env.DB) return json(empty);
  const since = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
  let results7d = 0;
  try {
    const row = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM shipsite_events WHERE name = 'task_complete' AND occurred_at >= ?"
    ).bind(since).first();
    results7d = Number(row?.n) || 0;
  } catch {
    results7d = 0;
  }
  const testimonials = [];
  const showcase = [];
  try {
    const { results } = await env.DB.prepare(
      "SELECT props, occurred_at FROM shipsite_events WHERE name = 'output_showcase' AND occurred_at >= ? ORDER BY occurred_at DESC LIMIT 12"
    ).bind(since).all();
    for (const row of results || []) {
      let props = {};
      try { props = JSON.parse(row.props || "{}"); } catch { props = {}; }
      if (props.consent !== true && props.consent !== "true") continue;
      const text = typeof props.text === "string" ? props.text.trim().slice(0, 280) : "";
      const name = typeof props.name === "string" ? props.name.trim().slice(0, 80) : "";
      if (text && name) testimonials.push({ text, name, at: row.occurred_at });
      if (typeof props.output_id === "string" && props.output_id) {
        showcase.push({ output_id: props.output_id.slice(0, 80), at: row.occurred_at });
      }
    }
  } catch {
    /* no consented comments exist until someone records one */
  }
  return json({ usage: { results_7d: results7d }, testimonials, showcase });
}

const EVENT_RATE = new Map();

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

async function ensureEventsTable(env) {
  await env.DB.prepare(
    "CREATE TABLE IF NOT EXISTS shipsite_events (id TEXT PRIMARY KEY, name TEXT, path TEXT, props TEXT, occurred_at TEXT, sid TEXT)"
  ).run();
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
  const pagePath = typeof body.path === "string" && body.path.startsWith("/") ? body.path.slice(0, 512) : "/";
  const props = body.props && typeof body.props === "object" && !Array.isArray(body.props) ? body.props : {};
  // Aggregate mode stores no visitor id. A sid is kept only when the config
  // names measurement mode full; this site does not, so a posted sid is dropped.
  const sid = null;
  const id = eventId();
  const occurredAt = new Date().toISOString();
  const cutoff = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000).toISOString();
  await ensureEventsTable(env);
  await env.DB.prepare("DELETE FROM shipsite_events WHERE occurred_at < ?").bind(cutoff).run();
  await env.DB.prepare("INSERT INTO shipsite_events (id, name, path, props, occurred_at, sid) VALUES (?, ?, ?, ?, ?, ?)")
    .bind(id, name, pagePath, JSON.stringify(props), occurredAt, sid)
    .run();
  return json({ ok: true, id, occurred_at: occurredAt });
}

async function api(request, env, url) {
  const path = url.pathname;
  if (path === "/api/_site/events") return handleSiteEvent(request, env);
  if (path === "/api/conversion-proof") return handleConversionProof(request, env);
  if (path === "/api/_site/contact" || path === "/api/contact") {
    return handleContact(request, env, url);
  }
  if (path === "/api/pay/plan") {
    return json({
      project: env.SHIPSITE_PROJECT_ID ?? null,
      plans: [
        { id: "free", priceUsd: 0, minutes: 0 },
        { id: "creator", priceUsd: 9, period: "month", minutes: 600 },
        { id: "creator-annual", priceUsd: 90, period: "year", minutes: 600 },
        { id: "studio", priceUsd: 15, period: "month", minutes: 1200 },
        { id: "studio-annual", priceUsd: 150, period: "year", minutes: 1200 },
        { id: "pack-200", priceUsd: 19, period: "once", minutes: 200 },
      ],
    });
  }
  if (path === "/api/pay/status") return json(await payStatus(env));
  if (path === "/api/pay/checkout") return handleCheckout(request, env, url);
  if (path === "/api/pay/webhook") return handleWebhook(request, env);
  if (path === "/api/pay/portal") return handlePortal(request, env, url);
  if (path === "/api/transcript/cloud" && request.method === "POST") {
    return handleCloud(request, env);
  }
  if (path.startsWith("/api/transcript/cloud/")) {
    return cloudStatus(path.slice("/api/transcript/cloud/".length), env);
  }
  if (path === "/api/auth/config") {
    const signInReady = Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET);
    return json({ sign_in_ready: signInReady });
  }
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
    headers.set("Content-Security-Policy", `base-uri 'self'; object-src 'none'; frame-src 'self' https://www.youtube-nocookie.com; frame-ancestors ${preview ? "https://shipsite.ai https://www.shipsite.ai" : "'none'"}; form-action 'self' https://accounts.google.com https://connect.stripe.com`);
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
