import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/input";
import { formatPtoHours, vacationSpan } from "@/lib/pto-core";
import { getMyPto, requestPto } from "@/lib/pto";

/** Home: available PTO and a vacation request. The request goes to that person's manager. */
export function PtoHome() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["my-pto"], queryFn: () => getMyPto() });
  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const send = useMutation({
    mutationFn: () => requestPto({ data: { start, end, note } }),
    onSuccess: () => {
      setStart("");
      setEnd("");
      setNote("");
      setError(null);
      void qc.invalidateQueries({ queryKey: ["my-pto"] });
      void qc.invalidateQueries({ queryKey: ["my-approvals"] });
    },
    onError: (err) => setError(err instanceof Error ? err.message : "Could not send the request"),
  });
  const data = q.data;
  if (q.isPending) return null;
  if (!data?.ready) return null;
  const preview = start && end ? vacationSpan(start, end, data.dayHours) : null;
  const manager = data.managerName ? `Your manager is ${data.managerName}.` : "An owner or admin approves this.";
  return (
    <section className="mt-6 rounded-xl border border-border bg-surface p-4" data-testid="me-pto">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="font-display text-lg font-semibold tracking-tight">PTO</h2>
        <p className="font-mono text-sm" data-testid="me-pto-available">
          Available {formatPtoHours(data.availableHours)} h
          {data.pendingHours > 0 ? <span className="text-muted"> · {formatPtoHours(data.pendingHours)} h waiting</span> : null}
        </p>
      </div>
      <p className="mt-1 text-sm text-muted">{manager} A vacation day is {formatPtoHours(data.dayHours)} hours, Monday through Friday.</p>
      <div className="mt-3 grid gap-3 sm:grid-cols-[10rem_10rem_minmax(0,1fr)_auto] sm:items-end">
        <div>
          <Label htmlFor="pto-start">First day</Label>
          <Input id="pto-start" type="date" className="mt-1" value={start} onChange={(e) => setStart(e.target.value)} />
        </div>
        <div>
          <Label htmlFor="pto-end">Last day</Label>
          <Input id="pto-end" type="date" className="mt-1" value={end} onChange={(e) => setEnd(e.target.value)} />
        </div>
        <div>
          <Label htmlFor="pto-note">Note</Label>
          <Input id="pto-note" className="mt-1" value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} />
        </div>
        <Button type="button" disabled={send.isPending || !start || !end} onClick={() => send.mutate()}>
          Request
        </Button>
      </div>
      {preview && preview.days > 0 ? <p className="mt-2 text-sm text-muted">{preview.days} weekday{preview.days === 1 ? "" : "s"} · {formatPtoHours(preview.hours)} h</p> : null}
      {error ? <p className="mt-2 text-sm text-danger">{error}</p> : null}
      {data.requests.length ? (
        <ul className="mt-3 max-h-40 divide-y divide-border overflow-y-auto text-sm">
          {data.requests.map((row) => (
            <li key={row.id} className="flex flex-wrap justify-between gap-2 py-1.5">
              <span>{row.start} to {row.end} · {formatPtoHours(row.hours)} h</span>
              <span className="text-muted">{row.status}{row.denyReason ? ` · ${row.denyReason}` : ""}</span>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
