"use client";

import { useState } from "react";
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
  Studio: "Get Studio",
  "200 minutes": "Buy 200 minutes",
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
  const sections = (pricing.sections ?? []) as Section[];
  const plans = sections.find((s) => s.id === "plans");
  const comparison = sections.find((s) => s.id === "comparison");
  const faqSection = sections.find((s) => s.id === "faq");
  const faqs = (pricing.faq ?? []) as Faq[];
  const items = plans?.items ?? [];
  const free = items.find((item) => item.title === "Free");
  const pack = items.find((item) => item.title === "200 minutes");
  const yearly = period === "year";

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
          <div className="plan-grid">
            {free ? <PlanCard item={free} href="/" /> : null}
            <PlanCard
              item={items.find((item) => item.title === "Creator")}
              yearlyNote={items.find((item) => item.title === "Creator yearly")}
              yearly={yearly}
              recommended
            />
            <PlanCard
              item={items.find((item) => item.title === "Studio")}
              yearlyNote={items.find((item) => item.title === "Studio yearly")}
              yearly={yearly}
            />
          </div>
          {pack ? (
            <div className="plan-grid pack-row">
              <PlanCard item={pack} />
            </div>
          ) : null}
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

function PlanCard({
  item,
  yearlyNote,
  yearly,
  recommended,
  href,
}: {
  item?: Item;
  yearlyNote?: Item;
  yearly?: boolean;
  recommended?: boolean;
  href?: string;
}) {
  if (!item) return null;
  const label = CTA[item.title] ?? item.title;
  const yearlyLabel = yearlyNote ? CTA[yearlyNote.title] : undefined;
  const monthly = splitOffer(item.body);
  const annual = yearlyNote ? splitOffer(yearlyNote.body) : null;
  const headline = yearly && annual ? annual.price : monthly.price;
  const aside = yearly && annual ? monthly.price : annual?.price;
  return (
    <article className={recommended ? "plan rec" : "plan"}>
      <h3>{item.title}</h3>
      {yearlyNote ? <h4>{yearlyNote.title}</h4> : null}
      {recommended ? <p className="mark">Recommended</p> : null}
      <p className="price">{headline}</p>
      {aside ? <p className={yearly ? "price alt" : "price alt on"}>{aside}</p> : null}
      <ul>
        {monthly.facts.map((bit) => (
          <li key={bit}>{bit}</li>
        ))}
        {annual?.facts.map((bit) => (
          <li key={bit}>{bit}</li>
        ))}
      </ul>
      {href ? (
        <a className="btn" href={href}>{yearly && yearlyLabel ? yearlyLabel : label}</a>
      ) : (
        <p className="soon">{yearly && yearlyLabel ? yearlyLabel : label}</p>
      )}
      {yearlyLabel && yearlyLabel !== label ? (
        <p className="period-label">{yearly ? label : yearlyLabel}</p>
      ) : null}
    </article>
  );
}

function splitOffer(body: string) {
  const sentences = body.split(/(?<=\.)\s+/).map((part) => part.trim()).filter(Boolean);
  const price = sentences.find((part) => part.startsWith("$"))?.replace(/\.\s*$/, "") ?? "";
  const facts = sentences.filter((part) => !part.startsWith("$"));
  return { price, facts };
}
