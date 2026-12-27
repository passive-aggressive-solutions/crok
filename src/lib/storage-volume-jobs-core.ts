/**
 * Module volumes, phases 3–5: pure rules for volume jobs.
 * CROK queues a job, the owner approves it in CROKPIT, and the write agent on the Proxmox
 * host (scripts/crok-volume-agent.py) polls and runs one allowlisted ZFS command under a
 * fixed parent. Create, resize, snapshot, restore (clone), replicate (send|recv to Atlanta)
 * and move (send|recv to another CROK parent). Nothing here, or in the agent, ever destroys
 * a dataset, renames or rolls one back. The only destroy is pruning old automatic snapshots.
 */
import { REPORT_NODES } from "./storage-usage-core.ts";

export const JOB_KINDS = ["create", "resize", "snapshot", "restore", "replicate", "move"] as const;
export type JobKind = (typeof JOB_KINDS)[number];

/** requested -> approved (owner) -> running (agent claimed) -> done | failed. requested -> rejected. */
export const JOB_STATUSES = ["requested", "approved", "running", "done", "failed", "rejected"] as const;
export type JobStatus = (typeof JOB_STATUSES)[number];
export const OPEN_JOB_STATUSES: JobStatus[] = ["requested", "approved", "running"];

/**
 * The only place on each pool where the agent may create or resize datasets.
 * Must match PARENTS in scripts/crok-volume-agent.py (a test checks this).
 */
export const VOLUME_PARENTS: Record<string, Record<string, string>> = {
  // Keyed by node, then pool. Pool names repeat across nodes (both have a "tank"),
  // so a pool name alone never identifies a parent. node1 has no rpool (ext4/LVM root).
  node1: { tank: "tank/crok" },
  node2: { knox: "knox/crok", tank: "tank/crok" },
};

// ---------------------------------------------------------------------------
// Phase 7: hosted mode. One CROK deployment (one database) is one company. When the
// deployment is hosted by us, CROK_HOSTED_TENANT=<slug> is set in its site env and the
// host agent for it runs with CROK_TENANT=<slug>. Every volume then lives one level under
// the company's own parent dataset <pool>/tenants/<slug>, whose ZFS quota is the company
// quota. On-prem (no tenant set) nothing changes: parents stay <pool>/crok.
// ---------------------------------------------------------------------------

/**
 * Fixed roots that hold one parent dataset per hosted company. Admin creates these once by hand;
 * the agent only creates or resizes <root>/<slug> for its own CROK_TENANT.
 * Must match TENANT_ROOTS in scripts/crok-volume-agent.py (a test checks this).
 */
export const TENANT_ROOTS: Record<string, Record<string, string>> = {
  node1: { tank: "tank/tenants" },
  node2: { knox: "knox/tenants", tank: "tank/tenants" },
};
/** Off-site copies of hosted volumes land under tank/tenant-replicas/<slug> on node1. */
export const TENANT_REPLICA_ROOT = "tank/tenant-replicas";
export const TENANT_SLUG_RE = /^[a-z0-9][a-z0-9-]{1,30}[a-z0-9]$/;

/** The hosted company slug from the site env, or null for on-prem. Server only (null in the browser). */
export function hostedTenant(env: Record<string, string | undefined> | undefined = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env): string | null {
  const raw = (env?.CROK_HOSTED_TENANT ?? "").trim().toLowerCase();
  if (!raw) return null;
  return TENANT_SLUG_RE.test(raw) ? raw : null;
}

/** The company parent dataset <root>/<slug> for node + pool, or null. */
export function tenantParentFor(node: string, pool: string, tenant: string | null): string | null {
  if (!tenant || !TENANT_SLUG_RE.test(tenant)) return null;
  if (!Object.hasOwn(TENANT_ROOTS, node) || !Object.hasOwn(TENANT_ROOTS[node], pool)) return null;
  return `${TENANT_ROOTS[node][pool]}/${tenant}`;
}

/** Every node + pool where a hosted company can have a parent dataset. */
export function tenantPools(): { node: string; pool: string; root: string }[] {
  return Object.entries(TENANT_ROOTS).flatMap(([node, pools]) => Object.entries(pools).map(([pool, root]) => ({ node, pool, root })));
}

