import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { LookArt } from "@/components/look-art";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/input";
import { cn } from "@/lib/cn";
import { decidePurchase, getPurchaseQueue } from "@/lib/job-materials";

type View = "approve" | "history";
const money = (n: number) => n.toLocaleString("en-US", { style: "currency", currency: "USD" });
const LABEL: Record<string, string> = {
  requested: "Requested",
  approved: "Approved",
  rejected: "Rejected",
  quoting: "Quoting",
  ordered: "Ordered",
  partial: "Partial",
  received: "Received",
  closed: "Closed",
};

/**
 * Purchases on Approvals: the job's Project Manager (or an owner or admin) approves or rejects.
 * Fulfillment — quotes, the PO, receipts, and close — is on Purchasing, not here.
 */
export function PurchaseQueue() {
  const qc = useQueryClient();
  const [view, setView] = useState<View>("approve");
  const [rejecting, setRejecting] = useState<number | null>(null);
  const [reason, setReason] = useState("");
  const [msg, setMsg] = useState("");
  const [error, setError] = useState("");
  const q = useQuery({ queryKey: ["purchase-queue", view], queryFn: () => getPurchaseQueue({ data: { view } }) });
  const step = useMutation({
    mutationFn: (v: { id: number; step: "approve" | "reject"; reason?: string }) => decidePurchase({ data: v }),
    onSuccess: (_r, v) => {
      setMsg(`Request #${v.id} ${v.step === "approve" ? "approved" : "rejected and returned"}.`);
      setError("");
      setRejecting(null);
      setReason("");
      void qc.invalidateQueries({ queryKey: ["purchase-queue"] });
      void qc.invalidateQueries({ queryKey: ["purchase-count"] });
      void qc.invalidateQueries({ queryKey: ["my-approvals"] });
    },
    onError: (err) => setError(err instanceof Error ? err.message : "Could not save"),
  });
  const data = q.data;
  const views: [View, string][] = [["approve", "To approve"], ["history", "History"]];
  return (
    <div className="grid gap-3" data-testid="purchase-queue">
      <p className="text-sm text-muted">
        Approved orders are fulfilled in <a className="underline" href="/purchasing">Purchasing</a>.
        Purchasing does not approve or reject.
      </p>
      <div className="flex gap-1" aria-label="Purchase view">
        {views.map(([v, label]) => (
          <button key={v} type="button" aria-pressed={view === v} onClick={() => setView(v)}
            className={cn("h-10 rounded-sm px-3 text-xs font-medium sm:h-8", view === v ? "bg-raised text-fg" : "text-muted hover:text-fg")}>
            {label}
          </button>
        ))}
      </div>
      {data && !data.ready ? <p className="text-sm text-muted">Purchase approval turns on when job material reaches production.</p> : null}
      {msg ? <p className="text-sm text-muted" role="status">{msg}</p> : null}
      {error ? <p className="text-sm text-danger" role="alert">{error}</p> : null}
      <ul className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-surface">
        {q.isPending ? <li className="px-4 py-6 text-sm text-muted">Loading…</li> : null}
        {data && data.requests.length === 0 ? <li className="px-4 py-6 text-center text-sm text-muted"><LookArt kind="done" />Nothing here.</li> : null}
        {(data?.requests ?? []).map((r) => (
          <li key={r.id} className="grid gap-2 px-4 py-3" data-testid="purchase-request">
            <div className="flex flex-wrap items-start gap-3">
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium">#{r.id} · {r.jobNumber === "Stock" ? "Stock" : `Job ${r.jobNumber}`} · {r.jobName}</p>
                {r.supplyLabel ? <p className="text-xs" data-testid="purchase-linked-wo">{r.supplyLabel}</p> : null}
                <p className="text-xs text-muted">
                  {r.requestedBy} · {r.requestedAt.slice(0, 10)} · {r.pm ? `PM ${r.pm}` : "no PM (owner/admin approve)"}
                  {r.vendor ? ` · ${r.vendor}` : ""}{r.orderRef ? ` · ${r.orderRef}` : ""}{r.rejectReason ? ` · Rejected: ${r.rejectReason}` : ""}
                  {r.note ? ` · ${r.note}` : ""}
                </p>
              </div>
              <span className="font-mono text-sm">{money(r.total)}</span>
              <span className={cn("rounded-full border border-border px-2.5 text-[11px] tracking-wider", r.needsApproval ? "" : "uppercase")}>
                {r.needsApproval ? "needs approval" : (LABEL[r.status] ?? r.status)}
              </span>
            </div>
            <ul className="text-xs text-muted">
              {r.lines.map((m) => <li key={m.id}>{m.qty} {m.unit} · {m.partNumber || m.description} · {m.costCode}</li>)}
            </ul>
            {r.canApprove ? (
              <div className="flex flex-wrap gap-2">
                <Button type="button" size="sm" disabled={step.isPending} onClick={() => step.mutate({ id: r.id, step: "approve" })}>Approve</Button>
                <Button type="button" size="sm" variant="secondary" onClick={() => { setRejecting(r.id); setReason(""); }}>Reject</Button>
              </div>
            ) : null}
            {rejecting === r.id ? (
              <form className="grid gap-2" onSubmit={(e) => { e.preventDefault(); step.mutate({ id: r.id, step: "reject", reason }); }}>
                <Textarea autoFocus rows={2} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} aria-label="Reason for rejecting"
                  placeholder="Why? The lines go back to the job as drafts." />
                <div className="flex gap-2">
                  <Button type="submit" size="sm" variant="danger" disabled={reason.trim().length < 3 || step.isPending}>Reject</Button>
                  <Button type="button" size="sm" variant="ghost" onClick={() => setRejecting(null)}>Cancel</Button>
                </div>
              </form>
            ) : null}
          </li>
        ))}
      </ul>
    </div>
  );
}
