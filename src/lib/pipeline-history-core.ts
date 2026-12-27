/**
 * Pure rules for Pipeline > Timeline: one chart for what is running now (Live) and what ran before
 * (Day, Week, 30d). No database, no browser globals, so tests and the browser can load it.
 *
 * - Live %: elapsed time over the median of the same stage in past runs, capped at 99% and labelled
 *   "est.", until the stage's real end arrives (then 100%). A reported progress value beats the
 *   estimate. No history for a stage means elapsed time only, no %.
 * - Patterns: each stage's duration against that stage's median: normal, slower (over 1.5x) or much
 *   slower (over 2x).
 * - Viewport: Live follows now; panning back stops following; "Back to live" resumes.
 */
import {
  LANE_ORDER,
  formatLead,
  formatStageSpan,
  sameSha,
  type PostDeployBackupStatus,
  type StageBar,
  type StageEvent,
  type StageLane,
} from "./pipeline-core.ts";
import type { LiveBoard, LiveChange, LiveStageId, LiveStageState } from "./pipeline-live-core.ts";

export const HISTORY_RANGES = ["live", "day", "week", "30d"] as const;
export type HistoryRange = (typeof HISTORY_RANGES)[number];

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** How much time each preset shows across the chart. */
export const RANGE_SPAN_MS: Record<HistoryRange, number> = {
  live: 3 * HOUR,
  day: DAY,
  week: 7 * DAY,
  "30d": 30 * DAY,
};

export const RANGE_LABEL: Record<HistoryRange, string> = {
  live: "Live",
  day: "Day",
  week: "Week",
  "30d": "30d",
};

/** Most changes the server builds for one range. */
export const RANGE_RUN_LIMIT: Record<HistoryRange, number> = {
  live: 12,
  day: 24,
  week: 60,
  "30d": 120,
};

/** Past runs that feed the Live estimate (the median of each stage). */
export const BASELINE_RUNS = 30;

/** The estimate never claims a finished stage. 100% only comes from a real end. */
export const ESTIMATE_CAP = 99;
export const SLOWER_RATIO = 1.5;
export const MUCH_SLOWER_RATIO = 2;
/** Fewer samples than this in range and Patterns falls back to the long-run median. */
export const MIN_RANGE_SAMPLES = 3;
/** Fewer samples than this and the trend says "n/a". */
export const MIN_TREND_SAMPLES = 4;

/**
 * Lanes left out of medians, estimates and Patterns. "PR opened" and "Merge" are moments, the merge
 * wait is idle (never colored as work), and the post-deploy backup is the nightly dump.
 */
export const PATTERN_EXCLUDED = new Set<StageLane>(["pr", "merge", "wait-merge", "post-backup"]);

export type HistoryRun = {
  sha: string;
  shortSha: string;
  title: string;
  prNumber: number | null;
  bars: StageBar[];
  leadMinutes: number | null;
  leadLabel: string;
  backup: PostDeployBackupStatus;
  /** True for a change only the Live stream knows about (not deployed yet). */
  liveOnly?: boolean;
  /** The Live card word (Running, Deployed, Superseded, Closed, Idle...). Empty for history only. */
  stateWord?: string;
  /** Still has work to do. */
  active?: boolean;
};

export type StageBaseline = {
  lane: StageLane;
  medianMs: number | null;
  p90Ms: number | null;
  samples: number;
};

export type PipelineHistory = {
  range: HistoryRange;
  /** End of the window the server read. null means now. */
  until: string | null;
  generatedAt: string;
  forgejoConfigured: boolean;
  forgejoNote: string | null;
  historyNote: string | null;
  runs: HistoryRun[];
  /** Per-stage medians over the last BASELINE_RUNS changes, for the Live estimate. */
  baseline: StageBaseline[];
};

export function emptyHistory(range: HistoryRange, note: string | null = null): PipelineHistory {
  return {
    range,
    until: null,
    generatedAt: new Date(0).toISOString(),
    forgejoConfigured: false,
    forgejoNote: note,
    historyNote: null,
    runs: [],
    baseline: [],
  };
}

export function isHistoryRange(value: unknown): value is HistoryRange {
  return typeof value === "string" && (HISTORY_RANGES as readonly string[]).includes(value);
}

