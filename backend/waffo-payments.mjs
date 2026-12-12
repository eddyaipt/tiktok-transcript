// Waffo Pancake checkout, customer portal, subscription sync, and webhook handler.
// Single shared Waffo store: STO_58GUJQx5f7olZ7p3w3C9BG across live (production) & test (preview).

import { WaffoPancake, verifyWebhook } from "@waffo/pancake-ts";

export const SHARED_STORE_ID = "STO_58GUJQx5f7olZ7p3w3C9BG";

export const PLAN_CATALOG = {
  free: {
    id: "free",
    name: "Free",
    priceUsd: 0,
    period: null,
    minutes: 0,
    isSubscription: false,
  },
  creator: {
    id: "creator",
    name: "Creator",
    priceUsd: 9,
    period: "month",
    minutes: 600,
    isSubscription: true,
    productIds: {
      live: "PROD_4n3k57WAORFn4Rmnzm8u4B",
      test: "PROD_6l3FpzIsEb18e7oYDf9mo3",
    },
  },
  "creator-annual": {
    id: "creator-annual",
    name: "Creator yearly",
    priceUsd: 90,
    period: "year",
    minutes: 600,
    isSubscription: true,
    productIds: {
      live: "PROD_1nyWYOg5wXKpYury0R17UU",
      test: "PROD_3jpqjn9x1zryNTboFdV9RV",
    },
  },
  studio: {
    id: "studio",
    name: "Studio",
    priceUsd: 15,
    period: "month",
    minutes: 1200,
    isSubscription: true,
    productIds: {
      live: "PROD_3iuEowIbf6naax29m9VCEh",
      test: "PROD_0YhI4jrUFInmajf6yjoimH",
    },
  },
  "studio-annual": {
    id: "studio-annual",
    name: "Studio yearly",
    priceUsd: 150,
    period: "year",
    minutes: 1200,
    isSubscription: true,
    productIds: {
      live: "PROD_0ZTXByAD6KVLKrp1sz0rsy",
      test: "PROD_3v8xmyKMLxXw0KA17nQTIM",
    },
  },
  "pack-200": {
    id: "pack-200",
    name: "200 minutes",
    priceUsd: 19,
    period: "once",
    minutes: 200,
    isSubscription: false,
    productIds: {
      live: "PROD_1hFiaZyQooPnZTRf5woxYR",
      test: "PROD_3nB0Cy4sekAQzwnEkvrxqJ",
    },
  },
};

export function isProductionCharge(env) {
  return String(env?.SHIPSITE_ENVIRONMENT || "").trim() === "production";
}

export function waffoCredentials(env) {
  const prod = isProductionCharge(env);
  if (prod) {
    return {
      environment: "prod",
      mode: "live",
      merchantId: String(env?.PAYMENT_MERCHANT_ID || "").trim(),
      privateKey: String(env?.PAYMENT_PRIVATE_KEY || "").trim(),
      apiKey: String(env?.PAYMENT_API_KEY || "").trim(),
    };
  }
  return {
    environment: "test",
    mode: "test",
    merchantId: String(env?.PAYMENT_TEST_MERCHANT_ID || "").trim(),
    privateKey: String(env?.PAYMENT_TEST_PRIVATE_KEY || "").trim(),
    apiKey: String(env?.PAYMENT_TEST_API_KEY || "").trim(),
  };
}

export function makeWaffoClient(env) {
  const cred = waffoCredentials(env);
  if (cred.merchantId && cred.privateKey) {
    return {
      client: new WaffoPancake({
        merchantId: cred.merchantId,
        privateKey: cred.privateKey,
        environment: cred.environment,
      }),
      cred,
    };
  }
  if (cred.apiKey) {
    return {
      client: new WaffoPancake({
        apiKey: cred.apiKey,
        environment: cred.environment,
      }),
      cred,
    };
  }
  return { client: null, cred };
}

