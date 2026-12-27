/**
 * Infrastructure add-on (optional module "infrastructure"): Proxmox cluster, UPS, GPU / EdgeKit
 * accelerators, rack watcher pings and storage-host pools/volumes. Hidden in CROKPIT >
 * Company Modules -> returns null and probes nothing. Core Diagnostics never imports this.
 */
import { createServerFn } from "@tanstack/react-start";
import {
  clusterSnapshot,
  probeHost,
  type ClusterNode,
  type LiveHost,
  type StoragePool,
  type UpsReading,
} from "@/lib/cluster";
import { latestUpsReading } from "@/lib/ups";
import { ingestTokenConfigured, listDevices, type IngestDevice } from "@/lib/ingest";
import { readRackPings, type RackPing } from "@/lib/pings";
import { authMiddleware } from "@/lib/auth/middleware";
import { agentTokenConfigured, readPoolUsage } from "@/lib/storage-usage";
import { isStale } from "@/lib/storage-usage-core";
import { readVolumes, type StorageVolume } from "@/lib/storage-volumes";
import { getSql } from "@/lib/db";
import { readModuleOverrides } from "@/lib/module-status";
import { addonVisible, INFRASTRUCTURE_MODULE_ID } from "@/lib/diagnostics-core";
import { readPveCluster } from "@/lib/diag-pve.server";
import { buildClusterView, type QuorumView } from "@/lib/diag-cluster-view";
import type { ClusterGuest } from "@/lib/cluster-model";
import { filterGuests, membershipNotice, type MembershipState } from "@/lib/guest-membership-rules";

export type GuestMembershipView = {
  state: MembershipState;
  /** Software owner: may open the membership card and the non-CROK toggle. */
  owner: boolean;
  /** Non-member guests left out of `guests`. */
  hidden: number;
  notice: string | null;
};
async function assertOps(userId: string) {
  const { assertDiagnosticsRead } = await import("@/lib/install-ops.server");
  return assertDiagnosticsRead(userId);
}

export type Infrastructure = {
  name: string;
  nodes: ClusterNode[];
  guests: ClusterGuest[];
  guestSource: "proxmox" | "none";
  /** Guests are CROK members only (signed notes line). See docs/pipeline-metrics.md. */
  membership: GuestMembershipView;
  storage: StoragePool[];
  ups: UpsReading;
  live: LiveHost;
  quorum: QuorumView;
  accelerators: IngestDevice[];
  ingestToken: boolean;
  volumes: StorageVolume[];
  storageAgentToken: boolean;
  pings: RackPing[];
  pingAgeSec: number | null;
};

export const getInfrastructure = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Infrastructure | null> => {
    const softwareOwner = (await assertOps(context.userId)).softwareOwner === true;
    const sql = await getSql();
    if (!addonVisible(INFRASTRUCTURE_MODULE_ID, await readModuleOverrides(sql))) return null;
    const live = await probeHost();
    const ups = await latestUpsReading();
    const snap = clusterSnapshot(live, ups);
    const [report, pve] = await Promise.all([readRackPings(), readPveCluster()]);
    const fresh = report.ageSec != null && report.ageSec <= 90;
    const view = buildClusterView({ pve, pings: report.hosts, pingFresh: fresh, appHostname: live.hostname });
    const nodes = view.nodes;
    const { readMembership, isMember } = await import("@/lib/guest-membership.server");
    const membershipRead = pve.ok
      ? await readMembership(view.guests, { cluster: pve.status.name })
      : { state: "unverifiable" as const, cluster: "", checks: new Map() };
    const marked = view.guests.map((g) => ({ ...g, member: isMember(membershipRead, g) }));
    // Non-members never leave the server for anyone. The owner sees them on the
    // membership card (owner-only server function), not in this list.
    const visibility = { state: membershipRead.state, owner: softwareOwner, showNonMembers: false };
    const guests = filterGuests(marked, visibility);
    const membership: GuestMembershipView = {
      state: membershipRead.state,
      owner: softwareOwner,
      hidden: marked.length - guests.length,
      notice: view.guestSource === "proxmox" ? membershipNotice(visibility, marked.length - guests.length) : null,
    };
    const nodeDown = (id: string) => nodes.find((n) => n.id === id)?.status === "offline";
    const usage = await readPoolUsage();
    let volumes: StorageVolume[] = [];
    try {
      volumes = await readVolumes(sql);
    } catch {
      volumes = [];
    }
    const TB = 1024 ** 4;
    const storage = snap.storage.map((base) => {
      const u = usage.find((x) => x.card === base.id);
      const pool = u
        ? {
            ...base,
            capacityTb: u.sizeBytes / TB,
            usedTb: u.allocBytes / TB,
            reported: true,
            measuredAt: u.measuredAt,
            stale: isStale(u.measuredAt),
            health: u.health,
            status: (u.health === "ONLINE" ? "online" : u.health === "DEGRADED" ? "standby" : "offline") as typeof base.status,
          }
        : base;
      const host = pool.id === "boot" ? "node1" : pool.id === "nas" ? "node3" : "node2";
      return nodeDown(host) ? { ...pool, status: "offline" as const } : pool;
    });

    return {
        ...snap,
        name: view.name,
        nodes,
        guests,
        guestSource: view.guestSource,
        membership,
        storage,
        quorum: view.quorum,
        accelerators: await listDevices(context.userId),
        ingestToken: ingestTokenConfigured(),
        volumes,
        storageAgentToken: agentTokenConfigured(),
        pings: report.hosts,
        pingAgeSec: report.ageSec,
    };
  });