/** Always a full PipelineHistory: a missing or malformed answer becomes the empty one. */
export function ensureHistory(value: unknown, range: HistoryRange): PipelineHistory {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return emptyHistory(range, "No stages in this range");
  }
  const raw = value as Partial<PipelineHistory>;
  return {
    ...emptyHistory(range),
    ...raw,
    range: isHistoryRange(raw.range) ? raw.range : range,
    forgejoNote: raw.forgejoNote ?? null,
    historyNote: raw.historyNote ?? null,
    runs: Array.isArray(raw.runs)
      ? raw.runs.map((run) => ({ ...run, bars: Array.isArray(run.bars) ? run.bars : [] }))
      : [],
    baseline: Array.isArray(raw.baseline) ? raw.baseline : [],
  };
}

// ---------------------------------------------------------------------------------------------
// Stage events: only real changes

/**
 * Deploy-script stage events whose commit matches a known pull request merge or head commit, or a
 * recorded deploy. Anything else (for example a hand-posted test event with sha 0000000) never
 * reaches the chart. Nothing is deleted; the rows stay in the table.
 */
export function knownStageEvents(
  events: readonly StageEvent[],
  knownShas: readonly string[],
): StageEvent[] {
  const known = knownShas.map((sha) => sha.trim().toLowerCase()).filter((sha) => sha.length >= 7);
  return events.filter((event) => {
    const sha = (event.sha ?? "").trim().toLowerCase();
    if (!/^[0-9a-f]{7,40}$/.test(sha) || /^0+$/.test(sha)) return false;
    return known.some((item) => sameSha(item, sha));
  });
}

// ---------------------------------------------------------------------------------------------
// Statistics

/** Middle value; the mean of the two middle values for an even count. null for none. */
export function median(values: readonly number[]): number | null {
  const list = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!list.length) return null;
  const mid = Math.floor(list.length / 2);
  return list.length % 2 ? list[mid]! : (list[mid - 1]! + list[mid]!) / 2;
}

/** Nearest-rank percentile (p in 0..100): the smallest value with at least p% at or below it. */
export function percentile(values: readonly number[], p: number): number | null {
  const list = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!list.length) return null;
  const rank = Math.ceil((Math.min(Math.max(p, 0), 100) / 100) * list.length);
  return list[Math.max(rank - 1, 0)]!;
}

export function p90(values: readonly number[]): number | null {
  return percentile(values, 90);
}

const ms = (iso: string | null | undefined): number => (iso ? Date.parse(iso) : NaN);

/**
 * How long one stage took in one run: first start to last end of that lane's work bars (parallel
 * CI jobs count once). null while any bar in the lane is still open, when a bar failed, was skipped
 * or rolled back, or when the lane only holds moments (start equals end).
 */
export function laneDurationMs(bars: readonly StageBar[], lane: StageLane): number | null {
  const mine = bars.filter((bar) => bar.lane === lane && bar.kind !== "idle");
  if (!mine.length) return null;
  if (mine.some((bar) => bar.end === null || bar.status === "running")) return null;
  if (mine.some((bar) => bar.status !== "ok" && bar.status !== "unknown")) return null;
  const start = Math.min(...mine.map((bar) => ms(bar.start)));
  const end = Math.max(...mine.map((bar) => ms(bar.end)));
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return null;
  return end - start;
}

/** When a lane started in a run (its earliest bar), for ordering samples by time. */
export function laneStartMs(bars: readonly StageBar[], lane: StageLane): number | null {
  const starts = bars
    .filter((bar) => bar.lane === lane && bar.kind !== "idle")
    .map((bar) => ms(bar.start))
    .filter(Number.isFinite);
  return starts.length ? Math.min(...starts) : null;
}

export function patternLanes(): StageLane[] {
  return LANE_ORDER.map((lane) => lane.id).filter((id) => !PATTERN_EXCLUDED.has(id));
}

export type StageSample = { sha: string; lane: StageLane; durationMs: number; startMs: number };

/** Every finished, successful stage duration in these runs, oldest first. */
export function stageSamples(
  runs: readonly Pick<HistoryRun, "sha" | "bars">[],
  options: { excludeSha?: string } = {},
): StageSample[] {
  const out: StageSample[] = [];
  for (const run of runs) {
    if (options.excludeSha && sameSha(run.sha, options.excludeSha)) continue;
    for (const lane of patternLanes()) {
      const durationMs = laneDurationMs(run.bars, lane);
      const startMs = laneStartMs(run.bars, lane);
      if (durationMs == null || startMs == null) continue;
      out.push({ sha: run.sha, lane, durationMs, startMs });
    }
  }
  return out.sort((a, b) => a.startMs - b.startMs);
}

