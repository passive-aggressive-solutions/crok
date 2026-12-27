import { useEffect, useState } from "react";
import { cn } from "@/lib/cn";
import { formatDeviceStamp } from "@/lib/telemetry-core";
import {
  formatMetric,
  groupedMetrics,
  metricTone,
  parseSentinel,
  type SentinelSnap,
} from "@/lib/sentinel";
import { RACK } from "@/lib/rack";

function SentinelTime({ iso }: { iso?: string }) {
  const [label, setLabel] = useState("live");
  useEffect(() => {
    if (!iso) {
      setLabel("live");
      return;
    }
    const at = new Date(iso);
    setLabel(Number.isFinite(at.getTime()) ? formatDeviceStamp(at) : "live");
  }, [iso]);
  return <>{label}</>;
}

export function SentinelBoard({ stats }: { stats?: Record<string, string | number> }) {
  const snap = parseSentinel(stats);
  if (!snap) {
    return (
      <div className="rounded-xl border border-border bg-surface p-4">
        <p className="text-[10px] font-medium uppercase tracking-[0.16em] text-muted">EdgeKit Sentinel</p>
        <p className="mt-2 text-sm">
          Local agent API on the DevKit. Unix socket only — we pull the cache and post it here, so
          this desk can show every sensor Sentinel publishes.
        </p>
        <p className="mt-2 text-sm text-muted">
          Waiting on the next pulse from modalix (cron every minute). No placeholder values.
        </p>
        <p className="mt-2 font-mono text-xs text-muted">
          socket /run/edgekitai-sentinel/api.sock · host {RACK.edgekit}
        </p>
      </div>
    );
  }
  const groups = groupedMetrics(snap);
  const rails = snap.power?.rails ?? [];
  const procs = (snap.processes ?? []).slice(0, 8);
  const stamp = snap.latest?.timestamp;
  const n = groups.reduce((a, [, rows]) => a + rows.length, 0);
  return (
    <div className="rounded-xl border border-border bg-surface px-3 py-2">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
        <p className="text-[10px] font-medium uppercase tracking-[0.16em] text-muted">
          EdgeKit Sentinel
          <span className="ml-2 font-mono text-[11px] font-normal normal-case tracking-normal text-fg">
            {n} sensors
            {snap.power?.current != null ? ` · ${Number(snap.power.current).toFixed(2)} W` : ""}
            {snap.power?.average != null ? ` · avg ${Number(snap.power.average).toFixed(2)}` : ""}
            {snap.power?.peak != null ? ` · peak ${Number(snap.power.peak).toFixed(2)}` : ""}
          </span>
        </p>
        <p className="font-mono text-[10px] text-muted">
          {snap.power?.profile ? `${snap.power.profile} · ` : ""}
          <SentinelTime iso={stamp} />
        </p>
      </div>
      {rails.length ? (
        <p className="mt-1 truncate font-mono text-[10px] leading-4 text-muted">
          {rails
            .map((r) => `${r.label || r.key} ${r.watts != null ? Number(r.watts).toFixed(2) : "—"}`)
            .join("   ")}
        </p>
      ) : null}
      <div className="mt-1.5 grid gap-x-4 gap-y-1.5 lg:grid-cols-2">
        {groups.map(([name, rows]) => (
          <div key={name} className={rows.length > 12 ? "lg:col-span-2" : ""}>
            <p className="text-[9px] font-medium uppercase tracking-[0.14em] text-muted">
              {name}
              <span className="ml-1 font-mono normal-case tracking-normal">{rows.length}</span>
            </p>
            <ul
              className={cn(
                "grid gap-x-3 font-mono text-[10px] leading-4",
                rows.length > 12
                  ? "grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6"
                  : "grid-cols-2",
              )}
            >
              {rows.map(({ m, val }) => {
                const tone = metricTone(val, m);
                return (
                  <li key={m.key} className="flex min-w-0 justify-between gap-2">
                    <span className="truncate text-muted" title={m.description || m.label}>
                      {m.short || m.label || m.key}
                    </span>
                    <span
                      className={cn(
                        "shrink-0 tabular-nums",
                        tone === "danger" && "text-danger",
                        tone === "warn" && "text-warn",
                        tone === "ok" && "text-ok",
                      )}
                    >
                      {formatMetric(val, m.unit)}
                    </span>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </div>
      {procs.length ? (
        <p className="mt-1.5 truncate font-mono text-[10px] leading-4 text-muted">
          {procs
            .map(
              (p) =>
                `${p.name || "proc"}${p.cpu_pct != null ? ` ${Number(p.cpu_pct).toFixed(0)}%` : ""}`,
            )
            .join("   ·   ")}
        </p>
      ) : null}
      {snap.power?.last_error ? (
        <p className="mt-1 text-[10px] text-danger">{snap.power.last_error}</p>
      ) : null}
    </div>
  );
}

export function hasSentinel(stats?: Record<string, string | number>) {
  return Boolean(parseSentinel(stats) as SentinelSnap | null);
}
