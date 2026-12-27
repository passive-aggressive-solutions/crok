/**
 * Pure rules for Diagnostics > Deploys > Pipeline > Live.
 * No database, no sockets, and no process.env, so tests and the browser can load it.
 * Timestamps that the source did not send stay null. The screen says "Not reported".
 */
import type { RunnerBoard } from "./pipeline-runners.ts";
import { canSeeDeploys, type DiagnosticsSeat } from "./install-ops.ts";

export const LIVE_WINDOW_MS = 24 * 60 * 60 * 1000;
export const LIVE_WEBHOOK_LIMIT = 120;
export const LIVE_WEBHOOK_WINDOW_MS = 60_000;
export const MAX_WEBHOOK_BODY = 256 * 1024;

/**
 * The Forgejo-only flow, in order. The ids `intake` and `forgejo-pr` are kept as stored
 * (the pipeline_live_events check constraint lists them), but they now mean "Branch pushed"
 * and "PR opened". The GitHub-era stages (agent, github-push) are gone. The `coder` stage is
 * board-only: the check constraint has no coder stage, so coder runs are read from coder_jobs
 * and never written to pipeline_live_events (see noteCoderJob).
 */
export const LIVE_STAGES = [
  { id: "coder", label: "Coder run", group: "Open" },
  { id: "intake", label: "Branch pushed", group: "Open" },
  { id: "forgejo-pr", label: "PR opened", group: "Open" },
  { id: "ci-schema", label: "Schema drift", group: "CI" },
  { id: "ci-typecheck", label: "Typecheck", group: "CI" },
  { id: "ci-tests-1", label: "Tests 1/3", group: "CI" },
  { id: "ci-tests-2", label: "Tests 2/3", group: "CI" },
  { id: "ci-tests-3", label: "Tests 3/3", group: "CI" },
  { id: "ci-build", label: "Production build", group: "CI" },
  { id: "ci-gate", label: "typecheck · test · build", group: "CI" },
  { id: "ci-security", label: "Security scan", group: "CI" },
  { id: "merge", label: "Merge", group: "Ship" },
  { id: "deb", label: "Deb build", group: "Ship" },
  { id: "staging-dump", label: "Staging dump", group: "Ship" },
  { id: "staging-install", label: "Staging install", group: "Ship" },
  { id: "prod-dump", label: "Prod dump", group: "Ship" },
  { id: "prod-install", label: "Prod install", group: "Ship" },
  { id: "post-backup", label: "Post-deploy backup", group: "Ship" },
] as const;

export type LiveStageId = (typeof LIVE_STAGES)[number]["id"];
export type LiveGroup = (typeof LIVE_STAGES)[number]["group"];

export const LIVE_GROUPS: { id: LiveGroup; label: string }[] = [
  { id: "Open", label: "Open" },
  { id: "CI", label: "CI" },
  { id: "Ship", label: "Ship" },
];

export type CodingSource = "local-coder" | "cloud-agent" | "manual";
export type LiveStatus = "running" | "passed" | "failed" | "waiting" | "not-reported";
export type OriginKey = "crok" | "github-push" | "intake-sync" | "forgejo-actions" | "cloud-agent";

export const SOURCE_LABEL: Record<CodingSource, string> = {
  "local-coder": "Local coder",
  "cloud-agent": "Cloud agent",
  manual: "Manual",
};

export const STATUS_LABEL: Record<LiveStatus, string> = {
  running: "Running",
  passed: "Passed",
  failed: "Failed",
  waiting: "Waiting",
  "not-reported": "Not reported",
};

export const ORIGIN_LABEL: Record<OriginKey, string> = {
  crok: "CROK",
  "github-push": "GitHub push",
  "intake-sync": "Forgejo",
  "forgejo-actions": "Forgejo",
  "cloud-agent": "Cloud agent",
};

const CLOUD_BRANCH = /^(?:sbot|cursor)\/[A-Za-z0-9._/-]{1,140}$/;
const LOCAL_BRANCH = /^coder\/[0-9a-f]{8}$/;
const AGENT_LINE = /(?:^|\n)\s*(?:Agent-Id|Cursor-Agent|Cloud-Agent)\s*:\s*([A-Za-z0-9][A-Za-z0-9._:-]{2,78})/i;
const ZERO_SHA = /^0+$/;

const STATUS_RANK: Record<LiveStatus, number> = {
  failed: 5,
  passed: 4,
  running: 3,
  "not-reported": 2,
  waiting: 1,
};

export type LiveDraft = {
  id: string;
  branch: string;
  sha: string;
  prNumber: number | null;
  stage: LiveStageId;
  status: LiveStatus;
  source: CodingSource;
  external: boolean;
  origin: OriginKey;
  title: string;
  detail: string;
  occurredAt: string | null;
  finishedAt: string | null;
  coderJobId: string;
  agentId: string;
  recordedAt: string;
};

export type LiveStageState = {
  id: LiveStageId;
  label: string;
  group: LiveGroup;
  status: LiveStatus;
  statusLabel: string;
  /** "na" is a step nobody reported, or that was skipped. It is struck through, never an empty waiting circle. */
  shape: "circle" | "square" | "diamond" | "check" | "square-open" | "na";
  connector: "solid" | "dashed" | "dotted" | "dash-move";
  at: string | null;
  finishedAt: string | null;
  external: boolean;
  origin: OriginKey | "";
  originLabel: string;
  detail: string;
};

export type LiveChange = {
  key: string;
  title: string;
  branch: string;
  sha: string;
  shortSha: string;
  prNumber: number | null;
  source: CodingSource;
  sourceLabel: string;
  external: boolean;
  origins: string[];
  stages: LiveStageState[];
  summary: string;
  historySha: string;
  /** True only while the change still has work to do. Finished changes are not counted as active. */
  active: boolean;
  /** Where the change really is. A finished change shows its final state, never "In progress". */
  state: LiveChangeState;
  /** The word on the card: Running, Failed, In progress, Idle, Deployed, Superseded, Closed. */
  stateWord: string;
  /** One plain sentence under the word. Empty when the word says it all. */
  stateNote: string;
  updatedAt: string | null;
  /** Forgejo Actions runs for this change, newest first. Empty until a run finishes. */
  ciRuns: LiveRunRow[];
};

export type LiveChangeState =
  | "running"
  | "failed"
  | "in-progress"
  | "idle"
  | "deployed"
  | "superseded"
  | "closed";

/** Detail on the merge stage when a pull request was closed without merging. */
export const CLOSED_DETAIL = "Closed without merging";
/** A change that is not running or failed and has had no report for this long is Idle, not In progress. */
export const IDLE_AFTER_MS = 2 * 60 * 60 * 1000;

export type LiveRunRow = {
  id: string;
  label: string;
  status: LiveStatus;
  statusLabel: string;
  shape: LiveStageState["shape"];
  at: string | null;
  note: string;
};

export type LiveEventRow = {
  id: string;
  at: string | null;
  recordedAt: string;
  label: string;
  statusLabel: string;
  originLabel: string;
  external: boolean;
  branch: string;
  shortSha: string;
  changeKey: string;
  historySha: string;
};

