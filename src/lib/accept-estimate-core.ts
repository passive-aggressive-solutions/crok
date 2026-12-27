/**
 * Won and Accept are one operation. The estimate stays the estimate. A new
 * projects row is the job, with its own lines, lists, and files. A second
 * call finds that job and does not take another number.
 */

import { copyManagementSettings } from "./accepted-estimate-lock.ts";
import { copyCostBlocks, freezeEstimateCostRates, loadEstimateCostState } from "./cost-blocks-db.ts";
import { copyEstimateSections, listEstimateSections } from "./estimate-sections-db.ts";
import { holdEstimateHourRates, readShopHourPricing } from "./hour-rates.ts";
import { fullHourAdjustments, fullHourRates, hourRatesAreFrozen } from "./hour-labor-core.ts";
import { LINE_HOUR_COLUMNS, type LineHourKey } from "./line-hours-core.ts";
import { managementMethodOf } from "./management-core.ts";
import { repeatedSourceCopy, snapshotBaselineDrift, type SourceLine } from "./math-invariants.ts";
import { refreshDraftLineMisc } from "./misc-live.ts";
import {
  NO_PRICED_LINES,
  parseRevisionSnapshot,
  pricedSnapshotCount,
  revisionSnapshotOf,
  type RevisionSnapshot,
} from "./revision-proposal-core.ts";
import { listProjectSectionImageRows } from "./section-images-db.ts";
import { copyProjectSchedule } from "./section-schedule-core.ts";
import { parseBusinessTabs } from "./sections.ts";
import { computeTotals } from "./totals.ts";
import type { LineItem } from "./types.ts";

export type AcceptQuery = <T>(text: string, params?: unknown[]) => Promise<T[]>;

type SnapItem = {
  section: string;
  partNumber: string;
  description: string;
  qty: number;
  unit: string;
  unitCost: number;
  partListId: number | null;
  estimateSectionId?: number | null;
  priceList?: string | null;
  miscApplies?: boolean;
  miscBase?: number | null;
  miscResolved?: boolean;
  engHours?: number;
  engOtHours?: number;
  shopHours?: number;
  suDbHours?: number;
  suDbOtHours?: number;
  sbHours?: number;
  sbOtHours?: number;
  shopWireHours?: number;
};

type Snap = {
  items: SnapItem[];
  overheadPct: number;
  profitPct: number;
  taxPct: number;
  taxExempt: boolean;
  businessPct: number;
  businessTabs: string[];
  printShowParts: boolean;
  printShowNotes: boolean;
  printShowSigs: boolean;
  printValidDays: number;
  termsId: number | null;
};

type ProjectRow = {
  id: number;
  user_id: string;
  status: string;
  bid_state: string | null;
  year: number;
  seq: number;
  number: string;
  estimate_number: string | null;
  name: string | null;
  client: string | null;
  description: string | null;
  overhead_pct: number | null;
  profit_pct: number | null;
  tax_pct: number | null;
  tax_exempt: boolean | null;
  business_pct: number | null;
  business_tabs: unknown;
  print_show_parts: boolean | null;
  print_show_notes: boolean | null;
  print_show_sigs: boolean | null;
  print_valid_days: number | null;
  terms_id: number | null;
  print_logo_id: number | null;
  pm_owner: string | null;
  pm_notes: string | null;
  accred_logo_ids: string | null;
  accred_placement: string | null;
  is_test: boolean | null;
  created_by: string | null;
  crm_account_id: string | null;
};

type RevRow = { id: number; rev: number; status: string; snapshot: string };

type LineRow = {
  user_id: string;
  section: string | null;
  part_number: string | null;
  description: string | null;
  qty: number | null;
  unit: string | null;
  unit_cost: number | null;
  sort_order: number | null;
  part_list_id: number | null;
  line_notes: string | null;
  purchased: boolean | null;
  purchased_at: string | null;
  purchased_by: string | null;
  source_format: string | null;
  estimate_section_id?: number | null;
  price_list?: string | null;
  misc_applies?: boolean | null;
  misc_base?: number | null;
  misc_resolved?: boolean | null;
  eng_hours?: number | null;
  eng_ot_hours?: number | null;
  shop_hours?: number | null;
  su_db_hours?: number | null;
  su_db_ot_hours?: number | null;
  sb_hours?: number | null;
  sb_ot_hours?: number | null;
  shop_wire_hours?: number | null;
};

export type AcceptJob = {
  jobNumber: string;
  estimateNumber: string;
  rev: number;
  name: string;
  client: string;
  industry: string;
  /** Full revision snapshot when one was stored. The reduced snap is the fallback. */
  snapshot: Snap | RevisionSnapshot;
  /** Projects id of the job copy. Field material hangs off this, not the estimate. */
  jobProjectId: number;
};

export type AcceptResult = {
  already: boolean;
  allocated: boolean;
  estimateNumber: string;
  jobNumber: string;
  rev: number;
};

