"use client";

import { useState } from "react";
import { uiStringsFor } from "@/lib/ui-strings";
import type { SiteConfig } from "@/lib/site-config";
import home from "@/content/home.json";
import { SiteHeader, SiteFooter } from "@/components/site/SiteChrome";
import { Cards, HeroTool, Points, Section, ToolFrame } from "@/components/Layout";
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

/** The same clock shape lib/media-transcription writes, shown so the guide matches a real download. */
const SAMPLE_TXT = "00:00:01.200\tHello, this is the spoken line.\n00:00:04.800\tThe next line starts when speech moves on.";
const SAMPLE_SRT =
  "1\n00:00:01,200 --> 00:00:04,200\nHello, this is the spoken line.\n\n2\n00:00:04,800 --> 00:00:08,100\nThe next line starts when speech moves on.\n";
const SAMPLE_VTT =
  "WEBVTT\n\n1\n00:00:01.200 --> 00:00:04.200\nHello, this is the spoken line.\n\n2\n00:00:04.800 --> 00:00:08.100\nThe next line starts when speech moves on.\n";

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
        <section className="hero-center" id="tool" aria-labelledby="home-title">
          <div className="hero-copy">
            <h1 id="home-title">{home.h1}</h1>
            <p className="lede">{home.heroText}</p>
            <ul className="hero-pills">
              <li>On-device Whisper · Private</li>
              <li>No Sign-Up</li>
              <li>TXT · SRT · VTT</li>
            </ul>
          </div>
          <div className="hero-shell" data-capability="tiktok-transcript" data-operation="tool-spec">
            <ToolFrame
              id="tiktok-transcript"
              label={home.h1}
              state={toolState}
              error={toolError}
            >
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
        <div className="ss-container">
          <p className="updated">
            <time dateTime={home.dateModified}>Last updated December 9, 2026</time>
          </p>
        </div>
        {sections.map((section) => (
          <Section
            key={section.id}
            id={section.id}
            title={section.title}
            lead={section.body}
            band
            aside={
              section.id === "export" ? (
                <div className="export-samples" role="region" aria-label="Sample export files">
                  <figure>
                    <figcaption>TXT</figcaption>
                    <pre>{SAMPLE_TXT}</pre>
                  </figure>
                  <figure>
                    <figcaption>SRT</figcaption>
                    <pre>{SAMPLE_SRT}</pre>
                  </figure>
                  <figure>
                    <figcaption>VTT</figcaption>
                    <pre>{SAMPLE_VTT}</pre>
                  </figure>
                </div>
              ) : undefined
            }
          >
            {section.steps ? (
              <Points
                ordered
                items={section.steps.map((step) => ({
                  title: step.title,
                  text: rich(step.body),
                }))}
              />
            ) : null}
            {section.items ? (
              <Cards>
                {section.items.map((item) => (
                  <article key={item.title} className="card">
                    <h3>{item.title}</h3>
                    <p>{rich(item.body)}</p>
                  </article>
                ))}
              </Cards>
            ) : null}
          </Section>
        ))}
        <Section id="faq" title="Questions" band>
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
        </Section>
      </main>
      <SiteFooter config={config} />
    </>
  );
}
