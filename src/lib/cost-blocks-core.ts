/**
 * Project costs and Field costs on one estimate.
 * Use starts off, so a block is visible and adds $0 until it is turned on.
 * Spread splits the block total in equal dollars across the estimate's
 * sections. The last section takes the leftover cents.
 * An hours row is the picked rate × hours × multiplier. A fixed row is 1 × amount × multiplier.
 * Auto hours replace the typed hours with a percent of section labor hours.
 * The percent stays full precision. The product is rounded once, to the cent.
 * Nothing is added after that product. bm_pct stays stored and is not part of the total.
 * Profit margins are not applied to these dollars. They sit with management,
 * after profit and before tax.
 */
import {
  DEFAULT_PM_HOUR_DEFAULTS,
  emptyLaborHourTotals,
  resolveCostHours,
  type HourBasisId,
  type LaborHourTotals,
  type PmHourDefaults,
} from "./cost-hours-core.ts";
import { isLaborLinkCode, HOUR_LABOR_TYPES, MANAGEMENT_LABOR_TYPES } from "./hour-labor-core.ts";
import type { ManagementRates } from "./management-core.ts";
import { money } from "./money.ts";
import type { HourRates } from "./parts-labor.ts";

export const COST_BLOCK_KINDS = ["project", "field"] as const;
export type CostBlockKind = (typeof COST_BLOCK_KINDS)[number];

export const COST_CATEGORIES = ["engineering", "material", "labor"] as const;
export type CostCategory = (typeof COST_CATEGORIES)[number];

export const COST_BLOCK_LABEL: Record<CostBlockKind, string> = {
  project: "Project costs",
  field: "Field costs",
};

export const COST_CATEGORY_LABEL: Record<CostCategory, string> = {
  engineering: "Engineering",
  material: "Material",
  labor: "Labor",
};

const ENGINEERING_CODES = new Set(["eng", "eng_ot"]);

export type CostBlockRow = {
  id: number;
  sortOrder: number;
  rowKind: "hours" | "fixed";
  description: string;
  hourCode: string | null;
  tabItemId: number | null;
  hours: number;
  /** Fixed rows choose this. Hours rows leave it empty and take it from the rate. */
  category: CostCategory | null;
  /** Fixed dollars before the multiplier. */
  amount: number;
  multiplier: number;
  /** 0.10 is 10%, the same fraction a section business multiplier uses. */
  bmPct: number;
  frozenRate: number | null;
  frozenCategory: CostCategory | null;
  /** manual keeps hours. auto replaces them with a percent of section labor hours. */
  hoursMode?: "manual" | "auto" | null;
  /** Fraction. 0.15 is 15%. Null while the row follows the company default. */
  hoursPct?: number | null;
  hoursBasis?: HourBasisId | string | null;
  /** True while a draft auto row uses the company percent for its rate type. */
  hoursPctFollows?: boolean | null;
  /** Basis quantity written at freeze. A draft ignores this and sums section lines. */
  hoursBasisQty?: number | null;
  /** Set once freeze has written the auto hours. A later freeze does not recompute them. */
  hoursFrozen?: boolean | null;
};

export type CostBlockRecord = {
  id: number;
  kind: CostBlockKind;
  enabled: boolean;
  spread: boolean;
  rows: CostBlockRow[];
};

export type CostLaborItem = {
  id: number;
  name: string;
  section: string;
  unitCost: number;
  active: boolean;
};

export type CostLaborLink = { code: string; tabItemId: number | null };

export type CostRateBook = {
  frozen: boolean;
  hourRates: HourRates;
  management: ManagementRates;
  laborItems: readonly CostLaborItem[];
  links: readonly CostLaborLink[];
  /** Section line hours. Cost-block rows are not included. */
  laborHours?: LaborHourTotals;
  pmDefaults?: PmHourDefaults;
  /** Open draft. Published, accepted, won, and job copies keep stored auto hours. */
  hoursLive?: boolean;
};

export type PricedCostRow = CostBlockRow & {
  rate: number;
  pricedCategory: CostCategory;
  base: number;
  bm: number;
  total: number;
  sourceLabel: string;
  /** Empty on a manual row. Display text only. */
  autoSentence: string;
};

export type PricedCostBlock = {
  id: number;
  kind: CostBlockKind;
  enabled: boolean;
  spread: boolean;
  rows: PricedCostRow[];
  engineering: number;
  material: number;
  labor: number;
  total: number;
};

export type PricedCostBlocks = {
  project: PricedCostBlock;
  field: PricedCostBlock;
};

export type CostRateChoice = {
  key: string;
  label: string;
  rate: number;
  hourCode: string | null;
  tabItemId: number | null;
};

