import type { NativeRouteProps } from "./registry";
import { PageShell, Sections } from "./PageShell";

export function AboutPage({ content, route, config }: NativeRouteProps) {
  const sections = (content.sections ?? []) as Parameters<typeof Sections>[0]["sections"];
  return (
    <PageShell currentPath={route.path} config={config}>
      <div className="ss-container page-lead">
        <h1>{content.h1}</h1>
        <p>{content.heroText}</p>
        <p>
          <a className="btn primary" href="/">
            Get a transcript
          </a>
        </p>
      </div>
      <Sections sections={sections} />
    </PageShell>
  );
}
