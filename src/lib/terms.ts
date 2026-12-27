import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { authMiddleware } from "@/lib/auth/middleware";
import { ACCEPTED_ESTIMATE_LOCK, EstimateLockError, WON_ESTIMATE_LOCK } from "@/lib/accepted-estimate-lock";
import { noteChange } from "@/lib/changelog";
import { getSql } from "@/lib/db";
import { requireTables } from "@/lib/schema-ready";
import { assertCanEditEstimateSetup, estimateSetupShop } from "@/lib/estimate-setup";

export type TermsDoc = {
  id: number;
  title: string;
  body: string;
  isDefault: boolean;
  updatedAt: string;
};

const STARTER_TERMS: { title: string; body: string; isDefault?: boolean }[] = [
  {
    title: "Standard commercial",
    isDefault: true,
    body: `TERMS AND CONDITIONS — STANDARD COMMERCIAL

1. Scope. This proposal covers only the work described. Extra work, hidden conditions, and owner-directed changes are billed as extras.

2. Validity. This proposal is valid for the number of days shown on the proposal, unless withdrawn sooner.

3. Payment. Progress invoices are due net 30. Retainage, if any, is released at substantial completion. Past-due balances accrue 1.5% per month.

4. Schedule. Dates are estimates and depend on access, owner-furnished material, and weather. Delays outside our control extend time and may add cost.

5. Site. Owner provides reasonable access, staging, power, and a safe workplace. We are not responsible for existing conditions we did not create.

6. Materials. Specified items are subject to availability. Equals may be submitted. Stored material billed when received is owner property upon payment.

7. Warranty. Workmanship is warranted for one year from substantial completion. Manufacturer warranties pass through. No warranty for owner-furnished items or abuse.

8. Safety and shutdowns. Outages, lockout, and hot-work permits are scheduled with the owner. Emergency work is time-and-material.

9. Acceptance. A signed proposal, purchase order, or notice to proceed constitutes acceptance of these terms. Conflicting customer terms do not apply unless we sign them.

10. Claims. Claims for extras or delay must be given in writing within ten days of the event.`,
  },
  {
    title: "Lump sum",
    body: `TERMS AND CONDITIONS — LUMP SUM

1. Price. The lump-sum amount is for the scope listed. Quantities on the proposal are for reference only unless marked unit-price.

2. Changes. Additions, deletions, and substitutions require a written change order before the work proceeds. No verbal extras.

3. Allowances. Allowance items are billed at cost plus the stated markup. Unused allowance returns to the owner; overruns are extras.

4. Payment. Monthly progress based on percent complete, net 30. Stored materials billed when received on site or in a bonded warehouse.

5. Retainage. Standard retainage is 5%, reduced to 2.5% at substantial completion, released at final.

6. Concealed conditions. Differing site conditions, code upgrades, and asbestos/lead found after award are extras.

7. Exclusions. Unless listed: design, engineering stamps, permits, bonds, temporary facilities, painting, patching, premium time, and work by others.

8. Acceptance. Signing this proposal is a lump-sum contract for the stated scope only.`,
  },
  {
    title: "Time and material",
    body: `TERMS AND CONDITIONS — TIME AND MATERIAL

1. Rates. Labor, equipment, and material are billed at the rates on this proposal. Rates exclude overtime, shift, and travel unless noted.

2. Time. Portal-to-portal or as agreed. Overtime is 1.5× after 8 hours or 40 hours; double-time Sundays and holidays. Minimum call-out is four hours.

3. Material. Material is billed at cost plus the stated markup, or at list if no cost ticket. Freight, tax, and small tools follow the same markup.

4. Equipment. Company-owned equipment is billed at the published rate. Rentals pass through at cost plus markup.

5. Tickets. Daily tickets are presented for signature. Unsigned tickets after 48 hours are deemed accepted.

6. Not-to-exceed. If an NTE is shown, work stops at that amount until a written release.

7. Payment. Weekly or milestone invoices, net 15. No retainage on T&M unless the owner contract requires it.

8. Warranty. T&M workmanship is warranted 90 days. No warranty on owner-directed methods or used parts.`,
  },
  {
    title: "Unit price",
    body: `TERMS AND CONDITIONS — UNIT PRICE

1. Units. Each line is a unit price for the described measure. The estimated quantity is not a guarantee.

2. Measure. Installed quantity is measured in place by the same method as the takeoff, jointly, or by drawing revision.

3. Over/under. Quantity variance of ±10% keeps the unit price. Outside that band either party may renegotiate the unit.

4. Mobilization. One mobilization is included. Extra trips, phasing, or out-of-sequence work are extras.

5. Payment. Monthly for units installed. Partial units at the same unit price.

6. Changes. New work without a unit on this sheet is T&M or a negotiated unit before it starts.

7. Waste. Cutting waste, fasteners, and consumables are in the unit unless listed separately.

8. Acceptance. Award is for the unit prices. Final contract value = actual measured quantity × unit.`,
  },
  {
    title: "Service and maintenance",
    body: `TERMS AND CONDITIONS — SERVICE AND MAINTENANCE

1. Coverage. Inspections, filters, and tasks listed on the agreement. Repairs found during a visit are quoted or done T&M with approval.

2. Access. Owner keeps equipment accessible and running unless a shutdown is scheduled. Missed visits due to no access are billed.

3. Hours. Straight time during normal shop hours. After-hours, weekend, and holiday rates apply automatically to emergency calls.

4. Parts. Standard wear parts are included only if listed. All other parts are extra.

5. Response. Emergency response target is the next business day unless a faster SLA is purchased.

6. Term. Annual agreement auto-renews unless cancelled in writing 30 days before anniversary.

7. Payment. Annual in advance, or quarterly. Work outside the agreement is net 15.

8. Warranty. Service labor 90 days. Parts follow the manufacturer. No warranty if the owner skips recommended repairs.`,
  },
  {
    title: "Design-build",
    body: `TERMS AND CONDITIONS — DESIGN-BUILD

1. Basis. Price is based on the narrative, sketches, and performance criteria issued at bid. Final drawings may adjust price.

2. Design. We provide shop drawings and coordination. Stamped engineering is extra unless listed.

3. Owner review. Owner has ten business days to review submittals. Delay in review is a schedule extension.

4. Substitutions. Equals that meet performance may be submitted. Specified brand only if written “no equal.”

5. Code. Price assumes current code at bid date. Later amendments are extras.

6. BIM / coordination. One coordination cycle is included. Extra cycles or clash rework caused by others is T&M.

7. Permit. Permit fees and plan-review comments beyond the bid narrative are extras.

8. Acceptance. Notice to proceed authorizes design and procurement. Released material is billable if the job is cancelled.`,
  },
  {
    title: "Prevailing wage",
    body: `TERMS AND CONDITIONS — PREVAILING WAGE / PUBLIC WORK

1. Wage. Labor is priced at the published prevailing wage, fringe, and apprenticeship ratios for the county and trade as of bid day.

2. Certified payroll. We will file certified payroll as required. Owner provides the wage determination and any addenda with the award.

3. Changes. A new wage determination, extra classification, or ratio change after bid is an extra.

4. Hours. Overtime rules follow the public-work statute, not just the shop policy.

5. Bond. Payment and performance bonds, if required, are extra unless listed.

6. Retainage. Public-work retainage statute applies. Prompt-pay interest applies to late approved invoices.

7. Audit. Owner may audit payroll on this job. We keep records per statute.

8. Acceptance. Award is contingent on a matching wage determination. If it differs from bid-day rates, we may withdraw or reprice.`,
  },
  {
    title: "Residential",
    body: `TERMS AND CONDITIONS — RESIDENTIAL

1. Scope. Work is limited to the rooms and items listed. Paint, patch, flooring, and furniture moving are extra unless listed.

2. Selections. Owner selections (fixtures, colors, appliances) are due by the date on the schedule. Late selections delay the job and may add cost.

3. Payment. Deposit as shown, progress at start of rough-in and trim, balance on substantial completion. Cards may add a processing fee.

4. Access. Pets secured, valuables removed, parking for one van. We are not responsible for existing finish damage we did not cause.

5. Hidden work. Rot, knob-and-tube, unpermitted work, and wet conditions found after opening walls are extras, quoted before we proceed.

6. Change orders. Written only. Verbal “while you are here” work is billed T&M.

7. Warranty. One year on our labor. Fixtures and appliances follow the manufacturer. No warranty on owner-supplied material.

8. Right to cancel. If a three-day cancellation notice is required, it is attached. After that, deposits on ordered material are not refundable.`,
  },
  {
    title: "Emergency / after hours",
    body: `TERMS AND CONDITIONS — EMERGENCY / AFTER HOURS

1. Dispatch. This is a premium-time call. Four-hour minimum per trade, portal-to-portal.

2. Rates. Overtime and double-time as published. Supervisor and truck are billed if they roll.

3. Make-safe. First action is to make the system safe. Permanent repair is quoted once the failure is known.

4. Parts. Truck stock is billed from the service list. Special-order parts require approval if over the NTE on the ticket.

5. Access. Owner or agent must be on site or we will not enter. Wait time is billable.

6. Hazardous. Mold, sewage, live-bus unknown, and structural failure may stop work until a specialist is engaged.

7. Payment. Due on completion unless an open account exists. Credit card authorized at dispatch.

8. Warranty. Emergency make-safe is 30 days. Permanent repair follows the T&M or lump-sum terms issued after the visit.`,
  },
  {
    title: "Subcontractor flow-down",
    body: `TERMS AND CONDITIONS — SUBCONTRACT FLOW-DOWN

1. Prime. These terms apply when we are a sub to a prime. Prime-contract flow-down applies only to scope, schedule, and safety — not to our payment.

2. Pay. We are paid for accepted work regardless of whether the owner has paid the prime, except where statute requires otherwise. Pay-if-paid is rejected.

3. Retainage. No greater retainage than the owner holds on our scope.

4. Insurance. We carry the coverages on our certificate. Additional-insured and waiver-of-subrogation as usual. No OCIP/CCIP deduction unless priced.

5. Backcharges. Written notice within 48 hours, with photos and a chance to cure. No backcharge for others’ damage.

6. Schedule. We get a reasonable window and stacked-trade relief. Acceleration is extra.

7. Lien. We may lien per statute. Partial waivers only for amounts actually received.

8. Acceptance. A subcontract that conflicts with this proposal is not accepted until we sign it.`,
  },
];

