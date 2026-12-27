import { signInHrefFor } from "@/lib/post-sign-in";
import { useEffect, useState, type ReactNode } from "react";
import { Clock, Cloud, Cpu, ExternalLink, GitBranch, ListChecks, Package, UserRound } from "lucide-react";
import { cn } from "@/lib/cn";
import { usePipelineLive, type LivePhase } from "@/components/use-pipeline-live";
import { useRunnerRefresh } from "@/components/use-runner-refresh";
import { formatDeviceStamp } from "@/lib/deploys-core";
import {
  LIVE_GROUPS,
  stageTitle,
  type CodingSource,
  type LiveBoard,
  type LiveRunRow,
  type LiveStageState,
  type LiveStatus,
} from "@/lib/pipeline-live-core";

const SOURCE_ICON = {
  "local-coder": Cpu,
  "cloud-agent": Cloud,
  manual: UserRound,
} as const;

/**
 * Live pipeline. One stream, held open. A dropped stream reconnects.
 * That wait is the stream coming back, not a poll of the board.
 */
export function PipelineLive({
  onOpenHistory,
  preview,
  feed,
  compact = false,
}: {
  onOpenHistory: (sha: string) => void;
  preview?: LiveBoard;
  /** The stream a parent already holds (Timeline), so the page opens one stream, not two. */
  feed?: { board: LiveBoard | null; phase: LivePhase };
  /** Cards and legend only, under the Timeline chart: no counters and no events column. */
  compact?: boolean;
}) {
  const own = usePipelineLive(preview, { off: Boolean(feed) });
  const board = feed ? feed.board : own.board;
  const phase = feed ? feed.phase : own.phase;
  const [ready, setReady] = useState(Boolean(preview));
  useRunnerRefresh(board?.runnerPollSeconds, !preview && (phase === "live" || phase === "connecting" || phase === "reconnecting"));

  useEffect(() => setReady(true), []);

  if (phase === "signin") {
    return (
      <div className="space-y-2" data-testid="pipeline-live-signin">
        <p className="text-sm text-fg">Your sign-in ran out. Sign in again to see Live.</p>
        <a href={signInHrefFor(window.location.pathname, window.location.search)} className="text-sm text-muted underline">
          Sign in again
        </a>
      </div>
    );
  }
  if (phase === "denied") {
    return (
      <p className="text-sm text-muted" data-testid="pipeline-live-denied">
        Pipeline is for the install owner or an admin of that shop.
      </p>
    );
  }

  return (
    <div className="pipeline-live-board flex h-full min-h-0 flex-col gap-2" data-testid="pipeline-live">
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted" data-testid="pipeline-live-legend">
          <span>Last 24 hours. Times are on this device.</span>
          <span className="inline-flex items-center gap-1">
            <Node stage={{ ...EMPTY_NODE, status: "passed", statusLabel: "Passed", shape: "check", label: "Passed" }} /> passed
          </span>
          <span className="inline-flex items-center gap-1">
            <Node stage={{ ...EMPTY_NODE, status: "waiting", statusLabel: "Waiting", shape: "circle", label: "Waiting" }} /> waiting to run
          </span>
          <span className="inline-flex items-center gap-1">
            <Node stage={{ ...EMPTY_NODE, status: "not-reported", statusLabel: "Not reported", shape: "na", label: "Not reported" }} /> not reported or skipped
          </span>
        </div>
        {compact ? null : <LiveMark phase={phase} />}
      </div>
      {compact ? null : (
      <div className="grid shrink-0 grid-cols-2 gap-2 lg:grid-cols-4">
        <Counter icon={GitBranch} label="Active changes" value={board ? String(board.counters.activeChanges) : "—"} />
        <Counter icon={ListChecks} label="Checks running" value={board ? String(board.counters.checksRunning) : "—"} />
        <Counter icon={Clock} label="Median CI" value={board?.counters.medianCiLabel ?? "Not reported"} />
        <Counter
          icon={Package}
          label="Last deploy"
          value={board ? <When iso={board.counters.lastDeployAt} ready={ready} /> : "Not reported"}
        />
      </div>
      )}
      <div className={cn("grid min-h-0 flex-1 gap-2", compact ? "" : "lg:grid-cols-[minmax(0,1fr)_18rem]")}>
        <div className="min-h-0 space-y-2 overflow-y-auto pr-0.5">
          {board && !board.webhookConfigured && !board.pollConfigured ? (
            <p className="text-xs text-muted" data-testid="pipeline-live-note">
              Forgejo is not connected yet. Set the webhook for instant events.
            </p>
          ) : board && !board.webhookConfigured ? (
            <p className="text-xs text-muted" data-testid="pipeline-live-note">
              Webhook not set, so pushes, pull requests and CI changes do not arrive live.
            </p>
          ) : board && board.webhookConfigured ? (
            <p className="text-xs text-muted" data-testid="pipeline-live-note">
              Live from Forgejo webhooks; runners refresh every {board.runnerPollSeconds ?? 15} s while this page is visible.
            </p>
          ) : null}
          {board && board.changes.length === 0 ? (
            <p className="rounded-xl border border-border bg-surface px-3 py-2 text-sm text-muted">
              No changes in the last 24 hours.
            </p>
          ) : null}
          {!board && phase === "connecting" ? <p className="text-sm text-muted">Connecting…</p> : null}
          {board?.changes.map((change) => (
            <article
              key={change.key}
              data-testid={`pipeline-live-change-${change.source}`}
              className={cn(
                "pipeline-live-card rounded-xl border border-border bg-surface/95 p-2.5",
                edgeClass(change.stages, change.active),
              )}
            >
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <SourceChip source={change.source} label={change.sourceLabel} />
                    {change.external ? (
                      <span className="inline-flex items-center gap-1 rounded-sm border border-dashed border-border px-2 py-0.5 text-xs">
                        <ExternalLink className="size-3.5 shrink-0" aria-hidden />
                        External · {change.origins.join(" · ") || "Not reported"}
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 rounded-sm border border-border px-2 py-0.5 text-xs text-muted">
                        CROK
                      </span>
                    )}
                    <TrackWord word={change.stateWord} note={change.stateNote} />
                  </div>
                  <p className="mt-1 truncate text-sm font-medium">{change.title}</p>
                  <p className="truncate font-mono text-xs text-muted">
                    {change.branch || change.shortSha || "Branch not reported"}
                    {change.prNumber ? ` · PR #${change.prNumber}` : ""}
                    {change.shortSha && change.branch ? ` · ${change.shortSha}` : ""}
                  </p>
                </div>
                {change.historySha ? (
                  <button
                    type="button"
                    className="h-8 shrink-0 rounded-sm px-2 text-xs text-primary underline"
                    data-testid="pipeline-live-history"
                    onClick={() => onOpenHistory(change.historySha)}
                  >
                    History
                  </button>
                ) : (
                  <span className="text-xs text-muted">History not recorded</span>
                )}
              </div>
              <p className="mt-1.5 text-xs text-fg">{change.summary}</p>
              {change.stateNote ? (
                <p className="text-xs text-muted" data-testid="pipeline-live-state-note">
                  {change.stateNote}
                </p>
              ) : null}
              <MissingClock stages={change.stages} />
              <div className="mt-2 flex flex-wrap gap-x-4 gap-y-2">
                {LIVE_GROUPS.map((group) => {
                  const stages = change.stages.filter((stage) => stage.group === group.id);
                  return (
                    <div key={group.id}>
                      <p className="text-[10px] font-medium uppercase tracking-[0.16em] text-muted">{group.label}</p>
                      <div className="mt-1 flex items-center">
                        {stages.map((stage, index) => (
                          <span key={stage.id} className="flex items-center">
                            {index > 0 ? <Connector kind={stage.connector} /> : null}
                            <Node stage={stage} />
                          </span>
                        ))}
                      </div>
                    </div>
                  );
                })}
              </div>
              <CiChecks stages={change.stages} runs={change.ciRuns ?? []} ready={ready} />
            </article>
          ))}
        </div>
        {compact ? null : (
        <aside className="flex min-h-0 flex-col overflow-hidden rounded-xl border border-border bg-surface" data-testid="pipeline-live-events">
          <h2 className="shrink-0 border-b border-border px-2 py-1.5 text-[10px] font-medium uppercase tracking-[0.16em] text-muted">
            Events
          </h2>
          <ul className="min-h-0 flex-1 overflow-y-auto">
            {board && board.events.length === 0 ? (
              <li className="px-2 py-2 text-xs text-muted">No events yet.</li>
            ) : null}
            {board?.events.map((event) => (
              <li key={event.id} className="border-b border-border px-2 py-1.5 last:border-b-0">
                <div className="flex items-baseline justify-between gap-2">
                  <span className="text-xs font-medium">{event.label}</span>
                  <span className="shrink-0 text-[10px] text-muted">
                    <When iso={event.at} ready={ready} />
                  </span>
                </div>
                <p className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-[10px] text-muted">
                  <span className="font-mono">{event.branch || event.shortSha || "Change"}</span>
                  <span>{event.statusLabel}</span>
                  {event.external ? (
                    <span className="inline-flex items-center gap-0.5">
                      <ExternalLink className="size-3" aria-hidden />
                      External · {event.originLabel}
                    </span>
                  ) : (
                    <span>CROK</span>
                  )}
                  {event.historySha ? (
                    <button type="button" className="underline" onClick={() => onOpenHistory(event.historySha)}>
                      History
                    </button>
                  ) : null}
                </p>
              </li>
            ))}
          </ul>
        </aside>
        )}
      </div>
    </div>
  );
}

