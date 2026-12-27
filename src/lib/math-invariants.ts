/**
 * Critical money checks.
 * A line's extended price is qty × unit cost, rounded to cents with the shop
 * rule in money() (half-up, the same 1e-9 nudge as the estimate header).
 * The header direct total rounds the sum of the raw products once, which is
 * what computeTotals stores. A stored baseline has to equal that header.
 */
import { pricedCostBlocksFromUnknown } from "./cost-blocks-core.ts";
import type { EstimateSection } from "./estimate-sections-core.ts";
import { LINE_HOUR_COLUMNS } from "./line-hours-core.ts";
import { managementMethodOf, type ManagementMethod } from "./management-core.ts";
import { money } from "./money.ts";
import { computeTotals } from "./totals.ts";
import type { HourAdjustments, HourRates, LaborBasis } from "./parts-labor.ts";
import type { ChangeOrder, Job, LineItem } from "./types.ts";

type TotalsProject = Pick<
  Job,
  | "overheadPct"
  | "profitPct"
  | "taxPct"
  | "taxExempt"
  | "businessPct"
  | "businessTabs"
  | "laborBasis"
  | "laborProfitPct"
  | "materialProfitPct"
  | "miscPct"
  | "hourRates"
  | "hourAdjustments"
  | "inhouseMethod"
  | "inhousePct"
  | "fieldMethod"
  | "fieldPct"
  | "managementRates"
  | "costBlocks"
  | "sections"
  | "businessMode"
  | "businessAmount"
  | "businessFromSections"
>;

export type MoneyLine = { qty: number; unitCost: number };

/** qty × unit cost, in cents. */
export function lineExtended(qty: number, unitCost: number): number {
  const q = Number(qty);
  const c = Number(unitCost);
  if (!Number.isFinite(q) || !Number.isFinite(c)) return Number.NaN;
  return money(q * c);
}

/** Header direct total: one rounding of the raw sum, matching computeTotals. */
export function linesDirect(lines: readonly MoneyLine[]): number {
  let raw = 0;
  for (const line of lines) {
    const ext = lineExtended(line.qty, line.unitCost);
    if (!Number.isFinite(ext)) return Number.NaN;
    raw += Number(line.qty) * Number(line.unitCost);
  }
  return money(raw);
}

/** Sum of already-rounded line extensions. May differ from linesDirect by a cent. */
export function linesExtendedSum(lines: readonly MoneyLine[]): number {
  let sum = 0;
  for (const line of lines) {
    const ext = lineExtended(line.qty, line.unitCost);
    if (!Number.isFinite(ext)) return Number.NaN;
    sum += ext;
  }
  return money(sum);
}

/**
 * A stored total matches the lines when it equals the header direct total.
 * A one-cent gap between that and the sum of rounded extensions is the
 * rounding rule, not a broken total.
 */
export function totalsMatch(lines: readonly MoneyLine[], stored: number): boolean {
  const direct = linesDirect(lines);
  if (!Number.isFinite(direct)) return false;
  return direct === money(stored);
}

export function requestTotal(lines: readonly MoneyLine[]): number {
  return linesDirect(lines);
}

export function baselineDrift(
  project: TotalsProject,
  items: LineItem[],
  changes: ChangeOrder[],
  storedBaseline: number,
): string | null {
  const got = computeTotals(project, items, changes).baseline;
  const want = money(storedBaseline);
  if (got === want) return null;
  return `Stored estimate total ${want.toFixed(2)} does not match the lines (${got.toFixed(2)}).`;
}

type SnapItem = {
  section?: string;
  qty?: number;
  unitCost?: number;
  estimateSectionId?: number | null;
  estimateSectionName?: string | null;
  engHours?: number;
  engOtHours?: number;
  shopHours?: number;
  suDbHours?: number;
  suDbOtHours?: number;
  sbHours?: number;
  sbOtHours?: number;
  shopWireHours?: number;
  miscApplies?: boolean;
  miscBase?: number | null;
};

type SnapMoney = {
  items: SnapItem[];
  overheadPct: number;
  profitPct: number;
  taxPct: number;
  taxExempt: boolean;
  businessPct?: number;
  businessTabs?: string[];
  laborBasis?: LaborBasis;
  laborProfitPct?: number | null;
  materialProfitPct?: number | null;
  /** Absent on a snapshot taken before the allowance. Those reprints add $0. */
  miscPct?: number;
  hourRates?: HourRates;
  hourAdjustments?: HourAdjustments;
  profitMargins?: { labor: number | null; material: number | null };
  management?: {
    inhouse: { method?: string; pct?: number; rate?: number };
    field: { method?: string; pct?: number; rate?: number };
  };
  businessFromSections?: boolean;
  businessMode?: "rate" | "fixed";
  businessAmount?: number;
  costBlocks?: unknown;
  sections?: {
    id: number;
    name: string;
    sortOrder?: number;
    description?: string;
    inhouseHours?: number;
    fieldHours?: number;
    businessStored?: boolean;
    businessPct?: number;
    businessMaterial?: boolean;
    businessLabor?: boolean;
    businessRest?: boolean;
  }[];
};

