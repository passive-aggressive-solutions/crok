/**
 * Inhouse management and Field management.
 * They are not the eight hour types. Field hours stay on SU/DB.
 * A percentage uses the section cost before labor and material profit.
 * By the hour is section hours times the linked Lists rate. A missing rate is $0.
 * Profit margins are not applied to the management amount.
 */
import { money } from "./money.ts";
import { partsLaborOf, type HourAdjustments, type HourRates, type LaborBasis, type PartsLaborLine } from "./parts-labor.ts";
import { groupOf } from "./sections.ts";

export const MANAGEMENT_METHODS = ["hour", "material", "labor", "both"] as const;
export type ManagementMethod = (typeof MANAGEMENT_METHODS)[number];

export type ManagementLeg = {
  method: ManagementMethod;
  /** 0.10 is 10%. Used when the method is a percentage. */
  pct: number;
  /** Lists unit cost. Used when the method is by the hour. */
  rate: number;
};

export type ManagementRates = { inhouse: number; field: number };

export const ZERO_MANAGEMENT_RATES: ManagementRates = { inhouse: 0, field: 0 };

export type ManagementSettings = { inhouse: ManagementLeg; field: ManagementLeg };

const METHOD_LABEL: Record<ManagementMethod, string> = {
  hour: "By the hour",
  material: "Percent of material",
  labor: "Percent of labor",
  both: "Percent of both",
};

export function managementMethodLabel(method: ManagementMethod): string {
  return METHOD_LABEL[method];
}

export function managementMethodOf(value: unknown): ManagementMethod {
  if (value === "hour" || value === "material" || value === "labor" || value === "both") return value;
  return "hour";
}

function finite(value: number | null | undefined): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

/** Empty, zero, or negative becomes $0. A percentage of 0.10 is 10%. */
export function sectionManagementAmount(
  method: ManagementMethod,
  pct: number,
  hours: number,
  rate: number,
  materialCost: number,
  laborCost: number,
): number {
  if (method === "hour") {
    const counted = finite(hours);
    const each = finite(rate);
    if (counted <= 0 || each <= 0) return 0;
    return money(counted * each);
  }
  const share = finite(pct);
  if (share <= 0) return 0;
  const material = finite(materialCost);
  const labor = finite(laborCost);
  const base = method === "material" ? material : method === "labor" ? labor : material + labor;
  if (base <= 0) return 0;
  return money(share * base);
}

type CostLine = PartsLaborLine & { section?: string };

/** Material list prices: extended cost of Material lines, before profit. */
export function materialCostOf(lines: readonly CostLine[]): number {
  let raw = 0;
  for (const line of lines) {
    if (groupOf(line.section || "") !== "Material") continue;
    const qty = finite(line.qty);
    const cost = finite(line.unitCost);
    raw += qty * cost;
  }
  return money(raw);
}

/**
 * Labor cost before profit.
 * Price-list hours uses the linked hour rates. Percentages uses Labor line cost.
 */
export function laborCostOf(
  basis: LaborBasis,
  lines: readonly CostLine[],
  rates: HourRates,
  adjustments: HourAdjustments,
): number {
  if (basis === "hours") return partsLaborOf(lines, rates, adjustments).laborDollars;
  let raw = 0;
  for (const line of lines) {
    if (groupOf(line.section || "") !== "Labor") continue;
    raw += finite(line.qty) * finite(line.unitCost);
  }
  return money(raw);
}

export type ManagementSection = {
  id: number;
  inhouseHours?: number;
  fieldHours?: number;
};

/** One section's management, then the estimate total. Percent bases are that section's own costs. */
export function managementForSections(input: {
  basis: LaborBasis;
  sections: readonly ManagementSection[];
  linesBySection: ReadonlyMap<number, readonly CostLine[]>;
  rates: HourRates;
  adjustments: HourAdjustments;
  settings: ManagementSettings;
}): { total: number; bySection: { id: number; amount: number }[] } {
  const bySection: { id: number; amount: number }[] = [];
  let raw = 0;
  for (const section of input.sections) {
    const lines = input.linesBySection.get(section.id) ?? [];
    const material = materialCostOf(lines);
    const labor = laborCostOf(input.basis, lines, input.rates, input.adjustments);
    const inhouse = sectionManagementAmount(
      input.settings.inhouse.method,
      input.settings.inhouse.pct,
      section.inhouseHours ?? 0,
      input.settings.inhouse.rate,
      material,
      labor,
    );
    const field = sectionManagementAmount(
      input.settings.field.method,
      input.settings.field.pct,
      section.fieldHours ?? 0,
      input.settings.field.rate,
      material,
      labor,
    );
    const amount = money(inhouse + field);
    if (amount) bySection.push({ id: section.id, amount });
    raw += amount;
  }
  return { total: money(raw), bySection };
}