export type CostPlacement = {
  project: number;
  field: number;
  projectUsed: boolean;
  fieldUsed: boolean;
  projectSpread: boolean;
  fieldSpread: boolean;
  bySection: { id: number; amount: number }[];
};

function finite(value: number | null | undefined): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

function nonNegative(value: number | null | undefined): number {
  const n = finite(value);
  return n > 0 ? n : 0;
}

function centsOf(value: number): number {
  return Math.round(money(value) * 100);
}

function fromCents(cents: number): number {
  return cents / 100;
}

export function costBlockKindOf(value: unknown): CostBlockKind | null {
  if (value === "project" || value === "field") return value;
  return null;
}

export function costCategoryOf(value: unknown): CostCategory | null {
  if (value === "engineering" || value === "material" || value === "labor") return value;
  return null;
}

export function emptyCostBlock(kind: CostBlockKind): PricedCostBlock {
  return { id: 0, kind, enabled: false, spread: false, rows: [], engineering: 0, material: 0, labor: 0, total: 0 };
}

export function emptyCostBlocks(): PricedCostBlocks {
  return { project: emptyCostBlock("project"), field: emptyCostBlock("field") };
}

/** Submitted, accepted, or the won documentation copy. A draft prices from the live list. */
export function costRatesAreFrozen(status: string | null | undefined, bidState: string | null | undefined): boolean {
  if ((status ?? "") === "won") return true;
  return bidState === "published" || bidState === "accepted";
}

function hourCodeRate(code: string, book: CostRateBook): number {
  if (code === "inhouse_mgmt") return nonNegative(book.management.inhouse);
  if (code === "field_mgmt") return nonNegative(book.management.field);
  const type = HOUR_LABOR_TYPES.find((row) => row.code === code);
  if (!type) return 0;
  return nonNegative(Number(book.hourRates[type.rate] ?? 0));
}

function laborItem(book: CostRateBook, id: number): CostLaborItem | undefined {
  return book.laborItems.find((item) => item.id === id);
}

export function hoursRowCategory(row: Pick<CostBlockRow, "hourCode" | "tabItemId" | "frozenCategory">, book: CostRateBook): CostCategory {
  if (book.frozen && row.frozenCategory) return row.frozenCategory;
  if (row.hourCode && ENGINEERING_CODES.has(row.hourCode)) return "engineering";
  if (!book.frozen && row.tabItemId != null) {
    const linked = book.links.some((link) => ENGINEERING_CODES.has(link.code) && link.tabItemId === row.tabItemId);
    if (linked) return "engineering";
  }
  return "labor";
}

export function resolveCostRate(row: Pick<CostBlockRow, "hourCode" | "tabItemId" | "frozenRate">, book: CostRateBook): number {
  if (book.frozen) {
    if (row.frozenRate != null) return nonNegative(row.frozenRate);
    if (row.hourCode) return hourCodeRate(row.hourCode, book);
    return 0;
  }
  if (row.hourCode) return hourCodeRate(row.hourCode, book);
  if (row.tabItemId != null) {
    const item = laborItem(book, row.tabItemId);
    if (!item || item.active === false || item.section !== "Labor") return 0;
    return nonNegative(item.unitCost);
  }
  return 0;
}

function sourceLabel(row: CostBlockRow, book: CostRateBook, category: CostCategory): string {
  if (row.rowKind === "fixed") return COST_CATEGORY_LABEL[category];
  if (row.hourCode) {
    const named = [...HOUR_LABOR_TYPES, ...MANAGEMENT_LABOR_TYPES].find((type) => type.code === row.hourCode);
    return named?.label ?? row.hourCode;
  }
  if (row.tabItemId != null) {
    const item = laborItem(book, row.tabItemId);
    if (item?.name.trim()) return item.name.trim();
  }
  return "Labor rate";
}

/**
 * Hours rows: picked labor rate × hours × multiplier.
 * Fixed rows: rate 1 × amount × multiplier (escalation, freight).
 * The product is rounded once, to the cent. A stored bm_pct is not added.
 */
export function priceCostRow(row: CostBlockRow, book: CostRateBook, kind: CostBlockKind = "project"): PricedCostRow {
  const multiplier = nonNegative(row.multiplier);
  const resolved = resolveCostHours(row, {
    kind,
    live: book.hoursLive === true,
    totals: book.laborHours ?? emptyLaborHourTotals(),
    company: book.pmDefaults ?? DEFAULT_PM_HOUR_DEFAULTS,
  });
  const hours = resolved.hours;
  const amount = nonNegative(row.amount);
  const rate = row.rowKind === "hours" ? resolveCostRate(row, book) : 1;
  const qty = row.rowKind === "hours" ? hours : amount;
  const category = row.rowKind === "fixed" ? (row.category ?? "labor") : hoursRowCategory(row, book);
  const product = multiplier > 0 && qty > 0 && rate > 0 ? rate * qty * multiplier : 0;
  const base = money(product);
  const total = base;
  const bm = 0;
  return {
    ...row,
    hours,
    hoursMode: resolved.mode,
    hoursPct: resolved.pct,
    hoursBasis: resolved.basis,
    hoursPctFollows: resolved.followsCompany,
    hoursBasisQty: resolved.basisQty,
    rate,
    pricedCategory: category,
    base,
    bm,
    total,
    sourceLabel: sourceLabel(row, book, category),
    autoSentence: resolved.sentence,
  };
}

