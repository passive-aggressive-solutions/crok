/**
 * The one Windows desktop follows whichever pane is showing it.
 * Slots register here. The desktop itself stays mounted in the root document,
 * so a split layout change does not open a second session.
 */

const slots = new Set<HTMLElement>();
const listeners = new Set<() => void>();

let live = false;
const liveListeners = new Set<(live: boolean) => void>();

function emitSlots() {
  for (const fn of listeners) fn();
}

export function registerWindowsSlot(node: HTMLElement): () => void {
  slots.add(node);
  emitSlots();
  return () => {
    slots.delete(node);
    emitSlots();
  };
}

export function windowsSlotList(): HTMLElement[] {
  return [...slots];
}

/** The newest slot that has a box. A slot that is only passing through is skipped. */
export function activeWindowsSlot(): HTMLElement | null {
  const all = windowsSlotList();
  for (let i = all.length - 1; i >= 0; i -= 1) {
    const el = all[i]!;
    const box = el.getBoundingClientRect();
    if (box.width >= 2 && box.height >= 2 && el.style.visibility !== "hidden") return el;
  }
  return all[all.length - 1] ?? null;
}

export function subscribeWindowsSlots(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function markWindowsLive(next: boolean) {
  if (live === next) return;
  live = next;
  for (const fn of liveListeners) fn(next);
}

export function subscribeWindowsLive(fn: (live: boolean) => void): () => void {
  liveListeners.add(fn);
  fn(live);
  return () => liveListeners.delete(fn);
}