/** Match a saved industry to the picker list. A blank or unknown name stays unselected. */
export function preselectIndustry(saved: string | null | undefined, choices: readonly string[]): string {
  const want = (saved ?? "").trim().toLowerCase();
  if (!want) return "";
  return choices.find((name) => name.trim().toLowerCase() === want) ?? "";
}

function num(v: unknown): number {
  const n = Number(v ?? 0);
  return Number.isFinite(n) ? n : 0;
}

function tabsOf(raw: unknown): string[] {
  if (Array.isArray(raw)) return raw.map(String);
  if (typeof raw === "string" && raw.trim()) {
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (Array.isArray(parsed)) return parsed.map(String);
    } catch {
      /* stored text was not a list */
    }
  }
  return [];
}

function snapFromRow(row: ProjectRow, items: SnapItem[]): Snap {
  return {
    items,
    overheadPct: num(row.overhead_pct),
    profitPct: num(row.profit_pct),
    taxPct: num(row.tax_pct),
    taxExempt: Boolean(row.tax_exempt),
    businessPct: num(row.business_pct),
    businessTabs: tabsOf(row.business_tabs),
    printShowParts: row.print_show_parts !== false,
    printShowNotes: row.print_show_notes !== false,
    printShowSigs: row.print_show_sigs !== false,
    printValidDays: num(row.print_valid_days) || 30,
    termsId: row.terms_id == null ? null : Number(row.terms_id),
  };
}

function parseSnap(raw: string, fallback: Snap): Snap {
  try {
    const parsed = JSON.parse(raw) as Partial<Snap> | null;
    if (!parsed || !Array.isArray(parsed.items)) return fallback;
    return {
      ...fallback,
      ...parsed,
      items: parsed.items.map((item) => ({
        section: String(item.section ?? ""),
        partNumber: String(item.partNumber ?? ""),
        description: String(item.description ?? ""),
        qty: num(item.qty),
        unit: String(item.unit ?? "ea"),
        unitCost: num(item.unitCost),
        partListId: item.partListId == null ? null : Number(item.partListId),
        estimateSectionId: item.estimateSectionId == null ? null : Number(item.estimateSectionId),
        priceList: item.priceList?.trim() ? item.priceList.trim() : null,
        miscApplies: item.miscApplies === true,
        miscBase: item.miscBase != null && Number.isFinite(Number(item.miscBase)) ? Number(item.miscBase) : null,
        ...hoursOf(item as Record<string, unknown>),
      })),
      businessTabs: tabsOf(parsed.businessTabs ?? fallback.businessTabs),
    };
  } catch {
    throw new Error("Revision snapshot is unreadable");
  }
}

const PROJECT_LOCK = `select id, user_id, status, bid_state, year, seq, number, estimate_number, name, client, description,
            overhead_pct, profit_pct, tax_pct, tax_exempt, business_pct, business_tabs,
            print_show_parts, print_show_notes, print_show_sigs, print_valid_days, terms_id,
            print_logo_id, pm_owner, pm_notes, accred_logo_ids, accred_placement,
            is_test, created_by, crm_account_id
       from projects where id = $1 for update`;

const HOUR_SQL = LINE_HOUR_COLUMNS.map((column) => column.sql);

function hoursOf(row: Record<string, unknown>): Partial<Record<LineHourKey, number>> {
  const out: Partial<Record<LineHourKey, number>> = {};
  for (const column of LINE_HOUR_COLUMNS) {
    if (Object.prototype.hasOwnProperty.call(row, column.key) || Object.prototype.hasOwnProperty.call(row, column.sql)) {
      out[column.key] = num(row[column.key] ?? row[column.sql]);
    }
  }
  return out;
}

function lineHours(line: LineRow | SnapItem): number[] {
  const row = line as LineRow & SnapItem;
  return [
    num(row.eng_hours ?? row.engHours),
    num(row.eng_ot_hours ?? row.engOtHours),
    num(row.shop_hours ?? row.shopHours),
    num(row.su_db_hours ?? row.suDbHours),
    num(row.su_db_ot_hours ?? row.suDbOtHours),
    num(row.sb_hours ?? row.sbHours),
    num(row.sb_ot_hours ?? row.sbOtHours),
    num(row.shop_wire_hours ?? row.shopWireHours),
  ];
}

const PROJECT_MONEY = [
  "labor_basis",
  "labor_profit_pct",
  "material_profit_pct",
  "misc_pct",
  "inhouse_method",
  "inhouse_pct",
  "field_method",
  "field_pct",
  "business_mode",
  "business_amount",
  "business_from_sections",
] as const;

async function tableReady(query: AcceptQuery, name: string): Promise<boolean> {
  const rows = await query<{ t: string | null }>(`select to_regclass($1)::text as t`, [`public.${name}`]);
  return Boolean(rows[0]?.t);
}

async function columnSet(query: AcceptQuery, table: string): Promise<Set<string>> {
  const rows = await query<{ column_name: string }>(
    `select column_name from information_schema.columns
      where table_schema = 'public' and table_name = $1`,
    [table],
  );
  return new Set(rows.map((row) => row.column_name));
}