/**
 * The parent for `pool` on `node`, or null. On-prem: the fixed <pool>/crok parent.
 * Hosted (tenant set): the company parent <pool>/tenants/<slug>; the on-prem parents are off limits.
 */
export function parentFor(node: string, pool: string, tenant: string | null = hostedTenant()): string | null {
  if (tenant) return tenantParentFor(node, pool, tenant);
  return Object.hasOwn(VOLUME_PARENTS, node) && Object.hasOwn(VOLUME_PARENTS[node], pool) ? VOLUME_PARENTS[node][pool] : null;
}

/** Every allowed parent, labelled with its node, e.g. "node1:tank/crok". */
export function allParentLabels(tenant: string | null = hostedTenant()): string[] {
  if (tenant) return tenantPools().map((p) => `${p.node}:${p.root}/${tenant}`);
  return Object.entries(VOLUME_PARENTS).flatMap(([n, pools]) => Object.values(pools).map((p) => `${n}:${p}`));
}

/**
 * Company quota check for a hosted volume create, resize or move: the new quota plus every
 * other live volume's quota under the same company parent must fit in that parent's quota.
 * `parentQuota` null = the company parent has not been created yet.
 */
export function checkTenantRoom(parentQuota: number | null, otherQuotas: number, quotaBytes: number): void {
  if (parentQuota == null || parentQuota <= 0) {
    throw new Error("Set up the company storage quota for this pool first (Company storage, above).");
  }
  if (otherQuotas + quotaBytes > parentQuota) {
    const free = Math.max(0, parentQuota - otherQuotas);
    throw new Error(`That doesn't fit in the company quota. ${Math.floor(free / GB)} GB of ${Math.floor(parentQuota / GB)} GB is left on this pool.`);
  }
}

export type TenantRequest = { node: string; pool: string; dataset: string; quotaBytes: number };

/**
 * Check a company quota request (create the parent, or change its quota). Throws a plain message.
 * It may not go below what the company's volumes already reserve, or below used + 10%.
 */
export function checkTenantRequest(
  tenant: string | null,
  node: string,
  pool: string,
  quotaBytes: number,
  opts: { reserved: number; usedBytes: number | null; current: number | null; hasOpenJob: boolean },
): TenantRequest {
  if (!tenant) throw new Error("Company storage quotas are only used when CROK is hosted.");
  const dataset = tenantParentFor(node, pool, tenant);
  if (!dataset) throw new Error(`${node} has no ${pool} pool for hosted companies.`);
  if (opts.hasOpenJob) throw new Error("This company quota already has a change waiting. Approve, reject or wait for it first.");
  if (!Number.isFinite(quotaBytes) || quotaBytes < MIN_QUOTA_BYTES || quotaBytes > MAX_QUOTA_BYTES) throw new Error("Quota must be between 1 GB and 1 PB.");
  const q = Math.round(quotaBytes);
  if (opts.current != null && q === opts.current) throw new Error("That is already the company quota.");
  if (q < opts.reserved) throw new Error(`Can't go below the ${Math.ceil(opts.reserved / GB)} GB the company's volumes already reserve on this pool.`);
  if (opts.usedBytes != null && q < Math.ceil(opts.usedBytes * 1.1)) throw new Error("Can't shrink below what's used plus 10%.");
  return { node, pool, dataset, quotaBytes: q };
}

export type TenantResult = { node: string; pool: string; dataset: string; ok: boolean; quotaBytes: number | null; usedBytes: number | null; availBytes: number | null; message: string };

/** Validate the agent's {tenant: {...}} result post. */
export function parseTenantResult(body: unknown): TenantResult {
  const t = (body as { tenant?: unknown })?.tenant;
  if (!t || typeof t !== "object") throw new Error("tenant must be an object.");
  const b = t as Record<string, unknown>;
  const pool = String(b.pool ?? "");
  const dataset = String(b.dataset ?? "");
  if (!/^[a-z]{2,16}$/.test(pool)) throw new Error("pool looks wrong");
  if (!/^[a-z0-9/-]{3,120}$/.test(dataset)) throw new Error("dataset looks wrong");
  if (typeof b.ok !== "boolean") throw new Error("ok must be true or false.");
  const n = (v: unknown, f: string) => {
    if (v == null || v === "" || v === "-") return null;
    const x = typeof v === "string" && /^\d+$/.test(v) ? Number(v) : v;
    if (typeof x !== "number" || !Number.isFinite(x) || x < 0 || x > 2 ** 60) throw new Error(`${f} must be a byte count.`);
    return Math.round(x);
  };
  const message = String(b.message ?? "").replace(/[\u0000-\u001f]/g, " ").slice(0, 500);
  return { node: "", pool, dataset, ok: b.ok, quotaBytes: n(b.quota, "quota"), usedBytes: n(b.used, "used"), availBytes: n(b.avail, "avail"), message };
}

