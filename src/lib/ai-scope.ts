import { dbSource, withTransaction } from "@/lib/db";
import type { Query } from "@/lib/document-shop";

/**
 * Query the AI library as one shop.
 * Row security is forced, including for the table owner. Each statement runs
 * in its own transaction with crok.shop_id and crok.user_id set locally, so a
 * pooled connection cannot keep the previous shop and a long scan does not
 * hold the connection. An empty setting matches no rows.
 */
export function aiShopQuery(shopId: string, userId: string): Query {
  const shop = shopId.trim();
  const user = userId.trim();
  return async <T>(text: string, params: unknown[] = []) => {
    return withTransaction(async (tx) => {
      const local = dbSource === "postgres";
      await tx.query(`select set_config('crok.shop_id', $1, $2), set_config('crok.user_id', $3, $2)`, [shop, local, user]);
      try {
        return await tx.query<T>(text, params);
      } finally {
        if (!local) {
          await tx.query(`select set_config('crok.shop_id', '', false), set_config('crok.user_id', '', false)`);
        }
      }
    });
  };
}
