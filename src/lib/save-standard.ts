/**
 * One save standard for CROK.
 *
 * Auto-save (quick single edits) and the sticky Save bar (multi-field and
 * consequential edits) both go through these helpers so the words, the
 * debounce, the dirty check, and the Ctrl/Cmd+S shortcut stay the same.
 */

export const TEXT_DEBOUNCE_MS = 800;

export const LEAVE_PROMPT = "You have unsaved changes. Leave without saving?";

export type SavePhase = "idle" | "saving" | "saved" | "error";

export type AutoSaveMode = "instant" | "text";

export function valuesEqual<T>(a: T, b: T, equals?: (a: T, b: T) => boolean): boolean {
  if (Object.is(a, b)) return true;
  if (equals) return equals(a, b);
  try {
    return JSON.stringify(a) === JSON.stringify(b);
  } catch {
    return false;
  }
}

/** Instant controls save on the next tick. Text waits, unless a caller overrides it. */
export function debounceDelay(mode: AutoSaveMode, override?: number): number {
  if (mode === "instant") return 0;
  if (override != null && Number.isFinite(override) && override >= 0) return override;
  return TEXT_DEBOUNCE_MS;
}

export function isSaveShortcut(e: { key: string; metaKey?: boolean; ctrlKey?: boolean; altKey?: boolean }): boolean {
  return (Boolean(e.metaKey) || Boolean(e.ctrlKey)) && !e.altKey && e.key.toLowerCase() === "s";
}

/** Save stays dimmed until the form is dirty, valid, and not already writing. */
export function canCommitSave(opts: { dirty: boolean; pending?: boolean; valid?: boolean }): boolean {
  if (opts.pending) return false;
  if (opts.valid === false) return false;
  return opts.dirty;
}

/**
 * One in-app leave that is the accept handoff (estimate → job).
 * It does not ask, even if a form is flagged dirty. The next leave
 * still asks when something is actually unsaved.
 */
let acceptLeaveBypasses = 0;

export function allowAcceptNavigation(): void {
  acceptLeaveBypasses += 1;
}

export function acceptNavigationPending(): boolean {
  return acceptLeaveBypasses > 0;
}

/** True once, then the handoff is spent. */
export function consumeAcceptNavigationBypass(): boolean {
  if (acceptLeaveBypasses <= 0) return false;
  acceptLeaveBypasses -= 1;
  return true;
}

/**
 * True when navigation should stay on this screen.
 * An accept handoff is allowed through. A dirty form still blocks every other leave.
 */
export function shouldBlockNavigation(
  dirty: boolean,
  userConfirmedLeave: boolean,
  acceptHandoff = false,
): boolean {
  if (acceptHandoff) return false;
  if (!dirty) return false;
  return !userConfirmedLeave;
}

export function saveStatusText(phase: SavePhase): "Saving…" | "Saved" | "Couldn't save – Retry" | null {
  if (phase === "saving") return "Saving…";
  if (phase === "saved") return "Saved";
  if (phase === "error") return "Couldn't save – Retry";
  return null;
}

export function phaseFromFlags(flags: { pending?: boolean; error?: boolean; success?: boolean }): SavePhase {
  if (flags.pending) return "saving";
  if (flags.error) return "error";
  if (flags.success) return "saved";
  return "idle";
}

export type CancelTimer = () => void;
export type ScheduleTimer = (fn: () => void, ms: number) => CancelTimer;

type SaveFn<T> = (value: T) => Promise<unknown> | unknown;

/**
 * Debounced auto-save. The React hook is a thin wrapper around this so the
 * timing, stale-response, and retry rules can be tested without a browser.
 */
export class AutoSaveController<T> {
  phase: SavePhase = "idle";
  error: string | null = null;
  timer: CancelTimer | null = null;
  gen = 0;
  schedule: ScheduleTimer;
  notify: () => void;

  constructor(schedule: ScheduleTimer, notify: () => void = () => {}) {
    this.schedule = schedule;
    this.notify = notify;
  }

