/**
 * Load catalog hour buckets for a picker row, an addLine, or the backfill.
 * The read is part_hours, or price_list_row_hours when the line names a list
 * that has those rows. It does not write.
 */
export type HourQuery = <T = Record<string, unknown>>(text: string, params?: unknown[]) => Promise<T[]>;

import {
  backfillStoredHours,
  composeCatalogHours,
  emptyLineHours,
  lineHourMoney,
  namedPriceList,
  savedHours,
  type HourTypeAmount,
  type LineHours,
} from "./catalog-line-hours.ts";
import { resolveDraftHourRates } from "./hour-labor-core.ts";
import { ENG_HOURS_SELECT } from "./member-cost.ts";
import {
  ZERO_HOUR_ADJUSTMENTS,
  ZERO_HOUR_RATES,
  hourRatesFromRows,
  type HourAdjustments,
  type HourRates,
} from "./parts-labor.ts";

const ADJUST_KEY: Record<string, keyof HourAdjustments> = {
  eng: "eng",
  eng_ot: "engOt",
  shop: "shop",
  su_db: "field",
  su_db_ot: "suDbOt",
  sb: "sb",
  sb_ot: "sbOt",
  shop_wire: "wire",
};

/**
 * Rates for a draft line total. Live Labor links win. EN, SH, and SU/DB keep
 * the estimating rate until they are linked. A missing table is $0.
 * Submitted and accepted estimates are not priced here.
 */
export async function previewLineRates(q: HourQuery, shopId: string): Promise<{ rates: HourRates; adjustments: HourAdjustments }> {
  const adjustments: HourAdjustments = { ...ZERO_HOUR_ADJUSTMENTS };
  const rates: HourRates = { ...ZERO_HOUR_RATES };
  if (!shopId.trim()) return { rates, adjustments };
  const tables = await q<{ estimating: string | null; hours: string | null; links: string | null; items: string | null }>(
    `select to_regclass('public.estimating_rates')::text as estimating,
            to_regclass('public.hour_types')::text as hours,
            to_regclass('public.hour_labor_links')::text as links,
            to_regclass('public.tab_items')::text as items`,
  );
  const present = tables[0];
  let estimating: HourRates = { ...ZERO_HOUR_RATES };
  if (present?.estimating) {
    const rows = await q<{ label: string; kind: string; value: string; effective_date: string | null; sort_order: number }>(
      `select label, kind, value::text as value, effective_date::text as effective_date, sort_order
         from estimating_rates where shop_id = $1`,
      [shopId],
    );
    estimating = hourRatesFromRows(
      rows.map((row) => ({
        label: row.label,
        kind: row.kind,
        value: Number(row.value),
        effectiveDate: row.effective_date,
        sortOrder: Number(row.sort_order) || 0,
      })),
    );
  }
  let resolved = estimating;
  if (present?.links && present?.items) {
    const links = await q<{ hour_code: string; tab_item_id: number | null }>(
      `select hour_code, tab_item_id from hour_labor_links where shop_id = $1`,
      [shopId],
    );
    const items = await q<{ id: number; section: string; unit_cost: number; active: boolean }>(
      `select id, section, unit_cost, active
         from tab_items
        where user_id = $1
          and (
            section = 'Labor'
            or id in (select tab_item_id from hour_labor_links where shop_id = $1 and tab_item_id is not null)
          )`,
      [shopId],
    );
    resolved = resolveDraftHourRates({
      links: links.map((row) => ({
        code: row.hour_code,
        tabItemId: row.tab_item_id == null ? null : Number(row.tab_item_id),
      })),
      items: items.map((row) => ({
        id: Number(row.id),
        section: row.section,
        unitCost: Number(row.unit_cost),
        active: row.active !== false,
      })),
      estimating,
    }).rates;
  }
  if (present?.hours) {
    const rows = await q<{ code: string; adjustment_pct: number }>(
      `select code, adjustment_pct from hour_types where company_id = $1`,
      [shopId],
    );
    for (const row of rows) {
      const key = ADJUST_KEY[String(row.code ?? "").trim().toLowerCase()];
      if (!key) continue;
      const pct = Number(row.adjustment_pct);
      adjustments[key] = Number.isFinite(pct) ? pct : 0;
    }
  }
  return { rates: resolved, adjustments };
}

export type CatalogHourPart = {
  id: number;
  partNumber: string;
  laborHours: number;
  engHours: number;
  priceList?: string | null;
};

export type LineRateLookup = (row: {
  shopId: string;
  projectId: number;
  bidState: string | null;
}) => Promise<{ rates: HourRates; adjustments: HourAdjustments }>;

