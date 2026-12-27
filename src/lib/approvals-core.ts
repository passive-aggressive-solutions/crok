import { customLevelRule, isLegacySupervisor, loadApprovalLevels } from "./approval-levels.ts";
import { canApproveWithManagerFlag, MANAGER_REQUIRED } from "./manager-flag.ts";
import { approvalSettings, isPostingRole, shopUserIds, type Query } from "./approvals-settings.ts";
import { readShopTime } from "./time-shop.ts";
import { displayedWeekPay, weekHoursTotal } from "./time-week.ts";

/**
 * Approvals: a supervisor checks submitted timesheets (whole weeks) and receipts before accounting
 * posts them. Pure rules plus the database steps, all scoped to one shop. The server layer
 * (src/lib/approvals.ts) resolves the caller, posts or reverses the ledger and writes change notes.
 *
 * Who approves: the submitter's manager (employees.supervisor_employee_id, and that person
 * is marked Is manager). Owners and admins can approve someone else's work without that flag
 * (and are the only approvers when no manager is set). A supervisor who is not a manager cannot.
 * Nobody approves their own timesheet, receipt, or purchase, and nobody approves a reimbursement
 * paid to themselves (the payee, not only the person who uploaded it). The owner is not an
 * exception; ownerMaySelfApprove stays off until a later per-shop setting turns it on.
 * Reopening an approved item is for posting roles (owner, Admin, Accounting) and is audited.
 *
 * The queue lists a type only while that type's approval is on (master switch and the type switch).
 */

export type Approver = {
  userId: string;
  shopId: string;
  role: string;
  /** Shop role label. Custom slugs match a configured role by this name. */
  roleLabel?: string;
  isOwner: boolean;
  isDeveloper: boolean;
  /** Set on People. Owner and Admin do not need it. Everyone else who approves does. */
  isManager?: boolean;
};

export type Subject = {
  userId: string;
  supervisorUserId: string | null;
  /** Other people who must not approve this item (the person a reimbursement is paid to). */
  payeeUserIds?: readonly string[];
};

/** Owner self-approval is off. A later per-shop setting can pass ownerMaySelfApprove: true. */
export type ApprovalPolicy = { ownerMaySelfApprove?: boolean };

/**
 * submitSeq is the submission the person is looking at. A resubmit bumps it. An approve or reject
 * for an older sequence is refused, so a slow or retried tap cannot decide the new submission.
 */
export type ItemRef =
  | { kind: "week"; userId: string; weekStart: string; submitSeq?: number }
  | { kind: "x" | "a"; id: number; submitSeq?: number }
  | { kind: "work_order"; id: number }
  | { kind: "ncr"; id: number }
  | { kind: "stock_adjust"; id: number };
export type ApprovalStatus = "pending" | "approved" | "rejected";

export const REASON_MIN = 3;
export const REASON_MAX = 500;
/** Shown when an approve or reject was for a submission that has since been sent again. */
export const STALE_DECISION = "That item was sent again. Refresh and review it before you approve.";

/** True when this decision is for the submission currently stored. A missing expected seq is the direct caller (tests); the server always sends one. */
export function sameSubmission(expected: number | null | undefined, actual: number): boolean {
  return expected == null || expected === actual;
}

/** Columns cleared whenever an item is sent again, so the last approve or reject cannot be reused. */
export const DECISION_RESET =
  "approved_by = null, approved_at = null, rejected_by = null, rejected_at = null, reject_reason = '', reopened_by = null, reopened_at = null, reopen_reason = ''";

export class ApprovalError extends Error {}

export function isApprovalAdmin(a: Pick<Approver, "role" | "isOwner" | "isDeveloper">): boolean {
  const r = a.role.trim().toLowerCase();
  return a.isOwner || a.isDeveloper || r === "owner" || r === "admin";
}

export function canReopen(a: Pick<Approver, "role" | "isOwner" | "isDeveloper">): boolean {
  return a.isOwner || a.isDeveloper || isPostingRole(a.role);
}

