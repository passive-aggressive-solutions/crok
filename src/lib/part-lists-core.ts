/**
 * Part lists: user-named charge lists on an estimate or job (pure rules, no DB).
 *
 * A list name is 1-10 letters or digits. It is stored UPPERCASE so "widget1"
 * and "WIDGET1" are the same list, and is unique within one estimate/job.
 * A line marked purchased is locked: no edits, no delete, and its list
 * cannot be deleted.
 */

export const PART_LIST_NAME_MAX = 10;
const NAME_RE = /^[A-Z0-9]{1,10}$/;

export type NameCheck = { ok: true; name: string } | { ok: false; error: string };

/** Trim and uppercase, then require 1-10 of A-Z / 0-9. */
export function normalizePartListName(raw: unknown): NameCheck {
  const name = String(raw ?? "").trim().toUpperCase();
  if (!name) return { ok: false, error: "Give the list a name." };
  if (name.length > PART_LIST_NAME_MAX) {
    return { ok: false, error: `List names are at most ${PART_LIST_NAME_MAX} letters or numbers.` };
  }
  if (!NAME_RE.test(name)) {
    return { ok: false, error: "Use letters and numbers only, no spaces or symbols." };
  }
  return { ok: true, name };
}

/** Error text when `name` is already used by another list on the same estimate/job. */
export function partListNameTaken(
  name: string,
  existing: { id: number; name: string }[],
  exceptId?: number,
): string | null {
  const want = name.trim().toUpperCase();
  const hit = existing.find((l) => l.id !== exceptId && l.name.toUpperCase() === want);
  return hit ? `This estimate already has a list named ${want}.` : null;
}

export const PURCHASED_LOCK_ERROR = "This line was marked purchased and is locked.";

/** Throws when a line is purchased (server-side lock for edit and delete). */
export function assertLineEditable(line: { purchased?: boolean | null } | undefined | null) {
  if (line?.purchased) throw new Error(PURCHASED_LOCK_ERROR);
}

/** Throws when any line in the list is purchased. */
export function assertListDeletable(lines: { purchased?: boolean | null }[]) {
  if (lines.some((l) => l.purchased)) {
    throw new Error("This list has purchased lines, so it can't be deleted.");
  }
}

/** Who can mark lines purchased until the Purchasing module ships. */
export function canMarkPurchased(me: { role: string; isOwner: boolean; isDeveloper: boolean }) {
  return me.isOwner || me.isDeveloper || me.role === "owner" || me.role === "admin";
}

/** Direct cost per list name. Lines outside a list are ignored. */
export function totalsByList(
  lists: { id: number; name: string }[],
  items: { partListId?: number | null; qty: number; unitCost: number }[],
): Record<string, number> {
  const names = new Map(lists.map((l) => [l.id, l.name]));
  const out: Record<string, number> = {};
  for (const l of lists) out[l.name] = 0;
  for (const i of items) {
    if (i.partListId == null) continue;
    const n = names.get(i.partListId);
    if (!n) continue;
    out[n] = Math.round(((out[n] ?? 0) + i.qty * i.unitCost) * 100) / 100;
  }
  return out;
}

/** Short "qty 2 -> 3" style summary of what changed on a line, for the history. */
export function describeLineChange(
  before: Record<string, unknown>,
  after: Record<string, unknown>,
): string {
  const parts: string[] = [];
  for (const k of Object.keys(after)) {
    if (after[k] === undefined) continue;
    if (String(before[k] ?? "") !== String(after[k] ?? "")) {
      parts.push(`${k} ${String(before[k] ?? "") || "(blank)"} -> ${String(after[k] ?? "") || "(blank)"}`);
    }
  }
  return parts.join(", ");
}
