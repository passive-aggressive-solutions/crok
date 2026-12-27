/**
 * Midnight cutover for one price list.
 * Duplicate, superseded, skip, and unchanged rows are left alone.
 * An insert for a part that is already there updates it, so a list staged
 * beside an estimating import does not add a second part.
 * Labor hours are written only when the row has them. A list with no price
 * date leaves price_updated_at as it was.
 * Saved estimate lines are not repriced here. A new line prices a kit from
 * its sub-parts at the time it is added.
 */
import type { Query } from "./accounting-core.ts";
import { applyStagedHourRows } from "./hour-types.ts";
import { choosePartMatch, partMatchExpr, type PartCandidate } from "./part-match.ts";
import { stampPartOffice } from "./part-office.ts";
import { attachPartCatalog, catalogApplyGate } from "./shop-catalog-core.ts";

const PRICE_SKIP = new Set(["duplicate", "superseded", "skip", "unchanged"]);

/** Rows applied in one commit call. A large PARTLIST is many calls. */
export const APPLY_LIST_CHUNK = 200;

type PriceListHead = {
  id: number;
  shop_id: string;
  owner_user_id: string;
  catalog: string;
  status: string;
  price_date: string | null;
};

type PriceListLine = {
  id: number;
  part_number: string;
  description: string;
  uom: string;
  unit_cost: number;
  list_price: number;
  manufacturer: string;
  mfg_part: string;
  vendor: string;
  notes: string;
  action: string;
  labor_hours: number | null;
};

async function loadPriceListHead(q: Query, listId: number): Promise<PriceListHead | null> {
  const head = await q<PriceListHead>(
    `select id, shop_id, owner_user_id, catalog, status, price_date::text as price_date from price_lists where id = $1`,
    [listId],
  );
  return head[0] ?? null;
}

