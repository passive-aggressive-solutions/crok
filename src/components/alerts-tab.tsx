/** Diagnostics > Alerts: open alerts, history, and the rules (off by default). */
import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { BellRing } from "lucide-react";
import { cn } from "@/lib/cn";
import { acknowledgeAlert, checkAlertsNow, getAlerts, saveAlertRules, type AlertRow } from "@/lib/alerts";
import { alertRuleSpec, type AlertRule } from "@/lib/alerts-core";
import { formatDeviceStamp } from "@/lib/telemetry-core";

function stamp(iso: string | null): string {
  return iso ? formatDeviceStamp(new Date(iso)) : "";
}

function AlertLine({ a, canWrite, onAck }: { a: AlertRow; canWrite: boolean; onAck?: (id: number) => void }) {
  const spec = alertRuleSpec(a.key);
  return (
    <li className="flex flex-wrap items-start justify-between gap-2 rounded-md border border-border bg-raised px-3 py-2 text-sm" data-testid="alert-row">
      <div className="min-w-0">
        <p className="font-medium">
          <span className={cn("mr-2 rounded px-1.5 py-0.5 text-xs", a.severity === "critical" ? "bg-danger/15 text-danger" : "bg-warn/15 text-warn")}>
            {a.severity === "critical" ? "Critical" : "Warning"}
          </span>
          {spec?.label ?? a.key}
        </p>
        <p className="mt-0.5 text-muted">{a.message}</p>
        <p className="mt-0.5 text-xs text-muted">
          Raised {stamp(a.raisedAt)}
          {a.clearedAt ? " · cleared " + stamp(a.clearedAt) + (a.clearedWhy === "rule off" ? " (rule turned off)" : "") : " · last seen " + stamp(a.lastSeenAt)}
          {a.ackedAt ? " · acknowledged" : ""}
        </p>
      </div>
      {onAck && canWrite && !a.ackedAt ? (
        <button type="button" className="h-8 shrink-0 rounded-md border border-border px-2 text-xs hover:bg-surface" onClick={() => onAck(a.id)}>
          Acknowledge
        </button>
      ) : null}
    </li>
  );
}

