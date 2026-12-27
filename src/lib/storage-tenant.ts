import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { assertStorageAdmin, shopAccessFor } from "@/lib/access";
import { noteChange } from "@/lib/changelog";
import { crokpitMiddleware } from "@/lib/crokpit";
import { getSql, type Sql } from "@/lib/db";
import { ensureVolumeTables } from "@/lib/storage-volumes";
import {
  allParentLabels,
  checkTenantRequest,
  hostedTenant,
  tenantParentFor,
  tenantPools,
  type TenantResult,
} from "@/lib/storage-volume-jobs-core";
import { formatBytes, gbToBytes, poolLabel } from "@/lib/storage-volumes-core";

/**
 * Module volumes, phase 7: hosted mode. Each hosted company has one parent dataset per pool,
 * <pool>/tenants/<slug>, and its ZFS quota is the company quota. A storage admin or the owner
 * asks for a quota; only the owner approves; the host agent (CROK_TENANT=<slug>) runs
 * `zfs create -o quota=` or `zfs set quota=` on exactly that dataset. Nothing is ever deleted.
 */
const AGENT_USER = "volume-agent";

export type TenantParent = {
  node: string;
  pool: string;
  label: string;
  dataset: string;
  quotaBytes: number | null;
  status: string;
  wantQuotaBytes: number | null;
  jobStatus: string;
  message: string;
  usedBytes: number | null;
  availBytes: number | null;
  /** Sum of quotas of this company's live volumes on this pool. */
  reservedBytes: number;
};

export type StorageTenantInfo = { hosted: boolean; tenant: string | null; parentLabels: string[]; parents: TenantParent[] };

/** Same shape as migrations/0061_storage_tenant_parent.sql, for PGLite and first loads. */
export async function ensureTenantTable(sql: Sql) {
  await ensureVolumeTables(sql);
}

type Row = {
  node: string; pool: string; tenant: string; dataset: string; quota_bytes: string | number | null; status: string;
  want_quota_bytes: string | number | null; job_status: string; message: string;
  used_bytes: string | number | null; avail_bytes: string | number | null;
};
const num = (v: string | number | null) => (v == null ? null : Number(v));

/** Quota reserved by live volumes under the company parent on node + pool (optionally excluding one volume). */
export async function reservedOn(sql: Sql, node: string, pool: string, exceptVolumeId = 0): Promise<number> {
  const rows = await sql.query<{ total: string | number | null }>(
    `select coalesce(sum(quota_bytes), 0) as total from storage_volume
      where node = $1 and pool = $2 and status in ('ready', 'adopted', 'provisioning') and id <> $3`,
    [node, pool, exceptVolumeId],
  );
  return Number(rows[0]?.total ?? 0);
}

/** The applied company quota on node + pool for this tenant, or null when the parent isn't ready. */
export async function tenantQuotaFor(sql: Sql, tenant: string, node: string, pool: string): Promise<number | null> {
  await ensureTenantTable(sql);
  const rows = await sql.query<{ quota_bytes: string | number | null; status: string }>(
    `select quota_bytes, status from storage_tenant_parent where node = $1 and pool = $2 and tenant = $3`,
    [node, pool, tenant],
  );
  const r = rows[0];
  return r && r.status === "ready" ? num(r.quota_bytes) : null;
}

