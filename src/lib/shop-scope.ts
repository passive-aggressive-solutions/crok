import { dbSource, withTransaction } from "./db.ts";
import type { Sql } from "./db.ts";

/** Query shape the desks pass around. Same as approvals-settings Query. */
type Query = <T = Record<string, unknown>>(text: string, params?: unknown[]) => Promise<T[]>;

/**
 * Run one transaction as a single shop.
 * Row security on the Windows tables is forced, including for the table owner.
 * An empty shop id matches no rows.
 */
export async function withShopScope<T>(shopId: string, userId: string, fn: (tx: Sql) => Promise<T>): Promise<T> {
  const shop = shopId.trim();
  const user = userId.trim();
  return withTransaction(async (tx) => {
    const local = dbSource === "postgres";
    await tx.query(`select set_config('crok.shop_id', $1, $2), set_config('crok.user_id', $3, $2)`, [shop, local, user]);
    try {
      return await fn(tx);
    } finally {
      if (!local) {
        await tx.query(`select set_config('crok.shop_id', '', false), set_config('crok.user_id', '', false)`);
      }
    }
  });
}

/**
 * A Query where each statement runs in its own shop transaction.
 * For desks that ran each statement on the pool (autocommit). Commit and
 * failure stay per statement, the same as before, and forced row security sees the shop.
 */
export function shopScopedQuery(shopId: string, userId: string): Query {
  return <T = Record<string, unknown>>(text: string, params?: unknown[]) =>
    withShopScope(shopId, userId, (tx) => tx.query<T>(text, params ?? []));
}

/**
 * One transaction for install-wide rows that have no shop (the live pipeline log).
 * Sets crok.install_scope = 'on'. A shop transaction never sets it, so a shop
 * path cannot read or write those rows.
 */
export async function withInstallScope<T>(fn: (tx: Sql) => Promise<T>): Promise<T> {
  return withTransaction(async (tx) => {
    const local = dbSource === "postgres";
    await tx.query(`select set_config('crok.install_scope', 'on', $1)`, [local]);
    try {
      return await fn(tx);
    } finally {
      if (!local) await tx.query(`select set_config('crok.install_scope', '', false)`);
    }
  });
}
