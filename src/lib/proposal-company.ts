import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { shopIdFor } from "@/lib/access";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql } from "@/lib/db";
import { ensureCompanyTables } from "@/lib/company";
import { getJob } from "@/lib/jobs";
import { loadProposalHeaderOffices } from "@/lib/proposal-header-offices";
import {
  letterheadContactLines,
  proposalCompanyName,
  type LetterheadContact,
  type ProposalHeaderOffice,
} from "@/lib/proposal-layout-core";

export type ProposalCompany = {
  name: string;
  shopId: string;
  display: string;
  contactLines: string[];
  /** Current office settings. A saved revision snapshot is not changed. */
  headerOffices: ProposalHeaderOffice[];
};

/**
 * The shop's company record from CROKPIT Settings (COMPANY, SHOP ID), read
 * server-side for the printed proposal. Address and phone come from this
 * shop's main office when those fields are filled. The header prints that
 * office as the first office block. These contact lines are only the fallback
 * when the shop has no offices. There is no website column.
 */
export const getProposalCompany = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ ref: z.string().min(1).max(80).optional() }).parse(input ?? {}))
  .handler(async ({ context, data }): Promise<ProposalCompany> => {
    const sql = await getSql();
    await ensureCompanyTables(sql);
    const rows = await sql.query<{ name: string; shop_id: string }>(`select name, shop_id from company where id = 1`);
    const name = rows[0]?.name?.trim() ?? "";
    const shopId = rows[0]?.shop_id?.trim() ?? "";
    const callerShop = await shopIdFor(context.userId).catch(() => shopId);
    const shop = callerShop || shopId;
    const contact = await mainOfficeContact(sql, shop);
    const headerOffices = await headerOfficesFor(sql, shop, data.ref);
    return {
      name,
      shopId,
      display: proposalCompanyName({ name, shopId }),
      contactLines: letterheadContactLines(contact),
      headerOffices,
    };
  });

/**
 * Live header offices for this estimate. The same read is used for a revision
 * preview: the snapshot does not store offices, and this does not write one.
 */
async function headerOfficesFor(
  sql: Awaited<ReturnType<typeof getSql>>,
  shopId: string,
  ref: string | undefined,
): Promise<ProposalHeaderOffice[]> {
  let projectId: number | null = null;
  let number = "";
  if (ref) {
    try {
      const job = await getJob({ data: { ref } });
      projectId = job.id;
      number = job.number;
    } catch {
      projectId = null;
    }
  }
  try {
    return await loadProposalHeaderOffices((text, params) => sql.query(text, params), shopId, projectId, number);
  } catch {
    return [];
  }
}

async function mainOfficeContact(sql: Awaited<ReturnType<typeof getSql>>, shopId: string): Promise<LetterheadContact> {
  if (!shopId) return {};
  try {
    const rows = await sql.query<{
      address_line1: string | null;
      address_line2: string | null;
      city: string | null;
      region: string | null;
      postal_code: string | null;
      country: string | null;
      phone: string | null;
    }>(
      `select address_line1, address_line2, city, region, postal_code, country, phone
         from office_locations
        where shop_id = $1 and is_main
        limit 1`,
      [shopId],
    );
    const row = rows[0];
    if (!row) return {};
    return {
      address1: row.address_line1,
      address2: row.address_line2,
      city: row.city,
      region: row.region,
      postalCode: row.postal_code,
      country: row.country,
      phone: row.phone,
    };
  } catch {
    return {};
  }
}