export type BackfillPlan = {
  id: number;
  projectId: number;
  project: string;
  partNumber: string;
  before: LineHours;
  after: LineHours;
  totalBefore: number;
  totalAfter: number;
};

type PartPick = { id: number; partNumber: string; laborHours: number; engHours: number };

type ListHourRow = HourTypeAmount & {
  catalog: string;
  partNumber: string;
  rowId: number;
  listId: number;
  appliedAt: string;
};

function partKey(partNumber: string): string {
  return partNumber.trim().toLowerCase();
}

function listKey(catalog: string, partNumber: string): string {
  return `${catalog}\n${partKey(partNumber)}`;
}

async function partHourRows(q: HourQuery, shopId: string, partIds: number[]): Promise<Map<number, HourTypeAmount[]>> {
  const grouped = new Map<number, HourTypeAmount[]>();
  if (!partIds.length) return grouped;
  const rows = await q<{ part_id: number; code: string; source_column: string; hours: number | null }>(
    `select ph.part_id, ht.code, ht.source_column, ph.hours
     from part_hours ph
     join hour_types ht on ht.id = ph.hour_type_id
     where ph.part_id = any($1::int[])
       and (ph.company_id = $2 or ht.company_id = $2)`,
    [partIds, shopId],
  );
  for (const row of rows) {
    const id = Number(row.part_id);
    const list = grouped.get(id) ?? [];
    list.push({ code: row.code ?? "", sourceColumn: row.source_column ?? "", hours: row.hours });
    grouped.set(id, list);
  }
  return grouped;
}

function winningListHours(rows: readonly ListHourRow[]): Map<string, HourTypeAmount[]> {
  const best = new Map<string, { stamp: string; rowId: number; listId: number }>();
  for (const row of rows) {
    const key = listKey(row.catalog, row.partNumber);
    const stamp = `${row.appliedAt}|${String(row.listId).padStart(12, "0")}|${String(row.rowId).padStart(12, "0")}`;
    const current = best.get(key);
    if (!current || stamp > current.stamp) best.set(key, { stamp, rowId: row.rowId, listId: row.listId });
  }
  const grouped = new Map<string, HourTypeAmount[]>();
  for (const row of rows) {
    const key = listKey(row.catalog, row.partNumber);
    const winner = best.get(key);
    if (!winner || winner.rowId !== row.rowId || winner.listId !== row.listId) continue;
    if (row.hours == null || !Number.isFinite(Number(row.hours))) continue;
    const list = grouped.get(key) ?? [];
    list.push({ code: row.code, sourceColumn: row.sourceColumn, hours: row.hours });
    grouped.set(key, list);
  }
  return grouped;
}

async function listHourRows(
  q: HourQuery,
  shopId: string,
  catalogs: string[],
  partNumbers: string[],
): Promise<Map<string, HourTypeAmount[]>> {
  if (!catalogs.length || !partNumbers.length) return new Map();
  const rows = await q<{
    catalog: string;
    part_number: string;
    row_id: number;
    list_id: number;
    applied_at: string | null;
    code: string;
    source_column: string;
    hours: number | null;
  }>(
    `select l.catalog, r.part_number, r.id as row_id, l.id as list_id,
            coalesce(l.applied_at::text, '') as applied_at,
            ht.code, ht.source_column, h.hours
     from price_lists l
     join price_list_rows r on r.list_id = l.id
     join price_list_row_hours h on h.row_id = r.id
     join hour_types ht on ht.id = h.hour_type_id
     where l.shop_id = $1
       and l.status = 'applied'
       and l.catalog = any($2::text[])
       and lower(btrim(r.part_number)) = any($3::text[])`,
    [shopId, catalogs, partNumbers.map(partKey)],
  );
  return winningListHours(
    rows.map((row) => ({
      catalog: row.catalog,
      partNumber: row.part_number,
      rowId: Number(row.row_id),
      listId: Number(row.list_id),
      appliedAt: row.applied_at ?? "",
      code: row.code ?? "",
      sourceColumn: row.source_column ?? "",
      hours: row.hours,
    })),
  );
}

