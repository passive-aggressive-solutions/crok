/**
 * Which shop a person sees when they have more than one active seat.
 * Keep this in step with src/lib/shop-seat.ts (a test compares the two).
 *
 * 1. Sample and debugging-era shops are never chosen (sample-owner,
 *    sample-lexington, and any shop id that starts with dindustri).
 * 2. A shop with business data wins over an empty one. Business data is a job or
 *    estimate (projects), a field job, a recruiting post, a CRM account, or a
 *    customer. People, roles, and module access are not business data.
 * 3. If that still ties, the most recently adopted real seat wins (the higher
 *    employee id).
 *
 * Lists read only the chosen shop. Rows from the other seats are not merged in.
 */

export const SAMPLE_SHOP_IDS = ["sample-owner", "sample-lexington"];

/** Sample shops and the debugging-era dindustri* tenants. Never a person's shop. */
export function isSampleShopId(shopId) {
  const id = String(shopId ?? "").trim();
  if (!id) return false;
  if (SAMPLE_SHOP_IDS.includes(id)) return true;
  return /^dindustri/i.test(id);
}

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

/**
 * @param {Array<{ shopId: string, employeeId: number, hasData: boolean }>} seats
 */
export function chooseShopSeat(seats) {
  const real = seats.filter((seat) => !isSampleShopId(seat.shopId));
  if (!real.length) return null;
  const ranked = [...real].sort((a, b) => {
    if (a.hasData !== b.hasData) return a.hasData ? -1 : 1;
    return b.employeeId - a.employeeId;
  });
  return ranked[0] ?? null;
}
