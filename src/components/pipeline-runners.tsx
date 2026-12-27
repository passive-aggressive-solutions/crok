import { useEffect, useState } from "react";
import { Server } from "lucide-react";
import { signInHrefFor } from "@/lib/post-sign-in";
import { StatusDot, type StatusTone } from "@/components/ui/status-dot";
import { usePipelineLive } from "@/components/use-pipeline-live";
import { useRunnerRefresh } from "@/components/use-runner-refresh";
import { formatDeviceStamp } from "@/lib/deploys-core";
import type { LiveBoard } from "@/lib/pipeline-live-core";
import {
  elapsedLabel,
  jobWhere,
  runnerDisplayState,
  runnerFeedStale,
  runnerStateLabel,
  type RunnerBoard,
  type RunnerJob,
  type RunnerJobStatus,
  type RunnerState,
} from "@/lib/pipeline-runners";

const STATE_TONE: Record<RunnerState, StatusTone> = {
  busy: "warn",
  idle: "ok",
  offline: "danger",
  unregistered: "off",
  unknown: "muted",
  stale: "muted",
};

const JOB_TONE: Record<RunnerJobStatus, StatusTone> = {
  running: "warn",
  queued: "off",
  passed: "ok",
  failed: "danger",
  cancelled: "muted",
  skipped: "muted",
};

const JOB_WORD: Record<RunnerJobStatus, string> = {
  running: "Running",
  queued: "Queued",
  passed: "Passed",
  failed: "Failed",
  cancelled: "Cancelled",
  skipped: "Skipped",
};

/**
 * Deploys > Pipeline > Runners. Each Forgejo CI runner, where it lives, whether it is busy,
 * the jobs running now and a strip of recent jobs, so fan noise can be matched to work.
 * Same Live stream as the Live tab. Runners refresh every 15 s (CROK_RUNNER_POLL_SECONDS) while
 * the tab is visible, and not at all while it is hidden.
 */