/**
 * The snapshot a normal Publish writes, read from the live estimate.
 * Accept stores this when the estimate has never been published.
 */
export async function draftRevisionSnapshot(
  query: AcceptQuery,
  projectId: number,
): Promise<{ snapshot: RevisionSnapshot; baseline: number; lines: LineRow[] }> {
  const locked = await query<ProjectRow>(
    `select id, user_id, status, bid_state, year, seq, number, estimate_number, name, client, description,
            overhead_pct, profit_pct, tax_pct, tax_exempt, business_pct, business_tabs,
            print_show_parts, print_show_notes, print_show_sigs, print_valid_days, terms_id,
            print_logo_id, pm_owner, pm_notes, accred_logo_ids, accred_placement,
            is_test, created_by, crm_account_id
       from projects where id = $1`,
    [projectId],
  );
  const row = locked[0];
  if (!row) throw new Error("Estimate not found");
  if ((row.status ?? "estimate") === "estimate" && (row.bid_state ?? "draft") === "draft") {
    await refreshDraftLineMisc(query, row.user_id, row.id);
  }
  const projectCols = await columnSet(query, "projects");
  const moneyCols = PROJECT_MONEY.filter((column) => projectCols.has(column));
  const money = moneyCols.length
    ? ((await query<Record<string, unknown>>(`select ${moneyCols.join(", ")} from projects where id = $1`, [projectId]))[0] ?? {})
    : {};
  const lineCols = await columnSet(query, "line_items");
  const hasSection = lineCols.has("estimate_section_id");
  const hasMisc = lineCols.has("misc_applies");
  const hasMiscBase = lineCols.has("misc_base");
  const hasResolved = lineCols.has("misc_resolved");
  const hasHours = lineCols.has("eng_hours");
  const lines = await query<LineRow>(
    `select user_id, section, part_number, description, qty, unit, unit_cost, sort_order,
            part_list_id, line_notes, purchased, purchased_at, purchased_by, source_format, price_list
            ${hasMisc ? ", misc_applies" : ""}
            ${hasMiscBase ? ", misc_base" : ""}
            ${hasResolved ? ", misc_resolved" : ""}
            ${hasSection ? ", estimate_section_id" : ""}
            ${hasHours ? `, ${HOUR_SQL.join(", ")}` : ""}
       from line_items where project_id = $1 order by sort_order, id`,
    [projectId],
  );
  const sections = (await tableReady(query, "estimate_sections"))
    ? await listEstimateSections({ query }, projectId)
    : [];
  const sectionName = new Map(sections.map((section) => [section.id, section.name]));
  const items: LineItem[] = lines.map((line, index) => {
    const sectionId = line.estimate_section_id == null ? null : Number(line.estimate_section_id);
    const miscBase = line.misc_base == null || !Number.isFinite(Number(line.misc_base)) ? null : Number(line.misc_base);
    return {
      id: index + 1,
      projectId,
      section: line.section ?? "",
      partNumber: line.part_number ?? "",
      description: line.description ?? "",
      qty: num(line.qty),
      unit: line.unit || "ea",
      unitCost: num(line.unit_cost),
      sortOrder: num(line.sort_order),
      partListId: line.part_list_id == null ? null : Number(line.part_list_id),
      estimateSectionId: sectionId,
      estimateSectionName: sectionId == null ? null : (sectionName.get(sectionId) ?? null),
      miscApplies: line.misc_applies === true,
      miscBase,
      miscResolved: line.misc_resolved === true,
      engHours: num(line.eng_hours),
      engOtHours: num(line.eng_ot_hours),
      shopHours: num(line.shop_hours),
      suDbHours: num(line.su_db_hours),
      suDbOtHours: num(line.su_db_ot_hours),
      sbHours: num(line.sb_hours),
      sbOtHours: num(line.sb_ot_hours),
      shopWireHours: num(line.shop_wire_hours),
    };
  });
  const pricing = await readShopHourPricing(query, row.user_id, {
    projectId: row.id,
    bidState: row.bid_state,
  });
  const costState = await loadEstimateCostState(query, {
    projectId: row.id,
    shopId: row.user_id,
    status: row.status,
    bidState: row.bid_state,
    hourRates: pricing.rates,
    management: pricing.management,
  });
  const source = {
    items,
    sections,
    overheadPct: num(row.overhead_pct),
    profitPct: num(row.profit_pct),
    taxPct: num(row.tax_pct),
    taxExempt: Boolean(row.tax_exempt),
    businessPct: num(row.business_pct),
    businessTabs: parseBusinessTabs(row.business_tabs),
    printShowParts: Boolean(row.print_show_parts),
    printShowNotes: Boolean(row.print_show_notes),
    printShowSigs: Boolean(row.print_show_sigs),
    printValidDays: Math.max(1, num(row.print_valid_days) || 30),
    termsId: row.terms_id ? Number(row.terms_id) : null,
    hourRates: fullHourRates(pricing.rates),
    hourAdjustments: fullHourAdjustments(pricing.adjustments),
    laborBasis: money.labor_basis === "hours" ? "hours" as const : "percent" as const,
    laborProfitPct: money.labor_profit_pct == null ? null : num(money.labor_profit_pct),
    materialProfitPct: money.material_profit_pct == null ? null : num(money.material_profit_pct),
    miscPct: num(money.misc_pct),
    inhouseMethod: managementMethodOf(money.inhouse_method),
    inhousePct: num(money.inhouse_pct),
    fieldMethod: managementMethodOf(money.field_method),
    fieldPct: num(money.field_pct),
    managementRates: pricing.management,
    businessFromSections: money.business_from_sections === true,
    businessMode: money.business_mode === "fixed" ? "fixed" as const : "rate" as const,
    businessAmount: num(money.business_amount),
    costBlocks: costState.blocks,
  };
  const imageRows = await listProjectSectionImageRows({ query }, projectId);
  const snapshot = revisionSnapshotOf({
    ...source,
    sectionImages: imageRows.map((row) => ({
      sectionId: row.sectionId,
      id: row.id,
      imageId: row.imageId,
      width: row.width,
      height: row.height,
      sortOrder: row.sortOrder,
    })),
  });
  const baseline = computeTotals(source, items, []).baseline;
  return { snapshot, baseline, lines };
}

