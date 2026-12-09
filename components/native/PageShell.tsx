import type { ReactNode } from "react";
import type { SiteConfig } from "@/lib/site-config";
import { EventReporter } from "@/components/site/EventReporter";
import { SiteHeader, SiteFooter } from "@/components/site/SiteChrome";

export function PageShell({
  currentPath,
  config,
  children,
}: {
  currentPath: string;
  config: SiteConfig;
  children: ReactNode;
}) {
  return (
    <>
      <a className="skip" href="#main">
        Skip to content
      </a>
      <EventReporter />
      <SiteHeader config={config} currentPath={currentPath} />
      <main id="main">{children}</main>
      <SiteFooter config={config} />
    </>
  );
}

type Section = {
  id: string;
  title: string;
  body: string;
  items?: { title: string; body: string }[];
  steps?: { title: string; body: string }[];
};

export function Sections({ sections }: { sections: Section[] }) {
  return (
    <>
      {sections.map((section) => (
        <section key={section.id} id={section.id} className="band" aria-labelledby={`${section.id}-h`}>
          <div className="wrap">
            <h2 id={`${section.id}-h`}>{section.title}</h2>
            <p>{renderCopy(section.body)}</p>
            {section.steps ? (
              <ol className="steps">
                {section.steps.map((step) => (
                  <li key={step.title}>
                    <strong>{step.title}</strong>
                    <span>{renderCopy(step.body)}</span>
                  </li>
                ))}
              </ol>
            ) : null}
            {section.items ? (
              <ul className="cards">
                {section.items.map((item) => (
                  <li key={item.title}>
                    <strong>{item.title}</strong>
                    <span>{renderCopy(item.body)}</span>
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        </section>
      ))}
    </>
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
