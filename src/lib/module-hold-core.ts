/**
 * Hold-and-swap navigation. The pieces that decide what a left-nav click shows
 * while the next screen is loading. Kept free of React so a test can run them.
 *
 * The rule: the screen the user left stays on screen, untouched, until the
 * screen they clicked is ready. Then one swap. No "Checking…" placeholder, no
 * old page painted under the new address, no blank frame in between.
 */

/** How long a module's open/closed answer is trusted before it is asked again. */
export const MODULE_HOLD_STALE_MS = 20_000;

/** The longest a click waits for the module's open/closed answer before it goes ahead without it. */
export const MODULE_HOLD_WAIT_MS = 4_000;

/** A load shorter than this never shows the top progress bar, so quick clicks stay perfectly still. */
export const NAV_PROGRESS_DELAY_MS = 350;

/**
 * Router options for in-app navigation.
 * - preload on intent: hovering or touching a link fetches its code and data first.
 * - pending 15 s: no route swaps to a pending fallback (blank) while its data loads.
 *   The old screen stays up, and the progress bar shows after ${NAV_PROGRESS_DELAY_MS} ms.
 * - pending min 0: nothing is held back artificially once the new screen is ready.
 */
export const NAV_ROUTER_OPTIONS = {
  defaultPreload: "intent",
  defaultPendingMs: 15_000,
  defaultPendingMinMs: 0,
} as const;

export function moduleHoldKey(moduleId: string) {
  return ["module-hold", moduleId] as const;
}

type RenderedState = {
  matches: ReadonlyArray<{ pathname: string }>;
  location: { pathname: string };
};

/**
 * The path of the screen that is on screen right now. The address bar
 * (`location`) moves the moment a link is clicked; the matches move only when
 * the new screen is ready to show. Anything that decides what to render must
 * read the matches, or it acts on a screen that is not there yet.
 */
export function renderedPathname(state: RenderedState): string {
  const last = state.matches.length ? state.matches[state.matches.length - 1] : undefined;
  return last?.pathname ?? state.location.pathname;
}