/** One hour set per input row, in the same order. */
export async function catalogHoursForParts(
  q: HourQuery,
  shopId: string,
  parts: readonly CatalogHourPart[],
  options: { shopFromLabor: boolean },
): Promise<LineHours[]> {
  if (!parts.length) return [];
  const ids = [...new Set(parts.map((part) => part.id).filter((id) => id > 0))];
  const stored = await partHourRows(q, shopId, ids);
  const catalogs = [...new Set(parts.map((part) => namedPriceList(part.priceList)).filter((name): name is string => name != null))];
  const numbers = [...new Set(parts.map((part) => partKey(part.partNumber)).filter(Boolean))];
  const listed = await listHourRows(q, shopId, catalogs, numbers);
  return parts.map((part) => {
    const listName = namedPriceList(part.priceList);
    const listRows = listName ? listed.get(listKey(listName, part.partNumber)) ?? null : null;
    return composeCatalogHours({
      partRows: stored.get(part.id) ?? [],
      laborHours: part.laborHours,
      engSelect: part.engHours,
      listRows,
      shopFromLabor: options.shopFromLabor,
    });
  });
}

const CANDIDATE_SQL = `
select li.id,
       li.project_id,
       p.number as project,
       p.user_id as shop_id,
       p.bid_state,
       btrim(li.part_number) as part_number,
       li.price_list,
       li.qty,
       li.unit_cost,
       li.eng_hours, li.eng_ot_hours, li.shop_hours, li.su_db_hours,
       li.su_db_ot_hours, li.sb_hours, li.sb_ot_hours, li.shop_wire_hours
from line_items li
join projects p on p.id = li.project_id and p.user_id = li.user_id
where p.status = 'estimate'
  and coalesce(nullif(btrim(p.bid_state), ''), 'draft') = 'draft'
  and coalesce(li.purchased, false) = false
  and btrim(coalesce(li.part_number, '')) <> ''
order by p.number, li.id
`;

type Candidate = {
  id: number;
  project_id: number;
  project: string;
  shop_id: string;
  bid_state: string | null;
  part_number: string;
  price_list: string | null;
  qty: number;
  unit_cost: number;
  eng_hours: number;
  eng_ot_hours: number;
  shop_hours: number;
  su_db_hours: number;
  su_db_ot_hours: number;
  sb_hours: number;
  sb_ot_hours: number;
  shop_wire_hours: number;
};

function storedHours(row: Candidate): LineHours {
  return {
    engHours: savedHours(row.eng_hours),
    engOtHours: savedHours(row.eng_ot_hours),
    shopHours: savedHours(row.shop_hours),
    suDbHours: savedHours(row.su_db_hours),
    suDbOtHours: savedHours(row.su_db_ot_hours),
    sbHours: savedHours(row.sb_hours),
    sbOtHours: savedHours(row.sb_ot_hours),
    shopWireHours: savedHours(row.shop_wire_hours),
  };
}

async function partsByNumber(q: HourQuery, shopId: string, partNumbers: string[]): Promise<Map<string, PartPick>> {
  const found = new Map<string, PartPick>();
  if (!partNumbers.length) return found;
  const rows = await q<{ id: number; part_number: string; labor_hours: number; eng_hours: number }>(
    `select distinct on (lower(btrim(parts.part_number)))
       parts.id,
       btrim(parts.part_number) as part_number,
       coalesce(parts.labor_hours, 0) as labor_hours,
       ${ENG_HOURS_SELECT} as eng_hours
     from parts
     where parts.user_id = $1
       and lower(btrim(parts.part_number)) = any($2::text[])
     order by lower(btrim(parts.part_number)),
       (
         select count(*) from assembly_members m
         where m.user_id = parts.user_id and m.assembly_id = parts.id
       ) desc,
       parts.id`,
    [shopId, partNumbers],
  );
  for (const row of rows) {
    found.set(partKey(row.part_number), {
      id: Number(row.id),
      partNumber: row.part_number,
      laborHours: Number(row.labor_hours) || 0,
      engHours: Number(row.eng_hours) || 0,
    });
  }
  return found;
}

/**
 * Draft estimate lines whose stored hours are short of the catalog.
 * Purchased lines, jobs, won copies, and submitted or accepted revisions
 * are not selected. Snapshot JSON is not read.
 */