let ready = false;

export async function ensureTerms() {
  if (ready) return;
  const sql = await getSql();
  await requireTables(sql.query, ["terms_docs"], "Terms");
  ready = true;
}

async function seedIfEmpty(userId: string) {
  const sql = await getSql();
  const have = await sql.query<{ title: string }>(
    "select title from terms_docs where user_id = $1",
    [userId],
  );
  const titles = new Set(have.map((r) => r.title));
  const anyDefault = await sql.query<{ n: number }>(
    "select count(*)::int as n from terms_docs where user_id = $1 and is_default = true",
    [userId],
  );
  let madeDefault = Number(anyDefault[0]?.n ?? 0) > 0;
  for (const doc of STARTER_TERMS) {
    if (titles.has(doc.title)) continue;
    const isDefault = Boolean(doc.isDefault) && !madeDefault;
    if (isDefault) madeDefault = true;
    await sql.query(
      `insert into terms_docs (user_id, title, body, is_default) values ($1, $2, $3, $4)`,
      [userId, doc.title, doc.body, isDefault],
    );
  }
}

export async function prepareTerms(userId: string) {
  await ensureTerms();
  await seedIfEmpty(userId);
}

function mapDoc(r: {
  id: number;
  title: string;
  body: string;
  is_default: boolean;
  updated_at: string;
}): TermsDoc {
  return {
    id: r.id,
    title: r.title,
    body: r.body,
    isDefault: Boolean(r.is_default),
    updatedAt: String(r.updated_at),
  };
}