const CHILD_RE = /^[a-z0-9][a-z0-9-]{1,46}[a-z0-9]$/;
const GB = 1024 ** 3;
export const MIN_QUOTA_BYTES = GB;
export const MAX_QUOTA_BYTES = 1024 * 1024 * GB;
/** A job stuck in 'running' this long is shown as stuck (the agent polls every minute). */
export const RUNNING_STUCK_SEC = 15 * 60;

/** True when `dataset` is exactly one level under the fixed parent for `pool` on `node`. */
export function datasetAllowed(node: string, pool: string, dataset: string): boolean {
  const parent = parentFor(node, pool);
  if (!parent) return false;
  if (!dataset.startsWith(`${parent}/`)) return false;
  return CHILD_RE.test(dataset.slice(parent.length + 1));
}

export type VolumeForJob = {
  node: string;
  pool: string;
  dataset: string;
  status: string;
  quotaBytes: number;
  usedBytes: number | null;
};

/** Check a create/resize request against the volume. Returns the target quota or throws a plain message. */
export function checkJobRequest(kind: string, v: VolumeForJob, quotaBytes: number, hasOpenJob: boolean): number {
  if (kind !== "create" && kind !== "resize") throw new Error("Only create and resize are allowed.");
  if (hasOpenJob) throw new Error("This volume already has a job waiting. Approve, reject or wait for it first.");
  if (!datasetAllowed(v.node, v.pool, v.dataset)) {
    const parent = parentFor(v.node, v.pool);
    throw new Error(parent
      ? `The agent only works directly under ${parent}/ on ${v.node}.`
      : `${v.node} has no ${v.pool} pool the agent may use.`);
  }
  if (!Number.isFinite(quotaBytes) || quotaBytes < MIN_QUOTA_BYTES || quotaBytes > MAX_QUOTA_BYTES) {
    throw new Error("Quota must be between 1 GB and 1 PB.");
  }
  const q = Math.round(quotaBytes);
  if (kind === "create") {
    if (v.status !== "planned" && v.status !== "error") throw new Error("Only a planned volume (or one whose create failed) can be created.");
    return q;
  }
  if (v.status !== "ready" && v.status !== "adopted") throw new Error("Only a ready or adopted volume can be resized.");
  if (q === v.quotaBytes) throw new Error("That is already the quota.");
  if (q < v.quotaBytes) {
    if (v.usedBytes == null) throw new Error("Can't shrink until the storage report has measured this volume.");
    const floor = Math.ceil(v.usedBytes * 1.1);
    if (q < floor) throw new Error("Can't shrink below what's used plus 10%.");
  }
  return q;
}

export type AgentJob = {
  id: number;
  kind: JobKind;
  node: string;
  pool: string;
  dataset: string;
  parent: string;
  quotaBytes: number;
  /** snapshot/restore/replicate/move: snap name to take (or existing snap for restore). */
  snapshot: string;
  /** restore: new sibling. replicate/move: destination dataset. */
  target: string;
  /** replicate/move: destination node (empty for create/resize/snapshot/restore). */
  targetNode: string;
  /** replicate/move: destination pool. */
  targetPool: string;
  /** replicate only: last successful snap on the source, for incremental send (-I). Empty = full send. */
  prevSnapshot: string;
};

export type AgentResult = { id: number; ok: boolean; quotaBytes: number | null; usedBytes: number | null; availBytes: number | null; message: string };

