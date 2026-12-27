import type { OfficeKind } from "@/lib/office";

/**
 * My Files -> office desk hand-off. My Files records the request and navigates
 * to the kind's route; the (kept-alive) OfficeDesk for that kind takes it when
 * it is mounted or already listening.
 */
export type OfficeOpenRequest = { kind: OfficeKind; docId: string; name: string; at: number };

const STORE_KEY = "crok-office-open";

function store(): Storage | null {
  try {
    return globalThis.sessionStorage ?? null;
  } catch {
    return null;
  }
}

/** Survives a full-page navigation, e.g. opening a file saved in the Knapsack. */
function keepForReload(req: OfficeOpenRequest) {
  try {
    store()?.setItem(STORE_KEY, JSON.stringify(req));
  } catch {
    /* in-memory only */
  }
}

function takeKept(kind: OfficeKind): OfficeOpenRequest | null {
  const s = store();
  try {
    const raw = s?.getItem(STORE_KEY);
    if (!raw) return null;
    const r = JSON.parse(raw) as OfficeOpenRequest;
    if (!r || r.kind !== kind || typeof r.docId !== "string" || typeof r.at !== "number") return null;
    s?.removeItem(STORE_KEY);
    return Date.now() - r.at < 60_000 ? r : null;
  } catch {
    return null;
  }
}

let pending: OfficeOpenRequest | null = null;
const listeners = new Set<() => void>();

export function requestOfficeOpen(kind: OfficeKind, docId: string, name: string) {
  pending = { kind, docId, name, at: Date.now() };
  keepForReload(pending);
  for (const l of listeners) l();
}

/** The waiting request for this kind (once), if it is fresh. */
export function takeOfficeOpen(kind: OfficeKind): OfficeOpenRequest | null {
  if (!pending || pending.kind !== kind) return takeKept(kind);
  const r = pending;
  pending = null;
  try {
    store()?.removeItem(STORE_KEY);
  } catch {
    /* ignore */
  }
  return Date.now() - r.at < 60_000 ? r : null;
}

export function onOfficeOpen(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Sidebar -> office desk: "new" (a blank file now) or "open" (the file picker).
 * The route reads `?new=1` / `?open=1`, records it here, and drops the flag
 * from the address so Back does not make another blank.
 */
export type OfficeIntentRequest = { kind: OfficeKind; intent: "new" | "open"; at: number };

let pendingIntent: OfficeIntentRequest | null = null;

export function requestOfficeIntent(kind: OfficeKind, intent: "new" | "open") {
  pendingIntent = { kind, intent, at: Date.now() };
  for (const l of listeners) l();
}

/** The waiting sidebar request for this kind (once), if it is fresh. */
export function takeOfficeIntent(kind: OfficeKind): OfficeIntentRequest | null {
  if (!pendingIntent || pendingIntent.kind !== kind) return null;
  const r = pendingIntent;
  pendingIntent = null;
  return Date.now() - r.at < 60_000 ? r : null;
}
