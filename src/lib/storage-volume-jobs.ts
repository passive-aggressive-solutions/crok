import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { assertStorageAdmin, shopAccessFor } from "@/lib/access";
import { noteChange } from "@/lib/changelog";
import { crokpitMiddleware } from "@/lib/crokpit";
import { getSql, type Sql } from "@/lib/db";
import { ensureVolumeTables } from "@/lib/storage-volumes";
import {
  OPEN_JOB_STATUSES,
  parentFor,
  checkJobRequest,
  checkTenantRoom,
  hostedTenant,
  datasetAllowed,
  jobLabel,
  volumeStatusAfter,
  type AgentJob,
  type AgentResult,
  type JobKind,
} from "@/lib/storage-volume-jobs-core";
import { reservedOn, tenantQuotaFor } from "@/lib/storage-tenant";
import { formatBytes, gbToBytes } from "@/lib/storage-volumes-core";

/** Audit-log user id for lines written when the host agent reports. */
const AGENT_USER = "volume-agent";

export type VolumeJob = {
  id: number;
  volumeId: number;
  volumeName: string;
  kind: JobKind;
  node: string;
  dataset: string;
  quotaBytes: number;
  status: string;
  requestedBy: string;
  requestedAt: string;
  decidedBy: string;
  decidedAt: string | null;
  finishedAt: string | null;
  message: string;
  snapshot: string;
  target: string;
  targetNode: string;
  targetPool: string;
};

/** Tables and indexes come from migrations/0054 and 0140. */
export async function ensureJobTable(sql: Sql) {
  await ensureVolumeTables(sql);
}

const iso = (d: string | Date | null) => (d ? new Date(d).toISOString() : null);

export async function readJobs(sql: Sql): Promise<VolumeJob[]> {
  await ensureJobTable(sql);
  const rows = await sql.query<{
    id: number; volume_id: number; name: string; kind: JobKind; node: string; dataset: string; quota_bytes: string | number;
    status: string; requested_by: string; requested_at: string | Date; decided_by: string; decided_at: string | Date | null;
    finished_at: string | Date | null; message: string; snapshot: string; target_dataset: string; target_node: string; target_pool: string;
  }>(
    `select j.id, j.volume_id, v.name, j.kind, j.node, j.dataset, j.quota_bytes, j.status, j.requested_by, j.requested_at,
            j.decided_by, j.decided_at, j.finished_at, j.message, j.snapshot, j.target_dataset, j.target_node, j.target_pool
       from storage_volume_job j join storage_volume v on v.id = j.volume_id
      where j.status = any($1::text[]) or j.requested_at > now() - interval '30 days'
      order by j.id desc limit 100`,
    [OPEN_JOB_STATUSES],
  );
  return rows.map((r) => ({
    id: r.id,
    volumeId: r.volume_id,
    volumeName: r.name,
    kind: r.kind,
    node: r.node,
    dataset: r.dataset,
    quotaBytes: Number(r.quota_bytes),
    status: r.status,
    requestedBy: r.requested_by,
    requestedAt: iso(r.requested_at)!,
    decidedBy: r.decided_by,
    decidedAt: iso(r.decided_at),
    finishedAt: iso(r.finished_at),
    message: r.message,
    snapshot: r.snapshot,
    target: r.target_dataset,
    targetNode: r.target_node,
    targetPool: r.target_pool,
  }));
}

export const listVolumeJobs = createServerFn({ method: "GET" })
  .middleware([crokpitMiddleware])
  .handler(async (): Promise<VolumeJob[]> => readJobs(await getSql()));

