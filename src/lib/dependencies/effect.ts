/**
 * How a probe and a maintenance switch become a badge, a module list,
 * and the sentence a person sees instead of a crash.
 */
import { moduleTitle, MODULE_REGISTRY } from "../modules.ts";
import { volumeWritable } from "../module-files.ts";
import {
  DEPENDENCY_LABEL,
  dependencyDecls,
  type DependencyId,
  type DependencyNeed,
} from "./registry.ts";

export type DepState = "up" | "down" | "degraded" | "off" | "unchecked" | "unknown";

export type Probe = {
  id: DependencyId;
  label: string;
  state: DepState;
  /** Milliseconds, when the checker measured a round trip. */
  latencyMs: number | null;
  detail: string;
};

export type VolumeRow = { moduleId: string; status: string };

export type VolumeFit = "ready" | "missing" | "not_ready" | "unused";

export const CHECK_TIMEOUT_MS = 3_000;
export const CACHE_MS = 45_000;
export const POLL_MS = 45_000;
export const SLOW_MS = 2_000;
export const NOTICE_COOLDOWN_MS = 30 * 60 * 1000;
/** A required dependency closes a module after this many failed checks, or after it has been down this long. */
export const CONFIRM_FAILS = 3;
export const CONFIRM_DOWN_MS = 2 * 60 * 1000;

export type DownStreak = { consecutive: number; since: number | null };

export function nextDownStreak(prev: DownStreak | undefined, rawDown: boolean, now: number): DownStreak & { confirmed: boolean } {
  if (!rawDown) return { consecutive: 0, since: null, confirmed: false };
  const consecutive = (prev?.consecutive ?? 0) + 1;
  const since = prev?.since ?? now;
  const confirmed = consecutive >= CONFIRM_FAILS || now - since >= CONFIRM_DOWN_MS;
  return { consecutive, since, confirmed };
}

/** One failed check is amber. A confirmed failure stays down. The first success clears it. */
export function presentProbe(raw: Probe, confirmed: boolean): Probe {
  if (raw.state !== "down" || confirmed) return raw;
  const detail = raw.detail.replace(/\.$/, "");
  return { ...raw, state: "degraded", detail: `${detail}. Not confirmed yet.` };
}

export function confirmProbes(
  probes: readonly Probe[],
  streaks: ReadonlyMap<string, DownStreak>,
  now: number,
): { probes: Probe[]; streaks: Map<string, DownStreak> } {
  const next = new Map<string, DownStreak>();
  const out = probes.map((probe) => {
    const step = nextDownStreak(streaks.get(probe.id), probe.state === "down", now);
    next.set(probe.id, { consecutive: step.consecutive, since: step.since });
    return presentProbe(probe, step.confirmed);
  });
  return { probes: out, streaks: next };
}

export function unknownProbes(): Probe[] {
  return (Object.keys(DEPENDENCY_LABEL) as DependencyId[]).map((id) => ({
    id,
    label: DEPENDENCY_LABEL[id],
    state: "unknown",
    latencyMs: null,
    detail: "Not checked yet.",
  }));
}

/** A request serves the last poll, or unknown. It does not invent a down database. */
export function snapshotForRequest(cached: { probes: readonly Probe[]; volumes: readonly VolumeRow[] } | null): {
  probes: Probe[];
  volumes: VolumeRow[];
  volumesKnown: boolean;
} {
  if (!cached) return { probes: unknownProbes(), volumes: [], volumesKnown: false };
  return { probes: [...cached.probes], volumes: [...cached.volumes], volumesKnown: true };
}

export type NoticeAction = "notify-down" | "notify-up" | "skip" | "wait";

export function noticeDecision(
  prev: { outage: boolean; notifiedAt: number } | null,
  state: DepState,
  now: number,
  cooldownMs = NOTICE_COOLDOWN_MS,
): NoticeAction {
  const outage = state === "down";
  if (!prev) return outage ? "notify-down" : "skip";
  if (prev.outage === outage) return "skip";
  if (now - prev.notifiedAt < cooldownMs) return "wait";
  return outage ? "notify-down" : "notify-up";
}

export function volumeFit(moduleId: string, rows: readonly VolumeRow[]): VolumeFit {
  const needs = dependencyDecls(moduleId).some((d) => d.id === "file_volumes");
  if (!needs) return "unused";
  const mine = rows.filter((row) => row.moduleId === moduleId);
  if (!mine.length) return "missing";
  if (mine.some((row) => volumeWritable(row.status))) return "ready";
  return "not_ready";
}

export function dependencyBlocks(need: DependencyNeed, state: DepState): boolean {
  return need === "required" && state === "down";
}

