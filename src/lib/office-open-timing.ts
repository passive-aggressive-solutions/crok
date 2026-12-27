import type { OfficeKindName } from "@/lib/office-load-core";

/** Milliseconds from the click. click is always 0. Nothing here is a file name. */
export type OfficeOpenMarks = {
  click: number;
  ticket: number;
  session: number;
  editor: number;
  appReady: number;
  documentReady: number;
};

export type OfficeOpenTiming = {
  at: string;
  kind: OfficeKindName;
  waitedMs: number;
  marks: OfficeOpenMarks;
};

/** What the stall path accepts for a finished open. The server stamps `at`. */
export type OfficeOpenEvent = {
  event: "open";
  kind: OfficeKindName;
  waitedMs: number;
  marks: OfficeOpenMarks;
};

const MAX_MS = 600_000;
const MAX_ROWS = 8;
const KINDS = new Set<OfficeKindName>(["cell", "word", "slide", "pdf"]);

const rows: OfficeOpenTiming[] = [];

function clampMs(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(MAX_MS, Math.round(n)));
}

function kindOf(kind: string): OfficeKindName {
  return KINDS.has(kind as OfficeKindName) ? (kind as OfficeKindName) : "word";
}

/** Offsets from the click, each at least as late as the one before it. */
export function officeOpenMarks(input: {
  clickAt: number;
  ticketAt: number;
  sessionAt: number;
  editorAt: number;
  appReadyAt: number;
  documentReadyAt: number;
}): OfficeOpenMarks {
  const base = input.clickAt;
  const rel = (at: number) => clampMs(at - base);
  const click = 0;
  const ticket = Math.max(click, rel(input.ticketAt));
  const session = Math.max(ticket, rel(input.sessionAt));
  const editor = Math.max(session, rel(input.editorAt));
  const appReady = Math.max(editor, rel(input.appReadyAt));
  const documentReady = Math.max(appReady, rel(input.documentReadyAt));
  return { click, ticket, session, editor, appReady, documentReady };
}

export function officeOpenTiming(input: {
  kind: string;
  clickAt: number;
  ticketAt: number;
  sessionAt: number;
  editorAt: number;
  appReadyAt: number;
  documentReadyAt: number;
  at?: string;
}): OfficeOpenTiming {
  const marks = officeOpenMarks(input);
  return {
    at: input.at && /^\d{4}-\d{2}-\d{2}T/.test(input.at) ? input.at.slice(0, 40) : new Date().toISOString(),
    kind: kindOf(input.kind),
    waitedMs: marks.documentReady,
    marks,
  };
}

export function officeOpenEvent(timing: OfficeOpenTiming): OfficeOpenEvent {
  return { event: "open", kind: timing.kind, waitedMs: timing.waitedMs, marks: timing.marks };
}

/**
 * Latest opens in this server process. Callers pass marks only.
 * A file name cannot be stored here: the row is rebuilt from kind and marks.
 */
export function rememberOfficeOpen(row: {
  at?: string;
  kind: string;
  marks: OfficeOpenMarks;
}): OfficeOpenTiming {
  const stored = officeOpenTiming({
    kind: row.kind,
    clickAt: 0,
    ticketAt: row.marks.ticket,
    sessionAt: row.marks.session,
    editorAt: row.marks.editor,
    appReadyAt: row.marks.appReady,
    documentReadyAt: row.marks.documentReady,
    at: row.at,
  });
  rows.push(stored);
  if (rows.length > MAX_ROWS) rows.splice(0, rows.length - MAX_ROWS);
  return stored;
}

export function recentOfficeOpens(): OfficeOpenTiming[] {
  return rows.slice().reverse();
}

/** Software owner sees the rows. Every other Diagnostics seat does not. */
export function officeOpensForSeat(softwareOwner: boolean, opens: readonly OfficeOpenTiming[]): OfficeOpenTiming[] | undefined {
  return softwareOwner ? opens.slice() : undefined;
}

export function clearOfficeOpens(): void {
  rows.length = 0;
}

let pendingClick: { docId: string; at: number } | null = null;

/** The click that starts an open. The id stays on this page. It is not sent. */
export function markOfficeOpenClick(docId: string, at = Date.now()): void {
  if (!docId) return;
  pendingClick = { docId, at };
}

/** Click time for this document, or `now` when a restored tab opens with no click. */
export function takeOfficeOpenClick(docId: string, now = Date.now()): number {
  const pending = pendingClick;
  pendingClick = null;
  if (pending && pending.docId === docId && now >= pending.at && now - pending.at < 60_000) return pending.at;
  return now;
}
