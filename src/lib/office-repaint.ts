/**
 * Office editors are kept mounted while hidden, so the spreadsheet canvas can
 * come back with its row and column headers not repainted. The editor redraws
 * the whole sheet on a window `resize` event. Changing the editor iframe's
 * width by 1 px and putting it back fires that event inside the frame, without
 * reloading it, so unsaved edits stay.
 */

type NudgeState = { prev: string; raf: number; timer: number };

const pending = new WeakMap<HTMLIFrameElement, NudgeState>();

/** Smallest frame worth nudging (px). Smaller frames are not on screen. */
const MIN_FRAME_PX = 2;

function restore(frame: HTMLIFrameElement) {
  const state = pending.get(frame);
  if (!state) return;
  pending.delete(frame);
  if (state.raf) cancelAnimationFrame(state.raf);
  if (state.timer) window.clearTimeout(state.timer);
  frame.style.width = state.prev;
}

/** True when the frame is laid out and not hidden by itself or an ancestor. */
export function officeFrameShown(frame: HTMLIFrameElement): boolean {
  if (!frame.isConnected) return false;
  const rect = frame.getBoundingClientRect();
  if (rect.width < MIN_FRAME_PX || rect.height < MIN_FRAME_PX) return false;
  if (typeof frame.checkVisibility === "function") {
    return frame.checkVisibility({ visibilityProperty: true });
  }
  return getComputedStyle(frame).visibility !== "hidden";
}

/**
 * Nudge one editor iframe: width `calc(100% - 1px)`, restored on the next
 * frame. A second call while one is pending does nothing, so quick repeated
 * events never stack, and a timer restores the width even if animation frames
 * are paused.
 */
export function nudgeOfficeFrame(frame: HTMLIFrameElement | null | undefined): boolean {
  if (!frame || pending.has(frame) || !officeFrameShown(frame)) return false;
  const state: NudgeState = { prev: frame.style.width, raf: 0, timer: 0 };
  pending.set(frame, state);
  frame.style.width = "calc(100% - 1px)";
  state.raf = requestAnimationFrame(() => {
    state.raf = 0;
    restore(frame);
  });
  state.timer = window.setTimeout(() => {
    state.timer = 0;
    restore(frame);
  }, 250);
  return true;
}

/** Nudge every shown editor iframe under `root` (the default is the office overlay). */
export function nudgeOfficeFrames(root?: ParentNode | null): number {
  if (typeof document === "undefined") return 0;
  const scope = root ?? document.querySelector('[data-testid="office-keep"]');
  if (!scope) return 0;
  let n = 0;
  for (const frame of Array.from(scope.querySelectorAll("iframe"))) {
    if (nudgeOfficeFrame(frame)) n += 1;
  }
  return n;
}

/** Wait for layout to settle after a show, then nudge. Returns a cancel function. */
export function scheduleOfficeRepaint(root?: ParentNode | null): () => void {
  if (typeof window === "undefined") return () => {};
  let raf = requestAnimationFrame(() => {
    raf = requestAnimationFrame(() => {
      raf = 0;
      nudgeOfficeFrames(root);
    });
  });
  return () => {
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
  };
}
