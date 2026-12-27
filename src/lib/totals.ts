import { placeCostBlocks } from "./cost-blocks-core.ts";
import { sectionKey, type EstimateSection } from "./estimate-sections-core.ts";
import {
  laborCostOf,
  managementForSections,
  managementMethodOf,
  materialCostOf,
  type ManagementSettings,
} from "./management-core.ts";
import { formatMoney, formatPct, money } from "./money.ts";
import { linePartsLabor, partsLaborOf, ZERO_HOUR_ADJUSTMENTS, ZERO_HOUR_RATES, type HourAdjustments, type HourRates, type LaborBasis } from "./parts-labor.ts";
import { groupOf } from "./sections.ts";
import type { ChangeOrder, Job, JobTotals, LineItem } from "./types";

type TotalsProject = Pick<
  Job,
  | "overheadPct"
  | "profitPct"
  | "taxPct"
  | "taxExempt"
  | "businessPct"
  | "businessTabs"
  | "overheadMode"
  | "overheadAmount"
  | "profitMode"
  | "profitAmount"
  | "businessMode"
  | "businessAmount"
  | "businessFromSections"
  | "taxScope"
  | "taxMaterial"
  | "taxLabor"
  | "sections"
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
>;

function lineExtended(item: LineItem): number {
  return item.qty * item.unitCost;
}

/** Flags copied from the old job-level multiplier so the dollar total stays the same. */
export function legacySectionMultiplier(
  name: string,
  businessPct: number,
  tabs: readonly string[],
): { businessPct: number; businessMaterial: boolean; businessLabor: boolean; businessRest: boolean } {
  const pct = Number(businessPct) || 0;
  const entire = tabs.length === 0;
  const group = groupOf(name);
  const picked = entire || tabs.includes(group) || tabs.includes(name);
  if (!(pct > 0) || !picked) {
    return { businessPct: 0, businessMaterial: false, businessLabor: false, businessRest: false };
  }
  return {
    businessPct: pct,
    businessMaterial: group === "Material",
    businessLabor: group === "Labor",
    businessRest: group !== "Material" && group !== "Labor",
  };
}

function sectionFor(project: TotalsProject, item: LineItem): EstimateSection | undefined {
  const sections = project.sections ?? [];
  if (item.estimateSectionId != null) {
    const byId = sections.find((section) => section.id === item.estimateSectionId);
    if (byId) return byId;
  }
  const name = (item.estimateSectionName || item.section || "").trim().toLowerCase();
  if (!name) return undefined;
  return sections.find((section) => section.name.trim().toLowerCase() === name);
}

function hourDollars(project: TotalsProject, item: LineItem): number {
  return linePartsLabor(item, project.hourRates ?? ZERO_HOUR_RATES, project.hourAdjustments ?? ZERO_HOUR_ADJUSTMENTS).laborDollars;
}

/**
 * Section multiplier base. Material is the line's extended cost when that box
 * is checked and the line is Material. Labor is the hour dollars on this line,
 * including a Material part that carries EN, SH, or SU hours. A Labor-category
 * line still includes its extended cost, so a labor line with no hours keeps
 * the older total. A fixed multiplier does not use this base.
 */
function sectionMultiplierBase(project: TotalsProject, item: LineItem, section: EstimateSection): number {
  const group = groupOf(item.section || section.name);
  const extended = lineExtended(item);
  const onCost =
    section.businessRest === true ||
    (section.businessMaterial === true && group === "Material") ||
    (section.businessLabor === true && group === "Labor");
  const cost = onCost ? extended : 0;
  if (section.businessLabor !== true) return cost;
  return cost + hourDollars(project, item);
}

