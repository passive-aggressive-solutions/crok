/**
 * Dependency lines on Diagnostics, and the maintenance switches.
 * A switch saves on change. Admin rank or higher, and IT Admin.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { cn } from "@/lib/cn";
import { getDependencyReport, getModuleOffline, setModuleOffline } from "@/lib/dependencies/desk";
import { maintenanceAllowed } from "@/lib/dependencies/registry";
import { MutationStatus } from "@/components/save/save-status";

const TONE: Record<string, string> = {
  up: "border-ok/30 bg-ok/10",
  down: "border-danger/40 bg-danger/10",
  degraded: "border-warn/40 bg-warn/10",
  off: "border-border bg-bg",
  unchecked: "border-border bg-bg",
};

function latency(ms: number | null, state: string): string {
  if (ms == null || state === "off" || state === "unchecked") return "";
  return `${ms} ms`;
}

export function useDiagnosticsTone(dbDown: boolean | null): { pending: boolean; label: string; tone: "checking" | "green" | "amber" | "red" } {
  const q = useQuery({
    queryKey: ["dependency-health"],
    queryFn: () => getDependencyReport(),
    refetchInterval: 30_000,
    staleTime: 20_000,
    retry: false,
  });
  if (dbDown == null && !q.data) return { pending: true, label: "Checking", tone: "checking" };
  const tone: "green" | "amber" | "red" = dbDown || q.data?.tone === "red" ? "red" : q.data?.tone === "amber" ? "amber" : "green";
  const lead = q.data?.lead;
  const label = tone === "green" ? "Green" : tone === "amber" ? (lead ? `Amber · ${lead}` : "Amber") : lead ? `Red · ${lead}` : "Red · Database";
  return { pending: false, label, tone };
}

export function DiagnosticsBadge({ dbDown }: { dbDown: boolean | null }) {
  const tone = useDiagnosticsTone(dbDown);
  return (
    <span
      data-testid="diagnostics-badge"
      className={cn(
        "inline-flex items-center gap-2.5 rounded-sm border px-4 py-2 text-sm font-semibold uppercase tracking-[0.18em]",
        tone.tone === "checking" && "border-border text-muted",
        tone.tone === "green" && "border-ok/50 bg-ok text-bg",
        tone.tone === "amber" && "border-warn/50 bg-warn/15 text-warn",
        tone.tone === "red" && "border-danger bg-danger text-bg",
      )}
    >
      <span aria-hidden>{tone.tone === "green" ? "✓" : tone.tone === "amber" ? "!" : tone.tone === "red" ? "×" : "·"}</span>
      {tone.label}
    </span>
  );
}

export function DependencyPanel() {
  const q = useQuery({
    queryKey: ["dependency-health"],
    queryFn: () => getDependencyReport(),
    refetchInterval: 30_000,
    staleTime: 20_000,
    retry: false,
  });
  if (q.isPending) return <p className="text-sm text-muted">Checking dependencies…</p>;
  if (q.isError) return <p className="text-sm text-danger">Dependency check failed.</p>;
  const report = q.data;
  return (
    <div className="grid gap-4">
      <section className="rounded-xl border border-border bg-surface p-4">
        <p className="text-[10px] font-medium uppercase tracking-[0.16em] text-muted">Dependencies</p>
        <ul className="mt-2 grid gap-1.5">
          {report.probes.map((probe: { id: string; label: string; state: string; detail: string; latencyMs: number | null }) => (
            <li key={probe.id} data-testid={`dependency-${probe.id}`} className={cn("flex items-baseline justify-between gap-3 rounded-sm border px-2.5 py-1.5", TONE[probe.state] ?? TONE.off)}>
              <span className="min-w-0">
                <span className="text-sm font-medium text-fg">{probe.label}</span>
                <span className="mt-0.5 block text-xs text-muted">{probe.detail}</span>
              </span>
              <span className="shrink-0 font-mono text-xs tabular-nums text-muted">{latency(probe.latencyMs, probe.state)}</span>
            </li>
          ))}
        </ul>
      </section>
      <section className="rounded-xl border border-border bg-surface p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-[10px] font-medium uppercase tracking-[0.16em] text-muted">Modules</p>
        </div>
        <ul className="mt-2 grid gap-2">
          {report.modules.map((mod) => (
            <li key={mod.moduleId} data-testid={`dependency-module-${mod.moduleId}`} className="rounded-sm border border-border px-2.5 py-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm font-medium">{mod.label}</p>
                {report.canEdit && maintenanceAllowed(mod.moduleId) ? <OfflineSwitch moduleId={mod.moduleId} offline={mod.reason === "offline"} /> : null}
              </div>
              {mod.blocked ? <p className="mt-1 text-xs text-muted">{mod.message}</p> : null}
              {mod.hits.length ? (
                <p className="mt-1 text-xs text-muted">
                  {mod.hits.map((hit) => (hit.blocking ? `${hit.label} is down` : hit.label)).join(" · ")}
                </p>
              ) : (
                <p className="mt-1 text-xs text-muted">No dependency is affecting this module.</p>
              )}
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

function OfflineSwitch({ moduleId, offline }: { moduleId: string; offline: boolean }) {
  const q = useQueryClient();
  const save = useMutation({
    mutationKey: ["module-offline", moduleId],
    mutationFn: (next: boolean) => setModuleOffline({ data: { moduleId, offline: next } }),
    onSuccess: async () => {
      await q.invalidateQueries({ queryKey: ["dependency-health"] });
      await q.invalidateQueries({ queryKey: ["module-offline"] });
      await q.invalidateQueries({ queryKey: ["module-hold"] });
    },
  });
  const checked = save.isPending ? Boolean(save.variables) : offline;
  return (
    <label className="inline-flex items-center gap-2 text-xs text-muted">
      <input
        type="checkbox"
        checked={checked}
        disabled={save.isPending}
        onChange={(event) => save.mutate(event.target.checked)}
      />
      Offline for maintenance
      <MutationStatus pending={save.isPending} error={save.isError} success={save.isSuccess} />
    </label>
  );
}

export function ModuleMaintenance() {
  const q = useQuery({ queryKey: ["module-offline"], queryFn: () => getModuleOffline(), staleTime: 15_000, retry: false });
  const client = useQueryClient();
  const save = useMutation({
    mutationKey: ["module-offline"],
    mutationFn: (input: { moduleId: string; offline: boolean }) => setModuleOffline({ data: input }),
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: ["module-offline"] });
      await client.invalidateQueries({ queryKey: ["module-hold"] });
      await client.invalidateQueries({ queryKey: ["dependency-health"] });
    },
  });
  if (q.isPending || q.isError || !q.data?.canEdit) return null;
  return (
    <section data-testid="module-maintenance" className="rounded-xl border border-border bg-surface p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-sm font-medium">Module maintenance</h2>
          <p className="mt-1 text-xs text-muted">Take a module offline. People see a short message instead of an error. Diagnostics stays available.</p>
        </div>
        <MutationStatus pending={save.isPending} error={save.isError} success={save.isSuccess} />
      </div>
      <ul className="mt-3 grid gap-1.5">
        {q.data.modules.map((mod) => {
          const pending = save.isPending && save.variables?.moduleId === mod.moduleId;
          const checked = pending ? Boolean(save.variables?.offline) : mod.offline;
          return (
            <li key={mod.moduleId} className="flex items-center justify-between gap-3 rounded-sm border border-border px-2.5 py-1.5">
              <span className="text-sm">{mod.label}</span>
              <label className="inline-flex items-center gap-2 text-xs text-muted">
                <input
                  type="checkbox"
                  checked={checked}
                  disabled={save.isPending}
                  onChange={(event) => save.mutate({ moduleId: mod.moduleId, offline: event.target.checked })}
                />
                Offline
              </label>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