export async function readTenantInfo(sql: Sql): Promise<StorageTenantInfo> {
  const tenant = hostedTenant();
  if (!tenant) return { hosted: false, tenant: null, parentLabels: allParentLabels(null), parents: [] };
  await ensureTenantTable(sql);
  const rows = await sql.query<Row>(`select * from storage_tenant_parent where tenant = $1`, [tenant]);
  const parents: TenantParent[] = [];
  for (const p of tenantPools()) {
    const r = rows.find((x) => x.node === p.node && x.pool === p.pool);
    parents.push({
      node: p.node,
      pool: p.pool,
      label: poolLabel(p.node, p.pool),
      dataset: tenantParentFor(p.node, p.pool, tenant) ?? "",
      quotaBytes: r ? num(r.quota_bytes) : null,
      status: r?.status ?? "planned",
      wantQuotaBytes: r ? num(r.want_quota_bytes) : null,
      jobStatus: r?.job_status ?? "",
      message: r?.message ?? "",
      usedBytes: r ? num(r.used_bytes) : null,
      availBytes: r ? num(r.avail_bytes) : null,
      reservedBytes: await reservedOn(sql, p.node, p.pool),
    });
  }
  return { hosted: true, tenant, parentLabels: allParentLabels(tenant), parents };
}

export const getStorageTenant = createServerFn({ method: "GET" })
  .middleware([crokpitMiddleware])
  .handler(async (): Promise<StorageTenantInfo> => readTenantInfo(await getSql()));

/** Storage admin or owner asks to create the company parent or change its quota. Nothing runs until the owner approves. */
export const requestTenantQuota = createServerFn({ method: "POST" })
  .middleware([crokpitMiddleware])
  .inputValidator(z.object({ node: z.string().max(10), pool: z.string().max(16), quotaGb: z.number() }))
  .handler(async ({ context, data }): Promise<StorageTenantInfo> => {
    await assertStorageAdmin(context.userId);
    const tenant = hostedTenant();
    const sql = await getSql();
    await ensureTenantTable(sql);
    const rows = await sql.query<Row>(`select * from storage_tenant_parent where node = $1 and pool = $2`, [data.node, data.pool]);
    const r = rows[0];
    if (r && tenant && r.tenant !== tenant) throw new Error("This pool is recorded for a different company. Ask CROK support.");
    const req = checkTenantRequest(tenant, data.node, data.pool, gbToBytes(data.quotaGb), {
      reserved: await reservedOn(sql, data.node, data.pool),
      usedBytes: r ? num(r.used_bytes) : null,
      current: r && r.status === "ready" ? num(r.quota_bytes) : null,
      hasOpenJob: Boolean(r && ["requested", "approved", "running"].includes(r.job_status)),
    });
    await sql.query(
      `insert into storage_tenant_parent (node, pool, tenant, dataset, want_quota_bytes, job_status, requested_by, requested_at, message)
       values ($1, $2, $3, $4, $5, 'requested', $6, now(), '')
       on conflict (node, pool) do update set want_quota_bytes = $5, job_status = 'requested', requested_by = $6,
         requested_at = now(), decided_by = '', decided_at = null, claimed_at = null, finished_at = null, message = ''`,
      [req.node, req.pool, tenant, req.dataset, req.quotaBytes, context.userId],
    );
    await noteChange(context.userId, "company", `{who} asked to set the company storage quota on ${req.node} ${req.dataset} to ${formatBytes(req.quotaBytes)}.`);
    return readTenantInfo(sql);
  });

/** Owner only. Approving lets the host agent pick the change up on its next poll. */
export const decideTenantQuota = createServerFn({ method: "POST" })
  .middleware([crokpitMiddleware])
  .inputValidator(z.object({ node: z.string().max(10), pool: z.string().max(16), approve: z.boolean() }))
  .handler(async ({ context, data }): Promise<StorageTenantInfo> => {
    const me = await shopAccessFor(context.userId);
    if (!me.isOwner) throw new Error("Only the owner can approve or reject company quota changes.");
    const tenant = hostedTenant();
    if (!tenant) throw new Error("Company storage quotas are only used when CROK is hosted.");
    const sql = await getSql();
    await ensureTenantTable(sql);
    const next = data.approve ? "approved" : "rejected";
    const rows = await sql.query<{ dataset: string; want_quota_bytes: string | number | null }>(
      `update storage_tenant_parent set job_status = $4, decided_by = $5, decided_at = now()
        where node = $1 and pool = $2 and tenant = $3 and job_status = 'requested'
        returning dataset, want_quota_bytes`,
      [data.node, data.pool, tenant, next, context.userId],
    );
    const r = rows[0];
    if (!r) throw new Error("That change is no longer waiting for approval.");
    if (data.approve && r.dataset !== tenantParentFor(data.node, data.pool, tenant)) {
      await sql.query(`update storage_tenant_parent set job_status = 'rejected', message = 'dataset outside the company parent' where node = $1 and pool = $2`, [data.node, data.pool]);
      throw new Error("That dataset is outside the company parent, so the change was rejected.");
    }
    await noteChange(context.userId, "company", `{who} ${next} the company storage quota of ${formatBytes(num(r.want_quota_bytes))} on ${data.node} ${r.dataset}.`);
    return readTenantInfo(sql);
  });

