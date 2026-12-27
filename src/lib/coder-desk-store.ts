/**
 * Developer desk reads and writes. Callers pass a signed-in actor.
 * A person who is not an Owner or Admin of this install is refused
 * before any row is read.
 */
import { randomUUID } from "node:crypto";
import type { Query } from "./approvals-settings.ts";
import { CODER_SKILLS } from "./coder-skills.ts";
import { jobAutonomy, type AutonomyLevel, type OwnerCategory } from "./coder-autonomy-core.ts";
import {
  CODER_SCOPE,
  CoderDeskError,
  LOG_TAIL_CHARS,
  RUNNING_STALE_MS,
  asChecks,
  asIso,
  asTextArray,
  assertDesk,
  assertDeskWrite,
  authenticateRunner,
  branchForJob,
  cleanEngine,
  cleanHost,
  cleanModel,
  cleanSkillSlugs,
  cleanTask,
  cleanTier,
  cleanVersion,
  clip,
  modelForTier,
  newRunnerToken,
  redactSecrets,
  runnerEngines,
  runnerLiveness,
  safePrUrl,
  type CheckView,
  type CoderEngine,
  type CoderTier,
  type DeskActor,
} from "./coder-desk-core.ts";

export type CoderJobView = {
  id: string;
  status: string;
  task: string;
  engine: CoderEngine;
  tier: CoderTier;
  model: string;
  skills: string[];
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  cancelRequested: boolean;
  branch: string;
  prUrl: string;
  checks: CheckView[];
  summary: string;
  error: string;
  log: string;
};

export type CoderDeskView = {
  ready: boolean;
  runner: {
    seenAt: string | null;
    liveness: "idle" | "busy" | "quiet";
    state: string;
    model: string;
    version: string;
    aiderVersion: string;
    engines: { opencode: boolean; aider: boolean };
    host: string;
    jobId: string;
  };
  skills: {
    slug: string;
    name: string;
    description: string;
    source: string;
    commit: string;
    license: string;
    version: string;
    enabled: boolean;
  }[];
  queue: CoderJobView[];
  running: CoderJobView | null;
  history: CoderJobView[];
  credentials: {
    id: string;
    label: string;
    prefix: string;
    createdAt: string;
    revokedAt: string | null;
    lastUsedAt: string | null;
  }[];
};

type JobRow = {
  id: string;
  status: string;
  task: string;
  engine: string;
  tier: string;
  skill_slugs: unknown;
  created_at: unknown;
  started_at: unknown;
  finished_at: unknown;
  cancel_requested: boolean;
  branch: string;
  pr_url: string;
  checks_json: unknown;
  summary: string;
  error: string;
  log_text: string;
};

const EMPTY_RUNNER = {
  seenAt: null,
  liveness: "quiet" as const,
  state: "idle",
  model: "",
  version: "",
  aiderVersion: "",
  engines: { opencode: false, aider: false },
  host: "",
  jobId: "",
};

function blankDesk(ready: boolean): CoderDeskView {
  return {
    ready,
    runner: EMPTY_RUNNER,
    skills: CODER_SKILLS.map((skill) => ({ ...skill, enabled: true })),
    queue: [],
    running: null,
    history: [],
    credentials: [],
  };
}

export async function coderTablesReady(q: Query): Promise<boolean> {
  const rows = await q<{ name: string | null }>(`select to_regclass('public.coder_jobs') as name`);
  return Boolean(rows[0]?.name);
}

function mapJob(row: JobRow, logMax: number): CoderJobView {
  const log = redactSecrets(row.log_text ?? "");
  return {
    id: row.id,
    status: row.status,
    task: row.task,
    engine: row.engine === "aider" ? "aider" : "opencode",
    tier: cleanTier(row.tier),
    model: modelForTier(row.tier),
    skills: asTextArray(row.skill_slugs),
    createdAt: asIso(row.created_at) ?? "",
    startedAt: asIso(row.started_at),
    finishedAt: asIso(row.finished_at),
    cancelRequested: Boolean(row.cancel_requested),
    branch: row.branch ?? "",
    prUrl: safePrUrl(row.pr_url ?? ""),
    checks: asChecks(row.checks_json),
    summary: row.summary ?? "",
    error: row.error ?? "",
    log: log.length > logMax ? log.slice(-logMax) : log,
  };
}