async function loadTerms(userId: string): Promise<TermsDoc[]> {
  const sql = await getSql();
  const rows = await sql<{
    id: number;
    title: string;
    body: string;
    is_default: boolean;
    updated_at: string;
  }>`
    select id, title, body, is_default, updated_at
    from terms_docs
    where user_id = ${userId}
    order by is_default desc, title
  `;
  return rows.map(mapDoc);
}

export const listTerms = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<TermsDoc[]> => {
    const shopId = await estimateSetupShop(context.userId);
    await prepareTerms(shopId);
    return loadTerms(shopId);
  });

export const getTerms = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ id: z.number() }).parse(input))
  .handler(async ({ context, data }): Promise<TermsDoc | null> => {
    await ensureTerms();
    const shopId = await estimateSetupShop(context.userId);
    const sql = await getSql();
    const rows = await sql<{
      id: number;
      title: string;
      body: string;
      is_default: boolean;
      updated_at: string;
    }>`
      select id, title, body, is_default, updated_at
      from terms_docs
      where id = ${data.id} and user_id = ${shopId}
      limit 1
    `;
    return rows[0] ? mapDoc(rows[0]) : null;
  });

export const upsertTerms = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        id: z.number().optional(),
        title: z.string(),
        body: z.string(),
        isDefault: z.boolean().optional(),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    const shopId = await assertCanEditEstimateSetup(context.userId);
    await prepareTerms(shopId);
    const title = data.title.trim() || "Untitled terms";
    const body = data.body;
    const sql = await getSql();
    if (data.isDefault) {
      await sql`update terms_docs set is_default = false where user_id = ${shopId}`;
    }
    if (data.id) {
      await sql`
        update terms_docs set
          title = ${title},
          body = ${body},
          is_default = ${Boolean(data.isDefault)},
          updated_at = now()
        where id = ${data.id} and user_id = ${shopId}
      `;
      await noteChange(context.userId, "terms", `{who} saved terms ${title}.`);
      return loadTerms(shopId);
    }
    await sql`
      insert into terms_docs (user_id, title, body, is_default)
      values (${shopId}, ${title}, ${body}, ${Boolean(data.isDefault)})
    `;
    await noteChange(context.userId, "terms", `{who} added terms ${title}.`);
    return loadTerms(shopId);
  });