export type AgentTenantJob = { node: string; pool: string; dataset: string; quotaBytes: number };

/** Agent poll: approved company quota changes for this node (only when hosted). Marks them running. */
export async function claimTenantJobs(node: string): Promise<AgentTenantJob[]> {
  const tenant = hostedTenant();
  if (!tenant) return [];
  const sql = await getSql();
  await ensureTenantTable(sql);
  const rows = await sql.query<{ node: string; pool: string; dataset: string; want_quota_bytes: string | number | null }>(
    `update storage_tenant_parent set job_status = 'running', claimed_at = now()
      where node = $1 and tenant = $2
        and (job_status = 'approved' or (job_status = 'running' and claimed_at < now() - interval '15 minutes'))
      returning node, pool, dataset, want_quota_bytes`,
    [node, tenant],
  );
  const out: AgentTenantJob[] = [];
  for (const r of rows) {
    if (r.dataset !== tenantParentFor(r.node, r.pool, tenant) || r.want_quota_bytes == null) {
      await sql.query(
        `update storage_tenant_parent set job_status = 'failed', finished_at = now(), message = 'dataset outside the company parent' where node = $1 and pool = $2`,
        [r.node, r.pool],
      );
      continue;
    }
    out.push({ node: r.node, pool: r.pool, dataset: r.dataset, quotaBytes: Number(r.want_quota_bytes) });
  }
  return out;
}

/** Agent result for a company quota change. */
export async function finishTenantJob(node: string, r: TenantResult) {
  const tenant = hostedTenant();
  if (!tenant) return { updated: false };
  const sql = await getSql();
  await ensureTenantTable(sql);
  const rows = await sql.query<{ dataset: string; want_quota_bytes: string | number | null; status: string }>(
    `select dataset, want_quota_bytes, status from storage_tenant_parent
      where node = $1 and pool = $2 and tenant = $3 and dataset = $4 and job_status = 'running'`,
    [node, r.pool, tenant, r.dataset],
  );
  const j = rows[0];
  if (!j) return { updated: false };
  if (r.ok) {
    await sql.query(
      `update storage_tenant_parent set job_status = 'done', finished_at = now(), message = $3, status = 'ready',
         quota_bytes = coalesce($4, want_quota_bytes), used_bytes = coalesce($5, used_bytes), avail_bytes = coalesce($6, avail_bytes),
         measured_at = case when $5::bigint is null then measured_at else now() end
       where node = $1 and pool = $2`,
      [node, r.pool, r.message, r.quotaBytes, r.usedBytes, r.availBytes],
    );
  } else {
    await sql.query(
      `update storage_tenant_parent set job_status = 'failed', finished_at = now(), message = $3,
         status = case when status = 'ready' then 'ready' else 'error' end
       where node = $1 and pool = $2`,
      [node, r.pool, r.message],
    );
  }
  const what = `company quota ${formatBytes(num(j.want_quota_bytes))} on ${node} ${j.dataset}`;
  await noteChange(AGENT_USER, "company", r.ok ? `Volume agent set ${what}.` : `Volume agent failed to set ${what}: ${r.message || "no detail"}.`);
  return { updated: true };
}
