/**
 * Which shop a person sees when they have more than one active seat.
 *
 * 1. Sample and debugging-era shops are never chosen. That is `sample-owner`,
 *    `sample-lexington`, and any shop id that starts with `dindustri`.
 * 2. A shop with business data wins over an empty one. Business data is a job or
 *    estimate (`projects`), a field job, a recruiting post, a CRM account, or a
 *    customer. People, roles, and module access are not business data.
 * 3. If that still ties, the most recently adopted real seat wins (the higher
 *    employee id). There is no adopted-at column; the employee id is the
 *    bookkeeping for that.
 *
 * A person whose only seats are sample shops gets no seat from this rule.
 * The software owner with a blank active shop is handled in `resolvedShopId`:
 * that account lands on shop 10000 when that company exists.
 *
 * The chosen shop is the only shop those lists read. Rows from the other seats
 * are not merged in.
 */

export const SAMPLE_SHOP_IDS = ["sample-owner", "sample-lexington"] as const;

/** Sample shops and the debugging-era `dindustri*` tenants. Never a person's shop. */
export function isSampleShopId(shopId: string): boolean {
  const id = shopId.trim();
  if (!id) return false;
  if ((SAMPLE_SHOP_IDS as readonly string[]).includes(id)) return true;
  return /^dindustri/i.test(id);
}

export type ShopSeat = {
  shopId: string;
  employeeId: number;
  role: string;
  hasData: boolean;
};

/** Same text as scripts/shop-seat.mjs. A test fails if the two copies drift. */
export const SHOP_SEAT_SQL = `select e.id as employee_id, e.shop_id, e.role,
       (
         exists (select 1 from projects p where p.user_id = e.shop_id)
         or exists (select 1 from field_jobs f where f.shop_id = e.shop_id)
         or exists (select 1 from recruit_job r where r.shop_id = e.shop_id)
         or exists (select 1 from crm_accounts c where c.shop_id = e.shop_id)
         or exists (select 1 from acct_customers a where a.shop_id = e.shop_id)
       ) as has_data
  from employees e
 where e.active = true
   and (
     ($1::text <> '' and lower(e.email) = $1)
     or e.user_id = $2
   )`;

export function chooseShopSeat<T extends { shopId: string; employeeId: number; hasData: boolean }>(seats: T[]): T | null {
  const real = seats.filter((seat) => !isSampleShopId(seat.shopId));
  if (!real.length) return null;
  const ranked = [...real].sort((a, b) => {
    if (a.hasData !== b.hasData) return a.hasData ? -1 : 1;
    return b.employeeId - a.employeeId;
  });
  return ranked[0] ?? null;
}
