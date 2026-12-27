/**
 * Offices printed in the proposal header. The shop's main office leads.
 * Other offices follow in their existing order, and only when an owner or
 * admin checked Show on estimate (the proposal's own office still joins that
 * list when it is not the main office). The list is current shop settings.
 * A revision snapshot is not rewritten.
 */
import type { Query } from "./accounting-core.ts";
import { lookupProposalOfficeId } from "./job-office-match.ts";
import { proposalHeaderOffices, type ProposalOfficePick } from "./proposal-layout-core.ts";

function on(v: unknown): boolean {
  return v === true || v === "t" || v === "true" || v === 1;
}

/**
 * Offices for one shop, in header order. Another shop's rows are not read.
 * A missing table or column leaves the header as it was.
 */
export async function loadProposalHeaderOffices(
  q: Query,
  shopId: string,
  projectId: number | null,
  number: string,
): Promise<ReturnType<typeof proposalHeaderOffices>> {
  const shop = shopId.trim();
  if (!shop) return [];
  let generatingId: number | null = null;
  if (projectId != null && number.trim()) {
    try {
      generatingId = await lookupProposalOfficeId(q, projectId, number, shop);
    } catch {
      generatingId = null;
    }
  }
  try {
    const ready = await q<{ t: string | null }>(`select to_regclass('public.office_locations') as t`);
    if (!ready[0]?.t) return [];
    const flag = await q<{ n: string | null }>(
      `select column_name as n from information_schema.columns
        where table_schema = 'public' and table_name = 'office_locations' and column_name = 'show_on_estimate'`,
    );
    const mainFlag = await q<{ n: string | null }>(
      `select column_name as n from information_schema.columns
        where table_schema = 'public' and table_name = 'office_locations' and column_name = 'is_main'`,
    );
    const show = flag[0]?.n ? "show_on_estimate" : "false";
    const main = mainFlag[0]?.n ? "is_main" : "false";
    const rows = await q<{
      id: number;
      name: string | null;
      address_line1: string | null;
      address_line2: string | null;
      city: string | null;
      region: string | null;
      postal_code: string | null;
      country: string | null;
      phone: string | null;
      active: unknown;
      sort_order: number | null;
      show_on_estimate: unknown;
      is_main: unknown;
    }>(
      `select id, name, address_line1, address_line2, city, region, postal_code, country, phone,
              active, sort_order, ${show} as show_on_estimate, ${main} as is_main
         from office_locations
        where shop_id = $1
        order by sort_order, id`,
      [shop],
    );
    const offices: ProposalOfficePick[] = rows.map((row) => ({
      id: Number(row.id),
      name: row.name ?? "",
      address1: row.address_line1,
      address2: row.address_line2,
      city: row.city,
      region: row.region,
      postalCode: row.postal_code,
      country: row.country,
      phone: row.phone,
      showOnEstimate: on(row.show_on_estimate),
      active: row.active == null ? true : on(row.active),
      sortOrder: Number(row.sort_order ?? 0),
      isMain: on(row.is_main),
    }));
    return proposalHeaderOffices(offices, generatingId);
  } catch {
    return [];
  }
}