  emit(next: SavePhase, error: string | null) {
    if (this.phase === next && this.error === error) return;
    this.phase = next;
    this.error = error;
    this.notify();
  }

  clearTimer() {
    this.timer?.();
    this.timer = null;
  }

  /** Drop a response that belongs to an older edit. */
  invalidateInflight() {
    this.gen += 1;
  }

  sync(opts: {
    value: T;
    saved: T;
    save: SaveFn<T>;
    mode: AutoSaveMode;
    debounceMs?: number;
    equals?: (a: T, b: T) => boolean;
    enabled?: boolean;
  }) {
    if (opts.enabled === false) {
      this.clearTimer();
      return;
    }
    const dirty = !valuesEqual(opts.value, opts.saved, opts.equals);
    if (!dirty) {
      this.clearTimer();
      if (this.phase === "error") this.emit("idle", null);
      return;
    }
    if (this.phase === "saving") this.invalidateInflight();
    if (this.phase === "saved" || this.phase === "error") this.emit("idle", null);
    this.clearTimer();
    const snapshot = opts.value;
    const delay = debounceDelay(opts.mode, opts.debounceMs);
    this.timer = this.schedule(() => {
      this.timer = null;
      void this.run(snapshot, opts.save);
    }, delay);
  }

  flush(opts: {
    value: T;
    saved: T;
    save: SaveFn<T>;
    equals?: (a: T, b: T) => boolean;
    enabled?: boolean;
  }) {
    this.clearTimer();
    if (opts.enabled === false) return;
    if (valuesEqual(opts.value, opts.saved, opts.equals)) return;
    if (this.phase === "saving") this.invalidateInflight();
    void this.run(opts.value, opts.save);
  }

  retry(value: T, save: SaveFn<T>) {
    this.clearTimer();
    if (this.phase === "saving") this.invalidateInflight();
    void this.run(value, save);
  }

  async run(value: T, save: SaveFn<T>) {
    const id = ++this.gen;
    this.emit("saving", null);
    try {
      await save(value);
      if (this.gen !== id) return;
      this.emit("saved", null);
    } catch (err) {
      if (this.gen !== id) return;
      const message = err instanceof Error && err.message ? err.message : "Couldn't save";
      this.emit("error", message);
    }
  }
}

/** Last registered handler wins, so a nested editor (a line, a dialog) beats the page. */
export function createShortcutStack() {
  const stack: Array<{ id: number; run: () => void }> = [];
  let next = 0;
  return {
    push(run: () => void) {
      const id = ++next;
      stack.push({ id, run });
      return () => {
        const i = stack.findIndex((row) => row.id === id);
        if (i >= 0) stack.splice(i, 1);
      };
    },
    top(): (() => void) | null {
      return stack[stack.length - 1]?.run ?? null;
    },
    /** Returns true when this stack handled the key (caller should preventDefault). */
    handle(e: { key: string; metaKey?: boolean; ctrlKey?: boolean; altKey?: boolean }): boolean {
      if (!isSaveShortcut(e)) return false;
      const run = stack[stack.length - 1]?.run;
      if (!run) return false;
      run();
      return true;
    },
    get size() {
      return stack.length;
    },
  };
}

export const saveShortcutStack = createShortcutStack();

const unsaved = new Map<string, boolean>();
const unsavedSubs = new Set<() => void>();

export function setUnsavedFlag(id: string, on: boolean) {
  const prev = unsaved.get(id) === true;
  if (prev === on) return;
  if (on) unsaved.set(id, true);
  else unsaved.delete(id);
  unsavedSubs.forEach((fn) => fn());
}

export function unsavedActive(): boolean {
  return unsaved.size > 0;
}

export function subscribeUnsaved(fn: () => void): () => void {
  unsavedSubs.add(fn);
  return () => unsavedSubs.delete(fn);
}

/** Test helper. */
export function resetUnsavedFlags() {
  unsaved.clear();
  acceptLeaveBypasses = 0;
}
