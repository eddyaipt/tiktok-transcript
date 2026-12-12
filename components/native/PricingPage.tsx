"use client";

import { useEffect, useState } from "react";
import type { NativeRouteProps } from "./registry";
import { PageShell } from "./PageShell";
import { refreshAccount, useAccount } from "@/components/AccountArea";
import pricing from "@/content/pricing.json";

type Item = { title: string; body: string };
type Row = { cells: string[] };
type Section = {
  id: string;
  title: string;
  body: string;
  items?: Item[];
  table?: { caption: string; columns: string[]; rows: Row[] };
};
type Faq = { question: string; answer: string };

const ENTRY = "Get Creator — $9/month";
const CTA: Record<string, string> = {
  Free: "Start free on this device",
  Creator: ENTRY,
  "Creator yearly": "Get Creator — $90/year",
  Studio: "Get Studio — $15/month",
  "Studio yearly": "Get Studio — $150/year",
  "200 minutes": "Buy 200 minutes — $19",
};
const PLAN_IDS: Record<string, string> = {
  Creator: "creator",
  "Creator yearly": "creator-annual",
  Studio: "studio",
  "Studio yearly": "studio-annual",
  "200 minutes": "pack-200",
};
const PRICES: Record<string, string> = {
  Creator: "$9",
  "Creator yearly": "$7.50",
  Studio: "$15",
  "Studio yearly": "$12.50",
  "200 minutes": "$19",
};
/** Said once, on the recommended monthly card. Other paid cards name a limit the cards do not already state. */
const NOTE: Record<string, string> = {
  "Creator yearly": "Limit: 7,200 cloud audio minutes across the year, billed in one charge.",
  Studio: "Limit: one account, up to 20 public videos at a time.",
  "Studio yearly": "Step: billed once, then the same 1,200 minutes each month of that year.",
  "200 minutes": "Limit: 200 minutes, used one public video at a time, and they do not expire.",
};

function rich(text: string) {
  const parts = String(text ?? "").split(/(\[[^\]]+\]\([^)]+\))/g);
  return parts.map((part, i) => {
    const m = part.match(/^\[([^\]]+)\]\(([^)]+)\)$/);
    if (!m) return <span key={i}>{part}</span>;
    return (
      <a key={i} href={m[2]}>
        {m[1]}
      </a>
    );
  });
}

