// Waffo Pancake checkout for this site. Amounts are the ones the pricing page
// shows (the owner set them). Preview charges with PAYMENT_TEST_* keys; production
// charges with PAYMENT_*. The webhook is registered on the live site only.

import {
  WaffoPancake,
  BillingPeriod,
  CouponDuration,
  CouponDiscountType,
  Environment,
  TaxCategory,
  verifyWebhook,
} from "@waffo/pancake-ts";
import { sessionFromRequest as readSession, sha256hex } from "./google-auth.mjs";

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

// QA and the pricing contract address the annual and pack tiers by these ids.
// They sell the same products as the page's own names.
const PLAN_ALIASES = {
  "creator-annual": "creator_yearly",
  "studio-annual": "studio_yearly",
  "pack-200": "minutes_200",
};

const GRANT_EVENTS = new Set([
  "subscription.activated",
  "subscription.payment_succeeded",
  "order.completed",
  "payment.succeeded",
  "checkout.completed",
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
    environment: keys.live ? Environment.Prod : Environment.Test,
  });
}

function originOf(request, env) {
  // A preview (and the dev Worker) charges on the host the visitor is on.
  // Production's configured origin is the public site, not this request's host.
  if (String(env.SHIPSITE_ENVIRONMENT ?? "") !== "production") {
    return new URL(request.url).origin;
  }
  const configured = String(env.NEXT_PUBLIC_SITE_URL ?? "").replace(/\/$/, "");
  if (configured) return configured;
  return new URL(request.url).origin;
}

function wantsHtml(request) {
  const mode = request.headers.get("sec-fetch-mode") || "";
  if (mode === "navigate" || mode === "nested-navigate") return true;
  const accept = request.headers.get("accept") || "";
  if (accept.includes("text/html")) return true;
  // A browser opening a link with no Accept still expects a page, not JSON.
  return !accept.includes("application/json");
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
  const key = String(plan || "").trim();
  return TIERS[key] || TIERS[PLAN_ALIASES[key]] || null;
}

function storeIdOf(env) {
  const id = String(env.WAFFO_STORE_ID ?? "").trim();
  if (!id) throw new Error("store_unset");
  return id;
}

function pageItems(result) {
  if (Array.isArray(result)) return result;
  return result?.data || result?.items || result?.products || result?.coupons || [];
}

function metaOf(item) {
  return item?.metadata && typeof item.metadata === "object" ? item.metadata : {};
}

function productIdOf(product) {
  return product?.id || product?.productId || null;
}

function priceAmountOf(product) {
  const prices = product?.prices || null;
  const usd = prices?.USD || prices?.usd || null;
  if (!usd) return null;
  const amount = typeof usd === "string" ? usd : usd.amount;
  return amount == null ? null : Number(amount).toFixed(2);
}

function priceOf(amount) {
  return { USD: { amount, taxCategory: TaxCategory.Saas } };
}

function ours(item, env, tierId) {
  const meta = metaOf(item);
  return String(meta.shipsite_project_id || "") === projectId(env)
    && String(meta.shipsite_tier_id || "") === tierId;
}

async function listAll(list, storeId) {
  const found = [];
  let cursor;
  for (let page = 0; page < 20; page += 1) {
    const params = cursor ? { storeId, cursor, limit: 100 } : { storeId, limit: 100 };
    const result = await list(params);
    const items = pageItems(result);
    found.push(...items);
    cursor = result?.nextCursor || result?.cursor || null;
    if (!cursor || items.length === 0) break;
  }
  return found;
}

async function listCatalog(resource, storeId) {
  if (typeof resource.list === "function") return listAll((params) => resource.list(params), storeId);
  if (typeof resource.listProducts === "function") return listAll((params) => resource.listProducts(params), storeId);
  return [];
}