export function volumeBlocks(need: DependencyNeed, fit: VolumeFit, subsystem: DepState, volumesKnown = true): boolean {
  if (need !== "required") return false;
  if (subsystem === "down") return true;
  if (!volumesKnown || subsystem !== "up") return false;
  return fit === "missing" || fit === "not_ready";
}

export type ModuleHit = {
  id: DependencyId;
  label: string;
  state: DepState;
  need: DependencyNeed;
  blocking: boolean;
};

export type ModuleImpact = {
  moduleId: string;
  label: string;
  blocked: boolean;
  reason: "offline" | "dependency" | null;
  title: string;
  message: string;
  hits: ModuleHit[];
};

export function unavailableCopy(
  label: string,
  reason: { kind: "offline"; note: string } | { kind: "dependency"; dependency: string; volume: boolean },
): { title: string; message: string } {
  if (reason.kind === "offline") {
    const note = reason.note.trim();
    return {
      title: `${label} is offline`,
      message: note
        ? `${label} is offline for maintenance. ${note}`
        : `${label} is offline for maintenance. An owner, admin, or IT admin can turn it back on.`,
    };
  }
  if (reason.volume) {
    return {
      title: `${label} is paused`,
      message: `${label} is paused because its file volume is not ready. Map a volume under Company Modules before files can be saved.`,
    };
  }
  return {
    title: `${label} is paused`,
    message: `${label} is paused because ${reason.dependency} is not answering. Nothing was lost. Try again in a few minutes.`,
  };
}

export function moduleImpact(
  moduleId: string,
  probes: readonly Probe[],
  volumes: readonly VolumeRow[],
  offline: { offline: boolean; note: string } | null,
  volumesKnown = true,
): ModuleImpact {
  const mod = MODULE_REGISTRY.find((row) => row.id === moduleId);
  const label = mod ? moduleTitle(mod) : moduleId;
  const byId = new Map(probes.map((probe) => [probe.id, probe]));
  const fit = volumesKnown ? volumeFit(moduleId, volumes) : "unused";
  const hits: ModuleHit[] = [];
  for (const decl of dependencyDecls(moduleId)) {
    const probe = byId.get(decl.id);
    const state = probe?.state ?? "unchecked";
    const volumeProblem =
      decl.id === "file_volumes" &&
      volumesKnown &&
      (fit === "missing" || fit === "not_ready") &&
      state === "up";
    const blocking = dependencyBlocks(decl.need, state) || volumeBlocks(decl.need, fit, state, volumesKnown);
    if (state === "up" && !volumeProblem) continue;
    if ((state === "off" || state === "unchecked" || state === "unknown") && !volumeProblem) continue;
    hits.push({
      id: decl.id,
      label: DEPENDENCY_LABEL[decl.id],
      state: volumeProblem ? "down" : state,
      need: decl.need,
      blocking,
    });
  }
  if (offline?.offline) {
    const copy = unavailableCopy(label, { kind: "offline", note: offline.note });
    return { moduleId, label, blocked: true, reason: "offline", title: copy.title, message: copy.message, hits };
  }
  const blocking = hits.find((hit) => hit.blocking);
  if (!blocking) {
    return { moduleId, label, blocked: false, reason: null, title: label, message: "", hits };
  }
  const copy = unavailableCopy(label, {
    kind: "dependency",
    dependency: blocking.label,
    volume: blocking.id === "file_volumes" && (fit === "missing" || fit === "not_ready"),
  });
  return { moduleId, label, blocked: true, reason: "dependency", title: copy.title, message: copy.message, hits };
}

export function healthBadge(impacts: readonly ModuleImpact[], probes: readonly Probe[]): {
  tone: "green" | "amber" | "red";
  lead: string | null;
} {
  const blocking = impacts.find((impact) => impact.reason === "dependency");
  if (blocking) {
    const hit = blocking.hits.find((row) => row.blocking);
    return { tone: "red", lead: hit?.label ?? blocking.label };
  }
  const weak = impacts.flatMap((impact) => impact.hits).find((hit) => hit.state === "down" || hit.state === "degraded");
  if (weak || probes.some((probe) => probe.state === "down" || probe.state === "degraded")) {
    const probe = probes.find((row) => row.state === "down" || row.state === "degraded");
    return { tone: "amber", lead: probe?.label ?? weak?.label ?? null };
  }
  if (impacts.some((impact) => impact.reason === "offline")) {
    const offline = impacts.find((impact) => impact.reason === "offline");
    return { tone: "amber", lead: offline ? `${offline.label} offline` : null };
  }
  return { tone: "green", lead: null };
}

export function holdBody(impact: ModuleImpact): { error: "unavailable"; moduleId: string; message: string } {
  return { error: "unavailable", moduleId: impact.moduleId, message: impact.message };
}
