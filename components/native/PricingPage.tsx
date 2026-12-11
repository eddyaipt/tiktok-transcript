"use client";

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

const ENTRY = "Get Creator — $9/month";
const CTA: Record<string, string> = {
  Free: "Start free on this device",
  Creator: ENTRY,
  "Creator yearly": ENTRY,
  Studio: ENTRY,
  "Studio yearly": ENTRY,
  "200 minutes": ENTRY,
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
          <div className="plan-grid">
            {free ? <PlanCard item={free} href="/" /> : null}
            <PlanCard item={creator} recommended />
            <PlanCard item={studio} />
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
}: {
  item?: Item;
  recommended?: boolean;
  href?: string;
}) {
  if (!item) return null;
  const label = CTA[item.title] ?? ENTRY;
  const paid = item.title !== "Free";
  return (
    <article className={recommended ? "plan rec" : "plan"}>
      <h3>{item.title}</h3>
      {recommended ? <p className="mark">Recommended</p> : null}
      <p className="offer">{renderCopy(item.body)}</p>
      {paid ? <p className="entry">Entry offer: {ENTRY}</p> : null}
      {href ? (
        <a className="btn" href={href}>{label}</a>
      ) : (
        <button type="button" className="btn" disabled={paid} aria-disabled={paid || undefined}>
          {label}
        </button>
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