export async function ensureCatalog(env) {
  const client = payClient(env);
  if (!client) return { ready: false, products: {} };
  const project = projectId(env);
  const storeId = storeIdOf(env);
  const products = {};
  const existing = {
    subscription: await listCatalog(client.subscriptionProducts, storeId),
    onetime: await listCatalog(client.onetimeProducts, storeId),
  };
  for (const tier of Object.values(TIERS)) {
    const match = existing[tier.kind].find((item) => ours(item, env, tier.id) && priceAmountOf(item) === tier.amount);
    if (match) {
      products[tier.id] = productIdOf(match);
      continue;
    }
    const metadata = {
      shipsite_project_id: project,
      shipsite_tier_id: tier.id,
      shipsite_minutes: String(tier.minutes),
    };
    const created = tier.kind === "subscription"
      ? await client.subscriptionProducts.create({
          storeId,
          name: tier.name,
          description: `${tier.name} on Tiktok Transcript`,
          billingPeriod: tier.billingPeriod,
          prices: priceOf(tier.amount),
          metadata,
        })
      : await client.onetimeProducts.create({
          storeId,
          name: tier.name,
          description: `${tier.name} on Tiktok Transcript`,
          prices: priceOf(tier.amount),
          metadata,
        });
    const product = created?.product || created?.data || created;
    const id = productIdOf(product);
    if (!id) throw new Error(`product_uncreated:${tier.id}`);
    products[tier.id] = id;
    if (tier.kind === "subscription") {
      await client.subscriptionProducts.publish({ id });
    } else {
      await client.onetimeProducts.publish({ id });
    }
  }
  return { ready: true, products, client, storeId };
}