/** Validate the agent's result post. */
export function parseAgentResult(body: unknown): AgentResult {
  if (!body || typeof body !== "object") throw new Error("Result must be a JSON object.");
  const b = body as Record<string, unknown>;
  const id = Number(b.id);
  if (!Number.isInteger(id) || id <= 0) throw new Error("id must be a job id.");
  if (typeof b.ok !== "boolean") throw new Error("ok must be true or false.");
  const n = (v: unknown, f: string) => {
    if (v == null || v === "" || v === "-") return null;
    const x = typeof v === "string" && /^\d+$/.test(v) ? Number(v) : v;
    if (typeof x !== "number" || !Number.isFinite(x) || x < 0 || x > 2 ** 60) throw new Error(`${f} must be a byte count.`);
    return Math.round(x);
  };
  const message = String(b.message ?? "").replace(/[\u0000-\u001f]/g, " ").slice(0, 500);
  return { id, ok: b.ok, quotaBytes: n(b.quota, "quota"), usedBytes: n(b.used, "used"), availBytes: n(b.avail, "avail"), message };
}

export function isAgentNode(node: string | null): node is (typeof REPORT_NODES)[number] {
  return REPORT_NODES.includes(node as (typeof REPORT_NODES)[number]);
}

/** Volume status after a job finishes. */
export function volumeStatusAfter(kind: JobKind, ok: boolean, before: string): string {
  if (before === "retired") return "retired";
  if (kind === "create") return ok ? "ready" : "error";
  return before; // a failed resize leaves the volume as it was
}

export function jobLabel(kind: string) {
  return { create: "Create", resize: "Resize", snapshot: "Snapshot", restore: "Restore", replicate: "Replicate", move: "Move" }[kind] ?? kind;
}

// ---------------------------------------------------------------------------
// Phase 4: snapshots and restore-from-snapshot.
// Restore never rolls back. It clones the snapshot into a NEW sibling dataset, so the live
// volume and every snapshot stay untouched; people copy back what they need.
// ---------------------------------------------------------------------------

/** Snapshot names the agent will accept (the part after '@'). */
export const SNAPSHOT_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,79}$/;
export const AUTO_KINDS = ["hourly", "daily", "monthly"] as const;
export type AutoKind = (typeof AUTO_KINDS)[number];
export type SnapshotPolicy = { enabled: boolean; hourly: number; daily: number; monthly: number };
/** Plan default: hourly 24, daily 14, monthly 6. */
export const DEFAULT_SNAPSHOT_POLICY: SnapshotPolicy = { enabled: true, hourly: 24, daily: 14, monthly: 6 };
export const POLICY_MAX: Record<AutoKind, number> = { hourly: 168, daily: 90, monthly: 36 };
/** Keep counts are whole numbers. Zero keeps none of that tier. */
export const POLICY_MIN = 0;

/** Owner, Admin, and IT Admin. IT Admin is the `it_admin` role (label "IT Admin"), not the IT role. */
const SNAPSHOT_RETENTION_ROLES = new Set(["owner", "admin", "it_admin"]);

/** Same slug the snapshot check uses: "IT Admin" and "it-admin" are `it_admin`. The IT role is not. */
export function roleSlug(role?: string | null): string {
  return String(role ?? "")
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, "_");
}

/** IT Admin only. Owner and Admin do not pass. */
export function isItAdminRole(me: { role?: string | null }): boolean {
  return roleSlug(me.role) === "it_admin";
}

export function canEditSnapshotRetention(me: { isOwner?: boolean; role?: string | null }): boolean {
  if (me.isOwner) return true;
  return SNAPSHOT_RETENTION_ROLES.has(roleSlug(me.role));
}

export type SavedSnapshotCounts = {
  enabled: boolean | null;
  hourly: number | null;
  daily: number | null;
  monthly: number | null;
};

function savedCount(n: number | null, fallback: number): number {
  if (n == null) return fallback;
  const v = Number(n);
  return Number.isInteger(v) ? v : fallback;
}

/**
 * Counts shown on the Snapshots tab. An unset volume is off, with 24 / 14 / 6
 * filled in so turning scheduled snapshots on and saving applies those counts.
 */
export function shownSnapshotPolicy(row: SavedSnapshotCounts | null): SnapshotPolicy {
  const d = DEFAULT_SNAPSHOT_POLICY;
  if (!row || row.enabled == null) return { enabled: false, hourly: d.hourly, daily: d.daily, monthly: d.monthly };
  return {
    enabled: Boolean(row.enabled),
    hourly: savedCount(row.hourly, d.hourly),
    daily: savedCount(row.daily, d.daily),
    monthly: savedCount(row.monthly, d.monthly),
  };
}

