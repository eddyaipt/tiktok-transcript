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
      const res = await fetch("/api/contact", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: data.get("email"), message: data.get("message") }),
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
        <p>{content.heroText}</p>
      </div>
      <form className="ss-container contact-form" data-shipsite-contact onSubmit={onSubmit}>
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
        <p data-shipsite-status role="status" aria-live="polite">
          {status}
        </p>
      </form>
      <Sections sections={sections} />
    </PageShell>
  );
}