async function introCouponId(client, env, tier) {
  if (!tier.introAmount) return null;
  const project = projectId(env);
  const storeId = storeIdOf(env);
  const off = (Number(tier.amount) - Number(tier.introAmount)).toFixed(2);
  const items = typeof client.coupons?.list === "function"
    ? await listAll((params) => client.coupons.list(params), storeId)
    : [];
  const found = items.find((item) => {
    const meta = metaOf(item);
    return String(meta.shipsite_project_id || "") === project
      && String(meta.shipsite_tier_id || "") === tier.id
      && String(meta.shipsite_intro || "") === tier.introAmount
      && item.status !== "archived";
  });
  if (found?.id) return found.id;
  const created = await client.coupons.create({
    storeId,
    name: `${tier.name} first period`.slice(0, 64),
    code: `INTRO${tier.id.replace(/[^a-z0-9]/gi, "").slice(0, 24).toUpperCase()}`,
    discount: { type: CouponDiscountType.FixedAmount, amountOff: { USD: off } },
    duration: CouponDuration.Once,
    promotionCodes: [{
      code: `FIRST${tier.id.replace(/[^a-z0-9]/gi, "").slice(0, 20).toUpperCase()}`,
      restrictions: { firstTimeTransaction: true },
    }],
  }, { idempotencyKey: `intro-${project}-${tier.id}-${tier.introAmount}` });
  return created?.coupon?.id || created?.id || null;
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

function notOnSale(request) {
  if (wantsHtml(request)) {
    return htmlPage(
      "Plans are not on sale",
      "<p>Checkout is not connected yet. Come back when plans are on sale, or start free on this device.</p><p><a href=\"/pricing/\">Back to pricing</a></p>",
      200,
    );
  }
  return json({ error: "not_on_sale", keysBound: false }, 503);
}

async function openCheckout(env, request, tier, session) {
  const catalog = await ensureCatalog(env);
  const productId = catalog.products?.[tier.id];
  if (!productId || !catalog.client) return null;
  const origin = originOf(request, env);
  const returning = session?.email ? await buyerHasPaid(env, session.email) : false;
  const intro = Boolean(tier.introAmount && !returning);
  const params = {
    productId,
    currency: "USD",
    successUrl: `${origin}/pricing/?checkout=success`,
    cancelUrl: `${origin}/pricing/?checkout=cancel`,
    metadata: {
      shipsite_project_id: projectId(env),
      shipsite_tier_id: tier.id,
      shipsite_amount_usd: intro ? tier.introAmount : tier.amount,
    },
  };
  if (intro) {
    const couponId = await introCouponId(catalog.client, env, tier);
    if (couponId) params.couponId = couponId;
  }
  if (session?.email) {
    const created = await catalog.client.checkout.authenticated.create({
      ...params,
      buyerIdentity: session.sub || session.email,
      buyerEmail: session.email,
    });
    return created?.checkoutUrl || created?.url || null;
  }
  const created = await catalog.client.checkout.anonymous.create(params);
  return created?.checkoutUrl || created?.url || null;
}

export async function handleCheckout(request, env, url) {
  const tier = tierOf(url.searchParams.get("plan"));
  if (!tier) return htmlPage("Unknown plan", "<p>That plan is not sold here.</p><p><a href=\"/pricing/\">See the plans</a></p>", 404);
  const keys = payKeys(env);
  if (!keys) return notOnSale(request);
  const session = await readSession(request, env);
  // A signed-out buy still opens Waffo's hosted checkout (anonymous session).
  // A signed-in buy uses the account's identity. Either way a browser click
  // is a redirect, never an error page.
  let action;
  try {
    action = await openCheckout(env, request, tier, session);
  } catch (error) {
    const detail = error instanceof Error ? error.message : "checkout_failed";
    if (wantsHtml(request)) {
      return htmlPage(
        "Checkout did not open",
        `<p>The payment page did not open (${detail}).</p><p><a href="/pricing/">Back to pricing</a></p>`,
        200,
      );
    }
    return json({ error: "checkout_failed", detail }, 502);
  }
  if (!action) {
    if (wantsHtml(request)) {
      return htmlPage("Checkout is not ready", "<p>This plan is not ready to sell yet.</p><p><a href=\"/pricing/\">Back to pricing</a></p>", 200);
    }
    return json({ error: "checkout_not_ready" }, 503);
  }
  if (wantsHtml(request)) return Response.redirect(action, 302);
  return json({ url: action, plan: tier.id });
}

export async function handlePortal(request, env, url) {
  const session = await readSession(request, env);
  if (!session?.email) {
    const start = `/api/auth/google/start?returnTo=${encodeURIComponent("/api/pay/portal")}`;
    if (wantsHtml(request)) return Response.redirect(new URL(start, url.origin).toString(), 302);
    return json({ error: "sign_in_required", start }, 401);
  }
  const keys = payKeys(env);
  if (!keys) return notOnSale(request);
  const client = payClient(env);
  let action = null;
  try {
    const link = await client.auth.createCustomerPortalLink({
      storeId: storeIdOf(env),
      buyerIdentity: session.sub || session.email,
    });
    action = link?.portalUrl || link?.url || null;
  } catch {
    action = null;
  }
  if (!action) {
    if (wantsHtml(request)) {
      return htmlPage(
        "Billing portal is not ready",
        "<p>Sign in with the Google account you paid with, then open Cancel anytime again. If you already paid, the receipt is in that account's email.</p><p><a href=\"/pricing/\">Back to pricing</a></p>",
        200,
      );
    }
    return json({ error: "portal_not_ready" }, 502);
  }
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
  const raw = await request.text();
  const signature = request.headers.get("x-waffo-signature") || request.headers.get("X-Waffo-Signature") || "";
  const live = payMode(env) === "live";
  const override = String(
    live
      ? (env.WAFFO_WEBHOOK_PROD_PUBLIC_KEY || env.PAYMENT_WEBHOOK_PUBLIC_KEY || "")
      : (env.WAFFO_WEBHOOK_TEST_PUBLIC_KEY || env.PAYMENT_WEBHOOK_PUBLIC_KEY || ""),
  ).trim();
  let event;
  try {
    event = verifyWebhook(raw, signature, {
      environment: live ? "prod" : "test",
      ...(override ? { publicKey: override } : {}),
    });
  } catch {
    return json({ error: "bad_signature" }, 400);
  }
  const name = eventName(event);
  const data = eventData(event);
  const id = String(event?.id || data.orderId || data.eventId || await sha256hex(raw)).slice(0, 80);
  const meta = data.metadata || {};
  const tierId = String(meta.shipsite_tier_id || data.tierId || "");
  const amount = Number(meta.shipsite_amount_usd || data.amount || data.amountUsd || 0);
  const email = String(data.buyerEmail || data.customerEmail || data.email || "");
  const refund = name.includes("refund");
  const ended = name.includes("cancel") || name.includes("expired") || name.includes("failed");
  if (ended) {
    if (env.DB && email) {
      await env.DB.prepare(
        "UPDATE shipsite_entitlements SET active = 0, updated_at = ? WHERE lower(email) = lower(?) AND project_id = ?",
      ).bind(new Date().toISOString(), email, projectId(env)).run();
    }
  } else if (tierId && (refund || GRANT_EVENTS.has(name) || name.includes("completed") || name.includes("succeeded"))) {
    await recordPurchase(env, { email, tierId, amountUsd: amount, eventId: id, kind: refund ? "refund" : "purchase" });
  }
  return json({ ok: true });
}

export function planForEmailQuery() {
  return "SELECT tier_id, active FROM shipsite_entitlements WHERE lower(email) = lower(?) AND project_id = ?";
}

export { TIERS };
