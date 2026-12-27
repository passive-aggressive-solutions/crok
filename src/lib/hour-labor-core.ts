/**
 * Shop links from the eight hour columns to one Labor list line.
 * The line's unit cost is the rate. Field hours stay on SU/DB.
 */
import type { ManagementRates } from "./management-core.ts";
import { ZERO_HOUR_RATES, type HourAdjustments, type HourRates } from "./parts-labor.ts";

export const HOUR_LABOR_TYPES = [
  { code: "eng", label: "EN", rate: "eng", estimating: "eng", missing: "Engineering" },
  { code: "eng_ot", label: "EN OT", rate: "engOt", estimating: null, missing: "EN OT" },
  { code: "shop", label: "SH", rate: "shop", estimating: "shop", missing: "Shop" },
  { code: "su_db", label: "SU/DB", rate: "field", estimating: "field", missing: "Field" },
  { code: "su_db_ot", label: "SU/DB OT", rate: "suDbOt", estimating: null, missing: "SU/DB OT" },
  { code: "sb", label: "SB", rate: "sb", estimating: null, missing: "SB" },
  { code: "sb_ot", label: "SB OT", rate: "sbOt", estimating: null, missing: "SB OT" },
  { code: "shop_wire", label: "WIRE", rate: "wire", estimating: null, missing: "WIRE" },
] as const;

export type HourLaborCode = (typeof HOUR_LABOR_TYPES)[number]["code"];

/**
 * Shop links for Inhouse management and Field management.
 * These are not hour types. Field management is not SU/DB.
 * No estimating-rate fallback: a missing or broken link is $0.
 */
export const MANAGEMENT_LABOR_TYPES = [
  { code: "inhouse_mgmt", label: "Inhouse management", rate: "inhouse" },
  { code: "field_mgmt", label: "Field management", rate: "field" },
] as const;

export type ManagementLaborCode = (typeof MANAGEMENT_LABOR_TYPES)[number]["code"];
export type LaborLinkCode = HourLaborCode | ManagementLaborCode;

export function laborLinkTypes(): readonly { code: LaborLinkCode; label: string }[] {
  return [...HOUR_LABOR_TYPES, ...MANAGEMENT_LABOR_TYPES];
}

export type HourRateSource = "link" | "estimating" | "none" | "broken";

export type LaborLinkRow = { code: string; tabItemId: number | null };
export type LaborRateItem = {
  id: number;
  section: string;
  unitCost: number;
  active: boolean;
};

export function isHourLaborCode(code: string): code is HourLaborCode {
  return HOUR_LABOR_TYPES.some((type) => type.code === code);
}

export function isLaborLinkCode(code: string): code is LaborLinkCode {
  return laborLinkTypes().some((type) => type.code === code);
}

export function hourRatesAreFrozen(bidState: string | null | undefined): boolean {
  return bidState === "published" || bidState === "accepted";
}

function nonNegative(value: number): number {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/** Blank rates for every hour type, including the five that have no estimating rate. */
export function blankHourRates(): HourRates {
  return { eng: 0, shop: 0, field: 0, engOt: 0, suDbOt: 0, sb: 0, sbOt: 0, wire: 0 };
}

export function hourRateVector(rates: HourRates | null | undefined): { code: HourLaborCode; rate: number }[] {
  const source = rates ?? ZERO_HOUR_RATES;
  return HOUR_LABOR_TYPES.map((type) => ({
    code: type.code,
    rate: nonNegative(Number(source[type.rate] ?? 0)),
  }));
}

/** All eight rates, explicit. A missing type is $0, the same numbers the hold table stores. */
export function fullHourRates(rates: HourRates | null | undefined): HourRates {
  const out = blankHourRates();
  const vector = hourRateVector(rates);
  HOUR_LABOR_TYPES.forEach((type, index) => {
    out[type.rate] = vector[index]?.rate ?? 0;
  });
  return out;
}

/** All eight adjustments. A missing type is 0. Negative stays, so a markup is not dropped. */
export function fullHourAdjustments(adjustments: HourAdjustments | null | undefined): HourAdjustments {
  const out: HourAdjustments = { eng: 0, shop: 0, field: 0, engOt: 0, suDbOt: 0, sb: 0, sbOt: 0, wire: 0 };
  for (const type of HOUR_LABOR_TYPES) {
    const key = type.rate;
    const n = Number(adjustments?.[key] ?? 0);
    out[key] = Number.isFinite(n) ? n : 0;
  }
  return out;
}

/**
 * Draft rates. A live Labor line wins. A link whose line is gone, inactive,
 * or no longer Labor is $0 and does not fall back. No link keeps the imported
 * estimating rate for EN, SH, and SU/DB. The other five stay $0 until linked.
 */
export function resolveDraftHourRates(input: {
  links: readonly LaborLinkRow[];
  items: readonly LaborRateItem[];
  estimating: HourRates;
}): { rates: HourRates; sources: Record<HourLaborCode, HourRateSource> } {
  const byCode = new Map(input.links.map((link) => [link.code, link.tabItemId]));
  const byId = new Map(input.items.map((item) => [Number(item.id), item]));
  const rates = blankHourRates();
  const sources = {} as Record<HourLaborCode, HourRateSource>;
  for (const type of HOUR_LABOR_TYPES) {
    const tabItemId = byCode.has(type.code) ? byCode.get(type.code) : undefined;
    if (tabItemId == null) {
      if (type.estimating) {
        rates[type.rate] = nonNegative(Number(input.estimating[type.estimating] ?? 0));
        sources[type.code] = nonNegative(Number(input.estimating[type.estimating] ?? 0)) > 0 ? "estimating" : "none";
      } else {
        rates[type.rate] = 0;
        sources[type.code] = "none";
      }
      continue;
    }
    const item = byId.get(Number(tabItemId));
    const usable = item && item.active !== false && item.section === "Labor";
    if (!usable) {
      rates[type.rate] = 0;
      sources[type.code] = "broken";
      continue;
    }
    rates[type.rate] = nonNegative(Number(item.unitCost));
    sources[type.code] = "link";
  }
  return { rates, sources };
}

/**
 * Draft management rates. A live Labor line wins. A missing link, a removed
 * line, or a line that is no longer Labor is $0. There is no estimating fallback.
 */
export function resolveManagementRates(input: {
  links: readonly LaborLinkRow[];
  items: readonly LaborRateItem[];
}): { rates: ManagementRates; sources: Record<ManagementLaborCode, HourRateSource> } {
  const byCode = new Map(input.links.map((link) => [link.code, link.tabItemId]));
  const byId = new Map(input.items.map((item) => [Number(item.id), item]));
  const rates: ManagementRates = { inhouse: 0, field: 0 };
  const sources = {} as Record<ManagementLaborCode, HourRateSource>;
  for (const type of MANAGEMENT_LABOR_TYPES) {
    const tabItemId = byCode.has(type.code) ? byCode.get(type.code) : undefined;
    if (tabItemId == null) {
      rates[type.rate] = 0;
      sources[type.code] = "none";
      continue;
    }
    const item = byId.get(Number(tabItemId));
    const usable = item && item.active !== false && item.section === "Labor";
    if (!usable) {
      rates[type.rate] = 0;
      sources[type.code] = "broken";
      continue;
    }
    rates[type.rate] = nonNegative(Number(item.unitCost));
    sources[type.code] = "link";
  }
  return { rates, sources };
}
