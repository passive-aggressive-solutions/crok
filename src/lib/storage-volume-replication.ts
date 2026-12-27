import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { assertStorageAdmin } from "@/lib/access";
import { noteChange } from "@/lib/changelog";
import { crokpitMiddleware } from "@/lib/crokpit";
import { getSql, type Sql } from "@/lib/db";
import { reservedOn, tenantQuotaFor } from "@/lib/storage-tenant";
import { ensureJobTable, readJobs, type VolumeJob } from "@/lib/storage-volume-jobs";
import {
  OPEN_JOB_STATUSES,
  REPLICA_NODE,
  REPLICA_POOL,
  checkMoveJob,
  checkTenantRoom,
  hostedTenant,
  checkReplicateJob,
  datasetAllowed,
  parentFor,
  replicaTarget,
  replicateSnapshotName,
  moveSnapshotName,
  replicationDue,
  type ReplicationReportRow,
} from "@/lib/storage-volume-jobs-core";
import { VOLUME_NODES, poolsForNode } from "@/lib/storage-volumes-core";

/**
 * Module volumes, phase 5: per-volume nightly off-site replication (node2 → node1) and
 * owner-approved "replicate now" / "move" jobs. Move updates the volume row to the new
 * location; the old dataset is left on disk. Replicate never touches the live volume.
 */

export type VolumeReplication = {
  volumeId: number;
  name: string;
  node: string;
  pool: string;
  dataset: string;
  enabled: boolean;
  lastSnapshot: string;
  lastOkAt: string | null;
  lastError: string;
  replicaDataset: string;
};

type VolRow = {
  id: number;
  name: string;
  node: string;
  pool: string;
  dataset: string;
  status: string;
  quota_bytes: string | number;
  used_bytes: string | number | null;
};

async function volume(sql: Sql, id: number) {
  const rows = await sql.query<VolRow>(
    `select id, name, node, pool, dataset, status, quota_bytes, used_bytes from storage_volume where id = $1`,
    [id],
  );
  const v = rows[0];
  if (!v) throw new Error("That volume no longer exists.");
  return {
    ...v,
    forJob: {
      node: v.node,
      pool: v.pool,
      dataset: v.dataset,
      status: v.status,
      quotaBytes: Number(v.quota_bytes),
      usedBytes: v.used_bytes == null ? null : Number(v.used_bytes),
    },
  };
}

async function hasOpenJob(sql: Sql, volumeId: number) {
  const r = await sql.query<{ id: number }>(
    `select id from storage_volume_job where volume_id = $1 and status = any($2::text[]) limit 1`,
    [volumeId, OPEN_JOB_STATUSES],
  );
  return r.length > 0;
}

export async function readReplication(sql: Sql): Promise<VolumeReplication[]> {
  await ensureJobTable(sql);
  const vols = await sql.query<
    VolRow & { enabled: boolean | null; last_snapshot: string | null; last_ok_at: string | Date | null; last_error: string | null }
  >(
    `select v.id, v.name, v.node, v.pool, v.dataset, v.status, v.quota_bytes, v.used_bytes,
            p.enabled, p.last_snapshot, p.last_ok_at, p.last_error
       from storage_volume v left join storage_volume_replication_policy p on p.volume_id = v.id
      where v.status in ('ready', 'adopted') and v.node = 'node2'
      order by v.name`,
  );
  return vols
    .filter((v) => datasetAllowed(v.node, v.pool, v.dataset))
    .map((v) => ({
      volumeId: v.id,
      name: v.name,
      node: v.node,
      pool: v.pool,
      dataset: v.dataset,
      enabled: Boolean(v.enabled),
      lastSnapshot: v.last_snapshot ?? "",
      lastOkAt: v.last_ok_at ? new Date(v.last_ok_at).toISOString() : null,
      lastError: v.last_error ?? "",
      replicaDataset: replicaTarget(v.dataset, v.node, v.pool),
    }));
}

export const listVolumeReplication = createServerFn({ method: "GET" })
  .middleware([crokpitMiddleware])
  .handler(async ({ context }): Promise<VolumeReplication[]> => {
    await assertStorageAdmin(context.userId);
    return readReplication(await getSql());
  });

