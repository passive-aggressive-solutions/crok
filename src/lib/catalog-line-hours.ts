/**
 * Hour buckets copied from the catalog onto an estimate line.
 * Display uses two decimals. A save keeps the catalog's four unless the
 * person edited that bucket.
 */
import { displayHours, normalizeSavedHours } from "./catalog-editor.ts";
import { LINE_HOUR_COLUMNS, roundHours, type LineHourKey } from "./line-hours-core.ts";
import { PART_PRICE_LIST } from "./part-price-sources.ts";
import {
  ZERO_HOUR_ADJUSTMENTS,
  ZERO_HOUR_RATES,
  linePartsLabor,
  type HourAdjustments,
  type HourRates,
} from "./parts-labor.ts";

export const LINE_HOUR_KEYS: readonly LineHourKey[] = LINE_HOUR_COLUMNS.map((column) => column.key);

export type LineHours = Record<LineHourKey, number>;

const CODE_TO_KEY: Record<string, LineHourKey> = {
  eng: "engHours",
  eng_ot: "engOtHours",
  shop: "shopHours",
  su_db: "suDbHours",
  su_db_ot: "suDbOtHours",
  sb: "sbHours",
  sb_ot: "sbOtHours",
  shop_wire: "shopWireHours",
};

const COLUMN_TO_KEY: Record<string, LineHourKey> = {
  DA: "engHours",
  DB: "engOtHours",
  DC: "shopHours",
  DD: "suDbHours",
  DE: "suDbOtHours",
  DF: "sbHours",
  DG: "sbOtHours",
  DH: "shopWireHours",
};

export type HourTypeAmount = { code: string; sourceColumn: string; hours: number | null };

export function emptyLineHours(): LineHours {
  return {
    engHours: 0,
    engOtHours: 0,
    shopHours: 0,
    suDbHours: 0,
    suDbOtHours: 0,
    sbHours: 0,
    sbOtHours: 0,
    shopWireHours: 0,
  };
}

/** Four decimal places. A negative or blank value is zero. */
export function savedHours(value: number | null | undefined): number {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return 0;
  return normalizeSavedHours(n);
}

export function namedPriceList(priceList: string | null | undefined): string | null {
  const name = (priceList ?? "").trim();
  if (!name || name === PART_PRICE_LIST) return null;
  return name;
}

export function isLineHourKey(value: string): value is LineHourKey {
  return (LINE_HOUR_KEYS as readonly string[]).includes(value);
}

export function markHourEdited(keys: readonly LineHourKey[], key: LineHourKey): LineHourKey[] {
  return keys.includes(key) ? [...keys] : [...keys, key];
}

/**
 * True when `sent` is the catalog value rounded to two decimals and the
 * catalog still has more precision. That is the picker display, not an edit.
 */
export function isDisplayRoundedCatalog(sent: number, catalog: number): boolean {
  const cat = savedHours(catalog);
  const value = savedHours(sent);
  const shown = roundHours(cat);
  if (Math.abs(cat - shown) < 1e-9) return false;
  return Math.abs(value - shown) < 1e-9;
}

type HourBag = { hours: LineHours; seen: Set<LineHourKey> };

export function hoursFromTypeRows(rows: readonly HourTypeAmount[]): HourBag {
  const hours = emptyLineHours();
  const seen = new Set<LineHourKey>();
  const ranked = [...rows].sort((a, b) => {
    const aCode = CODE_TO_KEY[a.code.trim().toLowerCase()] ? 0 : 1;
    const bCode = CODE_TO_KEY[b.code.trim().toLowerCase()] ? 0 : 1;
    return aCode - bCode;
  });
  for (const row of ranked) {
    if (row.hours == null || !Number.isFinite(Number(row.hours))) continue;
    const code = row.code.trim().toLowerCase();
    const column = row.sourceColumn.trim().toUpperCase();
    const key = CODE_TO_KEY[code] ?? COLUMN_TO_KEY[column];
    if (!key || seen.has(key)) continue;
    seen.add(key);
    hours[key] = savedHours(row.hours);
  }
  return { hours, seen };
}

/**
 * Hours for one catalog row.
 * A named list that has row hours is the whole source: a missing code is 0.
 * A list with no row hours falls back to the part. Shop uses parts.labor_hours
 * only when the part has no shop hour row and `shopFromLabor` is set. The
 * backfill leaves that off so a dollar amount stored in labor_hours is not
 * written into a zero shop bucket.
 */
