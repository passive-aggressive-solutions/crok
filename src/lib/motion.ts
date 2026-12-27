/**
 * View transitions and the small save / celebrate moments.
 * Missing API or prefers-reduced-motion runs the update with no animation.
 *
 * Route changes fade through the router. A tab click must not call
 * startViewTransition. Chrome will not run requestAnimationFrame while the
 * update callback's promise is pending, so a callback that waits for a frame
 * never settles. The old snapshot stays on screen until the 4 second
 * DOM-update timeout, and the tab that was already selected still looks selected.
 */

export type ViewHost = {
  startViewTransition?: (update: () => void | Promise<void>) => unknown;
};

export function prefersReducedMotion(matches?: (query: string) => boolean): boolean {
  const ask =
    matches ??
    (typeof window !== "undefined" ? (query: string) => window.matchMedia(query).matches : () => false);
  return ask("(prefers-reduced-motion: reduce)");
}

/** Run a DOM update inside a view transition, or immediately when motion is off. */
export function runViewTransition(update: () => void, host?: ViewHost | null, reduced?: boolean): void {
  const off = reduced ?? prefersReducedMotion();
  if (off || typeof host?.startViewTransition !== "function") {
    update();
    return;
  }
  try {
    host.startViewTransition(update);
  } catch {
    update();
  }
}

export type CelebrateReason = "estimate" | "badge";

/** Confetti only for an accepted estimate or a badge just earned. */
export function celebrate(reason: CelebrateReason): void {
  if (typeof window === "undefined") return;
  if (prefersReducedMotion()) return;
  window.dispatchEvent(new CustomEvent("crok-celebrate", { detail: reason }));
}
