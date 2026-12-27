/** "unknown": no live source could say (not the same as offline). */
export type NodeStatus = "online" | "standby" | "pending" | "offline" | "unknown";

export type ClusterNode = {
  id: string;
  name: string;
  model?: string;
  role: string;
  status: NodeStatus;
  votes: number;
  notes: string;
  ip?: string;
  pingMs?: number | null;
  memTotalGb?: number;
  /** Live from Proxmox. */
  memUsedGb?: number;
  cpuPct?: number;
  cores?: number;
  uptimeSec?: number;
  /** Where status came from. */
  source?: "proxmox" | "rack-ping" | "catalog";
};

/** One real Proxmox guest (container or VM) on Diagnostics > Cluster. */
export type ClusterGuest = {
  id: string;
  node: string;
  vmid: number;
  kind: "lxc" | "qemu";
  name: string;
  status: "running" | "stopped" | "unknown";
  cpuPct: number | null;
  cores: number | null;
  memUsedGb: number | null;
  memTotalGb: number | null;
  diskUsedGb: number | null;
  diskTotalGb: number | null;
  uptimeSec: number | null;
  /** The container that serves this page. */
  thisGuest: boolean;
  /** Carries a verified CROK membership line (guest-membership-core.ts). */
  member?: boolean;
};

export type PoolMember = {
  name: string;
  state: string;
  /** True only when a probe reported this disk. Catalog rows leave it unset. */
  measured?: boolean;
};

export type StoragePool = {
  id: string;
  name: string;
  media: string;
  role: string;
  status: NodeStatus;
  capacityTb: number;
  usedTb: number;
  notes: string;
  members?: PoolMember[];
  /** Phase 2: true once the storage agent has posted real numbers for this pool. */
  reported?: boolean;
  /** ISO time of the last agent report, or null if never reported. */
  measuredAt?: string | null;
  stale?: boolean;
  health?: string;
};

export type UpsOutlet = {
  id: string;
  label: string;
  receptacle: string;
  ratingA: number;
  state: "loaded" | "standby" | "spare";
  watts: number;
  amps: number;
  vac: number;
  groupId?: number;
  groupOn?: boolean;
};

export type UpsReading = {
  vendor: string;
  model: string;
  comm: string;
  status: "online" | "battery" | "fault";
  chargePct: number;
  loadPct: number;
  runtimeDays: number;
  inputVac: number;
  outputVac: number;
  batteryTempC: number;
  lastTest: string;
  live?: boolean;
  ageSec?: number;
  source?: string;
  rawStatus?: string;
  inputAmp?: number;
  inputHz?: number;
  outputAmp?: number;
  outputHz?: number;
  outputVa?: number;
  outputWatts?: number;
  batteryVdc?: number;
  eco?: boolean;
  outlets?: UpsOutlet[];
};

export type LiveHost = {
  hostname: string;
  cores: number;
  load: number[];
  memTotalGb: number;
  memUsedGb: number;
  diskTotalGb: number;
  diskUsedGb: number;
  uptimeSec: number;
};

export function defaultOutlets(
  outputVac: number,
  _totalWatts: number,
  groups?: { id: number; label?: string; on: boolean }[],
): UpsOutlet[] {
  const vac = outputVac || 241;
  const g1 = groups?.find((g) => g.id === 1);
  const g2 = groups?.find((g) => g.id === 2);
  const g1on = g1?.on ?? true;
  const g2on = g2?.on ?? true;
  const empty = { watts: 0, amps: 0, vac };
  return [
    { id: "l630-a", label: "NODE-1", receptacle: "L6-30R", ratingA: 30, state: "loaded", ...empty },
    { id: "l630-b", label: "NODE-2", receptacle: "L6-30R", ratingA: 30, state: "standby", ...empty },
    {
      id: "g1",
      label: "Backup",
      receptacle: "L6-20R",
      ratingA: 20,
      state: "spare",
      ...empty,
      groupId: 1,
      groupOn: g1on,
    },
    {
      id: "g2",
      label: "Spare",
      receptacle: "L6-20R",
      ratingA: 20,
      state: "spare",
      ...empty,
      groupId: 2,
      groupOn: g2on,
    },
  ];
}

/**
 * Node labels only (site names and hardware). Status, votes and quorum come live from
 * Proxmox (/cluster/status) in infrastructure.ts; the rack ping sweep is the fallback.
 * The old QDevice (192.0.2.29) is retired: node3 is the third corosync vote.
 */
export const NODE_CATALOG: Record<string, { name: string; model: string; role: string; ip: string; notes: string }> = {
  node1: {
    name: "Atlanta",
    model: "NODE-1 · Dell Precision 7920",
    role: "Primary",
    ip: "192.0.2.30",
    notes: "Primary site. Runs the CROK app (the app container), the database (the database container) and the RTX 4090.",
  },
  node2: {
    name: "Nashville",
    model: "NODE-2 · Dell Precision 7920",
    role: "Cluster node",
    ip: "192.0.2.28",
    notes: "Second site. 8× 16 GB (128 GB installed). Pools: tank (NVMe) and Knox (3× 24 TB raidz1).",
  },
  node3: {
    name: "Busy Ranch",
    model: "NODE-3 · UGREEN DXP6800 Pro",
    role: "Cluster node",
    ip: "192.0.2.52",
    notes: "Third corosync vote. Pool: nas (raidz2, 6× 14 TB).",
  },
};

const NODE_ORDER = ["node1", "node2", "node3"];

/** Catalog node cards, used until a live source answers. Status starts unknown, never online. */
export function catalogNodes(): ClusterNode[] {
  return NODE_ORDER.map((id) => {
    const c = NODE_CATALOG[id]!;
    return {
      id,
      name: c.name,
      model: c.model,
      role: c.role,
      status: "unknown" as const,
      votes: 1,
      ip: c.ip,
      notes: c.notes,
      source: "catalog" as const,
    };
  });
}

