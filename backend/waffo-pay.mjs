// Waffo Pancake checkout for this site. Amounts are the ones the pricing page
// shows (the owner set them). Preview charges with PAYMENT_TEST_* keys; production
// charges with PAYMENT_*. The webhook is registered on the live site only.

import { WaffoPancake, BillingPeriod, CouponDuration, CouponDiscountType } from "@waffo/pancake-ts";
import { readSession, sha256hex } from "./google-auth.mjs";

const TIERS = {
  creator: {
    id: "creator",
    name: "Creator",
    kind: "subscription",
    amount: "9.00",
    period: "month",
    billingPeriod: BillingPeriod.Monthly,
    introAmount: "4.50",
    minutes: 600,
  },
  creator_yearly: {
    id: "creator_yearly",
    name: "Creator yearly",
    kind: "subscription",
    amount: "90.00",
    period: "year",
    billingPeriod: BillingPeriod.Yearly,
    introAmount: null,
    minutes: 600,
  },
  studio: {
    id: "studio",
    name: "Studio",
    kind: "subscription",
    amount: "15.00",
    period: "month",
    billingPeriod: BillingPeriod.Monthly,
    introAmount: "7.50",
    minutes: 1200,
  },
  studio_yearly: {
    id: "studio_yearly",
    name: "Studio yearly",
    kind: "subscription",
    amount: "150.00",
    period: "year",
    billingPeriod: BillingPeriod.Yearly,
    introAmount: null,
    minutes: 1200,
  },
  minutes_200: {
    id: "minutes_200",
    name: "200 minutes",
    kind: "onetime",
    amount: "19.00",
    period: "once",
    introAmount: null,
    minutes: 200,
  },
};

const SUBSCRIPTION_EVENTS = new Set([
  "subscription.activated",
  "subscription.payment_succeeded",
  "subscription.payment_failed",
  "subscription.canceled",
  "subscription.cancelled",
  "subscription.expired",
  "subscription.updated",
  "order.completed",
  "order.refunded",
  "payment.refunded",
  "refund.succeeded",
]);

function projectId(env) {
  const id = String(env.SHIPSITE_PROJECT_ID ?? "").trim();
  if (!id) throw new Error("project_unset");
  return id;
}

export function payMode(env) {
  return env.SHIPSITE_ENVIRONMENT === "production" ? "live" : "test";
}

export function payKeys(env) {
  const live = payMode(env) === "live";
  const merchantId = String(live ? env.PAYMENT_MERCHANT_ID : env.PAYMENT_TEST_MERCHANT_ID ?? "").trim();
  const privateKey = String(live ? env.PAYMENT_PRIVATE_KEY : env.PAYMENT_TEST_PRIVATE_KEY ?? "").trim();
  if (!merchantId || !privateKey) return null;
  return { merchantId, privateKey, live };
}

export function payClient(env) {
  const keys = payKeys(env);
  if (!keys) return null;
  return new WaffoPancake({
    merchantId: keys.merchantId,
    privateKey: keys.privateKey,
    environment: keys.live ? "prod" : "test",
  });
}

function originOf(request, env) {
  const configured = String(env.NEXT_PUBLIC_SITE_URL ?? "").replace(/\/$/, "");
  if (configured) return configured;
  return new URL(request.url).origin;
}

function wantsHtml(request) {
  const mode = request.headers.get("sec-fetch-mode") || "";
  if (mode === "navigate") return true;
  const accept = request.headers.get("accept") || "";
  return accept.includes("text/html");
}

