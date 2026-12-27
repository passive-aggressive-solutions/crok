import { groupOf } from "./sections.ts";

/** The part's own stored price. For an assembly that is the raw-material cell. */
export const PART_PRICE_LIST = "Part price";

export type CatalogPriceSource = {
  catalog: string;
  unitCost: number;
  listPrice: number;
};

export type PartPriceSource = {
  list: string;
  unitCost: number;
  listPrice: number;
};

/**
 * One row per price the picker can offer.
 * The stored part price is always first. Each catalog price is its own row.
 * A catalog name with no price row still appears, at the stored price.
 */
export function partPriceSources(
  part: { unitCost: number; listPrice: number; catalogs?: readonly string[] },
  prices: readonly CatalogPriceSource[],
): PartPriceSource[] {
  const out: PartPriceSource[] = [
    { list: PART_PRICE_LIST, unitCost: part.unitCost, listPrice: part.listPrice },
  ];
  const seen = new Set<string>([PART_PRICE_LIST]);
  for (const row of prices) {
    const name = row.catalog.trim();
    if (!name || seen.has(name)) continue;
    seen.add(name);
    out.push({ list: name, unitCost: row.unitCost, listPrice: row.listPrice });
  }
  for (const raw of part.catalogs ?? []) {
    const name = raw.trim();
    if (!name || seen.has(name)) continue;
    seen.add(name);
    out.push({ list: name, unitCost: part.unitCost, listPrice: part.listPrice });
  }
  return out;
}

/** `list` empty means every source. A named list returns only that source. */
export function sourcesForPicker(sources: readonly PartPriceSource[], list: string | null | undefined): PartPriceSource[] {
  const name = (list ?? "").trim();
  if (!name) return [...sources];
  return sources.filter((row) => row.list === name);
}

/**
 * Estimate build line table only.
 * Material with a recorded list shows that name. Material with none shows a dash.
 * Labor and every other section stay blank.
 */
export function linePriceListText(section: string, priceList: string | null | undefined): string {
  if (groupOf(section) !== "Material") return "";
  const name = (priceList ?? "").trim();
  return name || "—";
}