/** Line copy uses the published snapshot, and keeps a live price list the snapshot does not store. */
function snapFromPublished(row: ProjectRow, body: RevisionSnapshot, lines: LineRow[]): Snap {
  return {
    items: body.items.map((item, index) => ({
      section: item.section,
      partNumber: item.partNumber,
      description: item.description,
      qty: item.qty,
      unit: item.unit,
      unitCost: item.unitCost,
      partListId: item.partListId,
      estimateSectionId: item.estimateSectionId,
      priceList: lines[index]?.price_list?.trim() ? lines[index].price_list.trim() : null,
      miscApplies: item.miscApplies === true,
      miscBase: item.miscBase != null && Number.isFinite(Number(item.miscBase)) ? Number(item.miscBase) : null,
      engHours: num(item.engHours),
      engOtHours: num(item.engOtHours),
      shopHours: num(item.shopHours),
      suDbHours: num(item.suDbHours),
      suDbOtHours: num(item.suDbOtHours),
      sbHours: num(item.sbHours),
      sbOtHours: num(item.sbOtHours),
      shopWireHours: num(item.shopWireHours),
    })),
    overheadPct: body.overheadPct,
    profitPct: body.profitPct,
    taxPct: body.taxPct,
    taxExempt: body.taxExempt,
    businessPct: body.businessPct,
    businessTabs: [...body.businessTabs],
    printShowParts: body.printShowParts,
    printShowNotes: body.printShowNotes,
    printShowSigs: body.printShowSigs,
    printValidDays: body.printValidDays,
    termsId: body.termsId,
  };
}

/** The snapshot the field job keeps. A stored revision wins over the reduced copy. */
function fieldSnapshot(rev: RevRow | null, snap: Snap): Snap | RevisionSnapshot {
  if (rev?.snapshot) {
    const full = parseRevisionSnapshot(rev.snapshot);
    if (full) return full;
  }
  return snap;
}

/** A private copy of the terms sheet so the job and the estimate do not share one document. */
async function duplicateTerms(query: AcceptQuery, termsId: number | null): Promise<number | null> {
  if (termsId == null) return null;
  const ready = await query<{ t: string | null }>(`select to_regclass('public.terms_docs')::text as t`);
  if (!ready[0]?.t) return termsId;
  const copied = await query<{ column_name: string }>(
    `select column_name from information_schema.columns
      where table_schema = 'public' and table_name = 'terms_docs' and column_name = 'copied_from'`,
  );
  if (!copied[0]) return termsId;
  const made = await query<{ id: number }>(
    `insert into terms_docs (user_id, title, body, is_default, copied_from)
     select user_id, title, body, false, id from terms_docs where id = $1
     returning id`,
    [termsId],
  );
  return made[0] ? Number(made[0].id) : termsId;
}

/** The job keeps the estimate's profit choice. A schema without those columns leaves the single percentage. */
async function copyProfitBasis(query: AcceptQuery, sourceId: number, jobId: number): Promise<void> {
  const cols = await query<{ column_name: string }>(
    `select column_name from information_schema.columns
      where table_schema = 'public' and table_name = 'projects' and column_name = 'labor_basis'`,
  );
  if (!cols[0]) return;
  const misc = await query<{ column_name: string }>(
    `select column_name from information_schema.columns
      where table_schema = 'public' and table_name = 'projects' and column_name = 'misc_pct'`,
  );
  const miscSet = misc[0] ? ", misc_pct = src.misc_pct" : "";
  await query(
    `update projects job
        set labor_basis = src.labor_basis,
            labor_profit_pct = src.labor_profit_pct,
            material_profit_pct = src.material_profit_pct${miscSet}
       from projects src
      where job.id = $1 and src.id = $2`,
    [jobId, sourceId],
  );
}

