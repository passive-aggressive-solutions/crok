/** Pure rules for module volumes (phase 1: records only, no host calls). */

export const VOLUME_NODES = [
  { id: "node2", label: "node2 · Nashville" },
  { id: "node1", label: "node1 · Atlanta" },
] as const;
export type VolumeNode = (typeof VOLUME_NODES)[number]["id"];

export const VOLUME_POOLS = [
  { id: "knox", label: "Knox (raidz1, files)", node: "node2" },
  { id: "tank", label: "Tank (NVMe, databases and mail)", node: "node2" },
  { id: "tank", label: "Tank (node1 · Atlanta, not the Nashville tank)", node: "node1" },
] as const;
export type VolumePool = (typeof VOLUME_POOLS)[number]["id"];
/** Pool names repeat across nodes, so a pool is always identified by node + pool. */
export const VOLUME_POOL_IDS = [...new Set(VOLUME_POOLS.map((p) => p.id))] as [VolumePool, ...VolumePool[]];
export function poolLabel(node: string, pool: string) {
  return VOLUME_POOLS.find((p) => p.node === node && p.id === pool)?.label ?? `${node} ${pool}`;
}

export const VOLUME_PURPOSES = ["files", "database", "mail", "archive", "other"] as const;
export type VolumePurpose = (typeof VOLUME_PURPOSES)[number];

export const VOLUME_STATUSES = ["planned", "adopted", "provisioning", "ready", "error", "retired"] as const;
export type VolumeStatus = (typeof VOLUME_STATUSES)[number];

const GB = 1024 ** 3;
/** the owner's approved defaults: Small 50 GB, Shop 500 GB, Catalog 2 TB (editable). */
export const DEFAULT_QUOTA_GB = { small: 50, shop: 500, catalog: 2048 } as const;
export type ModuleSize = keyof typeof DEFAULT_QUOTA_GB;

export function defaultQuotaGb(size: string): number {
  return DEFAULT_QUOTA_GB[size as ModuleSize] ?? DEFAULT_QUOTA_GB.shop;
}
export const gbToBytes = (gb: number) => Math.round(gb * GB);
export const bytesToGb = (b: number) => b / GB;

export function poolsForNode(node: string) {
  return VOLUME_POOLS.filter((p) => p.node === node);
}

/** Default pool: Knox for files, Tank for databases and mail (Nashville); node1 tank on Atlanta. */
export function defaultPool(node: string, purpose: string): VolumePool {
  if (node === "node1") return "tank";
  return purpose === "database" || purpose === "mail" ? "tank" : "knox";
}

export function suggestedDataset(pool: string, name: string) {
  return `${pool}/crok/${name}`;
}
export function suggestedMount(name: string) {
  return `/srv/crok/${name}`;
}

export function formatBytes(b: number | null | undefined): string {
  if (b == null) return "not reported yet";
  const gb = b / GB;
  return gb >= 1024 ? `${(gb / 1024).toFixed(gb >= 10240 ? 0 : 1)} TB` : `${gb.toFixed(gb >= 10 ? 0 : 1)} GB`;
}

export type VolumeInput = {
  name: string;
  node: string;
  pool: string;
  dataset: string;
  mountPath: string;
  quotaGb: number;
  purpose: string;
  mode: "planned" | "adopted";
};

const NAME_RE = /^[a-z0-9][a-z0-9-]{1,46}[a-z0-9]$/;
const DATASET_RE = /^[a-z0-9][a-z0-9_.-]*(\/[a-z0-9][a-z0-9_.:-]*)+$/i;
const MOUNT_RE = /^\/[A-Za-z0-9_./-]*$/;

/** Returns a cleaned record or throws a plain-language error. */
export function validateVolume(input: VolumeInput) {
  const name = input.name.trim().toLowerCase();
  if (!NAME_RE.test(name)) throw new Error("Name: 3–48 lowercase letters, numbers or dashes, like jobs-files.");
  if (!VOLUME_NODES.some((n) => n.id === input.node)) throw new Error("Pick a node.");
  if (!VOLUME_POOLS.some((p) => p.id === input.pool)) throw new Error("Pick a pool.");
  const pool = VOLUME_POOLS.find((p) => p.id === input.pool && p.node === input.node);
  if (!pool) throw new Error(`${input.node} has no ${input.pool} pool.`);
  if (!(VOLUME_PURPOSES as readonly string[]).includes(input.purpose)) throw new Error("Pick a purpose.");
  const dataset = (input.dataset.trim() || suggestedDataset(pool.id, name)).replace(/\/+$/, "");
  if (!DATASET_RE.test(dataset) || dataset.includes("..")) throw new Error("Dataset path looks wrong, like knox/crok/jobs-files.");
  if (dataset.split("/")[0] !== pool.id) throw new Error(`Dataset must start with ${pool.id}/.`);
  const mountPath = (input.mountPath.trim() || suggestedMount(name)).replace(/(.)\/+$/, "$1");
  if (!MOUNT_RE.test(mountPath) || mountPath.includes("..") || mountPath === "/") throw new Error("Mount path must be an absolute path, like /srv/crok/jobs-files.");
  if (!Number.isFinite(input.quotaGb) || input.quotaGb < 1 || input.quotaGb > 1024 * 1024) throw new Error("Quota must be between 1 GB and 1 PB.");
  if (input.mode !== "planned" && input.mode !== "adopted") throw new Error("Pick add or adopt.");
  return {
    name,
    node: input.node as VolumeNode,
    pool: pool.id as VolumePool,
    dataset,
    mountPath,
    quotaBytes: gbToBytes(input.quotaGb),
    purpose: input.purpose as VolumePurpose,
    status: input.mode as VolumeStatus,
  };
}

/**
 * Volumes are advisory since #76: a module's status does not depend on having a volume.
 * Modules that need disk space but have none get a "No volume" warning badge instead.
 */
export function needsVolumeWarning(opts: { locked: boolean; volumeCount: number; storesFiles?: boolean }) {
  if (opts.storesFiles === false) return false;
  if (opts.storesFiles === true) return opts.volumeCount === 0;
  return !opts.locked && opts.volumeCount === 0;
}

/**
 * Check a requested module -> volumes mapping: a volume belongs to exactly one module.
 * `current` maps volume id -> module id as stored. Returns the conflicting volume ids.
 */
export function mappingConflicts(requested: { moduleId: string; volumeIds: number[] }[], current: Map<number, string>): number[] {
  const owner = new Map<number, string>();
  const bad = new Set<number>();
  const touched = new Set(requested.map((r) => r.moduleId));
  for (const r of requested) {
    for (const v of r.volumeIds) {
      if (owner.has(v) && owner.get(v) !== r.moduleId) bad.add(v);
      owner.set(v, r.moduleId);
      const stored = current.get(v);
      if (stored && stored !== r.moduleId && !touched.has(stored)) bad.add(v);
    }
  }
  return [...bad];
}
