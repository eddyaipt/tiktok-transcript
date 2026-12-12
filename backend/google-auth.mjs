// Direct Google sign-in when GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET are set.
// Shipsite's sign-in broker remains the fallback when they are not. Sessions
// live in the site's D1 (shipsite_sessions). Free-first pages never link here;
// the routes turn on by themselves once the client secrets are on the Worker.

import { accountEntitlements, confirmCheckout } from "./waffo-payments.mjs";

const GOOGLE_AUTH = "https://accounts.google.com/o/oauth2/v2/auth";
const GOOGLE_TOKEN = "https://oauth2.googleapis.com/token";
const GOOGLE_JWKS = "https://www.googleapis.com/oauth2/v3/certs";
const GOOGLE_ISS = "https://accounts.google.com";
const SESSION_COOKIE = "shipsite_session";
const HINT_COOKIE = "shipsite_session_hint";
const STATE_TTL_MS = 10 * 60 * 1000;
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

const jwksCache = { keys: null, until: 0 };

function b64url(bytes) {
  const bin = typeof bytes === "string" ? bytes : String.fromCharCode(...new Uint8Array(bytes));
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function b64urlJson(value) {
  return b64url(new TextEncoder().encode(JSON.stringify(value)));
}

function fromB64url(s) {
  const pad = s.length % 4 === 0 ? "" : "=".repeat(4 - (s.length % 4));
  const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/") + pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function randomToken(bytes = 32) {
  const buf = new Uint8Array(bytes);
  crypto.getRandomValues(buf);
  return b64url(buf);
}

export async function sha256hex(value) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

export function ownGoogleClient(env) {
  const id = String(env.GOOGLE_CLIENT_ID ?? "").trim();
  const secret = String(env.GOOGLE_CLIENT_SECRET ?? "").trim();
  if (!id || !secret) return null;
  return { id, secret };
}

export function brokerConfig(env) {
  const base = String(env.SHIPSITE_SIGN_IN_BROKER ?? "").trim().replace(/\/+$/, "");
  const key = String(env.SHIPSITE_SIGN_IN_BROKER_KEY ?? "").trim();
  if (!base || !key) return null;
  return { base, key };
}

export function signInMode(env) {
  if (ownGoogleClient(env)) return "direct";
  if (brokerConfig(env)) return "broker";
  return null;
}

function wantsJson(request) {
  const accept = request.headers.get("accept") || "";
  const dest = request.headers.get("sec-fetch-dest") || "";
  if (dest === "document") return false;
  if (accept.includes("application/json") && !accept.includes("text/html")) return true;
  if (request.headers.get("x-requested-with")) return true;
  return false;
}

export function notConfigured(request) {
  if (wantsJson(request)) {
    return new Response(JSON.stringify({ error: "google_auth_not_configured" }), {
      status: 409,
      headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
    });
  }
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="robots" content="noindex"><title>Sign-in is not connected</title></head><body><main><h1>Sign-in is not connected</h1><p>Google sign-in is not available on this site yet. The free transcript on your device does not need an account.</p><p><a href="/">Back to the transcript tool</a></p></main></body></html>`;
  return new Response(html, {
    status: 200,
    headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" },
  });
}

export function callbackUrl(requestUrl) {
  const url = new URL(requestUrl);
  return `${url.origin}/api/auth/google/callback`;
}

function safeReturn(value) {
  if (typeof value !== "string" || !value.startsWith("/") || value.startsWith("//")) return "/";
  if (value.startsWith("/api/") && !value.startsWith("/api/pay/checkout") && !value.startsWith("/api/pay/portal")) {
    return "/";
  }
  return value.slice(0, 512);
}

function readCookie(request, name) {
  const raw = request.headers.get("cookie") || "";
  for (const part of raw.split(";")) {
    const eq = part.indexOf("=");
    if (eq < 0) continue;
    if (part.slice(0, eq).trim() === name) return decodeURIComponent(part.slice(eq + 1).trim());
  }
  return "";
}

function sessionCookie(token, requestUrl, maxAge) {
  const secure = new URL(requestUrl).protocol === "https:" ? "; Secure" : "";
  const age = maxAge > 0 ? `; Max-Age=${maxAge}` : "; Max-Age=0";
  return `${SESSION_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax${secure}${age}`;
}

function hintCookie(value, requestUrl, maxAge) {
  const secure = new URL(requestUrl).protocol === "https:" ? "; Secure" : "";
  const age = maxAge > 0 ? `; Max-Age=${maxAge}` : "; Max-Age=0";
  return `${HINT_COOKIE}=${encodeURIComponent(value)}; Path=/; SameSite=Lax${secure}${age}`;
}

async function ensureTables(env) {
  if (!env.DB) return;
  await env.DB.prepare(
    "CREATE TABLE IF NOT EXISTS shipsite_sessions (id TEXT PRIMARY KEY, token_hash TEXT NOT NULL, user_sub TEXT NOT NULL, user_email TEXT, user_name TEXT, expires_at TEXT NOT NULL, created_at TEXT NOT NULL)",
  ).run();
  await env.DB.prepare("CREATE INDEX IF NOT EXISTS shipsite_sessions_token_hash ON shipsite_sessions (token_hash)").run();
  await env.DB.prepare(
    "CREATE TABLE IF NOT EXISTS shipsite_oauth_state (state TEXT PRIMARY KEY, nonce_hash TEXT NOT NULL, nonce TEXT, mode TEXT NOT NULL, return_to TEXT, expires_at TEXT NOT NULL, created_at TEXT NOT NULL)",
  ).run();
  await env.DB.prepare(
    "CREATE TABLE IF NOT EXISTS google_users (sub TEXT PRIMARY KEY, email TEXT NOT NULL, name TEXT, picture TEXT, updated_at TEXT NOT NULL)",
  ).run();
}

async function saveState(env, row) {
  await ensureTables(env);
  await env.DB.prepare(
    "INSERT INTO shipsite_oauth_state (state, nonce_hash, nonce, mode, return_to, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
  )
    .bind(row.state, row.nonce_hash, row.nonce, row.mode, row.return_to, row.expires_at, row.created_at)
    .run();
}

async function takeState(env, state) {
  await ensureTables(env);
  const row = await env.DB.prepare("SELECT * FROM shipsite_oauth_state WHERE state = ?").bind(state).first();
  if (row) await env.DB.prepare("DELETE FROM shipsite_oauth_state WHERE state = ?").bind(state).run();
  const cutoff = new Date(Date.now() - STATE_TTL_MS).toISOString();
  await env.DB.prepare("DELETE FROM shipsite_oauth_state WHERE expires_at < ?").bind(cutoff).run();
  if (!row) return null;
  if (row.expires_at < new Date().toISOString()) return null;
  return row;
}

async function issueSession(env, requestUrl, profile) {
  await ensureTables(env);
  const token = randomToken(32);
  const tokenHash = await sha256hex(token);
  const now = new Date();
  const expires = new Date(now.getTime() + SESSION_TTL_MS);
  const maxAge = Math.floor(SESSION_TTL_MS / 1000);
  await env.DB.prepare(
    "INSERT INTO shipsite_sessions (id, token_hash, user_sub, user_email, user_name, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
  )
    .bind(`ses_${crypto.randomUUID()}`, tokenHash, profile.sub, profile.email || null, profile.name || null, expires.toISOString(), now.toISOString())
    .run();
  if (profile.email) {
    await env.DB.prepare(
      `INSERT INTO google_users (sub, email, name, picture, updated_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(sub) DO UPDATE SET email = excluded.email, name = COALESCE(excluded.name, google_users.name), picture = COALESCE(excluded.picture, google_users.picture), updated_at = excluded.updated_at`,
    )
      .bind(profile.sub, profile.email.toLowerCase(), profile.name || null, profile.picture || null, now.toISOString())
      .run()
      .catch(() => null);
  }
  const cutoff = now.toISOString();
  await env.DB.prepare("DELETE FROM shipsite_sessions WHERE expires_at < ?").bind(cutoff).run();
  return {
    token,
    cookie: sessionCookie(token, requestUrl, maxAge),
    hintCookie: hintCookie("1", requestUrl, maxAge),
    expires,
  };
}

export async function sessionFromRequest(request, env) {
  if (!env.DB) return null;
  const token = readCookie(request, SESSION_COOKIE);
  if (!token) return null;
  await ensureTables(env);
  const tokenHash = await sha256hex(token);
  const row = await env.DB.prepare("SELECT * FROM shipsite_sessions WHERE token_hash = ?").bind(tokenHash).first();
  if (!row) return null;
  if (row.expires_at < new Date().toISOString()) {
    await env.DB.prepare("DELETE FROM shipsite_sessions WHERE id = ?").bind(row.id).run();
    return null;
  }
  return { sub: row.user_sub, email: row.user_email, name: row.user_name, expires_at: row.expires_at };
}

function redirect(location, extraHeaders) {
  const headers = new Headers({ Location: location, "cache-control": "no-store" });
  if (extraHeaders) {
    for (const [k, v] of Object.entries(extraHeaders)) {
      if (k.toLowerCase() === "set-cookie") {
        const values = Array.isArray(v) ? v : [v];
        for (const item of values) headers.append("Set-Cookie", item);
      } else {
        headers.set(k, v);
      }
    }
  }
  return new Response(null, { status: 302, headers });
}

export async function startGoogle(request, env, url) {
  const mode = signInMode(env);
  if (!mode) return notConfigured(request);
  if (!env.DB) {
    return new Response(JSON.stringify({ error: "store_unavailable" }), {
      status: 503,
      headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
    });
  }
  const state = randomToken(24);
  const nonce = randomToken(24);
  const returnTo = safeReturn(
    url.searchParams.get("returnTo") || url.searchParams.get("next") || url.searchParams.get("return"),
  );
  const now = new Date();
  await saveState(env, {
    state,
    nonce_hash: await sha256hex(nonce),
    nonce,
    mode,
    return_to: returnTo,
    expires_at: new Date(now.getTime() + STATE_TTL_MS).toISOString(),
    created_at: now.toISOString(),
  });
  const callback = callbackUrl(request.url);
  if (mode === "direct") {
    const client = ownGoogleClient(env);
    const params = new URLSearchParams({
      client_id: client.id,
      redirect_uri: callback,
      response_type: "code",
      scope: "openid email profile",
      state,
      nonce,
      prompt: "select_account",
    });
    return redirect(`${GOOGLE_AUTH}?${params.toString()}`);
  }
  const broker = brokerConfig(env);
  const params = new URLSearchParams({
    state,
    nonce,
    redirect_uri: callback,
    return_to: returnTo,
  });
  const headers = { "cache-control": "no-store" };
  // The broker key stays on the Worker until the owner's next release. It is
  // sent only on the broker path, never when the site's own client is set.
  const start = `${broker.base}/start?${params.toString()}`;
  const brokerHeaders = { Authorization: `Bearer ${broker.key}`, Accept: "application/json" };
  let location = start;
  try {
    const probe = await fetch(start, { method: "GET", headers: brokerHeaders, redirect: "manual" });
    const hopped = probe.headers.get("location");
    if (hopped) location = hopped;
    else if (probe.ok) {
      const body = await probe.json().catch(() => null);
      if (body && typeof body.url === "string") location = body.url;
    }
  } catch {
    location = start;
  }
  return redirect(location, headers);
}

async function googleKeys() {
  const now = Date.now();
  if (jwksCache.keys && jwksCache.until > now) return jwksCache.keys;
  const res = await fetch(GOOGLE_JWKS);
  if (!res.ok) throw new Error("jwks_unavailable");
  const body = await res.json();
  jwksCache.keys = body.keys || [];
  jwksCache.until = now + 60 * 60 * 1000;
  return jwksCache.keys;
}

function pemFromJwk(jwk) {
  return crypto.subtle.importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
}

export async function verifyIdToken(idToken, { audience, nonce }) {
  const parts = String(idToken || "").split(".");
  if (parts.length !== 3) throw new Error("id_token_malformed");
  const [h64, p64, s64] = parts;
  const header = JSON.parse(new TextDecoder().decode(fromB64url(h64)));
  const payload = JSON.parse(new TextDecoder().decode(fromB64url(p64)));
  if (header.alg !== "RS256" || !header.kid) throw new Error("id_token_alg");
  const keys = await googleKeys();
  const jwk = keys.find((k) => k.kid === header.kid);
  if (!jwk) throw new Error("id_token_kid");
  const key = await pemFromJwk(jwk);
  const ok = await crypto.subtle.verify(
    "RSASSA-PKCS1-v1_5",
    key,
    fromB64url(s64),
    new TextEncoder().encode(`${h64}.${p64}`),
  );
  if (!ok) throw new Error("id_token_sig");
  const iss = payload.iss;
  if (iss !== GOOGLE_ISS && iss !== "accounts.google.com") throw new Error("id_token_iss");
  const aud = payload.aud;
  const audiences = Array.isArray(aud) ? aud : [aud];
  if (!audiences.includes(audience)) throw new Error("id_token_aud");
  const now = Math.floor(Date.now() / 1000);
  if (typeof payload.exp !== "number" || payload.exp < now - 30) throw new Error("id_token_exp");
  if (nonce && payload.nonce !== nonce) throw new Error("id_token_nonce");
  if (!payload.sub) throw new Error("id_token_sub");
  return {
    sub: String(payload.sub),
    email: typeof payload.email === "string" ? payload.email : "",
    name: typeof payload.name === "string" ? payload.name : "",
    picture: typeof payload.picture === "string" && payload.picture.startsWith("https://") ? payload.picture : "",
    email_verified: Boolean(payload.email_verified),
  };
}

async function exchangeCode(client, code, redirectUri) {
  const body = new URLSearchParams({
    code,
    client_id: client.id,
    client_secret: client.secret,
    redirect_uri: redirectUri,
    grant_type: "authorization_code",
  });
  const res = await fetch(GOOGLE_TOKEN, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body,
  });
  if (!res.ok) throw new Error("token_exchange");
  const json = await res.json();
  if (!json.id_token) throw new Error("id_token_missing");
  return json.id_token;
}

async function exchangeBroker(broker, code, redirectUri, state) {
  const res = await fetch(`${broker.base}/token`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${broker.key}`,
      "content-type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify({ code, redirect_uri: redirectUri, state }),
  });
  if (!res.ok) throw new Error("broker_exchange");
  const json = await res.json();
  if (json.id_token) return { id_token: json.id_token, profile: null };
  if (json.sub) {
    return {
      id_token: null,
      profile: {
        sub: String(json.sub),
        email: typeof json.email === "string" ? json.email : "",
        name: typeof json.name === "string" ? json.name : "",
      },
    };
  }
  throw new Error("broker_profile");
}

function failRedirect() {
  return redirect("/?auth=failed");
}

export async function finishGoogle(request, env, url) {
  const mode = signInMode(env);
  if (!mode) return notConfigured(request);
  if (!env.DB) return failRedirect();
  const err = url.searchParams.get("error");
  if (err) return failRedirect();
  const code = url.searchParams.get("code") || "";
  const state = url.searchParams.get("state") || "";
  const postedToken = url.searchParams.get("id_token") || "";
  if (!state || (!code && !postedToken)) return failRedirect();
  const saved = await takeState(env, state);
  if (!saved) return failRedirect();
  const callback = callbackUrl(request.url);
  try {
    let profile;
    if (saved.mode === "direct" || (mode === "direct" && postedToken)) {
      const client = ownGoogleClient(env);
      if (!client) return notConfigured(request);
      const idToken = postedToken || (await exchangeCode(client, code, callback));
      // Direct flow: Google echoes the nonce we sent. Compare that claim to
      // the raw nonce stored with the state (the hash is only a second check).
      const nonce = saved.mode === "direct" ? saved.nonce : undefined;
      profile = await verifyIdToken(idToken, { audience: client.id, nonce });
      if (saved.mode === "direct") {
        if (!saved.nonce) throw new Error("id_token_nonce");
        const got = await sha256hex(saved.nonce);
        if (got !== saved.nonce_hash) throw new Error("id_token_nonce");
      }
    } else {
      const broker = brokerConfig(env);
      if (!broker) return notConfigured(request);
      if (postedToken) {
        const client = ownGoogleClient(env);
        profile = await verifyIdToken(postedToken, { audience: client ? client.id : undefined, nonce: undefined });
      } else {
        const exchanged = await exchangeBroker(broker, code, callback, state);
        if (exchanged.id_token) {
          const client = ownGoogleClient(env);
          profile = await verifyIdToken(exchanged.id_token, { audience: client ? client.id : broker.base, nonce: undefined });
        } else {
          profile = exchanged.profile;
        }
      }
    }
    const session = await issueSession(env, request.url, profile);
    return redirect(safeReturn(saved.return_to), { "set-cookie": [session.cookie, session.hintCookie] });
  } catch (error) {
    console.warn(`google-auth-callback: ${error?.message ?? error}`);
    return failRedirect();
  }
}

export function authConfig(env) {
  const mode = signInMode(env);
  return new Response(JSON.stringify({ sign_in_ready: Boolean(mode), provider: mode ? "google" : null }), {
    status: 200,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

export async function authMe(request, env) {
  const session = await sessionFromRequest(request, env);
  if (!session) {
    return new Response(JSON.stringify({ signedIn: false }), {
      status: 401,
      headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
    });
  }
  let picture = null;
  if (env.DB && session.sub) {
    const row = await env.DB.prepare("SELECT picture FROM google_users WHERE sub = ? LIMIT 1")
      .bind(session.sub)
      .first()
      .catch(() => null);
    if (row && typeof row.picture === "string" && row.picture.startsWith("https://")) {
      picture = row.picture;
    }
  }
  let ent = await accountEntitlements(env, session.email);
  if (ent.plan === "free" && session.email) {
    const refreshed = await confirmCheckout(env, session.email).catch(() => null);
    if (refreshed && !refreshed.error) ent = refreshed;
  }
  return new Response(
    JSON.stringify({
      signedIn: true,
      user: {
        email: session.email || "",
        name: session.name || null,
        picture,
      },
      email: session.email,
      name: session.name,
      sub: session.sub,
      plan: ent.plan,
      planName: ent.planName,
      subscription: ent.subscription,
      minutes: ent.minutes,
    }),
    {
      status: 200,
      headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
    },
  );
}

export async function authLogout(request, env) {
  if (env.DB) {
    const token = readCookie(request, SESSION_COOKIE);
    if (token) {
      await ensureTables(env);
      const tokenHash = await sha256hex(token);
      await env.DB.prepare("DELETE FROM shipsite_sessions WHERE token_hash = ?").bind(tokenHash).run();
    }
  }
  const headers = new Headers({ "cache-control": "no-store" });
  headers.append("Set-Cookie", sessionCookie("", request.url, 0));
  headers.append("Set-Cookie", hintCookie("", request.url, 0));
  if (wantsJson(request)) {
    headers.set("content-type", "application/json; charset=utf-8");
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers });
  }
  headers.set("Location", "/");
  return new Response(null, { status: 302, headers });
}

// Silence unused helper warning in environments that tree-shake differently.
void b64urlJson;
