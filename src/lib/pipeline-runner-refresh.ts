/**
 * Visibility-aware cadence for the runner refresh. Pure: no React, no network, safe to test
 * with fake timers.
 *
 * While the tab is visible (document.visibilityState is not "hidden"), refresh once now and
 * then every intervalMs. While it is hidden, no timer runs at all. When it becomes visible
 * again, refresh once right away and resume the cadence. Window blur alone does not pause:
 * a page on a second monitor is still visible, so only visibilityState decides.
 * At most one timer exists at any time; stop() clears it and removes the listeners.
 */
export type VisibilityDoc = {
  visibilityState: string;
  addEventListener: (type: "visibilitychange", fn: () => void) => void;
  removeEventListener: (type: "visibilitychange", fn: () => void) => void;
};

export type FocusWin = {
  addEventListener: (type: "focus" | "blur", fn: () => void) => void;
  removeEventListener: (type: "focus" | "blur", fn: () => void) => void;
};

export type RunnerRefreshLoop = {
  /** Re-read visibility now (used by the listeners and by tests). */
  sync: () => void;
  stop: () => void;
  /** True while a timer is scheduled. */
  running: () => boolean;
};

export function startRunnerRefreshLoop(opts: {
  intervalMs: number;
  refresh: () => void;
  doc: VisibilityDoc;
  win?: FocusWin | null;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (id: unknown) => void;
}): RunnerRefreshLoop {
  const setTimer = opts.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = opts.clearTimer ?? ((id) => clearTimeout(id as ReturnType<typeof setTimeout>));
  let timer: unknown = null;
  let active = false;
  let stopped = false;

  const clear = () => {
    if (timer != null) clearTimer(timer);
    timer = null;
  };
  const schedule = () => {
    clear();
    timer = setTimer(() => {
      timer = null;
      if (stopped || !active) return;
      opts.refresh();
      schedule();
    }, opts.intervalMs);
  };
  const sync = () => {
    if (stopped) return;
    const visible = opts.doc.visibilityState !== "hidden";
    if (visible && !active) {
      active = true;
      opts.refresh();
      schedule();
    } else if (!visible && active) {
      active = false;
      clear();
    }
  };
  // Focus and blur only re-check visibility. A blurred but visible window keeps refreshing.
  const onFocusChange = () => sync();

  opts.doc.addEventListener("visibilitychange", sync);
  opts.win?.addEventListener("focus", onFocusChange);
  opts.win?.addEventListener("blur", onFocusChange);
  sync();

  return {
    sync,
    running: () => timer != null,
    stop: () => {
      if (stopped) return;
      stopped = true;
      active = false;
      clear();
      opts.doc.removeEventListener("visibilitychange", sync);
      opts.win?.removeEventListener("focus", onFocusChange);
      opts.win?.removeEventListener("blur", onFocusChange);
    },
  };
}