export type LiveBoard = {
  generatedAt: string;
  windowHours: 24;
  webhookConfigured: boolean;
  /** True when the Forgejo read token is set, so runner state can be read from Forgejo. */
  pollConfigured: boolean;
  /** Seconds between runner refreshes while a Live or Runners page is visible (CROK_RUNNER_POLL_SECONDS). */
  runnerPollSeconds?: number;
  counters: {
    activeChanges: number;
    checksRunning: number;
    medianCiLabel: string;
    lastDeployAt: string | null;
  };
  changes: LiveChange[];
  events: LiveEventRow[];
  /** Runners panel. Filled by the Forgejo poll; null before the first read or without a token. */
  runners?: RunnerBoard | null;
};

export function classifyCodingSource(input: {
  coderJobId?: string | null;
  branch?: string | null;
  agentId?: string | null;
}): { source: CodingSource; label: string } {
  const job = (input.coderJobId ?? "").trim();
  const branch = (input.branch ?? "").trim();
  const agent = (input.agentId ?? "").trim();
  if (job || LOCAL_BRANCH.test(branch)) return { source: "local-coder", label: SOURCE_LABEL["local-coder"] };
  if (agent || CLOUD_BRANCH.test(branch)) return { source: "cloud-agent", label: SOURCE_LABEL["cloud-agent"] };
  return { source: "manual", label: SOURCE_LABEL.manual };
}

/** Signed out is 401. A signed-in person who cannot see Deploys is 403. */
export function livePipelineAccessStatus(input: {
  signedIn: boolean;
  seat: DiagnosticsSeat | null;
}): 200 | 401 | 403 {
  if (!input.signedIn || !input.seat) return 401;
  return canSeeDeploys(input.seat) ? 200 : 403;
}

/** Hover and screen-reader words for one dot: the step name, its state, and why when there is a reason. */
export function stageTitle(stage: Pick<LiveStageState, "label" | "statusLabel" | "detail">): string {
  const why = stage.detail ? stage.detail.split(" | ")[0] : "";
  return `${stage.label}: ${stage.statusLabel}${why ? `. ${why}` : ""}`;
}

export function statusShape(status: LiveStatus): LiveStageState["shape"] {
  if (status === "running") return "square";
  if (status === "passed") return "check";
  if (status === "failed") return "diamond";
  if (status === "not-reported") return "na";
  return "circle";
}

export function connectorKind(status: LiveStatus): LiveStageState["connector"] {
  if (status === "running") return "dash-move";
  if (status === "passed" || status === "failed") return "solid";
  if (status === "not-reported") return "dotted";
  return "dashed";
}

/** Map a CI or ship job name onto a live stage. Unknown names stay off the board. */
export function stageForCheckName(name: string): LiveStageId | null {
  const n = checkContextName(name).toLowerCase();
  if (!n) return null;
  if (n.includes("schema drift")) return "ci-schema";
  if (n.includes("typecheck") && n.includes("test") && n.includes("build")) return "ci-gate";
  if (n === "typecheck" || n.startsWith("typecheck (") || n.startsWith("typecheck ")) return "ci-typecheck";
  if (n.includes("tests (1/3)") || n.includes("tests 1/3")) return "ci-tests-1";
  if (n.includes("tests (2/3)") || n.includes("tests 2/3")) return "ci-tests-2";
  if (n.includes("tests (3/3)") || n.includes("tests 3/3")) return "ci-tests-3";
  if (n.includes("production build")) return "ci-build";
  if (n.includes("security scan") || n === "security") return "ci-security";
  if (n.includes("deb") || n.includes("build and sign")) return "deb";
  return null;
}

/**
 * Forgejo Actions names a commit status "Workflow / Job (event)", for example
 * "CI / Typecheck (pull_request)". Keep the job name only.
 */
export function checkContextName(context: string): string {
  let n = context.trim().replace(/\s+/g, " ");
  const slash = n.indexOf(" / ");
  if (slash > 0 && slash < 60) n = n.slice(slash + 3);
  n = n.replace(/ \((?:push|pull_request|pull_request_target|merge_group|workflow_dispatch|schedule|release)\)$/i, "");
  return n.trim();
}

export function formatCiMedian(ms: number | null): string {
  if (ms == null || !Number.isFinite(ms) || ms < 0) return "Not reported";
  const seconds = Math.round(ms / 1000);
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  if (minutes <= 0) return `${rest} s`;
  return `${minutes} m ${rest} s`;
}

export type RateState = Map<string, number[]>;

/** Sliding window. The caller keeps the map. An empty key still counts. */
export function takeRate(
  state: RateState,
  key: string,
  now: number,
  limit = LIVE_WEBHOOK_LIMIT,
  windowMs = LIVE_WEBHOOK_WINDOW_MS,
): { ok: boolean; retryAfterSec: number } {
  const cutoff = now - windowMs;
  const hits = (state.get(key) ?? []).filter((t) => t > cutoff);
  if (hits.length >= limit) {
    state.set(key, hits);
    const retryAfterSec = Math.max(1, Math.ceil(((hits[0] ?? now) + windowMs - now) / 1000));
    return { ok: false, retryAfterSec };
  }
  hits.push(now);
  state.set(key, hits);
  return { ok: true, retryAfterSec: 0 };
}

export function clientRateKey(headers: { get(name: string): string | null }): string {
  const cf = headers.get("cf-connecting-ip")?.trim();
  if (cf) return cf.slice(0, 80);
  const real = headers.get("x-real-ip")?.trim();
  if (real) return real.slice(0, 80);
  const fwd = headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  if (fwd) return fwd.slice(0, 80);
  return "unknown";
}

export function webhookEventName(headers: { get(name: string): string | null }): string {
  return (
    headers.get("x-forgejo-event") ||
    headers.get("x-gitea-event") ||
    headers.get("x-github-event") ||
    ""
  )
    .trim()
    .toLowerCase();
}

export function webhookForge(headers: { get(name: string): string | null }): "github" | "forgejo" {
  const forgejo = headers.get("x-forgejo-event") || headers.get("x-gitea-event");
  if (forgejo && forgejo.trim()) return "forgejo";
  if ((headers.get("x-github-event") || "").trim()) return "github";
  return "forgejo";
}

export function webhookDeliveryId(headers: { get(name: string): string | null }): string {
  return (
    headers.get("x-forgejo-delivery") ||
    headers.get("x-gitea-delivery") ||
    headers.get("x-github-delivery") ||
    ""
  )
    .trim()
    .slice(0, 80);
}