export function approvalRule(a: Approver, s: Subject, policy: ApprovalPolicy = {}): { ok: boolean; reason: string } {
  const payees = (s.payeeUserIds ?? []).filter((id) => id && id !== s.userId);
  const self = s.userId === a.userId || payees.includes(a.userId);
  if (self && !(policy.ownerMaySelfApprove && a.isOwner)) {
    if (s.userId !== a.userId && payees.includes(a.userId)) {
      return { ok: false, reason: "You cannot approve a reimbursement paid to you." };
    }
    return { ok: false, reason: "You cannot approve your own time, receipts, or purchases." };
  }
  const sup = s.supervisorUserId && s.supervisorUserId !== s.userId ? s.supervisorUserId : null;
  if (sup && sup === a.userId) {
    if (!canApproveWithManagerFlag(a)) return { ok: false, reason: MANAGER_REQUIRED };
    return { ok: true, reason: "" };
  }
  if (isApprovalAdmin(a)) return { ok: true, reason: "" };
  return {
    ok: false,
    reason: sup ? "Only their supervisor or an owner or admin can approve this." : "No supervisor is set, so an owner or admin approves this.",
  };
}

export function cleanReason(raw: unknown, what = "a reason"): string {
  const text = String(raw ?? "").replace(/\s+/g, " ").trim();
  if (text.length < REASON_MIN) throw new ApprovalError(`Give ${what} (at least ${REASON_MIN} characters).`);
  return text.slice(0, REASON_MAX);
}

/** Map a stored status (time_weeks uses "submitted") to the shared approval status. */
export function normStatus(raw: string | null | undefined): ApprovalStatus {
  if (raw === "approved") return "approved";
  if (raw === "rejected") return "rejected";
  return "pending";
}

export function itemKey(ref: ItemRef): string {
  return ref.kind === "week" ? `week:${ref.userId}:${ref.weekStart}` : `${ref.kind}:${ref.id}`;
}