function businessOf(project: TotalsProject, items: LineItem[], direct: number): number {
  if (project.businessMode === "fixed") return money(Number(project.businessAmount) || 0);
  if (project.businessFromSections) {
    let raw = 0;
    for (const item of items) raw += lineBusinessRaw(project, item);
    return money(raw);
  }
  const tabs = project.businessTabs ?? [];
  const bizBase = money(
    items.reduce((s, i) => {
      if (tabs.length && !tabs.includes(groupOf(i.section))) return s;
      return s + lineExtended(i);
    }, 0),
  );
  return money(bizBase * (Number(project.businessPct) || 0));
}

function groupKey(section: string): "labor" | "material" | "other" {
  const group = groupOf(section);
  if (group === "Labor") return "labor";
  if (group === "Material") return "material";
  return "other";
}

/** Business dollars on one line before the fixed-amount case. Matches businessOf. */
function lineBusinessRaw(project: TotalsProject, item: LineItem): number {
  if (project.businessMode === "fixed") return 0;
  if (project.businessFromSections) {
    const section = sectionFor(project, item);
    const pct = Number(section?.businessPct) || 0;
    if (!section || !(pct > 0)) return 0;
    return sectionMultiplierBase(project, item, section) * pct;
  }
  const tabs = project.businessTabs ?? [];
  if (tabs.length && !tabs.includes(groupOf(item.section))) return 0;
  return lineExtended(item) * (Number(project.businessPct) || 0);
}

/**
 * Direct plus business, split by Labor, Material, and everything else.
 * A fixed business amount is spread in proportion to direct dollars.
 */
function afterBusinessShares(
  project: TotalsProject,
  items: LineItem[],
  business: number,
  direct: number,
): { labor: number; material: number; other: number } {
  const raw = { labor: 0, material: 0, other: 0 };
  const biz = { labor: 0, material: 0, other: 0 };
  for (const item of items) {
    const key = groupKey(item.section);
    raw[key] += lineExtended(item);
    biz[key] += lineBusinessRaw(project, item);
  }
  if (project.businessMode === "fixed" && direct > 0 && business) {
    biz.labor = business * (raw.labor / direct);
    biz.material = business * (raw.material / direct);
    biz.other = business * (raw.other / direct);
  }
  return {
    labor: raw.labor + biz.labor,
    material: raw.material + biz.material,
    other: raw.other + biz.other,
  };
}

