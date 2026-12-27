/**
 * Read-only Proxmox reads for Diagnostics > Cluster. Uses the Pipeline metrics token
 * (CROK_PVE_*, PVEAuditor role) with pinned TLS. GET only; nothing is changed on a host.
 */
import { readMetricsEnv } from "./pipeline-env.ts";
import { liveGet, type PveGet } from "./pipeline-pve.ts";
import { parseClusterStatus, parseResources, type PveClusterStatus, type PveGuest, type PveNodeLoad } from "./diag-pve-core.ts";

export type PveClusterRead =
  | { ok: true; status: PveClusterStatus; nodes: PveNodeLoad[]; guests: PveGuest[]; readAt: string }
  | { ok: false; reason: "not-configured" | "unreachable" };

export async function readPveCluster(getOverride?: PveGet): Promise<PveClusterRead> {
  const env = readMetricsEnv();
  if (!env.pve.ok) return { ok: false, reason: "not-configured" };
  const get = getOverride ?? liveGet(env.pve.tokenId, env.pve.tokenSecret);
  for (const host of env.pve.hosts) {
    const [status, resources] = await Promise.all([
      get(host, "/api2/json/cluster/status"),
      get(host, "/api2/json/cluster/resources"),
    ]);
    if (!status.ok) continue;
    const parsed = parseClusterStatus(status.body);
    if (!parsed) continue;
    const res = resources.ok ? parseResources(resources.body) : { nodes: [], guests: [] };
    return { ok: true, status: parsed, nodes: res.nodes, guests: res.guests, readAt: new Date().toISOString() };
  }
  return { ok: false, reason: "unreachable" };
}
