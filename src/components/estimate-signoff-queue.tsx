import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { listContractReviewQueue } from "@/lib/contract-review";

const money = (n: number) => n.toLocaleString("en-US", { style: "currency", currency: "USD" });

/**
 * Estimates on Approvals. A published revision waits here until its contract review
 * can be accepted. There is no Reject button: Not feasible on the review is the rejection.
 * Accept also waits for every signature the tier lists.
 */
export function EstimateSignoffQueue() {
  const q = useQuery({ queryKey: ["contract-review-queue"], queryFn: () => listContractReviewQueue() });
  const items = q.data ?? [];
  return (
    <section className="grid gap-3" data-testid="contract-review-queue">
      <p className="text-sm text-muted">
        Open the contract review on the estimate. Not feasible blocks accept.
        Accept also waits for every signature or parent-company approval the tier lists.
      </p>
      {q.isPending ? <p className="text-sm text-muted">Loading…</p> : null}
      {q.isError ? <p className="text-sm text-danger">Could not load contract reviews.</p> : null}
      {!q.isPending && items.length === 0 ? <p className="text-sm text-muted">Nothing is waiting.</p> : null}
      <ul className="grid gap-2">
        {items.map((item) => (
          <li key={item.revisionId} className="rounded-xl border border-border bg-surface p-3">
            <Link to="/jobs/$ref" params={{ ref: item.ref }} search={{ tab: "review" }} className="font-medium hover:underline">
              {item.ref} · {item.name} · Rev {item.rev}
            </Link>
            <p className="mt-1 text-sm text-muted">{item.detail}</p>
            {item.amount ? <p className="text-sm tabular-nums">{money(item.amount)}</p> : null}
          </li>
        ))}
      </ul>
    </section>
  );
}