export function liveEventId(deliveryId: string, stage: string, changeKey: string): string {
  const seed = (deliveryId || changeKey || "event").replace(/[^A-Za-z0-9._:-]/g, "").slice(0, 80);
  return `wh:${seed}:${stage}`.slice(0, 140);
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function text(value: unknown, max = 200): string {
  if (typeof value !== "string") return "";
  return value.trim().slice(0, max);
}

function whole(value: unknown): number | null {
  const n = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  if (!Number.isInteger(n) || n <= 0 || n > 1_000_000_000) return null;
  return n;
}

/** A real instant, or null. A missing or unparsable value is not filled in. */
export function instantOrNull(value: unknown): string | null {
  if (typeof value !== "string" || !value.trim()) return null;
  const t = Date.parse(value);
  if (!Number.isFinite(t)) return null;
  return new Date(t).toISOString();
}

function branchFromRef(ref: string): string {
  const name = ref.startsWith("refs/heads/") ? ref.slice("refs/heads/".length) : "";
  if (!name || name.length > 160 || !/^[A-Za-z0-9._/-]+$/.test(name)) return "";
  return name;
}

function agentIdFromMessage(message: string): string {
  const match = AGENT_LINE.exec(message);
  return match?.[1]?.trim() ?? "";
}

function agentIdFromCommits(commits: unknown): string {
  if (!Array.isArray(commits)) return "";
  for (const commit of commits) {
    const id = agentIdFromMessage(text(asRecord(commit)?.message, 4000));
    if (id) return id;
  }
  return "";
}

function firstLine(message: string): string {
  const line = message.split("\n")[0]?.trim() ?? "";
  return line.slice(0, 140);
}

function statusFromWord(word: string): LiveStatus {
  const s = word.trim().toLowerCase();
  if (s === "success" || s === "passed" || s === "ok" || s === "completed") return "passed";
  if (s === "failure" || s === "failed" || s === "error" || s === "cancelled" || s === "timed_out") return "failed";
  if (s === "pending" || s === "in_progress" || s === "queued" || s === "waiting" || s === "running") return "running";
  // A skipped check did not run. It is not waiting to run.
  if (s === "skipped") return "not-reported";
  return "not-reported";
}

/** One live draft with the blanks filled in. Used by the Forgejo Actions reader. */
export function makeLiveDraft(over: Partial<LiveDraft> & Pick<LiveDraft, "id" | "stage" | "recordedAt">): LiveDraft {
  return blankDraft(over);
}

function blankDraft(over: Partial<LiveDraft> & Pick<LiveDraft, "id" | "stage" | "recordedAt">): LiveDraft {
  const source = over.source ?? "manual";
  const origin = over.origin ?? "crok";
  return {
    id: over.id,
    branch: over.branch ?? "",
    sha: (over.sha ?? "").toLowerCase(),
    prNumber: over.prNumber ?? null,
    stage: over.stage,
    status: over.status ?? "not-reported",
    source,
    external: origin !== "crok",
    origin,
    title: over.title ?? "",
    detail: over.detail ?? "",
    occurredAt: over.occurredAt ?? null,
    finishedAt: over.finishedAt ?? null,
    coderJobId: over.coderJobId ?? "",
    agentId: over.agentId ?? "",
    recordedAt: over.recordedAt,
  };
}

export function eventsFromWebhook(input: {
  event: string;
  forge: "github" | "forgejo";
  payload: unknown;
  deliveryId: string;
  recordedAt: string;
}): LiveDraft[] {
  const body = asRecord(input.payload);
  if (!body) return [];
  const event = input.event.trim().toLowerCase();
  const recordedAt = instantOrNull(input.recordedAt) ?? new Date(0).toISOString();
  if (event === "push") return pushEvents(body, input.forge, input.deliveryId, recordedAt);
  if (event === "pull_request") return pullEvents(body, input.forge, input.deliveryId, recordedAt);
  if (event === "status") return statusEvents(body, input.deliveryId, recordedAt);
  if (event === "workflow_job" || event === "workflow_run") return workflowEvents(body, event, input.deliveryId, recordedAt);
  return [];
}

function pushEvents(
  body: Record<string, unknown>,
  forge: "github" | "forgejo",
  deliveryId: string,
  recordedAt: string,
): LiveDraft[] {
  if (forge !== "forgejo") return [];
  const branch = branchFromRef(text(body.ref, 200));
  const sha = text(body.after, 64).toLowerCase();
  if (!branch || !sha || ZERO_SHA.test(sha)) return [];
  const commits = body.commits;
  const agentId = agentIdFromCommits(commits);
  const title = firstLine(text(asRecord(Array.isArray(commits) ? commits[0] : null)?.message, 500));
  if (branch === "main") {
    // A push to main is the squash merge landing. It joins the change by its SHA.
    return [
      blankDraft({
        id: liveEventId(deliveryId, "merge", `sha:${sha}`),
        stage: "merge",
        recordedAt,
        sha,
        title,
        source: "manual",
        origin: "forgejo-actions",
        status: "passed",
        occurredAt: null,
      }),
    ];
  }
  const coded = classifyCodingSource({ branch, agentId });
  return [
    blankDraft({
      id: liveEventId(deliveryId, "intake", `branch:${branch}`),
      stage: "intake",
      recordedAt,
      branch,
      sha,
      title,
      source: coded.source,
      origin: "forgejo-actions",
      status: "passed",
      agentId,
      // A push webhook does not carry the push clock. Commit time is not the push time.
      occurredAt: null,
      finishedAt: null,
    }),
  ];
}

function pullEvents(
  body: Record<string, unknown>,
  forge: "github" | "forgejo",
  deliveryId: string,
  recordedAt: string,
): LiveDraft[] {
  const action = text(body.action, 40).toLowerCase();
  const pull = asRecord(body.pull_request);
  if (!pull) return [];
  const head = asRecord(pull.head);
  const branch = text(head?.ref, 160);
  const sha = text(head?.sha, 64).toLowerCase();
  const number = whole(pull.number);
  const title = text(pull.title, 140);
  const coded = classifyCodingSource({ branch, agentId: agentIdFromMessage(text(pull.body, 4000)) });
  const changeKey = branch ? `branch:${branch}` : sha ? `sha:${sha}` : "";
  if (!changeKey) return [];
  if (forge !== "forgejo") return [];
  if (action === "synchronized" || action === "synchronize") {
    return [
      blankDraft({
        id: liveEventId(deliveryId, "intake", changeKey),
        stage: "intake",
        recordedAt,
        branch,
        sha,
        prNumber: number,
        title,
        source: coded.source,
        origin: "forgejo-actions",
        status: "passed",
        occurredAt: null,
      }),
    ];
  }
  if (action === "opened" || action === "reopened") {
    return [
      blankDraft({
        id: liveEventId(deliveryId, "forgejo-pr", changeKey),
        stage: "forgejo-pr",
        recordedAt,
        branch,
        sha,
        prNumber: number,
        title,
        source: coded.source,
        origin: "forgejo-actions",
        status: "passed",
        agentId: coded.source === "cloud-agent" ? agentIdFromMessage(text(pull.body, 4000)) : "",
        occurredAt: instantOrNull(pull.created_at),
      }),
    ];
  }
  const merged = pull.merged === true || action === "merged";
  if (action === "closed" && merged) {
    return [
      blankDraft({
        id: liveEventId(deliveryId, "merge", changeKey),
        stage: "merge",
        recordedAt,
        branch,
        sha: text(pull.merge_commit_sha, 64).toLowerCase() || sha,
        prNumber: number,
        title,
        source: coded.source,
        origin: "forgejo-actions",
        status: "passed",
        occurredAt: instantOrNull(pull.merged_at),
      }),
    ];
  }
  if (action === "closed") {
    // Closed with no merge. The merge step stays Not reported and the card says Closed.
    return [
      blankDraft({
        id: liveEventId(deliveryId, "merge", changeKey),
        stage: "merge",
        recordedAt,
        branch,
        sha,
        prNumber: number,
        title,
        source: coded.source,
        origin: "forgejo-actions",
        status: "not-reported",
        detail: CLOSED_DETAIL,
        occurredAt: instantOrNull(pull.closed_at),
      }),
    ];
  }
  return [];
}

function statusEvents(body: Record<string, unknown>, deliveryId: string, recordedAt: string): LiveDraft[] {
  const stage = stageForCheckName(text(body.context, 120) || text(body.description, 120));
  if (!stage) return [];
  const sha = text(body.sha, 64).toLowerCase();
  if (!sha) return [];
  const word = text(body.state, 40) || text(body.status, 40);
  const status = statusFromWord(word);
  return [
    blankDraft({
      id: liveEventId(deliveryId, stage, `sha:${sha}`),
      stage,
      recordedAt,
      sha,
      title: text(body.description, 140) || text(body.context, 140),
      source: "manual",
      origin: "forgejo-actions",
      status: status === "not-reported" ? "not-reported" : status,
      occurredAt: instantOrNull(body.updated_at) ?? instantOrNull(body.created_at),
    }),
  ];
}

function workflowEvents(
  body: Record<string, unknown>,
  event: string,
  deliveryId: string,
  recordedAt: string,
): LiveDraft[] {
  const job = asRecord(event === "workflow_run" ? body.workflow_run : body.workflow_job) ?? asRecord(body.workflow);
  if (!job) return [];
  const name = text(job.name, 160) || text(body.name, 160);
  const stage = stageForCheckName(name);
  if (!stage) return [];
  const branch = text(job.head_branch, 160);
  const sha = text(job.head_sha, 64).toLowerCase();
  const conclusion = text(job.conclusion, 40);
  const runStatus = text(job.status, 40);
  const status = conclusion ? statusFromWord(conclusion) : statusFromWord(runStatus);
  const coded = classifyCodingSource({ branch });
  const changeKey = branch ? `branch:${branch}` : sha ? `sha:${sha}` : "";
  if (!changeKey) return [];
  const started = instantOrNull(job.started_at) ?? instantOrNull(job.run_started_at);
  const finished = instantOrNull(job.completed_at);
  return [
    blankDraft({
      id: liveEventId(deliveryId || String(whole(job.id) ?? ""), stage, changeKey),
      stage,
      recordedAt,
      branch,
      sha,
      title: name,
      source: coded.source,
      origin: "forgejo-actions",
      status,
      occurredAt: started,
      finishedAt: finished,
    }),
  ];
}

export function prUrlIsForgejo(url: string): boolean {
  try {
    const host = new URL(url).host.toLowerCase();
    return host === "git.example.com" || host === "192.0.2.27" || host.endsWith(".lan");
  } catch {
    return false;
  }
}

export type CoderJobLive = {
  id: string;
  status: string;
  branch: string;
  prUrl: string;
  createdAt: string | null;
  startedAt: string | null;
  finishedAt: string | null;
};

export function draftsFromCoderJob(job: CoderJobLive, recordedAt: string): LiveDraft[] {
  const branch = job.branch.trim() || "";
  const coded = classifyCodingSource({ coderJobId: job.id, branch });
  const stamp = job.startedAt || job.createdAt || recordedAt;
  const out: LiveDraft[] = [];
  // The run itself shows on the board before any branch or pull request exists. This draft is
  // board-only: noteCoderJob keeps it out of pipeline_live_events (the check constraint has no
  // coder stage), and the board reads coder jobs straight from coder_jobs.
  if (job.startedAt || job.status === "running") {
    out.push(
      blankDraft({
        id: `coder:${job.id}:run`,
        stage: "coder",
        recordedAt: job.finishedAt || stamp,
        branch,
        source: coded.source,
        origin: "crok",
        status: job.status === "running" ? "running" : job.status === "succeeded" ? "passed" : "failed",
        occurredAt: stamp,
        finishedAt: job.status === "running" ? null : job.finishedAt,
        coderJobId: job.id,
      }),
    );
  }
  if (job.prUrl && prUrlIsForgejo(job.prUrl)) {
    out.push(
      blankDraft({
        id: `coder:${job.id}:branch`,
        stage: "intake",
        recordedAt: job.finishedAt || stamp,
        branch,
        source: coded.source,
        origin: "crok",
        status: "passed",
        occurredAt: job.startedAt,
        coderJobId: job.id,
        detail: "Job branch pushed to Forgejo",
      }),
      blankDraft({
        id: `coder:${job.id}:pr`,
        stage: "forgejo-pr",
        recordedAt: job.finishedAt || stamp,
        branch,
        source: coded.source,
        origin: "crok",
        status: "passed",
        occurredAt: job.finishedAt,
        coderJobId: job.id,
        detail: "Pull request recorded on the coder job",
      }),
    );
  }
  return out;
}

export type DeployStepLive = {
  deployId: string;
  environment: string;
  sha: string;
  step: string;
  status: string;
  startedAt: string | null;
  finishedAt: string | null;
};

export function draftsFromDeployStep(step: DeployStepLive, recordedAt: string): LiveDraft[] {
  const side = deploySide(step.environment);
  if (side === "other") return [];
  const name = step.step.trim().toLowerCase();
  let stage: LiveStageId | null = null;
  if (name === "backup") stage = side === "staging" ? "staging-dump" : "prod-dump";
  else if (name === "install") stage = side === "staging" ? "staging-install" : "prod-install";
  if (!stage) return [];
  const status = deployStatus(step.status);
  const sha = step.sha.trim().toLowerCase();
  return [
    blankDraft({
      id: `deploy:${step.deployId}:${stage}`,
      stage,
      recordedAt: step.startedAt || recordedAt,
      sha,
      source: "manual",
      origin: "crok",
      status,
      occurredAt: step.startedAt,
      finishedAt: step.finishedAt,
      title: sha ? sha.slice(0, 7) : "Deploy",
    }),
  ];
}

/** The package build time stored on the deploy row is the Deb build stage. */
export function draftFromDeployBuild(input: {
  deployId: string;
  sha: string;
  buildTime: string | null;
}): LiveDraft | null {
  const at = instantOrNull(input.buildTime);
  const sha = input.sha.trim().toLowerCase();
  if (!at || !sha || Date.parse(at) < Date.UTC(2000, 0, 1)) return null;
  return blankDraft({
    id: `deploy:${input.deployId}:deb`,
    stage: "deb",
    recordedAt: at,
    sha,
    source: "manual",
    origin: "crok",
    status: "passed",
    occurredAt: at,
    finishedAt: at,
    title: sha.slice(0, 7),
    detail: "Package build time",
  });
}

function deploySide(environment: string): "staging" | "production" | "other" {
  const name = environment.trim().toLowerCase();
  if (name === "staging" || name.includes("stag")) return "staging";
  if (name === "production" || name === "prod" || name.includes("prod")) return "production";
  return "other";
}

function deployStatus(status: string): LiveStatus {
  const s = status.trim().toLowerCase();
  if (s === "ok" || s === "success" || s === "passed") return "passed";
  if (s === "failed" || s === "error" || s === "rolled_back") return "failed";
  if (s === "running") return "running";
  if (s === "skipped") return "not-reported";
  return "not-reported";
}

function inWindow(iso: string | null, nowMs: number): boolean {
  if (!iso) return false;
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return false;
  return nowMs - t <= LIVE_WINDOW_MS && t <= nowMs + 60_000;
}

function shortSha(sha: string): string {
  return sha ? sha.slice(0, 7) : "";
}

type Group = { drafts: LiveDraft[]; branches: Set<string>; shas: Set<string> };

function groupDrafts(drafts: readonly LiveDraft[]): Group[] {
  const parent = new Map<string, string>();
  const find = (key: string): string => {
    const prev = parent.get(key);
    if (!prev || prev === key) {
      parent.set(key, key);
      return key;
    }
    const root = find(prev);
    parent.set(key, root);
    return root;
  };
  const union = (a: string, b: string) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent.set(rb, ra);
  };
  const keysOf = (draft: LiveDraft): string[] => {
    const keys: string[] = [];
    if (draft.branch) keys.push(`b:${draft.branch}`);
    if (draft.sha.length >= 7) keys.push(`s:${draft.sha.slice(0, 40)}`);
    if (!keys.length) keys.push(`id:${draft.id}`);
    return keys;
  };
  for (const draft of drafts) {
    const keys = keysOf(draft);
    for (let i = 1; i < keys.length; i += 1) union(keys[0]!, keys[i]!);
  }
  const groups = new Map<string, Group>();
  for (const draft of drafts) {
    const root = find(keysOf(draft)[0]!);
    const group = groups.get(root) ?? { drafts: [], branches: new Set(), shas: new Set() };
    group.drafts.push(draft);
    if (draft.branch) group.branches.add(draft.branch);
    if (draft.sha.length >= 7) group.shas.add(draft.sha);
    groups.set(root, group);
  }
  return [...groups.values()];
}

