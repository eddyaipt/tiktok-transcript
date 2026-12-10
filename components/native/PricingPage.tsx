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

type Offer = {
  id: string;
  name: string;
  price: string;
  period: string;
  minutes: string;
  points: string[];
  cta: string;
  href?: string;
  recommended?: boolean;
};

const MONTHLY: Offer[] = [
  {
    id: "free",
    name: "Free",
    price: "$0",
    period: "on this device",
    minutes: "No account",
    points: [
      "Paste a public TikTok link or drop the saved video",
      "Spoken lines with timestamps, SRT, VTT or TXT",
      "Runs in the browser. The file is not uploaded",
    ],
    cta: "Transcribe a TikTok free",
    href: "/",
  },
  {
    id: "creator",
    name: "Creator",
    price: "$9",
    period: "a month",
    minutes: "600 minutes",
    points: [
      "600 minutes of public TikTok video a month",
      "Cloud processing when the browser cannot finish it",
      "SRT, VTT and TXT with the same timestamps",
    ],
    cta: "Coming soon",
    recommended: true,
  },
  {
    id: "studio",
    name: "Studio",
    price: "$15",
    period: "a month",
    minutes: "1,200 minutes",
    points: [
      "1,200 minutes a month for a heavier posting week",
      "Same timed lines, same export files",
      "Cancel anytime. Unused time is not cashed out",
    ],
    cta: "Coming soon",
  },
];

const YEARLY: Offer[] = [
  {
    id: "creator-year",
    name: "Creator",
    price: "$7.50",
    period: "a month, billed $90 a year",
    minutes: "600 minutes",
    points: [
      "Save 17% against twelve months at $9",
      "600 minutes of public TikTok video a month",
      "Cloud processing when the browser cannot finish it",
    ],
    cta: "Coming soon",
    recommended: true,
  },
  {
    id: "studio-year",
    name: "Studio",
    price: "$12.50",
    period: "a month, billed $150 a year",
    minutes: "1,200 minutes",
    points: [
      "Save 17% against twelve months at $15",
      "1,200 minutes a month",
      "Cancel anytime. The year already paid is not refunded mid-term",
    ],
    cta: "Coming soon",
  },
  {
    id: "pack",
    name: "200 minutes",
    price: "$19",
    period: "once, no subscription",
    minutes: "200 minutes",
    points: [
      "One pack of 200 minutes, not a monthly plan",
      "Use it when a single week needs more than Free",
      "No renewal. Buy again only if you need another pack",
    ],
    cta: "Coming soon",
  },
];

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

function PlanCard({ offer }: { offer: Offer }) {
  return (
    <article className={offer.recommended ? "plan rec" : "plan"} data-plan={offer.id}>
      <h3>{offer.name}</h3>
      {offer.recommended ? <p className="mark">Recommended</p> : <p className="mark quiet">TikTok transcript</p>}
      <p className="price">{offer.price}</p>
      <p className="period">{offer.period}</p>
      <p className="minutes">{offer.minutes}</p>
      <ul>
        {offer.points.map((point) => (
          <li key={point}>{point}</li>
        ))}
      </ul>
      {offer.href ? (
        <a className="btn" href={offer.href}>{offer.cta}</a>
      ) : (
        <p className="soon">{offer.cta}</p>
      )}
    </article>
  );
}

export function PricingPage({ route, config }: NativeRouteProps) {
  const [period, setPeriod] = useState<"month" | "year">("month");
  const [weekCount, setWeekCount] = useState<number | null>(null);
  const sections = (pricing.sections ?? []) as Section[];
  const plans = sections.find((s) => s.id === "plans");
  const comparison = sections.find((s) => s.id === "comparison");
  const faqSection = sections.find((s) => s.id === "faq");
  const faqs = (pricing.faq ?? []) as Faq[];
  const shown = period === "year" ? YEARLY : MONTHLY;

  useEffect(() => {
    let live = true;
    fetch("/api/stats/week")
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!live || !data || typeof data.transcripts7d !== "number") return;
        setWeekCount(data.transcripts7d);
      })
      .catch(() => {
        if (live) setWeekCount(0);
      });
    return () => {
      live = false;
    };
  }, []);

  return (
    <PageShell currentPath={route.path} config={config}>
      <div className="ss-container page-lead">
        <h1>{pricing.h1}</h1>
        <p className="lede">{pricing.heroText}</p>
      </div>

      <section id="plans" className="band" aria-labelledby="plans-h">
        <div className="wrap">
          <h2 id="plans-h">{plans?.title ?? "Plans"}</h2>
          <p>{plans?.body}</p>
          <div className="bill-toggle" role="group" aria-label="Billing period">
            <button type="button" aria-pressed={period === "month"} onClick={() => setPeriod("month")}>
              Monthly
            </button>
            <button type="button" aria-pressed={period === "year"} onClick={() => setPeriod("year")}>
              Yearly, save 17%
            </button>
          </div>
          <div className="plan-grid" data-billing={period}>
            {shown.map((offer) => (
              <PlanCard key={offer.id} offer={offer} />
            ))}
          </div>
          <aside className="trust-line" aria-label="Refund, cancel and this week's results">
            <p>
              If a paid TikTok transcript is not delivered, that charge is refunded.
              {" "}
              <a href="/api/pay/portal">Cancel anytime</a>
              {" "}
              in the billing portal. A cancelled plan runs to the end of the period already paid.
            </p>
            <p className="week-count" data-week-results={weekCount ?? "pending"}>
              {weekCount === null
                ? "Counting transcripts finished in the last 7 days."
                : `${weekCount} transcript${weekCount === 1 ? "" : "s"} finished in the last 7 days.`}
            </p>
          </aside>
        </div>
      </section>

      {comparison?.table ? (
        <section id="comparison" className="band" aria-labelledby="comparison-h">
          <div className="wrap">
            <h2 id="comparison-h">{comparison.title}</h2>
            <p>{comparison.body}</p>
            <div className="table-scroll">
              <table className="plan-compare">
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
                        i === 0 ? <th key={cell} scope="row">{cell}</th> : <td key={`${row.cells[0]}-${i}`} data-label={comparison.table?.columns[i]}>{cell}</td>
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
          <h2 id="faq-h">{faqSection?.title ?? "Billing questions"}</h2>
          <p>{faqSection?.body}</p>
          <div className="faq">
            {faqs.map((item) => (
              <details key={item.question}>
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
