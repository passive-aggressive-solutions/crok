/**
 * Diagnostics > Cluster > CROK membership. Software owner only.
 * List every Proxmox guest with its membership check, and sign or revoke the notes line.
 * Sign and revoke spend a "cluster.membership" step-up grant before anything is written.
 */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { authMiddleware } from "@/lib/auth/middleware";
import { DiagnosticsForbiddenError } from "@/lib/install-ops";
import type { MajorProof } from "@/lib/auth/mfa-methods-core";
import type { GuestKind } from "@/lib/guest-membership-core";

export type MembershipGuestRow = {
  id: string;
  node: string;
  vmid: number;
  kind: GuestKind;
  name: string;
  status: string;
  cpuPct: number | null;
  memUsedGb: number | null;
  memTotalGb: number | null;
  member: boolean;
  check: "member" | "missing" | "invalid" | "unread";
  module: string | null;
  version: string | null;
  issuedAt: string | null;
  note: string | null;
};

export type MembershipAdmin = {
  cluster: string;
  reachable: boolean;
  publicKeySet: boolean;
  publicKeyValid: boolean;
  signingKeySet: boolean;
  notesTokenSet: boolean;
  guests: MembershipGuestRow[];
};

export type MembershipResult = {
  ok: true;
  proof: MajorProof | null;
  results: { node: string; vmid: number; ok: boolean; error: string | null }[];
};

/** Diagnostics read gate, then the software-owner check. Anyone else is 403. */
async function assertOps(userId: string): Promise<void> {
  const { assertDiagnosticsRead } = await import("@/lib/install-ops.server");
  const seat = await assertDiagnosticsRead(userId);
  if (seat.softwareOwner !== true) {
    const { setResponseStatus } = await import("@tanstack/react-start/server");
    setResponseStatus(403);
    throw new DiagnosticsForbiddenError();
  }
}

export const getGuestMembership = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<MembershipAdmin> => {
    await assertOps(context.userId);
    const { loadMembershipAdmin } = await import("@/lib/guest-membership-admin.server");
    return loadMembershipAdmin();
  });

const target = z.object({
  node: z.string().regex(/^[A-Za-z0-9._-]{1,64}$/),
  vmid: z.number().int().positive().max(999_999_999),
  kind: z.enum(["lxc", "qemu"]),
  module: z.string().max(48).optional(),
  version: z.string().max(32).optional(),
});

const changeInput = z.object({
  targets: z.array(target).min(1).max(60),
  grantId: z.string().max(80).optional(),
});

export const signGuestMembers = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => changeInput.parse(input))
  .handler(async ({ context, data }): Promise<MembershipResult> => {
    await assertOps(context.userId);
    const { changeMembership } = await import("@/lib/guest-membership-admin.server");
    return changeMembership(context.userId, "sign", data.targets, data.grantId ?? "");
  });

export const revokeGuestMembers = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => changeInput.parse(input))
  .handler(async ({ context, data }): Promise<MembershipResult> => {
    await assertOps(context.userId);
    const { changeMembership } = await import("@/lib/guest-membership-admin.server");
    return changeMembership(context.userId, "revoke", data.targets, data.grantId ?? "");
  });