export function composeCatalogHours(input: {
  partRows: readonly HourTypeAmount[];
  laborHours: number;
  engSelect: number;
  listRows: readonly HourTypeAmount[] | null;
  shopFromLabor: boolean;
}): LineHours {
  if (input.listRows && input.listRows.length) {
    const listed = hoursFromTypeRows(input.listRows);
    if (listed.seen.size > 0) return listed.hours;
  }
  const part = hoursFromTypeRows(input.partRows);
  const hours = { ...part.hours };
  if (!(hours.engHours > 0)) hours.engHours = savedHours(input.engSelect);
  if (!part.seen.has("shopHours") && input.shopFromLabor) hours.shopHours = savedHours(input.laborHours);
  return hours;
}

/** Buckets on a picked catalog row. Shop falls back to labor hours only when shop was not sent. */
export function lineHoursFromPick(
  part: Partial<LineHours> & { laborHours?: number | null; shopHours?: number | null },
): LineHours {
  const hours = emptyLineHours();
  for (const key of LINE_HOUR_KEYS) {
    const n = part[key];
    if (n != null && Number.isFinite(Number(n))) hours[key] = savedHours(Number(n));
  }
  if (part.shopHours == null && part.laborHours != null && Number.isFinite(Number(part.laborHours))) {
    hours.shopHours = savedHours(Number(part.laborHours));
  }
  return hours;
}

/**
 * What addLine stores.
 * An edited bucket keeps the typed number. An omitted bucket comes from the
 * catalog. A value that is only the two-decimal display of the catalog is
 * not an edit.
 */
export function resolveAddedLineHours(
  sent: Partial<Record<LineHourKey, number | undefined>>,
  catalog: LineHours,
  edited: readonly string[] = [],
): LineHours {
  const editedSet = new Set(edited.filter(isLineHourKey));
  const out = emptyLineHours();
  for (const key of LINE_HOUR_KEYS) {
    const cat = savedHours(catalog[key]);
    if (editedSet.has(key)) {
      out[key] = savedHours(sent[key]);
      continue;
    }
    if (sent[key] === undefined) {
      out[key] = cat;
      continue;
    }
    const value = savedHours(sent[key]);
    out[key] = isDisplayRoundedCatalog(value, cat) ? cat : value;
  }
  return out;
}

/**
 * Repair one stored line. No edit history is on the row.
 * A zero bucket is filled when the catalog is above zero. Engineering is
 * also replaced when it equals the catalog value rounded to two decimals.
 * Any other non-zero bucket stays, including one a person typed.
 * Returns null when nothing would change.
 */
export function backfillStoredHours(stored: LineHours, catalog: LineHours): LineHours | null {
  const next = emptyLineHours();
  let changed = false;
  for (const key of LINE_HOUR_KEYS) {
    const current = savedHours(stored[key]);
    const cat = savedHours(catalog[key]);
    let value = current;
    if (Math.abs(current - cat) >= 1e-9) {
      if (key === "engHours" && isDisplayRoundedCatalog(current, cat)) value = cat;
      else if (current === 0 && cat > 0) value = cat;
    }
    if (Math.abs(value - current) >= 1e-9) changed = true;
    next[key] = value;
  }
  return changed ? next : null;
}

export function lineHourMoney(
  qty: number,
  unitCost: number,
  hours: LineHours,
  rates: HourRates = ZERO_HOUR_RATES,
  adjustments: HourAdjustments = ZERO_HOUR_ADJUSTMENTS,
): number {
  return linePartsLabor({ qty, unitCost, ...hours }, rates, adjustments).total;
}

/** Picker label. Two decimals on screen. Eng and Shop stay; other buckets show when they are not zero. */
export function pickerHourText(
  part: Partial<LineHours> & { laborHours?: number | null; shopHours?: number | null },
): string {
  const shop = part.shopHours ?? part.laborHours ?? 0;
  const bits = [`Eng ${displayHours(part.engHours ?? 0)}`, `Shop ${displayHours(shop)}`];
  for (const column of LINE_HOUR_COLUMNS) {
    if (column.key === "engHours" || column.key === "shopHours") continue;
    const n = Number(part[column.key]) || 0;
    if (n > 0) bits.push(`${column.header} ${displayHours(n)}`);
  }
  return bits.join(" · ");
}