function prefer(a: LiveDraft, b: LiveDraft): LiveDraft {
  if (a.stage.startsWith("ci-")) {
    // A check moves from Waiting to Running to Passed or Failed, and a new push
    // runs it again. The newest report is the state, not the worst one seen.
    const at = Date.parse(a.recordedAt);
    const bt = Date.parse(b.recordedAt);
    if (Number.isFinite(at) && Number.isFinite(bt) && at !== bt) return at > bt ? a : b;
  }
  if (STATUS_RANK[a.status] !== STATUS_RANK[b.status]) return STATUS_RANK[a.status] > STATUS_RANK[b.status] ? a : b;
  if (a.occurredAt && !b.occurredAt) return a;
  if (b.occurredAt && !a.occurredAt) return b;
  return Date.parse(a.recordedAt) >= Date.parse(b.recordedAt) ? a : b;
}

function sourceOf(drafts: readonly LiveDraft[], branch: string, agentId: string): CodingSource {
  if (drafts.some((row) => row.coderJobId || row.source === "local-coder")) return "local-coder";
  return classifyCodingSource({
    coderJobId: drafts.find((row) => row.coderJobId)?.coderJobId,
    branch,
    agentId,
  }).source;
}

function stageIndex(id: LiveStageId): number {
  return LIVE_STAGES.findIndex((row) => row.id === id);
}