/**
 * Counts the snapshot agent keeps. An unset volume (no row, or enabled null) stays off: 0/0/0.
 * A saved row that is turned off is also 0/0/0. A saved row that is on uses its counts.
 */
export function agentSnapshotKeeps(row: SavedSnapshotCounts | null): { hourly: number; daily: number; monthly: number } {
  if (!row || row.enabled == null || !row.enabled) return { hourly: 0, daily: 0, monthly: 0 };
  const d = DEFAULT_SNAPSHOT_POLICY;
  return {
    hourly: savedCount(row.hourly, d.hourly),
    daily: savedCount(row.daily, d.daily),
    monthly: savedCount(row.monthly, d.monthly),
  };
}

export function validatePolicy(p: SnapshotPolicy): SnapshotPolicy {
  const out = { enabled: Boolean(p.enabled) } as SnapshotPolicy;
  for (const k of AUTO_KINDS) {
    const n = Number(p[k]);
    if (!Number.isInteger(n) || n < POLICY_MIN || n > POLICY_MAX[k]) {
      throw new Error(`Keep ${k} must be a whole number from ${POLICY_MIN} to ${POLICY_MAX[k]}.`);
    }
    out[k] = n;
  }
  return out;
}

const stamp = (d: Date) => d.toISOString().replace(/[-:T]/g, "").slice(0, 12); // YYYYMMDDHHMM (UTC)

export function manualSnapshotName(now: Date) {
  return `crok-manual-${stamp(now)}`;
}

/** New sibling dataset for a restore: <parent>/<name, trimmed>-r<YYMMDDHHMM>. Always passes datasetAllowed. */
export function restoreTarget(node: string, pool: string, dataset: string, now: Date): string {
  const parent = parentFor(node, pool);
  if (!parent || !dataset.startsWith(`${parent}/`)) throw new Error("Only volumes under a CROK parent dataset can be restored.");
  const child = dataset.slice(parent.length + 1).slice(0, 36).replace(/-+$/, "");
  return `${parent}/${child}-r${stamp(now).slice(2)}`;
}

export function checkSnapshotJob(v: VolumeForJob, hasOpenJob: boolean) {
  if (hasOpenJob) throw new Error("This volume already has a job waiting. Approve, reject or wait for it first.");
  if (!datasetAllowed(v.node, v.pool, v.dataset)) throw new Error("Only volumes under a CROK parent dataset can be snapshotted from here.");
  if (v.status !== "ready" && v.status !== "adopted") throw new Error("Only a ready volume can be snapshotted.");
}

export function checkRestoreJob(v: VolumeForJob, snapshot: string, known: boolean, hasOpenJob: boolean) {
  checkSnapshotJob(v, hasOpenJob);
  if (!SNAPSHOT_NAME_RE.test(snapshot)) throw new Error("That snapshot name looks wrong.");
  if (!known) throw new Error("That snapshot isn't in the latest report from the host. Wait a minute and try again.");
}

/** Names the agent creates on schedule, and the only names it may ever prune. */
export const AUTO_SNAPSHOT_RE = /^crok-auto-(hourly|daily|monthly)-[0-9]{12}$/;

export type PrunedSnapshot = { dataset: string; name: string };

/** Validate the optional `pruned` list in the agent's report. Only auto snapshot names are accepted. */
export function parsePrunedReport(body: unknown): PrunedSnapshot[] {
  const list = (body as { pruned?: unknown })?.pruned;
  if (list == null) return [];
  if (!Array.isArray(list)) throw new Error("pruned must be a list.");
  if (list.length > 2000) throw new Error("too many pruned snapshots");
  return list.map((x) => {
    const r = (x ?? {}) as Record<string, unknown>;
    const dataset = String(r.dataset ?? "");
    const name = String(r.name ?? "");
    if (!/^[a-z0-9/-]{3,120}$/.test(dataset)) throw new Error("dataset looks wrong");
    if (!AUTO_SNAPSHOT_RE.test(name)) throw new Error("only automatic snapshots can be pruned");
    return { dataset, name };
  });
}

export type SnapshotRow = { dataset: string; name: string; createdAt: string; usedBytes: number | null };

