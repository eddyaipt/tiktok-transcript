"use client";

import siteConfig from "./site-config.json";

type EventProps = Record<string, string | number | boolean | null>;

type Queued = { name: string; path: string; props: EventProps; at: string };

declare global {
  interface Window {
    __shipsiteEvents?: Queued[];
    dataLayer?: unknown[];
    gtag?: (...args: unknown[]) => void;
  }
}

type AnalyticsTags = {
  ga4?: string;
  gtm?: string;
  clarity?: string;
  cloudflare?: string;
  plausible?: { domain?: string; src?: string } | string;
};

/** The page reads analyticsTags. Tags are installed only when the config declares one. */
const analyticsTags: AnalyticsTags = (siteConfig as { analyticsTags?: AnalyticsTags }).analyticsTags ?? {};

function productionPage(): boolean {
  return (siteConfig as { environment?: string }).environment === "production";
}

function appendScript(src: string, mark: string, setup?: (script: HTMLScriptElement) => void): void {
  if (document.querySelector(`script[data-shipsite-analytics="${mark}"]`)) return;
  const script = document.createElement("script");
  script.src = src;
  script.async = true;
  script.dataset.shipsiteAnalytics = mark;
  setup?.(script);
  document.head.appendChild(script);
}

/** Loads the tags analyticsTags names, production only: GA4, GTM, Clarity, Cloudflare, Plausible. */
export function installAnalyticsTags(): void {
  if (typeof document === "undefined" || !productionPage()) return;
  const tags = analyticsTags;
  if (tags.ga4) {
    appendScript(`https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(tags.ga4)}`, "ga4");
    window.dataLayer = window.dataLayer || [];
    function gtag(this: void) {
      window.dataLayer?.push(arguments);
    }
    const send = gtag as unknown as NonNullable<Window["gtag"]>;
    window.gtag = send;
    send("js", new Date());
    send("config", tags.ga4);
  }
  if (tags.gtm) {
    window.dataLayer = window.dataLayer || [];
    window.dataLayer.push({ "gtm.start": Date.now(), event: "gtm.js" });
    appendScript(`https://www.googletagmanager.com/gtm.js?id=${encodeURIComponent(tags.gtm)}`, "gtm");
  }
  if (tags.clarity) {
    appendScript(`https://www.clarity.ms/tag/${encodeURIComponent(tags.clarity)}`, "clarity");
  }
  if (tags.cloudflare) {
    appendScript("https://static.cloudflareinsights.com/beacon.min.js", "cloudflare", (script) => {
      script.dataset.cfBeacon = JSON.stringify({ token: tags.cloudflare });
    });
  }
  const plausible = tags.plausible;
  if (plausible) {
    const domain = typeof plausible === "string" ? plausible : plausible.domain || "";
    const src = typeof plausible === "string" ? "https://plausible.io/js/script.js" : plausible.src || "https://plausible.io/js/script.js";
    if (domain) {
      appendScript(src, "plausible", (script) => {
        script.defer = true;
        script.dataset.domain = domain;
      });
    }
  }
}

const attempt = { id: "", started: false, startedAt: 0 };
let lastPage = "";
let installed = false;

