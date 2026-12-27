/**
 * Shared rack fault for the Diagnostics nav and later notifications.
 * One set of thresholds: watcher sweep fresh at ≤90s (pings post about every 20s),
 * accelerator heartbeat live when age <150s (EdgeKit Sentinel posts about every 5s).
 * The stopped estimate guest is still swept and stays out of this set.
 * EdgeKit is a monitored host: ICMP down is a fault, and a stale or missing
 * heartbeat is a fault even when ICMP still answers.
 */

export const WATCHER_FRESH_SEC = 90;
export const ACCEL_LIVE_SEC = 150;

const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/;

const SITE: Record<string, string> = {
  node1: "Atlanta",
  node2: "Nashville",
  node3: "Busy Ranch",
  ups: "Vertiv",
  edgekit: "EdgeKit",
  palette: "Palette",
  estimate: "Estimate",
  watch: "Watch",
};

/**
 * Hosts the watcher pings that are not rack faults. Estimate is parked on purpose.
 * The QDevice (192.0.2.29) is retired; node3 is the third corosync vote, and Diagnostics
 * reads its state from Proxmox. The watcher on the rack watcher container still pings the old QDevice until
 * its host list is updated, so that stale row must not turn the nav red.
 */
const IGNORED = new Set(["estimate", "qdevice"]);

export type RackFaultHost = {
  id: string;
  name?: string;
  ip: string;
  ok: boolean;
  ms?: number | null;
};

export type RackFaultReport = {
  hosts: RackFaultHost[];
  ageSec: number | null;
};

export type HostPulse = {
  id: string;
  /** Seconds since the last heartbeat. null means the host has never posted. */
  ageSec: number | null;
};

export function accelLive(ageSec: number | null | undefined, limit = ACCEL_LIVE_SEC): boolean {
  return ageSec != null && ageSec < limit;
}

/**
 * EdgeKit fault from the checks the caller actually has.
 * Omit icmpOk when the sweep is stale. Omit pulseAgeSec when the heartbeat was not read.
 * null pulseAgeSec means it was read and is missing.
 */
export function edgekitIsFault(input: { icmpOk?: boolean; pulseAgeSec?: number | null }): boolean {
  if (input.icmpOk === false) return true;
  if (input.pulseAgeSec !== undefined && !accelLive(input.pulseAgeSec)) return true;
  return false;
}

/** Diagnostics EdgeKit row. Same rule as rackFaultDetail. */
export function edgekitHostStatus(input: {
  watcherFresh: boolean;
  ping?: { ok: boolean; ms?: number | null } | null;
  pulseAgeSec?: number | null;
}): { ok: boolean; detail: string } {
  const icmpOk = input.watcherFresh ? (input.ping ? input.ping.ok : false) : undefined;
  if (edgekitIsFault({ icmpOk, pulseAgeSec: input.pulseAgeSec })) {
    if (input.watcherFresh && input.ping && !input.ping.ok) return { ok: false, detail: "no reply" };
    if (input.watcherFresh && !input.ping) return { ok: false, detail: "missing from the sweep" };
    if (input.pulseAgeSec == null) return { ok: false, detail: "no heartbeat" };
    return { ok: false, detail: `heartbeat ${input.pulseAgeSec}s` };
  }
  if (input.watcherFresh && input.ping?.ok) {
    const ms = input.ping.ms ?? 0;
    return { ok: true, detail: ms < 1 ? `${ms.toFixed(2)} ms` : `${ms.toFixed(1)} ms` };
  }
  if (input.pulseAgeSec != null && accelLive(input.pulseAgeSec)) {
    return { ok: true, detail: `online ${input.pulseAgeSec}s` };
  }
  return { ok: true, detail: "no sweep yet" };
}

function pack(reasons: string[]): { fault: boolean; reason: string } {
  const unique: string[] = [];
  for (const reason of reasons) {
    if (reason && !unique.includes(reason)) unique.push(reason);
  }
  if (!unique.length) return { fault: false, reason: "" };
  const shown = unique.slice(0, 2).join(", ");
  return { fault: true, reason: unique.length > 2 ? `${shown} +${unique.length - 2}` : shown };
}

export function rackFaultDetail(report: RackFaultReport, pulses: HostPulse[] = []): { fault: boolean; reason: string } {
  const reasons: string[] = [];
  const fresh = report.ageSec != null && report.ageSec <= WATCHER_FRESH_SEC;
  if (!fresh) reasons.push("Rack watcher");

  let edgekitIcmpDown = false;
  if (fresh) {
    const byId = new Map<string, RackFaultHost>();
    for (const host of report.hosts) {
      if (!IPV4.test(host.ip)) continue;
      byId.set(host.id, host);
    }
    const watched = [...byId.values()].filter((h) => !IGNORED.has(h.id));
    if (!watched.length) reasons.push("Rack watcher");
    else {
      for (const host of watched) {
        if (host.ok) continue;
        reasons.push(SITE[host.id] || host.name || host.id);
        if (host.id === "edgekit") edgekitIcmpDown = true;
      }
    }
  }

  const edgekit = pulses.find((p) => p.id === "edgekit");
  if (!edgekitIcmpDown && edgekit && edgekitIsFault({ pulseAgeSec: edgekit.ageSec })) reasons.push("EdgeKit");
  return pack(reasons);
}

export function rackFault(report: RackFaultReport, pulses: HostPulse[] = []): boolean {
  return rackFaultDetail(report, pulses).fault;
}
