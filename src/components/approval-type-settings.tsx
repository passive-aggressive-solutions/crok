import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { useStickyBar } from "@/lib/sticky-obstruction";
import { getApprovalSettings, setApprovalSettings } from "@/lib/approvals";

type Switches = { enabled: boolean; timesheets: boolean; receipts: boolean };

/**
 * Master, timesheet, and receipt switches. A type waits for approval only when the master
 * switch and that type's switch are both on. Save stays put and lights only when the form changed.
 */
export function ApprovalTypeSettings() {
  const qc = useQueryClient();
  const s = useQuery({ queryKey: ["approval-settings"], queryFn: () => getApprovalSettings() });
  const [draft, setDraft] = useState<Switches | null>(null);
  const [msg, setMsg] = useState("");
  const [error, setError] = useState("");
  const save = useMutation({
    mutationFn: (d: Switches) => setApprovalSettings({ data: d }),
    onSuccess: () => {
      setMsg("Saved.");
      setError("");
      setDraft(null);
      void qc.invalidateQueries({ queryKey: ["approval-settings"] });
      void qc.invalidateQueries({ queryKey: ["approvals"] });
      void qc.invalidateQueries({ queryKey: ["approval-count"] });
    },
    onError: (err) => setError(err instanceof Error ? err.message : "Could not save"),
  });
  const data = s.data;
  if (!data) return null;
  const loaded: Switches = { enabled: data.enabled, timesheets: data.timesheets, receipts: data.receipts };
  const cur = draft ?? loaded;
  const dirty = JSON.stringify(cur) !== JSON.stringify(loaded);
  const set = (patch: Partial<Switches>) => setDraft({ ...cur, ...patch });
  const onOff = (on: boolean) => (on ? "On" : "Off");

  return (
    <section className="rounded-xl border border-border bg-surface p-4" data-testid="approval-type-settings">
      <h2 className="font-display text-sm font-semibold uppercase tracking-wider text-muted">Timesheets and receipts</h2>
      <p className="mt-1 text-sm text-muted">
        A timesheet or a receipt waits for a supervisor only when Approvals are on and that type is on.
        With a type off, new items are recorded as approved: a receipt posts when it is accepted and does not sit in the queue,
        and a timesheet does not wait before labor can post.
        {data.writesCompanyDefault
          ? " You are editing the company default. A shop that has saved its own settings keeps those."
          : " These settings are for this shop. A shop that has not saved its own uses the company default."}
      </p>
      {!data.canEdit ? (
        <ul className="mt-3 grid gap-1 text-sm">
          <li>Approvals: {onOff(data.enabled)}</li>
          <li>Timesheets: {onOff(data.enabled && data.timesheets)}</li>
          <li>Receipts: {onOff(data.enabled && data.receipts)}</li>
        </ul>
      ) : (
        <form
          className="mt-3 grid gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (!dirty) return;
            save.mutate(cur);
          }}
        >
          <label className="flex min-h-10 items-center gap-2 text-sm">
            <input type="checkbox" checked={cur.enabled} onChange={(e) => set({ enabled: e.target.checked })} />
            Approvals on
          </label>
          <label className="flex min-h-10 items-center gap-2 text-sm">
            <input type="checkbox" checked={cur.timesheets} onChange={(e) => set({ timesheets: e.target.checked })} />
            Timesheets need approval
          </label>
          <label className="flex min-h-10 items-center gap-2 text-sm">
            <input type="checkbox" checked={cur.receipts} onChange={(e) => set({ receipts: e.target.checked })} />
            Receipts need approval
          </label>
          <p className="text-xs text-muted">
            In effect: timesheets {onOff(cur.enabled && cur.timesheets).toLowerCase()}, receipts {onOff(cur.enabled && cur.receipts).toLowerCase()}.
            Nobody approves their own time, receipt, purchase, or a reimbursement paid to them.
          </p>
          <SettingsSaveBar dirty={dirty} pending={save.isPending} onDiscard={dirty ? () => setDraft(null) : undefined} />
          {msg && !dirty ? <p className="text-sm text-muted" role="status">{msg}</p> : null}
          {error ? <p className="text-sm text-danger" role="alert">{error}</p> : null}
        </form>
      )}
    </section>
  );
}

/** Sticky save. Primary only while the form differs from what was loaded. */
export function SettingsSaveBar({ dirty, pending, onDiscard, label = "Save" }: { dirty: boolean; pending: boolean; onDiscard?: () => void; label?: string }) {
  const barRef = useStickyBar("bottom");
  return (
    <div ref={barRef} className="sticky bottom-0 z-10 -mx-4 flex flex-wrap items-center gap-2 border-t border-border bg-surface/95 px-4 py-3 backdrop-blur">
      <Button type="submit" size="sm" variant={dirty ? "primary" : "secondary"} disabled={!dirty || pending}>
        {pending ? "Saving…" : dirty ? label : "Saved"}
      </Button>
      {dirty && onDiscard ? (
        <Button type="button" size="sm" variant="ghost" onClick={onDiscard}>Discard</Button>
      ) : null}
    </div>
  );
}