async function copyBidOntoJob(query: AcceptQuery, sourceId: number, jobId: number, userId: string, snap: Snap): Promise<void> {
  const sectionsReady = await query<{ t: string | null }>(`select to_regclass('public.estimate_sections')::text as t`);
  const sectionIds = sectionsReady[0]?.t
    ? await copyEstimateSections(query, sourceId, jobId)
    : new Map<number, number>();
  const listsReady = await query<{ t: string | null }>(`select to_regclass('public.part_lists')::text as t`);
  const listIds = new Map<number, number>();
  if (listsReady[0]?.t) {
    const lists = await query<{ id: number; user_id: string; name: string; sort_order: number; created_by: string }>(
      `select id, user_id, name, sort_order, created_by from part_lists where project_id = $1 order by id`,
      [sourceId],
    );
    for (const list of lists) {
      const next = await query<{ id: number }>(
        `insert into part_lists (user_id, project_id, name, sort_order, created_by)
         values ($1, $2, $3, $4, $5) returning id`,
        [list.user_id, jobId, list.name, list.sort_order, list.created_by],
      );
      if (next[0]) listIds.set(Number(list.id), Number(next[0].id));
    }
  }
  const lineCols = await query<{ column_name: string }>(
    `select column_name from information_schema.columns
      where table_schema = 'public' and table_name = 'line_items'
        and column_name in ('estimate_section_id', 'misc_applies', 'misc_base', 'misc_resolved', 'eng_hours')`,
  );
  const hasSection = lineCols.some((col) => col.column_name === "estimate_section_id");
  const hasMisc = lineCols.some((col) => col.column_name === "misc_applies");
  const hasMiscBase = lineCols.some((col) => col.column_name === "misc_base");
  const hasResolved = lineCols.some((col) => col.column_name === "misc_resolved");
  const hasHours = lineCols.some((col) => col.column_name === "eng_hours");
  const hourSql = hasHours ? `, ${HOUR_SQL.join(", ")}` : "";
  const lines = await query<LineRow>(
    `select user_id, section, part_number, description, qty, unit, unit_cost, sort_order,
            part_list_id, line_notes, purchased, purchased_at, purchased_by, source_format, price_list
            ${hasMisc ? ", misc_applies" : ""}
            ${hasMiscBase ? ", misc_base" : ""}
            ${hasResolved ? ", misc_resolved" : ""}
            ${hasSection ? ", estimate_section_id" : ""}
            ${hourSql}
       from line_items where project_id = $1 order by sort_order, id`,
    [sourceId],
  );
  async function insertLine(columns: string[], values: unknown[]) {
    await query(
      `insert into line_items (${columns.join(", ")}) values (${values.map((_, index) => `$${index + 1}`).join(", ")})`,
      values,
    );
  }
  function withHoursAndMisc(
    columns: string[],
    values: unknown[],
    hours: number[],
    misc: boolean,
    miscBase: number | null,
    resolved: boolean,
  ) {
    if (hasHours) {
      columns.push(...HOUR_SQL);
      values.push(...hours);
    }
    if (hasMisc) {
      columns.push("misc_applies");
      values.push(misc);
    }
    if (hasMiscBase) {
      columns.push("misc_base");
      values.push(miscBase);
    }
    if (hasResolved) {
      columns.push("misc_resolved");
      values.push(resolved);
    }
  }
  const copiedFromLists: SourceLine[] = [];
  for (const line of lines) {
    if (line.part_list_id == null) continue;
    copiedFromLists.push({
      partListId: Number(line.part_list_id),
      partNumber: line.part_number ?? "",
      description: line.description ?? "",
      qty: num(line.qty),
      unit: line.unit || "ea",
      unitCost: num(line.unit_cost),
    });
    const partListId = listIds.get(Number(line.part_list_id)) ?? Number(line.part_list_id);
    const sectionId = line.estimate_section_id == null ? null : (sectionIds.get(Number(line.estimate_section_id)) ?? null);
    const columns = [
      "user_id", "project_id", "section", "part_number", "description", "qty", "unit", "unit_cost", "sort_order",
      "part_list_id", "line_notes", "purchased", "purchased_at", "purchased_by", "source_format", "price_list",
    ];
    const values: unknown[] = [
      line.user_id || userId, jobId, line.section ?? "", line.part_number ?? "", line.description ?? "",
      num(line.qty), line.unit || "ea", num(line.unit_cost), num(line.sort_order), partListId,
      line.line_notes ?? "", Boolean(line.purchased), line.purchased_at, line.purchased_by, line.source_format,
      line.price_list ?? null,
    ];
    if (sectionsReady[0]?.t) {
      columns.push("estimate_section_id");
      values.push(sectionId);
    }
    withHoursAndMisc(
      columns,
      values,
      lineHours(line),
      line.misc_applies === true,
      line.misc_base == null ? null : Number(line.misc_base),
      line.misc_resolved === true,
    );
    await insertLine(columns, values);
  }
  const baseItems = snap.items.filter((item) => item.partListId == null);
  for (let i = 0; i < baseItems.length; i += 1) {
    const item = baseItems[i];
    if (repeatedSourceCopy(copiedFromLists, {
      partListId: null,
      partNumber: item.partNumber,
      description: item.description,
      qty: item.qty,
      unit: item.unit,
      unitCost: item.unitCost,
    })) continue;
    const sectionId = item.estimateSectionId == null ? null : (sectionIds.get(Number(item.estimateSectionId)) ?? null);
    const columns = [
      "user_id", "project_id", "section", "part_number", "description", "qty", "unit", "unit_cost", "sort_order", "price_list",
    ];
    const values: unknown[] = [
      userId, jobId, item.section, item.partNumber, item.description, item.qty, item.unit, item.unitCost, i + 1, item.priceList ?? null,
    ];
    if (sectionsReady[0]?.t) {
      columns.push("estimate_section_id");
      values.push(sectionId);
    }
    withHoursAndMisc(
      columns,
      values,
      lineHours(item),
      item.miscApplies === true,
      item.miscBase == null ? null : Number(item.miscBase),
      item.miscResolved === true,
    );
    await insertLine(columns, values);
  }
  const filesReady = await query<{ t: string | null }>(`select to_regclass('public.attachments')::text as t`);
  if (filesReady[0]?.t) {
    await query(
      `insert into attachments (
         user_id, project_id, filename, content_type, size, is_text, data, storage_key, volume_id, volume_key, file_sha256
       )
       select user_id, $2, filename, content_type, size, is_text, data, storage_key, volume_id, volume_key, file_sha256
         from attachments where project_id = $1`,
      [sourceId, jobId],
    );
  }
  const shelfReady = await query<{ t: string | null }>(`select to_regclass('public.shop_files')::text as t`);
  if (shelfReady[0]?.t) {
    await query(
      `insert into shop_files (
         user_id, filename, content_type, size, data, doc_class, rev, status,
         pocket_id, project_id, created_by, shop_id, host_id, sha256, volume_id, volume_shop
       )
       select user_id, filename, content_type, size, data, doc_class, rev, status,
              pocket_id, $2, created_by, shop_id, host_id, sha256, volume_id, volume_shop
         from shop_files where project_id = $1`,
      [sourceId, jobId],
    );
  }
  await copyProjectSchedule(query, sourceId, jobId, sectionIds);
  await copyCostBlocks(query, sourceId, jobId, true);
}