async function enabledSlugs(q: Query): Promise<Set<string>> {
  const rows = await q<{ slug: string; enabled: boolean }>(
    `select slug, enabled from coder_skill_flags`,
  );
  const off = new Set(rows.filter((row) => !row.enabled).map((row) => row.slug));
  return new Set(CODER_SKILLS.map((skill) => skill.slug).filter((slug) => !off.has(slug)));
}

export async function sweepStaleRunning(q: Query, now = Date.now()): Promise<void> {
  const cutoff = new Date(now - RUNNING_STALE_MS).toISOString();
  await q(
    `update coder_jobs j
        set status = 'failed',
            finished_at = now(),
            error = 'The runner stopped reporting.'
      where j.status = 'running'
        and j.started_at < $1::timestamptz
        and not exists (
          select 1 from coder_runner r
           where r.id = 1
             and r.job_id = j.id
             and r.seen_at > $1::timestamptz
        )`,
    [cutoff],
  );
}

export async function readDesk(q: Query, actor: DeskActor): Promise<CoderDeskView> {
  assertDesk(actor);
  if (!(await coderTablesReady(q))) return blankDesk(false);
  await sweepStaleRunning(q);
  const [flags, jobs, runner, credentials] = await Promise.all([
    q<{ slug: string; enabled: boolean }>(`select slug, enabled from coder_skill_flags`),
    q<JobRow>(
      `select id, status, task, engine, tier, skill_slugs, created_at, started_at, finished_at, cancel_requested,
              branch, pr_url, checks_json, summary, error, log_text
         from coder_jobs
        order by created_at desc
        limit 40`,
    ),
    q<{
      seen_at: unknown;
      state: string;
      model: string;
      host_label: string;
      opencode_version: string;
      aider_version: string;
      job_id: string;
    }>(
      `select seen_at, state, model, host_label, opencode_version, aider_version, job_id
         from coder_runner where id = 1`,
    ),
    q<{
      id: string;
      label: string;
      token_prefix: string;
      created_at: unknown;
      revoked_at: unknown;
      last_used_at: unknown;
    }>(
      `select id, label, token_prefix, created_at, revoked_at, last_used_at
         from coder_credentials
        order by created_at desc
        limit 20`,
    ),
  ]);
  const off = new Map(flags.map((row) => [row.slug, row.enabled]));
  const mapped = jobs.map((row) => mapJob(row, row.status === "running" ? 8_000 : 1_500));
  const beat = runner[0];
  const seenAt = beat ? asIso(beat.seen_at) : null;
  const opencodeVersion = beat?.opencode_version ?? "";
  const aiderVersion = beat?.aider_version ?? "";
  return {
    ready: true,
    runner: beat
      ? {
          seenAt,
          liveness: runnerLiveness(seenAt, beat.state),
          state: beat.state,
          model: beat.model,
          version: opencodeVersion,
          aiderVersion,
          engines: runnerEngines({ opencodeVersion, aiderVersion }),
          host: beat.host_label,
          jobId: beat.job_id,
        }
      : EMPTY_RUNNER,
    skills: CODER_SKILLS.map((skill) => ({
      slug: skill.slug,
      name: skill.name,
      description: skill.description,
      source: skill.source,
      commit: skill.commit,
      license: skill.license,
      version: skill.version,
      enabled: off.has(skill.slug) ? Boolean(off.get(skill.slug)) : true,
    })),
    queue: mapped.filter((job) => job.status === "queued").reverse(),
    running: mapped.find((job) => job.status === "running") ?? null,
    history: mapped.filter((job) => job.status !== "queued" && job.status !== "running"),
    credentials: credentials.map((row) => ({
      id: row.id,
      label: row.label,
      prefix: row.token_prefix,
      createdAt: asIso(row.created_at) ?? "",
      revokedAt: asIso(row.revoked_at),
      lastUsedAt: asIso(row.last_used_at),
    })),
  };
}

/**
 * Store the level and categories this job was queued with. Before migration 0281 the columns are missing,
 * the write is skipped, and the job runs at level 1 as it always did.
 */
async function writeJobAutonomy(
  q: Query,
  id: string,
  a: { level: AutonomyLevel; ownerCategories: readonly OwnerCategory[]; shopId: string },
): Promise<void> {
  try {
    await q(`update coder_jobs set autonomy_level = $2, owner_categories = $3, shop_id = $4 where id = $1`, [
      id,
      a.level,
      [...a.ownerCategories],
      a.shopId.slice(0, 80),
    ]);
  } catch {
    // 0281 not applied yet.
  }
}