/** Turn nightly off-site copy on or off for a Nashville volume. */
export const saveReplicationPolicy = createServerFn({ method: "POST" })
  .middleware([crokpitMiddleware])
  .inputValidator(z.object({ volumeId: z.number().int().positive(), enabled: z.boolean() }))
  .handler(async ({ context, data }): Promise<VolumeReplication[]> => {
    await assertStorageAdmin(context.userId);
    const sql = await getSql();
    await ensureJobTable(sql);
    const v = await volume(sql, data.volumeId);
    checkReplicateJob(v.forJob, false); // may throw if not on node2 / not under parent; ignore open-job for policy
    await sql.query(
      `insert into storage_volume_replication_policy (volume_id, enabled, updated_by, updated_at)
       values ($1, $2, $3, now())
       on conflict (volume_id) do update set enabled = $2, updated_by = $3, updated_at = now()`,
      [v.id, data.enabled, context.userId],
    );
    await noteChange(
      context.userId,
      "company",
      `{who} turned nightly off-site copy for volume ${v.name} ${data.enabled ? "on" : "off"} (to ${replicaTarget(v.dataset, v.node, v.pool)}).`,
    );
    return readReplication(sql);
  });

/** Queue "replicate now" or "move". Both wait for the owner's approval. */
export const requestReplicationJob = createServerFn({ method: "POST" })
  .middleware([crokpitMiddleware])
  .inputValidator(
    z.object({
      volumeId: z.number().int().positive(),
      kind: z.enum(["replicate", "move"]),
      targetNode: z.string().max(16).default(""),
      targetPool: z.string().max(16).default(""),
    }),
  )
  .handler(async ({ context, data }): Promise<VolumeJob[]> => {
    await assertStorageAdmin(context.userId);
    const sql = await getSql();
    await ensureJobTable(sql);
    const v = await volume(sql, data.volumeId);
    const open = await hasOpenJob(sql, v.id);
    const now = new Date();
    let snapshot = "";
    let target = "";
    let targetNode = "";
    let targetPool = "";
    if (data.kind === "replicate") {
      checkReplicateJob(v.forJob, open);
      snapshot = replicateSnapshotName(now);
      target = replicaTarget(v.dataset, v.node, v.pool);
      targetNode = REPLICA_NODE;
      targetPool = REPLICA_POOL;
    } else {
      if (!VOLUME_NODES.some((n) => n.id === data.targetNode)) throw new Error("Pick a destination node.");
      if (!poolsForNode(data.targetNode).some((p) => p.id === data.targetPool)) throw new Error("Pick a destination pool on that node.");
      target = checkMoveJob(v.forJob, data.targetNode, data.targetPool, open);
      // Phase 7, hosted: the volume must fit in the company quota on the destination pool.
      const tenant = hostedTenant();
      if (tenant) {
        checkTenantRoom(
          await tenantQuotaFor(sql, tenant, data.targetNode, data.targetPool),
          await reservedOn(sql, data.targetNode, data.targetPool, v.id),
          Number(v.quota_bytes),
        );
      }
      targetNode = data.targetNode;
      targetPool = data.targetPool;
      // Clash with an existing live volume at the destination.
      const clash = await sql.query<{ id: number }>(
        `select id from storage_volume where status <> 'retired' and ((node = $1 and dataset = $2) or name = $3)`,
        [targetNode, target, target.slice(target.lastIndexOf("/") + 1)],
      );
      // Same volume's current name is fine (we're updating that row); other rows are not.
      if (clash.some((c) => c.id !== v.id)) throw new Error("Another volume already uses that destination name or dataset.");
      snapshot = moveSnapshotName(now);
    }
    await sql.query(
      `insert into storage_volume_job
         (volume_id, kind, node, pool, dataset, quota_bytes, requested_by, snapshot, target_dataset, target_node, target_pool)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
      [v.id, data.kind, v.node, v.pool, v.dataset, Number(v.quota_bytes), context.userId, snapshot, target, targetNode, targetPool],
    );
    await noteChange(
      context.userId,
      "company",
      data.kind === "replicate"
        ? `{who} asked to replicate volume ${v.name} (${v.node} ${v.dataset}) to ${targetNode} ${target}.`
        : `{who} asked to move volume ${v.name} from ${v.node} ${v.dataset} to ${targetNode} ${target}.`,
    );
    return readJobs(sql);
  });

/**
 * Agent poll: Nashville volumes with nightly copy on, including last snap and whether due.
 * The agent only runs these on node2.
 */
export async function replicasForNode(node: string) {
  if (node !== "node2") return [];
  const sql = await getSql();
  await ensureJobTable(sql);
  const rows = await sql.query<{
    id: number;
    node: string;
    pool: string;
    dataset: string;
    quota_bytes: string | number;
    last_snapshot: string;
    last_ok_at: string | Date | null;
    last_error: string;
    updated_at: string | Date;
  }>(
    `select v.id, v.node, v.pool, v.dataset, v.quota_bytes, p.last_snapshot, p.last_ok_at, p.last_error, p.updated_at
       from storage_volume v
       join storage_volume_replication_policy p on p.volume_id = v.id
      where p.enabled and v.node = 'node2' and v.status in ('ready', 'adopted')`,
  );
  const now = Date.now();
  return rows
    .filter((r) => {
      if (!datasetAllowed(r.node, r.pool, r.dataset)) return false;
      if (!replicationDue(r.last_ok_at ? new Date(r.last_ok_at).toISOString() : null, now)) return false;
      // After a failure, wait an hour before trying again (agent polls every minute).
      if (r.last_error) {
        const u = Date.parse(String(r.updated_at));
        if (Number.isFinite(u) && now - u < 60 * 60 * 1000) return false;
      }
      return true;
    })
    .map((r) => ({
      volumeId: r.id,
      dataset: r.dataset,
      pool: r.pool,
      quotaBytes: Number(r.quota_bytes),
      prevSnapshot: r.last_snapshot || "",
      target: replicaTarget(r.dataset, r.node, r.pool),
      targetNode: REPLICA_NODE,
      targetPool: REPLICA_POOL,
      parent: parentFor(r.node, r.pool) ?? "",
    }));
}

/** Agent report: update last_snapshot / last_error for scheduled replications. */
export async function saveReplicationReport(node: string, rows: ReplicationReportRow[]) {
  if (node !== "node2" || rows.length === 0) return { saved: 0 };
  const sql = await getSql();
  await ensureJobTable(sql);
  const vols = await sql.query<{ id: number; pool: string; dataset: string }>(
    `select id, pool, dataset from storage_volume where node = $1 and status in ('ready', 'adopted')`,
    [node],
  );
  const byDataset = new Map(vols.filter((v) => datasetAllowed(node, v.pool, v.dataset)).map((v) => [v.dataset, v.id]));
  let saved = 0;
  for (const r of rows) {
    const id = byDataset.get(r.dataset);
    if (!id) continue;
    if (r.ok) {
      await sql.query(
        `insert into storage_volume_replication_policy (volume_id, enabled, last_snapshot, last_ok_at, last_error, updated_by, updated_at)
         values ($1, true, $2, now(), '', 'volume-agent', now())
         on conflict (volume_id) do update set last_snapshot = $2, last_ok_at = now(), last_error = '', updated_at = now()`,
        [id, r.snapshot],
      );
      await noteChange(
        "volume-agent",
        "company",
        `Volume agent finished nightly replicate of ${node} ${r.dataset}@${r.snapshot} to ${REPLICA_NODE} ${replicaTarget(r.dataset, node, vols.find((v) => v.id === id)!.pool)}.`,
      );
    } else {
      await sql.query(
        `insert into storage_volume_replication_policy (volume_id, enabled, last_error, updated_by, updated_at)
         values ($1, true, $2, 'volume-agent', now())
         on conflict (volume_id) do update set last_error = $2, updated_at = now()`,
        [id, r.message.slice(0, 500)],
      );
      await noteChange(
        "volume-agent",
        "company",
        `Volume agent failed nightly replicate of ${node} ${r.dataset}: ${r.message || "no detail"}.`,
      );
    }
    saved++;
  }
  return { saved };
}

/** Destination choices for the move UI (every CROK parent except the volume's current one). */
export function moveDestinations(node: string, pool: string) {
  const out: { node: string; pool: string; parent: string; label: string }[] = [];
  for (const n of VOLUME_NODES) {
    for (const p of poolsForNode(n.id)) {
      if (n.id === node && p.id === pool) continue;
      const parent = parentFor(n.id, p.id);
      if (!parent) continue;
      out.push({ node: n.id, pool: p.id, parent, label: `${n.label} · ${p.label}` });
    }
  }
  return out;
}