/**
 * The eight required checks as words and shapes, so state never depends on color.
 * Shown once Forgejo has reported anything for this change's CI.
 */
function CiChecks({ stages, runs, ready }: { stages: LiveStageState[]; runs: LiveRunRow[]; ready: boolean }) {
  const checks = stages.filter((stage) => stage.group === "CI");
  const reported = checks.some((stage) => stage.status !== "waiting" && stage.status !== "not-reported");
  if (!reported && runs.length === 0) return null;
  const note = runs.find((run) => run.note)?.note ?? "";
  return (
    <div className="mt-2 border-t border-border pt-1.5" data-testid="pipeline-live-ci">
      <p className="text-[10px] font-medium uppercase tracking-[0.16em] text-muted">CI checks</p>
      {runs.length ? (
        <ul className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-xs" data-testid="pipeline-live-ci-runs">
          {runs.map((run) => (
            <li key={run.id} className="inline-flex items-center gap-1">
              <Node stage={{ ...EMPTY_NODE, label: run.label, status: run.status, statusLabel: run.statusLabel, shape: run.shape }} />
              <span>{run.label}</span>
              <span className="text-muted">
                · <When iso={run.at} ready={ready} />
              </span>
            </li>
          ))}
        </ul>
      ) : null}
      {note ? <p className="mt-0.5 text-xs text-muted" data-testid="pipeline-live-ci-note">{note}</p> : null}
      <ul className="mt-1 grid grid-cols-1 gap-x-4 gap-y-0.5 md:grid-cols-2">
        {checks.map((stage) => (
          <li key={stage.id} className="flex min-w-0 items-center gap-1.5 text-xs" data-testid={`pipeline-live-check-${stage.id}`}>
            <Node stage={stage} />
            <span className="shrink-0 font-medium">{stage.label}</span>
            <span className="shrink-0 font-semibold">{stage.statusLabel}</span>
            {stage.detail ? <span className="min-w-0 truncate text-muted">· {stage.detail.split(" | ")[0]}</span> : null}
          </li>
        ))}
      </ul>
    </div>
  );
}

