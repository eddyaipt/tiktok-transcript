"use client";

import { useState } from "react";
import type { NativeRouteProps } from "./registry";
import { PageShell, Sections } from "./PageShell";

const MONTHLY = [
  { id: "creator", name: "Creator", price: "$9", unit: "a month", note: "600 cloud audio minutes a month", recommended: true },
  { id: "studio", name: "Studio", price: "$15", unit: "a month", note: "1200 cloud audio minutes a month", recommended: false },
];
const YEARLY = [
  { id: "creator-annual", name: "Creator yearly", price: "$7.50", unit: "a month", note: "Billed $90 a year. Save 17%.", recommended: true },
  { id: "studio-annual", name: "Studio yearly", price: "$12.50", unit: "a month", note: "Billed $150 a year. Save 17%.", recommended: false },
];

export function PricingPage({ content, route, config }: NativeRouteProps) {
  const [annual, setAnnual] = useState(false);
  const plans = annual ? YEARLY : MONTHLY;
  const sections = (content.sections ?? []) as Parameters<typeof Sections>[0]["sections"];
  return (
    <PageShell currentPath={route.path} config={config}>
      <div className="ss-container page-lead">
        <h1>{content.h1}</h1>
        <p>{renderCopy(content.heroText)}</p>
      </div>
      <div className="ss-container">
        <div className="bill-toggle" role="group" aria-label="Billing period">
          <button type="button" aria-pressed={!annual} onClick={() => setAnnual(false)}>
            Monthly
          </button>
          <button type="button" aria-pressed={annual} onClick={() => setAnnual(true)}>
            Yearly
          </button>
        </div>
        <div className="plan-grid">
          <article className="plan">
            <h2>Free</h2>
            <p className="price">$0</p>
            <p>No sign-up and no count. The result is made on this device.</p>
            <a className="btn ghost" href="/">
              Start free on this device
            </a>
          </article>
          {plans.map((plan) => (
            <article key={plan.id} className={plan.recommended ? "plan rec" : "plan"} data-shipsite-plan={plan.id}>
              <h2>{plan.name}</h2>
              <p className="price">
                {plan.price} <span>{plan.unit}</span>
              </p>
              <p>{plan.note}</p>
              <p className="soon">Checkout opens when sales start. Use the free path on this device.</p>
            </article>
          ))}
          <article className="plan" data-shipsite-plan="pack-200">
            <h2>200 minutes</h2>
            <p className="price">
              $19 <span>once</span>
            </p>
            <p>200 cloud audio minutes that never expire.</p>
            <p className="soon">Checkout opens when sales start.</p>
          </article>
        </div>
      </div>
      <Sections sections={sections} />
    </PageShell>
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
