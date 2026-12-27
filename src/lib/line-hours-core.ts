/**
 * Per-line template hours, row DA–DH. A column that is zero on every line
 * in the section stays hidden until the section asks to show all.
 *
 * List-item lock uses shop_roles.rank (migration 0204). A stored number wins.
 * A blank rank, or no row yet, uses defaultRankFor. Chief Estimator is 40.
 * roleMeetsSlot is the at-or-above check. Developer, IT, and Viewer stay
 * unranked unless the shop saved a rank at or above that floor.
 */
import { DEFAULT_ROLE_RANK, defaultRankFor, roleListKey, roleMeetsSlot } from "./contract-review-core.ts";

export type LineHourKey =
  | "engHours"
  | "engOtHours"
  | "shopHours"
  | "suDbHours"
  | "suDbOtHours"
  | "sbHours"
  | "sbOtHours"
  | "shopWireHours";

export type LineHourColumn = {
  key: LineHourKey;
  column: string;
  header: string;
  tip: string;
  sql: string;
};

export const LINE_HOUR_COLUMNS: readonly LineHourColumn[] = [
  { key: "engHours", column: "DA", header: "EN", tip: "DA Eng Hours", sql: "eng_hours" },
  { key: "engOtHours", column: "DB", header: "EN OT", tip: "DB Eng OT Hours", sql: "eng_ot_hours" },
  { key: "shopHours", column: "DC", header: "SH", tip: "DC Shop Hours", sql: "shop_hours" },
  { key: "suDbHours", column: "DD", header: "SU/DB", tip: "DD SU/DB Hours", sql: "su_db_hours" },
  { key: "suDbOtHours", column: "DE", header: "SU/DB OT", tip: "DE SU/DB OT Hours", sql: "su_db_ot_hours" },
  { key: "sbHours", column: "DF", header: "SB", tip: "DF SB Hours", sql: "sb_hours" },
  { key: "sbOtHours", column: "DG", header: "SB OT", tip: "DG SB OT Hours", sql: "sb_ot_hours" },
  { key: "shopWireHours", column: "DH", header: "WIRE", tip: "DH Shop Wire Hours", sql: "shop_wire_hours" },
];

export function roundHours(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round(value * 100) / 100;
}

export function lineHour(line: Partial<Record<LineHourKey, number | null | undefined>>, key: LineHourKey): number {
  return roundHours(Number(line[key]) || 0);
}

/** Qty times the per-unit hour. A blank or bad qty counts as zero. */
export function lineHourTotal(qty: number, perUnit: number): number {
  const q = Number(qty);
  const h = Number(perUnit);
  if (!Number.isFinite(q) || !Number.isFinite(h)) return 0;
  return roundHours(q * h);
}

export function sectionHourTotal(
  lines: readonly (Partial<Record<LineHourKey, number | null | undefined>> & { qty?: number })[],
  key: LineHourKey,
): number {
  return roundHours(lines.reduce((sum, line) => sum + lineHourTotal(Number(line.qty) || 0, lineHour(line, key)), 0));
}

/** Qty-included hours across every type on one line. */
export function shownLineHours(
  line: Partial<Record<LineHourKey, number | null | undefined>> & { qty?: number },
): number {
  const qty = Number(line.qty) || 0;
  return roundHours(LINE_HOUR_COLUMNS.reduce((sum, col) => sum + lineHourTotal(qty, lineHour(line, col.key)), 0));
}

/** Qty-included hours across every type in a section. */
export function shownSectionHours(
  lines: readonly (Partial<Record<LineHourKey, number | null | undefined>> & { qty?: number })[],
): number {
  return roundHours(LINE_HOUR_COLUMNS.reduce((sum, col) => sum + sectionHourTotal(lines, col.key), 0));
}

/**
 * Shop hours are DC shop plus DH shop wire, qty included.
 * Standby (SB and SB OT) is not shop. Each type is still its own column.
 */
export function shopHourTotal(
  lines: readonly (Partial<Record<LineHourKey, number | null | undefined>> & { qty?: number })[],
): number {
  const shop = lines.reduce((sum, line) => sum + (Number(line.qty) || 0) * (Number(line.shopHours) || 0), 0);
  const wire = lines.reduce((sum, line) => sum + (Number(line.qty) || 0) * (Number(line.shopWireHours) || 0), 0);
  return roundHours(shop + wire);
}