/** Validate the agent's snapshot report: {snapshots: [{dataset, name, creation (epoch s), used}]}. */
export function parseSnapshotReport(body: unknown): SnapshotRow[] {
  const list = (body as { snapshots?: unknown })?.snapshots;
  if (!Array.isArray(list)) throw new Error("snapshots must be a list.");
  if (list.length > 5000) throw new Error("too many snapshots");
  return list.map((x) => {
    const r = (x ?? {}) as Record<string, unknown>;
    const dataset = String(r.dataset ?? "");
    const name = String(r.name ?? "");
    if (!/^[a-z0-9/-]{3,120}$/.test(dataset)) throw new Error("dataset looks wrong");
    if (!SNAPSHOT_NAME_RE.test(name)) throw new Error("snapshot name looks wrong");
    const c = Number(r.creation);
    if (!Number.isFinite(c) || c <= 0 || c > 2 ** 40) throw new Error("creation must be epoch seconds");
    const u = r.used == null || r.used === "" || r.used === "-" ? null : Number(r.used);
    if (u != null && (!Number.isFinite(u) || u < 0)) throw new Error("used must be a byte count");
    return { dataset, name, createdAt: new Date(c * 1000).toISOString(), usedBytes: u == null ? null : Math.round(u) };
  });
}

// ---------------------------------------------------------------------------
// Phase 5: off-site replication (node2 → node1) and move-volume.
// Replicate never touches the live volume: it zfs-sends a snapshot into
// tank/crok-replicas/<child> on node1. Move zfs-sends into another CROK parent
// (same or other node) and updates the volume row; the old dataset is left on disk.
// ---------------------------------------------------------------------------

/** Fixed parent on Atlanta for off-site copies. Must match REPLICA_PARENTS in the agent. */
export const REPLICA_PARENTS: Record<string, string> = {
  node1: "tank/crok-replicas",
};
/** Off-site replication always lands on Atlanta (node1) tank. */
export const REPLICA_NODE = "node1";
export const REPLICA_POOL = "tank";
/** Nightly: wait this long after a successful copy before the next scheduled one. */
export const REPLICATE_PERIOD_SEC = 24 * 3600;

export const REPL_SNAPSHOT_RE = /^crok-repl-[0-9]{12}$/;
export const MOVE_SNAPSHOT_RE = /^crok-move-[0-9]{12}$/;

export function replicaParent(node: string = REPLICA_NODE, tenant: string | null = hostedTenant()): string | null {
  if (!Object.hasOwn(REPLICA_PARENTS, node)) return null;
  // Hosted: each company's off-site copies stay under its own tank/tenant-replicas/<slug>.
  return tenant ? (TENANT_SLUG_RE.test(tenant) ? `${TENANT_REPLICA_ROOT}/${tenant}` : null) : REPLICA_PARENTS[node];
}

/** Child name under a CROK parent, or null if the dataset is not one level under that parent. */
export function childUnder(parent: string, dataset: string): string | null {
  if (!dataset.startsWith(`${parent}/`)) return null;
  const child = dataset.slice(parent.length + 1);
  return CHILD_RE.test(child) ? child : null;
}

/** Destination dataset for an off-site copy of `dataset` (same child name under the replica parent). */
export function replicaTarget(dataset: string, sourceNode: string, sourcePool: string): string {
  const parent = parentFor(sourceNode, sourcePool);
  if (!parent) throw new Error("Only volumes under a CROK parent dataset can be replicated.");
  const child = childUnder(parent, dataset);
  if (!child) throw new Error("Only volumes directly under a CROK parent dataset can be replicated.");
  const destParent = replicaParent();
  if (!destParent) throw new Error("No replica parent is configured.");
  return `${destParent}/${child}`;
}

export function replicateSnapshotName(now: Date) {
  return `crok-repl-${stamp(now)}`;
}

export function moveSnapshotName(now: Date) {
  return `crok-move-${stamp(now)}`;
}

