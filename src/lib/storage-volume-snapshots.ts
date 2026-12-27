import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { assertStorageAdmin, shopAccessFor } from "@/lib/access";
import { noteChange } from "@/lib/changelog";
import { crokpitMiddleware } from "@/lib/crokpit";
import { getSql, type Sql } from "@/lib/db";
import { ensureJobTable, readJobs, type VolumeJob } from "@/lib/storage-volume-jobs";
import {
  OPEN_JOB_STATUSES,
  agentSnapshotKeeps,
  canEditSnapshotRetention,
  checkRestoreJob,
  checkSnapshotJob,
  datasetAllowed,
  manualSnapshotName,
  restoreTarget,
  shownSnapshotPolicy,
  validatePolicy,
  type PrunedSnapshot,
  type SnapshotPolicy,
  type SnapshotRow,
} from "@/lib/storage-volume-jobs-core";

/**
 * Module volumes, phase 4: per-volume snapshot policy, the snapshot list the host agent
 * reports, and owner-approved "take a snapshot now" / "restore from snapshot" jobs.
 * Restore clones into a new sibling dataset; nothing is rolled back or destroyed.
 * Every server function here is CROKPIT-only (owner session) and storage-admin checked.
 */

export type VolumeSnapshots = {
  volumeId: number;
  name: string;
  dataset: string;
  /** False until someone saves a policy. The form prefills 24 / 14 / 6, and the agent stays at 0/0/0. */
  saved: boolean;
  policy: SnapshotPolicy;
  snapshots: { name: string; createdAt: string; usedBytes: number | null }[];
  reportedAt: string | null;
};

type VolRow = { id: number; name: string; node: string; pool: string; dataset: string; status: string; quota_bytes: string | number; used_bytes: string | number | null };

async function volume(sql: Sql, id: number) {
  const rows = await sql.query<VolRow>(`select id, name, node, pool, dataset, status, quota_bytes, used_bytes from storage_volume where id = $1`, [id]);
  const v = rows[0];
  if (!v) throw new Error("That volume no longer exists.");
  return { ...v, forJob: { node: v.node, pool: v.pool, dataset: v.dataset, status: v.status, quotaBytes: Number(v.quota_bytes), usedBytes: v.used_bytes == null ? null : Number(v.used_bytes) } };
}

async function hasOpenJob(sql: Sql, volumeId: number) {
  const r = await sql.query<{ id: number }>(`select id from storage_volume_job where volume_id = $1 and status = any($2::text[]) limit 1`, [volumeId, OPEN_JOB_STATUSES]);
  return r.length > 0;
}

export async function readSnapshots(sql: Sql): Promise<VolumeSnapshots[]> {
  await ensureJobTable(sql);
  const vols = await sql.query<VolRow & { enabled: boolean | null; keep_hourly: number | null; keep_daily: number | null; keep_monthly: number | null }>(
    `select v.id, v.name, v.node, v.pool, v.dataset, v.status, v.quota_bytes, v.used_bytes, p.enabled, p.keep_hourly, p.keep_daily, p.keep_monthly
       from storage_volume v left join storage_volume_snapshot_policy p on p.volume_id = v.id
      where v.status in ('ready', 'adopted') order by v.name`,
  );
  const snaps = await sql.query<{ volume_id: number; name: string; created_at: string | Date; used_bytes: string | number | null; reported_at: string | Date }>(
    `select volume_id, name, created_at, used_bytes, reported_at from storage_volume_snapshot order by created_at desc`,
  );
  return vols
    .filter((v) => datasetAllowed(v.node, v.pool, v.dataset))
    .map((v) => {
      const mine = snaps.filter((s) => s.volume_id === v.id);
      return {
        volumeId: v.id,
        name: v.name,
        dataset: v.dataset,
        saved: v.enabled != null,
        policy: shownSnapshotPolicy({
          enabled: v.enabled,
          hourly: v.keep_hourly,
          daily: v.keep_daily,
          monthly: v.keep_monthly,
        }),
        snapshots: mine.map((s) => ({ name: s.name, createdAt: new Date(s.created_at).toISOString(), usedBytes: s.used_bytes == null ? null : Number(s.used_bytes) })),
        reportedAt: mine[0] ? new Date(mine[0].reported_at).toISOString() : null,
      };
    });
}