/** Column tip on the section rollup. Shop includes shop wire. Standby stays out of shop. */
export function sectionHourTitle(key: LineHourKey): string {
  const tip = LINE_HOUR_COLUMNS.find((col) => col.key === key)?.tip ?? "";
  if (key === "shopHours") return "Shop hours: SH plus shop wire. Standby is not shop.";
  if (key === "shopWireHours") return `${tip}. Included in shop hours.`;
  if (key === "sbHours" || key === "sbOtHours") return `${tip}. Standby is not shop.`;
  return tip;
}

/** Columns with a non-zero total stay. Show all keeps the eight. */
export function visibleLineHourColumns(
  lines: readonly (Partial<Record<LineHourKey, number | null | undefined>> & { qty?: number })[],
  showAll: boolean,
): LineHourColumn[] {
  if (showAll) return [...LINE_HOUR_COLUMNS];
  return LINE_HOUR_COLUMNS.filter((col) => sectionHourTotal(lines, col.key) !== 0);
}

/** A section title copied onto a template tab. It is not an assembly. */
export function headerSheetName(name: string): boolean {
  return name.replace(/\u00a0/g, " ").trim().toLowerCase() === "build master";
}

export function importCommittedText(assemblies: number, extra?: { parts?: number; lists?: number }): string {
  const n = Math.max(0, Math.round(Number(assemblies) || 0));
  const bits = [`${n} ${n === 1 ? "assembly" : "assemblies"}`];
  const parts = Math.round(Number(extra?.parts) || 0);
  const lists = Math.round(Number(extra?.lists) || 0);
  if (parts > 0) bits.push(`${parts} ${parts === 1 ? "part" : "parts"}`);
  if (lists > 0) bits.push(`${lists} ${lists === 1 ? "price list" : "price lists"}`);
  return `Imported. ${bits.join(", ")} committed.`;
}

export const LIST_LOCK_YES = "YES";
export const LIST_LOCK_RANK_DENIED = "Only a Chief Estimator or higher can lock a list item.";
export const LIST_LOCK_CONFIRM = "Type YES to continue.";
export const LIST_LOCK_HELD = "This list item is locked.";
export const LIST_LOCK_CONFIRM_LABEL = "Type YES to lock";

export type ListLockActor = {
  slug: string;
  label: string;
  /** shop_roles.rank when the row exists. Null when the cell is blank. */
  rank: number | null;
  /** True when a shop_roles row was read for this slug. */
  stored: boolean;
};

/** The YES box stays closed until Lock is clicked. */
export type ListLockPrompt = { open: boolean; confirm: string };

/** Rank used for the gate. A saved number wins, including a number below Chief Estimator. */
export function listLockRank(actor: ListLockActor): number | null {
  if (actor.stored && actor.rank != null && Number.isFinite(actor.rank)) return actor.rank;
  return defaultRankFor(actor.slug, actor.label);
}

/** Chief Estimator (rank 40) or a higher saved rank. */
export function canLockListItems(actor: ListLockActor): boolean {
  return roleMeetsSlot({
    roleKey: roleListKey(actor.slug, actor.label),
    rank: listLockRank(actor),
    listed: [],
    floor: DEFAULT_ROLE_RANK.chief_estimator,
  });
}

export function listLockConfirmed(typed: string): boolean {
  return typed.trim() === LIST_LOCK_YES;
}

/** Visible label on the box that opens after Lock is clicked. */
export function listLockConfirmLabel(locking: boolean): string {
  return locking ? LIST_LOCK_CONFIRM_LABEL : "Type YES to unlock";
}

export function listLockPromptStart(): ListLockPrompt {
  return { open: false, confirm: "" };
}

/** Typing does nothing until Lock has opened the box. */
export function listLockPromptType(prompt: ListLockPrompt, value: string): ListLockPrompt {
  if (!prompt.open) return prompt;
  return { ...prompt, confirm: value };
}

/**
 * The first Lock click opens the box and does not save.
 * A later click submits only when the box says YES.
 */
export function listLockPromptClick(prompt: ListLockPrompt): { prompt: ListLockPrompt; submit: boolean } {
  if (!prompt.open) return { prompt: { open: true, confirm: "" }, submit: false };
  if (!listLockConfirmed(prompt.confirm)) return { prompt, submit: false };
  return { prompt, submit: true };
}

export function listLockError(input: {
  me: ListLockActor;
  locked: boolean;
  confirm?: string;
  action: "lock" | "unlock" | "edit" | "delete";
}): string | null {
  const chief = canLockListItems(input.me);
  if (input.action === "lock" || input.action === "unlock") {
    if (!chief) return LIST_LOCK_RANK_DENIED;
    if (!listLockConfirmed(input.confirm ?? "")) return LIST_LOCK_CONFIRM;
    return null;
  }
  if (input.locked && !chief) return LIST_LOCK_HELD;
  return null;
}