function columnCents(rows: readonly PricedCostRow[], category: CostCategory): number {
  return rows.reduce((sum, row) => (row.pricedCategory === category ? sum + centsOf(row.total) : sum), 0);
}

export function priceCostBlock(block: CostBlockRecord, book: CostRateBook): PricedCostBlock {
  const rows = [...block.rows]
    .sort((a, b) => a.sortOrder - b.sortOrder || a.id - b.id)
    .map((row) => priceCostRow(row, book, block.kind));
  const engineering = fromCents(columnCents(rows, "engineering"));
  const material = fromCents(columnCents(rows, "material"));
  const labor = fromCents(columnCents(rows, "labor"));
  const total = fromCents(centsOf(engineering) + centsOf(material) + centsOf(labor));
  return {
    id: block.id,
    kind: block.kind,
    enabled: block.enabled,
    spread: block.spread,
    rows,
    engineering,
    material,
    labor,
    total,
  };
}

export function priceCostBlocks(blocks: { project: CostBlockRecord; field: CostBlockRecord }, book: CostRateBook): PricedCostBlocks {
  return {
    project: priceCostBlock(blocks.project, book),
    field: priceCostBlock(blocks.field, book),
  };
}

/**
 * Equal dollars. Leftover cents land on the last share so the shares add
 * back to the block total exactly.
 */
export function spreadEqual(total: number, count: number): number[] {
  if (count <= 0) return [];
  const cents = centsOf(total);
  if (!(cents > 0)) return Array.from({ length: count }, () => 0);
  const base = Math.floor(cents / count);
  const shares = Array.from({ length: count }, () => base);
  shares[count - 1] = cents - base * (count - 1);
  return shares.map((centsShare) => fromCents(centsShare));
}

function sectionIdsOf(ids: readonly number[]): number[] {
  return ids.filter((id) => Number.isInteger(id) && id !== 0);
}

export function placeCostBlocks(blocks: PricedCostBlocks | null | undefined, sectionIds: readonly number[]): CostPlacement {
  const ids = sectionIdsOf(sectionIds);
  const cents = new Map<number, number>();
  const placed: CostPlacement = {
    project: 0,
    field: 0,
    projectUsed: false,
    fieldUsed: false,
    projectSpread: false,
    fieldSpread: false,
    bySection: [],
  };
  if (!blocks) return placed;
  for (const block of [blocks.project, blocks.field]) {
    const used = block.enabled === true;
    const amount = used ? money(block.total) : 0;
    const spread = used && block.spread === true && ids.length > 0 && amount > 0;
    if (block.kind === "project") {
      placed.project = amount;
      placed.projectUsed = used;
      placed.projectSpread = spread;
    } else {
      placed.field = amount;
      placed.fieldUsed = used;
      placed.fieldSpread = spread;
    }
    if (!spread) continue;
    const shares = spreadEqual(amount, ids.length);
    ids.forEach((id, index) => {
      cents.set(id, (cents.get(id) ?? 0) + centsOf(shares[index] ?? 0));
    });
  }
  placed.bySection = ids
    .filter((id) => (cents.get(id) ?? 0) > 0)
    .map((id) => ({ id, amount: fromCents(cents.get(id) ?? 0) }));
  return placed;
}

export function sectionCostShare(bySection: readonly { id: number; amount: number }[] | null | undefined, sectionId: number): number {
  const row = (bySection ?? []).find((item) => item.id === sectionId);
  return row ? money(row.amount) : 0;
}

/**
 * A new hours row on Field costs starts at the field management rate.
 * A new hours row on Project costs starts at the in-house management rate.
 * The picker can still choose the other rate.
 */
export function defaultHourChoiceKey(kind: CostBlockKind): string {
  return kind === "field" ? "hour:field_mgmt" : "hour:inhouse_mgmt";
}

/** Printed section amount: the line subtotal plus that section's spread share. */
export function printedSectionAmount(lineAmount: number, share: number): number {
  const base = money(lineAmount);
  const extra = money(share);
  return extra > 0 ? money(base + extra) : base;
}

