/**
 * Assembly hours are cached I16 Engineering, I17 Shop, and I18 Field.
 * Field stays on SU/DB. Shop hours are also parts.labor_hours.
 * Row 1 DA–DH is a review check. List column I is shop hours for a single part.
 * A re-import stores DC on that column for an assembly. This module does not
 * copy existing labor_hours into part_hours.
 */

export const STANDARD_HOUR_TYPES = [
  { code: "eng", label: "Eng Hours", sortOrder: 1, sourceColumn: "DA", inline: true },
  { code: "eng_ot", label: "Eng OT Hours", sortOrder: 2, sourceColumn: "DB", inline: false },
  { code: "shop", label: "Shop Hours", sortOrder: 3, sourceColumn: "DC", inline: true },
  { code: "su_db", label: "SU/DB Hours", sortOrder: 4, sourceColumn: "DD", inline: false },
  { code: "su_db_ot", label: "SU/DB OT Hours", sortOrder: 5, sourceColumn: "DE", inline: false },
  { code: "sb", label: "SB Hours", sortOrder: 6, sourceColumn: "DF", inline: false },
  { code: "sb_ot", label: "SB OT Hours", sortOrder: 7, sourceColumn: "DG", inline: false },
  { code: "shop_wire", label: "Shop Wire Hours", sortOrder: 8, sourceColumn: "DH", inline: false },
] as const;

export type StandardHourCode = (typeof STANDARD_HOUR_TYPES)[number]["code"];

export const SHOP_HOUR_CODE = "shop";

export type TemplateHours = { code: string; column: string; hours: number };

export function blankTemplateHours(): TemplateHours[] {
  return STANDARD_HOUR_TYPES.map((type) => ({ code: type.code, column: type.sourceColumn, hours: 0 }));
}

/** A missing or blank cell is 0. A negative cached value is rejected by the caller. */
export function hoursFromCell(value: number | null | undefined): number {
  if (value == null || !Number.isFinite(value)) return 0;
  return value < 0 ? 0 : value;
}

export function templateHoursFromCells(cells: Readonly<Record<string, number | null | undefined>>): TemplateHours[] {
  return STANDARD_HOUR_TYPES.map((type) => ({
    code: type.code,
    column: type.sourceColumn,
    hours: hoursFromCell(cells[type.code] ?? cells[type.sourceColumn]),
  }));
}

export function shopHoursFromTemplate(hours: readonly TemplateHours[]): number {
  return hours.find((row) => row.code === SHOP_HOUR_CODE)?.hours ?? 0;
}

/**
 * Hours copied onto an estimate line. The part's own Eng hours win.
 * A kit with none of its own uses qty times each sub-part's Eng hours.
 */
export function catalogEngHours(own: number, members: readonly { qty: number; engHours: number }[] = []): number {
  const direct = Number(own);
  if (Number.isFinite(direct) && direct > 0) return direct;
  let sum = 0;
  for (const member of members) {
    const qty = Number(member.qty);
    const hours = Number(member.engHours);
    if (!Number.isFinite(qty) || !Number.isFinite(hours)) continue;
    sum += qty * hours;
  }
  return sum > 0 ? sum : 0;
}

export type HourAmount = { code: string; hours: number };

/** Qty × hours for one type. Customer-supplied lines are included; the catalog shows every member. */
export function rollupHours(rows: readonly { qty: number; hours: readonly HourAmount[] }[]): HourAmount[] {
  const totals = new Map<string, number>();
  for (const row of rows) {
    const qty = Number(row.qty);
    if (!Number.isFinite(qty)) continue;
    for (const item of row.hours) {
      const hours = Number(item.hours);
      if (!Number.isFinite(hours)) continue;
      totals.set(item.code, (totals.get(item.code) ?? 0) + qty * hours);
    }
  }
  return [...totals.entries()].map(([code, hours]) => ({ code, hours }));
}

/** Hours on one estimate line. Adjustment is a fraction: 0.10 is 10%. Dollar cost is not involved. */
export function adjustedHours(perUnit: number, qty: number, adjustmentPct: number): number {
  const pct = Number(adjustmentPct);
  const factor = Number.isFinite(pct) ? 1 - Math.min(1, Math.max(0, pct)) : 1;
  const hours = Number(perUnit);
  const count = Number(qty);
  if (!Number.isFinite(hours) || !Number.isFinite(count)) return 0;
  return hours * count * factor;
}

export function canEditHourTypes(me: { isOwner: boolean; isDeveloper: boolean; role: string }): boolean {
  if (me.isOwner || me.isDeveloper) return true;
  const role = me.role.trim().toLowerCase().replace(/\s+/g, "_");
  return role === "owner" || role === "admin";
}

export function hourTypeLabelError(label: string): string | null {
  const name = label.trim().replace(/\s+/g, " ");
  if (!name) return "Hour type name is required.";
  if (name.length > 80) return "Hour type name must be 80 characters or fewer.";
  return null;
}
