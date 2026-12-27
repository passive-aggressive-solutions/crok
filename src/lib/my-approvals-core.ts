import { shopUserIds, type Query } from "./approvals-settings.ts";
import { listQueue, type Approver } from "./approvals-core.ts";
import { contractReviewQueue } from "./contract-review-store.ts";
import { listRequests, type Actor } from "./job-materials-core.ts";

/**
 * What is waiting on this person: timesheets, estimate sign-off, expenses, and
 * purchase requests they are allowed to approve. Shop scoped. Purchasing work
 * (orders to fulfill) is not an approval and is not listed here.
 */

export type PendingKind = "timesheet" | "estimate" | "expense" | "purchase" | "pto" | "work_order" | "ncr" | "stock_adjust";

export type PendingItem = {
  kind: PendingKind;
  key: string;
  title: string;
  detail: string;
  at: string;
  href: string;
};

export type MyPending = {
  timesheets: PendingItem[];
  estimates: PendingItem[];
  expenses: PendingItem[];
  purchases: PendingItem[];
  pto: PendingItem[];
  workOrders: PendingItem[];
  ncrs: PendingItem[];
  stockAdjusts: PendingItem[];
};

const HREF: Record<PendingKind, string> = {
  timesheet: "/approvals?tab=week",
  estimate: "/approvals?tab=estimate",
  expense: "/approvals?tab=receipt",
  purchase: "/approvals?tab=purchase",
  pto: "/approvals?tab=pto",
  work_order: "/approvals?tab=shop",
  ncr: "/approvals?tab=shop",
  stock_adjust: "/approvals?tab=shop",
};

async function pendingEstimates(q: Query, a: Actor): Promise<PendingItem[]> {
  const users = await shopUserIds(q, { userId: a.userId, shopId: a.shopId, canEdit: false });
  const rows = await contractReviewQueue(q, a.shopId, users, a.userId).catch(() => []);
  return rows.map((row) => ({
    kind: "estimate" as const,
    key: `estimate:${row.revisionId}`,
    title: `${row.ref} · ${row.name || "Untitled"} · Rev ${row.rev}`,
    detail: row.detail,
    at: row.at || "",
    href: `/jobs/${encodeURIComponent(row.ref)}?tab=review`,
  }));
}

export async function myPending(q: Query, a: Actor): Promise<MyPending> {
  const queue = await listQueue(q, a as Approver, "pending").catch(() => []);
  let purchases: Awaited<ReturnType<typeof listRequests>> = [];
  try {
    purchases = await listRequests(q, a, "approve");
  } catch {
    purchases = [];
  }
  const estimates = await pendingEstimates(q, a);
  let pto: PendingItem[] = [];
  const { listPtoForApprover, ptoReady } = await import("./pto-db.ts");
  if (await ptoReady(q)) {
    const rows = await listPtoForApprover(q, a as Approver, "pending");
    pto = rows.map((row) => ({
      kind: "pto" as const,
      key: `pto:${row.id}`,
      title: `${row.name} · ${row.start} to ${row.end}`,
      detail: `${row.hours} h`,
      at: row.createdAt,
      href: HREF.pto,
    }));
  }
  return {
    timesheets: queue
      .filter((i) => i.kind === "week")
      .map((i) => ({ kind: "timesheet" as const, key: i.key, title: `${i.name} · ${i.title}`, detail: i.detail, at: i.submittedAt, href: HREF.timesheet })),
    estimates,
    expenses: queue
      .filter((i) => i.kind === "x" || i.kind === "a")
      .map((i) => ({ kind: "expense" as const, key: i.key, title: `${i.name} · ${i.title}`, detail: i.detail, at: i.submittedAt, href: HREF.expense })),
    purchases: purchases.map((r) => ({
      kind: "purchase" as const,
      key: `purchase:${r.id}`,
      title: r.jobNumber === "Stock" ? `Request #${r.id} · Stock` : `Request #${r.id} · Job ${r.jobNumber}`,
      detail: r.needsApproval ? "needs approval" : r.jobName,
      at: r.requestedAt,
      href: HREF.purchase,
    })),
    pto,
    workOrders: queue
      .filter((i) => i.kind === "work_order")
      .map((i) => ({ kind: "work_order" as const, key: i.key, title: i.title, detail: i.detail, at: i.submittedAt, href: HREF.work_order })),
    ncrs: queue
      .filter((i) => i.kind === "ncr")
      .map((i) => ({ kind: "ncr" as const, key: i.key, title: i.title, detail: i.detail, at: i.submittedAt, href: HREF.ncr })),
    stockAdjusts: queue
      .filter((i) => i.kind === "stock_adjust")
      .map((i) => ({ kind: "stock_adjust" as const, key: i.key, title: i.title, detail: i.detail, at: i.submittedAt, href: HREF.stock_adjust })),
  };
}

export function pendingCounts(p: MyPending): Record<PendingKind, number> {
  return {
    timesheet: p.timesheets.length,
    estimate: p.estimates.length,
    expense: p.expenses.length,
    purchase: p.purchases.length,
    pto: p.pto.length,
    work_order: p.workOrders.length,
    ncr: p.ncrs.length,
    stock_adjust: p.stockAdjusts.length,
  };
}
