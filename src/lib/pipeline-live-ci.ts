/**
 * Forgejo Actions on the Live pipeline. Pure rules: no database, no sockets,
 * no process.env. The server reader in pipeline-live-ci.server.ts does the I/O.
 *
 * Forgejo 15 sends one webhook when a whole workflow run finishes:
 * X-Forgejo-Event action_run_success, action_run_failure, or action_run_recover.
 * The body is ActionPayload: { action, run, prior_status, last_run }.
 * `run` is ActionRun: id, index_in_repo, workflow_id (the file name, for
 * example ci.yml), prettyref ("#18" for a pull request, else the branch),
 * commit_sha, event, event_payload (the trigger payload as a JSON string),
 * status (success, failure, cancelled, skipped), started, stopped, repository.
 * Forgejo does not send a webhook per job, so the job list is read from
 * GET /api/v1/repos/{owner}/{repo}/commits/{sha}/status with a read-only token.
 */
import { forgejoOrigin } from "./coder-desk-core.ts";
import {
  checkContextName,
  classifyCodingSource,
  instantOrNull,
  makeLiveDraft,
  stageForCheckName,
  type LiveDraft,
  type LiveStageId,
  type LiveStatus,
} from "./pipeline-live-core.ts";

export const ACTION_RUN_EVENTS = ["action_run_success", "action_run_failure", "action_run_recover"] as const;
export type ActionRunEvent = (typeof ACTION_RUN_EVENTS)[number];

/** The eight checks that must pass before a merge, in board order. */
export const REQUIRED_CHECKS: readonly LiveStageId[] = [
  "ci-schema",
  "ci-typecheck",
  "ci-tests-1",
  "ci-tests-2",
  "ci-tests-3",
  "ci-build",
  "ci-gate",
  "ci-security",
];

/** Which board stages each workflow file owns. */
const WORKFLOW_STAGES: Record<string, readonly LiveStageId[]> = {
  ci: ["ci-schema", "ci-typecheck", "ci-tests-1", "ci-tests-2", "ci-tests-3", "ci-build", "ci-gate"],
  security: ["ci-security"],
};

/** The stage that stands for the whole run when the job list cannot be read. */
const WORKFLOW_SUMMARY: Record<string, LiveStageId> = { ci: "ci-gate", security: "ci-security" };

export const RUN_ONLY_NOTE =
  "Run result only. Each check is shown once the read-only Forgejo token is set.";
export const READ_FAILED_NOTE = "Run result only. Forgejo did not return the check list.";

const SHA = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;
const REPO = /^[A-Za-z0-9_.-]{1,64}\/[A-Za-z0-9_.-]{1,100}$/;
const BRANCH_CHARS = /^[A-Za-z0-9._/-]{1,160}$/;

function branchOk(name: string): boolean {
  return BRANCH_CHARS.test(name) && !name.includes("..") && !name.startsWith("/") && !name.endsWith("/");
}

