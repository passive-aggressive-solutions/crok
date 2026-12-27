/**
 * Diagnostics > Cluster: live Proxmox cluster facts, read-only.
 *
 * The Cluster tab used to carry a hand-written node list (Atlanta, Nashville, and a
 * QDevice at 192.0.2.29) and counted votes from rack pings. node3 (UGREEN DXP6800 Pro,
 * 192.0.2.52) is the third corosync vote now and the QDevice is gone, so the card read
 * 2/3 "HA not ready" while corosync was 3/3 quorate.
 *
 * These parsers read GET /api2/json/cluster/status (quorum and node membership) and
 * GET /api2/json/cluster/resources (node load and every guest). Pure: no network, no secrets.
 */

export type PveClusterNode = {
  name: string;
  ip: string;
  online: boolean;
  local: boolean;
};

export type PveClusterStatus = {
  name: string;
  quorate: boolean;
  nodes: PveClusterNode[];
};

export type PveNodeLoad = {
  node: string;
  status: string;
  cpu: number | null;
  maxcpu: number | null;
  mem: number | null;
  maxmem: number | null;
  uptime: number | null;
};

export type PveGuest = {
  node: string;
  vmid: number;
  kind: "lxc" | "qemu";
  name: string;
  status: string;
  cpu: number | null;
  maxcpu: number | null;
  mem: number | null;
  maxmem: number | null;
  disk: number | null;
  maxdisk: number | null;
  uptime: number | null;
  template: boolean;
};

function rows(body: unknown): Record<string, unknown>[] {
  const data = Array.isArray(body)
    ? body
    : body && typeof body === "object" && Array.isArray((body as { data?: unknown }).data)
      ? (body as { data: unknown[] }).data
      : [];
  return data.filter((r): r is Record<string, unknown> => Boolean(r) && typeof r === "object");
}

function num(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "string" && v.trim() && Number.isFinite(Number(v))) return Number(v);
  return null;
}

function str(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

function flag(v: unknown): boolean {
  return v === 1 || v === true || v === "1";
}

export function parseClusterStatus(body: unknown): PveClusterStatus | null {
  const list = rows(body);
  const cluster = list.find((r) => r.type === "cluster");
  const nodes = list
    .filter((r) => r.type === "node" && str(r.name))
    .map((r) => ({
      name: str(r.name),
      ip: str(r.ip),
      online: flag(r.online),
      local: flag(r.local),
    }));
  if (!cluster && !nodes.length) return null;
  return {
    name: cluster ? str(cluster.name) : "",
    quorate: cluster ? flag(cluster.quorate) : false,
    nodes,
  };
}

export function parseResources(body: unknown): { nodes: PveNodeLoad[]; guests: PveGuest[] } {
  const nodes: PveNodeLoad[] = [];
  const guests: PveGuest[] = [];
  for (const r of rows(body)) {
    const type = str(r.type);
    if (type === "node") {
      const node = str(r.node);
      if (!node) continue;
      nodes.push({
        node,
        status: str(r.status),
        cpu: num(r.cpu),
        maxcpu: num(r.maxcpu),
        mem: num(r.mem),
        maxmem: num(r.maxmem),
        uptime: num(r.uptime),
      });
      continue;
    }
    if (type !== "lxc" && type !== "qemu") continue;
    const vmid = num(r.vmid);
    const node = str(r.node);
    if (vmid == null || !Number.isInteger(vmid) || vmid < 1 || !node) continue;
    guests.push({
      node,
      vmid,
      kind: type,
      name: str(r.name),
      status: str(r.status),
      cpu: num(r.cpu),
      maxcpu: num(r.maxcpu),
      mem: num(r.mem),
      maxmem: num(r.maxmem),
      disk: num(r.disk),
      maxdisk: num(r.maxdisk),
      uptime: num(r.uptime),
      template: flag(r.template),
    });
  }
  guests.sort((a, b) => a.node.localeCompare(b.node) || a.vmid - b.vmid);
  return { nodes, guests };
}
