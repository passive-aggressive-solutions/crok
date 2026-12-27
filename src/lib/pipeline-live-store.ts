/**
 * Read and write the Live pipeline board. Server-only.
 * A missing table (migration 0255 not applied yet) leaves the board on coder
 * jobs and deploy steps instead of failing the desk.
 */
import { branchForJob } from "./coder-desk-core.ts";
import { getSql } from "./db.ts";
import { withInstallScope } from "./shop-scope.ts";
import {
  currentRunnerBoard,
  currentRunnerFeed,
  emitPipelineLive,
  pipelineLiveListenerCount,
} from "./pipeline-live-bus.ts";
import { DEFAULT_RUNNER_MAP, applyRunnerFeed, parseRunnerMap } from "./pipeline-runners.ts";
import {
  buildLiveBoard,
  draftsFromCoderJob,
  draftFromDeployBuild,
  draftsFromDeployStep,
  type LiveBoard,
  type LiveDraft,
} from "./pipeline-live-core.ts";
import { iso, readLiveEvents, writeLiveEvents } from "./pipeline-live-events.ts";
import { readMetricsEnv } from "./pipeline-env.ts";
import { forgejoConfigured } from "./pipeline-forgejo.ts";
import { runnerPollSeconds } from "./pipeline-runner-refresh.server.ts";

function missingRelation(err: unknown): boolean {
  const code = err && typeof err === "object" && "code" in err ? String((err as { code: unknown }).code) : "";
  if (code === "42P01") return true;
  const message = err instanceof Error ? err.message : String(err ?? "");
  return /does not exist|undefined_table/i.test(message);
}

async function upsertDrafts(drafts: readonly LiveDraft[]): Promise<void> {
  if (!drafts.length) return;
  await withInstallScope((sql) => writeLiveEvents(sql, drafts));
}

async function eventDrafts(): Promise<LiveDraft[]> {
  try {
    return await withInstallScope((sql) => readLiveEvents(sql));
  } catch (err) {
    if (missingRelation(err)) return [];
    throw err;
  }
}

async function coderDrafts(now: string): Promise<LiveDraft[]> {
  try {
    const sql = await getSql();
    const rows = await sql.query<{
      id: string;
      status: string;
      branch: string;
      pr_url: string;
      created_at: unknown;
      started_at: unknown;
      finished_at: unknown;
    }>(
      `select id, status, branch, pr_url, created_at, started_at, finished_at
         from coder_jobs
        where coalesce(finished_at, started_at, created_at) >= now() - interval '24 hours'`,
    );
    const out: LiveDraft[] = [];
    for (const row of rows) {
      const branch = row.branch.trim() || branchForJob(row.id);
      out.push(
        ...draftsFromCoderJob(
          {
            id: row.id,
            status: row.status,
            branch,
            prUrl: row.pr_url,
            createdAt: iso(row.created_at),
            startedAt: iso(row.started_at),
            finishedAt: iso(row.finished_at),
          },
          now,
        ),
      );
    }
    return out;
  } catch (err) {
    if (missingRelation(err)) return [];
    throw err;
  }
}

async function deployDrafts(now: string): Promise<LiveDraft[]> {
  try {
    const sql = await getSql();
    const rows = await sql.query<{
      id: string;
      environment: string;
      sha: string;
      step_name: string | null;
      step_status: string | null;
      step_started: unknown;
      step_finished: unknown;
      build_time: unknown;
    }>(
      `select d.id::text as id, d.environment, d.sha, d.build_time,
              s.name as step_name, s.status as step_status,
              s.started_at as step_started, s.finished_at as step_finished
         from deploys d
         left join deploy_steps s on s.deploy_id = d.id
        where d.started_at >= now() - interval '24 hours'`,
    );
    const out: LiveDraft[] = [];
    const built = new Set<string>();
    for (const row of rows) {
      if (!built.has(row.id)) {
        built.add(row.id);
        const deb = draftFromDeployBuild({ deployId: row.id, sha: row.sha, buildTime: iso(row.build_time) });
        if (deb) out.push(deb);
      }
      if (!row.step_name) continue;
      out.push(
        ...draftsFromDeployStep(
          {
            deployId: row.id,
            environment: row.environment,
            sha: row.sha,
            step: row.step_name,
            status: row.step_status ?? "",
            startedAt: iso(row.step_started),
            finishedAt: iso(row.step_finished),
          },
          now,
        ),
      );
    }
    return out;
  } catch (err) {
    if (missingRelation(err)) return [];
    throw err;
  }
}