export const listVolumeSnapshots = createServerFn({ method: "GET" })
  .middleware([crokpitMiddleware])
  .handler(async ({ context }): Promise<VolumeSnapshots[]> => {
    await assertStorageAdmin(context.userId);
    return readSnapshots(await getSql());
  });

/** A policy makes the agent take snapshots on schedule and prune old AUTOMATIC ones beyond the keep counts. */
export const saveSnapshotPolicy = createServerFn({ method: "POST" })
  .middleware([crokpitMiddleware])
  .inputValidator(z.object({ volumeId: z.number().int().positive(), enabled: z.boolean(), hourly: z.number(), daily: z.number(), monthly: z.number() }))
  .handler(async ({ context, data }): Promise<VolumeSnapshots[]> => {
    const me = await shopAccessFor(context.userId);
    if (!canEditSnapshotRetention(me)) throw new Error("Only an Owner, Admin, or IT Admin can change how many snapshots to keep.");
    const sql = await getSql();
    await ensureJobTable(sql);
    const v = await volume(sql, data.volumeId);
    if (!datasetAllowed(v.node, v.pool, v.dataset)) throw new Error("Only volumes under a CROK parent dataset get a snapshot policy.");
    const p = validatePolicy(data);
    await sql.query(
      `insert into storage_volume_snapshot_policy (volume_id, enabled, keep_hourly, keep_daily, keep_monthly, updated_by, updated_at)
       values ($1, $2, $3, $4, $5, $6, now())
       on conflict (volume_id) do update set enabled = $2, keep_hourly = $3, keep_daily = $4, keep_monthly = $5, updated_by = $6, updated_at = now()`,
      [v.id, p.enabled, p.hourly, p.daily, p.monthly, context.userId],
    );
    await noteChange(
      context.userId,
      "company",
      `{who} set snapshots for volume ${v.name} to keep hourly ${p.hourly}, daily ${p.daily}, monthly ${p.monthly}${p.enabled ? "" : ", and turned scheduled snapshots off"}.`,
    );
    return readSnapshots(sql);
  });

