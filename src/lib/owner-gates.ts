/**
 * Diagnostics > Deploys > Approvals. Software owner only.
 * Approve a merge (one pull request at one exact head commit) or a deploy (one commit, staging or
 * production). Each approval spends a step-up grant: passkey first, then a secure email link, then the
 * authenticator. SMS is never offered.
 */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { authMiddleware } from "@/lib/auth/middleware";
import type { MajorProof, MfaMethod } from "@/lib/auth/mfa-methods-core";
import { DiagnosticsForbiddenError } from "@/lib/install-ops";

export type MergeApprovalRow = {
  id: string;
  pr: number;
  headSha: string;
  method: MfaMethod;
  approvedAt: string;
  statusPosted: boolean;
  statusNote: string;
  revokedAt: string | null;
};

export type DeployApprovalRow = {
  id: string;
  sha: string;
  target: "staging" | "production";
  method: MfaMethod;
  approvedAt: string;
  usedAt: string | null;
  usedNote: string;
  revokedAt: string | null;
};

export type OwnerGatesView =
  | { allowed: false }
  | {
      allowed: true;
      stepUpOn: boolean;
      readTokenSet: boolean;
      statusTokenSet: boolean;
      deployApprovalRequired: boolean;
      openPulls: { number: number; title: string; headSha: string; url: string }[];
      merges: MergeApprovalRow[];
      deploys: DeployApprovalRow[];
      healthyStagingShas: string[];
      tableError: string | null;
    };

export type OwnerGateResult = { ok: true; proof: MajorProof | null; note: string };

/**
 * Diagnostics read gate, then the software-owner account. A business owner or admin who can open
 * Deploys is told the tab is not theirs (read) and gets 403 on any approval (write).
 */
export async function gateOwner(userId: string): Promise<{ allowed: boolean; email: string }> {
  const { assertDiagnosticsRead } = await import("@/lib/install-ops.server");
  const seat = await assertDiagnosticsRead(userId);
  const { getSql } = await import("@/lib/db");
  const sql = await getSql();
  const who = await sql.query<{ email: string }>(`select coalesce(email, '') as email from "user" where id = $1`, [userId]);
  const email = who[0]?.email ?? "";
  const { ownerEmails } = await import("@/lib/shop");
  const { isGateApprover } = await import("@/lib/owner-gates-core");
  return { allowed: seat.softwareOwner === true && isGateApprover(email, ownerEmails()), email };
}

export async function assertGateOwner(userId: string): Promise<string> {
  const gate = await gateOwner(userId);
  if (!gate.allowed) {
    const { setResponseStatus } = await import("@tanstack/react-start/server");
    setResponseStatus(403);
    throw new DiagnosticsForbiddenError();
  }
  return gate.email;
}

export const getOwnerGates = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<OwnerGatesView> => {
    const gate = await gateOwner(context.userId);
    if (!gate.allowed) return { allowed: false };
    const { loadOwnerGates } = await import("@/lib/owner-gates.server");
    return loadOwnerGates();
  });

const sha = z.string().trim().toLowerCase().regex(/^[0-9a-f]{40}$/);

const mergeInput = z.object({
  pr: z.number().int().positive().max(999_999),
  headSha: sha,
  grantId: z.string().max(80),
});

export const approveMerge = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => mergeInput.parse(input))
  .handler(async ({ context, data }): Promise<OwnerGateResult> => {
    const email = await assertGateOwner(context.userId);
    const { getRequest } = await import("@tanstack/react-start/server");
    let origin = "";
    try {
      origin = new URL(getRequest().url).origin;
    } catch {
      origin = "";
    }
    const { approveMergeAt } = await import("@/lib/owner-gates.server");
    // The status link is kept only when this origin is https (ownerStatusBody).
    return approveMergeAt(context.userId, email, data.pr, data.headSha, data.grantId, origin);
  });

const deployInput = z.object({
  sha,
  target: z.enum(["staging", "production"]),
  grantId: z.string().max(80),
});

export const approveDeploy = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => deployInput.parse(input))
  .handler(async ({ context, data }): Promise<OwnerGateResult> => {
    const email = await assertGateOwner(context.userId);
    const { approveDeployAt } = await import("@/lib/owner-gates.server");
    return approveDeployAt(context.userId, email, data.sha, data.target, data.grantId);
  });
