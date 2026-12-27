import { useEffect } from "react";
import { officeOrigin } from "@/lib/office";
import { officeTicketExpiry, warmOfficeTicket } from "@/lib/office-docs";
import {
  OFFICE_BUNDLE_WARM_KEY,
  OFFICE_WARM_KINDS,
  bundleWarmAllowed,
  officeEditorIndexUrl,
  officeWarmFrame,
  ticketWarmPlan,
} from "@/lib/office-prefetch";

type NetInfo = { saveData?: boolean; effectiveType?: string };

function readConnection(): NetInfo | null {
  if (typeof navigator === "undefined") return null;
  const conn = (navigator as Navigator & { connection?: NetInfo }).connection;
  if (!conn) return null;
  return {
    saveData: conn.saveData === true,
    effectiveType: typeof conn.effectiveType === "string" ? conn.effectiveType : undefined,
  };
}

/**
 * Warm the office ticket while /apps or My Files is visible, and once a session
 * load one hidden editor page (spreadsheet, then document) so the bundles are cached.
 */
export function useOfficeWarm() {
  useEffect(() => {
    let gone = false;
    let timer = 0;
    const clear = () => window.clearTimeout(timer);

    const arm = () => {
      clear();
      if (gone) return;
      const plan = ticketWarmPlan({
        visible: document.visibilityState === "visible",
        exp: officeTicketExpiry(),
        nowSec: Math.floor(Date.now() / 1000),
      });
      if (plan.action === "hold") return;
      if (plan.action === "wait") {
        timer = window.setTimeout(() => void tick(), plan.waitMs);
        return;
      }
      void tick();
    };

    const tick = async () => {
      if (gone || document.visibilityState !== "visible") return;
      try {
        await warmOfficeTicket();
      } catch {
        if (gone || document.visibilityState !== "visible") return;
        timer = window.setTimeout(() => void tick(), 60_000);
        return;
      }
      if (gone) return;
      const plan = ticketWarmPlan({
        visible: document.visibilityState === "visible",
        exp: officeTicketExpiry(),
        nowSec: Math.floor(Date.now() / 1000),
      });
      if (plan.action === "wait") timer = window.setTimeout(() => void tick(), plan.waitMs);
    };

    const onVis = () => {
      if (document.visibilityState === "visible") arm();
      else clear();
    };
    document.addEventListener("visibilitychange", onVis);
    arm();
    return () => {
      gone = true;
      clear();
      document.removeEventListener("visibilitychange", onVis);
    };
  }, []);

  useEffect(() => {
    let gone = false;
    let frame: HTMLIFrameElement | null = null;
    let current = "";
    let index = 0;
    const urls = OFFICE_WARM_KINDS.map((kind) => officeEditorIndexUrl(officeOrigin(), kind));

    const remove = () => {
      frame?.remove();
      frame = null;
    };

    const editorLoaded = (node: HTMLIFrameElement) => {
      try {
        const href = node.contentWindow?.location.href ?? "";
        return href !== "" && href !== "about:blank";
      } catch {
        // The office host is another origin. That throw means the editor page loaded.
        return true;
      }
    };

    const step = () => {
      if (gone) return;
      const url = urls[index];
      if (!url) {
        remove();
        return;
      }
      if (!frame) {
        try {
          if (window.sessionStorage.getItem(OFFICE_BUNDLE_WARM_KEY) === "1") return;
          window.sessionStorage.setItem(OFFICE_BUNDLE_WARM_KEY, "1");
        } catch {
          return;
        }
        const attrs = officeWarmFrame(url);
        frame = document.createElement("iframe");
        frame.title = attrs.title;
        frame.allow = attrs.allow;
        frame.inert = true;
        frame.tabIndex = attrs.tabIndex;
        frame.referrerPolicy = attrs.referrerPolicy;
        frame.setAttribute("aria-hidden", attrs.ariaHidden);
        frame.style.cssText = "position:fixed;left:0;top:0;width:0;height:0;border:0;opacity:0;pointer-events:none";
        frame.addEventListener("load", () => {
          if (!frame || frame.getAttribute("data-warm-src") !== current) return;
          if (!editorLoaded(frame)) return;
          step();
        });
      }
      index += 1;
      current = url;
      frame.setAttribute("data-warm-src", url);
      frame.src = url;
      if (!frame.isConnected) document.body.appendChild(frame);
    };

    const start = () => {
      if (gone) return;
      if (!bundleWarmAllowed(readConnection())) return;
      step();
    };

    const idleId = window.requestIdleCallback?.(start, { timeout: 5000 });
    const timer = idleId == null ? window.setTimeout(start, 1200) : 0;
    const onPageHide = () => {
      gone = true;
      remove();
    };
    window.addEventListener("pagehide", onPageHide);
    return () => {
      gone = true;
      if (idleId != null) window.cancelIdleCallback(idleId);
      else window.clearTimeout(timer);
      window.removeEventListener("pagehide", onPageHide);
      remove();
    };
  }, []);
}