export function costRateChoices(book: CostRateBook): CostRateChoice[] {
  const hours = [...HOUR_LABOR_TYPES, ...MANAGEMENT_LABOR_TYPES].map((type) => ({
    key: `hour:${type.code}`,
    label: type.label,
    rate: hourCodeRate(type.code, book),
    hourCode: type.code,
    tabItemId: null,
  }));
  const labor = book.laborItems
    .filter((item) => item.active !== false && item.section === "Labor")
    .map((item) => ({
      key: `labor:${item.id}`,
      label: item.name.trim() || "Labor rate",
      rate: nonNegative(item.unitCost),
      hourCode: null,
      tabItemId: item.id,
    }));
  return [...hours, ...labor];
}

export function costChoiceKey(row: { hourCode: string | null; tabItemId: number | null }): string {
  if (row.hourCode && isLaborLinkCode(row.hourCode)) return `hour:${row.hourCode}`;
  if (row.tabItemId != null) return `labor:${row.tabItemId}`;
  return "";
}

export type MaterialReviewCostLine = {
  id: number;
  section: string;
  partNumber: string;
  description: string;
  qty: number;
  unit: string;
  unitCost: number;
};

/** Material-category rows from a block that is in use. Hours rows are not material. */
export function materialReviewCostLines(blocks: PricedCostBlocks | null | undefined): MaterialReviewCostLine[] {
  if (!blocks) return [];
  const lines: MaterialReviewCostLine[] = [];
  let seq = 0;
  for (const block of [blocks.project, blocks.field]) {
    if (!block.enabled) continue;
    for (const row of block.rows) {
      if (row.pricedCategory !== "material" || !(row.total > 0)) continue;
      seq += 1;
      lines.push({
        id: -100000 - seq,
        section: COST_BLOCK_LABEL[block.kind],
        partNumber: "",
        description: row.description,
        qty: 1,
        unit: "ls",
        unitCost: row.total,
      });
    }
  }
  return lines;
}

function snapshotNum(value: unknown): number {
  const n = Number(value ?? 0);
  return Number.isFinite(n) ? n : 0;
}

function snapshotRow(raw: unknown): PricedCostRow | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const row = raw as Record<string, unknown>;
  const rowKind = row.rowKind === "fixed" ? "fixed" : "hours";
  const category = costCategoryOf(row.pricedCategory) ?? costCategoryOf(row.category) ?? "labor";
  return {
    id: snapshotNum(row.id),
    sortOrder: snapshotNum(row.sortOrder),
    rowKind,
    description: typeof row.description === "string" ? row.description : "",
    hourCode: typeof row.hourCode === "string" ? row.hourCode : null,
    tabItemId: row.tabItemId == null ? null : snapshotNum(row.tabItemId) || null,
    hours: snapshotNum(row.hours),
    category: costCategoryOf(row.category),
    amount: snapshotNum(row.amount),
    multiplier: snapshotNum(row.multiplier),
    bmPct: snapshotNum(row.bmPct),
    frozenRate: row.frozenRate == null ? null : snapshotNum(row.frozenRate),
    frozenCategory: costCategoryOf(row.frozenCategory),
    rate: snapshotNum(row.rate),
    pricedCategory: category,
    base: snapshotNum(row.base),
    bm: snapshotNum(row.bm),
    total: snapshotNum(row.total),
    sourceLabel: typeof row.sourceLabel === "string" ? row.sourceLabel : "",
    hoursMode: row.hoursMode === "auto" ? "auto" : "manual",
    hoursPct: row.hoursPct == null ? null : snapshotNum(row.hoursPct),
    hoursBasis: typeof row.hoursBasis === "string" ? row.hoursBasis : null,
    hoursPctFollows: row.hoursPctFollows === true,
    hoursBasisQty: row.hoursBasisQty == null ? null : snapshotNum(row.hoursBasisQty),
    hoursFrozen: row.hoursFrozen === true,
    autoSentence: typeof row.autoSentence === "string" ? row.autoSentence : "",
  };
}

function snapshotBlock(raw: unknown, kind: CostBlockKind): PricedCostBlock | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const row = raw as Record<string, unknown>;
  const rows = Array.isArray(row.rows) ? row.rows.flatMap((item) => {
    const priced = snapshotRow(item);
    return priced ? [priced] : [];
  }) : [];
  return {
    id: snapshotNum(row.id),
    kind,
    enabled: row.enabled === true,
    spread: row.spread === true,
    rows,
    engineering: snapshotNum(row.engineering),
    material: snapshotNum(row.material),
    labor: snapshotNum(row.labor),
    total: snapshotNum(row.total),
  };
}

/** A published snapshot stores the priced blocks. Anything older omits them. */
export function pricedCostBlocksFromUnknown(raw: unknown): PricedCostBlocks | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const body = raw as Record<string, unknown>;
  const project = snapshotBlock(body.project, "project");
  const field = snapshotBlock(body.field, "field");
  if (!project || !field) return undefined;
  return { project, field };
}
