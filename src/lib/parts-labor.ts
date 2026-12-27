/**
 * Parts and labor on an estimate line.
 * Subtotal is qty × unit cost. Dollar prices are not changed.
 * Hours are the stored line hours, times qty, times (1 − the hour type's
 * adjustment). Each hour type is multiplied by the rate linked on Lists / Labor.
 * EN, SH, and SU/DB keep the imported estimating rate until they are linked.
 * Field hours stay on SU/DB. A missing rate adds $0.
 */
import { adjustedHours } from "./hour-types-core.ts";
import { money } from "./money.ts";

export type LaborBasis = "percent" | "hours";

export type HourRates = {
  eng: number;
  shop: number;
  field: number;
  engOt?: number;
  suDbOt?: number;
  sb?: number;
  sbOt?: number;
  wire?: number;
};
export type HourAdjustments = {
  eng: number;
  shop: number;
  field: number;
  engOt?: number;
  suDbOt?: number;
  sb?: number;
  sbOt?: number;
  wire?: number;
};

export const ZERO_HOUR_RATES: HourRates = { eng: 0, shop: 0, field: 0 };
export const ZERO_HOUR_ADJUSTMENTS: HourAdjustments = { eng: 0, shop: 0, field: 0 };

export type PartsLaborLine = {
  qty?: number;
  unitCost?: number;
  engHours?: number | null;
  engOtHours?: number | null;
  shopHours?: number | null;
  suDbHours?: number | null;
  suDbOtHours?: number | null;
  sbHours?: number | null;
  sbOtHours?: number | null;
  shopWireHours?: number | null;
};

/** One row per stored hour column. Field stays on SU/DB. Labels on the first three match the estimating rates. */
export const PARTS_LABOR_PIECES = [
  { key: "engHours", rate: "eng", adjust: "eng", label: "Engineering" },
  { key: "engOtHours", rate: "engOt", adjust: "engOt", label: "EN OT" },
  { key: "shopHours", rate: "shop", adjust: "shop", label: "Shop" },
  { key: "suDbHours", rate: "field", adjust: "field", label: "Field" },
  { key: "suDbOtHours", rate: "suDbOt", adjust: "suDbOt", label: "SU/DB OT" },
  { key: "sbHours", rate: "sb", adjust: "sb", label: "SB" },
  { key: "sbOtHours", rate: "sbOt", adjust: "sbOt", label: "SB OT" },
  { key: "shopWireHours", rate: "wire", adjust: "wire", label: "WIRE" },
] as const;

export const PARTS_LABOR_NOTE =
  "Subtotal plus EN, SH, and SU/DB hours at their rates, plus any other linked hour type.";

export type RateRow = {
  label: string;
  kind: string;
  value: number;
  effectiveDate?: string | null;
  sortOrder?: number;
};

export type PartsLabor = {
  subtotal: number;
  engHours: number;
  shopHours: number;
  fieldHours: number;
  engDollars: number;
  shopDollars: number;
  fieldDollars: number;
  laborDollars: number;
  total: number;
  /** Rate names that had hours and no positive rate. */
  missing: string[];
};

const FAMILIES = ["eng", "shop", "field"] as const;
type Family = (typeof FAMILIES)[number];

