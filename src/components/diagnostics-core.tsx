/** CORE Diagnostics tabs: database, system (disk, backups, services, mail test). No add-on imports. */
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Activity, Archive, Cpu, Database, HardDrive, KeyRound, Mail, Server } from "lucide-react";
import { cn } from "@/lib/cn";
import { getConfigCheck, getCoreHealth } from "@/lib/diagnostics";
import { remoteGateCountLine, remoteGatePlaceLine, remoteGateRecentLine } from "@/lib/remote-gate-copy";
import { getIngestFault } from "@/lib/writer-fault";
import { getDbDiagnostics } from "@/lib/db-diagnostics";
import { formatBytes } from "@/lib/db-diagnostics-core";
import { testSystemMail } from "@/lib/system-mail-settings";
import { Tile, healthOf } from "@/components/diag-ui";
import { useDiagnosticsWrite } from "@/components/diagnostics-mode";
import { aiLimitHint } from "@/lib/diag-display-core";
import { formatDeviceStamp } from "@/lib/telemetry-core";

export const CORE_TABS = [
  { id: "database", label: "Database" },
  { id: "system", label: "System" },
  { id: "configuration", label: "Configuration" },
  { id: "dependencies", label: "Dependencies" },
  { id: "alerts", label: "Alerts" },
] as const;

/** Latest failed device write. Shown only when Diagnostics read allows it. */
export function IngestFaultBanner() {
  const q = useQuery({
    queryKey: ["ingest-fault"],
    queryFn: () => getIngestFault(),
    refetchInterval: 8000,
    retry: false,
  });
  const fault = q.data;
  if (!fault) return null;
  const when = <DeviceTime iso={fault.at} />;
  return (
    <p className="mb-3 rounded-sm border border-danger/40 bg-danger/10 px-3 py-2 text-sm text-danger" role="status">
      <span className="font-semibold">Last ingest error</span>
      <span className="ml-2 font-mono text-xs">{when}</span>
      <span className="mt-1 block break-words font-mono text-xs">
        {fault.kind}: {fault.message}
      </span>
    </p>
  );
}