/** Queue a create or resize. Storage admin or owner may ask; nothing runs until the owner approves. */
export const requestVolumeJob = createServerFn({ method: "POST" })
  .middleware([crokpitMiddleware])
  .inputValidator(z.object({ volumeId: z.number().int().positive(), kind: z.enum(["create", "resize"]), quotaGb: z.number() }))
  .handler(async ({ context, data }): Promise<VolumeJob[]> => {
    await assertStorageAdmin(context.userId);
    const sql = await getSql();
    await ensureJobTable(sql);
    const rows = await sql.query<{ name: string; node: string; pool: string; dataset: string; status: string; quota_bytes: string | number; used_bytes: string | number | null }>(
      `select name, node, pool, dataset, status, quota_bytes, used_bytes from storage_volume where id = $1`,
      [data.volumeId],
    );
    const v = rows[0];
    if (!v) throw new Error("That volume no longer exists.");
    const open = await sql.query<{ id: number }>(
      `select id from storage_volume_job where volume_id = $1 and status = any($2::text[]) limit 1`,
      [data.volumeId, OPEN_JOB_STATUSES],
    );
    const quota = checkJobRequest(
      data.kind,
      { node: v.node, pool: v.pool, dataset: v.dataset, status: v.status, quotaBytes: Number(v.quota_bytes), usedBytes: v.used_bytes == null ? null : Number(v.used_bytes) },
      gbToBytes(data.quotaGb),
      open.length > 0,
    );
    // Phase 7, hosted: create/resize must fit in the company quota on that pool.
    const tenant = hostedTenant();
    if (tenant) {
      checkTenantRoom(await tenantQuotaFor(sql, tenant, v.node, v.pool), await reservedOn(sql, v.node, v.pool, data.volumeId), quota);
    }
    await sql.query(
      `insert into storage_volume_job (volume_id, kind, node, pool, dataset, quota_bytes, requested_by) values ($1, $2, $3, $4, $5, $6, $7)`,
      [data.volumeId, data.kind, v.node, v.pool, v.dataset, quota, context.userId],
    );
    await noteChange(context.userId, "company", `{who} asked to ${data.kind} volume ${v.name} (${v.node} ${v.dataset}, quota ${formatBytes(quota)}).`);
    return readJobs(sql);
  });

export async function assertOwner(userId: string) {
  const me = await shopAccessFor(userId);
  if (!me.isOwner) throw new Error("Only the owner can approve or reject volume jobs.");
}

/** Owner only. Approving lets the host agent pick the job up on its next poll. */
export const decideVolumeJob = createServerFn({ method: "POST" })
  .middleware([crokpitMiddleware])
  .inputValidator(z.object({ jobId: z.number().int().positive(), approve: z.boolean() }))
  .handler(async ({ context, data }): Promise<VolumeJob[]> => {
    await assertOwner(context.userId);
    const sql = await getSql();
    await ensureJobTable(sql);
    const next = data.approve ? "approved" : "rejected";
    const rows = await sql.query<{
      volume_id: number; kind: JobKind; node: string; pool: string; dataset: string; quota_bytes: string | number; snapshot: string; target_dataset: string; target_node: string; target_pool: string;
    }>(
      `update storage_volume_job set status = $2, decided_by = $3, decided_at = now()
        where id = $1 and status = 'requested'
        returning volume_id, kind, node, pool, dataset, quota_bytes, snapshot, target_dataset, target_node, target_pool`,
      [data.jobId, next, context.userId],
    );
    const j = rows[0];
    if (!j) throw new Error("That job is no longer waiting for approval.");
    if (data.approve) {
      const srcOk = datasetAllowed(j.node, j.pool, j.dataset);
      const restoreOk = j.kind !== "restore" || datasetAllowed(j.node, j.pool, j.target_dataset);
      const moveOk = j.kind !== "move" || datasetAllowed(j.target_node, j.target_pool, j.target_dataset);
      // replicate target is under tank/crok-replicas, not a live CROK parent
      const replOk = j.kind !== "replicate" || Boolean(j.target_dataset);
      if (!srcOk || !restoreOk || !moveOk || !replOk) {
        await sql.query(`update storage_volume_job set status = 'rejected', message = 'dataset outside the allowed parent' where id = $1`, [data.jobId]);
        throw new Error("That dataset is outside the allowed parent, so the job was rejected.");
      }
    }
    if (data.approve && j.kind === "create") {
      await sql.query(`update storage_volume set status = 'provisioning' where id = $1`, [j.volume_id]);
    }
    await noteChange(
      context.userId,
      "company",
      `{who} ${next} ${jobLabel(j.kind).toLowerCase()} of ${j.node} ${j.dataset} (quota ${formatBytes(Number(j.quota_bytes))}).`,
    );
    return readJobs(sql);
  });