export function resolvePlan(planOrProduct) {
  const key = String(planOrProduct || "").trim();
  if (!key) return null;
  if (PLAN_CATALOG[key]) return PLAN_CATALOG[key];
  const lower = key.toLowerCase();
  if (PLAN_CATALOG[lower]) return PLAN_CATALOG[lower];
  for (const plan of Object.values(PLAN_CATALOG)) {
    if (!plan.productIds) continue;
    if (plan.productIds.live === key || plan.productIds.test === key) {
      return plan;
    }
  }
  return null;
}

export function productIdForPlan(plan, mode) {
  if (!plan || !plan.productIds) return null;
  return mode === "live" ? plan.productIds.live : plan.productIds.test;
}

export async function ensurePaymentTables(env) {
  if (!env?.DB) return;
  await env.DB.batch([
    env.DB.prepare(
      "CREATE TABLE IF NOT EXISTS shipsite_orders (id TEXT PRIMARY KEY, email TEXT NOT NULL, plan TEXT NOT NULL, product_id TEXT NOT NULL, status TEXT NOT NULL, amount TEXT, currency TEXT, environment TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)",
    ),
    env.DB.prepare("CREATE INDEX IF NOT EXISTS shipsite_orders_email ON shipsite_orders (email)"),
    env.DB.prepare(
      "CREATE TABLE IF NOT EXISTS shipsite_subscriptions (email TEXT PRIMARY KEY, order_id TEXT NOT NULL, plan TEXT NOT NULL, status TEXT NOT NULL, current_period_end TEXT, environment TEXT NOT NULL, updated_at TEXT NOT NULL)",
    ),
    env.DB.prepare(
      "CREATE TABLE IF NOT EXISTS entitlements (buyer_identity TEXT PRIMARY KEY, email TEXT, plan_id TEXT NOT NULL, minutes INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL, updated_at TEXT NOT NULL)",
    ),
  ]);
}

export function payStatus(env) {
  const cred = waffoCredentials(env);
  const keysBound = Boolean((cred.merchantId && cred.privateKey) || cred.apiKey);
  const products = Object.values(PLAN_CATALOG)
    .filter((p) => Boolean(p.productIds))
    .map((p) => ({
      id: p.id,
      name: p.name,
      productId: productIdForPlan(p, cred.mode),
      priceUsd: p.priceUsd,
      period: p.period,
      minutes: p.minutes,
    }));
  return {
    keysBound,
    mode: cred.mode,
    provider: "waffo",
    project: env?.SHIPSITE_PROJECT_ID ?? null,
    store: SHARED_STORE_ID,
    storeId: SHARED_STORE_ID,
    products,
  };
}

export async function accountEntitlements(env, email) {
  const normalized = String(email || "").trim().toLowerCase();
  const cred = waffoCredentials(env);
  const fallback = {
    plan: "free",
    planName: "Free",
    subscription: false,
    status: "free",
    minutes: 0,
    currentPeriodEnd: null,
  };
  if (!normalized || !env?.DB) return fallback;

  await ensurePaymentTables(env);
  const sub = await env.DB.prepare(
    "SELECT order_id, plan, status, current_period_end, environment FROM shipsite_subscriptions WHERE email = ? LIMIT 1",
  )
    .bind(normalized)
    .first()
    .catch(() => null);

  const ent = await env.DB.prepare(
    "SELECT plan_id, minutes, status FROM entitlements WHERE LOWER(COALESCE(email, buyer_identity)) = ? LIMIT 1",
  )
    .bind(normalized)
    .first()
    .catch(() => null);

  const activeSubStatuses = new Set(["active", "canceling", "past_due"]);
  if (sub && sub.environment === cred.environment && activeSubStatuses.has(String(sub.status || "").toLowerCase())) {
    const planMeta = resolvePlan(sub.plan) || PLAN_CATALOG.creator;
    return {
      plan: planMeta.id,
      planName: planMeta.name,
      subscription: true,
      status: sub.status,
      minutes: Number(ent?.minutes ?? planMeta.minutes ?? 0),
      currentPeriodEnd: sub.current_period_end || null,
    };
  }

  if (ent && ent.status === "active") {
    const planMeta = resolvePlan(ent.plan_id);
    if (planMeta && planMeta.id !== "free") {
      return {
        plan: planMeta.id,
        planName: planMeta.name,
        subscription: Boolean(planMeta.isSubscription),
        status: ent.status,
        minutes: Number(ent.minutes ?? planMeta.minutes ?? 0),
        currentPeriodEnd: null,
      };
    }
  }

  return fallback;
}

