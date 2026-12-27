/**
 * Denial and refusal audit that survives a rolled-back request.
 *
 * Vault writes run in one shop transaction. A denied action or a refused upload
 * writes its drawing_events row and then throws, so the transaction rolls back
 * and the row would be lost. record() also notes the row here. When the request
 * transaction fails, withDenialAudit writes the noted rows again in a separate,
 * committed transaction. When the request commits, the row is already there and
 * nothing is written twice.
 */
import type { Sql } from "../db.ts";

export type DenialRow = {
  shopId: string;
  drawingId: string | number | null;
  revisionId: string | number | null;
  action: string;
  actor: string;
  detail: string;
};

/** Actions that are written even when the request transaction rolls back. */
export function isDenialAction(action: string): boolean {
  return action === "denied" || action.endsWith(".denied") || action === "upload.refused";
}

const pending = new WeakMap<object, DenialRow[]>();

/** Called by the event writers after the in-transaction insert. */
export function noteDenial(sql: Sql, row: DenialRow): void {
  const list = pending.get(sql as object);
  if (list) list.push(row);
}

export async function writeDenialRows(sql: Sql, rows: readonly DenialRow[]): Promise<void> {
  for (const row of rows) {
    // A drawing or revision that is gone after the rollback is kept out of the foreign key.
    await sql.query(
      `insert into drawing_events (shop_id, drawing_id, revision_id, action, actor, detail)
       values (
         $1,
         (select id from drawings where id = $2::bigint and shop_id = $1),
         (select id from drawing_revisions where id = $3::bigint and shop_id = $1),
         $4, $5, $6
       )`,
      [row.shopId, row.drawingId == null ? null : String(row.drawingId), row.revisionId == null ? null : String(row.revisionId), row.action, row.actor, row.detail.slice(0, 500)],
    );
  }
}

/**
 * Run one request transaction through `scope`. If it throws and `rollsBack` is true,
 * the denial rows noted inside it are written by a second `scope` call that commits.
 * `rollsBack` is false on the in-process preview database, which has no rollback.
 */
export async function withDenialAudit<T>(
  scope: <R>(fn: (tx: Sql) => Promise<R>) => Promise<R>,
  fn: (tx: Sql) => Promise<T>,
  opts: {
    rollsBack: boolean;
    /** A denial that threw without writing its own row, such as a bare DrawingForbidden. */
    fallback?: (err: unknown) => DenialRow | null;
    onAuditError?: (err: unknown) => void;
  },
): Promise<T> {
  const seen: DenialRow[] = [];
  try {
    return await scope((tx) => {
      pending.set(tx as object, seen);
      return fn(tx);
    });
  } catch (err) {
    const rows = opts.rollsBack ? [...seen] : [];
    if (!seen.length) {
      const extra = opts.fallback?.(err);
      if (extra) rows.push(extra);
    }
    if (rows.length) {
      try {
        await scope((tx) => writeDenialRows(tx, rows));
      } catch (auditErr) {
        opts.onAuditError?.(auditErr);
      }
    }
    throw err;
  }
}