export function stageBaseline(
  runs: readonly Pick<HistoryRun, "sha" | "bars">[],
  options: { excludeSha?: string } = {},
): StageBaseline[] {
  const samples = stageSamples(runs, options);
  return patternLanes()
    .map((lane) => {
      const values = samples.filter((s) => s.lane === lane).map((s) => s.durationMs);
      return { lane, medianMs: median(values), p90Ms: p90(values), samples: values.length };
    })
    .filter((row) => row.samples > 0);
}

// ---------------------------------------------------------------------------------------------
// Live %

export type LiveProgress =
  | { kind: "done"; pct: 100 }
  | { kind: "reported"; pct: number }
  | { kind: "estimate"; pct: number }
  | { kind: "elapsed"; elapsedMs: number };

/**
 * Progress for one stage bar.
 * - A real end: 100%.
 * - A reported progress value (from deploy events, when they carry one): that value, never 100% before the end.
 * - A median from past runs: elapsed / median, capped at 99%, marked as an estimate.
 * - Otherwise: elapsed time only.
 */
export function liveProgress(input: {
  startMs: number;
  endMs: number | null;
  nowMs: number;
  medianMs: number | null;
  reportedPct?: number | null;
}): LiveProgress {
  if (input.endMs != null && Number.isFinite(input.endMs)) return { kind: "done", pct: 100 };
  const elapsedMs = Math.max(0, input.nowMs - input.startMs);
  if (input.reportedPct != null && Number.isFinite(input.reportedPct)) {
    return {
      kind: "reported",
      pct: Math.min(ESTIMATE_CAP, Math.max(0, Math.floor(input.reportedPct))),
    };
  }
  if (input.medianMs != null && input.medianMs > 0) {
    const pct = Math.floor((elapsedMs / input.medianMs) * 100);
    return { kind: "estimate", pct: Math.min(ESTIMATE_CAP, Math.max(0, pct)) };
  }
  return { kind: "elapsed", elapsedMs };
}

export function progressLabel(progress: LiveProgress): string {
  if (progress.kind === "done") return "100%";
  if (progress.kind === "reported") return progress.pct + "%";
  if (progress.kind === "estimate") return progress.pct + "% est.";
  return formatMs(progress.elapsedMs);
}

// ---------------------------------------------------------------------------------------------
// Patterns

export type PatternBand = "normal" | "slower" | "much-slower";

export const BAND_LABEL: Record<PatternBand, string> = {
  normal: "Normal",
  slower: "Slower (over 1.5×)",
  "much-slower": "Much slower (over 2×)",
};

/** null when there is no usable median. Exactly 1.5x is still normal; exactly 2x is still slower. */
export function patternBand(
  durationMs: number | null,
  medianMs: number | null,
): PatternBand | null {
  if (durationMs == null || medianMs == null || !(medianMs > 0) || !Number.isFinite(durationMs)) {
    return null;
  }
  const ratio = durationMs / medianMs;
  if (ratio > MUCH_SLOWER_RATIO) return "much-slower";
  if (ratio > SLOWER_RATIO) return "slower";
  return "normal";
}

/**
 * The median each stage is compared with: the runs in range when there are at least
 * MIN_RANGE_SAMPLES of them, otherwise the long-run baseline.
 */
export function patternMedians(
  runs: readonly Pick<HistoryRun, "sha" | "bars">[],
  baseline: readonly StageBaseline[] = [],
): Map<StageLane, number> {
  const samples = stageSamples(runs);
  const out = new Map<StageLane, number>();
  for (const lane of patternLanes()) {
    const values = samples.filter((s) => s.lane === lane).map((s) => s.durationMs);
    const own = values.length >= MIN_RANGE_SAMPLES ? median(values) : null;
    const fallback = baseline.find((row) => row.lane === lane)?.medianMs ?? null;
    const chosen = own ?? fallback ?? median(values);
    if (chosen != null && chosen > 0) out.set(lane, chosen);
  }
  return out;
}

