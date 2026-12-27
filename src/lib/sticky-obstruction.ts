import { useCallback } from "react";

/**
 * Secondary sticky bars (save, tab strips) sit under the app header or along
 * the bottom. The document is the phone scroller, so each showing bar publishes
 * its height and the root scroll-padding clears them on focus and scrollIntoView.
 * Inline save rows are not sticky and do not register.
 *
 * Registration is a ref callback, not a one-shot effect. A direct load of /lists
 * paints the shell's loading screen first, so the strip is not mounted when an
 * effect would run. The callback fires when the bar appears and its cleanup
 * runs when the bar leaves, on every route.
 */

export type StickyEdge = "top" | "bottom";

const VAR = {
  top: "--sticky-top",
  bottom: "--sticky-bottom",
} as const;

const heights: Record<StickyEdge, Map<Element, number>> = {
  top: new Map(),
  bottom: new Map(),
};

/** Sum of bar heights that are actually showing. Zero, negative, and non-finite values do not add space. */
export function stickySpan(values: Iterable<number>): number {
  let sum = 0;
  for (const n of values) {
    if (Number.isFinite(n) && n > 0) sum += n;
  }
  return sum;
}

function publish(edge: StickyEdge) {
  if (typeof document === "undefined") return;
  document.documentElement.style.setProperty(VAR[edge], `${stickySpan(heights[edge].values())}px`);
}

/** Track one bar. Returns a cleanup that drops its height from the published sum. */
export function observeStickyBar(el: Element | null, edge: StickyEdge): () => void {
  if (!el || typeof ResizeObserver === "undefined") return () => {};
  const measure = () => {
    const h = el.getBoundingClientRect().height;
    heights[edge].set(el, Number.isFinite(h) ? h : 0);
    publish(edge);
  };
  measure();
  const observer = new ResizeObserver(measure);
  observer.observe(el);
  return () => {
    observer.disconnect();
    heights[edge].delete(el);
    publish(edge);
  };
}

/**
 * Ref callback for one bar. A null node (loading shell, or the bar has not
 * mounted yet) does not publish. The returned cleanup drops the bar when it
 * unmounts. Pass "inline" for a save row that does not stick.
 */
export function stickyBarRef(edge: StickyEdge | "inline") {
  return (node: Element | null) => {
    if (edge === "inline" || !node) return;
    return observeStickyBar(node, edge);
  };
}

/** Ref for a sticky bar. Pass "inline" for a save row that does not stick. */
export function useStickyBar(edge: StickyEdge | "inline") {
  return useCallback((node: HTMLDivElement | null) => stickyBarRef(edge)(node), [edge]);
}
