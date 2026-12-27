/**
 * Live pipeline event rows (pipeline_live_events). No database import here, so a
 * test can pass its own connection. The caller sets crok.install_scope = 'on'
 * in the same transaction: the table is forced to the install scope (0261).
 */
import {
  type CodingSource,
  type LiveDraft,
  type LiveStageId,
  type LiveStatus,
  type OriginKey,
  LIVE_STAGES,
} from "./pipeline-live-core.ts";

const STAGES = new Set<string>(LIVE_STAGES.map((row) => row.id));

const STATUSES = new Set<string>(["running", "passed", "failed", "waiting", "not-reported"]);

const SOURCES = new Set<string>(["local-coder", "cloud-agent", "manual"]);

const ORIGINS = new Set<string>(["", "crok", "github-push", "intake-sync", "forgejo-actions", "cloud-agent"]);

export function iso(value: unknown): string | null {
  if (value == null || value === "") return null;
  if (value instanceof Date) {
    const t = value.getTime();
    return Number.isFinite(t) ? value.toISOString() : null;
  }
  if (typeof value === "string") {
    const t = Date.parse(value);
    return Number.isFinite(t) ? new Date(t).toISOString() : null;
  }
  return null;
}

function changeKey(row: Pick<LiveDraft, "branch" | "sha" | "id">): string {
  if (row.branch) return `branch:${row.branch}`;
  if (row.sha.length >= 7) return `sha:${row.sha.slice(0, 12)}`;
  return row.id;
}

type LiveSql = { query: <T = Record<string, unknown>>(text: string, params?: unknown[]) => Promise<T[]> };

/**
 * Upsert live events on a connection that already has crok.install_scope = 'on'.
 * pipeline_live_events is forced to the install scope (0261). Shop transactions never see it.
 */
export async function writeLiveEvents(sql: LiveSql, drafts: readonly LiveDraft[]): Promise<void> {
  for (const row of drafts) {
    await sql.query(
      `insert into pipeline_live_events (
         id, change_key, branch, sha, pr_number, stage, status, source, external, origin,
         title, detail, occurred_at, finished_at, recorded_at, coder_job_id, agent_id, history_sha, delivery_id
       ) values (
         $1, $2, $3, $4, $5, $6, $7, $8, $9, $10,
         $11, $12, $13, $14, $15, $16, $17, $18, $19
       )
       on conflict (id) do update set
         change_key = excluded.change_key,
         branch = excluded.branch,
         sha = excluded.sha,
         pr_number = excluded.pr_number,
         status = excluded.status,
         source = excluded.source,
         external = excluded.external,
         origin = excluded.origin,
         title = excluded.title,
         detail = excluded.detail,
         occurred_at = excluded.occurred_at,
         finished_at = excluded.finished_at,
         recorded_at = excluded.recorded_at,
         coder_job_id = excluded.coder_job_id,
         agent_id = excluded.agent_id,
         history_sha = excluded.history_sha`,
      [
        row.id,
        changeKey(row),
        row.branch,
        row.sha,
        row.prNumber,
        row.stage,
        row.status,
        row.source,
        row.origin !== "crok",
        row.origin,
        row.title,
        row.detail,
        row.occurredAt,
        row.finishedAt,
        row.recordedAt,
        row.coderJobId,
        row.agentId,
        row.sha.length >= 7 ? row.sha : "",
        "",
      ],
    );
  }
}

function rowToDraft(row: Record<string, unknown>): LiveDraft | null {
  const stage = String(row.stage ?? "");
  const status = String(row.status ?? "");
  const source = String(row.source ?? "");
  const origin = String(row.origin ?? "");
  if (!STAGES.has(stage) || !STATUSES.has(status) || !SOURCES.has(source) || !ORIGINS.has(origin) || !origin) return null;
  const recordedAt = iso(row.recorded_at);
  if (!recordedAt) return null;
  const pr = row.pr_number == null || row.pr_number === "" ? null : Number(row.pr_number);
  return {
    id: String(row.id ?? ""),
    branch: String(row.branch ?? ""),
    sha: String(row.sha ?? "").toLowerCase(),
    prNumber: pr && Number.isInteger(pr) && pr > 0 ? pr : null,
    stage: stage as LiveStageId,
    status: status as LiveStatus,
    source: source as CodingSource,
    external: origin !== "crok",
    origin: origin as OriginKey,
    title: String(row.title ?? ""),
    detail: String(row.detail ?? ""),
    occurredAt: iso(row.occurred_at),
    finishedAt: iso(row.finished_at),
    coderJobId: String(row.coder_job_id ?? ""),
    agentId: String(row.agent_id ?? ""),
    recordedAt,
  };
}

/** Last day of live events, on a connection with crok.install_scope = 'on'. */
export async function readLiveEvents(sql: LiveSql): Promise<LiveDraft[]> {
  const rows = await sql.query<Record<string, unknown>>(
    `select id, branch, sha, pr_number, stage, status, source, external, origin, title, detail,
            occurred_at, finished_at, recorded_at, coder_job_id, agent_id
       from pipeline_live_events
      where recorded_at >= now() - interval '24 hours'
         or occurred_at >= now() - interval '24 hours'
         or finished_at >= now() - interval '24 hours'
      order by recorded_at desc
      limit 500`,
  );
  return rows.map(rowToDraft).filter((row): row is LiveDraft => row != null);
}
