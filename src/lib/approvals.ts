import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { shopAccessFor, shopIdFor } from "@/lib/access";
import { authMiddleware } from "@/lib/auth/middleware";
import { requireModuleEdit, requireModuleRead } from "@/lib/module-access";
import { crokpitMiddleware } from "@/lib/crokpit";
import { shopScopedQuery, withShopScope } from "@/lib/shop-scope";
import { noteChange } from "@/lib/changelog";
import {
  ApprovalSettingsError,
  approvalSettings,
  approvalsOn,
  canEditApprovalSettings,
  saveApprovalSettings,
  type ApprovalSettings,
  type Query,
  type SettingsActor,
} from "@/lib/approvals-settings";
import { onApprovalUndone, onReceiptApproved } from "@/lib/approval-effects";
import { approverWithLabel } from "@/lib/approval-actor";
import { fanoutApproval } from "@/lib/approval-notify";
import {
  ApprovalError,
  approveItem,
  canReopen,
  countPending,
  isApprovalAdmin,
  listQueue,
  rejectItem,
  reopenItem,
  resubmitReceipt,
  returnReceipt,
  weekSegmentIds,
  type Approver,
  type Decision,
  type ItemRef,
  type QueueItem,
} from "@/lib/approvals-core";

/**
 * Approvals server functions (/approvals, the nav badge, the supervisor picker on People, and the
 * submitter's side of a rejected receipt). Every call is signed in; the shop and the caller's role
 * come from shopAccessFor. Approvals are core; when the Account module is on, approving a receipt posts it to the ledger and reopening reverses it (approval-effects.ts).
 */

export const NOT_READY = "Approvals are not set up on this deployment yet. They turn on when this change reaches production.";

async function ctx(userId: string): Promise<{ q: Query; a: Approver; ready: boolean; platformDeveloper: boolean }> {
  const [me, shopId] = await Promise.all([shopAccessFor(userId), shopIdFor(userId)]);
  // Stock adjustments (0254) are forced to the shop. Each statement carries crok.shop_id.
  const q: Query = shopScopedQuery(shopId, userId);
  const a: Approver = await approverWithLabel(q, userId, shopId, me);
  const platformDeveloper = me.platformDeveloper === true;
  return { q, a, ready: await approvalsOn(q, shopId), platformDeveloper };
}

function settingsActor(userId: string, a: Approver, platformDeveloper: boolean): SettingsActor {
  return { userId, shopId: a.shopId, role: a.role, isOwner: a.isOwner, isDeveloper: a.isDeveloper, platformDeveloper };
}

function friendly(err: unknown): never {
  if (err instanceof ApprovalError) throw new Error(err.message);
  throw err;
}

function fanoutDecision(a: Approver, phase: "request" | "approved" | "rejected" | "reopened", d: Decision, detail = "") {
  const ref = d.ref;
  if (ref.kind === "work_order" || ref.kind === "ncr" || ref.kind === "stock_adjust") return Promise.resolve();
  return fanoutApproval({
    shopId: a.shopId,
    kind: ref.kind === "week" ? "timesheet" : "receipt",
    phase,
    title: d.label,
    detail: detail || d.label,
    amount: d.amount,
    subjectUserId: d.submitter,
    id: ref.kind === "week" ? null : ref.id,
    weekStart: ref.kind === "week" ? ref.weekStart : null,
  });
}

const SeqZ = z.number().int().positive();
const RefZ = z.union([
  z.object({ kind: z.literal("week"), userId: z.string().min(1).max(200), weekStart: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), submitSeq: SeqZ }),
  z.object({ kind: z.enum(["x", "a"]), id: z.number().int().positive(), submitSeq: SeqZ }),
  z.object({ kind: z.literal("work_order"), id: z.number().int().positive() }),
  z.object({ kind: z.literal("ncr"), id: z.number().int().positive() }),
  z.object({ kind: z.literal("stock_adjust"), id: z.number().int().positive() }),
]);
const ReasonZ = z.string().max(2000);

export type ApprovalsView = {
  ready: boolean;
  items: QueueItem[];
  canReopen: boolean;
  isAdmin: boolean;
};

