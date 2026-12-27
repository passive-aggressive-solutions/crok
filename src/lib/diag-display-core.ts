/**
 * What Diagnostics may paint as a measurement.
 * Catalog numbers (cores on file, a sample UPS, a module that is merely planned)
 * must not look like a live probe.
 */

export function poolMemberLabel(state: string, measured: boolean | undefined): { text: string; live: boolean } {
  if (!measured) return { text: "not checked", live: false };
  return { text: state, live: true };
}

export function upsReadingVisible(live: boolean | undefined): boolean {
  return live === true;
}

export function quorumCopy(q: {
  votes: number;
  expected: number;
  quorate: boolean;
  confirmed: boolean;
  source: "proxmox" | "rack-ping" | "none";
  note: string;
}): { headline: string; detail: string } {
  if (!q.confirmed) {
    return {
      headline: "Not confirmed",
      detail: q.note || "No live source has reported quorum yet.",
    };
  }
  if (q.source === "rack-ping") {
    return { headline: q.quorate ? "Nodes reachable" : "Nodes missing", detail: q.note };
  }
  return {
    headline: q.quorate ? "Quorate" : "Not quorate",
    detail: q.note,
  };
}

export function aiLimitHint(ai: { queued: number; maxConcurrent: number; maxQueue: number }): string {
  return `${ai.queued} waiting · configured limit ${ai.maxConcurrent}, queue ${ai.maxQueue}`;
}

export function accelQueueText(live: boolean, queue: number): string {
  return live ? String(queue) : "not reporting";
}