export function PipelineRunners({ preview, nowMs }: { preview?: LiveBoard; nowMs?: number }) {
  const { board, phase } = usePipelineLive(preview);
  useRunnerRefresh(board?.runnerPollSeconds, !preview && phase !== "signin" && phase !== "denied");
  const [now, setNow] = useState(() => nowMs ?? Date.now());
  useEffect(() => {
    if (nowMs != null) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [nowMs]);

  if (phase === "signin") {
    return (
      <div className="space-y-2" data-testid="pipeline-runners-signin">
        <p className="text-sm text-fg">Your sign-in ran out. Sign in again to see Runners.</p>
        <a href={signInHrefFor(window.location.pathname, window.location.search)} className="text-sm text-muted underline">
          Sign in again
        </a>
      </div>
    );
  }
  if (phase === "denied") {
    return (
      <p className="text-sm text-muted" data-testid="pipeline-runners-denied">
        Pipeline is for the install owner or an admin of that shop.
      </p>
    );
  }
  if (!board) return <p className="text-sm text-muted">Connecting…</p>;
  const runners = board.runners ?? null;
  if (!runners) {
    return (
      <p className="rounded-xl border border-border bg-surface px-3 py-2 text-sm text-muted" data-testid="pipeline-runners-empty">
        {board.pollConfigured
          ? "Waiting for the first runner read from Forgejo."
          : "Runners need CROK_FORGEJO_READ_TOKEN in /etc/crok/env.d/forgejo-webhook.env."}
      </p>
    );
  }
  return <RunnersBoard board={runners} now={now} live={phase === "live"} />;
}

export function RunnersBoard({ board, now, live }: { board: RunnerBoard; now: number; live: boolean }) {
  const shown = board.runners.map((r) => ({ runner: r, state: runnerDisplayState(r, now) }));
  const busy = shown.filter((r) => r.state === "busy").length;
  const online = shown.filter((r) => r.state === "busy" || r.state === "idle").length;
  const known = board.source === "runners" && !shown.some((r) => r.state === "stale");
  const feedStale = runnerFeedStale(board.feed, now);
  const feedAge = board.feed ? elapsedLabel(board.feed.receivedAt, now) : "";
  return (
    <div className="flex h-full min-h-0 flex-col gap-2 overflow-y-auto pr-0.5" data-testid="pipeline-runners">
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-muted">
          {known ? online + " of " + board.runners.length + " online · " + busy + " busy" : board.runners.length + " runners"}
          {" · "}
          {board.running.length} running · {board.queued} queued
        </p>
        <p className="text-xs text-muted">
          {live ? "Live" : "Reconnecting"} · read {formatDeviceStamp(board.generatedAt)}
        </p>
      </div>
      {board.feed ? (
        <p className="text-xs text-muted" data-testid="pipeline-runners-feed" data-stale={feedStale ? "true" : "false"}>
          {feedStale
            ? "Runner status feed is stale. The last push was " + feedAge + " ago."
            : "Runner status pushed " + feedAge + " ago from the Forgejo container."}
        </p>
      ) : null}
      {board.note && !board.feed ? (
        <p className="text-xs text-muted" data-testid="pipeline-runners-note">
          {board.note}
        </p>
      ) : null}
      <ul className="grid shrink-0 grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-3" data-testid="pipeline-runners-tiles">
        {shown.map(({ runner, state }) => (
          <li
            key={runner.name}
            className="flex items-center gap-2 rounded-xl border border-border bg-surface px-3 py-2"
            data-testid={"pipeline-runner-" + runner.name}
            data-state={state}
          >
            <Server className="size-4 shrink-0 text-muted" aria-hidden />
            <div className="min-w-0 flex-1">
              <p className="truncate font-mono text-sm">{runner.name}</p>
              <p className="truncate text-xs text-muted">{runner.where || "Not in the runner map"}</p>
            </div>
            <span className="inline-flex shrink-0 items-center gap-1.5 text-xs font-medium">
              <StatusDot tone={STATE_TONE[state]} label={runnerStateLabel(state)} />
              {runnerStateLabel(state)}
            </span>
          </li>
        ))}
      </ul>
      <section className="shrink-0 rounded-xl border border-border bg-surface" data-testid="pipeline-runners-running">
        <h2 className="border-b border-border px-3 py-1.5 text-[10px] font-medium uppercase tracking-[0.16em] text-muted">
          Running now
        </h2>
        {board.running.length === 0 ? (
          <p className="px-3 py-2 text-xs text-muted">No job is running.</p>
        ) : (
          <table className="w-full border-collapse text-sm">
            <thead>
              <tr className="text-left text-[10px] uppercase tracking-[0.12em] text-muted">
                <th className="px-3 py-1 font-medium">Job</th>
                <th className="px-3 py-1 font-medium">Workflow</th>
                <th className="px-3 py-1 font-medium">PR or branch</th>
                <th className="px-3 py-1 text-right font-medium">Elapsed</th>
              </tr>
            </thead>
            <tbody>
              {board.running.map((job) => (
                <tr key={job.id} className="border-t border-border">
                  <td className="px-3 py-1">
                    <span className="inline-flex items-center gap-1.5">
                      <StatusDot tone="warn" label="Running" />
                      {job.job}
                    </span>
                  </td>
                  <td className="px-3 py-1 text-muted">{job.workflow}</td>
                  <td className="px-3 py-1 font-mono text-xs">{jobWhere(job)}</td>
                  <td className="px-3 py-1 text-right tabular-nums">{elapsedLabel(job.startedAt, now)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
      <section className="shrink-0" data-testid="pipeline-runners-recent">
        <h2 className="pb-1 text-[10px] font-medium uppercase tracking-[0.16em] text-muted">Recent jobs</h2>
        {board.recent.length === 0 ? (
          <p className="text-xs text-muted">Nothing finished in the last 3 hours.</p>
        ) : (
          <ul className="flex flex-wrap gap-1.5">
            {board.recent.map((job) => (
              <RecentChip key={job.id} job={job} />
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

function RecentChip({ job }: { job: RunnerJob }) {
  const took = job.startedAt && job.finishedAt ? elapsedLabel(job.startedAt, Date.parse(job.finishedAt)) : "—";
  return (
    <li
      className="inline-flex items-center gap-1.5 rounded-sm border border-border bg-raised px-2 py-1 text-xs"
      title={job.workflow + " · " + job.job + " · " + JOB_WORD[job.status] + (job.finishedAt ? " · finished " + formatDeviceStamp(job.finishedAt) : "")}
    >
      <StatusDot tone={JOB_TONE[job.status]} label={JOB_WORD[job.status]} />
      <span className="font-medium">{job.job}</span>
      <span className="font-mono text-muted">{jobWhere(job)}</span>
      <span className="tabular-nums text-muted">{took}</span>
    </li>
  );
}
