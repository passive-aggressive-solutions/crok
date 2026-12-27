/**
 * Developer tab on Diagnostics > Deploys. Reading is the Diagnostics seat
 * (business owner, software owner, IT admin, developer).
 * Changes are the software owner, IT admin, and developer.
 * Business owner = read. Software owner = write.
 * The runner does not use this file.
 */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql } from "@/lib/db";
import type { Query } from "@/lib/approvals-settings";
import { CoderDeskError, type DeskActor } from "@/lib/coder-desk-core";
import {
  cancelJob,
  createCredential,
  readDesk,
  revokeCredential,
  setSkillEnabled,
  submitJob,
  type CoderDeskView,
} from "@/lib/coder-desk-store";

async function actor(userId: string): Promise<DeskActor & { userId: string; q: Query }> {
  const { diagnosticsSeatFor } = await import("@/lib/install-ops.server");
  const { diagnosticsRead, diagnosticsWrite } = await import("@/lib/install-ops");
  const seat = await diagnosticsSeatFor(userId);
  const sql = await getSql();
  return {
    signedIn: true,
    installOps: diagnosticsRead(seat),
    canWrite: diagnosticsWrite(seat),
    userId,
    q: (text, params) => sql.query(text, params),
  };
}

export const getCoderDesk = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<CoderDeskView> => {
    const who = await actor(context.userId);
    return readDesk(who.q, who);
  });

const TaskInput = z.object({
  task: z.string().max(4_000),
  skills: z.array(z.string().max(64)).max(4).default([]),
  engine: z.enum(["opencode", "aider"]).default("opencode"),
  // Longest tier id is strata-qwen38-flash-125b (24 characters). Unknown values still fall back to Fast.
  tier: z.string().max(32).optional(),
});

export const submitCoderJob = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(TaskInput)
  .handler(async ({ context, data }) => {
    const who = await actor(context.userId);
    // The job's autonomy: the lower of the company level and this person's role ceiling (level 1 when unset).
    const { diagnosticsSeatFor } = await import("@/lib/install-ops.server");
    const { shopIdFor } = await import("@/lib/access");
    const { jobAutonomyFor } = await import("@/lib/coder-autonomy.server");
    const seat = await diagnosticsSeatFor(context.userId);
    const shopId = await shopIdFor(context.userId).catch(() => "");
    const autonomy = await jobAutonomyFor(
      { softwareOwner: seat.softwareOwner === true, role: String(seat.role ?? ""), isDeveloper: seat.isDeveloper === true, canWrite: who.canWrite === true },
      shopId,
    );
    return submitJob(who.q, who, { ...data, autonomy });
  });

export const cancelCoderJob = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ id: z.string().min(1).max(80) }))
  .handler(async ({ context, data }) => {
    const who = await actor(context.userId);
    return cancelJob(who.q, who, data.id);
  });

export const setCoderSkillEnabled = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ slug: z.string().min(1).max(64), enabled: z.boolean() }))
  .handler(async ({ context, data }) => {
    const who = await actor(context.userId);
    return setSkillEnabled(who.q, who, data);
  });

export const createCoderCredential = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ label: z.string().max(80).default("") }))
  .handler(async ({ context, data }) => {
    const who = await actor(context.userId);
    return createCredential(who.q, who, data);
  });

export const revokeCoderCredential = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ id: z.string().min(1).max(80) }))
  .handler(async ({ context, data }) => {
    const who = await actor(context.userId);
    return revokeCredential(who.q, who, data.id);
  });

export { CoderDeskError };
export type { CoderDeskView } from "@/lib/coder-desk-store";