export const getApprovals = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ view: z.enum(["pending", "approved", "rejected"]).default("pending") }).parse(input ?? {}))
  .handler(async ({ context, data }): Promise<ApprovalsView> => {
    const { q, a, ready } = await ctx(context.userId);
    if (!ready) return { ready, items: [], canReopen: false, isAdmin: false };
    return { ready, items: await listQueue(q, a, data.view), canReopen: canReopen(a), isAdmin: isApprovalAdmin(a) };
  });

export const getApprovalCount = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<{ ready: boolean; weeks: number; receipts: number; pto: number }> => {
    const { q, a, ready } = await ctx(context.userId);
    if (!ready) return { ready, weeks: 0, receipts: 0, pto: 0 };
    const { countPtoPending } = await import("./pto-db.ts");
    const counts = await countPending(q, a);
    return { ready, ...counts, pto: await countPtoPending(q, a) };
  });

function ledgerSources(ref: ItemRef, segs: number[] = []): { type: "receipt" | "labor"; id: string }[] {
  if (ref.kind === "week") return segs.map((id) => ({ type: "labor" as const, id: `t:${id}` }));
  return [{ type: "receipt", id: `${ref.kind}:${ref.id}` }];
}

export const approveItems = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ items: z.array(RefZ).min(1).max(200) }).parse(input))
  .handler(async ({ context, data }) => {
    const { q, a, ready } = await ctx(context.userId);
    if (!ready) throw new Error(NOT_READY);
    const done: string[] = [];
    const failed: { key: string; error: string }[] = [];
    for (const ref of data.items) {
      let d: Decision;
      try {
        d = ref.kind === "stock_adjust"
          ? await withShopScope(a.shopId, context.userId, (tx) => approveItem((text, params) => tx.query(text, params ?? []), a, ref))
          : await approveItem(q, a, ref);
      } catch (err) {
        failed.push({ key: ref.kind === "week" ? `week:${ref.userId}:${ref.weekStart}` : `${ref.kind}:${ref.id}`, error: err instanceof Error ? err.message : "Could not approve" });
        continue;
      }
      done.push(d.key);
      await fanoutDecision(a, "approved", d);
      if (ref.kind === "x") await onReceiptApproved(context.userId, { expenseId: ref.id });
      if (ref.kind === "a") await onReceiptApproved(context.userId, { accountItemId: ref.id });
      await noteChange(context.userId, "approvals", `{who} approved ${d.label}.`);
    }
    return { approved: done.length, done, failed };
  });

export const rejectApproval = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ item: RefZ, reason: ReasonZ }).parse(input))
  .handler(async ({ context, data }) => {
    const { q, a, ready } = await ctx(context.userId);
    if (!ready) throw new Error(NOT_READY);
    const d = await (data.item.kind === "stock_adjust"
      ? withShopScope(a.shopId, context.userId, (tx) => rejectItem((text, params) => tx.query(text, params ?? []), a, data.item, data.reason))
      : rejectItem(q, a, data.item, data.reason)
    ).catch(friendly);
    await fanoutDecision(a, "rejected", d, d.reason);
    // A receipt the old flow already posted (accepted before approvals turned on) comes off the books.
    if (data.item.kind === "x" || data.item.kind === "a") {
      await onApprovalUndone(context.userId, ledgerSources(data.item), `rejected: ${d.reason}`).catch(() => 0);
    }
    await noteChange(context.userId, "approvals", `{who} rejected ${d.label}: ${d.reason}`);
    return { ok: true as const };
  });

export const reopenApproval = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ item: RefZ, reason: ReasonZ }).parse(input))
  .handler(async ({ context, data }) => {
    const { q, a, ready } = await ctx(context.userId);
    if (!ready) throw new Error(NOT_READY);
    const d = await reopenItem(q, a, data.item, data.reason).catch(friendly);
    await fanoutDecision(a, "reopened", d, d.reason);
    const segs = data.item.kind === "week" ? await weekSegmentIds(q, data.item.userId, data.item.weekStart) : [];
    const reversed = await onApprovalUndone(context.userId, ledgerSources(data.item, segs), `reopened: ${d.reason}`);
    await noteChange(context.userId, "approvals", `{who} reopened ${d.label}: ${d.reason}${reversed ? ` (${reversed} ledger entr${reversed === 1 ? "y" : "ies"} reversed)` : ""}.`);
    return { ok: true as const, reversed };
  });

