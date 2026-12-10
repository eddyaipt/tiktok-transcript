"use client";

import { useEffect } from "react";
import { usePathname } from "next/navigation";
import { SiteEvents } from "@/components/SiteEvents";
import {
  installAnalyticsTags,
  recordCheckout,
  recordPageView,
  recordUpgradeQuotaClick,
  recordUpgradeWaitClick,
} from "@/lib/events";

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
  return <SiteEvents />;
}