/**
 * Accept one estimate. `query` is the open transaction. `allocate` runs only
 * when this estimate does not already have a job. `openJob` runs on that same
 * transaction. The estimate row keeps its number.
 */
export async function acceptInside(
  query: AcceptQuery,
  input: {
    projectId: number;
    shopId: string;
    userId: string;
    actorUserId: string;
    revisionId?: number | null;
    industry?: string | null;
    allocate: () => Promise<{ seq: number; number: string }>;
    assertAcceptable?: (revisionId: number) => Promise<void>;
    openJob: (job: AcceptJob) => Promise<string>;
  },
): Promise<AcceptResult> {
  const locked = await query<ProjectRow>(PROJECT_LOCK, [input.projectId]);
  const row = locked[0];
  if (!row) throw new Error("Estimate not found");
  const industry = (input.industry || "General").trim() || "General";

  async function finish(job: {
    already: boolean;
    allocated: boolean;
    estimateNumber: string;
    jobNumber: string;
    rev: number;
    name: string;
    client: string;
    snapshot: Snap | RevisionSnapshot;
    jobProjectId: number;
    copyMaterials?: boolean;
  }): Promise<AcceptResult> {
    const fieldNumber = await input.openJob({
      jobNumber: job.jobNumber,
      estimateNumber: job.estimateNumber,
      rev: job.rev,
      name: job.name,
      client: job.client,
      industry,
      snapshot: job.snapshot,
      jobProjectId: job.jobProjectId,
    });
    if (job.copyMaterials) {
      await copyPurchasableMaterials(query, job.jobProjectId, fieldNumber || job.jobNumber, input.actorUserId);
    }
    return {
      already: job.already,
      allocated: job.allocated,
      estimateNumber: job.estimateNumber,
      jobNumber: fieldNumber || job.jobNumber,
      rev: job.rev,
    };
  }

  if (row.status !== "estimate") {
    const rev = await loadRevision(query, input.projectId, input.revisionId);
    const snap = rev?.snapshot ? parseSnap(rev.snapshot, snapFromRow(row, [])) : snapFromRow(row, []);
    return finish({
      already: true,
      allocated: false,
      estimateNumber: row.estimate_number || row.number,
      jobNumber: row.number,
      rev: Number(rev?.rev) || 0,
      name: row.name ?? "",
      client: row.client ?? "",
      snapshot: snap,
      jobProjectId: row.id,
    });
  }

  const existing = await query<{ id: number; number: string; estimate_number: string | null }>(
    `select id, number, estimate_number from projects where source_estimate_id = $1 order by id limit 1`,
    [row.id],
  );
  if (existing[0] || row.bid_state === "accepted") {
    if (!existing[0]) throw new Error("This estimate was accepted. The job copy is missing.");
    const rev = await loadRevision(query, input.projectId, input.revisionId);
    const snap = rev?.snapshot ? parseSnap(rev.snapshot, snapFromRow(row, [])) : snapFromRow(row, []);
    return finish({
      already: true,
      allocated: false,
      estimateNumber: row.number,
      jobNumber: existing[0].number,
      rev: Number(rev?.rev) || 0,
      name: row.name ?? "",
      client: row.client ?? "",
      snapshot: snap,
      jobProjectId: Number(existing[0].id),
    });
  }

  let rev = await loadRevision(query, input.projectId, input.revisionId);
  let snap = snapFromRow(row, []);
  if (!rev) {
    const live = await draftRevisionSnapshot(query, row.id);
    const body = JSON.stringify(live.snapshot);
    const drift = snapshotBaselineDrift(JSON.parse(body) as RevisionSnapshot, live.baseline);
    if (drift) throw new Error(drift);
    snap = snapFromPublished(row, live.snapshot, live.lines);
    const made = await query<RevRow>(
      `insert into estimate_revisions (
         user_id, project_id, rev, status, notes, baseline, snapshot, published_by
       )
       select $1, $2, coalesce(max(rev), 0) + 1, 'published', 'PO received', $5, $3, $4
         from estimate_revisions where project_id = $2
       returning id, rev, status, snapshot`,
      [input.userId, input.projectId, body, input.actorUserId, live.baseline],
    );
    rev = made[0];
    if (!rev) throw new Error("Could not publish just now. Try again.");
  } else if (rev.snapshot) {
    snap = parseSnap(rev.snapshot, snapFromRow(row, []));
  }
  await freezeEstimateCostRates(query, {
    projectId: row.id,
    shopId: row.user_id,
    bidState: row.bid_state,
  });
  if (input.assertAcceptable) await input.assertAcceptable(Number(rev.id));
  if (pricedSnapshotCount(snap.items) === 0) throw new Error(NO_PRICED_LINES);

  const termsId = snap.termsId ?? (row.terms_id == null ? null : Number(row.terms_id));
  const estimateTerms = await duplicateTerms(query, termsId);
  const jobTerms = await duplicateTerms(query, termsId);
  if (estimateTerms != null && estimateTerms !== termsId) {
    if (row.bid_state === "published") {
      await query(`update projects set bid_state = 'draft' where id = $1 and bid_state = 'published'`, [row.id]);
    }
    await query(`update projects set terms_id = $2 where id = $1`, [row.id, estimateTerms]);
  }

  const jobsReady = await query<{ t: string | null }>(`select to_regclass('public.field_jobs')::text as t`);
  let jobId = 0;
  let jobNumber = "";
  for (let attempt = 0; attempt < 8 && !jobId; attempt += 1) {
    const taken = await input.allocate();
    const clash = await query<{ id: number }>(
      `select id from projects where user_id = $1 and (number = $2 or estimate_number = $2) limit 1`,
      [row.user_id, taken.number],
    );
    if (clash[0]) continue;
    if (jobsReady[0]?.t) {
      const used = await query<{ id: number }>(
        `select id from field_jobs
          where number = $2
            and coalesce(nullif(btrim(shop_id), ''), user_id) = $1
          limit 1`,
        [input.shopId, taken.number],
      );
      if (used[0]) continue;
    }
    const made = await query<{ id: number }>(
      `insert into projects (
         user_id, year, seq, number, estimate_number, name, client, description,
         overhead_pct, profit_pct, tax_pct, tax_exempt, business_pct, business_tabs,
         print_show_parts, print_show_notes, print_show_sigs, print_valid_days,
         terms_id, print_logo_id, pm_owner, pm_notes, accred_logo_ids, accred_placement,
         is_test, created_by, crm_account_id, status, bid_state, source_estimate_id
       ) values (
         $1, $2, $3, $4, $5, $6, $7, $8,
         $9, $10, $11, $12, $13, $14,
         $15, $16, $17, $18,
         $19, $20, $21, $22, $23, $24,
         $25, $26, $27, 'won', 'draft', $28
       )
       on conflict (user_id, number) do nothing
       returning id`,
      [
        row.user_id,
        row.year,
        taken.seq,
        taken.number,
        row.number,
        row.name ?? "",
        row.client ?? "",
        row.description ?? "",
        snap.overheadPct,
        snap.profitPct,
        snap.taxPct,
        snap.taxExempt,
        snap.businessPct,
        JSON.stringify(snap.businessTabs),
        snap.printShowParts,
        snap.printShowNotes,
        snap.printShowSigs,
        snap.printValidDays,
        jobTerms,
        row.print_logo_id,
        row.pm_owner ?? "",
        row.pm_notes ?? "",
        row.accred_logo_ids,
        row.accred_placement,
        Boolean(row.is_test),
        row.created_by,
        row.crm_account_id,
        row.id,
      ],
    );
    if (made[0]) {
      jobId = Number(made[0].id);
      jobNumber = taken.number;
    }
  }
  if (!jobId) throw new Error("Could not take the next job number.");

  await copyProfitBasis(query, row.id, jobId);
  await copyManagementSettings(query, row.id, jobId);
  await copyBidOntoJob(query, row.id, jobId, input.userId, snap);
  if (rev.id) {
    await query(
      `update estimate_revisions set status = 'purchased' where id = $1 and project_id = $2 and status = 'published'`,
      [rev.id, input.projectId],
    );
  }
  const pricing = await readShopHourPricing(query, row.user_id, {
    projectId: row.id,
    bidState: row.bid_state,
  });
  await holdEstimateHourRates(
    query,
    row.id,
    pricing.rates,
    hourRatesAreFrozen(row.bid_state) ? "fill" : "replace",
    pricing.management,
  );
  await query(`update projects set bid_state = 'accepted' where id = $1`, [row.id]);

  return finish({
    already: false,
    allocated: true,
    estimateNumber: row.number,
    jobNumber,
    rev: Number(rev.rev) || 0,
    name: row.name ?? "",
    client: row.client ?? "",
    snapshot: fieldSnapshot(rev, snap),
    jobProjectId: jobId,
    copyMaterials: true,
  });
}

