import { officeOrigin, type OfficeKind } from "@/lib/office";
import { createSessionPrefetch, sessionPrefetchTarget } from "@/lib/office-prefetch";
import { getOfficeAutosaveConfigured, getOfficeTicket } from "@/lib/office-ticket";

/** A saved office file on office.crok.us.com (the office container), owned by the signed-in user. */
export type OfficeDoc = {
  id: string;
  kind: OfficeKind;
  name: string;
  version: number;
  size: number;
  /** My Files folder ("Office" for files made in the office apps). */
  folder?: string;
  ext?: string;
  createdAt?: string;
  updatedAt?: string;
  /** false while a "new" doc has never been saved (nothing typed yet). */
  saved?: boolean;
  pending?: boolean;
};

export const OFFICE_DOC_ID = /^[a-f0-9]{16}$/;

let cached: { ticket: string; exp: number } | null = null;
let autosaveKnown: boolean | null = null;

export function dropOfficeTicket() {
  cached = null;
}

/** Unix expiry of the cached ticket, or null when the browser still needs one. */
export function officeTicketExpiry(): number | null {
  return cached?.exp ?? null;
}

/** Fill the 5-minute cache. A fresh ticket is not requested again. */
export async function warmOfficeTicket(): Promise<void> {
  if (!(await officeAutosaveReady())) return;
  await officeTicket(false);
}

/**
 * Office autosave is a separate host. When this server has no ticket secret,
 * skip the ticket request so the shell does not log "sign-in ticket unavailable".
 */
export async function officeAutosaveReady(): Promise<boolean> {
  if (autosaveKnown != null) return autosaveKnown;
  try {
    const res = await getOfficeAutosaveConfigured();
    autosaveKnown = Boolean(res?.configured);
  } catch {
    return false;
  }
  return autosaveKnown;
}

/** The office host could not be given a sign-in ticket. Handled in the office UI. Never a reason to reload the app. */
export class OfficeTicketError extends Error {
  constructor() {
    super("sign-in ticket unavailable");
    this.name = "OfficeTicketError";
  }
}

function pause(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Short-lived ticket (5 min) proving who we are to the office signer; reused until ~1 min left.
 * A miss is retried quietly here. Callers show inline state. They do not reload the page.
 */
export async function officeTicket(fresh = false): Promise<string> {
  if (!(await officeAutosaveReady())) throw new OfficeTicketError();
  const now = Math.floor(Date.now() / 1000);
  if (!fresh && cached && cached.exp - now > 60) return cached.ticket;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const t = await getOfficeTicket();
      if (!t?.ticket) throw new OfficeTicketError();
      cached = { ticket: t.ticket, exp: t.expiresAt };
      return t.ticket;
    } catch {
      cached = null;
      if (attempt < 2) await pause(400 * (attempt + 1));
    }
  }
  throw new OfficeTicketError();
}

async function officeFetch(
  path: string,
  params: Record<string, string>,
  init?: RequestInit,
  hooks?: { onTicket?: () => void },
): Promise<Response> {
  const origin = officeOrigin();
  const go = async (fresh: boolean) => {
    const ticket = await officeTicket(fresh);
    hooks?.onTicket?.();
    const qs = new URLSearchParams({ ...params, ticket });
    return fetch(`${origin}/crok/${path}?${qs.toString()}`, { credentials: "omit", ...init });
  };
  const res = await go(false);
  if (res.status !== 401) return res;
  cached = null;
  return go(true);
}

async function json<T>(res: Response): Promise<T> {
  const body = (await res.json().catch(() => ({}))) as T & { error?: unknown };
  if (!res.ok) throw new Error(typeof body.error === "string" ? body.error : `office ${res.status}`);
  return body;
}

export async function listOfficeDocs(kind: OfficeKind): Promise<OfficeDoc[]> {
  const body = await json<{ docs: OfficeDoc[] }>(await officeFetch("docs", { kind }));
  return body.docs ?? [];
}

/** null when the doc is gone (deleted, or a "new" doc closed without typing). */
export async function officeDocInfo(id: string): Promise<OfficeDoc | null> {
  const res = await officeFetch(`docs/${id}`, {});
  if (res.status === 404) return null;
  return (await json<{ doc: OfficeDoc }>(res)).doc;
}

export async function renameOfficeDoc(id: string, name: string): Promise<OfficeDoc> {
  const res = await officeFetch(`docs/${id}/rename`, {}, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name }),
  });
  return (await json<{ doc: OfficeDoc }>(res)).doc;
}

/** Moves the file to the user's trash on the office container (not a hard delete). */
export async function deleteOfficeDoc(id: string): Promise<void> {
  await json<{ ok: boolean }>(await officeFetch(`docs/${id}/delete`, {}, { method: "POST" }));
}

/** Ask the document server to save an open doc right now. code 4 = nothing new to save. */
export async function forceSaveOfficeDoc(id: string): Promise<{ ok: boolean; code: number }> {
  return json<{ ok: boolean; code: number }>(await officeFetch(`docs/${id}/forcesave`, {}, { method: "POST" }));
}

export type OfficeSession =
  | { status: "ok"; config: Record<string, unknown>; doc: OfficeDoc | null }
  | { status: "missing" | "denied" | "no-signer" };

/**
 * doc: a doc id, "new" (blank, saved on first change) or "slot" (file from before documents existed).
 * The request carries the sign-in ticket (officeFetch). A new document's blank
 * template is /crok/sample/<kind>.<ext> with a short-lived signature the signer
 * mints into the editor config. The desk does not fetch that file.
 */
export async function openOfficeSession(
  kind: OfficeKind,
  pane: string,
  doc: string,
  name?: string,
  hooks?: { onTicket?: () => void; onSession?: () => void },
): Promise<OfficeSession> {
  const params: Record<string, string> = { kind, pane, doc };
  if (name) params.name = name;
  const res = await officeFetch("session", params, undefined, { onTicket: hooks?.onTicket });
  if (res.status === 404) {
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    return { status: body.error === "not found" ? "no-signer" : "missing" };
  }
  if (res.status === 401) return { status: "denied" };
  if (!res.ok) throw new Error(`session ${res.status}`);
  const body = (await res.json()) as Record<string, unknown> & { crokDoc?: OfficeDoc };
  hooks?.onSession?.();
  const { crokDoc, ...config } = body;
  return { status: "ok", config, doc: crokDoc ?? null };
}

let sessionPrefetch: ReturnType<typeof createSessionPrefetch> | null = null;

/**
 * Hover or focus on a saved file. One /crok/session at a time, after a short pause.
 * "new" never reaches the signer from here.
 */
export function prefetchOfficeSession(kind: OfficeKind, docId: string): void {
  if (!sessionPrefetchTarget(docId)) return;
  if (typeof window === "undefined") return;
  sessionPrefetch ??= createSessionPrefetch({
    schedule: (fn, ms) => window.setTimeout(fn, ms),
    cancel: (id) => window.clearTimeout(id as ReturnType<typeof setTimeout>),
    open: (k, id) => openOfficeSession(k, "1", id).then(() => undefined),
  });
  sessionPrefetch.intent(kind, docId);
}
