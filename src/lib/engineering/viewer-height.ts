/** Pure height math for the resizable Vault drawing view. No DOM, so node:test can cover it. */

export const VIEWER_HEIGHT_KEY = "crok.vault.viewer-height";
/** Preferred minimum when the window has room. */
export const VIEWER_HEIGHT_MIN = 240;
/** Floor so a short window does not force a taller view and a page scroll. */
export const VIEWER_HEIGHT_HARD_MIN = 160;
export const VIEWER_HEIGHT_STEP = 16;
export const VIEWER_HEIGHT_STEP_BIG = 64;
/** Space below the canvas for the resize handle, the pan/zoom hint, and page padding. */
export const VIEWER_HEIGHT_BELOW = 72;

export function parseStoredViewerHeight(raw: string | null | undefined): number | null {
  if (raw == null || raw === "") return null;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : null;
}

export function availableViewerHeight(anchorTop: number, viewportHeight: number, below = VIEWER_HEIGHT_BELOW): number {
  if (!Number.isFinite(anchorTop) || !Number.isFinite(viewportHeight)) return VIEWER_HEIGHT_MIN;
  return Math.max(VIEWER_HEIGHT_HARD_MIN, Math.floor(viewportHeight - anchorTop - below));
}

export function clampViewerHeight(height: number, available: number): number {
  const max = Number.isFinite(available) && available > 0 ? Math.max(VIEWER_HEIGHT_HARD_MIN, Math.floor(available)) : VIEWER_HEIGHT_MIN;
  const min = Math.min(VIEWER_HEIGHT_MIN, max);
  if (!Number.isFinite(height)) return max;
  return Math.round(Math.min(max, Math.max(min, height)));
}

/** Keyboard resize: returns the new height, or null when the key is not ours. */
export function viewerHeightKeyStep(
  key: string,
  shift: boolean,
  height: number,
  available: number,
): number | null {
  const step = shift ? VIEWER_HEIGHT_STEP_BIG : VIEWER_HEIGHT_STEP;
  switch (key) {
    case "ArrowUp":
      return clampViewerHeight(height + step, available);
    case "ArrowDown":
      return clampViewerHeight(height - step, available);
    case "Home":
      return clampViewerHeight(available, available);
    default:
      return null;
  }
}
