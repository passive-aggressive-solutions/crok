import type { RackPing } from "@/lib/pings";
import { RACK } from "@/lib/rack";
import { edgekitHostStatus, WATCHER_FRESH_SEC } from "@/lib/rack-fault";

export type FaultSource = {
  n: number;
  id: string;
  label: string;
  where: string;
  ok: boolean;
  detail: string;
  tab: "shop" | "database" | "cluster" | "storage" | "compute" | "power";
};

const FRESH_SEC = WATCHER_FRESH_SEC;

function pingOf(pings: RackPing[], id: string): RackPing | undefined {
  return pings.find((p) => p.id === id);
}

function hostLine(
  n: number,
  id: string,
  label: string,
  where: string,
  tab: FaultSource["tab"],
  sweepFresh: boolean,
  ping: RackPing | undefined,
  known?: { ok: boolean; detail: string; ageSec?: number | null },
): FaultSource {
  if (id === "edgekit") {
    const pulseAgeSec = known == null ? undefined : known.ageSec !== undefined ? known.ageSec : known.ok ? 0 : null;
    const status = edgekitHostStatus({ watcherFresh: sweepFresh, ping: ping ?? null, pulseAgeSec });
    return { n, id, label, where, tab, ok: status.ok, detail: status.detail };
  }
  if (sweepFresh && ping) {
    if (!ping.ok) return { n, id, label, where, tab, ok: false, detail: "no reply" };
    const ms = ping.ms ?? 0;
    return { n, id, label, where, tab, ok: true, detail: ms < 1 ? `${ms.toFixed(2)} ms` : `${ms.toFixed(1)} ms` };
  }
  if (known?.ok) return { n, id, label, where, tab, ok: true, detail: known.detail };
  if (sweepFresh && !ping) return { n, id, label, where, tab, ok: false, detail: "missing from the sweep" };
  return { n, id, label, where, tab, ok: true, detail: "no sweep yet" };
}

export function faultBoard(input: {
  dbOk: boolean;
  dbMs: number;
  nodes: { id: string; status: string; source?: string }[];
  votes: number;
  expected: number;
  quorate?: boolean;
  quorumConfirmed?: boolean;
  pings: RackPing[];
  pingAgeSec: number | null;
  known?: Partial<Record<"ups" | "edgekit" | "palette" | "estimate", { ok: boolean; detail: string; ageSec?: number | null }>>;
}): FaultSource[] {
  const node = (id: string) => input.nodes.find((n) => n.id === id);
  const fresh = input.pingAgeSec != null && input.pingAgeSec <= FRESH_SEC && input.pings.some((p) => /^\d{1,3}(\.\d{1,3}){3}$/.test(p.ip));
  const pingUp = (id: string) => {
    const ping = pingOf(input.pings, id);
    return Boolean(ping?.ok);
  };
  // Proxmox cluster membership is the truth for cluster nodes; rack pings are the fallback.
  const up = (id: string) => {
    const n = node(id);
    if (n && n.source === "proxmox") return n.status === "online";
    return fresh ? pingUp(id) : n?.status === "online";
  };
  // Unconfirmed (no live source) is not a fault; the quorum card says "Not confirmed".
  const unconfirmed = input.quorumConfirmed === false;
  const haOk = unconfirmed ? true : (input.quorate ?? (input.votes >= input.expected && input.expected > 0));

  const watcher: FaultSource = fresh
    ? {
        n: 10,
        id: "watcher",
        label: "Rack watcher",
        where: RACK.watch,
        tab: "cluster",
        ok: true,
        detail: `posted ${input.pingAgeSec}s ago`,
      }
    : {
        n: 10,
        id: "watcher",
        label: "Rack watcher",
        where: RACK.watch,
        tab: "cluster",
        ok: false,
        detail:
          input.pingAgeSec == null
            ? "ping loop is not running on Watch"
            : `last sweep ${input.pingAgeSec}s ago`,
      };

  return [
    {
      n: 1,
      id: "database",
      label: "Database",
      where: "shop",
      tab: "database",
      ok: input.dbOk,
      detail: input.dbOk ? `${input.dbMs} ms` : "select failed",
    },
    {
      n: 2,
      id: "node1",
      label: "Atlanta",
      where: RACK.node1,
      tab: "cluster",
      ok: up("node1"),
      detail: up("node1") ? "online" : "offline",
    },
    {
      n: 3,
      id: "node2",
      label: "Nashville",
      where: RACK.node2,
      tab: "cluster",
      ok: up("node2"),
      detail: up("node2") ? "online" : "offline",
    },
    {
      n: 4,
      id: "node3",
      label: "Busy Ranch",
      where: RACK.node3,
      tab: "cluster",
      ok: node("node3")?.status === "unknown" ? true : up("node3"),
      detail: node("node3")?.status === "unknown" ? "not checked" : up("node3") ? "online" : "offline",
    },
    {
      n: 5,
      id: "ha",
      label: "Cluster quorum",
      where: "cluster",
      tab: "cluster",
      ok: haOk,
      detail: unconfirmed ? "not confirmed" : haOk ? `${input.votes}/${input.expected}` : `${input.votes}/${input.expected} short`,
    },
    hostLine(6, "ups", "Vertiv", RACK.ups, "power", fresh, pingOf(input.pings, "ups"), input.known?.ups),
    hostLine(7, "edgekit", "EdgeKit", RACK.edgekit, "compute", fresh, pingOf(input.pings, "edgekit"), input.known?.edgekit),
    hostLine(8, "palette", "Palette", RACK.edgekitPalette, "compute", fresh, pingOf(input.pings, "palette"), input.known?.palette),
    hostLine(9, "watch", "Watch", RACK.watch, "cluster", fresh, pingOf(input.pings, "watch"), input.known?.estimate),
    watcher,
  ];
}