/** The level and categories a claimed job runs with. Level 1 when the columns or the values are missing. */
async function readJobAutonomy(q: Query, id: string): Promise<{ level: AutonomyLevel; ownerCategories: OwnerCategory[] }> {
  try {
    const rows = await q<{ autonomy_level: unknown; owner_categories: unknown }>(
      `select autonomy_level, owner_categories from coder_jobs where id = $1`,
      [id],
    );
    return jobAutonomy(rows[0]);
  } catch {
    return jobAutonomy(null);
  }
}

export async function submitJob(
  q: Query,
  actor: DeskActor & { userId: string },
  input: {
    task: string;
    skills: readonly string[];
    engine?: unknown;
    tier?: unknown;
    autonomy?: { level: AutonomyLevel; ownerCategories: readonly OwnerCategory[]; shopId: string };
  },
): Promise<{ id: string; branch: string; engine: CoderEngine; tier: CoderTier; model: string }> {
  assertDeskWrite(actor);
  if (!(await coderTablesReady(q))) throw new CoderDeskError(400, "The coder desk turns on when this change reaches production.");
  const task = cleanTask(input.task);
  const engine = cleanEngine(input.engine);
  const tier = cleanTier(input.tier);
  const known = new Set(CODER_SKILLS.map((skill) => skill.slug));
  const skills = cleanSkillSlugs(input.skills, known, await enabledSlugs(q));
  const id = randomUUID();
  const branch = branchForJob(id);
  await q(
    `insert into coder_jobs (id, status, task, skill_slugs, created_by, branch, engine, tier)
     values ($1, 'queued', $2, $3, $4, $5, $6, $7)`,
    [id, task, skills, actor.userId, branch, engine, tier],
  );
  if (input.autonomy) await writeJobAutonomy(q, id, input.autonomy);
  return { id, branch, engine, tier, model: modelForTier(tier) };
}

export async function cancelJob(q: Query, actor: DeskActor, id: string): Promise<{ status: string }> {
  assertDeskWrite(actor);
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw new CoderDeskError(400, "That job is not in the queue.");
  const queued = await q<{ id: string }>(
    `update coder_jobs
        set status = 'cancelled', finished_at = now()
      where id = $1 and status = 'queued'
      returning id`,
    [id],
  );
  if (queued.length) return { status: "cancelled" };
  const running = await q<{ id: string }>(
    `update coder_jobs
        set cancel_requested = true
      where id = $1 and status = 'running'
      returning id`,
    [id],
  );
  if (running.length) return { status: "running" };
  throw new CoderDeskError(400, "That job is already finished.");
}

export async function setSkillEnabled(
  q: Query,
  actor: DeskActor & { userId: string },
  input: { slug: string; enabled: boolean },
): Promise<{ slug: string; enabled: boolean }> {
  assertDeskWrite(actor);
  const known = CODER_SKILLS.some((skill) => skill.slug === input.slug);
  if (!known) throw new CoderDeskError(400, "That skill is not in the library.");
  await q(
    `insert into coder_skill_flags (slug, enabled, updated_by, updated_at)
     values ($1, $2, $3, now())
     on conflict (slug) do update
       set enabled = excluded.enabled, updated_by = excluded.updated_by, updated_at = now()`,
    [input.slug, input.enabled, actor.userId],
  );
  return { slug: input.slug, enabled: input.enabled };
}

export async function createCredential(
  q: Query,
  actor: DeskActor & { userId: string },
  input: { label: string },
): Promise<{ id: string; prefix: string; token: string }> {
  assertDeskWrite(actor);
  const label = clip(redactSecrets(input.label || "the coder container"), 80) || "the coder container";
  const minted = newRunnerToken();
  const id = randomUUID();
  await q(
    `insert into coder_credentials (id, label, token_hash, token_prefix, scopes, created_by)
     values ($1, $2, $3, $4, $5, $6)`,
    [id, label, minted.hash, minted.prefix, [CODER_SCOPE], actor.userId],
  );
  return { id, prefix: minted.prefix, token: minted.token };
}

export async function revokeCredential(q: Query, actor: DeskActor, id: string): Promise<{ id: string }> {
  assertDeskWrite(actor);
  const rows = await q<{ id: string }>(
    `update coder_credentials set revoked_at = now() where id = $1 and revoked_at is null returning id`,
    [id],
  );
  if (!rows.length) throw new CoderDeskError(400, "That credential is already revoked.");
  return { id };
}

export type RunnerIdentity = { id: string; scopes: string[] | null; revokedAt: string | null };