/** Queue "snapshot now" or "restore from snapshot". Both wait for the owner's approval like any volume job. */
export const requestSnapshotJob = createServerFn({ method: "POST" })
  .middleware([crokpitMiddleware])
  .inputValidator(z.object({ volumeId: z.number().int().positive(), kind: z.enum(["snapshot", "restore"]), snapshot: z.string().max(80).default("") }))
  .handler(async ({ context, data }): Promise<VolumeJob[]> => {
    await assertStorageAdmin(context.userId);
    const sql = await getSql();
    await ensureJobTable(sql);
    const v = await volume(sql, data.volumeId);
    const open = await hasOpenJob(sql, v.id);
    const now = new Date();
    let snapshot = "";
    let target = "";
    if (data.kind === "snapshot") {
      checkSnapshotJob(v.forJob, open);
      snapshot = manualSnapshotName(now);
    } else {
      const known = await sql.query<{ name: string }>(`select name from storage_volume_snapshot where volume_id = $1 and name = $2`, [v.id, data.snapshot]);
      checkRestoreJob(v.forJob, data.snapshot, known.length > 0, open);
      snapshot = data.snapshot;
      target = restoreTarget(v.node, v.pool, v.dataset, now);
      const clash = await sql.query<{ id: number }>(`select id from storage_volume where dataset = $1 or name = $2`, [target, target.slice(target.lastIndexOf("/") + 1)]);
      if (clash.length) throw new Error("A restore into that name already exists. Try again in a minute.");
    }
    await sql.query(
      `insert into storage_volume_job (volume_id, kind, node, pool, dataset, quota_bytes, requested_by, snapshot, target_dataset)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [v.id, data.kind, v.node, v.pool, v.dataset, Number(v.quota_bytes), context.userId, snapshot, target],
    );
    await noteChange(
      context.userId,
      "company",
      data.kind === "snapshot"
        ? `{who} asked for a snapshot of volume ${v.name} (${v.node} ${v.dataset}).`
        : `{who} asked to restore volume ${v.name} from snapshot ${snapshot} into a new copy ${target}.`,
    );
    return readJobs(sql);
  });

/**
 * Agent poll: every ready CROK volume on this node with its snapshot keep counts.
 * A saved policy that is on is what pruning uses. An unset volume, and a policy turned off,
 * is 0/0/0 so the agent reports snapshots and does not take or prune automatic ones.
 */
export async function policiesForNode(node: string) {
  const sql = await getSql();
  await ensureJobTable(sql);
  const rows = await sql.query<{
    node: string;
    pool: string;
    dataset: string;
    enabled: boolean | null;
    keep_hourly: number | null;
    keep_daily: number | null;
    keep_monthly: number | null;
  }>(
    `select v.node, v.pool, v.dataset, p.enabled, p.keep_hourly, p.keep_daily, p.keep_monthly
       from storage_volume v left join storage_volume_snapshot_policy p on p.volume_id = v.id
      where v.node = $1 and v.status in ('ready', 'adopted')`,
    [node],
  );
  return rows
    .filter((r) => datasetAllowed(r.node, r.pool, r.dataset))
    .map((r) => ({
      dataset: r.dataset,
      ...agentSnapshotKeeps({
        enabled: r.enabled,
        hourly: r.keep_hourly,
        daily: r.keep_daily,
        monthly: r.keep_monthly,
      }),
    }));
}

/** Agent report: replace the stored snapshot list for each reported CROK volume on this node. */
export async function saveSnapshotReport(node: string, rows: SnapshotRow[], pruned: PrunedSnapshot[] = []) {
  const sql = await getSql();
  await ensureJobTable(sql);
  const vols = await sql.query<{ id: number; pool: string; dataset: string }>(
    `select id, pool, dataset from storage_volume where node = $1 and status in ('ready', 'adopted')`,
    [node],
  );
  const byDataset = new Map(vols.filter((v) => datasetAllowed(node, v.pool, v.dataset)).map((v) => [v.dataset, v.id]));
  const reported = new Set<number>();
  let saved = 0;
  for (const ds of new Set(rows.map((r) => r.dataset))) {
    const id = byDataset.get(ds);
    if (id) reported.add(id);
  }
  for (const id of reported) await sql.query(`delete from storage_volume_snapshot where volume_id = $1`, [id]);
  for (const r of rows) {
    const id = byDataset.get(r.dataset);
    if (!id) continue;
    await sql.query(
      `insert into storage_volume_snapshot (volume_id, name, created_at, used_bytes, reported_at) values ($1, $2, $3, $4, now())
       on conflict (volume_id, name) do update set created_at = $3, used_bytes = $4, reported_at = now()`,
      [id, r.name, r.createdAt, r.usedBytes],
    );
    saved++;
  }
  // Log what the agent pruned (old automatic snapshots only) in the CROKPIT change log.
  const byVol = new Map<string, string[]>();
  for (const p of pruned) {
    if (!byDataset.has(p.dataset)) continue;
    byVol.set(p.dataset, [...(byVol.get(p.dataset) ?? []), p.name]);
  }
  for (const [ds, list] of byVol) {
    await noteChange("volume-agent", "company", `Volume agent pruned ${list.length} old automatic snapshot${list.length === 1 ? "" : "s"} of ${node} ${ds}: ${list.join(", ")}.`);
  }
  return { saved, pruned: [...byVol.values()].reduce((n, l) => n + l.length, 0) };
}
