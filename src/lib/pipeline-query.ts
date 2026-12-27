/**
 * Pipeline screens never hand TanStack Query an undefined value. A query function that returns undefined
 * makes the screen say `["pipeline-hosts","day",false] data is undefined`. These helpers turn a missing
 * answer into an empty one with a plain sentence, and turn a raw query error into a readable message.
 * Pure: no database, no browser globals.
 */
import type { PipelineHosts, PipelineTimeline, Timeframe } from "./pipeline-core.ts";

export const HOSTS_EMPTY_NOTE = "No host activity in this range";
export const TIMELINE_EMPTY_NOTE = "No stages in this range";

export function emptyHosts(timeframe: Timeframe, note: string = HOSTS_EMPTY_NOTE): PipelineHosts {
  return {
    timeframe,
    configured: false,
    reachable: false,
    note,
    source: "none",
    containers: [],
    nodes: [],
    markers: [],
    labels: [],
  };
}

export function emptyTimeline(
  timeframe: Timeframe,
  note: string = TIMELINE_EMPTY_NOTE,
): PipelineTimeline {
  return {
    sha: "",
    timeframe,
    forgejoConfigured: false,
    forgejoNote: note,
    historyNote: null,
    stagingNote: null,
    stagingHint: null,
    changes: [],
    bars: [],
    runners: [],
    leadLabel: "—",
  };
}

function isObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/** Always a full PipelineHosts: a missing or malformed answer becomes the empty one. */
export function ensureHosts(value: unknown, timeframe: Timeframe): PipelineHosts {
  if (!isObject(value)) return emptyHosts(timeframe);
  const empty = emptyHosts(timeframe);
  const raw = value as Partial<PipelineHosts>;
  const containers = Array.isArray(raw.containers) ? raw.containers : [];
  const nodes = Array.isArray(raw.nodes) ? raw.nodes : [];
  const note =
    typeof raw.note === "string" && raw.note
      ? raw.note
      : !containers.length && !nodes.length
        ? HOSTS_EMPTY_NOTE
        : null;
  return {
    ...empty,
    ...raw,
    timeframe: raw.timeframe ?? timeframe,
    containers,
    nodes,
    markers: Array.isArray(raw.markers) ? raw.markers : [],
    labels: Array.isArray(raw.labels) ? raw.labels : [],
    note,
  } as PipelineHosts;
}

/** Always a full PipelineTimeline: a missing or malformed answer becomes the empty one. */
export function ensureTimeline(value: unknown, timeframe: Timeframe): PipelineTimeline {
  if (!isObject(value)) return emptyTimeline(timeframe);
  const raw = value as Partial<PipelineTimeline>;
  return {
    ...emptyTimeline(timeframe, ""),
    ...raw,
    forgejoNote: raw.forgejoNote ?? null,
    timeframe: raw.timeframe ?? timeframe,
    changes: Array.isArray(raw.changes) ? raw.changes : [],
    bars: Array.isArray(raw.bars) ? raw.bars : [],
    runners: Array.isArray(raw.runners) ? raw.runners : [],
  } as PipelineTimeline;
}

/**
 * A sentence for the screen. Forbidden and sign-in errors say who may open Pipeline. TanStack's own
 * "data is undefined" error and anything that quotes a query key become a plain retry message.
 */
export function queryErrorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  if (message === "forbidden" || message === "Unauthorized") {
    return "Pipeline is for the install owner or an admin of that shop.";
  }
  if (!message) return "Pipeline could not be read. Try again in a moment.";
  if (
    /query data cannot be undefined|data is undefined|affected query key|\[\s*"pipeline-/i.test(
      message,
    )
  ) {
    return "Pipeline did not get an answer from the server. Try again in a moment.";
  }
  // Keep it to one readable line.
  const first = message.split("\n")[0]!.trim();
  return first.length > 200 ? `${first.slice(0, 197)}...` : first;
}
