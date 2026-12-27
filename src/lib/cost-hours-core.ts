/**
 * Auto hours for a Project costs or Field costs hours row.
 * Hours = basis quantity × percent. The product with the rate and the
 * multiplier is rounded once, to the cent, by the cost-block pricer.
 * Display rounding is separate and does not feed the product.
 *
 * The basis is section line hours. Cost-block rows are not lines, so a
 * PM row is not a percent of itself.
 * Field PM defaults to SU/DB + SU/DB OT. There is no SU/DB Sunday OT column.
 * In-house PM defaults to ENG + ENG OT. Sunday ENG OT is not included.
 * Company defaults are Added PM Inhouse 10% and Added PM Field 15%.
 */
import { formatPct } from "./money.ts";

export const PM_INHOUSE_PCT = 0.1;
export const PM_FIELD_PCT = 0.15;

export type PmHourDefaults = { inhousePct: number; fieldPct: number };

export const DEFAULT_PM_HOUR_DEFAULTS: PmHourDefaults = {
  inhousePct: PM_INHOUSE_PCT,
  fieldPct: PM_FIELD_PCT,
};

export type CostHoursKind = "project" | "field";

export type LaborHourTotals = {
  eng: number;
  engOt: number;
  shop: number;
  suDb: number;
  suDbOt: number;
  sb: number;
  sbOt: number;
  shopWire: number;
};

export type HourBasisId = "su_db_family" | "eng_family" | "shop" | "standby" | "all_labor";

type LaborKey = keyof LaborHourTotals;

export const HOUR_BASIS_GROUPS: readonly {
  id: HourBasisId;
  label: string;
  detail: string;
  sentence: string;
  keys: readonly LaborKey[];
}[] = [
  {
    id: "su_db_family",
    label: "SU/DB",
    detail: "SU/DB + SU/DB OT",
    sentence: "SU/DB",
    keys: ["suDb", "suDbOt"],
  },
  {
    id: "eng_family",
    label: "ENG + ENG OT",
    detail: "ENG and ENG OT. Sunday ENG OT is not included.",
    sentence: "ENG + ENG OT",
    keys: ["eng", "engOt"],
  },
  {
    id: "shop",
    label: "Shop",
    detail: "SH + shop wire",
    sentence: "Shop",
    keys: ["shop", "shopWire"],
  },
  {
    id: "standby",
    label: "Standby",
    detail: "SB + SB OT",
    sentence: "Standby",
    keys: ["sb", "sbOt"],
  },
  {
    id: "all_labor",
    label: "All labor hours",
    detail: "Every section hour column",
    sentence: "labor",
    keys: ["eng", "engOt", "shop", "suDb", "suDbOt", "sb", "sbOt", "shopWire"],
  },
];

const BASIS_BY_CODE: Record<string, HourBasisId> = {
  field_mgmt: "su_db_family",
  su_db: "su_db_family",
  su_db_ot: "su_db_family",
  inhouse_mgmt: "eng_family",
  eng: "eng_family",
  eng_ot: "eng_family",
  shop: "shop",
  shop_wire: "shop",
  sb: "standby",
  sb_ot: "standby",
};

const LINE_FIELDS = [
  ["eng", "engHours"],
  ["engOt", "engOtHours"],
  ["shop", "shopHours"],
  ["suDb", "suDbHours"],
  ["suDbOt", "suDbOtHours"],
  ["sb", "sbHours"],
  ["sbOt", "sbOtHours"],
  ["shopWire", "shopWireHours"],
] as const;

export type SectionHourLine = {
  qty?: number | null;
  engHours?: number | null;
  engOtHours?: number | null;
  shopHours?: number | null;
  suDbHours?: number | null;
  suDbOtHours?: number | null;
  sbHours?: number | null;
  sbOtHours?: number | null;
  shopWireHours?: number | null;
};

export type CostEditorAction = "cancel" | "escape" | "discard" | "save";
export type CostEditorCommand = "close" | "revert" | "save" | "stay";

function finite(value: number | null | undefined): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

export function emptyLaborHourTotals(): LaborHourTotals {
  return { eng: 0, engOt: 0, shop: 0, suDb: 0, suDbOt: 0, sb: 0, sbOt: 0, shopWire: 0 };
}

