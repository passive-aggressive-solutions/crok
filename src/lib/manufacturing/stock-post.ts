/**
 * Stock-out on the receiving ledger. On-hand is the sum of ledger rows
 * for one item in one bin. A short bin is refused unless the caller
 * already passed the admin override.
 */
import type { Query } from "../approvals-settings.ts";
import { assertModuleOpen, isModuleNotFound } from "../module-gate.ts";
import { roundQty } from "./receiving-core.ts";
import { stockOutBlock } from "./shipping-core.ts";

export type StockBin = {
  locationId: number;
  binId: number;
  locationCode: string;
  binCode: string;
  qty: number;
};

function num(value: string | number | null | undefined): number {
  return Number(value) || 0;
}

export async function receivingIsOpen(q: Query): Promise<boolean> {
  const gate = await assertModuleOpen({ query: q }, "receiving");
  return !isModuleNotFound(gate);
}

export async function onHandAt(
  q: Query,
  shopId: string,
  itemId: number,
  locationId: number,
  binId: number,
): Promise<number> {
  const rows = await q<{ qty: string | number }>(
    `select coalesce(sum(qty), 0) as qty from stock_ledger
      where shop_id = $1 and stock_item_id = $2 and location_id = $3 and bin_id = $4`,
    [shopId, itemId, locationId, binId],
  );
  return roundQty(Number(rows[0]?.qty) || 0);
}

export async function binsForItem(q: Query, shopId: string, stockItemId: number): Promise<StockBin[]> {
  const rows = await q<{
    location_id: string | number;
    location_code: string;
    bin_id: string | number;
    bin_code: string;
    qty: string | number;
  }>(
    `select l.location_id, loc.code as location_code, l.bin_id, b.code as bin_code, sum(l.qty) as qty
       from stock_ledger l
       join stock_locations loc on loc.id = l.location_id and loc.shop_id = l.shop_id
       join stock_bins b on b.id = l.bin_id and b.shop_id = l.shop_id
      where l.shop_id = $1 and l.stock_item_id = $2
        and l.location_id is not null and l.bin_id is not null
      group by l.location_id, loc.code, l.bin_id, b.code
      order by sum(l.qty) desc, b.code`,
    [shopId, stockItemId],
  );
  return rows.map((row) => ({
    locationId: num(row.location_id),
    binId: num(row.bin_id),
    locationCode: row.location_code,
    binCode: row.bin_code,
    qty: roundQty(Number(row.qty) || 0),
  }));
}

async function binPlace(
  q: Query,
  shopId: string,
  binId: number,
): Promise<{ locationId: number; binId: number } | null> {
  const rows = await q<{ id: string | number; location_id: string | number }>(
    `select b.id, b.location_id
       from stock_bins b
       join stock_locations l on l.id = b.location_id and l.shop_id = b.shop_id
      where b.shop_id = $1 and b.id = $2 and b.active and l.active`,
    [shopId, binId],
  );
  const row = rows[0];
  if (!row) return null;
  return { locationId: num(row.location_id), binId: num(row.id) };
}

/**
 * The person's choice wins. Otherwise the line's bin. Otherwise the bin
 * with the most on hand.
 */
export async function chooseBin(
  q: Query,
  shopId: string,
  stockItemId: number,
  preferredBinId: number | null,
  lineBinId: number | null,
): Promise<{ locationId: number; binId: number } | null> {
  if (preferredBinId != null && preferredBinId > 0) {
    const chosen = await binPlace(q, shopId, preferredBinId);
    if (!chosen) throw new Error("That bin was not found.");
    return chosen;
  }
  if (lineBinId != null && lineBinId > 0) {
    const lined = await binPlace(q, shopId, lineBinId);
    if (lined) return lined;
  }
  const bins = await binsForItem(q, shopId, stockItemId);
  const best = bins.find((bin) => bin.qty > 0) ?? bins[0];
  if (!best) return null;
  return { locationId: best.locationId, binId: best.binId };
}

export async function postStockOut(
  q: Query,
  input: {
    shopId: string;
    userId: string;
    stockItemId: number;
    locationId: number;
    binId: number;
    qty: number;
    kind: "ship" | "kit_pick";
    note: string;
    override: boolean;
    source: "ship" | "kit_pick";
    sourceId: string;
  },
): Promise<{ ledgerId: number; overridden: boolean }> {
  const take = roundQty(input.qty);
  const have = await onHandAt(q, input.shopId, input.stockItemId, input.locationId, input.binId);
  const block = stockOutBlock(have, take, input.override);
  if (block) throw new Error(block);
  const overridden = input.override && roundQty(have - take) < 0;
  if (overridden) {
    await q(
      `insert into stock_override_log
         (shop_id, stock_item_id, location_id, bin_id, qty, on_hand, source, source_id, note, actor_id)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [
        input.shopId,
        input.stockItemId,
        input.locationId,
        input.binId,
        -take,
        have,
        input.source,
        input.sourceId,
        input.note.slice(0, 300),
        input.userId,
      ],
    );
  }
  const rows = await q<{ id: string | number }>(
    `insert into stock_ledger
       (shop_id, stock_item_id, location_id, bin_id, qty, kind, note, created_by)
     values ($1, $2, $3, $4, $5, $6, $7, $8)
     returning id`,
    [
      input.shopId,
      input.stockItemId,
      input.locationId,
      input.binId,
      -take,
      input.kind,
      input.note.slice(0, 300),
      input.userId,
    ],
  );
  return { ledgerId: num(rows[0]?.id), overridden };
}
