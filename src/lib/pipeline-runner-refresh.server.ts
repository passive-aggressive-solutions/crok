/**
 * Runner refresh for the Live pipeline and the Runners tab. Server-only.
 *
 * Pushes, pull requests and CI checks reach the board from Forgejo webhooks (plus the
 * bounded per-commit check follow in pipeline-live-ci.server.ts). Forgejo sends no webhook
 * for runner state, so runners are refreshed on demand instead of on a standing server timer:
 *   - once when a browser opens the Live stream,
 *   - when a visible Live or Runners page asks (every CROK_RUNNER_POLL_SECONDS, 15 s by
 *     default; a hidden tab asks for nothing),
 *   - after a Forgejo webhook, while at least one browser holds the stream.
 * There is no server interval. Several tabs share one read: a read newer than
 * RUNNER_CACHE_MS is reused, and concurrent callers join the read already in flight
 * (single-flight). Reads only the configured Forgejo origin with read-only tokens.
 * Nothing is logged but a fixed reason word.
 */
import { readMetricsEnv } from "./pipeline-env.ts";
import {
  forgejoConfigured,
  forgejoGet,
  forgejoPath,
  forgejoRunnersRead,
  forgejoRunnerTokenSet,
  type ForgejoRead,
} from "./pipeline-forgejo.ts";
import { currentRunnerBoard, pipelineLiveListenerCount, setRunnerBoard } from "./pipeline-live-bus.ts";
import {
  DEFAULT_RUNNER_MAP,
  buildRunnerBoard,
  jobsFromTasks,
  parseRunnerMap,
  runnerListFromRead,
  type RunnerBoard,
  type RunnerJob,
} from "./pipeline-runners.ts";

/** Seconds between runner refreshes while a Live or Runners page is visible. */
export const DEFAULT_RUNNER_POLL_SECONDS = 15;
export const MIN_RUNNER_POLL_SECONDS = 15;
export const MAX_RUNNER_POLL_SECONDS = 3600;
/** A runner read newer than this is reused, so several open tabs cost one Forgejo read. */
export const RUNNER_CACHE_MS = 10_000;
const TASK_PAGES = 1;

/** CROK_RUNNER_POLL_SECONDS: whole seconds, at least 15, at most 3600. Anything else means 15. */
export function runnerPollSeconds(raw: string | undefined = process.env.CROK_RUNNER_POLL_SECONDS): number {
  const text = (raw ?? "").trim();
  if (!/^\d{1,6}$/.test(text)) return DEFAULT_RUNNER_POLL_SECONDS;
  const n = Number(text);
  if (n < MIN_RUNNER_POLL_SECONDS) return MIN_RUNNER_POLL_SECONDS;
  return Math.min(n, MAX_RUNNER_POLL_SECONDS);
}

export type RunnerRefreshDeps = {
  env?: () => ReturnType<typeof readMetricsEnv>;
  runnersRead?: typeof forgejoRunnersRead;
  get?: typeof forgejoGet;
  now?: () => number;
  push?: () => Promise<void>;
};

let inflight: Promise<boolean> | null = null;
let lastReadAt = 0;
let lastJobs: RunnerJob[] = [];
let warned = "";

function warnOnce(reason: string): void {
  if (warned === reason) return;
  warned = reason;
  console.warn(`pipeline live: Forgejo runners not read (${reason}).`);
}

function ok(read: ForgejoRead): read is Extract<ForgejoRead, { ok: true }> {
  return read.ok && read.status === 200;
}

async function defaultPush(): Promise<void> {
  const { pushLiveRunners } = await import("./pipeline-live-store.ts");
  await pushLiveRunners();
}

async function readOnce(deps: RunnerRefreshDeps): Promise<boolean> {
  const env = (deps.env ?? readMetricsEnv)();
  if (!forgejoConfigured(env) && !forgejoRunnerTokenSet(env)) return false;
  const now = (deps.now ?? Date.now)();
  const recordedAt = new Date(now).toISOString();
  const jobs: RunnerJob[] = [];
  let tasksOk = false;
  if (forgejoConfigured(env)) {
    for (let page = 1; page <= TASK_PAGES; page += 1) {
      const path = forgejoPath("tasks", "", page);
      const read = path ? await (deps.get ?? forgejoGet)(path, env, { ttlMs: RUNNER_CACHE_MS }) : null;
      if (!read || !ok(read)) {
        if (read && !read.ok) warnOnce(read.reason);
        break;
      }
      tasksOk = true;
      jobs.push(...jobsFromTasks(read.body));
    }
  }
  if (tasksOk) lastJobs = jobs;
  try {
    const places = parseRunnerMap(env.runnerMap || DEFAULT_RUNNER_MAP);
    const read = await (deps.runnersRead ?? forgejoRunnersRead)(env, { ttlMs: RUNNER_CACHE_MS });
    if (!read.ok) warnOnce(read.reason);
    const { runners, note } = runnerListFromRead(read, forgejoRunnerTokenSet(env) ? "org" : "repo");
    const previous: RunnerBoard | null = currentRunnerBoard();
    const board = buildRunnerBoard({ places, runners, runnersNote: note, jobs: tasksOk ? jobs : lastJobs, now: recordedAt });
    // Keep the last good runner list through a short Forgejo outage instead of turning tiles Unknown.
    if (!runners && previous?.source === "runners" && !previous.feed) {
      setRunnerBoard({ ...previous, running: board.running, queued: board.queued, recent: board.recent, generatedAt: recordedAt });
    } else {
      setRunnerBoard(board);
    }
  } catch {
    warnOnce("runners");
    return false;
  }
  lastReadAt = now;
  try {
    await (deps.push ?? defaultPush)();
  } catch {
    /* the next board read carries the runners */
  }
  return true;
}

export type RunnerRefreshResult = "read" | "cached" | "joined" | "skipped";

/**
 * Refresh the runner board on demand. Never throws.
 * "cached": the last read is younger than RUNNER_CACHE_MS. "joined": another read was in flight.
 */
export async function refreshRunners(
  opts: { force?: boolean; deps?: RunnerRefreshDeps } = {},
): Promise<RunnerRefreshResult> {
  const deps = opts.deps ?? {};
  if (inflight) {
    await inflight;
    return "joined";
  }
  const now = (deps.now ?? Date.now)();
  if (!opts.force && lastReadAt && now - lastReadAt < RUNNER_CACHE_MS && currentRunnerBoard()) return "cached";
  inflight = readOnce(deps).catch(() => false);
  try {
    return (await inflight) ? "read" : "skipped";
  } finally {
    inflight = null;
  }
}

/** A browser opened the Live stream. Read runners once so no tile waits on Unknown. */
export function refreshRunnersOnOpen(): void {
  void refreshRunners();
}

/** A Forgejo webhook landed. While someone watches the pipeline, re-read runners (shared cache applies). */
export function refreshRunnersOnEvent(): void {
  if (pipelineLiveListenerCount() === 0) return;
  void refreshRunners();
}

/** Test hook. */
export function resetRunnerRefresh(): void {
  inflight = null;
  lastReadAt = 0;
  lastJobs = [];
  warned = "";
}
