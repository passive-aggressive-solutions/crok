/**
 * Module volumes, phase 2: pure rules for live disk usage.
 * A read-only agent on each Proxmox host runs `zpool list -Hp` and `zfs list -Hp` and
 * posts the numbers. Nothing here (or in the agent) creates, changes or deletes anything.
 */

export const REPORT_NODES = ["node1", "node2", "node3"] as const;
export type ReportNode = (typeof REPORT_NODES)[number];

/** ZFS pool name on each node -> the pool card id on Diagnostics > Storage. */
export const POOL_CARD_FOR: Record<string, string> = {
  "node1:tank": "boot", // node1 has no rpool; its only pool is tank. Not the same pool as node2:tank.
  "node2:tank": "tank",
  "node2:knox": "sas",
  "node3:nas": "nas",
};

export type PoolUsage = { node: ReportNode; pool: string; sizeBytes: number; allocBytes: number; freeBytes: number; health: string };
export type DatasetUsage = { node: ReportNode; dataset: string; usedBytes: number; availBytes: number; quotaBytes: number };
export type UsageReport = { node: ReportNode; pools: PoolUsage[]; datasets: DatasetUsage[] };

/** A report older than this is shown as stale (the agent runs every 5 minutes). */
export const STALE_AFTER_SEC = 20 * 60;

const POOL_RE = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/;
const DATASET_RE = /^[A-Za-z0-9][A-Za-z0-9_.:-]*(\/[A-Za-z0-9][A-Za-z0-9_.:-]*)*$/;
const HEALTHS = ["ONLINE", "DEGRADED", "FAULTED", "OFFLINE", "UNAVAIL", "REMOVED", "SUSPENDED"];
const MAX_BYTES = 2 ** 60;

function bytes(v: unknown, field: string): number {
  const n = typeof v === "string" && /^\d+$/.test(v) ? Number(v) : v;
  if (typeof n !== "number" || !Number.isFinite(n) || n < 0 || n > MAX_BYTES) throw new Error(`${field} must be a byte count.`);
  return Math.round(n);
}

/** Validate an agent post. Throws a short message on anything unexpected. */
export function parseUsageReport(body: unknown): UsageReport {
  if (!body || typeof body !== "object") throw new Error("Report must be a JSON object.");
  const b = body as Record<string, unknown>;
  const node = b.node;
  if (!REPORT_NODES.includes(node as ReportNode)) throw new Error("node must be node1, node2 or node3.");
  const rawPools = Array.isArray(b.pools) ? b.pools : [];
  const rawSets = Array.isArray(b.datasets) ? b.datasets : [];
  if (rawPools.length > 20 || rawSets.length > 2000) throw new Error("Report is too large.");
  const pools = rawPools.map((p, i) => {
    const r = (p ?? {}) as Record<string, unknown>;
    const pool = String(r.name ?? "");
    if (!POOL_RE.test(pool)) throw new Error(`pools[${i}].name looks wrong.`);
    const health = String(r.health ?? "").toUpperCase();
    return {
      node: node as ReportNode,
      pool,
      sizeBytes: bytes(r.size, "size"),
      allocBytes: bytes(r.alloc, "alloc"),
      freeBytes: bytes(r.free, "free"),
      health: HEALTHS.includes(health) ? health : "UNKNOWN",
    };
  });
  const datasets = rawSets.map((d, i) => {
    const r = (d ?? {}) as Record<string, unknown>;
    const dataset = String(r.name ?? "");
    if (!DATASET_RE.test(dataset) || dataset.length > 200) throw new Error(`datasets[${i}].name looks wrong.`);
    const quota = r.quota === "-" || r.quota == null ? 0 : bytes(r.quota, "quota");
    return { node: node as ReportNode, dataset, usedBytes: bytes(r.used, "used"), availBytes: bytes(r.avail, "avail"), quotaBytes: quota };
  });
  return { node: node as ReportNode, pools, datasets };
}

/** Bar colour for a volume: warn at 80%, red at 95% of its quota. */
export function usageLevel(usedBytes: number | null, quotaBytes: number): "unknown" | "ok" | "warn" | "full" {
  if (usedBytes == null || !quotaBytes) return "unknown";
  const pct = (usedBytes / quotaBytes) * 100;
  return pct >= 95 ? "full" : pct >= 80 ? "warn" : "ok";
}

export function usagePct(usedBytes: number | null, totalBytes: number): number {
  if (usedBytes == null || !totalBytes) return 0;
  return Math.min(100, Math.max(0, (usedBytes / totalBytes) * 100));
}

export function isStale(measuredAt: string | null, now = Date.now()): boolean {
  if (!measuredAt) return true;
  return (now - new Date(measuredAt).getTime()) / 1000 > STALE_AFTER_SEC;
}

/** Constant-time compare of the agent's bearer token against STORAGE_AGENT_TOKEN. */
export function agentTokenOk(header: string | null, expected: string | undefined): boolean {
  if (!expected || expected.length < 24 || !header) return false;
  const got = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  if (got.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < got.length; i++) diff |= got.charCodeAt(i) ^ expected.charCodeAt(i);
  return diff === 0;
}
