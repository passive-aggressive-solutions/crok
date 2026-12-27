/**
 * Bytes live at shops/<volume shop>/<key>.bin.
 * shop_id is who may see the row. volume_shop is the prefix the bytes were
 * written under. A later shop change must not make the read look in the new
 * prefix while the bytes are still in the old one.
 *
 * Reassignment pins volume_shop to the old prefix and then changes shop_id.
 * It does not copy and it does not delete. Reading the pinned prefix is safer
 * than moving the only copy during a row update.
 */
import type { Sql } from "../db.ts";
import { cachedColumnExists } from "../schema-probe.ts";

export function storagePrefix(accessShop: string, volumeShop: string | null | undefined): string {
  const pinned = (volumeShop ?? "").trim();
  return pinned || accessShop.trim();
}

export async function drawingVolumeShopColumn(sql: Sql): Promise<boolean> {
  return cachedColumnExists(sql.query, "drawing_revisions", "volume_shop");
}

/** Record the prefix used for a new revision. Does not overwrite a pin. */
export async function rememberVolumeShop(sql: Sql, shopId: string, revisionId: string): Promise<void> {
  if (!(await drawingVolumeShopColumn(sql))) return;
  await sql.query(
    `update drawing_revisions
        set volume_shop = $3
      where id = $1 and shop_id = $2 and coalesce(btrim(volume_shop), '') = ''`,
    [revisionId, shopId, shopId.trim()],
  );
}

/** Prefix to send the files host. Falls back to the row shop when the column is absent or blank. */
export async function readVolumeShop(sql: Sql, accessShop: string, revisionId: string): Promise<string> {
  if (!(await drawingVolumeShopColumn(sql))) return accessShop.trim();
  const rows = await sql.query<{ volume_shop: string | null }>(
    `select volume_shop from drawing_revisions where id = $1 and shop_id = $2`,
    [revisionId, accessShop],
  );
  return storagePrefix(accessShop, rows[0]?.volume_shop);
}

/**
 * Rows already moved (shop_id is the new shop, bytes still under the old one).
 * Sets volume_shop only where it is blank. Does not copy or delete bytes.
 */
export async function pinDrawingVolumeShop(sql: Sql, shopId: string, volumeShop: string): Promise<number> {
  const access = shopId.trim();
  const prefix = volumeShop.trim();
  if (!access || !prefix) throw new Error("Name both shops.");
  if (!(await drawingVolumeShopColumn(sql))) {
    throw new Error("Volume shop is not ready. Run the update, then try again.");
  }
  const rows = await sql.query<{ id: string | number }>(
    `update drawing_revisions
        set volume_shop = $2
      where shop_id = $1 and coalesce(btrim(volume_shop), '') = ''
      returning id`,
    [access, prefix],
  );
  return rows.length;
}

/**
 * Give the drawings to another shop. The bytes stay where they were written.
 * volume_shop is filled with the old shop before shop_id changes, so a read
 * still uses that prefix. Nothing on the volume is deleted.
 */
export async function rehomeDrawingShop(sql: Sql, fromShop: string, toShop: string): Promise<number> {
  const from = fromShop.trim();
  const to = toShop.trim();
  if (!from || !to || from === to) throw new Error("Name the shop the rows leave and the shop they join.");
  if (!(await drawingVolumeShopColumn(sql))) {
    throw new Error("Volume shop is not ready. Run the update, then try again.");
  }
  const revisions = await sql.query<{ id: string | number }>(
    `update drawing_revisions
        set volume_shop = case when coalesce(btrim(volume_shop), '') = '' then $1 else volume_shop end,
            shop_id = $2
      where shop_id = $1
      returning id`,
    [from, to],
  );
  await sql.query(`update drawings set shop_id = $2 where shop_id = $1`, [from, to]);
  if (await cachedColumnExists(sql.query, "drawing_folders", "shop_id")) {
    await sql.query(`update drawing_folders set shop_id = $2 where shop_id = $1`, [from, to]);
  }
  return revisions.length;
}