/** Destination dataset for a move: same child name under the target node's CROK parent. */
export function moveTarget(sourceNode: string, sourcePool: string, dataset: string, targetNode: string, targetPool: string): string {
  const srcParent = parentFor(sourceNode, sourcePool);
  const dstParent = parentFor(targetNode, targetPool);
  if (!srcParent) throw new Error("Only volumes under a CROK parent dataset can be moved.");
  if (!dstParent) throw new Error(targetNode === sourceNode
    ? `${targetNode} has no ${targetPool} pool the agent may use.`
    : `${targetNode} has no ${targetPool} pool the agent may use.`);
  const child = childUnder(srcParent, dataset);
  if (!child) throw new Error("Only volumes directly under a CROK parent dataset can be moved.");
  if (sourceNode === targetNode && sourcePool === targetPool) throw new Error("Pick a different pool or node to move to.");
  return `${dstParent}/${child}`;
}

export function checkReplicateJob(v: VolumeForJob, hasOpenJob: boolean) {
  if (hasOpenJob) throw new Error("This volume already has a job waiting. Approve, reject or wait for it first.");
  if (!datasetAllowed(v.node, v.pool, v.dataset)) throw new Error("Only volumes under a CROK parent dataset can be replicated.");
  if (v.status !== "ready" && v.status !== "adopted") throw new Error("Only a ready volume can be replicated.");
  // Off-site copies start from Nashville (node2). node1 volumes already live in Atlanta.
  if (v.node !== "node2") throw new Error("Nightly off-site copies run from Nashville (node2) to Atlanta (node1).");
  // Ensure the replica path is well-formed.
  replicaTarget(v.dataset, v.node, v.pool);
}

export function checkMoveJob(v: VolumeForJob, targetNode: string, targetPool: string, hasOpenJob: boolean) {
  if (hasOpenJob) throw new Error("This volume already has a job waiting. Approve, reject or wait for it first.");
  if (!datasetAllowed(v.node, v.pool, v.dataset)) throw new Error("Only volumes under a CROK parent dataset can be moved.");
  if (v.status !== "ready" && v.status !== "adopted") throw new Error("Only a ready volume can be moved.");
  if (!parentFor(targetNode, targetPool)) throw new Error(`${targetNode} has no ${targetPool} pool the agent may use.`);
  const target = moveTarget(v.node, v.pool, v.dataset, targetNode, targetPool);
  if (!datasetAllowed(targetNode, targetPool, target)) throw new Error("The move target is outside the allowed parent.");
  return target;
}

export type ReplicationPolicy = { enabled: boolean; lastSnapshot: string; lastOkAt: string | null; lastError: string };

export type ReplicationReportRow = {
  dataset: string;
  ok: boolean;
  snapshot: string;
  message: string;
  usedBytes: number | null;
  availBytes: number | null;
};

/** Validate the agent's scheduled-replication report. */
export function parseReplicationReport(body: unknown): ReplicationReportRow[] {
  const list = (body as { replications?: unknown })?.replications;
  if (list == null) return [];
  if (!Array.isArray(list)) throw new Error("replications must be a list.");
  if (list.length > 500) throw new Error("too many replications");
  return list.map((x) => {
    const r = (x ?? {}) as Record<string, unknown>;
    const dataset = String(r.dataset ?? "");
    if (!/^[a-z0-9/-]{3,120}$/.test(dataset)) throw new Error("dataset looks wrong");
    if (typeof r.ok !== "boolean") throw new Error("ok must be true or false");
    const snapshot = String(r.snapshot ?? "");
    if (snapshot && !SNAPSHOT_NAME_RE.test(snapshot)) throw new Error("snapshot name looks wrong");
    const message = String(r.message ?? "").replace(/[\u0000-\u001f]/g, " ").slice(0, 500);
    const n = (v: unknown, f: string) => {
      if (v == null || v === "" || v === "-") return null;
      const x = typeof v === "string" && /^\d+$/.test(v) ? Number(v) : v;
      if (typeof x !== "number" || !Number.isFinite(x) || x < 0 || x > 2 ** 60) throw new Error(`${f} must be a byte count.`);
      return Math.round(x);
    };
    return { dataset, ok: r.ok, snapshot, message, usedBytes: n(r.used, "used"), availBytes: n(r.avail, "avail") };
  });
}

/** True when a scheduled replication is due (never ran, or last success older than a day). */
export function replicationDue(lastOkAt: string | null | undefined, nowMs: number, periodSec = REPLICATE_PERIOD_SEC): boolean {
  if (!lastOkAt) return true;
  const t = Date.parse(lastOkAt);
  if (!Number.isFinite(t)) return true;
  return nowMs - t >= periodSec * 1000;
}