export const deleteTerms = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ id: z.number() }).parse(input))
  .handler(async ({ context, data }) => {
    const shopId = await assertCanEditEstimateSetup(context.userId);
    await ensureTerms();
    const sql = await getSql();
    const locked = await sql<{ status: string }>`
      select status from projects
       where terms_id = ${data.id} and user_id = ${shopId}
         and (status <> 'estimate' or bid_state in ('published', 'accepted'))
    `;
    if (locked.some((row) => row.status === "won")) throw new EstimateLockError(WON_ESTIMATE_LOCK);
    if (locked[0]) throw new Error(ACCEPTED_ESTIMATE_LOCK);
    await sql`update projects set terms_id = null where terms_id = ${data.id} and user_id = ${shopId} and status = 'estimate'`;
    await sql`delete from terms_docs where id = ${data.id} and user_id = ${shopId}`;
    await noteChange(context.userId, "terms", `{who} removed a terms sheet.`);
    return loadTerms(shopId);
  });

export const setDefaultTerms = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ id: z.number() }).parse(input))
  .handler(async ({ context, data }) => {
    const shopId = await assertCanEditEstimateSetup(context.userId);
    await ensureTerms();
    const sql = await getSql();
    await sql`update terms_docs set is_default = false where user_id = ${shopId}`;
    await sql`
      update terms_docs set is_default = true, updated_at = now()
      where id = ${data.id} and user_id = ${shopId}
    `;
    await noteChange(context.userId, "terms", `{who} set the default terms.`);
    return loadTerms(shopId);
  });