async function applyPriceLines(q: Query, list: PriceListHead, rows: readonly PriceListLine[]): Promise<void> {
  const when = list.price_date || null;
  for (const r of rows) {
    const pn = String(r.part_number ?? "").trim();
    if (!pn) continue;
    const action = r.action || "update";
    if (PRICE_SKIP.has(action) || (action !== "insert" && action !== "update")) continue;
    const hours = r.labor_hours == null || Number.isNaN(Number(r.labor_hours)) ? null : Number(r.labor_hours);
    const candidates = await q<{
      id: number;
      part_number: string;
      manufacturer: string;
      unit_cost: number;
      list_price: number;
      active: boolean;
    }>(
      `select id, part_number, coalesce(manufacturer, '') as manufacturer, unit_cost,
              coalesce(list_price, 0) as list_price, coalesce(active, true) as active
       from parts
       where user_id = $1 and coalesce(is_assembly, false) = false
         and ${partMatchExpr("part_number")} = ${partMatchExpr("$2")}`,
      [list.owner_user_id, pn],
    );
    const choice = choosePartMatch(
      candidates.map((item): PartCandidate => ({
        id: Number(item.id),
        partNumber: item.part_number,
        manufacturer: item.manufacturer ?? "",
        unitCost: Number(item.unit_cost) || 0,
        listPrice: Number(item.list_price) || 0,
        isAssembly: false,
        active: item.active === true || String(item.active) === "t",
      })),
      { partNumber: pn, manufacturer: r.manufacturer },
    );
    if (choice.status === "ambiguous") continue;
    const incoming = Number(r.unit_cost) || 0;
    const keptCost = choice.status === "one" && !(incoming > 0) && choice.part.unitCost > 0 ? choice.part.unitCost : incoming;
    const keptList = choice.status === "one" && !(incoming > 0) && (choice.part.listPrice ?? 0) > 0
      ? choice.part.listPrice ?? keptCost
      : Number(r.list_price) || keptCost;
    if (choice.status === "one") {
      await q(
        `update parts
         set unit_cost = $1,
             list_price = $2,
             uom = coalesce(nullif($3,''), uom),
             unit = coalesce(nullif($3,''), unit),
             manufacturer = case when $4 <> '' then $4 else manufacturer end,
             mfg_part = case when $5 <> '' then $5 else mfg_part end,
             vendor = case when $6 <> '' then $6 else vendor end,
             notes = case when $7 <> '' then $7 else notes end,
             description = case when $8 <> '' then $8 else description end,
             from_sample = false,
             labor_hours = coalesce($10, labor_hours),
             price_updated_at = case
               when $11::text is null or $11::text = '' then price_updated_at
               else ($11::date::text || 'T12:00:00Z')::timestamptz
             end
         where id = $12 and user_id = $9 and coalesce(is_assembly, false) = false`,
        [
          keptCost,
          keptList,
          r.uom,
          r.manufacturer,
          r.mfg_part,
          r.vendor,
          r.notes,
          r.description,
          list.owner_user_id,
          hours,
          when,
          choice.part.id,
        ],
      );
      await attachPartCatalog(q, list.owner_user_id, choice.part.id, list.catalog, keptCost, keptList);
    } else if (action === "insert") {
      await q(
        `insert into parts (
           user_id, part_number, description, part_type, section, manufacturer, mfg_part,
           vendor, uom, unit, unit_cost, list_price, notes, active, is_assembly, is_locked, catalogs,
           labor_hours, price_updated_at
         )
         select $1, $2, $3, g.guess, g.guess, $4, $5, $6, $7, $7, $8, $9, $10, true, false, false, '[]',
           $11,
           case when $12::text is null or $12::text = '' then null else ($12::date::text || 'T12:00:00Z')::timestamptz end
         from (select crok_guess_part_type($2, $3, $4, $5) as guess) g`,
        [
          list.owner_user_id,
          pn,
          r.description || pn,
          r.manufacturer,
          r.mfg_part,
          r.vendor,
          r.uom || "ea",
          r.unit_cost,
          r.list_price,
          r.notes,
          hours ?? 0,
          when,
        ],
      );
      const created = await q<{ id: number }>(
        `select id from parts
         where user_id = $1 and coalesce(is_assembly, false) = false and lower(part_number) = lower($2)
         order by id desc limit 1`,
        [list.owner_user_id, pn],
      );
      if (created[0]) {
        await stampPartOffice(q, Number(created[0].id), list.owner_user_id);
        await attachPartCatalog(q, list.owner_user_id, Number(created[0].id), list.catalog, Number(r.unit_cost) || 0, Number(r.list_price) || 0);
      }
    }
  }
}

async function markPriceListApplied(q: Query, list: PriceListHead, listId: number): Promise<void> {
  await applyStagedHourRows(q, list.owner_user_id, listId);
  await q(`update price_lists set status = 'applied', applied_at = now() where id = $1`, [listId]);
}

export async function applyCatalogPriceList(
  q: Query,
  listId: number,
): Promise<{ ownerUserId: string; catalog: string } | null> {
  const list = await loadPriceListHead(q, listId);
  // Retired lists stay on disk and must not write prices again.
  if (!list || list.status === "applied" || list.status === "retired") return null;
  if ((await catalogApplyGate(q, list.shop_id, list.catalog)) === "skip") return null;
  const rows = await q<PriceListLine>(
    `select id, part_number, description, uom, unit_cost, list_price, manufacturer, mfg_part, vendor, notes, action, labor_hours
     from price_list_rows where list_id = $1 order by id`,
    [listId],
  );
  await applyPriceLines(q, list, rows);
  await markPriceListApplied(q, list, listId);
  return { ownerUserId: list.owner_user_id, catalog: list.catalog };
}

export type PriceListChunk = {
  lastId: number;
  /** Rows read in this slice, including ones the price rules skip. */
  count: number;
  /** No rows remain after this slice, or the list was already settled. */
  finished: boolean;
  /** Gate or status left the list unapplied. The caller still moves past it. */
  skipped: boolean;
  catalog: string;
  ownerUserId: string;
};

