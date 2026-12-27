import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState, type ReactNode } from "react";
import { AppShell } from "@/components/app-shell";
import { StatusDot } from "@/components/ui/status-dot";
import { CoderDesk } from "@/components/coder-desk";
import { OwnerGatesPanel } from "@/components/owner-gates-panel";
import { CoderAutonomyPanel } from "@/components/coder-autonomy-panel";
import { PipelinePanel } from "@/components/pipeline-panel";
import { myAccess } from "@/lib/access";
import { cn } from "@/lib/cn";
import { getDeployDetail, getDeploysBoard, type DeploySummary } from "@/lib/deploys";
import {
  canSeeDeploys,
  commitUrl,
  formatDeviceStamp,
  formatDuration,
  requireDeploysBoard,
  resultLabel,
  showPending,
  sourceLabel,
  type ShippedCommit,
} from "@/lib/deploys-core";

const TABS = [
  { id: "overview", label: "Overview" },
  { id: "history", label: "History" },
  { id: "database", label: "Database" },
  { id: "pipeline", label: "Pipeline" },
  { id: "developer", label: "Developer" },
  { id: "approvals", label: "Approvals" },
] as const;

type TabId = (typeof TABS)[number]["id"];

/**
 * This device's zone, after mount. Server render and the first hydration pass
 * both see "—", so a UTC server cannot paint its own clock into the HTML.
 * The browser's own zone supplies the hour and the short label.
 */
function DeviceTime({ iso }: { iso: string | null | undefined }) {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    setReady(true);
  }, []);
  if (!ready) return "—";
  return formatDeviceStamp(iso);
}

function ShaLink({ sha, short, commitBase }: { sha: string; short: string; commitBase?: string }) {
  const href = commitUrl(sha, commitBase);
  const label = short || sha.slice(0, 7) || "—";
  if (!href) return <span className="font-mono text-sm">{label}</span>;
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      className="font-mono text-sm text-primary underline"
    >
      {label}
    </a>
  );
}

export function DeploysPage() {
  const access = useQuery({
    queryKey: ["my-access"],
    queryFn: () => myAccess(),
    staleTime: 30_000,
  });
  const allowed = access.data ? canSeeDeploys(access.data) : false;
  const board = useQuery({
    queryKey: ["deploys-board"],
    queryFn: async () => requireDeploysBoard(await getDeploysBoard()),
    enabled: allowed,
    retry: false,
    refetchInterval: (query) => (query.state.data?.running ? 3000 : 12000),
  });
  const [tab, setTab] = useState<TabId>("overview");

  return (
    <AppShell fill>
      <div className="flex h-full min-h-0 flex-1 flex-col" data-testid="deploys-page">
        <div className="shrink-0">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <h1 className="font-display text-2xl font-semibold tracking-tight">Deploys</h1>
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs text-muted">Times are on this device.</span>
              <Link to="/diagnostics" className="text-sm text-muted underline">
                Diagnostics
              </Link>
            </div>
          </div>
          <div className="mt-3 flex gap-1 overflow-x-auto border-b border-border pb-px">
            {TABS.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setTab(item.id)}
                className={cn(
                  "h-9 shrink-0 rounded-t-sm px-3 text-sm font-medium",
                  tab === item.id ? "bg-raised text-fg" : "text-muted hover:text-fg",
                )}
              >
                {item.label}
              </button>
            ))}
          </div>
        </div>
        <div className={cn("mt-3 min-h-0 flex-1", tab === "pipeline" || tab === "developer" ? "overflow-hidden" : "overflow-y-auto pb-4")}>
          {access.isPending ? <p className="text-sm text-muted">Checking…</p> : null}
          {access.data && !allowed ? (
            <p className="text-sm text-muted">
              Deploys is for the install owner or an admin of that shop.
            </p>
          ) : null}
          {allowed && tab === "pipeline" ? <PipelinePanel /> : null}
          {allowed && tab === "developer" ? <CoderDesk /> : null}
          {allowed && tab === "approvals" ? (
            <div className="flex flex-col gap-3">
              <OwnerGatesPanel />
              <CoderAutonomyPanel />
            </div>
          ) : null}
          {allowed && tab !== "pipeline" && tab !== "developer" && tab !== "approvals" && board.isPending ? (
            <p className="text-sm text-muted">Reading this server…</p>
          ) : null}
          {allowed && tab !== "pipeline" && tab !== "developer" && tab !== "approvals" && board.isError ? (
            <p className="rounded-sm border border-danger/40 bg-danger/10 px-3 py-2 text-sm text-danger">
              {board.error instanceof Error ? board.error.message : "Could not read deploys."}
            </p>
          ) : null}
          {board.data && tab === "overview" ? <Overview data={board.data} /> : null}
          {board.data && tab === "history" ? (
            <History
              rows={board.data.history}
              note={board.data.historyError}
              runningId={board.data.running?.id ?? null}
              commitBase={board.data.commitBase}
            />
          ) : null}
          {board.data && tab === "database" ? (
            <Database migrations={board.data.migrations} />
          ) : null}
        </div>
      </div>
    </AppShell>
  );
}