async function dumpRows(): Promise<{ name: string; at: string }[]> {
  const dir = readMetricsEnv().backupDir;
  if (!dir) return [];
  try {
    const { readdir, stat } = await import("node:fs/promises");
    const names = await readdir(dir);
    const dumps: { name: string; at: string }[] = [];
    for (const name of names) {
      if (!name.endsWith(".dump") || name.startsWith(".")) continue;
      const info = await stat(`${dir}/${name}`);
      dumps.push({ name, at: new Date(info.mtimeMs).toISOString() });
      if (dumps.length >= 200) break;
    }
    return dumps;
  } catch {
    return [];
  }
}

export async function loadLiveBoard(now = new Date().toISOString()): Promise<LiveBoard> {
  const [events, coder, deploys, dumps] = await Promise.all([
    eventDrafts(),
    coderDrafts(now),
    deployDrafts(now),
    dumpRows(),
  ]);
  const board = buildLiveBoard({
    drafts: [...events, ...coder, ...deploys],
    dumps,
    now,
    webhookConfigured: Boolean(readMetricsEnv().webhookSecret),
    pollConfigured: forgejoConfigured(readMetricsEnv()),
  });
  const env = readMetricsEnv();
  const runners = applyRunnerFeed({
    board: currentRunnerBoard(),
    feed: currentRunnerFeed(),
    places: parseRunnerMap(env.runnerMap || DEFAULT_RUNNER_MAP),
    now,
  });
  return { ...board, runners, runnerPollSeconds: runnerPollSeconds() };
}

let lastSignature = "";

function boardSignature(board: LiveBoard): string {
  return JSON.stringify({
    ...board,
    generatedAt: "",
    runners: board.runners ? { ...board.runners, generatedAt: "" } : null,
  });
}

/** A runner snapshot just arrived. Push the board to open Live and Runners pages, if any. */
export async function pushLiveRunners(): Promise<void> {
  if (pipelineLiveListenerCount() === 0) return;
  const board = await loadLiveBoard();
  const signature = boardSignature(board);
  if (signature === lastSignature) return;
  lastSignature = signature;
  emitPipelineLive(board);
}

export async function storeLiveDrafts(drafts: readonly LiveDraft[]): Promise<LiveBoard> {
  try {
    await upsertDrafts(drafts);
  } catch (err) {
    if (!missingRelation(err)) throw err;
  }
  const board = await loadLiveBoard();
  lastSignature = boardSignature(board);
  emitPipelineLive(board);
  return board;
}

/** After the coder runner claims or finishes a job. The desk already wrote the row. */
export async function noteCoderJob(id: string): Promise<void> {
  const clean = id.trim();
  if (!clean) return;
  try {
    const sql = await getSql();
    const rows = await sql.query<{
      id: string;
      status: string;
      branch: string;
      pr_url: string;
      created_at: unknown;
      started_at: unknown;
      finished_at: unknown;
    }>(
      `select id, status, branch, pr_url, created_at, started_at, finished_at
         from coder_jobs where id = $1`,
      [clean],
    );
    const row = rows[0];
    if (!row) return;
    const now = new Date().toISOString();
    const drafts = draftsFromCoderJob(
      {
        id: row.id,
        status: row.status,
        branch: row.branch.trim() || branchForJob(row.id),
        prUrl: row.pr_url,
        createdAt: iso(row.created_at),
        startedAt: iso(row.started_at),
        finishedAt: iso(row.finished_at),
      },
      now,
    );
    // The coder stage is board-only: loadLiveBoard reads coder_jobs directly, and the
    // pipeline_live_events check constraint has no coder stage, so it is never stored.
    await storeLiveDrafts(drafts.filter((row) => row.stage !== "coder"));
  } catch {
    /* the desk still finishes the job if the live board cannot be written */
  }
}
