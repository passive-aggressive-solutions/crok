import { getSql, type Sql } from "@/lib/db";
import { ensureVolumeTables } from "@/lib/storage-volumes";
import { POOL_CARD_FOR, type UsageReport } from "@/lib/storage-usage-core";

export type PoolUsageRow = {
  node: string;
  pool: string;
  card: string | null;
  sizeBytes: number;
  allocBytes: number;
  freeBytes: number;
  health: string;
  measuredAt: string;
};

/** Same shape as migrations/0049_storage_usage.sql, for PGLite and first loads. */
export async function ensureUsageTable(sql: Sql) {
}

/** Store one agent report. Only numbers are written; volumes are matched by node + dataset. */
export async function saveUsageReport(r: UsageReport) {
  const sql = await getSql();
  await ensureUsageTable(sql);
  await ensureVolumeTables(sql);
  for (const p of r.pools) {
    await sql.query(
      `insert into storage_pool_usage (node, pool, size_bytes, alloc_bytes, free_bytes, health, measured_at)
       values ($1, $2, $3, $4, $5, $6, now())
       on conflict (node, pool) do update set size_bytes = excluded.size_bytes, alloc_bytes = excluded.alloc_bytes,
         free_bytes = excluded.free_bytes, health = excluded.health, measured_at = now()`,
      [p.node, p.pool, p.sizeBytes, p.allocBytes, p.freeBytes, p.health],
    );
  }
  let matched = 0;
  for (const d of r.datasets) {
    const rows = await sql.query<{ id: number }>(
      `update storage_volume set used_bytes = $3, avail_bytes = $4, measured_at = now()
        where node = $1 and dataset = $2 and status <> 'retired' returning id`,
      [d.node, d.dataset, d.usedBytes, d.availBytes],
    );
    matched += rows.length;
  }
  return { pools: r.pools.length, datasets: r.datasets.length, volumesMatched: matched };
}

export async function readPoolUsage(): Promise<PoolUsageRow[]> {
  try {
    const sql = await getSql();
    await ensureUsageTable(sql);
    const rows = await sql.query<{
      node: string; pool: string; size_bytes: string | number; alloc_bytes: string | number;
      free_bytes: string | number; health: string; measured_at: string | Date;
    }>(`select node, pool, size_bytes, alloc_bytes, free_bytes, health, measured_at from storage_pool_usage order by node, pool`);
    return rows.map((r) => ({
      node: r.node,
      pool: r.pool,
      card: POOL_CARD_FOR[`${r.node}:${r.pool}`] ?? null,
      sizeBytes: Number(r.size_bytes),
      allocBytes: Number(r.alloc_bytes),
      freeBytes: Number(r.free_bytes),
      health: r.health,
      measuredAt: new Date(r.measured_at).toISOString(),
    }));
  } catch {
    return [];
  }
}

export function agentTokenConfigured() {
  return Boolean((process.env.STORAGE_AGENT_TOKEN ?? "").trim());
}