export function buildLiveBoard(input: {
  drafts: readonly LiveDraft[];
  dumps?: readonly { name: string; at: string }[];
  now: string;
  webhookConfigured?: boolean;
  pollConfigured?: boolean;
}): LiveBoard {
  const nowMs = Date.parse(input.now);
  const nowIso = Number.isFinite(nowMs) ? new Date(nowMs).toISOString() : new Date().toISOString();
  const clock = Number.isFinite(nowMs) ? nowMs : Date.now();
  const fresh = input.drafts.filter(
    (row) => inWindow(row.recordedAt, clock) || inWindow(row.occurredAt, clock) || inWindow(row.finishedAt, clock),
  );
  const groups = groupDrafts(fresh);
  const changes: LiveChange[] = [];
  const ciDurations: number[] = [];

  for (const group of groups) {
    const branch = [...group.branches][0] ?? "";
    const sha = [...group.shas].sort((a, b) => b.length - a.length)[0] ?? "";
    const agentId = group.drafts.find((row) => row.agentId)?.agentId ?? "";
    const source = sourceOf(group.drafts, branch, agentId);
    const byStage = new Map<LiveStageId, LiveDraft>();
    // CI that gates a merge ran before it. Runs on main after the merge repeat the same
    // checks, so they only count when no earlier run reported that check.
    const mergedAt = group.drafts
      .filter((row) => row.stage === "merge" && row.occurredAt)
      .map((row) => Date.parse(row.occurredAt ?? ""))
      .filter(Number.isFinite)
      .sort((a, b) => a - b)[0];
    const startedBeforeMerge = (row: LiveDraft): boolean => {
      const at = Date.parse(row.occurredAt || row.recordedAt);
      return mergedAt == null || !Number.isFinite(at) || at < mergedAt;
    };
    const preMergeCi = new Set(
      group.drafts.filter((row) => row.stage.startsWith("ci-") && startedBeforeMerge(row)).map((row) => row.stage),
    );
    for (const draft of group.drafts) {
      if (draft.stage.startsWith("ci-") && preMergeCi.has(draft.stage) && !startedBeforeMerge(draft)) continue;
      const prev = byStage.get(draft.stage);
      byStage.set(draft.stage, prev ? prefer(prev, draft) : draft);
    }
    const seen = new Set(byStage.keys());
    const stages: LiveStageState[] = LIVE_STAGES.map((meta) => {
      const draft = byStage.get(meta.id);
      if (!draft) {
        const later = LIVE_STAGES.some((row) => stageIndex(row.id) > stageIndex(meta.id) && seen.has(row.id));
        const status: LiveStatus = later && meta.group === "Open" ? "not-reported" : "waiting";
        return emptyStage(meta, status);
      }
      return stageFromDraft(meta, draft);
    });
    // Median CI is wall-clock time per change: first check start to last check finish,
    // counted only once every check that ran before the merge has finished.
    const ciStages = stages.filter(
      (row) => row.group === "CI" && row.at && (mergedAt == null || Date.parse(row.at) < mergedAt),
    );
    if (ciStages.length && ciStages.every((row) => row.finishedAt && (row.status === "passed" || row.status === "failed"))) {
      const first = Math.min(...ciStages.map((row) => Date.parse(row.at ?? "")));
      const last = Math.max(...ciStages.map((row) => Date.parse(row.finishedAt ?? "")));
      if (Number.isFinite(first) && Number.isFinite(last) && last >= first) ciDurations.push(last - first);
    }
    const prod = stages.find((row) => row.id === "prod-install");
    const prodAt = prod?.status === "passed" ? prod.finishedAt || prod.at : null;
    const dump = prodAt ? newestDumpAfter(input.dumps ?? [], prodAt) : null;
    const post = stages.find((row) => row.id === "post-backup");
    if (post && post.status === "waiting") {
      if (dump) {
        post.status = "passed";
        post.statusLabel = STATUS_LABEL.passed;
        post.shape = statusShape("passed");
        post.connector = connectorKind("passed");
        post.at = dump.at;
        post.finishedAt = dump.at;
        post.detail = dump.name;
        post.external = false;
        post.origin = "crok";
        post.originLabel = ORIGIN_LABEL.crok;
      } else if (prod?.status === "passed") {
        // Production is live. The backup stage fills when the next dump lands.
        post.detail = "Fills at the next backup";
      }
    }
    // A step nobody reported, or that was skipped, is not "waiting": a later step already ran, so it is
    // not about to run. It shows as Not reported (struck through) instead of an empty waiting circle.
    // CI checks run side by side, so a CI check only turns Not reported when it never reported at all
    // and the change has already moved on to shipping.
    const isProgress = (row: LiveStageState): boolean =>
      row.status === "passed" || row.status === "failed" || row.status === "running";
    const shipProgress = stages.some((row) => row.group === "Ship" && isProgress(row));
    stages.forEach((row, i) => {
      if (row.status === "not-reported" && !row.detail) {
        stages[i] = { ...row, detail: "No report was received. A later step ran." };
        return;
      }
      if (row.status !== "waiting") return;
      const drafted = byStage.get(row.id);
      const moved =
        row.group === "CI" ? !drafted && shipProgress : stages.some((other, j) => j > i && isProgress(other));
      if (!moved) return;
      const meta = LIVE_STAGES[i]!;
      stages[i] = {
        ...emptyStage(meta, "not-reported"),
        detail: drafted
          ? drafted.detail || "Skipped or never ran. A later step ran."
          : "No report was received. A later step ran.",
      };
    });
    const origins = [
      ...new Set(
        stages
          .filter((row) => row.external && row.originLabel)
          .map((row) => row.originLabel),
      ),
    ];
    const summary = summaryLine(stages);
    const updated = latestInstant(group.drafts);
    const title =
      group.drafts.find((row) => row.title)?.title ||
      branch ||
      (sha ? shortSha(sha) : "Change");
    const prNumber = group.drafts.find((row) => row.prNumber)?.prNumber ?? null;
    changes.push({
      key: branch ? `branch:${branch}` : sha ? `sha:${sha.slice(0, 12)}` : group.drafts[0]!.id,
      title,
      branch,
      sha,
      shortSha: shortSha(sha),
      prNumber,
      source,
      sourceLabel: SOURCE_LABEL[source],
      external: origins.length > 0,
      origins,
      stages,
      summary,
      historySha: sha.length >= 7 ? sha : "",
      active: true,
      state: "in-progress",
      stateWord: "In progress",
      stateNote: "",
      updatedAt: updated,
      ciRuns: runRows(group.drafts),
    });
  }

  settleChanges(changes, clock);
  changes.sort((a, b) => {
    if (a.active !== b.active) return a.active ? -1 : 1;
    return Date.parse(b.updatedAt || "") - Date.parse(a.updatedAt || "");
  });

  const events = eventRows(fresh, changes).slice(0, 40);
  const lastDeployAt = latestDeploy(changes);
  return {
    generatedAt: nowIso,
    windowHours: 24,
    webhookConfigured: input.webhookConfigured === true,
    pollConfigured: input.pollConfigured === true,
    counters: {
      activeChanges: changes.filter((row) => row.active).length,
      checksRunning: changes.reduce(
        (sum, row) => sum + row.stages.filter((stage) => stage.id.startsWith("ci-") && stage.status === "running").length,
        0,
      ),
      medianCiLabel: formatCiMedian(median(ciDurations)),
      lastDeployAt,
    },
    changes,
    events,
  };
}