function finiteOr(value: number | null | undefined, fallback: number): number {
  if (value == null) return fallback;
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

/** Null margins mean the single Profit percentage. That is how a row saved before the split still prices. */
export function resolvedProfitMargins(project: Pick<TotalsProject, "profitPct" | "laborProfitPct" | "materialProfitPct" | "laborBasis">): {
  basis: LaborBasis;
  labor: number;
  material: number;
} {
  return {
    basis: project.laborBasis === "hours" ? "hours" : "percent",
    labor: finiteOr(project.laborProfitPct, project.profitPct),
    material: finiteOr(project.materialProfitPct, project.profitPct),
  };
}

function lineMarginRates(project: TotalsProject): { material: number; hours: number } {
  const margins = resolvedProfitMargins(project);
  if (margins.basis !== "hours" && project.profitMode === "fixed") return { material: 0, hours: 0 };
  return {
    material: Number(margins.material) || 0,
    hours: margins.basis === "hours" ? Number(margins.labor) || 0 : 0,
  };
}

/**
 * MISC dollars on one line before rounding.
 * miscBase is the pre-rate dollars. The shop rate is applied here.
 * A resolved assembly already left zero-rate blocks out of that base.
 * A catalog part with no base uses its extended cost.
 */
function lineMiscRaw(project: TotalsProject, item: LineItem): number {
  if (item.miscResolved !== true && item.miscApplies !== true) return 0;
  const pct = Number(project.miscPct);
  if (!Number.isFinite(pct) || pct === 0) return 0;
  if (item.miscBase != null && Number.isFinite(Number(item.miscBase))) {
    return item.qty * Number(item.miscBase) * pct;
  }
  if (item.miscResolved === true) return 0;
  if (groupOf(item.section) !== "Material") return 0;
  return lineExtended(item) * pct;
}

export type LineMarkups = {
  /** qty × unit cost. */
  subtotal: number;
  /** Hour dollars at the linked rates. */
  labor: number;
  /** Parts plus hour dollars. No margins and no business multiplier. */
  partsLabor: number;
  /** Material margin on material cost plus MISC, plus the labor margin on hour dollars. */
  mu: number;
  /** Miscellaneous allowance. A blocked assembly uses the shop-mode children's cost. */
  misc: number;
  /** Business-multiplier dollars for this line. A rate of 0 is $0. */
  bm: number;
  /** Parts plus labor plus MU plus MISC plus BM. Each figure is rounded, then the sum. */
  total: number;
};

/**
 * One estimate line. MISC is rounded to the cent first.
 * MU is the margin times (material cost + that MISC), plus any hour margin.
 */
export function lineMarkups(project: TotalsProject, item: LineItem): LineMarkups {
  const priced = linePartsLabor(item, project.hourRates ?? ZERO_HOUR_RATES, project.hourAdjustments ?? ZERO_HOUR_ADJUSTMENTS);
  const misc = money(lineMiscRaw(project, item));
  const rates = lineMarginRates(project);
  const material = groupOf(item.section) === "Material" ? lineExtended(item) : 0;
  const hours = rates.hours ? hourDollars(project, item) : 0;
  const mu = money((material + misc) * rates.material + hours * rates.hours);
  const bm = money(lineBusinessRaw(project, item));
  return {
    subtotal: priced.subtotal,
    labor: priced.laborDollars,
    partsLabor: priced.total,
    mu,
    misc,
    bm,
    total: money(priced.total + mu + misc + bm),
  };
}

/**
 * Section MU, MISC, and BM. Each line is already to the cent, then the section adds them.
 * Parts and labor stay on partsLaborOf so the cost total is unchanged.
 */
export function sectionMarkups(project: TotalsProject, items: readonly LineItem[]): { mu: number; misc: number; bm: number } {
  let mu = 0;
  let misc = 0;
  let bm = 0;
  for (const item of items) {
    const row = lineMarkups(project, item);
    mu += row.mu;
    misc += row.misc;
    bm += row.bm;
  }
  return { mu: money(mu), misc: money(misc), bm: money(bm) };
}

/** Extra MU cents from taking the margin on MISC. Zero when the allowance is zero. */
function miscMarkupUplift(project: TotalsProject, items: readonly LineItem[]): number {
  const quiet = { ...project, miscPct: 0 };
  let uplift = 0;
  for (const item of items) {
    const on = lineMarkups(project, item).mu;
    const off = lineMarkups(quiet, { ...item, miscApplies: false }).mu;
    uplift += on - off;
  }
  return money(uplift);
}

function profitOf(
  project: TotalsProject,
  items: LineItem[],
  direct: number,
  business: number,
  afterOh: number,
): number {
  const margins = resolvedProfitMargins(project);
  const uplift = miscMarkupUplift(project, items);
  if (margins.basis === "hours") {
    const rates: HourRates = project.hourRates ?? ZERO_HOUR_RATES;
    const adjustments: HourAdjustments = project.hourAdjustments ?? ZERO_HOUR_ADJUSTMENTS;
    // Labor cost stays the hour dollars. The two margins add on that cost and on
    // material list prices plus MISC. They are not applied to management.
    const laborCost = laborCostOf("hours", items, rates, adjustments);
    const materialCost = materialCostOf(items);
    return money(laborCost + laborCost * margins.labor + materialCost * margins.material + uplift);
  }
  if (project.profitMode === "fixed") return money(Number(project.profitAmount) || 0);
  if (margins.labor === margins.material) return money(afterOh * margins.labor + uplift);
  const shares = afterBusinessShares(project, items, business, direct);
  const base = shares.labor + shares.material + shares.other;
  if (!(base > 0)) return money(afterOh * project.profitPct + uplift);
  const legacy = Number(project.profitPct) || 0;
  return money(
    afterOh * (shares.labor / base) * margins.labor +
      afterOh * (shares.material / base) * margins.material +
      afterOh * (shares.other / base) * legacy +
      uplift,
  );
}

/** Tax on one line, to the cent. The base is raw plus MISC, not markup or overhead. */
function lineTaxCents(project: TotalsProject, item: LineItem): number {
  if (project.taxExempt) return 0;
  const rate = Number(project.taxPct) || 0;
  if (!rate) return 0;
  const group = groupOf(item.section);
  const raw = lineExtended(item);
  const misc = money(lineMiscRaw(project, item));
  const materialOn = project.taxMaterial !== false && group === "Material";
  const laborOn = project.taxLabor === true && group === "Labor";
  if (project.taxScope === "lines") {
    if (materialOn) return money((raw + misc) * rate);
    if (laborOn) return money(raw * rate);
    return 0;
  }
  if (group === "Material") {
    if (project.taxMaterial === false) return 0;
    return money((raw + misc) * rate);
  }
  if (group === "Labor" && !laborOn && project.taxLabor === false) return 0;
  return money(raw * rate);
}

function taxOf(project: TotalsProject, items: LineItem[]): number {
  let tax = 0;
  for (const item of items) tax += lineTaxCents(project, item);
  return money(tax);
}

/** Dollars of a markup divided by the dollars it was applied to. Zero when the base is empty. */
export function effectivePct(amount: number, base: number): number {
  const dollars = Number(amount);
  const onto = Number(base);
  if (!(onto > 0) || !Number.isFinite(dollars)) return 0;
  return dollars / onto;
}

/** A rate label from the dollars, or the fixed dollar amount when that mode is on. */
export function costFigureLabel(name: string, mode: "rate" | "fixed" | undefined, amount: number, base: number): string {
  if (mode === "fixed") return `${name} (${formatMoney(amount)})`;
  return `${name} (${formatPct(effectivePct(amount, base))})`;
}

/** Bases the cost card uses. Business is on direct plus management. Each later figure is on the running total. */
export function costCardBases(
  totals: Pick<JobTotals, "direct" | "business" | "overhead" | "tax" | "baseline"> & { management?: number },
): {
  business: number;
  overhead: number;
  profit: number;
  tax: number;
} {
  const overhead = money(totals.direct + totals.business);
  const profit = money(overhead + totals.overhead);
  return {
    business: money(totals.direct + (Number(totals.management) || 0)),
    overhead,
    profit,
    tax: money(totals.baseline - totals.tax),
  };
}

function managementSettingsOf(project: TotalsProject): ManagementSettings {
  const rates = project.managementRates;
  return {
    inhouse: {
      method: managementMethodOf(project.inhouseMethod),
      pct: Number(project.inhousePct) || 0,
      rate: Number(rates?.inhouse) || 0,
    },
    field: {
      method: managementMethodOf(project.fieldMethod),
      pct: Number(project.fieldPct) || 0,
      rate: Number(rates?.field) || 0,
    },
  };
}

/**
 * Management cost, then the business multiplier on that cost.
 * The multiplier uses the same job rate or section flags as the line multiplier.
 * A fixed multiplier does not grow. Overhead and profit do not see this amount.
 */
function pricedManagement(
  project: TotalsProject,
  items: LineItem[],
): { total: number; business: number } {
  const sections = project.sections ?? [];
  if (!sections.length) return { total: 0, business: 0 };
  const linesBySection = new Map<number, LineItem[]>();
  for (const item of items) {
    const section = sectionFor(project, item);
    if (!section) continue;
    const list = linesBySection.get(section.id) ?? [];
    list.push(item);
    linesBySection.set(section.id, list);
  }
  const margins = resolvedProfitMargins(project);
  const priced = managementForSections({
    basis: margins.basis,
    sections,
    linesBySection,
    rates: project.hourRates ?? ZERO_HOUR_RATES,
    adjustments: project.hourAdjustments ?? ZERO_HOUR_ADJUSTMENTS,
    settings: managementSettingsOf(project),
  });
  return { total: priced.total, business: managementBusinessOf(project, priced.bySection) };
}

function managementBusinessOf(
  project: TotalsProject,
  bySection: readonly { id: number; amount: number }[],
): number {
  if (project.businessMode === "fixed") return 0;
  if (!bySection.length) return 0;
  if (project.businessFromSections) {
    let raw = 0;
    for (const row of bySection) {
      const section = (project.sections ?? []).find((item) => item.id === row.id);
      const pct = Number(section?.businessPct) || 0;
      if (!section || !(pct > 0) || !(row.amount > 0)) continue;
      const on = section.businessRest === true || section.businessMaterial === true || section.businessLabor === true;
      if (!on) continue;
      raw += row.amount * pct;
    }
    return money(raw);
  }
  const tabs = project.businessTabs ?? [];
  if (tabs.length > 0) return 0;
  const total = bySection.reduce((sum, row) => sum + row.amount, 0);
  return money(total * (Number(project.businessPct) || 0));
}

export function computeTotals(
  project: TotalsProject,
  items: LineItem[],
  changes: ChangeOrder[],
): JobTotals {
  const byGroup: Record<string, number> = {};
  for (const item of items) {
    const g = sectionKey(item, []);
    byGroup[g] = money((byGroup[g] ?? 0) + item.qty * item.unitCost);
  }
  for (const k of Object.keys(byGroup)) {
    if (!byGroup[k]) delete byGroup[k];
  }
  const direct = money(items.reduce((s, i) => s + lineExtended(i), 0));
  const lineBusiness = businessOf(project, items, direct);
  // Costs first. Profit stays on material and labor. Management is added after
  // profit so those margins do not land on it. The multiplier on management is
  // included with the line multiplier, and both sit in the pre-tax total.
  // Overhead stays on direct plus the line multiplier.
  const managed = pricedManagement(project, items);
  const business = money(lineBusiness + managed.business);
  const afterBiz = money(direct + lineBusiness);
  const overhead = project.overheadMode === "fixed" ? money(Number(project.overheadAmount) || 0) : money(afterBiz * project.overheadPct);
  const afterOh = money(afterBiz + overhead);
  const profit = profitOf(project, items, direct, lineBusiness, afterOh);
  // Project costs and Field costs follow management: after profit, before tax.
  // A spread block is the same dollars, allocated to sections, not added twice.
  // MISC stays its own adder on material lines. It is not applied to these blocks,
  // and it is added once for every profit mode.
  const placed = placeCostBlocks(project.costBlocks, (project.sections ?? []).map((section) => section.id));
  const blockDollars = money(placed.project + placed.field);
  const beforeMisc = money(afterOh + profit + managed.total + managed.business + blockDollars);
  let misc = 0;
  for (const item of items) misc += money(lineMiscRaw(project, item));
  misc = money(misc);
  const subtotal = money(beforeMisc + misc);
  const partsLabor = partsLaborOf(items, project.hourRates ?? ZERO_HOUR_RATES, project.hourAdjustments ?? ZERO_HOUR_ADJUSTMENTS).total;
  const tax = taxOf(project, items);
  const baseline = money(subtotal + tax);
  const co = money(
    changes.filter((c) => c.status !== "void").reduce((s, c) => s + c.amount, 0),
  );
  return {
    direct,
    business,
    overhead,
    profit,
    management: managed.total,
    projectCosts: placed.project,
    fieldCosts: placed.field,
    projectCostsUsed: placed.projectUsed,
    fieldCostsUsed: placed.fieldUsed,
    projectCostsSpread: placed.projectSpread,
    fieldCostsSpread: placed.fieldSpread,
    costSpreadBySection: placed.bySection,
    tax,
    baseline,
    changes: co,
    revised: money(baseline + co),
    byGroup,
    partsLabor,
    misc,
  };
}