function addDaysIso(iso: string, n: number): string {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

// ---------------------------------------------------------------- queue

export type QueueItem = {
  key: string;
  ref: ItemRef;
  kind: "week" | "x" | "a" | "work_order" | "ncr" | "stock_adjust";
  userId: string;
  name: string;
  supervisor: string;
  status: ApprovalStatus;
  title: string;
  detail: string;
  amount: number;
  hours: number;
  date: string;
  submittedAt: string;
  rejectReason: string;
  decidedBy: string;
  decidedAt: string;
  canApprove: boolean;
  canReopen: boolean;
  why: string;
  /** Receipt scan, when this item has one. Weeks leave these empty. */
  documentId: number | null;
  filename: string;
};

type PersonRow = { user_id: string; name: string | null; sup_user: string | null; sup_name: string | null };

async function people(q: Query, a: Approver, users: string[]): Promise<Map<string, PersonRow>> {
  const rows = await q<PersonRow>(
    `select e.user_id, e.name, s.user_id as sup_user, s.name as sup_name
     from employees e
     left join employees s on s.id = e.supervisor_employee_id and s.shop_id = e.shop_id and s.active and s.user_id is not null
     where e.shop_id = $1 and e.user_id = any($2::text[])`,
    [a.shopId, users],
  );
  return new Map(rows.map((r) => [r.user_id, r]));
}

async function nameOf(q: Query, ids: string[]): Promise<Map<string, string>> {
  if (!ids.length) return new Map();
  const rows = await q<{ id: string; name: string | null }>(`select id, name from "user" where id = any($1::text[])`, [ids]).catch(
    () => [] as { id: string; name: string | null }[],
  );
  return new Map(rows.map((r) => [r.id, r.name || ""]));
}

/**
 * Items on the approvals page. "pending": what this approver may approve or reject. "approved":
 * recent approvals (reopen is offered to posting roles). "rejected": recent rejections waiting on the
 * submitter.
 */
async function withWorkOrders(q: Query, a: Approver, items: QueueItem[], view: string): Promise<QueueItem[]> {
  const { appendWorkOrderQueue } = await import("./manufacturing/work-orders.ts");
  const { appendNcrQueue } = await import("./manufacturing/ncr.ts");
  const { appendStockAdjustQueue } = await import("./manufacturing/receiving.ts");
  const withOrders = await appendWorkOrderQueue(q, a, items, view);
  const withNcr = await appendNcrQueue(q, a, withOrders, view);
  return appendStockAdjustQueue(q, a, withNcr, view);
}

export async function listQueue(q: Query, a: Approver, view: ApprovalStatus = "pending", limit = 300): Promise<QueueItem[]> {
  const settings = await approvalSettings(q, a.shopId);
  const levels = await loadApprovalLevels(q, a.shopId);
  const weeksOn = settings.enabled && settings.timesheets;
  const receiptsOn = settings.enabled && settings.receipts;
  if (!weeksOn && !receiptsOn) return withWorkOrders(q, a, [], view);
  const users = await shopUserIds(q, { userId: a.userId, shopId: a.shopId, canEdit: false });
  const who = await people(q, a, users);
  const weekStatus = view === "pending" ? "submitted" : view;
  const order = view === "pending" ? "asc" : "desc";
  const shopTime = await readShopTime(q, a.shopId);
  const weeks = !weeksOn ? [] : await q<{
    user_id: string; week_start: string; straight: number; ot: number; lines: string;
    submitted_at: string; status: string;
    reject_reason: string; approved_by: string | null; approved_at: string | null; rejected_by: string | null; rejected_at: string | null;
    submit_seq: number;
  }>(
    `select w.user_id, w.week_start::text as week_start, w.straight, w.ot, w.lines,
            w.submitted_at::text as submitted_at, w.status, w.reject_reason,
            w.approved_by, w.approved_at::text as approved_at, w.rejected_by, w.rejected_at::text as rejected_at,
            coalesce(w.submit_seq, 1) as submit_seq
     from time_weeks w
     where w.user_id = any($1::text[]) and w.status = $2
     order by w.week_start ${order}, w.user_id limit $3`,
    [users, weekStatus, limit],
  );
  type Rx = {
    kind: "x" | "a"; id: number; user_id: string; payee_user: string; label: string; job: string; category: string; amount: number; spent_on: string | null;
    created_at: string; approval_status: string; reject_reason: string; approved_by: string | null; approved_at: string | null;
    rejected_by: string | null; rejected_at: string | null; submit_seq: number; document_id: number | null; filename: string;
  };
  const fieldJob = `coalesce((select f.number from field_jobs f where f.source_project_id = p.id or (coalesce(f.source_ref, '') <> '' and f.source_ref = p.number) order by f.id desc limit 1), p.number, '')`;
  const receipts = !receiptsOn ? [] : await q<Rx>(
    `select 'x' as kind, x.id, x.user_id, '' as payee_user, x.vendor as label,
            ${fieldJob} || case when coalesce(p.name, '') <> '' then ' · ' || p.name else '' end as job,
            x.cost_code as category,
            x.amount, x.spent_on::text as spent_on, x.created_at::text as created_at, x.approval_status, x.reject_reason,
            x.approved_by, x.approved_at::text as approved_at, x.rejected_by, x.rejected_at::text as rejected_at,
            coalesce(x.submit_seq, 1) as submit_seq, x.document_id, coalesce(d.filename, '') as filename
     from expense_items x
     left join projects p on p.id = x.project_id
     left join documents d on d.id = x.document_id
     where x.user_id = any($1::text[]) and x.approval_status = $2
     union all
     select 'a' as kind, i.id, i.user_id, coalesce(e.user_id, '') as payee_user, i.person_name as label, '' as job, i.category,
            i.amount, i.spent_on::text as spent_on, i.created_at::text as created_at, i.approval_status, i.reject_reason,
            i.approved_by, i.approved_at::text as approved_at, i.rejected_by, i.rejected_at::text as rejected_at,
            coalesce(i.submit_seq, 1) as submit_seq, i.document_id, coalesce(ad.filename, '') as filename
     from account_items i
     left join employees e on e.id = i.employee_id and e.shop_id = $4
     left join documents ad on ad.id = i.document_id
     where i.user_id = any($1::text[]) and i.approval_status = $2
     order by created_at ${order} limit $3`,
    [users, view, limit, a.shopId],
  );
  const deciders = new Set<string>();
  for (const r of [...weeks, ...receipts]) {
    if (r.approved_by) deciders.add(r.approved_by);
    if (r.rejected_by) deciders.add(r.rejected_by);
  }
  for (const u of users) if (!who.has(u)) deciders.add(u);
  const names = await nameOf(q, [...deciders]);
  const personName = (u: string) => who.get(u)?.name || names.get(u) || (u === a.shopId ? "Owner" : u);
  const reopenOk = canReopen(a);
  const out: QueueItem[] = [];
  const base = (userId: string, kind: "timesheet" | "receipt", amount: number, payeeUserIds: string[] = []) => {
    const p = who.get(userId);
    const subject = { userId, supervisorUserId: p?.sup_user ?? null, payeeUserIds };
    const chosen = kind === "timesheet" ? levels.timesheets : levels.receipts;
    const rule = isLegacySupervisor(chosen) ? approvalRule(a, subject) : customLevelRule(chosen, amount, a, subject, kind);
    return { name: personName(userId), supervisor: p?.sup_name || "", rule };
  };
  for (const w of weeks) {
    const ref: ItemRef = { kind: "week", userId: w.user_id, weekStart: String(w.week_start).slice(0, 10), submitSeq: Number(w.submit_seq) || 1 };
    const pay = displayedWeekPay(
      { straight: Number(w.straight), ot: Number(w.ot) },
      w.lines,
      ref.weekStart,
      shopTime.weekendOt,
      Number(shopTime.weekHours),
      Number(shopTime.dayHours),
    );
    const b = base(w.user_id, "timesheet", weekHoursTotal(pay));
    const status = normStatus(w.status);
    out.push({
      key: itemKey(ref), ref, kind: "week", userId: w.user_id, name: b.name, supervisor: b.supervisor, status,
      title: `Week of ${ref.weekStart}`,
      detail: `ST ${pay.straight} h · OT ${pay.ot} h`,
      amount: 0, hours: weekHoursTotal(pay), date: ref.weekStart, submittedAt: w.submitted_at,
      rejectReason: w.reject_reason || "",
      decidedBy: personName(status === "rejected" ? w.rejected_by || "" : w.approved_by || ""),
      decidedAt: (status === "rejected" ? w.rejected_at : w.approved_at) || "",
      canApprove: status === "pending" && b.rule.ok, canReopen: status === "approved" && reopenOk, why: b.rule.reason,
      documentId: null, filename: "",
    });
  }
  for (const r of receipts) {
    const b = base(r.user_id, "receipt", Number(r.amount) || 0, r.payee_user ? [r.payee_user] : []);
    const status = normStatus(r.approval_status);
    const ref: ItemRef = { kind: r.kind, id: Number(r.id), submitSeq: Number(r.submit_seq) || 1 };
    out.push({
      key: itemKey(ref), ref, kind: r.kind, userId: r.user_id, name: b.name, supervisor: b.supervisor, status,
      title: r.kind === "x" ? r.label || "Receipt" : `Reimbursement${r.label ? `: ${r.label}` : ""}`,
      detail: [r.job, r.category].filter(Boolean).join(" · "),
      amount: Number(r.amount) || 0, hours: 0, date: r.spent_on ? String(r.spent_on).slice(0, 10) : String(r.created_at).slice(0, 10),
      submittedAt: r.created_at, rejectReason: r.reject_reason || "",
      decidedBy: personName(status === "rejected" ? r.rejected_by || "" : r.approved_by || ""),
      decidedAt: (status === "rejected" ? r.rejected_at : r.approved_at) || "",
      canApprove: status === "pending" && b.rule.ok, canReopen: status === "approved" && reopenOk, why: b.rule.reason,
      documentId: r.document_id == null ? null : Number(r.document_id),
      filename: r.filename || "",
    });
  }
  const merged = await withWorkOrders(q, a, out, view);
  if (view === "pending") return merged.filter((i) => i.canApprove);
  return merged;
}

export async function countPending(q: Query, a: Approver): Promise<{ weeks: number; receipts: number }> {
  const items = await listQueue(q, a, "pending");
  const weeks = items.filter((i) => i.kind === "week").length;
  const receipts = items.filter((i) => i.kind === "x" || i.kind === "a").length;
  return { weeks, receipts };
}

// ---------------------------------------------------------------- decisions

type Loaded = { userId: string; status: ApprovalStatus; label: string; payeeUserIds: string[]; submitSeq: number; amount: number; lane: "timesheet" | "receipt" };

async function decideRule(q: Query, a: Approver, item: Loaded) {
  const levels = await loadApprovalLevels(q, a.shopId);
  const subject = await subjectFor(q, a, item.userId, item.payeeUserIds);
  const chosen = item.lane === "timesheet" ? levels.timesheets : levels.receipts;
  if (isLegacySupervisor(chosen)) return approvalRule(a, subject);
  return customLevelRule(chosen, item.amount, a, subject, item.lane);
}

async function load(q: Query, a: Approver, ref: ItemRef): Promise<Loaded> {
  if (ref.kind === "work_order" || ref.kind === "ncr" || ref.kind === "stock_adjust") {
    throw new ApprovalError("That approval is handled on its own record.");
  }
  const users = await shopUserIds(q, { userId: a.userId, shopId: a.shopId, canEdit: false });
  if (ref.kind === "week") {
    const r = (await q<{ user_id: string; status: string; submit_seq: number; straight: number; ot: number; lines: string }>(
      `select user_id, status, coalesce(submit_seq, 1) as submit_seq, straight, ot, lines from time_weeks where user_id = $1 and week_start = $2 and user_id = any($3::text[])`,
      [ref.userId, ref.weekStart, users],
    ))[0];
    if (!r) throw new ApprovalError("That week is not submitted on this shop.");
    const shopTime = await readShopTime(q, a.shopId);
    const pay = displayedWeekPay(
      { straight: Number(r.straight), ot: Number(r.ot) },
      r.lines,
      ref.weekStart,
      shopTime.weekendOt,
      Number(shopTime.weekHours),
      Number(shopTime.dayHours),
    );
    return {
      userId: r.user_id,
      status: normStatus(r.status),
      label: `the week of ${ref.weekStart}`,
      payeeUserIds: [],
      submitSeq: Number(r.submit_seq) || 1,
      amount: weekHoursTotal(pay),
      lane: "timesheet",
    };
  }
  if (ref.kind === "x") {
    const r = (await q<{ user_id: string; approval_status: string; label: string; amount: number; submit_seq: number }>(
      `select user_id, approval_status, vendor as label, amount, coalesce(submit_seq, 1) as submit_seq from expense_items where id = $1 and user_id = any($2::text[])`,
      [ref.id, users],
    ))[0];
    if (!r) throw new ApprovalError("That receipt is not on this shop.");
    const dollars = (Number(r.amount) || 0).toLocaleString("en-US", { style: "currency", currency: "USD" });
    return {
      userId: r.user_id,
      status: normStatus(r.approval_status),
      label: `the ${dollars} receipt${r.label ? ` from ${r.label}` : ""}`,
      payeeUserIds: [],
      submitSeq: Number(r.submit_seq) || 1,
      amount: Number(r.amount) || 0,
      lane: "receipt",
    };
  }
  const r = (await q<{ user_id: string; approval_status: string; label: string; amount: number; payee_user: string; submit_seq: number }>(
    `select i.user_id, i.approval_status, i.person_name as label, i.amount, coalesce(e.user_id, '') as payee_user, coalesce(i.submit_seq, 1) as submit_seq
     from account_items i
     left join employees e on e.id = i.employee_id and e.shop_id = $3
     where i.id = $1 and i.user_id = any($2::text[])`,
    [ref.id, users, a.shopId],
  ))[0];
  if (!r) throw new ApprovalError("That receipt is not on this shop.");
  const dollars = (Number(r.amount) || 0).toLocaleString("en-US", { style: "currency", currency: "USD" });
  return {
    userId: r.user_id,
    status: normStatus(r.approval_status),
    label: `the ${dollars} receipt${r.label ? ` from ${r.label}` : ""}`,
    payeeUserIds: r.payee_user ? [r.payee_user] : [],
    submitSeq: Number(r.submit_seq) || 1,
    amount: Number(r.amount) || 0,
    lane: "receipt",
  };
}

async function subjectFor(q: Query, a: Approver, userId: string, payeeUserIds: string[] = []): Promise<Subject> {
  const p = (await people(q, a, [userId])).get(userId);
  return { userId, supervisorUserId: p?.sup_user ?? null, payeeUserIds };
}

async function setStatus(q: Query, ref: ItemRef, sets: string, params: unknown[], from: string): Promise<number> {
  if (ref.kind === "work_order" || ref.kind === "ncr" || ref.kind === "stock_adjust") return 0;
  const seq = ref.submitSeq;
  if (ref.kind === "week") {
    const seqSql = seq == null ? "" : ` and submit_seq = $${params.length + 4}`;
    const args = [...params, ref.userId, ref.weekStart, from === "pending" ? "submitted" : from];
    if (seq != null) args.push(seq);
    const rows = await q<{ user_id: string }>(
      `update time_weeks set ${sets} where user_id = $${params.length + 1} and week_start = $${params.length + 2} and status = $${params.length + 3}${seqSql} returning user_id`,
      args,
    );
    return rows.length;
  }
  const table = ref.kind === "x" ? "expense_items" : "account_items";
  const seqSql = seq == null ? "" : ` and submit_seq = $${params.length + 3}`;
  const args = [...params, ref.id, from];
  if (seq != null) args.push(seq);
  const rows = await q<{ id: number }>(
    `update ${table} set ${sets.replaceAll("status =", "approval_status =")} where id = $${params.length + 1} and approval_status = $${params.length + 2}${seqSql} returning id`,
    args,
  );
  return rows.length;
}

export type Decision = { ref: ItemRef; key: string; submitter: string; label: string; amount: number };

export async function approveItem(q: Query, a: Approver, ref: ItemRef): Promise<Decision> {
  if (ref.kind === "work_order") {
    const { decideWorkOrderRelease } = await import("./manufacturing/work-orders.ts");
    const decided = await decideWorkOrderRelease(q, a, ref.id, "approved");
    return { ref, key: `work_order:${ref.id}`, submitter: decided.submitter, label: decided.label, amount: decided.amount };
  }
  if (ref.kind === "ncr") {
    const { decideNcr } = await import("./manufacturing/ncr.ts");
    const decided = await decideNcr(q, a, ref.id, "approved");
    return { ref, key: `ncr:${ref.id}`, submitter: decided.submitter, label: decided.label, amount: decided.amount };
  }
  if (ref.kind === "stock_adjust") {
    const { decideStockAdjust } = await import("./manufacturing/receiving.ts");
    const decided = await decideStockAdjust(q, a, ref.id, "approved");
    return { ref, key: `stock_adjust:${ref.id}`, submitter: decided.submitter, label: decided.label, amount: decided.amount };
  }
  const item = await load(q, a, ref);
  if (item.status !== "pending") throw new ApprovalError(`That item is already ${item.status}.`);
  if (!sameSubmission(ref.submitSeq, item.submitSeq)) throw new ApprovalError(STALE_DECISION);
  const rule = await decideRule(q, a, item);
  if (!rule.ok) throw new ApprovalError(rule.reason);
  const n = await setStatus(
    q, ref,
    `status = 'approved', approved_by = $1, approved_at = now(), rejected_by = null, rejected_at = null, reject_reason = ''`,
    [a.userId], "pending",
  );
  if (!n) throw new ApprovalError(ref.submitSeq == null ? "Someone else decided that item first." : STALE_DECISION);
  return { ref, key: itemKey(ref), submitter: item.userId, label: item.label, amount: item.amount };
}

export async function rejectItem(q: Query, a: Approver, ref: ItemRef, reason: unknown): Promise<Decision & { reason: string }> {
  const why = cleanReason(reason, "a reason for the rejection");
  if (ref.kind === "work_order") {
    const { decideWorkOrderRelease } = await import("./manufacturing/work-orders.ts");
    const decided = await decideWorkOrderRelease(q, a, ref.id, "rejected", why);
    return { ref, key: `work_order:${ref.id}`, submitter: decided.submitter, label: decided.label, reason: why, amount: decided.amount };
  }
  if (ref.kind === "ncr") {
    const { decideNcr } = await import("./manufacturing/ncr.ts");
    const decided = await decideNcr(q, a, ref.id, "rejected", why);
    return { ref, key: `ncr:${ref.id}`, submitter: decided.submitter, label: decided.label, reason: why, amount: decided.amount };
  }
  if (ref.kind === "stock_adjust") {
    const { decideStockAdjust } = await import("./manufacturing/receiving.ts");
    const decided = await decideStockAdjust(q, a, ref.id, "rejected", why);
    return { ref, key: `stock_adjust:${ref.id}`, submitter: decided.submitter, label: decided.label, reason: why, amount: decided.amount };
  }
  const item = await load(q, a, ref);
  if (item.status !== "pending") throw new ApprovalError(`That item is already ${item.status}.`);
  if (!sameSubmission(ref.submitSeq, item.submitSeq)) throw new ApprovalError(STALE_DECISION);
  const rule = await decideRule(q, a, item);
  if (!rule.ok) throw new ApprovalError(rule.reason);
  const n = await setStatus(
    q, ref,
    `status = 'rejected', rejected_by = $1, rejected_at = now(), reject_reason = $2, approved_by = null, approved_at = null`,
    [a.userId, why], "pending",
  );
  if (!n) throw new ApprovalError(ref.submitSeq == null ? "Someone else decided that item first." : STALE_DECISION);
  return { ref, key: itemKey(ref), submitter: item.userId, label: item.label, reason: why, amount: item.amount };
}

/** Send an approved item back to the queue. The caller reverses its ledger entries. */
export async function reopenItem(q: Query, a: Approver, ref: ItemRef, reason: unknown): Promise<Decision & { reason: string }> {
  if (ref.kind === "work_order") throw new ApprovalError("A work order release is not reopened from here.");
  if (ref.kind === "ncr") throw new ApprovalError("A nonconformance close-out is not reopened from here.");
  if (ref.kind === "stock_adjust") throw new ApprovalError("A stock adjustment is not reopened from here.");
  if (!canReopen(a)) throw new ApprovalError("Only the owner, Admin or Accounting can reopen an approved item.");
  const why = cleanReason(reason, "a reason for reopening");
  const item = await load(q, a, ref);
  if (item.status !== "approved") throw new ApprovalError("Only an approved item can be reopened.");
  const back = ref.kind === "week" ? "submitted" : "pending";
  const n = await setStatus(
    q, ref,
    `status = '${back}', approved_by = null, approved_at = null, reopened_by = $1, reopened_at = now(), reopen_reason = $2`,
    [a.userId, why], "approved",
  );
  if (!n) throw new ApprovalError("That item changed; refresh and try again.");
  return { ref, key: itemKey(ref), submitter: item.userId, label: item.label, reason: why, amount: item.amount };
}

/** Time segment ids inside a submitted week (labor journals use source id "t:<id>"). */
export async function weekSegmentIds(q: Query, userId: string, weekStart: string): Promise<number[]> {
  const rows = await q<{ id: number }>(
    `select id from time_segments where user_id = $1 and work_date between $2 and $3 order by id`,
    [userId, weekStart, addDaysIso(weekStart, 6)],
  );
  return rows.map((r) => Number(r.id));
}

// ---------------------------------------------------------------- the submitter's side of a rejected receipt

/** Resubmit a rejected receipt as is (e.g. after explaining it). Only the person who sent it. */
export async function resubmitReceipt(q: Query, userId: string, kind: "x" | "a", id: number): Promise<void> {
  const table = kind === "x" ? "expense_items" : "account_items";
  const rows = await q<{ id: number }>(
    `update ${table} set approval_status = 'pending', submit_seq = coalesce(submit_seq, 1) + 1, ${DECISION_RESET}
     where id = $1 and user_id = $2 and approval_status = 'rejected' returning id`,
    [id, userId],
  );
  if (!rows.length) throw new ApprovalError("Only a rejected receipt you sent can be resubmitted.");
}

/**
 * A supervisor (or an owner, admin, or posting role) may open a receipt photo on an approval card.
 * The submitter may open their own. Nobody outside the shop, and nobody who cannot decide the item,
 * gets the file.
 */
export async function approvalDocumentVisible(q: Query, a: Approver, documentId: number): Promise<{ ok: boolean; filename: string }> {
  if (!Number.isInteger(documentId) || documentId <= 0) return { ok: false, filename: "" };
  const users = await shopUserIds(q, { userId: a.userId, shopId: a.shopId, canEdit: false });
  const doc = (await q<{ user_id: string; filename: string }>(
    `select d.user_id, d.filename from documents d
     where d.id = $1 and d.user_id = any($2::text[])
       and (
         exists (select 1 from expense_items x where x.document_id = d.id and x.user_id = any($2::text[]))
         or exists (select 1 from account_items i where i.document_id = d.id and i.user_id = any($2::text[]))
       )`,
    [documentId, users],
  ))[0];
  if (!doc) return { ok: false, filename: "" };
  if (doc.user_id === a.userId || canReopen(a)) return { ok: true, filename: doc.filename || "" };
  const amountRow = (await q<{ amount: number }>(
    `select amount from expense_items where document_id = $1 and user_id = any($2::text[])
     union all
     select amount from account_items where document_id = $1 and user_id = any($2::text[])
     limit 1`,
    [documentId, users],
  ))[0];
  const levels = await loadApprovalLevels(q, a.shopId);
  const subject = await subjectFor(q, a, doc.user_id);
  const rule = isLegacySupervisor(levels.receipts)
    ? approvalRule(a, subject)
    : customLevelRule(levels.receipts, Number(amountRow?.amount) || 0, a, subject, "receipt");
  return { ok: rule.ok, filename: doc.filename || "" };
}

/**
 * Take a rejected receipt back to fix it: the item is removed and its scan returns to the Expense
 * inbox (status "extracted") so it can be accepted again with the right vendor, amount or job.
 */
export async function returnReceipt(q: Query, userId: string, kind: "x" | "a", id: number): Promise<number | null> {
  const table = kind === "x" ? "expense_items" : "account_items";
  const rows = await q<{ document_id: number | null }>(
    `delete from ${table} where id = $1 and user_id = $2 and approval_status = 'rejected' returning document_id`,
    [id, userId],
  );
  if (!rows.length) throw new ApprovalError("Only a rejected receipt you sent can be taken back.");
  const doc = rows[0].document_id;
  if (doc) await q(`update documents set status = 'extracted' where id = $1 and user_id = $2`, [doc, userId]);
  return doc ? Number(doc) : null;
}