export const resubmitMyReceipt = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ kind: z.enum(["x", "a"]), id: z.number().int().positive() }).parse(input))
  .handler(async ({ context, data }) => {
    if (data.kind === "x") await requireModuleEdit(context.userId, "expense", "Expense");
    const { q, a, ready } = await ctx(context.userId);
    if (!ready) throw new Error(NOT_READY);
    await resubmitReceipt(q, context.userId, data.kind, data.id).catch(friendly);
    await noteChange(context.userId, "approvals", `{who} resubmitted a rejected receipt.`);
    const amountRow = await q<{ amount: number }>(
      data.kind === "x"
        ? `select amount from expense_items where id = $1`
        : `select amount from account_items where id = $1`,
      [data.id],
    ).catch(() => [] as { amount: number }[]);
    await fanoutApproval({
      shopId: a.shopId,
      kind: "receipt",
      phase: "request",
      title: "Receipt sent again",
      detail: "A rejected receipt was submitted again.",
      amount: Number(amountRow[0]?.amount) || 0,
      subjectUserId: context.userId,
      id: data.id,
    });
    return { ok: true as const };
  });

export const takeBackMyReceipt = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ kind: z.enum(["x", "a"]), id: z.number().int().positive() }).parse(input))
  .handler(async ({ context, data }) => {
    if (data.kind === "x") await requireModuleEdit(context.userId, "expense", "Expense");
    const { q, ready } = await ctx(context.userId);
    if (!ready) throw new Error(NOT_READY);
    const doc = await returnReceipt(q, context.userId, data.kind, data.id).catch(friendly);
    await noteChange(context.userId, "approvals", `{who} took back a rejected receipt to fix it.`);
    return { ok: true as const, documentId: doc };
  });

/** Rejection notes on the caller's own receipts, for chips on the Expense screen. */
export const myReceiptStatuses = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<{ ready: boolean; items: { kind: "x" | "a"; id: number; status: string; reason: string }[] }> => {
    await requireModuleRead(context.userId, "expense", "Expense");
    const { q, ready } = await ctx(context.userId);
    if (!ready) return { ready, items: [] };
    const rows = await q<{ kind: "x" | "a"; id: number; status: string; reason: string }>(
      `select 'x' as kind, id, approval_status as status, reject_reason as reason from expense_items where user_id = $1
       union all
       select 'a' as kind, id, approval_status as status, reject_reason as reason from account_items where user_id = $1`,
      [context.userId],
    );
    return { ready, items: rows.map((r) => ({ ...r, id: Number(r.id) })) };
  });

// ---------------------------------------------------------------- supervisors (CROKPIT > People)

export type SupervisorRow = { employeeId: number; supervisorEmployeeId: number | null };

export const listSupervisors = createServerFn({ method: "GET" })
  .middleware([crokpitMiddleware])
  .handler(async ({ context }): Promise<{ ready: boolean; rows: SupervisorRow[] }> => {
    const { q, a, ready } = await ctx(context.userId);
    if (!ready) return { ready, rows: [] };
    const rows = await q<{ id: number; supervisor_employee_id: number | null }>(
      `select id, supervisor_employee_id from employees where shop_id = $1`,
      [a.shopId],
    );
    return { ready, rows: rows.map((r) => ({ employeeId: Number(r.id), supervisorEmployeeId: r.supervisor_employee_id == null ? null : Number(r.supervisor_employee_id) })) };
  });

