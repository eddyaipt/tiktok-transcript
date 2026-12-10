"use client";

import { useEffect } from "react";
import { usePathname } from "next/navigation";
import {
  installAnalyticsTags,
  recordCheckout,
  recordEvent,
  recordPageView,
  recordUpgradeQuotaClick,
  recordUpgradeWaitClick,
} from "@/lib/events";

/**
 * Selling-funnel delegate (owner-accounts.md), copied as specified.
 * A terminal data-state of success or result is the result step, once per attempt.
 */
export function installShipsiteFunnel(track: (name: string, props?: Record<string, string | number | boolean>) => void): { stop: () => void } {
  const TERMINAL = new Set(["success", "result"]);
  const root = document.querySelector("[data-tool-output], [data-state]") || document.body;
  const state = { attempt: "", resultSent: false, seen: new WeakSet<Element>() };
  const attemptOf = () => root.getAttribute("data-attempt") || "";
  const emit = (name: string, props: Record<string, string | number | boolean>) => {
    track(name, props);
    document.documentElement.setAttribute("data-shipsite-funnel", name);
  };
  const scan = () => {
    const attempt = attemptOf();
    if (attempt !== state.attempt) { state.attempt = attempt; state.resultSent = false; state.seen = new WeakSet(); }
    const nodes = root.querySelectorAll("[data-state]");
    nodes.forEach((node) => {
      if (!TERMINAL.has(node.getAttribute("data-state") || "")) return;
      if (node.closest("[hidden], [inert]")) return;
      if (state.resultSent || state.seen.has(node)) return;
      state.seen.add(node);
      state.resultSent = true;
      emit("result", { attempt_id: attempt });
    });
  };
  const mo = new MutationObserver(scan);
  mo.observe(root, { subtree: true, attributes: true, attributeFilter: ["data-state", "data-attempt", "hidden"] });
  const clicks = (event: Event) => {
    const node = event.target instanceof Element ? event.target.closest("[data-shipsite-paywall], [data-shipsite-cta]") : null;
    if (!node || state.seen.has(node)) return;
    state.seen.add(node);
    const props = {
      moment: node.getAttribute("data-shipsite-moment") || "",
      offer: node.getAttribute("data-shipsite-offer") || node.getAttribute("data-product") || "",
      variant: node.getAttribute("data-shipsite-variant") || "",
    };
    emit(node.hasAttribute("data-shipsite-cta") ? "cta_click" : "paywall_shown", props);
  };
  document.addEventListener("click", clicks, true);
  scan();
  return { stop() { mo.disconnect(); document.removeEventListener("click", clicks, true); } };
}

/**
 * Client navigations only. The first paint is the document request, which the
 * Worker already records, so this never fires page_view on load.
 * A click on a Coming soon plan, or on a checkout link that is not rendered
 * while sales are off, is recorded at the moment it happens.
 */
export function EventReporter() {
  const pathname = usePathname();
  useEffect(() => {
    installAnalyticsTags();
    const funnel = installShipsiteFunnel((name, props) => {
      if (name === "result") recordEvent("task_complete", props);
    });
    return () => funnel.stop();
  }, []);
  useEffect(() => {
    recordPageView(pathname || "/");
  }, [pathname]);
  useEffect(() => {
    function onClick(event: MouseEvent) {
      const target = event.target;
      if (!(target instanceof Element)) return;
      const node = target.closest("a, button");
      if (!node) return;
      const href = node.getAttribute("href") || "";
      if (href.includes("/api/pay/checkout")) {
        const plan = node.getAttribute("data-product") || "";
        const moment = node.getAttribute("data-shipsite-moment") || "";
        recordCheckout(plan, moment || undefined);
        if (moment === "wait") recordUpgradeWaitClick(plan);
        if (moment === "limit" || moment === "quota") recordUpgradeQuotaClick(plan);
        return;
      }
      const soon = node.closest("[data-shipsite-plan]");
      if (soon && /coming soon|checkout opens/i.test(node.textContent || "")) {
        const plan = soon.getAttribute("data-shipsite-plan") || "";
        recordCheckout(plan, "coming-soon");
      }
    }
    document.addEventListener("click", onClick);
    return () => document.removeEventListener("click", onClick);
  }, []);
  return null;
}