function stageOf(change: LiveChange, id: LiveStageId): LiveStageState | undefined {
  return change.stages.find((row) => row.id === id);
}

function prodTimeOf(change: LiveChange): number {
  const prod = stageOf(change, "prod-install");
  if (prod?.status !== "passed") return NaN;
  const at = Date.parse(prod.finishedAt || prod.at || change.updatedAt || "");
  return Number.isFinite(at) ? at : 0;
}

function hoursWord(ms: number): string {
  const hours = Math.max(1, Math.floor(ms / 3_600_000));
  return hours === 1 ? "1 hour" : `${hours} hours`;
}

/**
 * Give every change its real state. A finished change shows its final state and is not counted as
 * active: Deployed (live on prod now), Superseded (a later deploy replaced it), or Closed (the pull
 * request was closed without merging). A change nothing has reported on for IDLE_AFTER_MS is Idle,
 * not In progress. Merged but not yet deployed is still In progress: its shipping steps are open.
 */
export function settleChanges(changes: LiveChange[], clock: number): void {
  let newest: LiveChange | null = null;
  for (const change of changes) {
    const at = prodTimeOf(change);
    if (!Number.isFinite(at)) continue;
    if (!newest || at > prodTimeOf(newest)) newest = change;
  }
  const newestAt = newest ? prodTimeOf(newest) : NaN;
  const runsNow = newest ? `Prod now runs ${newest.shortSha || newest.title}.` : "";
  for (const change of changes) {
    const merge = stageOf(change, "merge");
    const closed = merge?.status === "not-reported" && merge.detail === CLOSED_DETAIL;
    const shippedAt = prodTimeOf(change);
    const deployed = Number.isFinite(shippedAt);
    const failed = change.stages.some((row) => row.status === "failed");
    const running = change.stages.some((row) => row.status === "running");
    const updatedMs = Date.parse(change.updatedAt || "");
    const mergedMs = merge?.status === "passed" ? Date.parse(merge.at || change.updatedAt || "") : NaN;
    const set = (
      state: LiveChangeState,
      word: string,
      note: string,
      active: boolean,
    ): void => {
      change.state = state;
      change.stateWord = word;
      change.stateNote = note;
      change.active = active;
    };
    if (closed && !deployed) {
      set("closed", "Closed", "The pull request was closed without merging.", false);
    } else if (deployed) {
      if (newest && newest !== change && newestAt > shippedAt) {
        set("superseded", "Superseded", `It was live on prod. ${runsNow}`, false);
      } else {
        set("deployed", "Deployed", "Live on prod now.", false);
      }
    } else if (
      newest &&
      Number.isFinite(mergedMs) &&
      newestAt > mergedMs &&
      !running &&
      !failed
    ) {
      set("superseded", "Superseded", `It was merged and went out in a later deploy. ${runsNow}`, false);
    } else if (failed) {
      set("failed", "Failed", "", true);
    } else if (running) {
      set("running", "Running", "", true);
    } else if (Number.isFinite(updatedMs) && clock - updatedMs > IDLE_AFTER_MS) {
      set("idle", "Idle", `Nothing reported for ${hoursWord(clock - updatedMs)}.`, false);
    } else {
      set(
        "in-progress",
        Number.isFinite(mergedMs) ? "Merged, deploy pending" : "In progress",
        "",
        true,
      );
    }
    if (change.state === "closed" || change.state === "superseded") {
      // Steps still waiting will never run now. Show them as not reported, not as work to come.
      const why = change.state === "closed" ? "Never ran: the pull request was closed." : "Never ran: a later deploy replaced this change.";
      change.stages = change.stages.map((row) =>
        row.status === "waiting"
          ? { ...row, status: "not-reported", statusLabel: STATUS_LABEL["not-reported"], shape: statusShape("not-reported"), connector: connectorKind("not-reported"), detail: row.detail || why }
          : row,
      );
    }
    change.summary = summaryLine(change.stages, change.state === "in-progress" ? "" : change.stateWord);
  }
}

function emptyStage(meta: (typeof LIVE_STAGES)[number], status: LiveStatus): LiveStageState {
  return {
    id: meta.id,
    label: meta.label,
    group: meta.group,
    status,
    statusLabel: STATUS_LABEL[status],
    shape: statusShape(status),
    connector: connectorKind(status),
    at: null,
    finishedAt: null,
    external: false,
    origin: "",
    originLabel: "",
    detail: "",
  };
}

function stageFromDraft(meta: (typeof LIVE_STAGES)[number], draft: LiveDraft): LiveStageState {
  const external = draft.origin !== "crok";
  return {
    id: meta.id,
    label: meta.label,
    group: meta.group,
    status: draft.status,
    statusLabel: STATUS_LABEL[draft.status],
    shape: statusShape(draft.status),
    connector: connectorKind(draft.status),
    at: draft.occurredAt,
    finishedAt: draft.finishedAt,
    external,
    origin: draft.origin,
    originLabel: external ? ORIGIN_LABEL[draft.origin] : "",
    detail: draft.detail,
  };
}

