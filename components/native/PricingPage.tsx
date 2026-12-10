"use client";

import { useEffect, useState } from "react";
import type { NativeRouteProps } from "./registry";
import { PageShell } from "./PageShell";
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

const CTA: Record<string, string> = {
  Free: "Start free on this device",
  Creator: "Get Creator",
  "Creator yearly": "Get Creator yearly",
  Studio: "Get Studio",
  "Studio yearly": "Get Studio yearly",
  "200 minutes": "Buy 200 minutes",
};

const CHECKOUT: Record<string, { href: string; product: string }> = {
  Creator: { href: "/api/pay/checkout?plan=creator", product: "creator" },
  "Creator yearly": { href: "/api/pay/checkout?plan=creator-annual", product: "creator-annual" },
  Studio: { href: "/api/pay/checkout?plan=studio", product: "studio" },
  "Studio yearly": { href: "/api/pay/checkout?plan=studio-annual", product: "studio-annual" },
  "200 minutes": { href: "/api/pay/checkout?plan=pack-200", product: "pack-200" },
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
  const [results7d, setResults7d] = useState<number | null>(null);
  useEffect(() => {
    let live = true;
    fetch("/api/conversion-proof")
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        const n = data?.usage?.results_7d;
        if (live && typeof n === "number" && Number.isFinite(n) && n >= 0) setResults7d(Math.floor(n));
      })
      .catch(() => {});
    return () => {
      live = false;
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
  const yearly = period === "year";
  const creator = items.find((item) => item.title === "Creator");
  const creatorYear = items.find((item) => item.title === "Creator yearly");
  const studio = items.find((item) => item.title === "Studio");
  const studioYear = items.find((item) => item.title === "Studio yearly");

  return (
    <PageShell currentPath={route.path} config={config}>
      <div className="ss-container page-lead">
        <h1>{pricing.h1}</h1>
        <p className="lede">{pricing.heroText}</p>
      </div>

      <section id="plans" className="band" aria-labelledby="plans-h">
        <div className="wrap">
          <h2 id="plans-h">{plans?.title}</h2>
          <p>{plans?.body}</p>
          <div className="bill-toggle" role="group" aria-label="Billing period">
            <button type="button" aria-pressed={!yearly} onClick={() => setPeriod("month")}>
              Monthly
            </button>
            <button type="button" aria-pressed={yearly} onClick={() => setPeriod("year")}>
              Yearly
            </button>
          </div>
          <p className="offer-terms" data-shipsite-offer-terms="">
            If a paid transcript is not delivered, that charge is refunded.{" "}
            <a href="/api/pay/portal" data-shipsite-billing-portal="">
              Cancel anytime
            </a>
            ; a cancelled plan runs to the end of the period already paid, and those minutes are not cashed out. A one-time pack does not renew.{" "}
            <a href="/refund/">Refund policy</a>
            {results7d === null ? null : (
              <>
                {" "}
                <span data-shipsite-results-7d="">{results7d}</span> transcripts returned in the last 7 days.
              </>
            )}
          </p>
          <div className="plan-grid">
            {free ? <PlanCard item={free} href="/" /> : null}
            <PlanCard item={creator} recommended={!yearly} />
            <PlanCard item={studio} />
          </div>
          <div className="plan-grid yearly-grid">
            <PlanCard item={creatorYear} />
            <PlanCard item={studioYear} />
            {pack ? <PlanCard item={pack} /> : null}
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
                        i === 0 ? <th key={cell} scope="row">{cell}</th> : <td key={`${row.cells[0]}-${i}`}>{cell}</td>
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
  yearlyItem,
  yearly,
  recommended,
  href,
}: {
  item?: Item;
  yearlyItem?: Item;
  yearly?: boolean;
  recommended?: boolean;
  href?: string;
}) {
  if (!item) return null;
  const shown = yearly && yearlyItem ? yearlyItem : item;
  const label = CTA[shown.title] ?? shown.title;
  const offer = CHECKOUT[shown.title];
  return (
    <article className={recommended ? "plan rec" : "plan"}>
      <h3>{shown.title}</h3>
      {recommended ? <p className="mark">Recommended</p> : null}
      <p className="offer">{shown.body}</p>
      {href ? (
        <a className="btn" href={href}>{label}</a>
      ) : offer ? (
        <a className="btn" href={offer.href} data-shipsite-checkout="" data-product={offer.product}>{label}</a>
      ) : (
        <p className="soon">{label}</p>
      )}
    </article>
  );
}