export async function planLineHourBackfill(q: HourQuery, ratesFor?: LineRateLookup): Promise<BackfillPlan[]> {
  const candidates = await q<Candidate>(CANDIDATE_SQL);
  const byShop = new Map<string, Candidate[]>();
  for (const row of candidates) {
    const shopId = String(row.shop_id ?? "");
    const list = byShop.get(shopId) ?? [];
    list.push(row);
    byShop.set(shopId, list);
  }
  const plans: BackfillPlan[] = [];
  const rateCache = new Map<string, { rates: HourRates; adjustments: HourAdjustments }>();
  for (const [shopId, rows] of byShop) {
    const numbers = [...new Set(rows.map((row) => partKey(row.part_number)).filter(Boolean))];
    const parts = await partsByNumber(q, shopId, numbers);
    const inputs: CatalogHourPart[] = [];
    const matched: Candidate[] = [];
    for (const row of rows) {
      const part = parts.get(partKey(row.part_number));
      if (!part) continue;
      matched.push(row);
      inputs.push({
        id: part.id,
        partNumber: part.partNumber,
        laborHours: part.laborHours,
        engHours: part.engHours,
        priceList: row.price_list,
      });
    }
    const catalogs = await catalogHoursForParts(q, shopId, inputs, { shopFromLabor: false });
    for (let i = 0; i < matched.length; i += 1) {
      const row = matched[i]!;
      const before = storedHours(row);
      const after = backfillStoredHours(before, catalogs[i] ?? emptyLineHours());
      if (!after) continue;
      const cacheKey = `${shopId}:${row.project_id}`;
      let pricing = rateCache.get(cacheKey);
      if (!pricing) {
        pricing = ratesFor
          ? await ratesFor({ shopId, projectId: Number(row.project_id), bidState: row.bid_state })
          : { rates: { ...ZERO_HOUR_RATES }, adjustments: { ...ZERO_HOUR_ADJUSTMENTS } };
        rateCache.set(cacheKey, pricing);
      }
      const qty = Number(row.qty) || 0;
      const unitCost = Number(row.unit_cost) || 0;
      plans.push({
        id: Number(row.id),
        projectId: Number(row.project_id),
        project: row.project,
        partNumber: row.part_number,
        before,
        after,
        totalBefore: lineHourMoney(qty, unitCost, before, pricing.rates, pricing.adjustments),
        totalAfter: lineHourMoney(qty, unitCost, after, pricing.rates, pricing.adjustments),
      });
    }
  }
  return plans;
}

/** Write previewed lines that are still draft and unpurchased. Returns how many changed. */
export async function applyLineHourPlans(q: HourQuery, plans: readonly BackfillPlan[]): Promise<number> {
  let written = 0;
  for (const plan of plans) {
    const rows = await q<{ id: number }>(
      `update line_items li
       set eng_hours = $2,
           eng_ot_hours = $3,
           shop_hours = $4,
           su_db_hours = $5,
           su_db_ot_hours = $6,
           sb_hours = $7,
           sb_ot_hours = $8,
           shop_wire_hours = $9
       from projects p
       where li.id = $1
         and p.id = li.project_id
         and p.user_id = li.user_id
         and p.status = 'estimate'
         and coalesce(nullif(btrim(p.bid_state), ''), 'draft') = 'draft'
         and coalesce(li.purchased, false) = false
       returning li.id`,
      [
        plan.id,
        plan.after.engHours,
        plan.after.engOtHours,
        plan.after.shopHours,
        plan.after.suDbHours,
        plan.after.suDbOtHours,
        plan.after.sbHours,
        plan.after.sbOtHours,
        plan.after.shopWireHours,
      ],
    );
    if (rows.length) written += 1;
  }
  return written;
}

function bucketText(before: LineHours, after: LineHours): string {
  const bits = [
    ["EN", before.engHours, after.engHours],
    ["EN OT", before.engOtHours, after.engOtHours],
    ["SH", before.shopHours, after.shopHours],
    ["SU/DB", before.suDbHours, after.suDbHours],
    ["SU/DB OT", before.suDbOtHours, after.suDbOtHours],
    ["SB", before.sbHours, after.sbHours],
    ["SB OT", before.sbOtHours, after.sbOtHours],
    ["WIRE", before.shopWireHours, after.shopWireHours],
  ] as const;
  return bits.map(([label, from, to]) => `${label} ${from} -> ${to}`).join(", ");
}

export function formatBackfillPreview(plans: readonly BackfillPlan[], apply: boolean): string {
  const rule = "Draft estimate lines only. Purchased lines, jobs, won copies, and submitted or accepted revisions are left alone. Snapshots are not read.";
  if (!plans.length) {
    return apply
      ? `${rule}\nNo draft estimate lines to update.`
      : `${rule}\nDry run. No draft estimate lines would change. Nothing was written.`;
  }
  const lines = plans.map(
    (plan) =>
      `line ${plan.id}  project ${plan.project}  part ${plan.partNumber}  ${bucketText(plan.before, plan.after)}  total ${plan.totalBefore} -> ${plan.totalAfter}`,
  );
  const tail = apply
    ? `Applying ${plans.length} line(s).`
    : `Dry run. ${plans.length} line(s) would change. Re-run with --apply to write. Nothing was written.`;
  return [rule, ...lines, tail].join("\n");
}