export function hourBasisOf(value: unknown): HourBasisId | null {
  if (typeof value !== "string") return null;
  return HOUR_BASIS_GROUPS.some((group) => group.id === value) ? (value as HourBasisId) : null;
}

export function hourBasisGroup(id: HourBasisId) {
  return HOUR_BASIS_GROUPS.find((group) => group.id === id) ?? HOUR_BASIS_GROUPS[0];
}

/**
 * A draft estimate recomputes. Published, accepted, won, and job copies
 * keep the hours written at freeze.
 */
export function costHoursAreLive(status: string | null | undefined, bidState: string | null | undefined): boolean {
  if ((status ?? "") !== "estimate") return false;
  const state = bidState ?? "draft";
  return state !== "published" && state !== "accepted";
}

/** Field management and the SU/DB hour types use Added PM Field. In-house and ENG use Added PM Inhouse. */
export function defaultPmPctKey(hourCode: string | null | undefined, kind: CostHoursKind): "inhouse" | "field" {
  if (hourCode === "field_mgmt" || hourCode === "su_db" || hourCode === "su_db_ot") return "field";
  if (hourCode === "inhouse_mgmt" || hourCode === "eng" || hourCode === "eng_ot") return "inhouse";
  return kind === "field" ? "field" : "inhouse";
}

export function defaultHourBasis(hourCode: string | null | undefined, kind: CostHoursKind): HourBasisId {
  if (hourCode && BASIS_BY_CODE[hourCode]) return BASIS_BY_CODE[hourCode];
  return kind === "field" ? "su_db_family" : "eng_family";
}

export function companyPmPct(company: PmHourDefaults, key: "inhouse" | "field"): number {
  const n = finite(key === "field" ? company.fieldPct : company.inhousePct);
  if (n <= 0) return 0;
  return n > 1 ? 1 : n;
}

/** Qty × per-unit hours, full precision. A blank or negative qty adds nothing. */
export function laborHourTotalsOf(lines: readonly SectionHourLine[]): LaborHourTotals {
  const totals = emptyLaborHourTotals();
  for (const line of lines) {
    const qty = finite(line.qty);
    if (qty <= 0) continue;
    for (const [key, field] of LINE_FIELDS) {
      const per = finite(line[field]);
      if (per <= 0) continue;
      totals[key] += qty * per;
    }
  }
  return totals;
}

/** Section lines across the estimate. Pass line items only, never cost-block rows. */
export function sectionLinesLaborTotals(sections: readonly { lines: readonly SectionHourLine[] }[]): LaborHourTotals {
  return laborHourTotalsOf(sections.flatMap((section) => section.lines));
}

export function basisHoursOf(totals: LaborHourTotals, basis: HourBasisId): number {
  const group = hourBasisGroup(basis);
  let sum = 0;
  for (const key of group.keys) sum += finite(totals[key]);
  return sum > 0 ? sum : 0;
}

/** Full precision. 0.15 of the basis is 15%. Display rounding happens later. */
export function autoHours(basisQty: number, pct: number): number {
  const hours = finite(basisQty);
  const share = finite(pct);
  if (hours <= 0 || share <= 0) return 0;
  return hours * share;
}

