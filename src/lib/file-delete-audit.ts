/**
 * One row for each delete of a stored file the app asks for.
 * The files host writes the same facts to its journal. A missing table
 * (a test schema that has not applied the migration) does not block the delete.
 */
import type { Sql } from "./db.ts";

export type FileDeleteAudit = {
  shopId?: string;
  actor: string;
  reason: string;
  key: string;
};

function clean(value: string, max: number): string {
  return value.replace(/[\r\n\u0000]/g, " ").trim().slice(0, max);
}

export function fileDeleteLine(row: FileDeleteAudit): string {
  const actor = clean(row.actor, 80) || "app";
  const reason = clean(row.reason, 80) || "explicit";
  const key = row.key.replace(/[^a-zA-Z0-9]/g, "").slice(0, 64);
  return `file-delete actor=${actor} reason=${reason} key=${key}`;
}

export async function recordFileDelete(sql: Sql, row: FileDeleteAudit): Promise<void> {
  const actor = clean(row.actor, 120) || "app";
  const reason = clean(row.reason, 200) || "explicit";
  const key = row.key.replace(/[^a-zA-Z0-9]/g, "").slice(0, 64);
  const shopId = clean(row.shopId ?? "", 80);
  console.error(fileDeleteLine({ shopId, actor, reason, key }));
  if (!shopId || !key) return;
  try {
    const reg = await sql.query<{ t: string | null }>(`select to_regclass('public.file_delete_audit')::text as t`);
    if (!reg[0]?.t) return;
    await sql.query(
      `with cfg as (select set_config('crok.shop_id', $1, true))
       insert into file_delete_audit (shop_id, actor, reason, object_key)
       select $1, $2, $3, $4 from cfg`,
      [shopId, actor, reason, key],
    );
  } catch (err) {
    console.error("[file-delete]", err instanceof Error ? err.message : err);
  }
}
