/**
 * Diagnostics > Cluster: merge the node catalog with live Proxmox cluster status
 * (preferred) or the rack ping sweep (fallback). Pure, so tests cover every case.
 */
import { NODE_CATALOG, catalogNodes, type ClusterGuest, type ClusterNode, type NodeStatus } from "./cluster-model.ts";

import type { PveClusterRead } from "./diag-pve.server";
import type { RackPing } from "./pings.ts";

export type QuorumView = {
  votes: number;
  expected: number;
  /** Corosync says the cluster is quorate. */
  quorate: boolean;
  /** True when a live source (Proxmox or a fresh rack sweep) supplied the numbers. */
  confirmed: boolean;
  source: "proxmox" | "rack-ping" | "none";
  note: string;
  /** "Atlanta · Nashville · Busy Ranch" */
  voters: string;
};

const GB = 1024 ** 3;

function label(id: string): string {
  return NODE_CATALOG[id]?.name ?? id;
}

function orderNodes(ids: string[]): string[] {
  const rank = (id: string) => {
    const i = ["node1", "node2", "node3"].indexOf(id);
    return i < 0 ? 99 : i;
  };
  return [...ids].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
}

function catalogFor(id: string): ClusterNode {
  const known = catalogNodes().find((n) => n.id === id);
  if (known) return known;
  return { id, name: id, role: "Cluster node", status: "unknown", votes: 1, notes: "", source: "catalog" };
}

export function buildClusterView(input: {
  pve: PveClusterRead;
  pings: RackPing[];
  pingFresh: boolean;
  appHostname: string;
}): { name: string; nodes: ClusterNode[]; guests: ClusterGuest[]; guestSource: "proxmox" | "none"; quorum: QuorumView } {
  const pingById = new Map(input.pings.map((p) => [p.id, p]));
  const pingFor = (id: string) => (input.pingFresh ? pingById.get(id) : undefined);

  if (input.pve.ok) {
    const status = input.pve.status;
    const load = new Map(input.pve.nodes.map((n) => [n.node, n]));
    const ids = orderNodes([...new Set([...status.nodes.map((n) => n.name), ...catalogNodes().map((n) => n.id)])]);
    const memberIds = new Set(status.nodes.map((n) => n.name));
    const nodes: ClusterNode[] = ids
      .filter((id) => memberIds.has(id))
      .map((id) => {
        const base = catalogFor(id);
        const m = status.nodes.find((n) => n.name === id)!;
        const l = load.get(id);
        const ping = pingFor(id);
        const nodeStatus: NodeStatus = m.online ? "online" : "offline";
        return {
          ...base,
          status: nodeStatus,
          votes: 1,
          ip: m.ip || base.ip,
          pingMs: ping?.ok ? ping.ms : null,
          memTotalGb: l?.maxmem != null ? l.maxmem / GB : base.memTotalGb,
          memUsedGb: l?.mem != null ? l.mem / GB : undefined,
          cpuPct: l?.cpu != null ? l.cpu * 100 : undefined,
          cores: l?.maxcpu ?? undefined,
          uptimeSec: l?.uptime ?? undefined,
          source: "proxmox" as const,
        };
      });
    const expected = nodes.length;
    const votes = nodes.filter((n) => n.status === "online").length;
    const down = nodes.filter((n) => n.status !== "online").map((n) => n.name);
    const quorum: QuorumView = {
      votes,
      expected,
      quorate: status.quorate,
      confirmed: true,
      source: "proxmox",
      voters: nodes.map((n) => n.name).join(" · "),
      note: status.quorate
        ? down.length
          ? `Quorate with ${votes} of ${expected} votes. ${down.join(", ")} offline.`
          : `All ${expected} votes are in. Any one node can drop and the cluster keeps quorum.`
        : `Not quorate: ${votes} of ${expected} votes${down.length ? `. ${down.join(", ")} offline` : ""}.`,
    };
    const guests = input.pve.guests
      .filter((g) => !g.template)
      .map((g): ClusterGuest => {
        const running = g.status === "running";
        return {
          id: `${g.node}-${g.kind}-${g.vmid}`,
          node: g.node,
          vmid: g.vmid,
          kind: g.kind,
          name: g.name || String(g.vmid),
          status: running ? "running" : g.status === "stopped" ? "stopped" : "unknown",
          cpuPct: running && g.cpu != null ? g.cpu * 100 : null,
          cores: g.maxcpu,
          memUsedGb: running && g.mem != null ? g.mem / GB : null,
          memTotalGb: g.maxmem != null ? g.maxmem / GB : null,
          diskUsedGb: g.kind === "lxc" && g.disk != null ? g.disk / GB : null,
          diskTotalGb: g.maxdisk != null ? g.maxdisk / GB : null,
          uptimeSec: running ? g.uptime : null,
          thisGuest: Boolean(input.appHostname) && g.name === input.appHostname,
        };
      });
    return { name: status.name || "example-cluster", nodes, guests, guestSource: "proxmox", quorum };
  }

  // Fallback: rack ping sweep. A node missing from the sweep is unknown, not offline.
  const nodes = catalogNodes().map((n) => {
    const ping = pingFor(n.id);
    if (!ping) return n;
    return {
      ...n,
      status: (ping.ok ? "online" : "offline") as NodeStatus,
      pingMs: ping.ok ? ping.ms : null,
      source: "rack-ping" as const,
    };
  });
  const known = nodes.filter((n) => n.status !== "unknown");
  const votes = nodes.filter((n) => n.status === "online").length;
  const confirmed = known.length === nodes.length && nodes.length > 0;
  const why = input.pve.reason === "not-configured" ? "The Proxmox read token is not set on the site." : "Proxmox did not answer.";
  return {
    name: "example-cluster",
    nodes,
    guests: [],
    guestSource: "none",
    quorum: {
      votes,
      expected: nodes.length,
      quorate: confirmed && votes * 2 > nodes.length,
      confirmed,
      source: confirmed ? "rack-ping" : "none",
      voters: nodes.map((n) => label(n.id)).join(" · "),
      note: confirmed
        ? `From rack pings, not corosync. ${why}`
        : `${why} Rack pings do not cover every node, so quorum is not confirmed.`,
    },
  };
}