const EMPTY_NODE: LiveStageState = {
  id: "ci-gate",
  label: "",
  group: "CI",
  status: "waiting",
  statusLabel: "",
  shape: "circle",
  connector: "dashed",
  at: null,
  finishedAt: null,
  external: true,
  origin: "forgejo-actions",
  originLabel: "",
  detail: "",
};

export function LiveMark({ phase }: { phase: "connecting" | "live" | "reconnecting" | "denied" | "signin" }) {
  const label = phase === "live" ? "Live" : phase === "reconnecting" ? "Reconnecting" : "Connecting";
  return (
    <span className="inline-flex items-center gap-1.5 rounded-sm border border-border bg-surface px-2 py-1 text-xs">
      <span
        aria-hidden
        className={cn(
          "inline-block size-2.5 border border-current",
          phase === "live" ? "pipeline-live-pulse border-solid bg-current" : "border-dashed bg-transparent",
        )}
      />
      {label}
    </span>
  );
}

function Counter({
  icon: Icon,
  label,
  value,
}: {
  icon: typeof GitBranch;
  label: string;
  value: ReactNode;
}) {
  return (
    <div className="rounded-xl border border-border bg-surface/95 px-3 py-2">
      <p className="flex items-center gap-1.5 text-[10px] font-medium uppercase tracking-[0.16em] text-muted">
        <Icon className="size-3.5" aria-hidden />
        {label}
      </p>
      <p className="mt-1 truncate text-lg font-semibold tabular-nums">{value}</p>
    </div>
  );
}