/** One draft job-material row per estimate line, grouped by the estimate section. */
export async function copyPurchasableMaterials(
  query: AcceptQuery,
  projectId: number,
  fieldJobNumber: string,
  actorUserId: string,
): Promise<number> {
  const ready = await query<{ t: string | null }>(`select to_regclass('public.job_materials')::text as t`);
  if (!ready[0]?.t) return 0;
  const codesReady = await query<{ t: string | null }>(`select to_regclass('public.job_cost_codes')::text as t`);
  if (!codesReady[0]?.t) return 0;
  const jobs = await query<{ id: number }>(
    `select id from field_jobs
      where source_project_id = $1 or number = $2
      order by (source_project_id = $1) desc nulls last, id desc
      limit 1`,
    [projectId, fieldJobNumber],
  );
  const fieldJobId = Number(jobs[0]?.id ?? 0);
  if (!fieldJobId) return 0;
  let code = (await query<{ id: number; code: string }>(
    `select id, code from job_cost_codes
      where field_job_id = $1 and active and not coalesce(is_default, false)
      order by sort_order, id limit 1`,
    [fieldJobId],
  ))[0];
  if (!code) {
    const made = await query<{ id: number; code: string }>(
      `insert into job_cost_codes (field_job_id, code, description, is_default, created_by)
       values ($1, 'EST', 'From the estimate', false, $2)
       returning id, code`,
      [fieldJobId, actorUserId],
    );
    code = made[0];
  }
  if (!code) return 0;
  const sectionsReady = await query<{ t: string | null }>(`select to_regclass('public.estimate_sections')::text as t`);
  const lines = await query<{
    part_number: string | null;
    description: string | null;
    qty: number | null;
    unit: string | null;
    unit_cost: number | null;
    section: string | null;
  }>(
    sectionsReady[0]?.t
      ? `select li.part_number, li.description, li.qty, li.unit, li.unit_cost,
                coalesce(nullif(btrim(s.name), ''), li.section, '') as section
           from line_items li
           left join estimate_sections s on s.id = li.estimate_section_id
          where li.project_id = $1
          order by li.sort_order, li.id`
      : `select part_number, description, qty, unit, unit_cost, section
           from line_items where project_id = $1 order by sort_order, id`,
    [projectId],
  );
  let n = 0;
  for (const line of lines) {
    const description = (line.description || "").trim().slice(0, 300);
    const qty = Number(line.qty) || 0;
    if (!description || !(qty > 0)) continue;
    await query(
      `insert into job_materials (
         field_job_id, part_number, description, unit, qty, unit_cost, cost_code_id, cost_code, created_by, section
       ) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [
        fieldJobId,
        (line.part_number || "").trim().slice(0, 80),
        description,
        (line.unit || "ea").trim().slice(0, 20) || "ea",
        qty,
        Number(line.unit_cost) || 0,
        code.id,
        code.code,
        actorUserId,
        (line.section || "").trim().slice(0, 80),
      ],
    );
    n += 1;
  }
  return n;
}

async function loadRevision(query: AcceptQuery, projectId: number, revisionId?: number | null): Promise<RevRow | null> {
  if (revisionId) {
    const rows = await query<RevRow>(
      `select id, rev, status, snapshot from estimate_revisions where id = $1 and project_id = $2 limit 1`,
      [revisionId, projectId],
    );
    if (!rows[0]) throw new Error("Revision not found");
    return rows[0];
  }
  const rows = await query<RevRow>(
    `select id, rev, status, snapshot from estimate_revisions
      where project_id = $1
      order by case when status = 'purchased' then 0 when status = 'published' then 1 else 2 end, rev desc
      limit 1`,
    [projectId],
  );
  return rows[0] ?? null;
}