/** Two decimals for a person. The stored hours are not rewritten. */
export function formatDisplayHours(value: number): string {
  const n = finite(value);
  const rounded = Math.round((n + 1e-9) * 100) / 100;
  return rounded.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

/** 15% of 1,870.31 SU/DB h = 280.55 h */
export function autoHoursSentence(pct: number, basisQty: number, basis: HourBasisId, hours: number): string {
  const label = hourBasisGroup(basis).sentence;
  return `${formatPct(pct)} of ${formatDisplayHours(basisQty)} ${label} h = ${formatDisplayHours(hours)} h`;
}

/** 15 is 15%. A trailing percent sign is allowed. Blank or out of range is null. */
export function parsePercentInput(text: string): number | null {
  const trimmed = text.trim().replace(/%$/, "").trim();
  if (!trimmed) return null;
  const n = Number(trimmed);
  if (!Number.isFinite(n) || n < 0 || n > 100) return null;
  return n / 100;
}

/** Fraction to the percent a person types. 0.15 is "15". */
export function percentInputOf(fraction: number): string {
  const points = Math.round(finite(fraction) * 100 * 10000) / 10000;
  return String(points);
}

export function autoHoursPrefill(input: {
  hourCode: string | null;
  kind: CostHoursKind;
  company: PmHourDefaults;
}): { basis: HourBasisId; percentText: string; followsCompany: true } {
  const key = defaultPmPctKey(input.hourCode, input.kind);
  return {
    basis: defaultHourBasis(input.hourCode, input.kind),
    percentText: percentInputOf(companyPmPct(input.company, key)),
    followsCompany: true,
  };
}

/**
 * Changing the rate keeps a basis the person picked.
 * A basis that is still the previous rate's default moves with the rate.
 * A row that follows the company takes the new rate's company percent.
 */
export function autoHoursAfterRate(input: {
  previousHourCode: string | null;
  nextHourCode: string | null;
  kind: CostHoursKind;
  basis: HourBasisId;
  followsCompany: boolean;
  percentText: string;
  company: PmHourDefaults;
}): { basis: HourBasisId; percentText: string; followsCompany: boolean } {
  const previousDefault = defaultHourBasis(input.previousHourCode, input.kind);
  const nextDefault = defaultHourBasis(input.nextHourCode, input.kind);
  const basis = input.basis === previousDefault ? nextDefault : input.basis;
  if (!input.followsCompany) return { basis, percentText: input.percentText, followsCompany: false };
  const prefill = autoHoursPrefill({ hourCode: input.nextHourCode, kind: input.kind, company: input.company });
  return { basis, percentText: prefill.percentText, followsCompany: true };
}

export type StoredCostHours = {
  rowKind: "hours" | "fixed";
  hourCode: string | null;
  hours: number;
  hoursMode?: "manual" | "auto" | null;
  hoursPct?: number | null;
  hoursBasis?: string | null;
  hoursPctFollows?: boolean | null;
  hoursBasisQty?: number | null;
};

export type ResolvedCostHours = {
  mode: "manual" | "auto";
  hours: number;
  pct: number | null;
  basis: HourBasisId | null;
  basisQty: number;
  followsCompany: boolean;
  sentence: string;
};

/**
 * Draft auto rows use the live basis and, when they follow the company, the
 * live percent. Anything that is not an open draft uses the stored hours.
 */
export function resolveCostHours(
  row: StoredCostHours,
  input: { kind: CostHoursKind; live: boolean; totals: LaborHourTotals; company: PmHourDefaults },
): ResolvedCostHours {
  const manual: ResolvedCostHours = {
    mode: "manual",
    hours: finite(row.hours) > 0 ? finite(row.hours) : 0,
    pct: null,
    basis: null,
    basisQty: 0,
    followsCompany: false,
    sentence: "",
  };
  if (row.rowKind !== "hours" || row.hoursMode !== "auto") return manual;
  const basis = hourBasisOf(row.hoursBasis) ?? defaultHourBasis(row.hourCode, input.kind);
  const follows = row.hoursPctFollows !== false;
  const key = defaultPmPctKey(row.hourCode, input.kind);
  const companyPct = companyPmPct(input.company, key);
  const storedPct = row.hoursPct == null ? null : finite(row.hoursPct);
  const pct = input.live && follows ? companyPct : (storedPct ?? companyPct);
  const basisQty = input.live ? basisHoursOf(input.totals, basis) : finite(row.hoursBasisQty);
  const hours = input.live ? autoHours(basisQty, pct) : manual.hours;
  return {
    mode: "auto",
    hours,
    pct,
    basis,
    basisQty,
    followsCompany: input.live && follows,
    sentence: autoHoursSentence(pct, basisQty, basis, hours),
  };
}

/**
 * Cancel and Escape leave the editor and drop unsaved edits.
 * Discard only restores the fields, and only once something changed.
 * A save that is already writing does not close.
 */
export function costRowEditorCommand(action: CostEditorAction, opts?: { pending?: boolean }): CostEditorCommand {
  if (opts?.pending) return "stay";
  if (action === "cancel" || action === "escape") return "close";
  if (action === "discard") return "revert";
  if (action === "save") return "save";
  return "stay";
}

/** Cancel leaves even when the form is clean. Discard does not. */
export function costEditorCanLeave(input: { action: "cancel" | "discard"; dirty: boolean; pending: boolean }): boolean {
  if (input.pending) return false;
  if (input.action === "cancel") return true;
  return input.dirty;
}