export function PricingPage({ route, config }: NativeRouteProps) {
  const [period, setPeriod] = useState<"month" | "year">("month");
  const [checkoutBanner, setCheckoutBanner] = useState<{ kind: "ok" | "note"; text: string } | null>(null);
  const account = useAccount();

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const status = params.get("checkout");
    if (status === "cancel") {
      setCheckoutBanner({ kind: "note", text: "Checkout was canceled. You were not charged and can choose a plan anytime." });
      return;
    }
    if (status !== "success") return;
    let active = true;
    setCheckoutBanner({ kind: "ok", text: "Confirming your Waffo checkout and updating your account..." });
    fetch("/api/pay/confirm", {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json", accept: "application/json" },
    })
      .then((res) => (res.ok ? res.json() : null))
      .then(async (data) => {
        await refreshAccount();
        if (!active) return;
        const plan = data?.planName || data?.plan;
        setCheckoutBanner({
          kind: "ok",
          text: plan && plan !== "Free" && plan !== "free"
            ? `Payment confirmed — your ${plan} plan is now active.`
            : "Payment received — if your plan does not appear right away, refresh once or open Manage subscription.",
        });
      })
      .catch(() => {
        if (!active) return;
        setCheckoutBanner({ kind: "note", text: "Returned from checkout. Refresh the page if your updated plan has not appeared yet." });
      });
    return () => {
      active = false;
    };
  }, []);

  const sections = (pricing.sections ?? []) as Section[];
  const plans = sections.find((s) => s.id === "plans");
  const comparison = sections.find((s) => s.id === "comparison");
  const faqSection = sections.find((s) => s.id === "faq");
  const faqs = (pricing.faq ?? []) as Faq[];
  const items = plans?.items ?? [];
  const free = items.find((item) => item.title === "Free");
  const pack = items.find((item) => item.title === "200 minutes");
  const creator = items.find((item) => item.title === "Creator");
  const creatorYear = items.find((item) => item.title === "Creator yearly");
  const studio = items.find((item) => item.title === "Studio");
  const studioYear = items.find((item) => item.title === "Studio yearly");
  const left = period === "month" ? creator : creatorYear;
  const right = period === "month" ? studio : studioYear;

  return (
    <PageShell currentPath={route.path} config={config}>
      <div className="ss-container page-lead">
        <h1>{pricing.h1}</h1>
        <p className="lede">{pricing.heroText}</p>
        <p className="updated">
          <time dateTime={pricing.dateModified}>{pricing.updatedLabel}</time>
        </p>
      </div>

      <section id="plans" className="band" aria-labelledby="plans-h">
        <div className="wrap">
          <h2 id="plans-h">{plans?.title}</h2>
          <p>{plans?.body}</p>
          <p className="entry">
            Cancel anytime via{" "}
            <a href="/api/pay/portal" data-shipsite-billing-portal="true">
              Manage subscription
            </a>
            {" "}·{" "}
            <a href="/refund/">Refund policy</a>
          </p>
          {checkoutBanner ? (
            <p className={`checkout-banner ${checkoutBanner.kind}`} role="status">
              {checkoutBanner.text}
            </p>
          ) : null}
          {account.status === "signed-in" && (account.subscription || account.plan !== "free") ? (
            <p className="checkout-banner ok">
              Current plan: <strong>{account.plan.replace(/-/g, " ").replace(/\b\w/g, (c) => c.toUpperCase())}</strong>
              {account.subscription ? (
                <>
                  {" "}·{" "}
                  <a href="/api/pay/portal" data-shipsite-billing-portal="true">
                    Manage or cancel subscription
                  </a>
                </>
              ) : null}
            </p>
          ) : null}
          <div className="bill-toggle" role="group" aria-label="Billing period">
            <button
              type="button"
              className={period === "month" ? "on" : undefined}
              aria-pressed={period === "month"}
              onClick={() => setPeriod("month")}
            >
              Monthly
            </button>
            <button
              type="button"
              className={period === "year" ? "on" : undefined}
              aria-pressed={period === "year"}
              onClick={() => setPeriod("year")}
            >
              Yearly, save 17%
            </button>
          </div>
          <div className="plan-grid">
            {free ? <PlanCard item={free} period={period} href="/" /> : null}
            <PlanCard item={left} period={period} recommended />
            <PlanCard item={right} period={period} />
            {pack ? <PlanCard item={pack} period={period} /> : null}
          </div>
        </div>
      </section>

      {comparison?.table ? (
        <section id="comparison" className="band" aria-labelledby="comparison-h">
          <div className="wrap">
            <h2 id="comparison-h">{comparison.title}</h2>
            <p>{comparison.body}</p>
            <div className="table-scroll">
              <table>
                <caption>{comparison.table.caption}</caption>
                <thead>
                  <tr>
                    {comparison.table.columns.map((col) => (
                      <th key={col} scope="col">{col}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {comparison.table.rows.map((row) => (
                    <tr key={row.cells[0]}>
                      {row.cells.map((cell, i) =>
                        i === 0 ? (
                          <th key={cell} scope="row">{cell}</th>
                        ) : (
                          <td key={`${row.cells[0]}-${i}`} data-label={comparison.table?.columns[i]}>
                            {cell}
                          </td>
                        )
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </section>
      ) : null}

      <section id="faq" className="band" aria-labelledby="faq-h">
        <div className="wrap">
          <h2 id="faq-h">{faqSection?.title}</h2>
          <p>{faqSection?.body}</p>
          <div className="faq">
            {faqs.map((item) => (
              <details key={item.question} open>
                <summary>{item.question}</summary>
                <p>{rich(item.answer)}</p>
              </details>
            ))}
          </div>
        </div>
      </section>
    </PageShell>
  );
}

function PlanCard({
  item,
  recommended,
  href,
  period,
}: {
  item?: Item;
  recommended?: boolean;
  href?: string;
  period: "month" | "year";
}) {
  if (!item) return null;
  const label = CTA[item.title] ?? ENTRY;
  const paid = item.title !== "Free";
  const price = item.title === "Free" ? "$0" : PRICES[item.title] ?? "";
  const cadence =
    item.title === "Free"
      ? ""
      : item.title === "200 minutes"
        ? " once"
        : item.title.endsWith("yearly")
          ? "/mo, billed yearly"
          : "/month";
  const showOffer = item.title === "Creator" && period === "month";
  const note = showOffer ? undefined : NOTE[item.title];
  return (
    <article className={recommended ? "plan rec" : "plan"}>
      <h3>{item.title.replace(" yearly", "")}</h3>
      {recommended ? <p className="mark">Recommended</p> : null}
      <p className="price">
        {price}
        {cadence ? <span>{cadence}</span> : null}
      </p>
      <p className="offer">{renderCopy(item.body)}</p>
      {showOffer ? <p className="entry">Entry offer: {ENTRY}</p> : null}
      {note ? <p className="entry">{note}</p> : null}
      {href ? (
        <a className="btn alt" href={href}>{label}</a>
      ) : (
        <a
          className="btn primary"
          href={`/api/pay/checkout?plan=${encodeURIComponent(PLAN_IDS[item.title] ?? "creator")}`}
          data-shipsite-checkout="true"
          data-product={PLAN_IDS[item.title] ?? "creator"}
        >
          {label}
        </a>
      )}
    </article>
  );
}


function renderCopy(value: string) {
  const text = String(value ?? "");
  const chunks = text.split(/(\*\*[^*]+\*\*|\[[^\]]+\]\([^)\s]+\))/g);
  return chunks.map((chunk, index) => {
    const bold = /^\*\*([^*]+)\*\*$/.exec(chunk);
    if (bold) return <strong key={index}>{bold[1]}</strong>;
    const link = /^\[([^\]]+)\]\(([^)\s]+)\)$/.exec(chunk);
    if (!link) return chunk;
    const label = link[1];
    const href = link[2];
    if (href.startsWith("https://")) {
      return <a key={index} href={href} data-prose-link="" rel="nofollow noopener" target="_blank">{label}</a>;
    }
    return <a key={index} href={href} data-prose-link="">{label}</a>;
  });
}
