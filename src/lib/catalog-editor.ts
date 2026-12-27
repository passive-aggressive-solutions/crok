/**
 * Material catalog editor display.
 *
 * A kit's stored cost stays on the part. The estimate price for a new line
 * is the nested sub-parts total. The editor shows that total, and the stored
 * price under it.
 */
import { formatMoney, money } from "./money.ts";

/** Install hours rolled up the same way as sub-part cost: quantity times hours. */
export function memberHourRollup(rows: readonly { qty: number; hours: number }[]): number {
  return memberExtendedCost(rows.map((row) => ({ qty: row.qty, unitCost: row.hours })));
}

/** Hours on screen. Two decimals, so float noise does not show. Stored values stay as they are. */
export function displayHours(value: number): string {
  if (!Number.isFinite(value)) return "0.00";
  return (Math.round(value * 100) / 100).toFixed(2);
}

/** A save keeps at most four decimal places. It does not rewrite rows that are not being saved. */
export function normalizeSavedHours(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round(value * 10000) / 10000;
}

export function nonNegativeHours(value: number, label: string): number {
  if (!Number.isFinite(value) || value < 0) throw new Error(`${label} cannot be negative.`);
  return normalizeSavedHours(value);
}

/**
 * Engineering hours on one estimate line.
 * hours × qty × (1 − adjustment). The adjustment is the shop percent stored
 * as a fraction (0.10 is 10%), the same shape as RATES!B22. Dollar cost is not involved.
 */
export function engineeringHoursForLine(perUnit: number, qty: number, adjustmentPct: number): number {
  const pct = Number(adjustmentPct);
  const factor = Number.isFinite(pct) ? 1 - Math.min(1, Math.max(0, pct)) : 1;
  const hours = Number(perUnit);
  const count = Number(qty);
  if (!Number.isFinite(hours) || !Number.isFinite(count)) return 0;
  return hours * count * factor;
}

export function memberExtendedCost(rows: readonly { qty: number; unitCost: number }[]): number {
  let sum = 0;
  for (const row of rows) {
    const qty = Number(row.qty);
    const cost = Number(row.unitCost);
    if (!Number.isFinite(qty) || !Number.isFinite(cost)) continue;
    sum += qty * cost;
  }
  return sum;
}

/** Currency while the field is idle. The stored string stays intact while editing. */
export function moneyFieldText(stored: string, focused: boolean): string {
  if (focused) return stored;
  const trimmed = stored.trim();
  if (!trimmed) return "";
  const n = Number(trimmed);
  if (!Number.isFinite(n)) return stored;
  return formatMoney(n);
}

/** True when the catalog price and the sub-parts total differ by a cent or more. */
export function catalogPriceDiffers(catalog: number, rollup: number): boolean {
  return priceDriftGap(catalog, rollup) >= 0.01;
}

/** Dollars between the saved catalog price and the sub-parts total. */
export function priceDriftGap(catalog: number, rollup: number): number {
  return Math.abs(money(catalog) - money(rollup));
}

/** Report default. A cent of noise stays off the list until the threshold is lowered. */
export const DEFAULT_PRICE_DRIFT_THRESHOLD = 1;

/** True when the gap is greater than the threshold. The catalog price is not changed. */
export function priceDriftOver(catalog: number, rollup: number, threshold: number): boolean {
  const limit = Number.isFinite(threshold) ? Math.max(0, threshold) : DEFAULT_PRICE_DRIFT_THRESHOLD;
  return priceDriftGap(catalog, rollup) > limit;
}

export type CatalogRepriceLine = {
  lineId: number;
  partNumber: string;
  description: string;
  unitCost: number;
  catalogCost: number;
};

/** Lines whose unit price would change if copied from the catalog. Equal lines are left out. */
export function catalogRepriceChanges(lines: readonly CatalogRepriceLine[]): CatalogRepriceLine[] {
  const out: CatalogRepriceLine[] = [];
  for (const line of lines) {
    if (!catalogPriceDiffers(line.unitCost, line.catalogCost)) continue;
    out.push({
      lineId: line.lineId,
      partNumber: line.partNumber.trim(),
      description: line.description.trim(),
      unitCost: money(line.unitCost),
      catalogCost: money(line.catalogCost),
    });
  }
  return out;
}

export function memberRollupLabel(total: number): string {
  return `Sub-parts ${formatMoney(total)}`;
}

/**
 * Closed catalog menu tracks the selected label.
 * clamp keeps a short name readable and a long name from taking the toolbar.
 */
export function catalogSelectWidth(label: string): string {
  const text = label.trim() || "All";
  // Extra characters leave room for the menu arrow and the field padding.
  return `clamp(8rem, ${text.length + 6}ch, 18rem)`;
}

function positivePx(value: number): number {
  return Number.isFinite(value) && value > 0 ? value : 0;
}

/**
 * Notes on the part card. Width follows the longest line, from a short
 * minimum out to the row. Past that, the text wraps and the box grows
 * taller. The field does not scroll.
 */
export function partNotesBox(input: {
  /** Longest line, including the field padding. */
  textWidth: number;
  /** Width the notes cell can give the field. */
  available: number;
  /** Shortest field. Already the sensible minimum. */
  min: number;
  /** One-line height, the same as Cost and List. */
  line: number;
  /** Height of the text once it is laid out at the chosen width. */
  contentHeight: number;
}): { width: number; height: number } {
  const line = positivePx(input.line);
  const available = positivePx(input.available);
  const minWant = positivePx(input.min);
  const cap = available > 0 ? available : minWant;
  const min = cap > 0 ? Math.min(minWant, cap) : minWant;
  const textWidth = positivePx(input.textWidth);
  const width = textWidth > cap + 1 ? cap : Math.min(cap, Math.max(min, textWidth));
  const contentHeight = positivePx(input.contentHeight);
  const height = contentHeight > line + 1 ? Math.max(line, contentHeight) : line;
  return { width, height };
}