export async function startCheckout(env, planKey, buyer, origin) {
  const plan = resolvePlan(planKey);
  if (!plan || !plan.productIds) {
    return { error: "unknown_plan", status: 400, detail: `Unsupported checkout plan: ${String(planKey || "")}` };
  }
  const { client, cred } = makeWaffoClient(env);
  if (!client) {
    return {
      error: "payment_keys_missing",
      status: 503,
      detail: `Waffo ${cred.mode} credentials are not configured on this Worker.`,
    };
  }
  const productId = productIdForPlan(plan, cred.mode);
  const email = String(buyer?.email || "").trim().toLowerCase();
  if (!email) {
    return { error: "auth_required", status: 401, detail: "Sign in before starting checkout." };
  }

  const successUrl = `${origin}/pricing/?checkout=success&plan=${encodeURIComponent(plan.id)}`;
  const cancelUrl = `${origin}/pricing/?checkout=cancel&plan=${encodeURIComponent(plan.id)}`;

  try {
    const session = await client.checkout.authenticated.create({
      productId,
      currency: "USD",
      buyerIdentity: email,
      buyerEmail: email,
      buyerEmailImmutable: true,
      successUrl,
      cancelUrl,
      metadata: {
        project: String(env?.SHIPSITE_PROJECT_ID || "prj_1a943c89-875"),
        plan: plan.id,
        store: SHARED_STORE_ID,
        env: cred.mode,
      },
    });
    if (!session?.checkoutUrl) {
      return { error: "checkout_url_missing", status: 502, detail: "Waffo did not return a checkoutUrl." };
    }
    return {
      ok: true,
      checkoutUrl: session.checkoutUrl,
      sessionId: session.sessionId || null,
      productId,
      plan: plan.id,
      mode: cred.mode,
    };
  } catch (err) {
    return {
      error: "checkout_failed",
      status: Number(err?.statusCode) || 502,
      detail: String(err?.message || "Unable to create Waffo checkout session."),
    };
  }
}

export async function startPortal(env, email) {
  const normalized = String(email || "").trim().toLowerCase();
  if (!normalized) {
    return { error: "auth_required", status: 401, detail: "Sign in to open the billing portal." };
  }
  const { client, cred } = makeWaffoClient(env);
  if (!client) {
    return {
      error: "payment_keys_missing",
      status: 503,
      detail: `Waffo ${cred.mode} credentials are not configured on this Worker.`,
    };
  }
  try {
    const portal = await client.auth.createCustomerPortalLink({
      storeId: SHARED_STORE_ID,
      buyerIdentity: normalized,
    });
    if (!portal?.portalUrl) {
      return { error: "portal_url_missing", status: 502, detail: "Waffo did not return a portalUrl." };
    }
    return { ok: true, portalUrl: portal.portalUrl, mode: cred.mode };
  } catch (err) {
    return {
      error: "portal_failed",
      status: Number(err?.statusCode) || 502,
      detail: String(err?.message || "Unable to open the billing portal."),
    };
  }
}

