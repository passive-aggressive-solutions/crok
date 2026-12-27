/**
 * Diagnostics > Deploys > Approvals > Coder autonomy. Software owner only.
 * Read: the levels and owner approval categories per company. Write: one company (or the install default),
 * with a passkey step-up.
 */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { authMiddleware } from "@/lib/auth/middleware";
import type { MajorProof } from "@/lib/auth/mfa-methods-core";
import type { AutonomyLevel, OwnerCategory } from "@/lib/coder-autonomy-core";
import { assertGateOwner, gateOwner } from "@/lib/owner-gates";

export type CoderAutonomyView =
  | { allowed: false }
  | {
      allowed: true;
      stepUpOn: boolean;
      rows: { companyKey: string; level: AutonomyLevel; ownerCategories: OwnerCategory[]; updatedAt: string | null; method: string }[];
      companies: { key: string; name: string }[];
      tableError: string | null;
    };

export type CoderAutonomyResult = { ok: true; proof: MajorProof | null; note: string };

export const getCoderAutonomy = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<CoderAutonomyView> => {
    const gate = await gateOwner(context.userId);
    if (!gate.allowed) return { allowed: false };
    const { loadCoderAutonomy } = await import("@/lib/coder-autonomy.server");
    return loadCoderAutonomy();
  });

const saveInput = z.object({
  companyKey: z.string().trim().regex(/^(\*|[A-Za-z0-9_.:-]{1,80})$/),
  level: z.number().int().min(0).max(2),
  categories: z.array(z.enum(["schema", "auth", "packaging", "ui"])).max(4),
  grantId: z.string().max(80),
});

export const setCoderAutonomy = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => saveInput.parse(input))
  .handler(async ({ context, data }): Promise<CoderAutonomyResult> => {
    const email = await assertGateOwner(context.userId);
    const { saveCoderAutonomy } = await import("@/lib/coder-autonomy.server");
    return saveCoderAutonomy(context.userId, email, data.companyKey, data.level, data.categories, data.grantId);
  });
