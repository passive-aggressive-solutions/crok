/**
 * Sample-shop offices. created_by is a sample user id, never a real person.
 * Existing sample offices are set to America/New_York. Other shops are not written.
 */

const SAMPLE_OFFICES = [
  ["sample-owner", "sample-owner"],
  ["sample-lexington", "sample-lex-owner"],
];

/**
 * @param {(text: string, params?: unknown[]) => Promise<Record<string, unknown>[]>} q
 */
export async function ensureSampleOffices(q) {
  const ready = await q(`select to_regclass('public.office_locations') as t`);
  if (!ready[0]?.t) return;
  const zoneCol = await q(
    `select 1 as ok from information_schema.columns
      where table_schema = 'public' and table_name = 'office_locations' and column_name = 'time_zone'`,
  );
  const hasZone = Boolean(zoneCol[0]);
  for (const pair of SAMPLE_OFFICES) {
    const shopId = pair[0] ?? "";
    const actor = pair[1] ?? "";
    const existing = await q(`select id from office_locations where shop_id = $1`, [shopId]);
    if (!existing.length) {
      if (hasZone) {
        await q(
          `insert into office_locations (
             shop_id, name, is_main, active, sort_order, time_zone, created_by, updated_by
           ) values ($1, 'Main office', true, true, 0, 'America/New_York', $2, $2)`,
          [shopId, actor],
        );
      } else {
        await q(
          `insert into office_locations (
             shop_id, name, is_main, active, sort_order, created_by, updated_by
           ) values ($1, 'Main office', true, true, 0, $2, $2)`,
          [shopId, actor],
        );
      }
      continue;
    }
    if (hasZone) {
      await q(`update office_locations set time_zone = 'America/New_York' where shop_id = $1`, [
        shopId,
      ]);
    }
  }
}
