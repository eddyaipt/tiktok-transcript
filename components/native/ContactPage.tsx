"use client";

import { useState } from "react";
import type { NativeRouteProps } from "./registry";
import { PageShell, Sections } from "./PageShell";

export function ContactPage({ content, route, config }: NativeRouteProps) {
  const [status, setStatus] = useState("");
  const [pending, setPending] = useState(false);
  const sections = (content.sections ?? []) as Parameters<typeof Sections>[0]["sections"];

  async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    setStatus("Sending.");
    setPending(true);
    try {
      const res = await fetch("/api/_site/contact", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name: data.get("name"),
          email: data.get("email"),
          message: data.get("message"),
          path: "/contact/",
        }),
      });
      if (!res.ok) throw new Error("fail");
      setStatus("Sent. The owner can act on it.");
      form.reset();
    } catch {
      setStatus("Not sent. Try again.");
    } finally {
      setPending(false);
    }
  }

  return (
    <PageShell currentPath={route.path} config={config}>
      <div className="ss-container page-lead">
        <h1>{content.h1}</h1>
        <p>{renderCopy(content.heroText)}</p>
      </div>
      <form className="ss-container contact-form" data-shipsite-contact data-capability="contact-message" data-operation="text-transform" onSubmit={onSubmit}>
        <label>
          Email
          <input type="email" name="email" required autoComplete="email" />
        </label>
        <label>
          Message
          <textarea name="message" required rows={6} />
        </label>
        <button className="btn primary" type="submit" aria-busy={pending} disabled={pending}>
          {pending ? "Sending" : "Send"}
        </button>
        <p data-shipsite-status data-tool-output data-state={status.startsWith("Sent") ? "success" : status ? "error" : "idle"} role="status" aria-live="polite">
          {status}
        </p>
      </form>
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