async function applyOrderState(env, { orderId, email, plan, productId, status, amount, currency, currentPeriodEnd, environment, eventType }) {
  const normalized = String(email || "").trim().toLowerCase();
  if (!normalized || !plan || !env?.DB) return;
  await ensurePaymentTables(env);
  const now = new Date().toISOString();

  const existingOrder = orderId
    ? await env.DB.prepare("SELECT status FROM shipsite_orders WHERE id = ? LIMIT 1").bind(orderId).first().catch(() => null)
    : null;
  const alreadyCompleted = existingOrder && existingOrder.status === "completed";

  if (orderId) {
    await env.DB.prepare(
      `INSERT INTO shipsite_orders (id, email, plan, product_id, status, amount, currency, environment, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET status = excluded.status, plan = excluded.plan, product_id = excluded.product_id, amount = COALESCE(excluded.amount, shipsite_orders.amount), updated_at = excluded.updated_at`,
    )
      .bind(orderId, normalized, plan.id, productId || "", status, amount ? String(amount) : null, currency || "USD", environment, now, now)
      .run();
  }

  const isCancelOrRefund = status === "canceled" || status === "refunded" || status === "expired" || status === "closed";

  if (plan.isSubscription) {
    await env.DB.prepare(
      `INSERT INTO shipsite_subscriptions (email, order_id, plan, status, current_period_end, environment, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(email) DO UPDATE SET order_id = excluded.order_id, plan = excluded.plan, status = excluded.status, current_period_end = COALESCE(excluded.current_period_end, shipsite_subscriptions.current_period_end), environment = excluded.environment, updated_at = excluded.updated_at`,
    )
      .bind(normalized, orderId || `sub_${normalized}`, plan.id, status, currentPeriodEnd || null, environment, now)
      .run();

    await env.DB.prepare(
      `INSERT INTO entitlements (buyer_identity, email, plan_id, minutes, status, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(buyer_identity) DO UPDATE SET email = excluded.email, plan_id = excluded.plan_id, minutes = CASE WHEN excluded.status = 'active' THEN MAX(entitlements.minutes, excluded.minutes) ELSE entitlements.minutes END, status = excluded.status, updated_at = excluded.updated_at`,
    )
      .bind(normalized, normalized, isCancelOrRefund ? "free" : plan.id, isCancelOrRefund ? 0 : plan.minutes, isCancelOrRefund ? "inactive" : "active", now)
      .run();
  } else if (status === "completed" && !alreadyCompleted) {
    await env.DB.prepare(
      `INSERT INTO entitlements (buyer_identity, email, plan_id, minutes, status, updated_at)
       VALUES (?, ?, ?, ?, 'active', ?)
       ON CONFLICT(buyer_identity) DO UPDATE SET email = excluded.email, plan_id = CASE WHEN entitlements.plan_id = 'free' OR entitlements.status != 'active' THEN excluded.plan_id ELSE entitlements.plan_id END, minutes = entitlements.minutes + excluded.minutes, status = 'active', updated_at = excluded.updated_at`,
    )
      .bind(normalized, normalized, plan.id, plan.minutes, now)
      .run();
  }

  if (eventType) {
    const analyticsName =
      eventType === "refund.succeeded"
        ? "refund"
        : eventType === "order.completed" || eventType === "subscription.activated" || eventType === "subscription.payment_succeeded"
          ? "purchase"
          : "subscription_updated";
    await env.DB.prepare("INSERT INTO shipsite_events (id, name, path, props, occurred_at, sid) VALUES (?, ?, ?, ?, ?, ?)")
      .bind(
        `evt_${crypto.randomUUID()}`,
        analyticsName,
        "/api/pay/webhook",
        JSON.stringify({ event: eventType, plan: plan.id, orderId: orderId || null, amount: amount || null, currency: currency || "USD" }),
        now,
        normalized,
      )
      .run()
      .catch(() => null);
  }
}

function matchPlanFromAmount(billingPeriod, amountValue) {
  const amount = Number(amountValue);
  if (!Number.isFinite(amount)) return null;
  const bp = String(billingPeriod || "").toLowerCase();
  const period = bp === "monthly" ? "month" : bp === "yearly" ? "year" : bp;
  for (const plan of Object.values(PLAN_CATALOG)) {
    if (!plan.productIds) continue;
    if (period && plan.period === period && Math.abs(plan.priceUsd - amount) < 0.01) {
      return plan;
    }
    if (!period && !plan.isSubscription && Math.abs(plan.priceUsd - amount) < 0.01) {
      return plan;
    }
  }
  return null;
}