function hex16(): string {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** The visit id the page sends as sid. 16 hex, reused for the visit so task_complete and export join the same row the visit started. */
const SID_KEY = "shipsite_sid";
function visitId(): string {
  try {
    const stored = sessionStorage.getItem(SID_KEY) ?? "";
    if (/^[0-9a-f]{16}$/i.test(stored)) return stored;
    const next = hex16();
    sessionStorage.setItem(SID_KEY, next);
    return next;
  } catch {
    return hex16();
  }
}

function pagePath(): string {
  const path = window.location.pathname || "/";
  return path.endsWith("/") ? path : `${path}/`;
}

/** One helper for every recorded moment. Aggregate mode stores no visit id. */
export function recordEvent(name: string, props: EventProps = {}): void {
  if (typeof window === "undefined") return;
  if (!installed) {
    installed = true;
    installAnalyticsTags();
  }
  const path = pagePath();
  const entry: Queued = { name, path, props, at: new Date().toISOString() };
  const queue = (window.__shipsiteEvents = window.__shipsiteEvents ?? []);
  queue.push(entry);
  if (productionPage()) {
    try {
      window.gtag?.("event", name, props);
    } catch {
      /* a vendor failure never blocks the record */
    }
    try {
      const plausible = (window as Window & { plausible?: (event: string, options?: { props: EventProps }) => void }).plausible;
      plausible?.(name, { props });
    } catch {
      /* ignore */
    }
    try {
      const clarity = (window as Window & { clarity?: (command: string, ...args: string[]) => void }).clarity;
      clarity?.("event", name);
      clarity?.("set", "funnel_step", name);
    } catch {
      /* ignore */
    }
  }
  const body = { name, path, props, sid: visitId() };
  const blob = new Blob([JSON.stringify(body)], { type: "application/json" });
  if (typeof navigator.sendBeacon === "function" && navigator.sendBeacon("/api/_site/events", blob)) return;
  const sent = fetch("/api/_site/events", { method: "POST", body: blob, keepalive: true });
  void sent.then((response) => response.body?.cancel()).catch(() => undefined);
}

export function recordTaskStart(): void {
  if (!attempt.id) attempt.id = hex16();
  const retry = attempt.started;
  attempt.started = true;
  attempt.startedAt = Date.now();
  recordEvent("task_start", { attempt_id: attempt.id, retry });
}

export function recordTaskComplete(): void {
  if (!attempt.id) attempt.id = hex16();
  const duration = attempt.startedAt ? Math.max(0, Math.round((Date.now() - attempt.startedAt) / 1000)) : 0;
  recordEvent("task_complete", { attempt_id: attempt.id, duration_seconds: duration });
  attempt.started = false;
  attempt.id = "";
  attempt.startedAt = 0;
}

export function recordTaskError(reason: string): void {
  if (!attempt.id) attempt.id = hex16();
  recordEvent("task_error", { attempt_id: attempt.id, reason });
  attempt.started = false;
  attempt.id = "";
  attempt.startedAt = 0;
}

export function recordExport(format: string): void {
  recordEvent("export", { format });
}

/** purchase is written only by the payment webhook, never from the page. */
export function recordPurchase(): void {
  return;
}

export function recordCheckout(plan: string, moment?: string): void {
  recordEvent("checkout", moment ? { plan, moment } : { plan });
}

export function recordUpgradeWaitClick(plan?: string): void {
  recordEvent("upgrade_wait_click", plan ? { plan, moment: "wait" } : { moment: "wait" });
}

export function recordUpgradeQuotaClick(plan?: string): void {
  recordEvent("upgrade_quota_click", plan ? { plan, moment: "quota" } : { moment: "quota" });
}

/**
 * Every page view, including the first. The first one that opens a visit
 * carries entrance: true. Nothing is stored in the browser for it.
 */
export function recordPageView(nextPath?: string): void {
  const path = nextPath ? (nextPath.endsWith("/") ? nextPath : `${nextPath}/`) : pagePath();
  if (lastPage === path) return;
  const first = lastPage === "";
  lastPage = path;
  const props: EventProps = {};
  if (first) {
    const nav = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
    const ref = document.referrer;
    let otherHost = false;
    if (ref) {
      try {
        const host = new URL(ref).hostname;
        otherHost = host !== window.location.hostname;
        if (otherHost) props.referrer = host;
      } catch {
        /* a referrer that is not a URL is not a source */
      }
    }
    if ((!ref || otherHost) && nav?.type !== "reload") props.entrance = true;
    const source = new URLSearchParams(window.location.search).get("utm_source");
    if (source) props.utm_source = source.slice(0, 80);
  }
  recordEvent("page_view", props);
}