/** Fold a rate label to words. Punctuation and slashes become spaces. */
export function foldRateLabel(label: string): string {
  return label
    .trim()
    .toLowerCase()
    .replace(/[_/]+/g, " ")
    .replace(/[^a-z0-9 ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Which hourly rate a label is. Exact names only.
 * "PM field" is a different rate. Overtime is not the straight-time rate.
 */
export function hourRateFamily(label: string): Family | null {
  const name = foldRateLabel(label);
  if (!name || /\bot\b/.test(name) || name.includes("overtime")) return null;
  if (
    name === "engineering" ||
    name === "engineering rate" ||
    name === "engineering hours" ||
    name === "eng" ||
    name === "eng rate" ||
    name === "eng hours" ||
    name === "en" ||
    name === "en rate" ||
    name === "en hours"
  ) {
    return "eng";
  }
  if (
    name === "shop" ||
    name === "shop rate" ||
    name === "shop hours" ||
    name === "sh" ||
    name === "sh rate" ||
    name === "sh hours"
  ) {
    return "shop";
  }
  if (
    name === "field" ||
    name === "field rate" ||
    name === "field hours" ||
    name === "su db" ||
    name === "sudb" ||
    name === "su db rate" ||
    name === "su db hours"
  ) {
    return "field";
  }
  return null;
}

/** Latest effective date wins. The same date keeps the earlier sheet row. A non-rate kind is skipped. */
export function hourRatesFromRows(rows: readonly RateRow[]): HourRates {
  const best: Record<Family, { date: string; sort: number; value: number } | null> = {
    eng: null,
    shop: null,
    field: null,
  };
  for (const row of rows) {
    if (row.kind !== "rate") continue;
    const family = hourRateFamily(row.label);
    if (!family) continue;
    const value = Number(row.value);
    if (!Number.isFinite(value) || value < 0) continue;
    const date = row.effectiveDate ?? "";
    const sort = Number(row.sortOrder);
    const order = Number.isFinite(sort) ? sort : 0;
    const current = best[family];
    if (!current || date > current.date || (date === current.date && order < current.sort)) {
      best[family] = { date, sort: order, value };
    }
  }
  return {
    eng: best.eng?.value ?? 0,
    shop: best.shop?.value ?? 0,
    field: best.field?.value ?? 0,
  };
}

function positive(value: number | null | undefined): number {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function piece(perUnit: number | null | undefined, qty: number, adjustment: number, rate: number): { hours: number; dollars: number } {
  const hours = adjustedHours(Number(perUnit) || 0, qty, adjustment);
  return { hours, dollars: hours * positive(rate) };
}

/** One line: subtotal plus every stored hour type times its rate. */
export function linePartsLabor(
  line: PartsLaborLine,
  rates: HourRates = ZERO_HOUR_RATES,
  adjustments: HourAdjustments = ZERO_HOUR_ADJUSTMENTS,
): PartsLabor {
  return partsLaborOf([line], rates, adjustments);
}

/** A section or an estimate. One rounding at the end of each dollar piece. */
export function partsLaborOf(
  lines: readonly PartsLaborLine[],
  rates: HourRates = ZERO_HOUR_RATES,
  adjustments: HourAdjustments = ZERO_HOUR_ADJUSTMENTS,
): PartsLabor {
  let subtotal = 0;
  const raw = PARTS_LABOR_PIECES.map(() => ({ hours: 0, dollars: 0 }));
  for (const line of lines) {
    const qty = Number(line.qty);
    const count = Number.isFinite(qty) ? qty : 0;
    const cost = Number(line.unitCost);
    if (Number.isFinite(count) && Number.isFinite(cost)) subtotal += count * cost;
    PARTS_LABOR_PIECES.forEach((spec, index) => {
      const got = piece(line[spec.key], count, Number(adjustments[spec.adjust] ?? 0), Number(rates[spec.rate] ?? 0));
      raw[index].hours += got.hours;
      raw[index].dollars += got.dollars;
    });
  }
  const rounded = raw.map((row) => ({ hours: row.hours, dollars: money(row.dollars) }));
  const eng = rounded[0]?.dollars ?? 0;
  const shop = rounded[2]?.dollars ?? 0;
  const field = rounded[3]?.dollars ?? 0;
  const parts = money(subtotal);
  const laborPieces = rounded.reduce((sum, row) => sum + row.dollars, 0);
  const missing: string[] = [];
  PARTS_LABOR_PIECES.forEach((spec, index) => {
    const hours = raw[index]?.hours ?? 0;
    const rate = Number(rates[spec.rate] ?? 0);
    if (hours > 0 && !(positive(rate) > 0)) missing.push(spec.label);
  });
  return {
    subtotal: parts,
    engHours: raw[0]?.hours ?? 0,
    shopHours: raw[2]?.hours ?? 0,
    fieldHours: raw[3]?.hours ?? 0,
    engDollars: eng,
    shopDollars: shop,
    fieldDollars: field,
    laborDollars: money(laborPieces),
    total: money(parts + laborPieces),
    missing,
  };
}

/** One sentence when a rate is missing and that hour column has hours. Empty when every used rate is on file. */
export function missingRateNote(missing: readonly string[]): string {
  if (missing.length === 0) return "";
  if (missing.length === 1) return `No ${missing[0]} rate on file. That labor is $0.`;
  const last = missing[missing.length - 1];
  return `No ${missing.slice(0, -1).join(", ")} or ${last} rate on file. That labor is $0.`;
}
