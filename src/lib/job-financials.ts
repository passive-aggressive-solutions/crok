import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { shopAccessFor, shopIdFor } from "@/lib/access";
import { shopUserIds, type Query } from "@/lib/accounting-core";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql } from "@/lib/db";
import { isOwnerEmail } from "@/lib/shop";
import { JOB_FINANCIALS_FORBIDDEN, readJobFinancials, shopToday, type JobFinancialsPanel } from "@/lib/job-financials-core";

/**
 * Job financials. Signed in, shop-scoped, and refused for anyone who is not
 * the job's project manager, a manager, an admin, an owner, or the software owner.
 * The refusal carries no amounts.
 */
export const getJobFinancials = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ fieldJobId: z.number().int().positive() }).parse(input))
  .handler(async ({ context, data }): Promise<JobFinancialsPanel> => {
    const [me, shopId, sql] = await Promise.all([shopAccessFor(context.userId), shopIdFor(context.userId), getSql()]);
    const q = ((text: string, params?: unknown[]) => sql.query(text, params ?? [])) as Query;
    const [users, emailRows] = await Promise.all([
      shopUserIds(q, { userId: context.userId, shopId, canEdit: false }),
      sql.query<{ email: string }>(`select coalesce(email, '') as email from "user" where id = $1`, [context.userId]),
    ]);
    return readJobFinancials(q, {
      shopUserIds: users,
      fieldJobId: data.fieldJobId,
      asOf: shopToday(),
      viewer: {
        userId: context.userId,
        employeeId: me.employeeId,
        role: me.role,
        isManager: me.isManager === true,
        isOwner: me.isOwner || isOwnerEmail(emailRows[0]?.email ?? ""),
      },
    });
  });

/** Project complete for the jobs this person may see. Other jobs are left out, with no amounts. */
export const listJobPieMarks = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({ jobIds: z.array(z.number().int().positive()).max(80) }).parse(input),
  )
  .handler(async ({ context, data }): Promise<{ id: number; projectComplete: number | null }[]> => {
    if (!data.jobIds.length) return [];
    const [me, shopId, sql] = await Promise.all([shopAccessFor(context.userId), shopIdFor(context.userId), getSql()]);
    const q = ((text: string, params?: unknown[]) => sql.query(text, params ?? [])) as Query;
    const [users, emailRows] = await Promise.all([
      shopUserIds(q, { userId: context.userId, shopId, canEdit: false }),
      sql.query<{ email: string }>(`select coalesce(email, '') as email from "user" where id = $1`, [context.userId]),
    ]);
    const viewer = {
      userId: context.userId,
      employeeId: me.employeeId,
      role: me.role,
      isManager: me.isManager === true,
      isOwner: me.isOwner || isOwnerEmail(emailRows[0]?.email ?? ""),
    };
    const asOf = shopToday();
    const out: { id: number; projectComplete: number | null }[] = [];
    for (const id of data.jobIds) {
      try {
        const panel = await readJobFinancials(q, { shopUserIds: users, fieldJobId: id, asOf, viewer });
        out.push({ id, projectComplete: panel.projectComplete });
      } catch (err) {
        if (err instanceof Error && (err.message === JOB_FINANCIALS_FORBIDDEN || /not on this shop/i.test(err.message))) continue;
        throw err;
      }
    }
    return out;
  });
