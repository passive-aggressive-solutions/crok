/**
 * Owner/Admin switch for public resume intake. Stored on the existing company_module
 * row `recruit_seeker_resumes` (no migration). No row means off.
 */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { authMiddleware } from "@/lib/auth/middleware";
import { noteChange } from "@/lib/changelog";
import { getSql } from "@/lib/db";
import { installOpsFor } from "@/lib/install-ops.server";
import {
  SEEKER_RESUME_MODULE_ID,
  UPSERT_SEEKER_RESUME_SQL,
  canSetSeekerResumeIntake,
  readAcceptSeekerResumes,
} from "@/lib/seeker-resume-core";

async function allowed(userId: string): Promise<boolean> {
  const sql = await getSql();
  const who = await sql.query<{ email: string }>(`select coalesce(email, '') as email from "user" where id = $1`, [userId]);
  return canSetSeekerResumeIntake(await installOpsFor(userId, who[0]?.email ?? ""));
}

export const getSeekerResumeIntake = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<{ accept: boolean }> => {
    if (!(await allowed(context.userId))) throw new Error("Only an owner or admin can change job-seeker resumes.");
    return { accept: await readAcceptSeekerResumes(await getSql()) };
  });

export const setSeekerResumeIntake = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .inputValidator(z.object({ accept: z.boolean() }))
  .handler(async ({ context, data }): Promise<{ accept: boolean }> => {
    if (!(await allowed(context.userId))) throw new Error("Only an owner or admin can change job-seeker resumes.");
    const sql = await getSql();
    const before = await readAcceptSeekerResumes(sql);
    if (before !== data.accept) {
      await sql.query(UPSERT_SEEKER_RESUME_SQL, [SEEKER_RESUME_MODULE_ID, data.accept]);
      await noteChange(
        context.userId,
        "recruit",
        `{who} turned job-seeker resumes ${data.accept ? "on" : "off"}.`,
      );
    }
    return { accept: data.accept };
  });
