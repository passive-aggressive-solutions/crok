/**
 * One transaction for a major step-up commit: the grant spend and the change share it.
 * Postgres uses a pooled connection. The preview database uses its own transaction.
 * Pass the shop so forced row security sees it (crok.shop_id and crok.user_id are
 * local to this transaction).
 */
import type { Q } from "./auth/mfa-methods-core.ts";
import { dbSource, getPglite, withTransaction } from "./db.ts";

export type ShopScope = { shopId: string; userId: string };

const SCOPE_SQL = `select set_config('crok.shop_id', $1, true), set_config('crok.user_id', $2, true)`;

export async function inShopTransaction<T>(fn: (q: Q) => Promise<T>, scope?: ShopScope): Promise<T> {
  const params = scope ? [scope.shopId.trim(), scope.userId.trim()] : null;
  if (dbSource !== "postgres") {
    const pg = await getPglite();
    return pg.transaction(async (tx) => {
      if (params) await tx.query(SCOPE_SQL, params);
      const q: Q = async <R>(text: string, p?: unknown[]) => (await tx.query<R>(text, p)).rows as R[];
      return fn(q);
    });
  }
  return withTransaction(async (sql) => {
    if (params) await sql.query(SCOPE_SQL, params);
    return fn((text, p) => sql.query(text, p ?? []));
  });
}
