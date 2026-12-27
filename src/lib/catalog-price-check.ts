/**
 * Catalog price compared with sub-parts, and the lines a catalog re-price would change.
 * Neither function writes the catalog price.
 */
import type { Query } from "./accounting-core.ts";
import { catalogRepriceChanges, priceDriftGap, priceDriftOver, type CatalogRepriceLine } from "./catalog-editor.ts";
import { quoteForEstimate } from "./kit-price.ts";
import { quotesForRoots } from "./kit-price-load.ts";
import { money } from "./money.ts";
import { partMatchExpr } from "./part-match.ts";

export type PriceDriftRow = {
  id: number;
  partNumber: string;
  description: string;
  unitCost: number;
  rollup: number;
  gap: number;
  unpriced: string[];
};

type DriftSource = {
  id: number;
  part_number: string;
  description: string;
  unit_cost: number;
};

export async function loadCatalogPriceDrift(
  query: Query,
  owner: string,
  input: { threshold: number; q?: string; limit?: number },
): Promise<PriceDriftRow[]> {
  const needle = input.q?.trim() || "";
  const like = needle ? `%${needle}%` : null;
  const cap = Math.min(Math.max(input.limit ?? 200, 1), 500);
  const rows = await query<DriftSource>(
    `select id, part_number, description, unit_cost
       from parts
      where user_id = $1
        and exists (
          select 1 from assembly_members m
           where m.user_id = parts.user_id and m.assembly_id = parts.id
        )
        and (
          $2::text is null
          or part_number ilike $2
          or description ilike $2
        )
      order by part_number, id
      limit 500`,
    [owner, like],
  );
  if (!rows.length) return [];
  const quotes = await quotesForRoots(query, owner, rows.map((row) => Number(row.id)));
  const out: PriceDriftRow[] = [];
  for (const row of rows) {
    const quote = quotes.get(Number(row.id));
    if (!quote?.hasMembers) continue;
    const unitCost = money(Number(row.unit_cost) || 0);
    const rollup = money(quote.cost);
    if (!priceDriftOver(unitCost, rollup, input.threshold)) continue;
    out.push({
      id: Number(row.id),
      partNumber: row.part_number || "",
      description: row.description || "",
      unitCost,
      rollup,
      gap: priceDriftGap(unitCost, rollup),
      unpriced: quote.unpriced,
    });
    if (out.length >= cap) break;
  }
  return out;
}

type LineRow = {
  id: number;
  part_number: string | null;
  description: string | null;
  unit_cost: number;
  purchased: boolean | null;
  section_locked: boolean | null;
  part_id: number | null;
  catalog_cost: number | null;
  catalog_list: number | null;
  cat_cost: number | null;
  cat_hit: boolean | null;
};

function catalogPriceHit(row: { cat_hit: boolean | null }): boolean {
  return row.cat_hit === true || String(row.cat_hit) === "t";
}

function assertOpenDraft(status: string, bidState: string | null): void {
  if (status === "estimate" && (bidState ?? "draft") === "draft") return;
  throw new Error("Open a draft estimate to change prices.");
}

export async function previewCatalogReprice(query: Query, userId: string, projectId: number): Promise<CatalogRepriceLine[]> {
  const projects = await query<{ status: string; bid_state: string | null }>(
    `select status, bid_state from projects where id = $1 and user_id = $2 limit 1`,
    [projectId, userId],
  );
  const project = projects[0];
  if (!project) throw new Error("Estimate not found");
  assertOpenDraft(project.status, project.bid_state);
  const rows = await query<LineRow>(
    `select li.id, li.part_number, li.description, li.unit_cost, li.purchased,
            exists (
              select 1 from estimate_sections s
               where s.id = li.estimate_section_id
                 and s.project_id = li.project_id
                 and s.locked
            ) as section_locked,
            p.id as part_id, p.unit_cost as catalog_cost, p.list_price as catalog_list,
            cp.cat_cost, cp.cat_hit
       from line_items li
       left join lateral (
         select id, unit_cost, list_price
           from parts
          where user_id = li.user_id
            and btrim(coalesce(li.part_number, '')) <> ''
            and ${partMatchExpr("part_number")} = ${partMatchExpr("li.part_number")}
          order by (
            select count(*) from assembly_members m
             where m.user_id = parts.user_id and m.assembly_id = parts.id
          ) desc, id
          limit 1
       ) p on true
       left join lateral (
         select unit_cost as cat_cost, true as cat_hit
           from catalog_prices
          where shop_id = li.user_id
            and part_id = p.id
            and btrim(coalesce(li.price_list, '')) <> ''
            and btrim(li.price_list) <> 'Part price'
            and catalog_name = btrim(li.price_list)
          limit 1
       ) cp on true
      where li.user_id = $1 and li.project_id = $2
      order by li.sort_order, li.id`,
    [userId, projectId],
  );
  const partIds = rows
    .filter((row) => !catalogPriceHit(row))
    .map((row) => Number(row.part_id))
    .filter((id) => id > 0);
  const quotes = await quotesForRoots(query, userId, partIds);
  const lines: CatalogRepriceLine[] = [];
  for (const row of rows) {
    if (row.purchased || row.section_locked) continue;
    const partId = Number(row.part_id);
    if (!partId) continue;
    const stored = Number(row.catalog_cost) || 0;
    const list = Number(row.catalog_list) || 0;
    const explicitCost = Number(row.cat_cost);
    const catalogCost = catalogPriceHit(row)
      ? (Number.isFinite(explicitCost) ? explicitCost : 0)
      : quoteForEstimate(stored, list, quotes.get(partId) ?? null).cost;
    lines.push({
      lineId: Number(row.id),
      partNumber: row.part_number || "",
      description: row.description || "",
      unitCost: Number(row.unit_cost) || 0,
      catalogCost,
    });
  }
  return catalogRepriceChanges(lines);
}

/** Writes confirmed lines only. A line that no longer differs is skipped. Catalog prices stay. */
export async function applyCatalogReprice(
  query: Query,
  userId: string,
  projectId: number,
  lineIds: readonly number[],
): Promise<{ updated: number }> {
  const wanted = new Set(lineIds.filter((id) => Number.isInteger(id) && id > 0));
  if (!wanted.size) return { updated: 0 };
  const changes = await previewCatalogReprice(query, userId, projectId);
  let updated = 0;
  for (const line of changes) {
    if (!wanted.has(line.lineId)) continue;
    await query(
      `update line_items set unit_cost = $1
        where id = $2 and user_id = $3 and project_id = $4 and purchased = false
          and not exists (
            select 1 from estimate_sections s
             where s.id = line_items.estimate_section_id
               and s.project_id = line_items.project_id
               and s.locked
          )`,
      [money(line.catalogCost), line.lineId, userId, projectId],
    );
    updated += 1;
  }
  return { updated };
}