/** Run drafts carry ids `run:<run id>:<stage>`. One row per run, newest first. */
function runRows(drafts: readonly LiveDraft[]): LiveRunRow[] {
  const byRun = new Map<string, LiveRunRow & { t: number }>();
  for (const draft of drafts) {
    const match = /^run:(\d{1,18}):/.exec(draft.id);
    if (!match?.[1] || !draft.detail) continue;
    const [label, ...rest] = draft.detail.split(" | ");
    const at = draft.finishedAt ?? draft.occurredAt;
    const t = Date.parse(at || draft.recordedAt) || 0;
    const prev = byRun.get(match[1]);
    const status: LiveStatus = prev?.status === "failed" ? "failed" : draft.status;
    byRun.set(match[1], {
      id: match[1],
      label: label || "CI run",
      status,
      statusLabel: STATUS_LABEL[status],
      shape: statusShape(status),
      at,
      note: rest.join(" | "),
      t: Math.max(prev?.t ?? 0, t),
    });
  }
  return [...byRun.values()]
    .sort((a, b) => b.t - a.t)
    .slice(0, 4)
    .map(({ t: _t, ...row }) => row);
}

function newestDumpAfter(dumps: readonly { name: string; at: string }[], afterIso: string): { name: string; at: string } | null {
  const after = Date.parse(afterIso);
  if (!Number.isFinite(after)) return null;
  let best: { name: string; at: string } | null = null;
  for (const dump of dumps) {
    const at = instantOrNull(dump.at);
    if (!at || Date.parse(at) < after) continue;
    if (!best || Date.parse(at) > Date.parse(best.at)) best = { name: dump.name, at };
  }
  return best;
}

function summaryLine(stages: readonly LiveStageState[], final = ""): string {
  const running = stages.find((row) => row.status === "running");
  const focus =
    running ||
    [...stages].reverse().find((row) => row.status === "passed" || row.status === "failed") ||
    stages.find((row) => row.status === "not-reported") ||
    stages[0];
  if (!focus) return "Waiting";
  const passed = stages.filter((row) => row.status === "passed").length;
  const waiting = stages.filter((row) => row.status === "waiting").length;
  const unreported = stages.filter((row) => row.status === "not-reported").length;
  const counts = [`${passed} passed`];
  if (waiting && !final) counts.push(`${waiting} waiting`);
  if (unreported) counts.push(`${unreported} not reported`);
  return [final, focus.label + " · " + focus.statusLabel, ...counts].filter(Boolean).join(" · ");
}

function latestInstant(drafts: readonly LiveDraft[]): string | null {
  let best = 0;
  let iso: string | null = null;
  for (const draft of drafts) {
    for (const value of [draft.finishedAt, draft.occurredAt, draft.recordedAt]) {
      const t = value ? Date.parse(value) : NaN;
      if (Number.isFinite(t) && t >= best) {
        best = t;
        iso = new Date(t).toISOString();
      }
    }
  }
  return iso;
}

function eventRows(drafts: readonly LiveDraft[], changes: readonly LiveChange[]): LiveEventRow[] {
  const history = new Map<string, string>();
  for (const change of changes) {
    history.set(change.key, change.historySha);
    if (change.branch) history.set(`b:${change.branch}`, change.historySha);
    if (change.sha) history.set(`s:${change.sha.slice(0, 40)}`, change.historySha);
  }
  const rows = drafts.map((draft) => {
    const meta = LIVE_STAGES.find((row) => row.id === draft.stage);
    const external = draft.origin !== "crok";
    const key = draft.branch ? `branch:${draft.branch}` : draft.sha ? `sha:${draft.sha.slice(0, 12)}` : draft.id;
    return {
      id: draft.id,
      at: draft.occurredAt,
      recordedAt: draft.recordedAt,
      label: meta?.label ?? draft.stage,
      statusLabel: STATUS_LABEL[draft.status],
      originLabel: external ? ORIGIN_LABEL[draft.origin] : ORIGIN_LABEL.crok,
      external,
      branch: draft.branch,
      shortSha: shortSha(draft.sha),
      changeKey: key,
      historySha: (draft.branch && history.get(`b:${draft.branch}`)) || (draft.sha && history.get(`s:${draft.sha.slice(0, 40)}`)) || history.get(key) || (draft.sha.length >= 7 ? draft.sha : ""),
    };
  });
  rows.sort((a, b) => {
    const at = Date.parse(a.at || "") || 0;
    const bt = Date.parse(b.at || "") || 0;
    if (at !== bt) return bt - at;
    return Date.parse(b.recordedAt) - Date.parse(a.recordedAt);
  });
  return rows;
}

function latestDeploy(changes: readonly LiveChange[]): string | null {
  let best = 0;
  let iso: string | null = null;
  for (const change of changes) {
    for (const id of ["prod-install", "staging-install"] as const) {
      const stage = change.stages.find((row) => row.id === id);
      if (!stage || stage.status !== "passed") continue;
      const value = stage.finishedAt || stage.at;
      const t = value ? Date.parse(value) : NaN;
      if (Number.isFinite(t) && t >= best) {
        best = t;
        iso = new Date(t).toISOString();
      }
    }
  }
  return iso;
}

function median(values: number[]): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2) return sorted[mid] ?? null;
  const left = sorted[mid - 1];
  const right = sorted[mid];
  if (left == null || right == null) return null;
  return Math.round((left + right) / 2);
}

export function encodeSse(event: string, data: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

export function encodeSseComment(textLine: string): string {
  return `: ${textLine.replace(/[\r\n]/g, " ")}\n\n`;
}

export function parseSseBuffer(buffer: string): { frames: { event: string; data: string }[]; rest: string } {
  const parts = buffer.split(/\n\n/);
  const rest = parts.pop() ?? "";
  const frames: { event: string; data: string }[] = [];
  for (const part of parts) {
    if (!part.trim() || part.trimStart().startsWith(":")) continue;
    let event = "message";
    const dataLines: string[] = [];
    for (const line of part.split("\n")) {
      if (line.startsWith("event:")) event = line.slice(6).trim();
      else if (line.startsWith("data:")) dataLines.push(line.slice(5).trimStart());
    }
    if (dataLines.length) frames.push({ event, data: dataLines.join("\n") });
  }
  return { frames, rest };
}

/**
 * One Server-Sent Events stream. The first frame is the board. Later frames
 * are boards pushed by the subscriber. A comment line keeps proxies from
 * treating the stream as idle. Callers pass an abort signal when the request ends.
 */
export function openLiveStream(
  initial: LiveBoard,
  subscribe: (send: (board: LiveBoard) => void) => () => void,
  opts: { pingMs?: number; signal?: AbortSignal } = {},
): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  let closed = false;
  return new ReadableStream({
    start(controller) {
      const send = (chunk: string) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(chunk));
        } catch {
          closed = true;
        }
      };
      send("retry: 3000\n\n");
      send(encodeSse("snapshot", initial));
      const off = subscribe((board) => send(encodeSse("board", board)));
      const ping = setInterval(() => send(encodeSseComment("ping")), opts.pingMs ?? 15_000);
      if (typeof ping.unref === "function") ping.unref();
      const stop = () => {
        if (closed) return;
        closed = true;
        clearInterval(ping);
        off();
        try {
          controller.close();
        } catch {
          /* already closed */
        }
      };
      if (opts.signal?.aborted) stop();
      else opts.signal?.addEventListener("abort", stop);
    },
  });
}