export function isActionRunEvent(event: string): event is ActionRunEvent {
  return (ACTION_RUN_EVENTS as readonly string[]).includes(event.trim().toLowerCase());
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function text(value: unknown, max = 200): string {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function whole(value: unknown): number | null {
  const n = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  return Number.isInteger(n) && n > 0 && n < 1e15 ? n : null;
}

/** Forgejo sends the zero time (0001-01-01) for a run that never started. */
function realInstant(value: unknown): string | null {
  const iso = instantOrNull(value);
  if (!iso) return null;
  return Date.parse(iso) > Date.parse("2000-01-01T00:00:00Z") ? iso : null;
}

export function workflowKey(workflowId: string): string {
  const base = workflowId.trim().split("/").pop() ?? "";
  return base.replace(/\.ya?ml$/i, "").toLowerCase();
}

export type ActionRunInfo = {
  runId: number;
  index: number | null;
  workflow: string;
  workflowLabel: string;
  repo: string;
  sha: string;
  branch: string;
  prNumber: number | null;
  /** Forgejo run status: success, failure, cancelled, skipped. */
  runStatus: string;
  action: "success" | "failure" | "recover";
  startedAt: string | null;
  stoppedAt: string | null;
};

/** Read the fields CROK uses from a Forgejo 15 ActionPayload. Anything else is ignored. */
export function parseActionRun(event: string, payload: unknown): ActionRunInfo | null {
  const kind = event.trim().toLowerCase();
  if (!isActionRunEvent(kind)) return null;
  const body = asRecord(payload);
  const run = asRecord(body?.run);
  if (!body || !run) return null;
  const runId = whole(run.id);
  if (!runId) return null;
  const actionWord = text(body.action, 20).toLowerCase();
  const action: ActionRunInfo["action"] =
    kind === "action_run_recover" || actionWord === "recover"
      ? "recover"
      : kind === "action_run_success"
        ? "success"
        : "failure";

  // A pull request run carries the pull request in event_payload. Its head is the checked commit.
  let trigger: Record<string, unknown> | null = null;
  const raw = text(run.event_payload, 200_000);
  if (raw.startsWith("{")) {
    try {
      trigger = asRecord(JSON.parse(raw));
    } catch {
      trigger = null;
    }
  }
  const pull = asRecord(trigger?.pull_request);
  const head = asRecord(pull?.head);
  const pretty = text(run.prettyref, 200);
  const prFromRef = /^#(\d{1,9})$/.exec(pretty)?.[1];
  const prNumber = whole(pull?.number) ?? (prFromRef ? Number(prFromRef) : null);
  let branch = text(head?.ref, 160);
  if (!branch && !prFromRef && branchOk(pretty)) branch = pretty;
  if (branch && !branchOk(branch)) branch = "";
  const shaRaw = (text(head?.sha, 64) || text(run.commit_sha, 64)).toLowerCase();
  const sha = SHA.test(shaRaw) ? shaRaw : "";
  if (!sha && !branch) return null;

  const repoRec = asRecord(run.repository);
  const repo = text(repoRec?.full_name, 170);
  const workflowId = text(run.workflow_id, 200);
  const workflow = workflowKey(workflowId);
  const label = workflow === "ci" ? "CI" : workflow === "security" ? "Security" : workflowId || "Workflow";
  return {
    runId,
    index: whole(run.index_in_repo),
    workflow,
    workflowLabel: label,
    repo: REPO.test(repo) ? repo : "",
    sha,
    branch,
    prNumber,
    runStatus: text(run.status, 20).toLowerCase(),
    action,
    startedAt: realInstant(run.started),
    stoppedAt: realInstant(run.stopped),
  };
}

function runWord(info: ActionRunInfo): string {
  if (info.runStatus === "cancelled") return "cancelled";
  if (info.runStatus === "skipped") return "skipped";
  if (info.action === "recover") return "passed after the last run failed";
  return info.action === "success" ? "passed" : "failed";
}

/**
 * Drafts for one finished run. A passed run marks every check that workflow
 * owns as passed, because Forgejo only reports success when every job did.
 * A failed run cannot say which job failed, so only the summary check is
 * marked failed until the check list is read.
 */
export function draftsFromActionRun(
  info: ActionRunInfo,
  input: { recordedAt: string; perCheck: boolean },
): LiveDraft[] {
  const stages = WORKFLOW_STAGES[info.workflow];
  const summary = WORKFLOW_SUMMARY[info.workflow];
  if (!stages || !summary) return [];
  const passed = info.action !== "failure";
  const status: LiveStatus = passed ? "passed" : "failed";
  const runName = `${info.workflowLabel} run ${info.index ?? info.runId}`;
  const label = `${runName} ${runWord(info)}`;
  const note = input.perCheck ? "" : RUN_ONLY_NOTE;
  const detail = note ? `${label} | ${note}` : label;
  const coded = classifyCodingSource({ branch: info.branch });
  const targets = passed ? stages : [summary];
  return targets.map((stage) =>
    makeLiveDraft({
      id: `run:${info.runId}:${stage}`,
      stage,
      recordedAt: input.recordedAt,
      branch: info.branch,
      sha: info.sha,
      prNumber: info.prNumber,
      source: coded.source,
      origin: "forgejo-actions",
      status,
      title: "",
      detail,
      occurredAt: info.startedAt,
      finishedAt: info.stoppedAt,
    }),
  );
}

export type ForgejoTarget = { origin: string; repo: string };

/**
 * The only URL the reader may call. The origin must be the configured Forgejo
 * host (forgejoOrigin refuses any other host, a credential, or a path), the
 * repo is owner/name, and the ref is a full commit SHA. Anything else is null.
 */
export function commitStatusUrl(target: ForgejoTarget, sha: string): string | null {
  const origin = forgejoOrigin(target.origin);
  if (!origin || origin !== target.origin) return null;
  if (!REPO.test(target.repo) || target.repo.includes("..")) return null;
  const ref = sha.trim().toLowerCase();
  if (!SHA.test(ref)) return null;
  const [owner, name] = target.repo.split("/");
  const url = `${origin}/api/v1/repos/${encodeURIComponent(owner!)}/${encodeURIComponent(name!)}/commits/${ref}/status?limit=50`;
  try {
    return new URL(url).origin === origin ? url : null;
  } catch {
    return null;
  }
}

/** Resolve the reader target from settings. Unset URL means the default Forgejo host. */
export function forgejoTarget(input: { url?: string; repo?: string }): ForgejoTarget | null {
  const origin = forgejoOrigin(input.url);
  if (!origin) return null;
  const repo = (input.repo ?? "").trim() || "crok/CROK";
  if (!REPO.test(repo) || repo.includes("..")) return null;
  return { origin, repo };
}

function checkStatus(state: string, description: string): LiveStatus {
  const s = state.trim().toLowerCase();
  if (s === "success") return "passed";
  if (s === "failure" || s === "error") return "failed";
  if (s === "pending") {
    // Forgejo writes "Waiting to run" or "Blocked by required conditions" before a job starts.
    return /^(?:waiting|blocked)/i.test(description.trim()) ? "waiting" : "running";
  }
  return "not-reported";
}

export type CheckRead = { drafts: LiveDraft[]; pending: boolean; seen: number };

/**
 * Parse GET /commits/{sha}/status. Each Forgejo status is
 * { status, context, description, created_at, updated_at, ... }.
 * The newest status per board stage wins. Unknown contexts are left out.
 */
export function draftsFromCommitStatus(
  body: unknown,
  input: { sha: string; branch: string; prNumber: number | null; recordedAt: string },
): CheckRead {
  const root = asRecord(body);
  const list = Array.isArray(root?.statuses) ? (root!.statuses as unknown[]) : [];
  const sha = input.sha.toLowerCase();
  const best = new Map<LiveStageId, { at: number; draft: LiveDraft }>();
  const coded = classifyCodingSource({ branch: input.branch });
  for (const item of list.slice(0, 200)) {
    const row = asRecord(item);
    if (!row) continue;
    const context = text(row.context, 200);
    const stage = stageForCheckName(context);
    if (!stage || !REQUIRED_CHECKS.includes(stage)) continue;
    const description = text(row.description, 140);
    const status = checkStatus(text(row.status, 20) || text(row.state, 20), description);
    const created = realInstant(row.created_at);
    const updated = realInstant(row.updated_at);
    const terminal = status === "passed" || status === "failed";
    const draft = makeLiveDraft({
      id: checkDraftId(sha, stage),
      stage,
      recordedAt: input.recordedAt,
      branch: input.branch,
      sha,
      prNumber: input.prNumber,
      source: coded.source,
      origin: "forgejo-actions",
      status,
      title: "",
      detail: description || checkContextName(context),
      occurredAt: status === "waiting" ? null : created,
      finishedAt: terminal ? updated : null,
    });
    const at = Date.parse(updated ?? created ?? "") || 0;
    const prev = best.get(stage);
    if (!prev || at >= prev.at) best.set(stage, { at, draft });
  }
  const drafts = REQUIRED_CHECKS.flatMap((stage) => {
    const hit = best.get(stage);
    return hit ? [hit.draft] : [];
  });
  const state = text(root?.state, 20).toLowerCase();
  const open = drafts.some((row) => row.status === "running" || row.status === "waiting");
  return { drafts, pending: open || state === "pending" || drafts.length === 0, seen: drafts.length };
}

/** Stable id for one check on one commit, so each read updates the same row. */
export function checkDraftId(sha: string, stage: LiveStageId): string {
  return `chk:${sha.slice(0, 40)}:${stage}`;
}

/** A short signature so an unchanged read is not written again. */
export function checkSignature(drafts: readonly LiveDraft[]): string {
  return drafts.map((row) => `${row.stage}=${row.status}:${row.detail}`).join(";");
}