export function AlertsTab() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["diag-alerts"], queryFn: () => getAlerts(), refetchInterval: 60_000, retry: false });
  const [draft, setDraft] = useState<AlertRule[] | null>(null);
  const [note, setNote] = useState("");
  useEffect(() => {
    if (q.data && draft == null) setDraft(q.data.rules);
  }, [q.data, draft]);
  const refresh = () => qc.invalidateQueries({ queryKey: ["diag-alerts"] });
  const save = useMutation({
    mutationFn: (rules: AlertRule[]) => saveAlertRules({ data: { rules } }),
    onSuccess: async () => {
      setNote("Rules saved.");
      setDraft(null);
      await refresh();
    },
    onError: (e) => setNote(e instanceof Error ? e.message : "Not saved."),
  });
  const ack = useMutation({ mutationFn: (id: number) => acknowledgeAlert({ data: { id } }), onSuccess: refresh });
  const check = useMutation({
    mutationFn: () => checkAlertsNow(),
    onSuccess: async (r) => {
      setNote(r.checked ? "Checked: " + r.raised + " raised, " + r.cleared + " cleared." : "Every rule is off, so nothing was checked.");
      await refresh();
    },
    onError: (e) => setNote(e instanceof Error ? e.message : "Check failed."),
  });

  if (q.isPending) return <p className="text-sm text-muted">Loading alerts…</p>;
  if (q.isError) return <p className="text-sm text-danger">Alerts could not load.</p>;
  const d = q.data;
  const rules = draft ?? d.rules;
  const dirty = JSON.stringify(rules) !== JSON.stringify(d.rules);
  const edit = (key: string, patch: Partial<AlertRule>) => setDraft(rules.map((r) => (r.key === key ? { ...r, ...patch } : r)));

  return (
    <div className="grid gap-3" data-testid="diag-alerts">
      {!d.installed ? <p className="text-sm text-muted">Alerts need the 0284 migration. Nothing is checked until it runs.</p> : null}
      <section className="rounded-xl border border-border bg-surface px-4 py-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="flex items-center gap-2 text-sm font-semibold">
            <BellRing className="h-4 w-4" aria-hidden /> Open alerts ({d.open.length})
          </h3>
          {d.canWrite ? (
            <button
              type="button"
              className="h-8 rounded-md border border-border px-2 text-xs hover:bg-raised"
              disabled={check.isPending}
              onClick={() => check.mutate()}
            >
              {check.isPending ? "Checking…" : "Check now"}
            </button>
          ) : null}
        </div>
        {d.open.length ? (
          <ul className="mt-2 grid gap-2">
            {d.open.map((a) => (
              <AlertLine key={a.id} a={a} canWrite={d.canWrite} onAck={(id) => ack.mutate(id)} />
            ))}
          </ul>
        ) : (
          <p className="mt-1 text-sm text-muted">No open alerts.</p>
        )}
        {d.lastCheck ? <p className="mt-2 text-xs text-muted">Last check {stamp(d.lastCheck.at)}.</p> : null}
      </section>

      <section className="rounded-xl border border-border bg-surface px-4 py-3" data-testid="alert-rules">
        <h3 className="text-sm font-semibold">Rules</h3>
        <p className="mt-0.5 text-xs text-muted">
          Every rule is off until turned on. Checks run every five minutes. Email goes to the install owners through system mail.
        </p>
        <div className="mt-2 grid gap-1.5">
          {rules.map((r) => {
            const spec = alertRuleSpec(r.key);
            if (!spec) return null;
            return (
              <div key={r.key} className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm" title={spec.help}>
                <label className="flex min-w-[16rem] items-center gap-2">
                  <input type="checkbox" checked={r.enabled} disabled={!d.canWrite} onChange={(e) => edit(r.key, { enabled: e.target.checked })} />
                  <span>{spec.label}</span>
                </label>
                {spec.editable ? (
                  <label className="flex items-center gap-1 text-xs text-muted">
                    at
                    <input
                      type="number"
                      className="h-7 w-20 rounded border border-border bg-raised px-1 text-right text-sm text-fg"
                      min={spec.min}
                      max={spec.max}
                      value={r.threshold}
                      disabled={!d.canWrite}
                      onChange={(e) => edit(r.key, { threshold: Number(e.target.value) })}
                    />
                    {spec.unit}
                  </label>
                ) : null}
                <label className="flex items-center gap-1 text-xs text-muted">
                  <input type="checkbox" checked={r.email} disabled={!d.canWrite} onChange={(e) => edit(r.key, { email: e.target.checked })} />
                  email
                </label>
              </div>
            );
          })}
        </div>
        {d.canWrite ? (
          <div className="mt-2 flex items-center gap-2">
            <button
              type="button"
              className="h-8 rounded-md bg-primary px-3 text-xs font-semibold text-primary-fg disabled:opacity-50"
              disabled={!dirty || save.isPending}
              onClick={() => save.mutate(rules)}
            >
              Save rules
            </button>
            {dirty ? (
              <button type="button" className="h-8 rounded-md px-2 text-xs text-muted hover:text-fg" onClick={() => setDraft(d.rules)}>
                Undo
              </button>
            ) : null}
          </div>
        ) : null}
        {note ? <p className="mt-1 text-xs text-muted">{note}</p> : null}
      </section>

      {d.history.length ? (
        <details className="rounded-xl border border-border bg-surface px-4 py-3">
          <summary className="cursor-pointer text-sm font-semibold">Cleared ({d.history.length} most recent)</summary>
          <ul className="mt-2 grid gap-2">
            {d.history.map((a) => (
              <AlertLine key={a.id} a={a} canWrite={false} />
            ))}
          </ul>
        </details>
      ) : null}
    </div>
  );
}
