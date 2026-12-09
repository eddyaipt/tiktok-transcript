import type { ReactNode } from "react";
import type { SiteConfig } from "@/lib/site-config";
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
            <p>{section.body}</p>
            {section.steps ? (
              <ol className="steps">
                {section.steps.map((step) => (
                  <li key={step.title}>
                    <strong>{step.title}</strong>
                    <span>{step.body}</span>
                  </li>
                ))}
              </ol>
            ) : null}
            {section.items ? (
              <ul className="cards">
                {section.items.map((item) => (
                  <li key={item.title}>
                    <strong>{item.title}</strong>
                    <span>{item.body}</span>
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