export async function runnerByHash(q: Query, hash: string): Promise<RunnerIdentity | null> {
  if (!/^[0-9a-f]{64}$/.test(hash)) return null;
  const rows = await q<{ id: string; scopes: unknown; revoked_at: unknown }>(
    `select id, scopes, revoked_at from coder_credentials where token_hash = $1`,
    [hash],
  );
  const row = rows[0];
  if (!row) return null;
  return { id: row.id, scopes: asTextArray(row.scopes), revokedAt: asIso(row.revoked_at) };
}

export function gateRunner(row: RunnerIdentity | null) {
  const auth = authenticateRunner(row);
  if (!auth.ok) throw new CoderDeskError(auth.status, auth.status === 403 ? "This credential cannot run coder jobs." : "unauthorized");
  return auth;
}

export type HeartbeatInput = {
  model: string;
  version: string;
  /** Empty clears the stored Aider version. Null or omitted keeps it. */
  aiderVersion?: string | null;
  host: string;
  state: "idle" | "busy";
  jobId: string;
};

async function writeHeartbeat(q: Query, credentialId: string, beat: HeartbeatInput): Promise<void> {
  const aiderVersion = beat.aiderVersion === undefined ? null : beat.aiderVersion;
  await q(
    `update coder_runner
        set credential_id = $1,
            seen_at = now(),
            state = $2,
            model = case when $3 <> '' then $3 else model end,
            host_label = case when $4 <> '' then $4 else host_label end,
            opencode_version = case when $5 <> '' then $5 else opencode_version end,
            aider_version = case when $6::text is null then aider_version else $6 end,
            job_id = $7
      where id = 1`,
    [
      credentialId,
      beat.state === "busy" ? "busy" : "idle",
      cleanModel(beat.model),
      cleanHost(beat.host),
      cleanVersion(beat.version),
      aiderVersion === null ? null : cleanVersion(aiderVersion),
      beat.jobId,
    ],
  );
  await q(`update coder_credentials set last_used_at = now() where id = $1`, [credentialId]);
}

export type ClaimedJob = {
  id: string;
  task: string;
  skills: string[];
  branch: string;
  engine: CoderEngine;
  tier: CoderTier;
  /** Allowlisted llama-swap id. The runner does not pick a model the desk did not store. */
  model: string;
  cancel: boolean;
  /** True only when this call moved the job from queued to running. */
  fresh: boolean;
  /** How far the runner may take this job (coder-autonomy-core). Level 1 for jobs queued before 0281. */
  autonomy: { level: AutonomyLevel; ownerCategories: OwnerCategory[] };
};

function claimedFrom(
  row: {
    id: string;
    task: string;
    skill_slugs: unknown;
    branch: string;
    engine: string;
    tier?: string;
    cancel_requested: boolean;
  },
  fresh: boolean,
  autonomy: { level: AutonomyLevel; ownerCategories: OwnerCategory[] } = jobAutonomy(null),
): ClaimedJob {
  const tier = cleanTier(row.tier);
  return {
    id: row.id,
    task: row.task,
    skills: asTextArray(row.skill_slugs),
    branch: row.branch,
    engine: row.engine === "aider" ? "aider" : "opencode",
    tier,
    model: modelForTier(tier),
    cancel: Boolean(row.cancel_requested),
    fresh,
    autonomy,
  };
}

/**
 * `lost` is true when the runner said it is working one job and the desk no
 * longer has that job running for it. Nothing new is claimed in that case.
 */
export type ClaimResult = { job: ClaimedJob | null; busy: boolean; lost?: boolean };

const ACTIVE_JOB_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** The job id a runner says it is working, or empty. Anything else is ignored. */
export function cleanActiveJobId(value: unknown): string {
  const text = typeof value === "string" ? value.trim().toLowerCase() : "";
  return ACTIVE_JOB_ID.test(text) ? text : "";
}

/**
 * Heartbeat and claim. A runner that names `activeJobId` is mid-job, so this
 * call never claims another job for it. That keeps a heartbeat sent during a
 * job from starting the next queued job when the desk already failed this one.
 */
