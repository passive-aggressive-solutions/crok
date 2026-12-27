/**
 * Open-to-blank for the office apps. A click on Spreadsheet, Document or
 * Presentation in the sidebar opens a new blank file straight away; PDF has no
 * blank, so it opens the file picker. Pure, so node --test runs it.
 *
 * A blank is a "new" doc on the office host: nothing is stored until the first
 * edit. Closing or leaving a blank nobody typed in drops only that blank (the
 * document server's "closed, no changes" callback). There is no time-based
 * sweep here, and none may be added: a stored file never expires on a clock.
 */
import type { OfficeKind } from "./office.ts";

/** The name people see on a new blank file: the owner asked for the app name and the time. */
export function blankOfficeLabel(kind: OfficeKind): string {
  if (kind === "cell") return "Spreadsheet";
  if (kind === "word") return "Document";
  if (kind === "slide") return "Presentation";
  return "PDF";
}

/** PDF has no blank file. */
export function officeHasBlank(kind: OfficeKind): boolean {
  return kind !== "pdf";
}

/** Used when the user's CROK time zone is not known or is not a real zone. */
export const BLANK_NAME_DEFAULT_TIME_ZONE = "America/New_York";

function blankNameZone(timeZone: string | null | undefined): string {
  const text = String(timeZone ?? "").trim();
  if (!text) return BLANK_NAME_DEFAULT_TIME_ZONE;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: text });
    return text;
  } catch {
    return BLANK_NAME_DEFAULT_TIME_ZONE;
  }
}

/**
 * "Spreadsheet 2026-12-10 9.58 AM", in the user's configured CROK time zone
 * (their home office's zone, else the main office's), or America/New_York.
 * Not the browser clock: Firefox and LibreWolf privacy settings report UTC.
 * File names cannot hold a colon (Windows, and the office host strips it), so
 * the time is written 9.58, the same way a Mac names a screenshot.
 */
export function blankOfficeName(
  kind: OfficeKind,
  now: Date,
  timeZone: string | null | undefined = BLANK_NAME_DEFAULT_TIME_ZONE,
): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: blankNameZone(timeZone),
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "numeric",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)?.value ?? "";
  const y = part("year");
  const m = part("month");
  const d = part("day");
  const h24 = Number(part("hour")) % 24;
  const h = h24 % 12 === 0 ? 12 : h24 % 12;
  const min = part("minute").padStart(2, "0");
  return `${blankOfficeLabel(kind)} ${y}-${m}-${d} ${h}.${min} ${h24 < 12 ? "AM" : "PM"}`;
}

export type OfficeIntent = "new" | "open" | null;

/** What the sidebar link asked for (`?new=1` or `?open=1`). */
export function officeIntent(search: Record<string, unknown> | URLSearchParams): OfficeIntent {
  const get = (key: string): unknown => (search instanceof URLSearchParams ? search.get(key) : search[key]);
  // TanStack serializes search as JSON, so the sidebar link arrives as ?new=%221%22 (new="1").
  const on = (v: unknown) => v === "1" || v === 1 || v === true || v === '"1"';
  if (on(get("new"))) return "new";
  if (on(get("open"))) return "open";
  return null;
}

/** For PDF a "new" click means open the picker. */
export function intentFor(kind: OfficeKind, intent: OfficeIntent): OfficeIntent {
  if (intent === "new" && !officeHasBlank(kind)) return "open";
  return intent;
}

export type DeskPane = { id: string; docId?: string | null };

/**
 * Which tab a new blank goes in:
 * - the active tab, when it is still an untouched blank (no second blank piles up);
 * - else an empty tab;
 * - else a new tab while there is room;
 * - else null (all tabs hold files; the desk says so).
 * `untouched(pane)` is true for a blank nobody has typed in yet.
 */
export function blankTarget(
  panes: readonly DeskPane[],
  active: string,
  maxPanes: number,
  paneIds: readonly string[],
  untouched: (pane: DeskPane) => boolean,
): { pane: string; add: boolean } | null {
  const current = panes.find((p) => p.id === active);
  if (current && (current.docId === "new" || untouched(current))) return { pane: current.id, add: false };
  const empty = panes.find((p) => p.docId === null);
  if (empty) return { pane: empty.id, add: false };
  const blank = panes.find((p) => p.docId === "new" || untouched(p));
  if (blank) return { pane: blank.id, add: false };
  if (panes.length >= maxPanes) return null;
  const id = paneIds.find((candidate) => !panes.some((p) => p.id === candidate));
  return id ? { pane: id, add: true } : null;
}

/** On arrival with no flag: open a blank only when no tab holds a file. */
export function arrivalWantsBlank(kind: OfficeKind, panes: readonly DeskPane[]): boolean {
  return officeHasBlank(kind) && panes.every((p) => p.docId === null);
}
