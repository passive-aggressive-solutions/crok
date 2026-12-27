/**
 * Every part belongs to one office of its company.
 * The person's home office wins. Otherwise the company's main office, then the lowest id.
 */
import type { Q } from "./auth/mfa-methods-core.ts";

export const PART_OFFICE_REQUIRED = "A part needs an office.";

export async function partsHaveOfficeColumn(q: Q): Promise<boolean> {
  const rows = await q<{ n: number }>(
    `select 1 as n from information_schema.columns
      where table_schema = 'public' and table_name = 'parts' and column_name = 'office_id'`,
  );
  return Boolean(rows[0]);
}

/** Office for a new part. Throws when this company has no office. */
export async function partOfficeFor(
  q: Q,
  input: { shopId: string; userId?: string | null; officeId?: number | null },
): Promise<number> {
  const shopId = input.shopId.trim();
  if (!shopId) throw new Error(PART_OFFICE_REQUIRED);
  if (input.officeId != null) {
    const picked = await q<{ id: number }>(
      `select id from office_locations where id = $1 and shop_id = $2`,
      [input.officeId, shopId],
    );
    if (!picked[0]) throw new Error(PART_OFFICE_REQUIRED);
    return Number(picked[0].id);
  }
  if (input.userId) {
    const home = await q<{ id: number }>(
      `select o.id
         from employees e
         join office_locations o on o.id = e.home_office_id and o.shop_id = e.shop_id
        where e.user_id = $1 and e.shop_id = $2
        order by e.id
        limit 1`,
      [input.userId, shopId],
    );
    if (home[0]) return Number(home[0].id);
  }
  const main = await q<{ id: number }>(
    `select id from office_locations where shop_id = $1 and is_main order by id limit 1`,
    [shopId],
  );
  if (main[0]) return Number(main[0].id);
  const anyOffice = await q<{ id: number }>(
    `select id from office_locations where shop_id = $1 order by id limit 1`,
    [shopId],
  );
  if (anyOffice[0]) return Number(anyOffice[0].id);
  throw new Error(PART_OFFICE_REQUIRED);
}

/** After a part row exists, point it at the person's office or the company main office. */
export async function stampPartOffice(q: Q, partId: number, shopId: string, userId?: string | null): Promise<void> {
  const officeId = await partOfficeForInsert(q, shopId, userId);
  if (officeId == null || !partId) return;
  await q(`update parts set office_id = $1 where id = $2 and user_id = $3`, [officeId, partId, shopId]);
}

/** Null when this database has no office column yet. Otherwise an office, or a refusal. */
export async function partOfficeForInsert(
  q: Q,
  shopId: string,
  userId?: string | null,
): Promise<number | null> {
  if (!(await partsHaveOfficeColumn(q))) return null;
  return partOfficeFor(q, { shopId, userId });
}