export async function claimNext(
  q: Query,
  credentialId: string,
  beat: Omit<HeartbeatInput, "state" | "jobId">,
  opts: { activeJobId?: string } = {},
): Promise<ClaimResult> {
  await sweepStaleRunning(q);
  const activeJobId = cleanActiveJobId(opts.activeJobId);
  const running = await q<{
    id: string;
    task: string;
    skill_slugs: unknown;
    branch: string;
    engine: string;
    tier: string;
    cancel_requested: boolean;
    credential_id: string;
  }>(
    `select id, task, skill_slugs, branch, engine, tier, cancel_requested, credential_id
       from coder_jobs
      where status = 'running'
      limit 1`,
  );
  if (running[0] && running[0].credential_id !== credentialId) {
    return { job: null, busy: true };
  }
  if (running[0]) {
    await writeHeartbeat(q, credentialId, {
      ...beat,
      state: "busy",
      jobId: running[0].id,
    });
    const lost = Boolean(activeJobId) && running[0].id !== activeJobId;
    return {
      busy: true,
      job: claimedFrom(running[0], false, await readJobAutonomy(q, running[0].id)),
      ...(lost ? { lost: true } : {}),
    };
  }
  if (activeJobId) {
    await writeHeartbeat(q, credentialId, { ...beat, state: "busy", jobId: "" });
    return { job: null, busy: true, lost: true };
  }
  let claimed: typeof running = [];
  try {
    claimed = await q(
      `update coder_jobs
          set status = 'running', started_at = now(), credential_id = $1
        where id = (
          select id from coder_jobs
           where status = 'queued'
           order by created_at
           limit 1
        )
          and not exists (select 1 from coder_jobs where status = 'running')
        returning id, task, skill_slugs, branch, engine, tier, cancel_requested`,
      [credentialId],
    );
  } catch (err) {
    const code = err && typeof err === "object" && "code" in err ? String(err.code) : "";
    if (code === "23505") return { job: null, busy: true };
    throw err;
  }
  const job = claimed[0];
  await writeHeartbeat(q, credentialId, {
    ...beat,
    state: job ? "busy" : "idle",
    jobId: job?.id ?? "",
  });
  if (!job) return { job: null, busy: false };
  return {
    busy: true,
    job: claimedFrom(job, true, await readJobAutonomy(q, job.id)),
  };
}

export async function appendLog(q: Query, credentialId: string, id: string, text: string): Promise<void> {
  const chunk = redactSecrets(text).slice(-8_000);
  if (!chunk) return;
  await q(
    `update coder_jobs
        set log_text = right(log_text || $2, $3)
      where id = $1 and status = 'running' and credential_id = $4`,
    [id, chunk.endsWith("\n") ? chunk : `${chunk}\n`, LOG_TAIL_CHARS, credentialId],
  );
}

export async function finishJob(
  q: Query,
  credentialId: string,
  input: {
    id: string;
    ok: boolean;
    branch: string;
    prUrl: string;
    checks: CheckView[];
    summary: string;
    error: string;
    log: string;
  },
): Promise<{ status: string }> {
  const current = await q<{ cancel_requested: boolean }>(
    `select cancel_requested from coder_jobs where id = $1 and status = 'running' and credential_id = $2`,
    [input.id, credentialId],
  );
  if (!current[0]) throw new CoderDeskError(400, "That job is not running.");
  const status = current[0].cancel_requested ? "cancelled" : input.ok ? "succeeded" : "failed";
  const checks = input.checks.slice(0, 12);
  await q(
    `update coder_jobs
        set status = $2,
            finished_at = now(),
            branch = $3,
            pr_url = $4,
            checks_json = $5::jsonb,
            summary = $6,
            error = $7,
            log_text = right(log_text || $8, $9)
      where id = $1 and status = 'running' and credential_id = $10`,
    [
      input.id,
      status,
      branchForJob(input.id) || "",
      safePrUrl(input.prUrl),
      JSON.stringify(checks),
      redactSecrets(input.summary).slice(0, 2_000),
      redactSecrets(input.error).slice(0, 500),
      redactSecrets(input.log).slice(-8_000),
      LOG_TAIL_CHARS,
      credentialId,
    ],
  );
  await writeHeartbeat(q, credentialId, {
    model: "",
    version: "",
    aiderVersion: null,
    host: "",
    state: "idle",
    jobId: "",
  });
  return { status };
}

/** Heartbeat keeps the last model and version when a finish clears them. */
export async function noteHeartbeat(
  q: Query,
  credentialId: string,
  beat: Omit<HeartbeatInput, "state" | "jobId"> & { state?: "idle" | "busy"; jobId?: string },
): Promise<void> {
  await writeHeartbeat(q, credentialId, {
    model: beat.model,
    version: beat.version,
    host: beat.host,
    state: beat.state ?? "idle",
    jobId: beat.jobId ?? "",
  });
}
