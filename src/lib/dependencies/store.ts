/**
 * Per-shop maintenance flag and its audit row. shop_id scopes every read and write.
 */
export type StoreQuery = <T>(text: string, params?: unknown[]) => Promise<T[]>;

export type OfflineRow = { moduleId: string; offline: boolean; note: string };

export function cleanOfflineNote(raw: unknown): string {
  const text = String(raw ?? "").replace(/\u0000/g, "").replace(/\s+/g, " ").trim();
  if (text.length > 200) throw new Error("The note is too long.");
  return text;
}

export async function shopIdForUser(q: StoreQuery, userId: string): Promise<string> {
  const rows = await q<{ shop_id: string }>(
    `select shop_id from employees
      where user_id = $1 and active is not false and coalesce(btrim(shop_id), '') <> ''
      order by id desc
      limit 1`,
    [userId],
  );
  return rows[0]?.shop_id || userId;
}

export async function readOffline(q: StoreQuery, shopId: string): Promise<OfflineRow[]> {
  const rows = await q<{ module_id: string; offline: boolean; note: string }>(
    `select module_id, offline, note from module_offline where shop_id = $1`,
    [shopId],
  );
  return rows.map((row) => ({ moduleId: row.module_id, offline: Boolean(row.offline), note: row.note ?? "" }));
}

export async function writeModuleOffline(
  q: StoreQuery,
  row: { shopId: string; moduleId: string; offline: boolean; note: string; actorId: string },
): Promise<"changed" | "same"> {
  const cur = await q<{ offline: boolean }>(
    `select offline from module_offline where shop_id = $1 and module_id = $2`,
    [row.shopId, row.moduleId],
  );
  if (cur[0] && Boolean(cur[0].offline) === row.offline) return "same";
  await q(
    `insert into module_offline (shop_id, module_id, offline, note, updated_by, updated_at)
     values ($1, $2, $3, $4, $5, now())
     on conflict (shop_id, module_id) do update
       set offline = excluded.offline,
           note = excluded.note,
           updated_by = excluded.updated_by,
           updated_at = now()`,
    [row.shopId, row.moduleId, row.offline, row.note, row.actorId],
  );
  await q(
    `insert into module_offline_audit (shop_id, module_id, offline, note, actor_id)
     values ($1, $2, $3, $4, $5)`,
    [row.shopId, row.moduleId, row.offline, row.note, row.actorId],
  );
  return "changed";
}