export type Trend = "slower" | "faster" | "steady" | "n/a";

/** Newer half against older half. Over 1.2x is slower, under 1/1.2 is faster. */
export function stageTrend(durationsOldestFirst: readonly number[]): {
  trend: Trend;
  ratio: number | null;
} {
  if (durationsOldestFirst.length < MIN_TREND_SAMPLES) return { trend: "n/a", ratio: null };
  const half = Math.floor(durationsOldestFirst.length / 2);
  const older = median(durationsOldestFirst.slice(0, half));
  const newer = median(durationsOldestFirst.slice(durationsOldestFirst.length - half));
  if (older == null || newer == null || !(older > 0)) return { trend: "n/a", ratio: null };
  const ratio = newer / older;
  if (ratio > 1.2) return { trend: "slower", ratio };
  if (ratio < 1 / 1.2) return { trend: "faster", ratio };
  return { trend: "steady", ratio };
}

export type StageSummaryRow = {
  lane: StageLane;
  label: string;
  runs: number;
  medianMs: number | null;
  p90Ms: number | null;
  slowestMs: number | null;
  slowestSha: string;
  /** Runs in range over 1.5x the stage median. */
  slowCount: number;
  trend: Trend;
  trendRatio: number | null;
};

export function stageSummary(
  runs: readonly Pick<HistoryRun, "sha" | "bars">[],
  baseline: readonly StageBaseline[] = [],
): StageSummaryRow[] {
  const samples = stageSamples(runs);
  const medians = patternMedians(runs, baseline);
  const rows: StageSummaryRow[] = [];
  for (const lane of LANE_ORDER) {
    if (PATTERN_EXCLUDED.has(lane.id)) continue;
    const mine = samples.filter((s) => s.lane === lane.id);
    if (!mine.length) continue;
    const values = mine.map((s) => s.durationMs);
    const slowest = mine.reduce((a, b) => (b.durationMs > a.durationMs ? b : a));
    const ref = medians.get(lane.id) ?? null;
    const slowCount = mine.filter((s) => {
      const band = patternBand(s.durationMs, ref);
      return band === "slower" || band === "much-slower";
    }).length;
    const { trend, ratio } = stageTrend(values);
    rows.push({
      lane: lane.id,
      label: lane.label,
      runs: mine.length,
      medianMs: median(values),
      p90Ms: p90(values),
      slowestMs: slowest.durationMs,
      slowestSha: slowest.sha,
      slowCount,
      trend,
      trendRatio: ratio,
    });
  }
  return rows;
}

export type SummarySortKey =
  "lane" | "runs" | "medianMs" | "p90Ms" | "slowestMs" | "slowCount" | "trend";

const TREND_RANK: Record<Trend, number> = { slower: 3, steady: 2, faster: 1, "n/a": 0 };
const LANE_RANK = new Map(LANE_ORDER.map((lane, index) => [lane.id, index]));
const laneRank = (lane: StageLane): number => LANE_RANK.get(lane) ?? 99;

/** Sorted copy. "lane" keeps the pipeline's own order. Missing values sort last either way. */
export function sortSummary(
  rows: readonly StageSummaryRow[],
  key: SummarySortKey,
  dir: "asc" | "desc",
): StageSummaryRow[] {
  const value = (row: StageSummaryRow): number | null => {
    if (key === "lane") return laneRank(row.lane);
    if (key === "trend") return row.trend === "n/a" ? null : TREND_RANK[row.trend];
    return row[key];
  };
  const sign = dir === "asc" ? 1 : -1;
  return [...rows].sort((a, b) => {
    const left = value(a);
    const right = value(b);
    if (left == null && right == null) return laneRank(a.lane) - laneRank(b.lane);
    if (left == null) return 1;
    if (right == null) return -1;
    return (left - right) * sign || laneRank(a.lane) - laneRank(b.lane);
  });
}

export function formatMs(value: number | null): string {
  if (value == null || !Number.isFinite(value)) return "—";
  return formatStageSpan(new Date(0).toISOString(), new Date(value).toISOString());
}

// ---------------------------------------------------------------------------------------------
// Viewport: follow live, pan, zoom

export type Viewport = {
  range: HistoryRange;
  /** Width of the window, ms. */
  span: number;
  /** Right edge, ms. Ignored while following: the right edge is now. */
  end: number;
  following: boolean;
};

