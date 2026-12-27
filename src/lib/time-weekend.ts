/**
 * Weekend OT is one switch for the whole shop. It is off unless an owner or
 * admin turns it on. Everyone else may only read it.
 * The pay rule itself lives in time-week.ts.
 */
import type { Query } from "./approvals-settings.ts";

export const WEEKEND_OT_FORBIDDEN = "Only an owner or admin can change Weekend OT.";

export function canEditWeekendOt(me: { isOwner?: boolean; role?: string }): boolean {
  if (me.isOwner) return true;
  const role = String(me.role ?? "").trim().toLowerCase();
  return role === "owner" || role === "admin";
}

export async function readShopWeekendOt(q: Query, shopId: string): Promise<boolean> {
  const rows = await q<{ weekend_ot: boolean }>(
    `select weekend_ot from time_shop_settings where shop_id = $1`,
    [shopId],
  );
  if (!rows[0]) return false;
  return rows[0].weekend_ot === true;
}

/**
 * Write the shop switch when the caller is allowed and the value actually changes.
 * Saving a clock style that echoes the current switch does not require the role.
 */
export async function assertWeekendOtChange(
  q: Query,
  me: { isOwner?: boolean; isDeveloper?: boolean; role?: string },
  shopId: string,
  next: boolean,
): Promise<void> {
  const current = await readShopWeekendOt(q, shopId);
  if (next === current) return;
  if (!canEditWeekendOt(me)) throw new Error(WEEKEND_OT_FORBIDDEN);
  await q(
    `insert into time_shop_settings (shop_id, weekend_ot) values ($1, $2)
     on conflict (shop_id) do update set weekend_ot = excluded.weekend_ot`,
    [shopId, next],
  );
}