export function DatabaseTab() {
  const q = useQuery({
    queryKey: ["db-diagnostics"],
    queryFn: () => getDbDiagnostics(),
    refetchInterval: 60_000,
    retry: false,
  });
  if (q.isPending) return <p className="text-sm text-muted">Reading the database catalog…</p>;
  if (q.isError) {
    return (
      <p className="rounded-sm border border-danger/40 bg-danger/10 px-3 py-2 text-sm text-danger">
        Database diagnostics failed: {q.error instanceof Error ? q.error.message : String(q.error)}
      </p>
    );
  }
  const x = q.data;
  const t = x.target;
  const where =
    t.provider === "neon"
      ? [t.region, t.endpoint, t.pooled ? "pooled" : null, t.database].filter(Boolean).join(" · ")
      : t.provider === "postgres"
        ? [t.host && `${t.host}:${t.port}`, t.database].filter(Boolean).join(" · ")
        : "in-process, no DATABASE_URL";
  const m = x.migrations;
  return (
    <div className="grid gap-3 lg:grid-cols-[minmax(0,16rem)_minmax(0,1fr)] [&>*]:min-w-0">
      <div className="grid min-w-0 content-start gap-3 [&>*]:min-w-0">
        <Tile
          icon={Database}
          label="Database"
          value={t.provider === "neon" ? "Neon" : t.provider === "postgres" ? "Postgres" : "PGLite"}
          hint={`${t.label} · ${where}`}
          tone={x.pingMs != null ? "ok" : "fault"}
        />
        <Tile
          icon={Activity}
          label="Round trip"
          value={x.pingMs != null ? `${x.pingMs} ms` : "failed"}
          hint="select 1 from the app server"
          tone={x.pingMs != null ? healthOf(x.pingMs, true) : "fault"}
        />
        <Tile
          icon={Server}
          label="Postgres"
          value={x.version ?? "—"}
          hint={`${formatBytes(x.sizeBytes)} on disk · ${x.tableCount} tables` +
            (x.connections
              ? ` · ${x.connections.total} conn (${x.connections.active} active${x.connections.max ? ` / ${x.connections.max} max` : ""})`
              : "")}
        />
        <Tile icon={Cpu} label="App server (probe)" value={x.probe.where} hint={x.probe.detail} />
        <Tile
          icon={Database}
          label="Migrations"
          value={m ? `${m.applied} / ${m.inRepo}` : "unknown"}
          hint={
            m
              ? m.pending.length
                ? `${m.pending.length} pending: ${m.pending.join(", ")}`
                : `Up to date · latest ${m.latestApplied ?? "—"}` +
                  (m.unknown.length ? ` · ${m.unknown.length} not in this build` : "")
              : "could not read _migrations"
          }
          tone={!m ? "fault" : m.pending.length ? "warn" : "ok"}
        />
      </div>
      <section className="rounded-xl border border-border bg-surface p-4">
        {x.errors.length ? (
          <ul className="mb-3 rounded-sm border border-danger/40 bg-danger/10 px-3 py-2 text-xs text-danger">
            {x.errors.map((e) => (
              <li key={e}>{e}</li>
            ))}
          </ul>
        ) : null}
        <p className="text-[10px] font-medium uppercase tracking-[0.16em] text-muted">
          Tables in {t.provider === "neon" ? "Neon" : t.provider === "postgres" ? "Postgres" : "PGLite"} · all shops ·
          ~ = planner estimate
        </p>
        <div className="mt-3 grid gap-4">
          {x.groups.map((g) => (
            <div key={g.module}>
              <p className="text-xs font-medium text-fg">
                {g.module} <span className="font-mono text-muted">· {g.rows.toLocaleString()} rows</span>
              </p>
              <div className="mt-1.5 grid grid-cols-[repeat(auto-fill,minmax(9rem,1fr))] gap-2">
                {g.tables.map((r) => (
                  <div
                    key={`${r.schema}.${r.name}`}
                    title={`${formatBytes(r.bytes)}${r.exact ? "" : " · estimated rows"}`}
                    className="flex items-center justify-between gap-2 rounded-sm border border-border bg-bg px-3 py-2"
                  >
                    <span className="min-w-0 truncate font-mono text-xs text-muted">{r.name}</span>
                    <span className={cn("font-mono text-sm tabular-nums", r.rows == null ? "text-danger" : "text-fg")}>
                      {r.rows == null ? "error" : `${r.exact ? "" : "~"}${r.rows.toLocaleString()}`}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
        <p className="mt-3 text-[11px] text-subtle">Read <DeviceTime iso={x.at} /> · read-only</p>
      </section>
    </div>
  );
}

export function SystemTab() {
  const canWrite = useDiagnosticsWrite();
  const q = useQuery({ queryKey: ["core-health"], queryFn: () => getCoreHealth(), refetchInterval: 30_000, retry: false });
  const [to, setTo] = useState("");
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  if (q.isPending) return <p className="text-sm text-muted">Checking disk, backups and services…</p>;
  if (q.isError) return <p className="text-sm text-danger">System check failed: {q.error instanceof Error ? q.error.message : String(q.error)}</p>;
  const h = q.data;
  const test = async () => {
    setBusy(true);
    setMsg("");
    try {
      const r = await testSystemMail({ data: { to } });
      setMsg(r.ok ? r.message : `Test failed: ${r.message}`);
    } catch (e) {
      setMsg(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="grid gap-3">
      <div data-testid="remote-gate" className="rounded-xl border border-border bg-surface px-4 py-3">
        <p className="text-sm text-fg">{remoteGatePlaceLine(h.remoteGate.place, h.remoteGate.mode)}</p>
        {h.remoteGate.wouldRefuse24h !== null ? (
          <p className="mt-1 text-sm text-muted">{remoteGateCountLine(h.remoteGate.wouldRefuse24h)}</p>
        ) : null}
        {h.remoteGate.recent.length > 0 ? (
          <ul data-testid="remote-gate-recent" className="mt-2 grid gap-1 text-sm text-muted">
            {h.remoteGate.recent.map((row) => (
              <li key={`${row.at}:${row.userId}:${row.ingress}:${row.reason}`}>{remoteGateRecentLine(row)}</li>
            ))}
          </ul>
        ) : null}
      </div>
      <div className="grid gap-3 lg:grid-cols-[minmax(0,16rem)_minmax(0,1fr)] [&>*]:min-w-0">
      <div className="grid min-w-0 content-start gap-3 [&>*]:min-w-0">
        <Tile
          icon={HardDrive}
          label="Disk"
          value={h.disk.available ? `${h.disk.usedPct}% used` : "n/a"}
          hint={h.disk.available ? `${formatBytes(h.disk.freeBytes)} free of ${formatBytes(h.disk.totalBytes)} · ${h.disk.dir}` : `Hosted: no local disk (${h.disk.dir})`}
          tone={h.disk.tone}
        />
        <Tile icon={Archive} label="Backups" value={h.backups.configured ? (h.backups.ageHours != null ? `${h.backups.ageHours} h` : "none") : "not set up"} hint={h.backups.detail} tone={h.backups.tone} />
        <Tile icon={Cpu} label="AI in flight" value={String(h.ai.inFlight)} hint={aiLimitHint(h.ai)} />
        <div data-testid="legacy-developer-grants">
          <Tile
            icon={KeyRound}
            label="Legacy developer grants"
            value={String(h.legacyDeveloperGrants.total)}
            hint={`${h.legacyDeveloperGrants.recent} in the last 14 days`}
            tone={h.legacyDeveloperGrants.recent > 0 ? "warn" : "ok"}
          />
        </div>
        <Tile
          icon={Server}
          label="Background jobs"
          value={h.jobs.installed ? String(h.jobs.pending) : "n/a"}
          hint={h.jobs.installed ? `${h.jobs.running} running · ${h.jobs.failed} failed` : "Job schema is not installed yet."}
          tone={h.jobs.failed > 0 ? "warn" : undefined}
        />
      </div>
      <section className="rounded-xl border border-border bg-surface p-4">
        <p className="text-[10px] font-medium uppercase tracking-[0.16em] text-muted">Services</p>
        <ul className="mt-2 grid gap-1.5">
          {h.services.map((s) => {
            const down = s.id === "windows" && !s.ok;
            return (
              <li
                key={s.id}
                data-testid={s.id === "windows" ? "windows-signin" : undefined}
                className={cn(
                  "flex items-baseline gap-2 rounded-sm border px-2.5 py-1.5",
                  s.ok ? "border-ok/30 bg-ok/10" : down ? "border-danger/40 bg-danger/10" : "border-border bg-bg",
                )}
              >
                <span className={cn("w-36 shrink-0 text-xs font-semibold", s.ok ? "text-ok" : down ? "text-danger" : "text-muted")}>{s.label}</span>
                <span className={cn("min-w-0 break-words text-[11px]", down ? "text-danger" : "text-muted")}>{s.detail}</span>
              </li>
            );
          })}
          {h.officeOpens ? (
            <li data-testid="office-open-timings" className="rounded-sm border border-border bg-bg px-2.5 py-1.5">
              <p className="text-xs font-semibold text-fg">Office open timing</p>
              {h.officeOpens.length === 0 ? (
                <p className="mt-1 text-[11px] text-muted">No office opens in this process yet.</p>
              ) : (
                <ul className="mt-1 grid gap-1">
                  {h.officeOpens.map((row, index) => (
                    <li key={`${row.at}:${row.kind}:${index}`} className="text-[11px] text-muted">
                      <DeviceTime iso={row.at} />
                      {" · "}
                      {row.kind === "cell" ? "Spreadsheet" : row.kind === "word" ? "Document" : row.kind === "slide" ? "Slides" : "PDF"}
                      {` · click ${row.marks.click} ms · ticket ${row.marks.ticket} ms · session ${row.marks.session} ms · editor ${row.marks.editor} ms · app ${row.marks.appReady} ms · file ${row.marks.documentReady} ms`}
                    </li>
                  ))}
                </ul>
              )}
            </li>
          ) : null}
        </ul>
        {canWrite ? (
          <div className="mt-4 flex flex-wrap items-center gap-2">
            <Mail className="size-4 text-muted" />
            <input className="w-[18rem] max-w-full rounded-md border border-border bg-bg px-3 py-1.5 text-sm" type="email" value={to} onChange={(e) => setTo(e.target.value)} placeholder="Send a test to…" />
            <button type="button" disabled={busy || !to} onClick={test} className="rounded-md border border-border px-3 py-1.5 text-sm disabled:opacity-50">
              System mail test
            </button>
            {msg ? <span className="text-xs" role="status">{msg}</span> : null}
          </div>
        ) : null}
        {h.jobs.recentErrors.length > 0 ? (
          <ul className="mt-3 grid gap-1">
            {h.jobs.recentErrors.map((e) => (
              <li key={`${e.at}-${e.task}`} className="text-[11px] text-danger">
                <span className="font-mono">{e.task}</span> {e.error}
              </li>
            ))}
          </ul>
        ) : null}
        <p className="mt-3 text-[11px] text-subtle">Read <DeviceTime iso={h.at} /> · read-only</p>
      </section>
      </div>
    </div>
  );
}

/** Device clock, painted after mount so a server stamp is never shown. */
function DeviceTime({ iso }: { iso?: string | null }) {
  const [label, setLabel] = useState("");
  useEffect(() => {
    if (!iso) {
      setLabel("");
      return;
    }
    const at = new Date(iso);
    setLabel(Number.isFinite(at.getTime()) ? formatDeviceStamp(at) : "");
  }, [iso]);
  return <>{label}</>;
}

export function ConfigurationCard() {
  const q = useQuery({ queryKey: ["config-check"], queryFn: () => getConfigCheck(), retry: false, refetchInterval: 60_000 });
  if (q.isPending) return <p className="text-sm text-muted lg:col-span-2">Reading configuration…</p>;
  if (q.isError) {
    return (
      <p className="rounded-sm border border-danger/40 bg-danger/10 px-3 py-2 text-sm text-danger lg:col-span-2">
        {q.error instanceof Error ? q.error.message : "Configuration check failed."}
      </p>
    );
  }
  const rows = q.data.rows;
  const missingRequired = rows.filter((r) => r.required && !r.set);
  let last = "";
  return (
    <section className="min-w-0 rounded-xl border border-border bg-surface p-4 lg:col-span-2">
      <p className="text-[10px] font-medium uppercase tracking-[0.16em] text-muted">Configuration</p>
      <p className="mt-1 text-sm text-muted">
        {missingRequired.length
          ? `${missingRequired.length} required ${missingRequired.length === 1 ? "setting is" : "settings are"} missing. Values are not shown.`
          : "Required settings are set. Values are not shown."}
      </p>
      {missingRequired.length > 0 ? (
        <p className="mt-2 rounded-sm border border-danger/40 bg-danger/10 px-3 py-2 text-sm text-danger">
          Missing required: {missingRequired.map((r) => r.name).join(", ")}
        </p>
      ) : null}
      <ul className="mt-3 grid gap-1">
        {rows.map((r) => {
          const head = r.groupLabel !== last;
          last = r.groupLabel;
          return (
            <li key={r.name} className="min-w-0">
              {head ? <p className="mb-1 mt-3 text-[10px] font-medium uppercase tracking-[0.16em] text-muted">{r.groupLabel}</p> : null}
              <div className={cn("flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5 rounded-sm border px-2.5 py-1.5", r.legacy ? "border-warn/40 bg-warn/10" : r.required && !r.set ? "border-danger/40 bg-danger/10" : "border-border bg-bg")}>
                <span className="w-56 max-w-full shrink-0 break-all font-mono text-[11px]">{r.name}</span>
                {r.legacy ? (
                  <span className="min-w-0 text-[11px] font-semibold text-warn">{r.degraded}</span>
                ) : (
                  <>
                    <span className={cn("w-16 shrink-0 text-[11px] font-semibold", r.set ? "text-ok" : r.required ? "text-danger" : "text-muted")}>{r.set ? "set" : "missing"}</span>
                    <span className="text-[10px] uppercase tracking-wide text-subtle">{r.required ? "required" : "optional"}</span>
                    {!r.set ? <span className="min-w-0 basis-full text-[11px] text-muted sm:basis-auto sm:flex-1">{r.degraded}</span> : null}
                  </>
                )}
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