export const setSupervisor = createServerFn({ method: "POST" })
  .middleware([crokpitMiddleware])
  .validator((input: unknown) =>
    z.object({ employeeId: z.number().int().positive(), supervisorEmployeeId: z.number().int().positive().nullable() }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const { q, a, ready } = await ctx(context.userId);
    if (!ready) throw new Error(NOT_READY);
    if (!a.isOwner && !a.isDeveloper) throw new Error("Only an owner or developer can set supervisors.");
    if (data.supervisorEmployeeId === data.employeeId) throw new Error("Nobody supervises themselves.");
    const rows = await q<{ id: number; name: string; user_id: string | null; is_manager: boolean }>(
      `select id, name, user_id, is_manager from employees where shop_id = $1 and id = any($2::int[])`,
      [a.shopId, [data.employeeId, data.supervisorEmployeeId ?? data.employeeId]],
    );
    const emp = rows.find((r) => Number(r.id) === data.employeeId);
    const sup = data.supervisorEmployeeId ? rows.find((r) => Number(r.id) === data.supervisorEmployeeId) : null;
    if (!emp) throw new Error("Employee not in this shop");
    if (data.supervisorEmployeeId && !sup) throw new Error("Supervisor not in this shop");
    if (sup && !sup.user_id) throw new Error(`${sup.name} has not signed in yet, so they cannot approve.`);
    if (sup && sup.is_manager !== true) throw new Error(`${sup.name} is not a manager. Mark Is manager before they can approve.`);
    await q(`update employees set supervisor_employee_id = $1 where id = $2 and shop_id = $3`, [data.supervisorEmployeeId, data.employeeId, a.shopId]);
    await noteChange(context.userId, "people", sup ? `{who} set ${sup.name} as ${emp.name}'s manager.` : `{who} cleared ${emp.name}'s manager.`);
    return { ok: true as const };
  });

export const setManagerFlag = createServerFn({ method: "POST" })
  .middleware([crokpitMiddleware])
  .validator((input: unknown) => z.object({ employeeId: z.number().int().positive(), isManager: z.boolean() }).parse(input))
  .handler(async ({ context, data }) => {
    const { q, a } = await ctx(context.userId);
    if (!isApprovalAdmin(a)) throw new Error("Only an owner or admin can change who is a manager.");
    const rows = await q<{ id: number; name: string; is_manager: boolean }>(
      `select id, name, is_manager from employees where id = $1 and shop_id = $2`,
      [data.employeeId, a.shopId],
    );
    const emp = rows[0];
    if (!emp) throw new Error("Employee not in this shop");
    if ((emp.is_manager === true) === data.isManager) return { ok: true as const, isManager: data.isManager };
    await q(`update employees set is_manager = $1 where id = $2 and shop_id = $3`, [data.isManager, data.employeeId, a.shopId]);
    await noteChange(
      context.userId,
      "people",
      data.isManager ? `{who} marked ${emp.name} as a manager.` : `{who} cleared the manager flag on ${emp.name}.`,
    );
    return { ok: true as const, isManager: data.isManager };
  });

// ---------------------------------------------------------------- settings (core, not Accounting)

export const getApprovalSettings = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<ApprovalSettings & { canEdit: boolean; writesCompanyDefault: boolean }> => {
    const { q, a, platformDeveloper } = await ctx(context.userId);
    const shopId = platformDeveloper ? undefined : a.shopId;
    return {
      ...(await approvalSettings(q, shopId)),
      canEdit: canEditApprovalSettings(a),
      writesCompanyDefault: platformDeveloper,
    };
  });

export const setApprovalSettings = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ enabled: z.boolean(), timesheets: z.boolean(), receipts: z.boolean() }).parse(input))
  .handler(async ({ context, data }) => {
    const { q, a, platformDeveloper } = await ctx(context.userId);
    try {
      await saveApprovalSettings(q, settingsActor(context.userId, a, platformDeveloper), data);
    } catch (err) {
      if (err instanceof ApprovalSettingsError) throw new Error(err.message);
      throw err;
    }
    await noteChange(context.userId, "approvals", `{who} set approvals ${data.enabled ? "on" : "off"} (timesheets ${data.timesheets ? "on" : "off"}, receipts ${data.receipts ? "on" : "off"}).`);
    return { ok: true as const };
  });
