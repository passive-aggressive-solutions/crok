/**
 * The price, hours, and MISC Add line stores for one catalog part or assembly.
 * A kit with members uses quoteForEstimate when the price is the shared part
 * price. A named catalog that already has a catalog_prices row uses that row,
 * including zero, and does not roll shared part costs back in. Hours come
 * from the catalog buckets (part hours, and labor_hours when the shop has no
 * bucket). A named price list is only used when the section is Material and
 * the list is not the part's own stored price. An assembly stays one estimate
 * line. Its members stay on that line's assembly list.
 */
import { catalogHoursForParts, type HourQuery } from "./catalog-line-hours-load.ts";
import {
  emptyLineHours,
  resolveAddedLineHours,
  type LineHours,
} from "./catalog-line-hours.ts";
import { quoteForEstimate } from "./kit-price.ts";
import { quotesForRoots } from "./kit-price-load.ts";
import { PART_PRICE_LIST } from "./part-price-sources.ts";
import { ENG_HOURS_SELECT } from "./member-cost.ts";
import { catalogLineMisc } from "./misc-allowance.ts";
import { groupOf } from "./sections.ts";

export type CatalogLineInput = {
  shopId: string;
  section: string;
  partNumber: string;
  description: string;
  unitCost: number;
  priceList?: string | null;
  sentHours?: Partial<Record<keyof LineHours, number | undefined>>;
  editedHours?: readonly string[];
  miscPct?: number;
  /** When set, this catalog row is used instead of a part-number search. */
  partId?: number | null;
  /**
   * "sent" keeps the caller's unit cost, then a kit quote may replace it.
   * That is Add line. "stored" reads the part's current unit cost and list
   * price first, so a builder block does not keep a stale copy.
   */
  priceFrom?: "sent" | "stored";
};

export type CatalogLinePrice = {
  description: string;
  unitCost: number;
  priceList: string | null;
  hours: LineHours;
  partId: number | null;
  miscApplies: boolean;
  miscBase: number | null;
};

type PartHit = {
  id: number;
  labor_hours: number;
  eng_hours: number;
  description: string;
};

export async function resolveAddedCatalogLine(q: HourQuery, input: CatalogLineInput): Promise<CatalogLinePrice> {
  const partNumber = input.partNumber.trim();
  const material = groupOf(input.section) === "Material";
  const priceList = material ? (input.priceList ?? "").trim().slice(0, 120) : "";
  let unitCost = Number.isFinite(input.unitCost) ? input.unitCost : 0;
  let description = input.description.trim();
  let catalogHours: LineHours | null = null;
  let catalogPartId: number | null = input.partId != null && input.partId > 0 ? input.partId : null;

  if (partNumber || catalogPartId) {
    const found = catalogPartId
      ? await q<PartHit>(
          `select id, coalesce(labor_hours, 0) as labor_hours, ${ENG_HOURS_SELECT} as eng_hours,
                  coalesce(description, '') as description
             from parts
            where id = $1 and user_id = $2
            limit 1`,
          [catalogPartId, input.shopId],
        )
      : await q<PartHit>(
          `select id, coalesce(labor_hours, 0) as labor_hours, ${ENG_HOURS_SELECT} as eng_hours,
                  coalesce(description, '') as description
             from parts
            where user_id = $1 and lower(part_number) = lower($2)
            order by (
              select count(*) from assembly_members m
               where m.user_id = parts.user_id and m.assembly_id = parts.id
            ) desc, id
            limit 1`,
          [input.shopId, partNumber],
        );
    const hit = found[0];
    const partId = Number(hit?.id);
    if (partId) {
      catalogPartId = partId;
      const namedCatalog = priceList && priceList !== PART_PRICE_LIST ? priceList : "";
      const catalogRow = namedCatalog
        ? await q<{ unit_cost: number; list_price: number }>(
            `select unit_cost, list_price
               from catalog_prices
              where shop_id = $1 and catalog_name = $2 and part_id = $3
              limit 1`,
            [input.shopId, namedCatalog, partId],
          )
        : [];
      const explicit = catalogRow[0];
      if (explicit) {
        const cost = Number(explicit.unit_cost);
        unitCost = Number.isFinite(cost) ? cost : 0;
      } else {
        const stored = await q<{ unit_cost: number; list_price: number }>(
          `select coalesce(unit_cost, 0) as unit_cost, coalesce(list_price, unit_cost, 0) as list_price
             from parts
            where id = $1 and user_id = $2
            limit 1`,
          [partId, input.shopId],
        );
        const storedCost = Number(stored[0]?.unit_cost) || 0;
        const storedList = Number(stored[0]?.list_price) || storedCost;
        if (input.priceFrom === "stored") {
          unitCost = storedCost;
        }
        const quotes = await quotesForRoots(q, input.shopId, [partId]);
        const quote = quotes.get(partId);
        if (quote?.hasMembers) {
          const list = input.priceFrom === "stored" ? storedList : unitCost;
          const decided = quoteForEstimate(unitCost, list, quote);
          unitCost = decided.cost;
          if (decided.flag && !description.includes(decided.flag)) description = `${description} — ${decided.flag}`;
        }
      }
      if (!description) description = String(hit?.description ?? "").trim() || partNumber;
      const loaded = await catalogHoursForParts(
        q,
        input.shopId,
        [
          {
            id: partId,
            partNumber: partNumber || String(hit?.description ?? ""),
            laborHours: Number(hit?.labor_hours) || 0,
            engHours: Number(hit?.eng_hours) || 0,
            priceList,
          },
        ],
        { shopFromLabor: true },
      );
      catalogHours = loaded[0] ?? null;
    }
  }

  const hours = resolveAddedLineHours(input.sentHours ?? {}, catalogHours ?? emptyLineHours(), input.editedHours ?? []);
  const lineMisc = await catalogLineMisc(q, input.shopId, input.section, partNumber, catalogPartId, unitCost, input.miscPct);
  return {
    description: description || partNumber || "Item",
    unitCost,
    priceList: priceList || null,
    hours,
    partId: catalogPartId,
    miscApplies: lineMisc.applies,
    miscBase: lineMisc.base,
  };
}