/**
 * Apply the next slice of one list. `afterId` is the last price_list_rows id
 * already applied (0 starts at the first row). The list is marked applied only
 * when the slice reaches the end.
 */
export async function applyCatalogPriceChunk(
  q: Query,
  listId: number,
  afterId: number,
  limit = APPLY_LIST_CHUNK,
): Promise<PriceListChunk | null> {
  const list = await loadPriceListHead(q, listId);
  if (!list) return null;
  const settled = list.status === "applied" || list.status === "rejected" || list.status === "retired";
  if (settled || (await catalogApplyGate(q, list.shop_id, list.catalog)) === "skip") {
    return {
      lastId: afterId,
      count: 0,
      finished: true,
      skipped: !settled || list.status === "rejected" || list.status === "retired",
      catalog: list.catalog,
      ownerUserId: list.owner_user_id,
    };
  }
  const take = Math.max(1, Math.min(2000, Math.floor(limit) || APPLY_LIST_CHUNK));
  const fetched = await q<PriceListLine>(
    `select id, part_number, description, uom, unit_cost, list_price, manufacturer, mfg_part, vendor, notes, action, labor_hours
     from price_list_rows
     where list_id = $1 and id > $2
     order by id
     limit $3`,
    [listId, afterId, take + 1],
  );
  const more = fetched.length > take;
  const rows = more ? fetched.slice(0, take) : fetched;
  await applyPriceLines(q, list, rows);
  const lastId = rows.length ? Number(rows[rows.length - 1]!.id) : afterId;
  if (!more) await markPriceListApplied(q, list, listId);
  return {
    lastId,
    count: rows.length,
    finished: !more,
    skipped: false,
    catalog: list.catalog,
    ownerUserId: list.owner_user_id,
  };
}

export type PriceListSummaryRow = {
  id: number;
  catalog: string;
  filename: string;
  status: string;
  createdAt: string;
  applyAfter: string | null;
  appliedAt: string | null;
  rowCount: number;
  insertCount: number;
  updateCount: number;
  issueCount: number;
};

/**
 * Pending and approved lists always stay on the Import prices screen.
 * Applied and rejected history is the newest 40 of those statuses.
 * Retired lists stay in the table and do not take a slot in that picture.
 */
export async function summarizePriceLists(q: Query, shopId: string): Promise<PriceListSummaryRow[]> {
  const rows = await q<{
    id: number;
    catalog: string;
    filename: string;
    status: string;
    created_at: string;
    apply_after: string | null;
    applied_at: string | null;
    row_count: number;
    insert_count: number;
    update_count: number;
    issue_count: number;
  }>(
    `select l.id, l.catalog, l.filename, l.status, l.created_at, l.apply_after, l.applied_at,
            count(r.id)::int as row_count,
            count(r.id) filter (where r.action = 'insert')::int as insert_count,
            count(r.id) filter (where r.action = 'update')::int as update_count,
            count(r.id) filter (where r.issue <> '')::int as issue_count
     from price_lists l
     left join price_list_rows r on r.list_id = l.id
     where l.shop_id = $1
       and l.status <> 'retired'
       and (
         l.status in ('pending', 'approved')
         or l.id in (
           select id from price_lists
           where shop_id = $1 and status not in ('pending', 'approved', 'retired')
           order by created_at desc
           limit 40
         )
       )
     group by l.id
     order by l.created_at desc`,
    [shopId],
  );
  return rows.map((r) => ({
    id: Number(r.id),
    catalog: r.catalog,
    filename: r.filename,
    status: r.status,
    createdAt: String(r.created_at),
    applyAfter: r.apply_after ? String(r.apply_after) : null,
    appliedAt: r.applied_at ? String(r.applied_at) : null,
    rowCount: Number(r.row_count),
    insertCount: Number(r.insert_count),
    updateCount: Number(r.update_count),
    issueCount: Number(r.issue_count),
  }));
}