export async function ensureWebhook(env, origin) {
  const { client, cred } = makeWaffoClient(env);
  if (!client || !origin) return { ok: false, reason: "no_client" };
  const targetUrl = `${origin}/api/pay/webhook`;
  const testMode = cred.environment !== "prod";
  try {
    const res = await client.graphql.query({
      query: `query ($id: String!) {
        store(id: $id) {
          storeWebhooks {
            id
            channel
            url
            testMode
          }
        }
      }`,
      variables: { id: SHARED_STORE_ID },
    });
    const list = Array.isArray(res?.data?.store?.storeWebhooks) ? res.data.store.storeWebhooks : [];
    const exists = list.some((w) => w?.channel === "http" && w?.url === targetUrl && Boolean(w?.testMode) === testMode);
    if (exists) return { ok: true, existed: true, url: targetUrl, testMode };
    const created = await client.webhooks.add({
      storeId: SHARED_STORE_ID,
      channel: "http",
      url: targetUrl,
      events: [
        "order.completed",
        "subscription.activated",
        "subscription.payment_succeeded",
        "subscription.renewed",
        "subscription.recovered",
        "subscription.plan_changed",
        "subscription.canceling",
        "subscription.uncanceled",
        "subscription.canceled",
        "subscription.past_due",
        "refund.succeeded",
      ],
      testMode,
    });
    return { ok: true, created: true, id: created?.webhook?.id || null, url: targetUrl, testMode };
  } catch (err) {
    console.warn(`waffo ensureWebhook failed: ${err?.message || err}`);
    return { ok: false, error: String(err?.message || err) };
  }
}

export async function confirmCheckout(env, email) {
  const normalized = String(email || "").trim().toLowerCase();
  if (!normalized) {
    return { error: "auth_required", status: 401 };
  }
  const { client, cred } = makeWaffoClient(env);
  if (client) {
    try {
      const subRes = await client.graphql.query({
        query: `query ($storeId: String!) {
          subscriptionOrders(storeId: $storeId) {
            id
            buyerEmail
            status
            billingPeriod
            currentPeriodEnd
            createdAt
            subscriptionProduct {
              id
              name
            }
            priceSnapshot {
              currency
              regularPhase { total }
              specialPhase { total }
            }
          }
        }`,
        variables: { storeId: SHARED_STORE_ID },
      });
      const subOrders = Array.isArray(subRes?.data?.subscriptionOrders) ? subRes.data.subscriptionOrders : [];
      const matchingSubs = subOrders.filter((o) => String(o?.buyerEmail || "").trim().toLowerCase() === normalized);
      matchingSubs.sort((a, b) => {
        const score = (s) => (s === "active" ? 4 : s === "canceling" ? 3 : s === "trialing" ? 2 : s === "past_due" ? 1 : 0);
        const diff = score(String(b?.status || "").toLowerCase()) - score(String(a?.status || "").toLowerCase());
        if (diff !== 0) return diff;
        return String(b?.createdAt || "").localeCompare(String(a?.createdAt || ""));
      });
      const PAID_SUB = new Set(["active", "canceling", "trialing", "past_due", "completed", "complete", "paid", "succeeded"]);
      for (const order of matchingSubs) {
        const st = String(order?.status || "").toLowerCase();
        if (!PAID_SUB.has(st)) continue;
        const prodId = order?.subscriptionProduct?.id || "";
        const snap = order?.priceSnapshot || {};
        const amount = snap?.regularPhase?.total ?? snap?.specialPhase?.total;
        const plan = resolvePlan(prodId) || matchPlanFromAmount(order?.billingPeriod, amount);
        if (!plan) continue;
        await applyOrderState(env, {
          orderId: order.id,
          email: normalized,
          plan,
          productId: prodId || productIdForPlan(plan, cred.mode) || "",
          status: st === "trialing" ? "active" : st,
          amount,
          currency: snap?.currency || "USD",
          currentPeriodEnd: order.currentPeriodEnd || null,
          environment: cred.environment,
          eventType: "subscription.activated",
        });
        break;
      }
    } catch (err) {
      console.warn(`waffo subscriptionOrders lookup failed: ${err?.message || err}`);
    }

    try {
      const otRes = await client.graphql.query({
        query: `query ($storeId: String!) {
          onetimeOrders(storeId: $storeId) {
            id
            buyerEmail
            currency
            status
            createdAt
            onetimeProduct {
              id
              name
            }
            priceSnapshot {
              currency
              total
            }
          }
        }`,
        variables: { storeId: SHARED_STORE_ID },
      });
      const otOrders = Array.isArray(otRes?.data?.onetimeOrders) ? otRes.data.onetimeOrders : [];
      for (const order of otOrders) {
        if (String(order?.buyerEmail || "").trim().toLowerCase() !== normalized) continue;
        const st = String(order?.status || "").toLowerCase();
        if (st !== "completed" && st !== "paid" && st !== "succeeded") continue;
        const prodId = order?.onetimeProduct?.id || "";
        const amount = order?.priceSnapshot?.total;
        const plan = resolvePlan(prodId) || matchPlanFromAmount("", amount);
        if (!plan) continue;
        await applyOrderState(env, {
          orderId: order.id,
          email: normalized,
          plan,
          productId: prodId || productIdForPlan(plan, cred.mode) || "",
          status: "completed",
          amount,
          currency: order?.currency || order?.priceSnapshot?.currency || "USD",
          environment: cred.environment,
          eventType: "order.completed",
        });
      }
    } catch (err) {
      console.warn(`waffo onetimeOrders lookup failed: ${err?.message || err}`);
    }
  }

  return await accountEntitlements(env, normalized);
}