/**
 * Agent poll: hand the approved jobs for this node to the agent and mark them running.
 * A job already running for over 15 minutes is handed out again (the agent's create/set are safe to repeat).
 */
export async function claimJobs(node: string): Promise<AgentJob[]> {
  const sql = await getSql();
  await ensureJobTable(sql);
  const rows = await sql.query<{
    id: number; volume_id: number; kind: JobKind; node: string; pool: string; dataset: string; quota_bytes: string | number; snapshot: string; target_dataset: string; target_node: string; target_pool: string;
  }>(
    `update storage_volume_job set status = 'running', claimed_at = now()
      where node = $1 and (status = 'approved' or (status = 'running' and claimed_at < now() - interval '15 minutes'))
      returning id, volume_id, kind, node, pool, dataset, quota_bytes, snapshot, target_dataset, target_node, target_pool`,
    [node],
  );
  const jobs: AgentJob[] = [];
  for (const r of rows) {
    const srcOk = datasetAllowed(r.node, r.pool, r.dataset);
    const restoreOk = r.kind !== "restore" || datasetAllowed(r.node, r.pool, r.target_dataset);
    const moveOk = r.kind !== "move" || datasetAllowed(r.target_node, r.target_pool, r.target_dataset);
    if (!srcOk || !restoreOk || !moveOk || (r.kind === "replicate" && !r.target_dataset)) {
      await sql.query(`update storage_volume_job set status = 'failed', finished_at = now(), message = 'dataset outside the allowed parent' where id = $1`, [r.id]);
      continue;
    }
    let prevSnapshot = "";
    if (r.kind === "replicate") {
      const pol = await sql.query<{ last_snapshot: string }>(
        `select last_snapshot from storage_volume_replication_policy where volume_id = $1`,
        [r.volume_id],
      );
      const last = pol[0]?.last_snapshot ?? "";
      if (last && last !== r.snapshot) prevSnapshot = last;
    }
    jobs.push({
      id: r.id, kind: r.kind, node: r.node, pool: r.pool, dataset: r.dataset,
      parent: parentFor(r.node, r.pool) ?? "", quotaBytes: Number(r.quota_bytes),
      snapshot: r.snapshot, target: r.target_dataset, targetNode: r.target_node, targetPool: r.target_pool,
      prevSnapshot,
    });
  }
  return jobs;
}