export function viewportFor(range: HistoryRange, nowMs: number): Viewport {
  return { range, span: RANGE_SPAN_MS[range], end: nowMs, following: true };
}

/** The window to draw at this moment. Following pins the right edge (the Live edge) to now. */
export function currentWindow(view: Viewport, nowMs: number): { start: number; end: number } {
  const end = view.following ? nowMs : Math.min(view.end, nowMs);
  return { start: end - view.span, end };
}

/** Pan by deltaMs (negative is back in time). Going back stops following; reaching now resumes. */
export function panViewport(view: Viewport, deltaMs: number, nowMs: number): Viewport {
  const from = currentWindow(view, nowMs).end;
  const end = Math.min(from + deltaMs, nowMs);
  if (deltaMs >= 0 && end >= nowMs) return { ...view, end: nowMs, following: true };
  return { ...view, end, following: false };
}

export function backToLive(view: Viewport, nowMs: number): Viewport {
  return { ...view, end: nowMs, following: true };
}

/** A preset changes the width. A view panned back stays centered where it was looking. */
export function setRange(view: Viewport, range: HistoryRange, nowMs: number): Viewport {
  const span = RANGE_SPAN_MS[range];
  if (view.following || range === "live") return { range, span, end: nowMs, following: true };
  const center = currentWindow(view, nowMs).end - view.span / 2;
  const end = Math.min(center + span / 2, nowMs);
  return { range, span, end, following: end >= nowMs };
}

/** Zoom onto one change: its own work from first to last bar, the backup left out. */
export function zoomToRun(view: Viewport, run: Pick<HistoryRun, "bars">, nowMs: number): Viewport {
  const times = run.bars
    .filter((bar) => bar.lane !== "post-backup")
    .flatMap((bar) => [ms(bar.start), bar.end ? ms(bar.end) : nowMs])
    .filter(Number.isFinite);
  if (!times.length) return view;
  const min = Math.min(...times);
  const max = Math.max(...times);
  const span = Math.max((max - min) * 1.1, 10 * 60_000);
  const end = Math.min(max + (span - (max - min)) / 2, nowMs);
  return { ...view, span, end, following: end >= nowMs };
}

/** The "until" sent to the server: null while following, else the right edge rounded up to the hour. */
export function fetchUntil(view: Viewport, nowMs: number): string | null {
  if (view.following) return null;
  const end = currentWindow(view, nowMs).end;
  const rounded = Math.ceil(end / HOUR) * HOUR;
  if (rounded >= nowMs) return null;
  return new Date(rounded).toISOString();
}