function htmlPage(title, body, status = 200) {
  return new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title></head><body><main><h1>${title}</h1>${body}</main></body></html>`,
    { status, headers: { "content-type": "text/html; charset=utf-8" } },
  );
}

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

function tierOf(plan) {
  return TIERS[String(plan || "").trim()] || null;
}

function metaMatch(meta, env) {
  if (!meta || typeof meta !== "object") return false;
  return String(meta.shipsite_project_id || "") === projectId(env);
}

function productIdOf(product) {
  return product?.id || product?.productId || product?.shortId || null;
}

function priceAmountOf(product, tier) {
  const prices = product?.prices || product?.price || null;
  const usd = prices?.USD || prices?.usd || null;
  if (!usd) return null;
  const amount = typeof usd === "string" ? usd : usd.amount;
  return amount == null ? null : Number(amount).toFixed(2);
}

async function listAll(client, kind) {
  const service = kind === "subscription" ? client.subscriptionProducts : client.onetimeProducts;
  const found = [];
  let cursor;
  for (let page = 0; page < 20; page += 1) {
    const result = await service.list(cursor ? { cursor, limit: 100 } : { limit: 100 });
    const items = result?.data || result?.items || result?.products || [];
    found.push(...items);
    cursor = result?.nextCursor || result?.cursor || null;
    if (!cursor || items.length === 0) break;
  }
  return found;
}

export async function ensureCatalog(env) {
  const client = payClient(env);
  if (!client) return { ready: false, products: {} };
  const project = projectId(env);
  const products = {};
  const existing = {
    subscription: await listAll(client, "subscription"),
    onetime: await listAll(client, "onetime"),
  };
  for (const tier of Object.values(TIERS)) {
    const pool = existing[tier.kind];
    const match = pool.find((item) => {
      const meta = item.metadata || {};
      return metaMatch(meta, env) && String(meta.shipsite_tier_id || "") === tier.id && priceAmountOf(item, tier) === tier.amount;
    });
    if (match) {
      products[tier.id] = productIdOf(match);
      continue;
    }
    const metadata = { shipsite_project_id: project, shipsite_tier_id: tier.id, shipsite_minutes: String(tier.minutes) };
    const created = tier.kind === "subscription"
      ? await client.subscriptionProducts.create({
          name: tier.name,
          description: `${tier.name} on Tiktok Transcript`,
          billingPeriod: tier.billingPeriod,
          prices: { USD: { amount: tier.amount, taxCategory: "saas" } },
          metadata,
        })
      : await client.onetimeProducts.create({
          name: tier.name,
          description: `${tier.name} on Tiktok Transcript`,
          prices: { USD: { amount: tier.amount, taxCategory: "saas" } },
          metadata,
        });
    const id = productIdOf(created) || productIdOf(created?.data);
    if (!id) throw new Error(`product_uncreated:${tier.id}`);
    products[tier.id] = id;
    if (typeof client.subscriptionProducts.publish === "function" && tier.kind === "subscription") {
      await client.subscriptionProducts.publish({ id }).catch(() => null);
    }
    if (typeof client.onetimeProducts.publish === "function" && tier.kind === "onetime") {
      await client.onetimeProducts.publish({ id }).catch(() => null);
    }
  }
  return { ready: true, products, client };
}

async function couponFor(client, env, tier, productId) {
  if (!tier.introAmount) return null;
  const project = projectId(env);
  const code = `INTRO_${tier.id}_${project.replace(/[^A-Za-z0-9]/g, "").slice(-8)}`.slice(0, 32);
  const list = client.coupons?.list ? await client.coupons.list({ limit: 100 }).catch(() => null) : null;
  const items = list?.data || list?.items || [];
  const found = items.find((item) => {
    const meta = item.metadata || {};
    return String(meta.shipsite_project_id || "") === project && String(meta.shipsite_tier_id || "") === tier.id && String(meta.shipsite_intro || "") === tier.introAmount;
  });
  if (found) return found.code || found.id || code;
  const off = (Number(tier.amount) - Number(tier.introAmount)).toFixed(2);
  const created = await client.coupons.create({
    code,
    name: `${tier.name} first period`,
    discountType: CouponDiscountType.Fixed,
    discountValue: off,
    duration: CouponDuration.Once,
    currency: "USD",
    productIds: [productId],
    firstTimeTransaction: true,
    metadata: {
      shipsite_project_id: project,
      shipsite_tier_id: tier.id,
      shipsite_intro: tier.introAmount,
    },
  });
  return created?.code || created?.id || code;
}

async function buyerHasPaid(env, email) {
  if (!env.DB || !email) return false;
  const row = await env.DB.prepare(
    "SELECT id FROM shipsite_purchases WHERE lower(email) = lower(?) AND project_id = ? LIMIT 1",
  ).bind(email, projectId(env)).first();
  return Boolean(row);
}

export async function payStatus(env) {
  const keys = payKeys(env);
  const mode = payMode(env);
  let products = {};
  if (keys) {
    try {
      const catalog = await ensureCatalog(env);
      products = catalog.products;
    } catch {
      products = {};
    }
  }
  return {
    keysBound: Boolean(keys),
    mode: mode === "live" ? "live" : "test",
    project: env.SHIPSITE_PROJECT_ID ?? null,
    products,
  };
}

export async function handleCheckout(request, env, url) {
  const keys = payKeys(env);
  if (!keys) {
    return htmlPage("Plans are not on sale", "<p>Checkout is not connected yet.</p><p><a href=\"/pricing/\">Back to pricing</a></p>", 503);
  }
  const tier = tierOf(url.searchParams.get("plan"));
  if (!tier) return htmlPage("Unknown plan", "<p>That plan is not sold here.</p><p><a href=\"/pricing/\">See the plans</a></p>", 404);
  const session = await readSession(request, env);
  if (!session?.email) {
    const back = `/api/pay/checkout?plan=${encodeURIComponent(tier.id)}`;
    const start = `/api/auth/google/start?returnTo=${encodeURIComponent(back)}`;
    if (wantsHtml(request)) return Response.redirect(new URL(start, url.origin).toString(), 302);
    return json({ error: "sign_in_required", start }, 401);
  }
  const catalog = await ensureCatalog(env);
  const productId = catalog.products[tier.id];
  if (!productId) return htmlPage("Checkout is not ready", "<p>This plan is not ready to sell yet.</p>", 503);
  const origin = originOf(request, env);
  const returning = await buyerHasPaid(env, session.email);
  let coupon;
  if (tier.introAmount && !returning) {
    coupon = await couponFor(catalog.client, env, tier, productId);
  }
  const params = {
    productId,
    successUrl: `${origin}/pricing/?checkout=success`,
    cancelUrl: `${origin}/pricing/?checkout=cancel`,
    customerEmail: session.email,
    metadata: {
      shipsite_project_id: projectId(env),
      shipsite_tier_id: tier.id,
      shipsite_amount_usd: tier.introAmount && !returning ? tier.introAmount : tier.amount,
    },
  };
  if (coupon) params.couponCode = coupon;
  const created = await catalog.client.checkout.createSession(params);
  const action = created?.url || created?.checkoutUrl || created?.data?.url || created?.data?.checkoutUrl;
  if (!action) return htmlPage("Checkout is not ready", "<p>The payment page did not open. Try again from pricing.</p>", 502);
  if (wantsHtml(request)) return Response.redirect(action, 302);
  return json({ url: action, plan: tier.id });
}

export async function handlePortal(request, env, url) {
  const keys = payKeys(env);
  if (!keys) return htmlPage("Billing is not connected", "<p><a href=\"/pricing/\">Back to pricing</a></p>", 503);
  const session = await readSession(request, env);
  if (!session?.email) {
    const start = `/api/auth/google/start?returnTo=${encodeURIComponent("/api/pay/portal")}`;
    if (wantsHtml(request)) return Response.redirect(new URL(start, url.origin).toString(), 302);
    return json({ error: "sign_in_required" }, 401);
  }
  const client = payClient(env);
  const origin = originOf(request, env);
  const link = await client.portal.createPortalLink({
    customerEmail: session.email,
    returnUrl: `${origin}/pricing/`,
  });
  const action = link?.url || link?.managementUrl || link?.data?.url;
  if (!action) return htmlPage("Billing portal is not ready", "<p><a href=\"/pricing/\">Back to pricing</a></p>", 502);
  if (wantsHtml(request)) return Response.redirect(action, 302);
  return json({ url: action });
}

function eventName(event) {
  return String(event?.type || event?.eventType || event?.name || "");
}

function eventData(event) {
  return event?.data || event?.payload || event || {};
}

async function recordPurchase(env, { email, tierId, amountUsd, eventId, kind }) {
  if (!env.DB) return;
  await env.DB.prepare(
    "INSERT OR IGNORE INTO shipsite_purchases (id, email, project_id, tier_id, amount_usd, kind, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
  ).bind(eventId, email || "", projectId(env), tierId, amountUsd, kind, new Date().toISOString()).run();
  await env.DB.prepare(
    "INSERT INTO shipsite_events (id, name, path, props, occurred_at, sid) VALUES (?, ?, ?, ?, ?, ?)",
  ).bind(
    `pay_${eventId}`.slice(0, 64),
    kind === "refund" ? "refund" : "purchase",
    "/api/pay/webhook",
    JSON.stringify({ plan: tierId, amount_usd: amountUsd, test: payMode(env) !== "live" }),
    new Date().toISOString(),
    null,
  ).run();
  if (kind !== "refund" && email && tierId) {
    await env.DB.prepare(
      "INSERT INTO shipsite_entitlements (email, project_id, tier_id, active, updated_at) VALUES (?, ?, ?, 1, ?) ON CONFLICT(email, project_id) DO UPDATE SET tier_id = excluded.tier_id, active = 1, updated_at = excluded.updated_at",
    ).bind(email.toLowerCase(), projectId(env), tierId, new Date().toISOString()).run();
  }
}

export async function handleWebhook(request, env) {
  if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
  if (payMode(env) !== "live") return json({ error: "preview_webhook" }, 404);
  const client = payClient(env);
  if (!client) return json({ error: "not_configured" }, 503);
  const raw = await request.text();
  const signature = request.headers.get("x-signature") || request.headers.get("X-Signature") || "";
  let event;
  try {
    event = client.webhook.verify(raw, signature, { environment: "prod" });
  } catch {
    return json({ error: "bad_signature" }, 400);
  }
  const name = eventName(event);
  if (!SUBSCRIPTION_EVENTS.has(name) && !name.includes("refund") && !name.includes("completed") && !name.includes("succeeded")) {
    return json({ ok: true, ignored: name });
  }
  const data = eventData(event);
  const id = String(event?.id || data.orderId || data.eventId || await sha256hex(raw)).slice(0, 80);
  const meta = data.metadata || {};
  const tierId = String(meta.shipsite_tier_id || data.tierId || "");
  const amount = Number(meta.shipsite_amount_usd || data.amount || data.amountUsd || 0);
  const email = String(data.buyerEmail || data.customerEmail || data.email || "");
  const refund = name.includes("refund");
  if (name.includes("cancel") || name.includes("expired") || name.includes("failed")) {
    if (env.DB && email) {
      await env.DB.prepare(
        "UPDATE shipsite_entitlements SET active = 0, updated_at = ? WHERE lower(email) = lower(?) AND project_id = ?",
      ).bind(new Date().toISOString(), email, projectId(env)).run();
    }
  } else if (tierId) {
    await recordPurchase(env, { email, tierId, amountUsd: amount, eventId: id, kind: refund ? "refund" : "purchase" });
  }
  return json({ ok: true });
}

export function planForEmailQuery() {
  return "SELECT tier_id, active FROM shipsite_entitlements WHERE lower(email) = lower(?) AND project_id = ?";
}

export { TIERS };
