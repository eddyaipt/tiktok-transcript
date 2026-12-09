import type { NativeRouteProps } from "./registry";
import { PageShell, Sections } from "./PageShell";

export function MethodologyPage({ content, route, config }: NativeRouteProps) {
  const sections = (content.sections ?? []) as Parameters<typeof Sections>[0]["sections"];
  return (
    <PageShell currentPath={route.path} config={config}>
      <div className="ss-container page-lead">
        <h1>{content.h1}</h1>
        <p>{renderCopy(content.heroText)}</p>
      </div>
      <Sections sections={sections} />
      <div className="ss-container end">
        <a className="btn primary" href="/#tool">
          Get a transcript
        </a>
      </div>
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
