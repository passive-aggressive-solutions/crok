/**
 * Proxmox reads for Pipeline. One cluster lists every container.
 * Hosts are tried in CROK_PVE_HOSTS order. A dead host fails over to the next.
 */
import {
  PVE_NOTE_DOWN,
  firstReadyHost,
  lxcFromStatus,
  lxcsFromNodeList,
  lxcsFromResources,
  nodeFromStatus,
  nodeSamplesFromRrd,
  pveAuthHeader,
  redactSecrets,
  samplesFromRrd,
  type DiscoveredLxc,
  type HostAttempt,
  type LxcCurrent,
  type NodeCurrent,
  type NodeRrdPoint,
  type PinnedHost,
  type RrdPoint,
  type Timeframe,
} from "./pipeline-core.ts";
import { pinnedRequest } from "./pipeline-tls.ts";

export type PveGet = (host: PinnedHost, path: string) => Promise<HostAttempt>;

export function liveGet(tokenId: string, tokenSecret: string): PveGet {
  return async (host, path) => {
    try {
      const res = await pinnedRequest(`${host.baseUrl}${path}`, host.fingerprint, {
        headers: {
          authorization: pveAuthHeader(tokenId, tokenSecret),
          accept: "application/json",
        },
      });
      let body: unknown = null;
      try {
        body = res.body ? JSON.parse(res.body) : null;
      } catch {
        body = null;
      }
      if (res.status >= 200 && res.status < 300) return { ok: true, status: res.status, body };
      return { ok: false, status: res.status, error: `HTTP ${res.status}` };
    } catch (err) {
      const message = err instanceof Error ? err.message : PVE_NOTE_DOWN;
      return { ok: false, status: 0, error: redactSecrets(message, [tokenSecret, tokenId]) };
    }
  };
}

async function getAny(
  hosts: readonly PinnedHost[],
  get: PveGet,
  path: string,
): Promise<{ body: unknown } | { error: string }> {
  return firstReadyHost(
    hosts.map((host) => host.baseUrl),
    (base) => {
      const host = hosts.find((item) => item.baseUrl === base);
      if (!host) return Promise.resolve({ ok: false, status: 0, error: PVE_NOTE_DOWN });
      return get(host, path);
    },
  );
}

export async function discoverContainers(
  hosts: readonly PinnedHost[],
  get: PveGet,
): Promise<{ containers: DiscoveredLxc[]; reachable: boolean; note: string | null }> {
  const cluster = await getAny(hosts, get, "/api2/json/cluster/resources?type=vm");
  if ("body" in cluster) {
    return { containers: lxcsFromResources(cluster.body), reachable: true, note: null };
  }
  const nodes = await getAny(hosts, get, "/api2/json/nodes");
  if (!("body" in nodes))
    return { containers: [], reachable: false, note: cluster.error || PVE_NOTE_DOWN };
  const names = nodeNames(nodes.body);
  const containers: DiscoveredLxc[] = [];
  for (const node of names) {
    const list = await getAny(hosts, get, `/api2/json/nodes/${encodeURIComponent(node)}/lxc`);
    if ("body" in list) containers.push(...lxcsFromNodeList(node, list.body));
  }
  return { containers, reachable: true, note: null };
}

function nodeNames(body: unknown): string[] {
  const data =
    body && typeof body === "object" && Array.isArray((body as { data?: unknown }).data)
      ? (body as { data: unknown[] }).data
      : [];
  const names: string[] = [];
  for (const row of data) {
    if (!row || typeof row !== "object") continue;
    const node = (row as { node?: unknown }).node;
    if (typeof node === "string" && node.trim()) names.push(node.trim());
  }
  return names;
}

export async function readContainer(
  hosts: readonly PinnedHost[],
  get: PveGet,
  node: string,
  vmid: number,
  timeframe: Timeframe,
): Promise<{ current: LxcCurrent | null; points: RrdPoint[] }> {
  const base = `/api2/json/nodes/${encodeURIComponent(node)}/lxc/${vmid}`;
  const [currentBody, rrdBody] = await Promise.all([
    getAny(hosts, get, `${base}/status/current`),
    getAny(hosts, get, `${base}/rrddata?timeframe=${timeframe}&cf=AVERAGE`),
  ]);
  return {
    current: "body" in currentBody ? lxcFromStatus(currentBody.body) : null,
    points: "body" in rrdBody ? samplesFromRrd(rrdBody.body) : [],
  };
}

export async function readNode(
  hosts: readonly PinnedHost[],
  get: PveGet,
  node: string,
  timeframe: Timeframe,
): Promise<{ current: NodeCurrent | null; points: NodeRrdPoint[] }> {
  const [statusBody, rrdBody] = await Promise.all([
    getAny(hosts, get, `/api2/json/nodes/${encodeURIComponent(node)}/status`),
    getAny(
      hosts,
      get,
      `/api2/json/nodes/${encodeURIComponent(node)}/rrddata?timeframe=${timeframe}&cf=AVERAGE`,
    ),
  ]);
  const current = "body" in statusBody ? nodeFromStatus(node, statusBody.body) : null;
  return {
    current,
    points: "body" in rrdBody ? nodeSamplesFromRrd(rrdBody.body, current?.cpus ?? null) : [],
  };
}
