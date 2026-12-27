import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { shopIdFor } from "@/lib/access";
import { getSql } from "@/lib/db";
import { jobViewMiddleware } from "@/lib/job-scope";
import { getJob } from "@/lib/jobs";
import { siteAddressColumn, SITE_ADDRESS_COLUMNS } from "@/lib/proposal-layout-core";
import { loadProposalParty, type PreparedParty } from "@/lib/proposal-party-core";

export type ProposalPartyResult = {
  /** True when exactly one CRM account in this shop is linked. */
  linked: boolean;
  name: string;
  contactName: string;
  title: string;
  address: string[];
  phone: string;
  email: string;
  lines: string[];
  /** Project or site address stored on the estimate, when a column holds one. */
  siteAddress: string;
};

const empty: ProposalPartyResult = {
  linked: false,
  name: "",
  contactName: "",
  title: "",
  address: [],
  phone: "",
  email: "",
  lines: [],
  siteAddress: "",
};

/**
 * CRM is the source of truth at print time. Revision snapshots do not copy
 * the client, so this does not write anything onto the estimate.
 * The shop id comes from the signed-in caller. The query filters on it.
 */
export const getProposalParty = createServerFn({ method: "GET" })
  .middleware([jobViewMiddleware])
  .validator((input: unknown) => z.object({ ref: z.string().min(1).max(80) }).parse(input))
  .handler(async ({ context, data }): Promise<ProposalPartyResult> => {
    try {
      const job = await getJob({ data: { ref: data.ref } });
      const sql = await getSql();
      const shopId = await shopIdFor(context.actorUserId || context.userId);
      const [party, siteAddress] = await Promise.all([
        loadProposalParty(
          (text, params) => sql.query(text, params),
          {
            shopId,
            clientText: job.clientText || job.client,
            accountId: job.crmAccountId,
            numbers: [job.number, job.estimateNumber ?? ""],
          },
        ).catch(() => null as PreparedParty | null),
        readSiteAddress(sql, context.userId, shopId, job.id),
      ]);
      if (!party) return { ...empty, siteAddress };
      return {
        linked: true,
        name: party.name,
        contactName: party.contactName,
        title: party.title,
        address: party.addressLines,
        phone: party.phone,
        email: party.email,
        lines: party.lines,
        siteAddress,
      };
    } catch {
      return empty;
    }
  });

type Sql = Awaited<ReturnType<typeof getSql>>;

async function columnOn(sql: Sql, table: "projects" | "field_jobs"): Promise<(typeof SITE_ADDRESS_COLUMNS)[number] | null> {
  const found = await sql.query<{ column_name: string }>(
    `select column_name from information_schema.columns
      where table_schema = 'public' and table_name = $1 and column_name = any($2::text[])`,
    [table, [...SITE_ADDRESS_COLUMNS]],
  );
  return siteAddressColumn(found.map((row) => row.column_name));
}

/** A site address only when the estimate (or its field job) already stores one. */
async function readSiteAddress(sql: Sql, userId: string, shopId: string, projectId: number): Promise<string> {
  try {
    const onEstimate = await columnOn(sql, "projects");
    if (onEstimate) {
      const rows = await sql.query<{ site: string | null }>(
        `select ${onEstimate} as site from projects where id = $1 and user_id = $2 limit 1`,
        [projectId, userId],
      );
      const site = String(rows[0]?.site ?? "").trim();
      if (site) return site;
    }
    const onJob = await columnOn(sql, "field_jobs");
    if (!onJob) return "";
    const rows = await sql.query<{ site: string | null }>(
      `select ${onJob} as site from field_jobs
        where source_project_id = $1 and (user_id = $2 or shop_id = $3)
          and btrim(coalesce(${onJob}::text, '')) <> ''
        limit 1`,
      [projectId, userId, shopId],
    );
    return String(rows[0]?.site ?? "").trim();
  } catch {
    return "";
  }
}
