/**
 * Pure rules for the Live polling fallback: Forgejo pull requests and Actions tasks become
 * Live drafts, so the board fills in before the webhook is set and between webhooks.
 * No sockets and no process.env.
 *
 *   GET /pulls?state=all            -> Branch pushed, PR opened, Merge
 *   GET /actions/tasks              -> one CI check per task, with its own start and end
 *
 * A task is one job of one run. Forgejo names a pull request run "#58" in head_branch and
 * a main run "main". created_at is when the job started and updated_at is when it ended.
 */
import {
  LIVE_WINDOW_MS,
  classifyCodingSource,
  instantOrNull,
  makeLiveDraft,
  stageForCheckName,
  type LiveDraft,
  type LiveStatus,
} from "./pipeline-live-core.ts";

type Rec = Record<string, unknown>;

function rec(value: unknown): Rec | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Rec) : null;
}

function str(value: unknown, max = 200): string {
  return typeof value === "string" ? value.slice(0, max) : "";
}

function whole(value: unknown): number | null {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isInteger(n) && n > 0 ? n : null;
}

/** Forgejo writes an unset time as year 1. */
function when(value: unknown): string | null {
  const iso = instantOrNull(value);
  return iso && Date.parse(iso) >= Date.UTC(2000, 0, 1) ? iso : null;
}

export type PullInfo = {
  number: number;
  branch: string;
  headSha: string;
  mergeSha: string;
};

export function taskStatus(word: string): LiveStatus {
  const s = word.trim().toLowerCase();
  if (s === "success") return "passed";
  if (s === "failure" || s === "cancelled" || s === "error") return "failed";
  if (s === "running") return "running";
  if (s === "waiting" || s === "blocked" || s === "queued") return "waiting";
  return "not-reported";
}

/** Recent pull requests. Each gives Branch pushed, PR opened, and Merge when merged. */
export function draftsFromPulls(
  body: unknown,
  recordedAt: string,
  nowMs: number,
): { drafts: LiveDraft[]; pulls: PullInfo[] } {
  const drafts: LiveDraft[] = [];
  const pulls: PullInfo[] = [];
  if (!Array.isArray(body)) return { drafts, pulls };
  for (const row of body) {
    const pull = rec(row);
    const head = rec(pull?.head);
    if (!pull || !head) continue;
    const number = whole(pull.number);
    const branch = str(head.ref, 160);
    const headSha = str(head.sha, 64).toLowerCase();
    if (!number || !branch || !headSha) continue;
    const created = when(pull.created_at);
    const updated = when(pull.updated_at) ?? created;
    const mergedAt = pull.merged === true ? when(pull.merged_at) : null;
    const closedAt = when(pull.closed_at);
    const touched = Math.max(
      Date.parse(updated ?? "") || 0,
      Date.parse(mergedAt ?? "") || 0,
      Date.parse(closedAt ?? "") || 0,
    );
    if (!touched || nowMs - touched > LIVE_WINDOW_MS) continue;
    const mergeSha = mergedAt ? str(pull.merge_commit_sha, 64).toLowerCase() : "";
    pulls.push({ number, branch, headSha, mergeSha });
    const title = str(pull.title, 140);
    const coded = classifyCodingSource({ branch });
    const base = { branch, prNumber: number, title, source: coded.source, origin: "forgejo-actions" as const };
    drafts.push(
      makeLiveDraft({
        ...base,
        id: `poll:pr:${number}:branch`,
        stage: "intake",
        sha: headSha,
        status: "passed",
        recordedAt: updated ?? recordedAt,
        occurredAt: null,
        detail: branch,
      }),
      makeLiveDraft({
        ...base,
        id: `poll:pr:${number}:pr`,
        stage: "forgejo-pr",
        sha: headSha,
        status: "passed",
        recordedAt: created ?? recordedAt,
        occurredAt: created,
      }),
    );
    if (mergedAt && mergeSha) {
      drafts.push(
        makeLiveDraft({
          ...base,
          id: `poll:pr:${number}:merge`,
          stage: "merge",
          sha: mergeSha,
          status: "passed",
          recordedAt: mergedAt,
          occurredAt: mergedAt,
        }),
      );
    }
  }
  return { drafts, pulls };
}

/**
 * CI checks from Actions tasks. A pull request task counts only for the pull request's
 * current head (an older head was replaced by a push). A main task counts for any sha.
 */
export function draftsFromTasks(
  body: unknown,
  pulls: readonly PullInfo[],
  recordedAt: string,
  nowMs: number,
): LiveDraft[] {
  const rows = rec(body)?.workflow_runs;
  if (!Array.isArray(rows)) return [];
  const byNumber = new Map(pulls.map((row) => [row.number, row]));
  const out: LiveDraft[] = [];
  for (const row of rows) {
    const task = rec(row);
    if (!task) continue;
    const id = whole(task.id);
    const stage = stageForCheckName(str(task.name, 160));
    const sha = str(task.head_sha, 64).toLowerCase();
    if (!id || !stage || !stage.startsWith("ci-") || !sha) continue;
    const ref = str(task.head_branch, 160);
    const prMatch = /^#(\d{1,9})$/.exec(ref);
    let branch = "";
    let prNumber: number | null = null;
    if (prMatch?.[1]) {
      prNumber = Number(prMatch[1]);
      const pull = byNumber.get(prNumber);
      if (!pull || pull.headSha !== sha) continue;
      branch = pull.branch;
    } else if (ref && ref !== "main") {
      branch = ref;
    }
    const status = taskStatus(str(task.status, 40));
    const started = status === "waiting" ? null : when(task.created_at);
    const updated = when(task.updated_at) ?? when(task.created_at);
    const done = status === "passed" || status === "failed";
    const seen = Date.parse(updated ?? started ?? "") || 0;
    if (!seen || nowMs - seen > LIVE_WINDOW_MS) continue;
    const run = whole(task.run_number);
    out.push(
      makeLiveDraft({
        id: `task:${id}:${stage}`,
        stage,
        branch,
        sha,
        prNumber,
        status,
        source: classifyCodingSource({ branch }).source,
        origin: "forgejo-actions",
        title: str(task.name, 140),
        detail: run ? `CI run ${run}` : "",
        occurredAt: started,
        finishedAt: done ? updated : null,
        recordedAt: updated ?? recordedAt,
      }),
    );
  }
  return out;
}
