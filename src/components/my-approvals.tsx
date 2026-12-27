import { useQuery } from "@tanstack/react-query";
import { DeviceStamp } from "@/components/device-stamp";
import { cn } from "@/lib/cn";
import { getMyPendingApprovals } from "@/lib/my-approvals";
import type { PendingItem, PendingKind } from "@/lib/my-approvals-core";

const LABEL: Record<PendingKind, string> = {
  timesheet: "Timesheets",
  estimate: "Estimates",
  expense: "Expenses",
  purchase: "Purchases",
  pto: "PTO",
  work_order: "Work orders",
  ncr: "Nonconformance",
  stock_adjust: "Stock",
};

/**
 * What is waiting on this person. Empty kinds stay hidden: they only see
 * approvals they are allowed to make, in their shop.
 */
export function MyApprovals() {
  const q = useQuery({ queryKey: ["my-approvals"], queryFn: () => getMyPendingApprovals() });
  const pending = q.data?.pending;
  const all: { kind: PendingKind; items: PendingItem[] }[] = pending
    ? [
        { kind: "timesheet", items: pending.timesheets },
        { kind: "estimate", items: pending.estimates },
        { kind: "expense", items: pending.expenses },
        { kind: "purchase", items: pending.purchases },
        { kind: "pto", items: pending.pto },
        { kind: "work_order", items: pending.workOrders },
        { kind: "ncr", items: pending.ncrs },
        { kind: "stock_adjust", items: pending.stockAdjusts },
      ]
    : [];
  const groups = all.filter((g) => g.items.length > 0);
  const total = groups.reduce((n, g) => n + g.items.length, 0);
  const hot = total > 0;
  return (
    <section
      className={cn("mt-6 rounded-xl border bg-surface p-4", hot ? "border-warn" : "border-border")}
      data-testid="me-approvals"
    >
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="font-display text-lg font-semibold tracking-tight">Waiting on you</h2>
        {hot ? (
          <span className="rounded-full bg-warn px-2 py-0.5 text-[11px] font-medium text-bg" data-testid="me-approvals-count">
            {total}
          </span>
        ) : null}
      </div>
      {q.isPending ? <p className="mt-2 text-sm text-muted">Loading…</p> : null}
      {q.isError ? <p className="mt-2 text-sm text-danger">Approvals did not load.</p> : null}
      {pending && total === 0 ? <p className="mt-2 text-sm text-muted">Nothing is waiting on your approval.</p> : null}
      {groups.length ? (
        <div className="mt-3 grid gap-4">
          {groups.map((g) => (
            <div key={g.kind}>
              <a className="inline-flex min-h-10 items-center gap-2 text-sm font-medium underline-offset-2 hover:underline" href={g.items[0].href}>
                {LABEL[g.kind]}
                <span className="rounded-full border border-border px-1.5 text-[11px]">{g.items.length}</span>
              </a>
              <ul className="mt-1 divide-y divide-border">
                {g.items.slice(0, 5).map((item) => (
                  <li key={item.key}>
                    <a className="grid min-h-10 gap-0.5 py-2 text-sm hover:text-fg" href={item.href} data-testid="me-approval-item">
                      <span className="font-medium">{item.title}</span>
                      <span className="text-xs text-muted">
                        {item.detail}
                        {item.at ? (
                          <>
                            {" · "}
                            <DeviceStamp iso={item.at} />
                          </>
                        ) : null}
                      </span>
                    </a>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      ) : null}
    </section>
  );
}
