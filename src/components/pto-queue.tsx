import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { APPROVALS_COUNT_KEY } from "@/components/approval-chip";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/cn";
import { formatPtoHours } from "@/lib/pto-core";
import { decidePto, listPtoApprovals } from "@/lib/pto";

type View = "pending" | "approved" | "denied";

/** Vacation requests waiting on a manager, or an owner or admin. */
export function PtoQueue() {
  const qc = useQueryClient();
  const [view, setView] = useState<View>("pending");
  const [reason, setReason] = useState<Record<number, string>>({});
  const [error, setError] = useState<string | null>(null);
  const q = useQuery({ queryKey: ["pto-approvals", view], queryFn: () => listPtoApprovals({ data: { view } }) });
  const decide = useMutation({
    mutationFn: (input: { id: number; decision: "approved" | "denied"; reason?: string }) => decidePto({ data: input }),
    onSuccess: async () => {
      setError(null);
      await qc.invalidateQueries({ queryKey: ["pto-approvals"] });
      await qc.invalidateQueries({ queryKey: ["my-approvals"] });
      await qc.invalidateQueries({ queryKey: APPROVALS_COUNT_KEY });
      await qc.invalidateQueries({ queryKey: ["labor"] });
    },
    onError: (err) => setError(err instanceof Error ? err.message : "Could not save that decision"),
  });
  const rows = q.data?.requests ?? [];
  return (
    <div className="flex min-h-0 flex-col gap-3" data-testid="pto-queue">
      <div className="flex gap-1" aria-label="PTO status">
        {(["pending", "approved", "denied"] as const).map((id) => (
          <button
            key={id}
            type="button"
            aria-pressed={view === id}
            onClick={() => setView(id)}
            className={cn("h-10 rounded-sm px-3 text-xs font-medium sm:h-8", view === id ? "bg-raised text-fg" : "text-muted hover:text-fg")}
          >
            {id === "pending" ? "To approve" : id === "approved" ? "Approved" : "Denied"}
          </button>
        ))}
      </div>
      {error ? <p className="text-sm text-danger">{error}</p> : null}
      {q.isPending ? <p className="text-sm text-muted">Loading…</p> : null}
      {!q.isPending && rows.length === 0 ? <p className="text-sm text-muted">Nothing in this list.</p> : null}
      <ul className="max-h-[calc(100dvh-16rem)] divide-y divide-border overflow-y-auto rounded-sm border border-border">
        {rows.map((row) => (
          <li key={row.id} className="grid gap-2 p-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center">
            <div>
              <p className="text-sm font-medium">{row.name}</p>
              <p className="text-sm text-muted">
                {row.start} to {row.end} · {formatPtoHours(row.hours)} h
                {row.note ? ` · ${row.note}` : ""}
                {row.denyReason ? ` · ${row.denyReason}` : ""}
              </p>
            </div>
            {view === "pending" && row.canDecide ? (
              <div className="flex flex-wrap items-center gap-2">
                <Input
                  aria-label={`Reason for ${row.name}`}
                  className="h-9 w-40"
                  placeholder="Reason to deny"
                  value={reason[row.id] ?? ""}
                  onChange={(e) => setReason((cur) => ({ ...cur, [row.id]: e.target.value }))}
                />
                <Button type="button" size="sm" disabled={decide.isPending} onClick={() => decide.mutate({ id: row.id, decision: "approved" })}>
                  Approve
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  disabled={decide.isPending}
                  onClick={() => decide.mutate({ id: row.id, decision: "denied", reason: reason[row.id] ?? "" })}
                >
                  Deny
                </Button>
              </div>
            ) : null}
          </li>
        ))}
      </ul>
    </div>
  );
}