function SourceChip({ source, label }: { source: CodingSource; label: string }) {
  const Icon = SOURCE_ICON[source];
  return (
    <span className="inline-flex items-center gap-1 rounded-sm border border-border bg-raised px-2 py-0.5 text-xs font-medium">
      <Icon className="size-3.5 shrink-0" aria-hidden />
      {label}
    </span>
  );
}

function MissingClock({ stages }: { stages: LiveStageState[] }) {
  const missing = stages.filter((stage) => stage.status === "not-reported");
  const untimed = stages.filter((stage) => (stage.status === "passed" || stage.status === "failed") && !stage.at);
  if (!missing.length && !untimed.length) return null;
  // Eight unreported CI checks read as one phrase, not eight names.
  const names: string[] = [];
  const ci = missing.filter((stage) => stage.group === "CI");
  for (const stage of missing) {
    if (stage.group === "CI" && ci.length > 2) {
      if (!names.includes("CI checks")) names.push("CI checks");
    } else names.push(stage.label);
  }
  return (
    <div className="mt-1 space-y-0.5 text-xs text-muted" data-testid="pipeline-live-missing">
      {missing.length ? <p>Not reported (struck-through dots): {names.join(", ")}</p> : null}
      {untimed.length ? <p>Done, but no time reported: {untimed.map((stage) => stage.label).join(", ")}</p> : null}
    </div>
  );
}

function TrackWord({ word, note }: { word: string; note: string }) {
  return (
    <span className="text-xs font-medium" data-testid="pipeline-live-state" title={note || undefined}>
      {word}
    </span>
  );
}

function edgeClass(stages: LiveStageState[], active: boolean): string {
  if (stages.some((stage) => stage.status === "failed")) return "border-l-4 border-dashed";
  if (stages.some((stage) => stage.status === "running")) return "border-l-4 border-double";
  if (active) return "border-l-4 border-solid";
  return "border-l-4 border-dotted";
}

function tone(status: LiveStatus): string {
  if (status === "passed") return "text-ok";
  if (status === "failed") return "text-danger";
  if (status === "running") return "text-warn";
  if (status === "not-reported") return "text-muted";
  return "text-muted";
}

function Node({ stage }: { stage: LiveStageState }) {
  const title = stageTitle(stage);
  return (
    <span className={cn("pipeline-live-node inline-flex", tone(stage.status))} title={title} data-step={stage.id} data-status={stage.status}>
      <svg width="16" height="16" viewBox="0 0 16 16" role="img" aria-label={title}>
        <title>{title}</title>
        {stage.shape === "na" ? (
          <>
            <circle cx="8" cy="8" r="5.5" fill="none" stroke="currentColor" strokeWidth="1.25" opacity="0.55" />
            <line x1="3.5" y1="12.5" x2="12.5" y2="3.5" stroke="currentColor" strokeWidth="1.5" />
          </>
        ) : null}
        {stage.shape === "circle" ? (
          <circle cx="8" cy="8" r="5.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeDasharray="2 2" />
        ) : null}
        {stage.shape === "square" ? <rect x="3" y="3" width="10" height="10" fill="currentColor" /> : null}
        {stage.shape === "square-open" ? (
          <rect x="3.5" y="3.5" width="9" height="9" fill="none" stroke="currentColor" strokeWidth="1.5" strokeDasharray="1.5 1.5" />
        ) : null}
        {stage.shape === "diamond" ? <polygon points="8,1.5 14.5,8 8,14.5 1.5,8" fill="currentColor" /> : null}
        {stage.shape === "check" ? (
          <>
            <circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" strokeWidth="1.5" />
            <path d="M4.6 8.2 7 10.4 11.4 5.6" fill="none" stroke="currentColor" strokeWidth="1.5" />
          </>
        ) : null}
      </svg>
    </span>
  );
}

function Connector({ kind }: { kind: LiveStageState["connector"] }) {
  const moving = kind === "dash-move";
  const dash = kind === "dashed" || moving ? "3 2" : kind === "dotted" ? "1.2 2" : undefined;
  return (
    <svg width="12" height="16" viewBox="0 0 12 16" aria-hidden className="shrink-0 text-muted">
      <line
        x1="0"
        y1="8"
        x2="12"
        y2="8"
        stroke="currentColor"
        strokeWidth={kind === "solid" ? 1.75 : 1.25}
        strokeDasharray={dash}
        className={moving ? "pipeline-live-dash" : undefined}
      />
    </svg>
  );
}

function When({ iso, ready }: { iso: string | null; ready: boolean }) {
  if (!iso) return "Not reported";
  if (!ready) return "—";
  return formatDeviceStamp(iso);
}