/** Axis ticks spread evenly across the window, left to right. */
export function windowTicks(start: number, end: number, count = 5): { part: number; t: number }[] {
  const out: { part: number; t: number }[] = [];
  for (let i = 0; i < count; i++) {
    const part = count === 1 ? 0 : i / (count - 1);
    out.push({ part, t: start + (end - start) * part });
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Live stream on the same chart

/** Where each Live-board step sits on the stage lanes. */
export const LIVE_STAGE_LANE: Record<LiveStageId, StageLane> = {
  coder: "coder",
  intake: "pr",
  "forgejo-pr": "pr",
  "ci-schema": "ci",
  "ci-typecheck": "ci",
  "ci-tests-1": "ci",
  "ci-tests-2": "ci",
  "ci-tests-3": "ci",
  "ci-build": "ci",
  "ci-gate": "ci",
  "ci-security": "ci",
  merge: "merge",
  deb: "deb",
  "staging-dump": "staging-dump",
  "staging-install": "staging-install",
  "prod-dump": "prod-dump",
  "prod-install": "prod-install",
  "post-backup": "post-backup",
};

const MOMENT_STAGES = new Set<LiveStageId>(["intake", "forgejo-pr", "merge"]);

/**
 * One Live-board step as a chart bar. Only what was really reported is drawn:
 * - running: from its real start, open (it grows to now);
 * - passed or failed with a finish time: start to finish;
 * - passed with no finish time: a moment at its start, marked so (never stretched to look done);
 * - waiting or not reported: no bar (the card shows it struck through).
 */
export function liveStageBar(change: LiveChange, stage: LiveStageState): StageBar | null {
  if (!stage.at) return null;
  const lane = LIVE_STAGE_LANE[stage.id];
  if (!lane) return null;
  const base = {
    lane,
    key: "live-" + change.key + "-" + stage.id,
    label: stage.label,
    detail: [stage.statusLabel, stage.originLabel, stage.detail].filter(Boolean).join(" · "),
    runner: "",
    start: stage.at,
  };
  if (stage.status === "running") {
    return { ...base, end: null, status: "running", hint: "Live: still running" };
  }
  if (stage.status === "passed" || stage.status === "failed") {
    const status = stage.status === "passed" ? "ok" : "failed";
    if (stage.finishedAt) return { ...base, end: stage.finishedAt, status, hint: "" };
    return {
      ...base,
      end: stage.at,
      status,
      hint: MOMENT_STAGES.has(stage.id) ? "" : "Only the start was reported",
    };
  }
  return null;
}

const runForChange = (runs: readonly HistoryRun[], change: LiveChange): HistoryRun | undefined =>
  runs.find(
    (run) =>
      (change.historySha && sameSha(run.sha, change.historySha)) ||
      (change.sha && sameSha(run.sha, change.sha)),
  );

/**
 * History runs plus what the Live stream knows now. A lane the server already drew for that change
 * is kept as is; the stream only adds lanes history has not recorded yet (a running step, or a
 * change that has not been deployed). The Live card's word rides along for the tooltip.
 */
export function mergeLive(runs: readonly HistoryRun[], board: LiveBoard | null): HistoryRun[] {
  const out = runs.map((run) => ({ ...run, bars: [...run.bars] }));
  if (!board) return out;
  for (const change of board.changes) {
    const bars = change.stages
      .map((stage) => liveStageBar(change, stage))
      .filter((bar): bar is StageBar => bar !== null);
    const hit = runForChange(out, change);
    if (hit) {
      const recorded = new Set(hit.bars.map((bar) => bar.lane));
      hit.bars.push(...bars.filter((bar) => !recorded.has(bar.lane)));
      hit.stateWord = change.stateWord;
      hit.active = change.active;
      continue;
    }
    if (!bars.length) continue;
    out.push({
      sha: change.historySha || change.sha,
      shortSha: change.shortSha,
      title: change.title,
      prNumber: change.prNumber,
      bars,
      leadMinutes: null,
      leadLabel: formatLead(null),
      backup: { state: "none", installedAt: null, at: null },
      liveOnly: true,
      stateWord: change.stateWord,
      active: change.active,
    });
  }
  return out;
}

/** Any bar still open (drawn to now). */
export function hasOpenBar(runs: readonly Pick<HistoryRun, "bars">[]): boolean {
  return runs.some((run) => run.bars.some((bar) => bar.end === null && bar.status === "running"));
}

/** A short key that changes whenever the Live stream reports something, to refresh history then. */
export function liveSignature(board: LiveBoard | null): string {
  if (!board) return "";
  return [
    board.counters.lastDeployAt ?? "",
    ...board.changes.map(
      (change) => change.key + ":" + change.stateWord + ":" + (change.updatedAt ?? ""),
    ),
  ].join("|");
}

/** Bars that overlap [start, end]. An open bar reaches now. */
export function barsInWindow<T extends Pick<StageBar, "start" | "end">>(
  bars: readonly T[],
  start: number,
  end: number,
  nowMs: number,
): T[] {
  return bars.filter((bar) => {
    const s = ms(bar.start);
    const e = bar.end ? ms(bar.end) : nowMs;
    return Number.isFinite(s) && s <= end && (Number.isFinite(e) ? e : s) >= start;
  });
}

/** Rows within one lane so bars never overlap: each bar goes on the first row where it fits. */
export function packLaneBars<T extends Pick<StageBar, "start" | "end">>(
  bars: readonly T[],
  nowMs: number,
): T[][] {
  const rows: T[][] = [];
  const sorted = [...bars].sort((a, b) => ms(a.start) - ms(b.start));
  for (const bar of sorted) {
    const start = ms(bar.start);
    const row = rows.find((list) => {
      const last = list[list.length - 1]!;
      return start >= (last.end ? ms(last.end) : nowMs);
    });
    if (row) row.push(bar);
    else rows.push([bar]);
  }
  return rows;
}
