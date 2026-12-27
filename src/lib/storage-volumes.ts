import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { assertStorageAdmin } from "@/lib/access";
import { authMiddleware } from "@/lib/auth/middleware";
import { noteChange } from "@/lib/changelog";
import { crokpitMiddleware } from "@/lib/crokpit";
import { getSql, type Sql } from "@/lib/db";
import { assertVolumeAssignable } from "@/lib/module-files";
import { MODULE_REGISTRY, normalizeModuleId } from "@/lib/modules";
import { VOLUME_NODES, VOLUME_POOL_IDS, VOLUME_PURPOSES, mappingConflicts, poolsForNode, suggestedMount, validateVolume } from "@/lib/storage-volumes-core";
import { datasetAllowed, hostedTenant, parentFor } from "@/lib/storage-volume-jobs-core";
import { datasetFitsInstall, prefixRefusal, readVolumeEnvironment, type VolumeEnvironment } from "@/lib/volume-environment";

export type StorageVolume = {
  id: number;
  name: string;
  node: string;
  pool: string;
  dataset: string;
  quotaBytes: number;
  mountPath: string;
  purpose: string;
  status: string;
  usedBytes: number | null;
  availBytes: number | null;
  measuredAt: string | null;
  moduleId: string | null;
  /** Server-computed (phase 7): directly under this deployment's parent (on-prem <pool>/crok or hosted <pool>/tenants/<slug>). */
  underParent: boolean;
  /** Server-computed: other parents this volume may move to. */
  moveTo: { node: string; pool: string; parent: string; label: string }[];
};

/** Destination choices for a move (every parent except the volume's current one). Server side: honours hosted mode. */
export function moveChoices(node: string, pool: string) {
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

/** Same shape as migrations/0048_storage_volumes.sql, for PGLite and screens that load first. */
export async function ensureVolumeTables(sql: Sql) {
}

type Row = {
  id: number; name: string; node: string; pool: string; dataset: string; quota_bytes: string | number;
  mount_path: string; purpose: string; status: string; used_bytes: string | number | null;
  avail_bytes: string | number | null; measured_at: string | Date | null; module_id: string | null;
};

const num = (v: string | number | null) => (v == null ? null : Number(v));

export async function readVolumes(sql: Sql): Promise<StorageVolume[]> {
  await ensureVolumeTables(sql);
  const rows = await sql.query<Row>(
    `select v.id, v.name, v.node, v.pool, v.dataset, v.quota_bytes, v.mount_path, v.purpose, v.status,
            v.used_bytes, v.avail_bytes, v.measured_at, m.module_id
       from storage_volume v left join company_module_volume m on m.volume_id = v.id
      where v.status <> 'retired'
      order by v.name`,
  );
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    node: r.node,
    pool: r.pool,
    dataset: r.dataset,
    quotaBytes: Number(r.quota_bytes),
    mountPath: r.mount_path,
    purpose: r.purpose,
    status: r.status,
    usedBytes: num(r.used_bytes),
    availBytes: num(r.avail_bytes),
    measuredAt: r.measured_at ? new Date(r.measured_at).toISOString() : null,
    moduleId: r.module_id,
    underParent: datasetAllowed(r.node, r.pool, r.dataset),
    moveTo: datasetAllowed(r.node, r.pool, r.dataset) ? moveChoices(r.node, r.pool) : [],
  }));
}

export const listVolumes = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async (): Promise<StorageVolume[]> => readVolumes(await getSql()));

/** This install's file-dataset prefix. No secrets. */
export const volumeEnvironment = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async (): Promise<VolumeEnvironment> => readVolumeEnvironment());