/** Agent result: finish the job, update the volume, write the audit line. */
export async function finishJob(node: string, r: AgentResult) {
  const sql = await getSql();
  await ensureJobTable(sql);
  const rows = await sql.query<{
    volume_id: number; kind: JobKind; pool: string; dataset: string; quota_bytes: string | number; snapshot: string; target_dataset: string; target_node: string; target_pool: string;
  }>(
    `update storage_volume_job set status = $3, finished_at = now(), message = $4
      where id = $1 and node = $2 and status = 'running'
      returning volume_id, kind, pool, dataset, quota_bytes, snapshot, target_dataset, target_node, target_pool`,
    [r.id, node, r.ok ? "done" : "failed", r.message],
  );
  const j = rows[0];
  if (!j) return { updated: false };
  if (j.kind === "restore" || j.kind === "snapshot") {
    if (r.ok && j.kind === "restore") {
      // The clone is a new, unmapped volume record. The source volume is untouched.
      const src = await sql.query<{ name: string; purpose: string }>(`select name, purpose from storage_volume where id = $1`, [j.volume_id]);
      const name = j.target_dataset.slice(j.target_dataset.lastIndexOf("/") + 1);
      await sql.query(
        `insert into storage_volume (name, node, pool, dataset, quota_bytes, purpose, status, used_bytes, avail_bytes, measured_at, created_by)
         values ($1, $2, $3, $4, $5, $6, 'ready', $7, $8, case when $7::bigint is null then null else now() end, $9)
         on conflict (name) do nothing`,
        [name, node, j.pool, j.target_dataset, r.quotaBytes ?? 0, src[0]?.purpose ?? "other", r.usedBytes, r.availBytes, AGENT_USER],
      );
    }
    const what = j.kind === "restore"
      ? `restore of ${node} ${j.dataset}@${j.snapshot} into ${j.target_dataset}`
      : `snapshot ${node} ${j.dataset}@${j.snapshot}`;
    await noteChange(AGENT_USER, "company", r.ok ? `Volume agent finished ${what}.` : `Volume agent failed ${what}: ${r.message || "no detail"}.`);
    return { updated: true };
  }
  if (j.kind === "replicate") {
    if (r.ok) {
      await sql.query(
        `insert into storage_volume_replication_policy (volume_id, enabled, last_snapshot, last_ok_at, last_error, updated_by, updated_at)
         values ($1, false, $2, now(), '', $3, now())
         on conflict (volume_id) do update set last_snapshot = $2, last_ok_at = now(), last_error = '', updated_at = now()`,
        [j.volume_id, j.snapshot, AGENT_USER],
      );
    } else {
      await sql.query(
        `insert into storage_volume_replication_policy (volume_id, enabled, last_error, updated_by, updated_at)
         values ($1, false, $2, $3, now())
         on conflict (volume_id) do update set last_error = $2, updated_at = now()`,
        [j.volume_id, r.message.slice(0, 500), AGENT_USER],
      );
    }
    const what = `replicate of ${node} ${j.dataset}@${j.snapshot} to ${j.target_node} ${j.target_dataset}`;
    await noteChange(AGENT_USER, "company", r.ok ? `Volume agent finished ${what}.` : `Volume agent failed ${what}: ${r.message || "no detail"}.`);
    return { updated: true };
  }
  if (j.kind === "move") {
    if (r.ok) {
      // Point the volume at the new location. The old dataset stays on disk (never destroyed).
      await sql.query(
        `update storage_volume set node = $2, pool = $3, dataset = $4,
           used_bytes = coalesce($5, used_bytes), avail_bytes = coalesce($6, avail_bytes),
           measured_at = case when $5::bigint is null then measured_at else now() end
         where id = $1 and status <> 'retired'`,
        [j.volume_id, j.target_node, j.target_pool, j.target_dataset, r.usedBytes, r.availBytes],
      );
      // Off-site copy only runs from Nashville; turn it off if the volume left node2.
      if (j.target_node !== "node2") {
        await sql.query(
          `update storage_volume_replication_policy set enabled = false, updated_at = now(), updated_by = $2 where volume_id = $1`,
          [j.volume_id, AGENT_USER],
        );
      }
    }
    const what = `move of ${node} ${j.dataset} to ${j.target_node} ${j.target_dataset}`;
    await noteChange(
      AGENT_USER,
      "company",
      r.ok
        ? `Volume agent finished ${what}. The old dataset ${node}:${j.dataset} was left on disk.`
        : `Volume agent failed ${what}: ${r.message || "no detail"}.`,
    );
    return { updated: true };
  }
  const before = await sql.query<{ status: string; name: string }>(`select status, name from storage_volume where id = $1`, [j.volume_id]);
  const status = volumeStatusAfter(j.kind, r.ok, before[0]?.status ?? "planned");
  if (r.ok) {
    await sql.query(
      `update storage_volume set status = $2, quota_bytes = $3,
         used_bytes = coalesce($4, used_bytes), avail_bytes = coalesce($5, avail_bytes),
         measured_at = case when $4::bigint is null then measured_at else now() end
       where id = $1`,
      [j.volume_id, status, r.quotaBytes ?? Number(j.quota_bytes), r.usedBytes, r.availBytes],
    );
  } else {
    await sql.query(`update storage_volume set status = $2 where id = $1`, [j.volume_id, status]);
  }
  const what = `${jobLabel(j.kind).toLowerCase()} of ${node} ${j.dataset}`;
  await noteChange(AGENT_USER, "company", r.ok ? `Volume agent finished ${what}.` : `Volume agent failed ${what}: ${r.message || "no detail"}.`);
  return { updated: true };
}

export function volumeAgentTokenConfigured() {
  return Boolean((process.env.VOLUME_AGENT_TOKEN ?? "").trim());
}
