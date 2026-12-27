import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { shopIdFor } from "@/lib/access";
import { approverWithLabel } from "@/lib/approval-actor";
import { fanoutApproval } from "@/lib/approval-notify";
import type { Approver } from "@/lib/approvals-core";
import type { Query } from "@/lib/approvals-settings";
import { authMiddleware } from "@/lib/auth/middleware";
import { noteChange } from "@/lib/changelog";
import { getSql, withTransaction } from "@/lib/db";
import { formatPtoHours } from "@/lib/pto-core";
import { decidePtoFor, listPtoForApprover, myPtoFor, requestPtoFor, type MyPto } from "@/lib/pto-db";

/**
 * Vacation requests. The signed-in person asks from the home screen.
 * Their manager approves or denies. Owners and admins can still decide, and
 * nobody decides their own request. Approved days are black bars on Labor.
 */

const dateZ = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export type { MyPto, PtoRequestRow } from "@/lib/pto-db";

async function qOf(): Promise<Query> {
  const sql = await getSql();
  return (text, params) => sql.query(text, params);
}

async function approver(userId: string): Promise<{ q: Query; a: Approver }> {
  const [shopId, q] = await Promise.all([shopIdFor(userId), qOf()]);
  const { shopAccessFor } = await import("@/lib/access");
  const me = await shopAccessFor(userId);
  return { q, a: await approverWithLabel(q, userId, shopId, me) };
}

export const getMyPto = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<MyPto> => {
    const q = await qOf();
    const shopId = await shopIdFor(context.userId);
    return myPtoFor(q, context.userId, shopId);
  });

export const requestPto = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({ start: dateZ, end: dateZ, note: z.string().max(500).optional() }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const shopId = await shopIdFor(context.userId);
    const saved = await withTransaction(async (tx) => {
      const q: Query = (text, params) => tx.query(text, params);
      return requestPtoFor(q, context.userId, shopId, { start: data.start, end: data.end, note: data.note ?? "" });
    });
    await noteChange(context.userId, "time", `{who} requested PTO ${saved.start} to ${saved.end} (${formatPtoHours(saved.hours)} h).`);
    await fanoutApproval({
      shopId,
      kind: "pto",
      phase: "request",
      title: `PTO ${saved.start} to ${saved.end}`,
      detail: `${formatPtoHours(saved.hours)} h`,
      amount: saved.hours,
      subjectUserId: context.userId,
      id: saved.id,
    });
    return { ok: true as const, id: saved.id, hours: saved.hours };
  });

export const listPtoApprovals = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ view: z.enum(["pending", "approved", "denied"]).default("pending") }).parse(input ?? {}))
  .handler(async ({ context, data }) => {
    const { q, a } = await approver(context.userId);
    return { requests: await listPtoForApprover(q, a, data.view) };
  });

export const decidePto = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({
      id: z.number().int().positive(),
      decision: z.enum(["approved", "denied"]),
      reason: z.string().max(500).optional(),
    }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const { a } = await approver(context.userId);
    const saved = await withTransaction(async (tx) => {
      const q: Query = (text, params) => tx.query(text, params);
      return decidePtoFor(q, a, data.id, data.decision, data.reason ?? "");
    });
    const verb = data.decision === "approved" ? "approved" : "denied";
    await noteChange(context.userId, "approvals", `{who} ${verb} PTO for ${saved.name} (${saved.start} to ${saved.end}).`);
    await fanoutApproval({
      shopId: a.shopId,
      kind: "pto",
      phase: data.decision === "approved" ? "approved" : "rejected",
      title: `PTO ${saved.start} to ${saved.end}`,
      detail: `${formatPtoHours(saved.hours)} h`,
      amount: saved.hours,
      subjectUserId: saved.userId,
      id: data.id,
    });
    return { ok: true as const };
  });