/**
 * The revision snapshot's lines and markups against the baseline stored beside them.
 * Hours and rates are included when the snapshot stored them, so the check matches
 * computeTotals. An older snapshot without those fields is checked the same way as before.
 */
export function snapshotBaselineDrift(snap: SnapMoney, storedBaseline: number): string | null {
  const items = snap.items.map((item, i) => {
    const line: LineItem = {
      id: i + 1,
      projectId: 0,
      section: item.section || "Material",
      partNumber: "",
      description: "",
      qty: Number(item.qty) || 0,
      unit: "ea",
      unitCost: Number(item.unitCost) || 0,
      sortOrder: i,
      estimateSectionId: item.estimateSectionId ?? null,
      estimateSectionName: item.estimateSectionName ?? null,
    };
    for (const column of LINE_HOUR_COLUMNS) {
      if (!Object.prototype.hasOwnProperty.call(item, column.key)) continue;
      line[column.key] = Number(item[column.key]) || 0;
    }
    if (item.miscApplies === true) line.miscApplies = true;
    if (item.miscBase != null && Number.isFinite(Number(item.miscBase))) line.miscBase = Number(item.miscBase);
    return line;
  });
  const managed = snap.management;
  const leg = (raw: { method?: string; pct?: number; rate?: number } | undefined): {
    method: ManagementMethod;
    pct: number;
    rate: number;
  } => ({
    method: managementMethodOf(raw?.method),
    pct: Number(raw?.pct) > 0 ? Number(raw?.pct) : 0,
    rate: Number(raw?.rate) > 0 ? Number(raw?.rate) : 0,
  });
  const inhouse = managed ? leg(managed.inhouse) : null;
  const field = managed ? leg(managed.field) : null;
  const sections: EstimateSection[] | undefined = snap.sections?.map((section) => ({
    id: section.id,
    projectId: 0,
    name: section.name,
    sortOrder: Number(section.sortOrder) || 0,
    isDefault: false,
    description: section.description ?? "",
    inhouseHours: managed ? Number(section.inhouseHours) || 0 : 0,
    fieldHours: managed ? Number(section.fieldHours) || 0 : 0,
    ...(section.businessStored
      ? {
          businessPct: Number(section.businessPct) || 0,
          businessMaterial: section.businessMaterial === true,
          businessLabor: section.businessLabor === true,
          businessRest: section.businessRest === true,
        }
      : {}),
  }));
  return baselineDrift(
    {
      overheadPct: Number(snap.overheadPct) || 0,
      profitPct: Number(snap.profitPct) || 0,
      taxPct: Number(snap.taxPct) || 0,
      taxExempt: Boolean(snap.taxExempt),
      businessPct: Number(snap.businessPct) || 0,
      businessTabs: snap.businessTabs ?? [],
      laborBasis: snap.laborBasis,
      laborProfitPct: snap.profitMargins ? snap.profitMargins.labor : snap.laborProfitPct,
      materialProfitPct: snap.profitMargins ? snap.profitMargins.material : snap.materialProfitPct,
      miscPct: Number(snap.miscPct) || 0,
      hourRates: snap.hourRates,
      hourAdjustments: snap.hourAdjustments,
      inhouseMethod: inhouse?.method,
      inhousePct: inhouse?.pct,
      fieldMethod: field?.method,
      fieldPct: field?.pct,
      managementRates: managed ? { inhouse: inhouse?.rate ?? 0, field: field?.rate ?? 0 } : undefined,
      costBlocks: pricedCostBlocksFromUnknown(snap.costBlocks),
      sections,
      businessMode: snap.businessMode,
      businessAmount: snap.businessAmount,
      businessFromSections: snap.businessFromSections,
    },
    items,
    [],
    storedBaseline,
  );
}

export type SourceLine = {
  partListId: number | null;
  partNumber: string;
  description: string;
  qty: number;
  unit: string;
  unitCost: number;
};

/** Identity of one copied line: part, description, qty, unit, and cost in cents. */
export function sourceLineKey(line: Pick<SourceLine, "partNumber" | "description" | "qty" | "unit" | "unitCost">): string {
  const qty = Number(line.qty);
  const cost = money(Number(line.unitCost) || 0);
  return [
    (line.partNumber || "").trim().toLowerCase(),
    (line.description || "").trim().toLowerCase(),
    Number.isFinite(qty) ? String(qty) : "0",
    (line.unit || "ea").trim().toLowerCase(),
    cost.toFixed(2),
  ].join("\u0001");
}

/**
 * The accept copy writes part-list lines from the live rows and unlisted lines
 * from the revision snapshot. The same source line is both when the snapshot
 * item has no part list and matches a live part-list line exactly.
 */
export function repeatedSourceCopy(livePartListLines: readonly SourceLine[], item: SourceLine): boolean {
  if (item.partListId != null) return false;
  const key = sourceLineKey(item);
  return livePartListLines.some((line) => line.partListId != null && sourceLineKey(line) === key);
}