/** Record a volume. Phase 1 never calls a host: status is 'planned' (to create later) or 'adopted' (exists already). */
export const addVolume = createServerFn({ method: "POST" })
  .middleware([crokpitMiddleware])
  .inputValidator(
    z.object({
      name: z.string().max(60),
      node: z.string().max(10),
      pool: z.enum(VOLUME_POOL_IDS as [string, ...string[]]),
      dataset: z.string().max(200),
      mountPath: z.string().max(200),
      quotaGb: z.number(),
      purpose: z.enum(VOLUME_PURPOSES),
      mode: z.enum(["planned", "adopted"]),
    }),
  )
  .handler(async ({ context, data }): Promise<StorageVolume[]> => {
    await assertStorageAdmin(context.userId);
    const env = readVolumeEnvironment();
    if (!env.ok) throw new Error(env.detail);
    const v = validateVolume({
      ...data,
      dataset: data.dataset.trim() || `${env.prefix}/${data.name.trim().toLowerCase()}`,
    });
    if (!datasetFitsInstall(v.dataset, env)) throw new Error(prefixRefusal(v.dataset, env));
    // Phase 7, hosted: node/pool/dataset are hidden in the UI; every volume is a child of the company parent.
    if (hostedTenant()) {
      const parent = parentFor(v.node, v.pool);
      if (!parent) throw new Error("That pool isn't available for this company.");
      v.dataset = `${parent}/${v.name}`;
      if (!data.mountPath.trim()) v.mountPath = suggestedMount(v.name);
      if (!datasetAllowed(v.node, v.pool, v.dataset)) throw new Error("Name: 3–48 lowercase letters, numbers or dashes, like jobs-files.");
    }
    const sql = await getSql();
    await ensureVolumeTables(sql);
    const clash = await sql.query<{ name: string }>(
      `select name from storage_volume where (name = $1 or (node = $2 and dataset = $3)) and status <> 'retired'`,
      [v.name, v.node, v.dataset],
    );
    if (clash.length) throw new Error(`A volume named ${v.name} or using ${v.dataset} already exists.`);
    await sql.query(
      `insert into storage_volume (name, node, pool, dataset, quota_bytes, mount_path, purpose, status, created_by)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [v.name, v.node, v.pool, v.dataset, v.quotaBytes, v.mountPath, v.purpose, v.status, context.userId],
    );
    const verb = v.status === "adopted" ? "adopted existing volume" : "planned volume";
    await noteChange(context.userId, "company", `{who} ${verb} ${v.name} (${v.node} ${v.dataset}).`);
    return readVolumes(sql);
  });

/**
 * Map volumes to modules from CROKPIT > Company Modules. Owner/admin only, audited.
 * A volume belongs to exactly one module; a module can hold many. Status is never touched here.
 */
export const setModuleVolumes = createServerFn({ method: "POST" })
  .middleware([crokpitMiddleware])
  .inputValidator(
    z.object({
      modules: z.array(z.object({ id: z.string().max(40), volumeIds: z.array(z.number().int().positive()).max(50) })).max(100),
    }),
  )
  .handler(async ({ context, data }): Promise<StorageVolume[]> => {
    await assertStorageAdmin(context.userId);
    const sql = await getSql();
    await ensureVolumeTables(sql);
    const known = new Set(MODULE_REGISTRY.map((m) => m.id));
    const requested = data.modules.map((m) => ({ moduleId: normalizeModuleId(m.id), volumeIds: [...new Set(m.volumeIds)] }));
    for (const r of requested) {
      if (!known.has(r.moduleId)) throw new Error(`Unknown module ${r.moduleId}.`);
      if (r.volumeIds.length) assertVolumeAssignable(r.moduleId);
    }
    const allIds = requested.flatMap((r) => r.volumeIds);
    if (allIds.length) {
      const env = readVolumeEnvironment();
      if (!env.ok) throw new Error(env.detail);
      const live = await sql.query<{ id: number; dataset: string }>(
        `select id, dataset from storage_volume where id = any($1::int[]) and status <> 'retired'`,
        [allIds],
      );
      if (live.length !== new Set(allIds).size) throw new Error("A picked volume no longer exists. Refresh and try again.");
      const wrong = live.find((row) => !datasetFitsInstall(row.dataset, env));
      if (wrong) throw new Error(prefixRefusal(wrong.dataset, env));
    }
    const stored = await sql.query<{ module_id: string; volume_id: number }>(`select module_id, volume_id from company_module_volume`);
    const prev = new Map(stored.map((m) => [m.volume_id, normalizeModuleId(m.module_id)]));
    if (mappingConflicts(requested, prev).length) throw new Error("A volume can belong to only one module.");
    const label = (id: string) => MODULE_REGISTRY.find((m) => m.id === id)?.label ?? id;
    const names = new Map((await readVolumes(sql)).map((v) => [v.id, v.name]));
    for (const r of requested) {
      const removed = stored.filter((s) => normalizeModuleId(s.module_id) === r.moduleId && !r.volumeIds.includes(s.volume_id));
      for (const s of removed) {
        await sql.query(`delete from company_module_volume where volume_id = $1`, [s.volume_id]);
        await noteChange(context.userId, "company", `{who} unmapped volume ${names.get(s.volume_id) ?? `#${s.volume_id}`} from ${label(r.moduleId)}.`);
      }
      for (const vid of r.volumeIds) {
        if (prev.get(vid) === r.moduleId) continue;
        await sql.query(`delete from company_module_volume where volume_id = $1`, [vid]);
        await sql.query(`insert into company_module_volume (module_id, volume_id) values ($1, $2)`, [r.moduleId, vid]);
        await noteChange(context.userId, "company", `{who} mapped volume ${names.get(vid) ?? `#${vid}`} to ${label(r.moduleId)}.`);
      }
    }
    return readVolumes(sql);
  });
