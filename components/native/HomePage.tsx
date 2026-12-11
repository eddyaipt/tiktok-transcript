"use client";

import { useState } from "react";
import { uiStringsFor } from "@/lib/ui-strings";
import type { SiteConfig } from "@/lib/site-config";
import home from "@/content/home.json";
import { SiteHeader, SiteFooter } from "@/components/site/SiteChrome";
import { ToolFrame } from "@/components/Layout";
import { EventReporter } from "@/components/site/EventReporter";
import { TranscriptTool } from "./TranscriptTool";

type Section = {
  id: string;
  title: string;
  body: string;
  items?: { title: string; body: string }[];
  steps?: { title: string; body: string }[];
};

function rich(text: string) {
  const parts = text.split(/(\[[^\]]+\]\([^)]+\))/g);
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

export function HomePage({ config }: { config: SiteConfig }) {
  const t = uiStringsFor(config.language || "en");
  const sections = (home.sections ?? []) as Section[];
  const [toolState, setToolState] = useState<"idle" | "working" | "success" | "error">("idle");
  const [toolError, setToolError] = useState<string | undefined>();
  return (
    <>
      <a className="skip" href="#tool">
        {t.skip}
      </a>
      <EventReporter />
      <SiteHeader config={config} currentPath="/" />
      <main id="main">
        <section
          className="hero"
          data-capability="tiktok-transcript"
          data-operation="tool-spec"
          data-state="idle"
        >
          <div className="wrap">
            <h1>{home.h1}</h1>
            <p className="lede">{home.heroText}</p>
            <p className="updated">
              <time dateTime={home.dateModified}>Last updated December 9, 2026</time>
            </p>
            <ToolFrame id="tiktok-transcript" label={home.h1} state={toolState} error={toolError}>
              <TranscriptTool
                ui={t}
                onToolState={(state, error) => {
                  setToolState(state);
                  setToolError(error);
                }}
              />
            </ToolFrame>
          </div>
        </section>
        {sections.map((section) => (
          <section key={section.id} id={section.id} className="band" aria-labelledby={`${section.id}-h`}>
            <div className="wrap">
              <h2 id={`${section.id}-h`}>{section.title}</h2>
              <p>{rich(section.body)}</p>
              {section.steps ? (
                <ol className="steps">
                  {section.steps.map((step) => (
                    <li key={step.title}>
                      <strong>{step.title}</strong>
                      <span>{rich(step.body)}</span>
                    </li>
                  ))}
                </ol>
              ) : null}
              {section.items ? (
                <ul className="cards">
                  {section.items.map((item) => (
                    <li key={item.title}>
                      <strong>{item.title}</strong>
                      <span>{rich(item.body)}</span>
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
          </section>
        ))}
        <section className="band" aria-labelledby="faq-h">
          <div className="wrap">
            <h2 id="faq-h">Questions</h2>
            <div className="faq">
              {(home.faq ?? []).map((item) => (
                <details key={item.question}>
                  <summary>{item.question}</summary>
                  <p>{rich(item.answer)}</p>
                </details>
              ))}
            </div>
            <p className="end">
              <a href="#tool">{t.toolTranscribe}</a>
            </p>
          </div>
        </section>
      </main>
      <SiteFooter config={config} />
    </>
  );
}
