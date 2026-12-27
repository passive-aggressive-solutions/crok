/**
 * Split-view limits for the Windows desktop.
 * Pure: no DOM, no Guacamole, no network.
 *
 * A split pane must not open a full-screen, high-dpi session. Extra full-app
 * iframes wait until that session is up, one at a time, so the browser is not
 * asked to boot Windows and two more CROK apps in the same moment.
 */

export const WINDOWS_SPLIT_MAX_WIDTH = 1920;
export const WINDOWS_SPLIT_MAX_HEIGHT = 1080;
export const WINDOWS_SPLIT_DPI = 96;
/** Hidden this long before the tunnel is closed. Shorter flips are layout, not a leave. */
export const WINDOWS_HIDE_MS = 30_000;
export const WINDOWS_LONG_TASK_MS = 2_000;
/** Third pane and later, when Windows is open, wait at most this long to start. */
export const WINDOWS_IFRAME_HOLD_MS = 5_000;
export const WINDOWS_DEFER_PANE = 2;

export const WINDOWS_PAUSED = "Windows paused, click to resume";

export type WindowsConnectSize = { width: number; height: number; dpi: number };

/**
 * Pixels and dpi for one connect. Null when the pane has no box yet.
 * A split pane stays at most 1920×1080 and 96 dpi. A whole window keeps the
 * device dpi, capped at 192.
 */
export function windowsConnectSize(input: {
  width: number;
  height: number;
  dpi: number;
  split: boolean;
}): WindowsConnectSize | null {
  const width = Math.floor(input.width);
  const height = Math.floor(input.height);
  if (!(width >= 2) || !(height >= 2)) return null;
  const dpi = Math.round(input.dpi) || 96;
  if (!input.split) {
    return {
      width: Math.max(640, width),
      height: Math.max(480, height),
      dpi: Math.max(48, Math.min(192, dpi)),
    };
  }
  return {
    width: Math.min(WINDOWS_SPLIT_MAX_WIDTH, Math.max(640, width)),
    height: Math.min(WINDOWS_SPLIT_MAX_HEIGHT, Math.max(480, height)),
    dpi: WINDOWS_SPLIT_DPI,
  };
}

/** The picture stays off while the pane is covered or has no box. The tunnel stays up. */
export function windowsDisplayHeld(input: { width: number; height: number; frameHidden: boolean }): boolean {
  return input.frameHidden || !(input.width >= 2) || !(input.height >= 2);
}

/** A long task on the main thread while the desktop is live. */
export function windowsLongTaskPause(durationMs: number, live: boolean): boolean {
  return live && durationMs >= WINDOWS_LONG_TASK_MS;
}

/** `/apps/windows`, with or without a query. Other apps are not this pane. */
export function isWindowsPanePath(path: string): boolean {
  if (!path.startsWith("/")) return false;
  const cut = path.search(/[?#]/);
  const pathname = (cut < 0 ? path : path.slice(0, cut)).replace(/\/+$/, "") || "/";
  return pathname === "/apps/windows";
}

/**
 * Hold this full-app iframe until Windows is connected (or the wait has passed)
 * and the previous deferred iframe has loaded. Windows itself is never held.
 * Pane index 0 is the main page. Index 2 is the third pane.
 */
export function splitIframeHeld(input: {
  index: number;
  windows: boolean;
  windowsPresent: boolean;
  windowsReady: boolean;
  earlierDeferredLoaded: boolean;
}): boolean {
  if (input.windows || !input.windowsPresent || input.index < WINDOWS_DEFER_PANE) return false;
  if (!input.windowsReady) return true;
  return !input.earlierDeferredLoaded;
}