export async function payWebhook(request, env) {
  if (request.method !== "POST") {
    return { error: "method_not_allowed", status: 405 };
  }
  const sig = request.headers.get("X-Waffo-Signature") || request.headers.get("x-waffo-signature") || "";
  const raw = await request.text();
  const cred = waffoCredentials(env);

  let event;
  try {
    event = verifyWebhook(raw, sig, { environment: cred.environment });
  } catch (err) {
    return { error: "invalid_signature", status: 400, detail: String(err?.message || "Invalid Waffo webhook signature") };
  }

  const eventType = String(event?.eventType || "");
  const data = event?.data && typeof event.data === "object" ? event.data : {};
  const email = String(data.buyerEmail || data.merchantProvidedBuyerIdentity || "").trim().toLowerCase();
  const productId = String(data.productId || "").trim();
  const orderId = String(data.orderId || "").trim();
  const metaPlan = data.orderMetadata?.plan || data.productMetadata?.plan || "";
  const plan = resolvePlan(productId) || resolvePlan(metaPlan);

  if (email && plan) {
    let status = String(data.orderStatus || "").toLowerCase();
    if (eventType === "order.completed") status = "completed";
    else if (
      eventType === "subscription.activated" ||
      eventType === "subscription.renewed" ||
      eventType === "subscription.recovered" ||
      eventType === "subscription.plan_changed" ||
      eventType === "subscription.payment_succeeded" ||
      eventType === "subscription.uncanceled"
    ) {
      status = "active";
    } else if (eventType === "subscription.canceling") {
      status = "canceling";
    } else if (eventType === "subscription.canceled") {
      status = "canceled";
    } else if (eventType === "subscription.past_due") {
      status = "past_due";
    } else if (eventType === "refund.succeeded") {
      status = "refunded";
    }

    const amount = data.chargedAmount || data.listPrice?.total || data.planPrice?.total || data.amount || null;
    await applyOrderState(env, {
      orderId,
      email,
      plan,
      productId,
      status: status || "active",
      amount,
      currency: data.currency || "USD",
      currentPeriodEnd: data.currentPeriodEnd || null,
      environment: cred.environment,
      eventType,
    });
  }

  return { ok: true, received: eventType || "ok" };
}