function Overview({ data }: { data: Awaited<ReturnType<typeof getDeploysBoard>> }) {
  const version = data.version;
  return (
    <div className="flex flex-col gap-3">
      <div className="grid gap-3 sm:grid-cols-3">
        <Card label="Running version">
          <ShaLink sha={version.sha} short={version.shortSha} commitBase={data.commitBase} />
          {version.version ? (
            <p className="mt-1 truncate text-xs text-muted">{version.version}</p>
          ) : null}
          {!version.sha ? (
            <p className="mt-1 text-xs text-muted">This build did not record a git SHA.</p>
          ) : null}
        </Card>
        <Card label="Build time">
          <p className="text-sm">
            <DeviceTime iso={version.buildTime} />
          </p>
        </Card>
        <Card label="Deployed">
          <p className="text-sm">
            <DeviceTime iso={version.deployTime} />
          </p>
        </Card>
      </div>
      {data.running ? <LiveLog deploy={data.running} commitBase={data.commitBase} /> : null}
      {data.shipped.length ? (
        <section className="rounded-xl border border-border bg-surface p-3">
          <h2 className="text-[10px] font-medium uppercase tracking-[0.16em] text-muted">
            In this build
          </h2>
          <CommitList commits={data.shipped.slice(0, 8)} commitBase={data.commitBase} />
          {data.shipped.length > 8 ? (
            <p className="mt-1 text-xs text-muted">
              {data.shipped.length - 8} older commits are on the deploy row.
            </p>
          ) : null}
        </section>
      ) : null}
      {showPending(data.pendingCommits) ? (
        <section className="rounded-xl border border-border bg-surface p-3">
          <h2 className="text-[10px] font-medium uppercase tracking-[0.16em] text-muted">
            Waiting on main
          </h2>
          {data.pendingCommits && data.pendingCommits.length ? (
            <CommitList commits={data.pendingCommits} commitBase={data.commitBase} />
          ) : (
            <p className="mt-2 text-sm text-muted">Main has nothing newer than this build.</p>
          )}
        </section>
      ) : null}
    </div>
  );
}

function Card({ label, children }: { label: string; children: ReactNode }) {
  return (
    <section className="rounded-xl border border-border bg-surface p-3">
      <h2 className="text-[10px] font-medium uppercase tracking-[0.16em] text-muted">{label}</h2>
      <div className="mt-2">{children}</div>
    </section>
  );
}

function CommitList({ commits, commitBase }: { commits: ShippedCommit[]; commitBase?: string }) {
  return (
    <ul className="mt-2 divide-y divide-border">
      {commits.map((commit) => (
        <li key={commit.sha} className="flex min-w-0 items-baseline gap-2 py-1.5 text-sm">
          <ShaLink sha={commit.sha} short={commit.sha.slice(0, 7)} commitBase={commitBase} />
          <span className="min-w-0 flex-1 truncate">{commit.subject}</span>
          <span className="shrink-0 text-xs text-muted">
            <DeviceTime iso={commit.at} />
          </span>
        </li>
      ))}
    </ul>
  );
}

function LiveLog({
  deploy,
  commitBase,
}: {
  deploy: NonNullable<Awaited<ReturnType<typeof getDeploysBoard>>["running"]>;
  commitBase?: string;
}) {
  return (
    <section className="rounded-xl border border-warn/50 bg-surface p-3">
      <div className="flex flex-wrap items-center gap-2">
        <StatusDot tone="warn" label="Running" />
        <h2 className="text-sm font-semibold">Deploy in progress</h2>
        <span className="text-xs text-muted">
          {deploy.startedBy || "unknown"} · {sourceLabel(deploy.source)}
        </span>
        <ShaLink sha={deploy.sha} short={deploy.shortSha} commitBase={commitBase} />
      </div>
      <StepLog steps={deploy.stepsFull} />
    </section>
  );
}

function StepLog({
  steps,
}: {
  steps: {
    name: string;
    status: string;
    startedAt: string;
    finishedAt: string | null;
    log: string;
  }[];
}) {
  return (
    <ol className="mt-2 space-y-2">
      {steps.map((step) => (
        <li key={step.name} className="rounded-sm border border-border px-2 py-1.5">
          <div className="flex items-baseline justify-between gap-2 text-sm">
            <span className="font-medium capitalize">{step.name}</span>
            <span
              className={cn(
                "text-xs",
                step.status === "failed"
                  ? "text-danger"
                  : step.status === "ok"
                    ? "text-ok"
                    : "text-muted",
              )}
            >
              {resultLabel(step.status === "ok" ? "ok" : step.status)} ·{" "}
              {formatDuration(step.startedAt, step.finishedAt)}
            </span>
          </div>
          {step.log ? (
            <pre className="mt-1 max-h-36 overflow-auto whitespace-pre-wrap break-words font-mono text-[11px] text-muted">
              {step.log}
            </pre>
          ) : null}
        </li>
      ))}
    </ol>
  );
}