const SAMPLE_NOW = "2026-11-28T15:40:00.000Z";

function sampleDraft(over: Partial<LiveDraft> & Pick<LiveDraft, "id" | "stage">): LiveDraft {
  return blankDraft({ recordedAt: SAMPLE_NOW, ...over });
}

/** Fixed board for tests and the Live screenshot. Three open changes and one shipped. */
export function sampleLiveBoard(now = SAMPLE_NOW): LiveBoard {
  const drafts: LiveDraft[] = [
    sampleDraft({
      id: "wh:local:intake",
      stage: "intake",
      branch: "coder/330c0cdf",
      sha: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      source: "local-coder",
      origin: "forgejo-actions",
      status: "passed",
      title: "Align the budget legend",
      occurredAt: null,
      recordedAt: "2026-11-28T15:18:00.000Z",
    }),
    sampleDraft({
      id: "wh:local:pr",
      stage: "forgejo-pr",
      branch: "coder/330c0cdf",
      sha: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      prNumber: 41,
      source: "local-coder",
      origin: "forgejo-actions",
      status: "passed",
      title: "Align the budget legend",
      occurredAt: "2026-11-28T15:22:00.000Z",
      recordedAt: "2026-11-28T15:22:00.000Z",
    }),
    sampleDraft({
      id: "wh:local:typecheck",
      stage: "ci-typecheck",
      branch: "coder/330c0cdf",
      sha: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      source: "local-coder",
      origin: "forgejo-actions",
      status: "running",
      title: "Typecheck",
      occurredAt: "2026-11-28T15:30:00.000Z",
      recordedAt: "2026-11-28T15:30:00.000Z",
    }),
    sampleDraft({
      id: "wh:cloud:push",
      stage: "intake",
      branch: "cursor/vault-legend",
      sha: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      source: "cloud-agent",
      origin: "forgejo-actions",
      status: "passed",
      title: "Vault legend overlay",
      agentId: "bc7f3a",
      occurredAt: null,
      recordedAt: "2026-11-28T15:05:00.000Z",
    }),
    sampleDraft({
      id: "wh:manual:pr",
      stage: "forgejo-pr",
      branch: "feature/label-align",
      sha: "cccccccccccccccccccccccccccccccccccccccc",
      prNumber: 38,
      source: "manual",
      origin: "forgejo-actions",
      status: "passed",
      title: "Left-align the legend",
      occurredAt: "2026-11-28T13:40:00.000Z",
      recordedAt: "2026-11-28T13:40:00.000Z",
    }),
  ];
  const ci: { stage: LiveStageId; minutes: number; start: string }[] = [
    { stage: "ci-schema", minutes: 4, start: "2026-11-28T14:00:00.000Z" },
    { stage: "ci-typecheck", minutes: 3, start: "2026-11-28T14:04:00.000Z" },
    { stage: "ci-tests-1", minutes: 8, start: "2026-11-28T14:07:00.000Z" },
    { stage: "ci-tests-2", minutes: 9, start: "2026-11-28T14:07:00.000Z" },
    { stage: "ci-tests-3", minutes: 7, start: "2026-11-28T14:07:00.000Z" },
    { stage: "ci-build", minutes: 6, start: "2026-11-28T14:16:00.000Z" },
    { stage: "ci-gate", minutes: 1, start: "2026-11-28T14:22:00.000Z" },
  ];
  for (const row of ci) {
    const started = Date.parse(row.start);
    drafts.push(
      sampleDraft({
        id: `wh:manual:${row.stage}`,
        stage: row.stage,
        branch: "feature/label-align",
        sha: "cccccccccccccccccccccccccccccccccccccccc",
        source: "manual",
        origin: "forgejo-actions",
        status: "passed",
        title: row.stage,
        occurredAt: new Date(started).toISOString(),
        finishedAt: new Date(started + row.minutes * 60_000).toISOString(),
        recordedAt: new Date(started).toISOString(),
      }),
    );
  }
  drafts.push(
    sampleDraft({
      id: "wh:manual:security",
      stage: "ci-security",
      branch: "feature/label-align",
      sha: "cccccccccccccccccccccccccccccccccccccccc",
      source: "manual",
      origin: "forgejo-actions",
      status: "running",
      title: "Security scan",
      occurredAt: "2026-11-28T14:50:00.000Z",
      recordedAt: "2026-11-28T14:50:00.000Z",
    }),
    sampleDraft({
      id: "wh:shipped:ci-typecheck",
      stage: "ci-typecheck",
      sha: "dddddddddddddddddddddddddddddddddddddddd",
      source: "manual",
      origin: "forgejo-actions",
      status: "passed",
      title: "Typecheck",
      occurredAt: "2026-11-28T12:10:00.000Z",
      finishedAt: "2026-11-28T12:13:00.000Z",
      recordedAt: "2026-11-28T12:10:00.000Z",
    }),
    sampleDraft({
      id: "wh:shipped:ci-tests-1",
      stage: "ci-tests-1",
      sha: "dddddddddddddddddddddddddddddddddddddddd",
      source: "manual",
      origin: "forgejo-actions",
      status: "passed",
      title: "Tests 1/3",
      occurredAt: "2026-11-28T12:13:00.000Z",
      finishedAt: "2026-11-28T12:21:00.000Z",
      recordedAt: "2026-11-28T12:13:00.000Z",
    }),
    sampleDraft({
      id: "wh:shipped:ci-gate",
      stage: "ci-gate",
      sha: "dddddddddddddddddddddddddddddddddddddddd",
      source: "manual",
      origin: "forgejo-actions",
      status: "passed",
      title: "typecheck · test · build",
      occurredAt: "2026-11-28T12:21:00.000Z",
      finishedAt: "2026-11-28T12:22:00.000Z",
      recordedAt: "2026-11-28T12:21:00.000Z",
    }),
    sampleDraft({
      id: "wh:shipped:merge",
      stage: "merge",
      sha: "dddddddddddddddddddddddddddddddddddddddd",
      source: "manual",
      origin: "forgejo-actions",
      status: "passed",
      title: "ddddddd",
      occurredAt: "2026-11-28T12:50:00.000Z",
      recordedAt: "2026-11-28T12:50:00.000Z",
    }),
    sampleDraft({
      id: "deploy:9:prod-install",
      stage: "prod-install",
      sha: "dddddddddddddddddddddddddddddddddddddddd",
      source: "manual",
      origin: "crok",
      status: "passed",
      title: "ddddddd",
      occurredAt: "2026-11-28T13:02:00.000Z",
      finishedAt: "2026-11-28T13:10:00.000Z",
      recordedAt: "2026-11-28T13:02:00.000Z",
    }),
    sampleDraft({
      id: "deploy:9:prod-dump",
      stage: "prod-dump",
      sha: "dddddddddddddddddddddddddddddddddddddddd",
      source: "manual",
      origin: "crok",
      status: "passed",
      title: "ddddddd",
      occurredAt: "2026-11-28T13:00:00.000Z",
      finishedAt: "2026-11-28T13:01:00.000Z",
      recordedAt: "2026-11-28T13:00:00.000Z",
    }),
  );
  return buildLiveBoard({
    drafts,
    dumps: [{ name: "crok-2026-11-28.dump", at: "2026-11-28T13:20:00.000Z" }],
    now,
    webhookConfigured: true,
  });
}