function History({
  rows,
  note,
  runningId,
  commitBase,
}: {
  rows: DeploySummary[];
  note: string | null;
  runningId: string | null;
  commitBase?: string;
}) {
  const [open, setOpen] = useState<string | null>(runningId);
  if (note && rows.length === 0) return <p className="text-sm text-muted">{note}</p>;
  if (!rows.length) return <p className="text-sm text-muted">No deploys recorded yet.</p>;
  return (
    <div className="overflow-x-auto">
      {note ? <p className="mb-2 text-sm text-muted">{note}</p> : null}
      <table className="w-full min-w-[36rem] border-collapse text-sm">
        <thead>
          <tr className="border-b border-border text-left text-[10px] uppercase tracking-[0.14em] text-muted">
            <th className="py-2 pr-3 font-medium">Started</th>
            <th className="py-2 pr-3 font-medium">Who</th>
            <th className="py-2 pr-3 font-medium">SHA</th>
            <th className="py-2 pr-3 font-medium">Result</th>
            <th className="py-2 font-medium">Duration</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <HistoryRow
              key={row.id}
              row={row}
              open={open === row.id}
              commitBase={commitBase}
              onToggle={() => setOpen(open === row.id ? null : row.id)}
            />
          ))}
        </tbody>
      </table>
    </div>
  );
}

function HistoryRow({
  row,
  open,
  onToggle,
  commitBase,
}: {
  row: DeploySummary;
  open: boolean;
  onToggle: () => void;
  commitBase?: string;
}) {
  const detail = useQuery({
    queryKey: ["deploy-detail", row.id],
    queryFn: () => getDeployDetail({ data: { id: row.id } }),
    enabled: open,
    retry: false,
    refetchInterval: row.result === "running" && open ? 3000 : false,
  });
  return (
    <>
      <tr className="border-b border-border">
        <td className="py-2 pr-3">
          <button type="button" onClick={onToggle} aria-expanded={open} className="text-left">
            <DeviceTime iso={row.startedAt} />
          </button>
        </td>
        <td className="py-2 pr-3">
          <span className="block">{row.startedBy || "—"}</span>
          <span className="text-xs text-muted">{sourceLabel(row.source)}</span>
        </td>
        <td className="py-2 pr-3">
          <ShaLink sha={row.sha} short={row.shortSha} commitBase={commitBase} />
        </td>
        <td
          className={cn(
            "py-2 pr-3",
            row.result === "failed" ? "text-danger" : row.result === "ok" ? "text-ok" : "",
          )}
        >
          {resultLabel(row.result)}
        </td>
        <td className="py-2">{formatDuration(row.startedAt, row.finishedAt)}</td>
      </tr>
      {open ? (
        <tr className="border-b border-border">
          <td colSpan={5} className="pb-3">
            {detail.isPending ? <p className="text-xs text-muted">Reading the log…</p> : null}
            {detail.isError ? (
              <p className="text-xs text-danger">The log could not be read.</p>
            ) : null}
            {detail.data ? (
              <div className="rounded-sm bg-raised/60 p-2">
                <StepLog steps={detail.data.steps} />
                {detail.data.shipped.length ? (
                  <div className="mt-2">
                    <p className="text-[10px] uppercase tracking-[0.14em] text-muted">Shipped</p>
                    <CommitList commits={detail.data.shipped.slice(0, 12)} commitBase={commitBase} />
                  </div>
                ) : null}
              </div>
            ) : null}
          </td>
        </tr>
      ) : null}
    </>
  );
}

function Database({
  migrations,
}: {
  migrations: Awaited<ReturnType<typeof getDeploysBoard>>["migrations"];
}) {
  const appliedAt = new Map(migrations.applied.map((row) => [row.name, row.appliedAt]));
  const pending = new Set(migrations.pending);
  const names = [
    ...new Set([...migrations.pending, ...migrations.applied.map((row) => row.name)]),
  ].sort();
  return (
    <div>
      {migrations.error ? <p className="mb-2 text-sm text-danger">{migrations.error}</p> : null}
      <p className="mb-2 text-xs text-muted">
        {migrations.applied.length} applied
        {pending.size
          ? ` · ${pending.size} in this build not applied yet`
          : " · this build matches the database"}
      </p>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[28rem] border-collapse text-sm">
          <thead>
            <tr className="border-b border-border text-left text-[10px] uppercase tracking-[0.14em] text-muted">
              <th className="py-2 pr-3 font-medium">Migration</th>
              <th className="py-2 pr-3 font-medium">State</th>
              <th className="py-2 font-medium">Applied</th>
            </tr>
          </thead>
          <tbody>
            {names.map((name) => {
              const waiting = pending.has(name);
              return (
                <tr key={name} className="border-b border-border">
                  <td className="py-1.5 pr-3 font-mono text-xs">{name}</td>
                  <td className={cn("py-1.5 pr-3", waiting ? "text-warn" : "text-ok")}>
                    {waiting ? "Not applied" : "Applied"}
                  </td>
                  <td className="py-1.5">
                    {waiting ? "—" : <DeviceTime iso={appliedAt.get(name)} />}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
