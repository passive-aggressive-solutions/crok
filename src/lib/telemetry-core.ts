/**
 * Pure helpers for the hardware telemetry charts (power, temperature, MLA): range windows,
 * bucket sizing, which table to read, picking series out of a sentinel snapshot, and splitting
 * buckets into drawable segments. No DB or React here so it can be unit tested.
 */

export type TelemetryBucket = { t: number; avg: number; min: number; max: number; n: number };

export const TELEMETRY_WINDOWS = [
  { label: "5m", minutes: 5 },
  { label: "15m", minutes: 15 },
  { label: "1h", minutes: 60 },
  { label: "6h", minutes: 360 },
  { label: "24h", minutes: 1440 },
  { label: "7d", minutes: 10080 },
  { label: "30d", minutes: 43200 },
] as const;

export const MAX_WINDOW_MINUTES = 43200;
/** Ranges this long or longer read the per-minute rollup instead of raw rows. */
export const ROLLUP_FROM_MINUTES = 10080;
export const RAW_KEEP_DAYS = 7;
export const ROLLUP_KEEP_DAYS = 90;

/**
 * Worst-case seconds between posts. The GPU timer is a fixed 10s start-to-start
 * interval plus nvidia-smi and the POST, so samples land about every 11–15s.
 * Modalix Sentinel posts about every 5s.
 */
export const POST_CADENCE_SEC: Record<"gpu" | "edgekit", number> = { gpu: 15, edgekit: 5 };

/**
 * Bucket width (seconds). Short ranges stay near 5s so a fast device still draws
 * a dense line. A slower device (the GPU) never uses a bucket finer than its
 * posting cadence, or the empty buckets between posts split the line.
 */
export function bucketSecondsFor(minutes: number, cadenceSec = 0): number {
  let sec: number;
  if (minutes <= 15) sec = 5;
  else if (minutes <= 60) sec = 15;
  else if (minutes <= 360) sec = 60;
  else if (minutes <= 1440) sec = 300;
  else if (minutes <= 10080) sec = 1800;
  else sec = 7200;
  if (cadenceSec > sec) sec = cadenceSec;
  return sec;
}

export function useRollupFor(minutes: number): boolean {
  return minutes >= ROLLUP_FROM_MINUTES;
}

/** Metric keys stored in sentinel_samples / the rollup. `power_w` lives in ingest_samples. */
export const METRIC_POWER = "power_w";
export const METRIC_BOARD_TEMP = "board_temp_c";
export const METRIC_MLA_TEMP = "mla_temp_c";
export const METRIC_GPU_TEMP = "gpu_temp_c";
export const METRIC_MLA_PREFIX = "mla:";
export const KNOWN_METRICS = [METRIC_POWER, METRIC_BOARD_TEMP, METRIC_MLA_TEMP, METRIC_GPU_TEMP] as const;

type SnapLike = {
  metrics?: Array<{ key: string; label?: string; group?: string; unit?: string }>;
  latest?: { values?: Record<string, number | null> };
};

const TEMP_UNITS = new Set(["c", "°c", "celsius", "degc"]);
const MAX_MLA_SERIES = 8;

/**
 * Readings to keep from one sentinel snapshot: the hottest board sensor, the hottest MLA sensor
 * (same split as scripts/sentinel-push.py), and up to 8 non-temperature MLA metrics as `mla:<key>`.
 */
export function sentinelSeries(snap: SnapLike | null | undefined): Record<string, number> {
  const out: Record<string, number> = {};
  const values = snap?.latest?.values ?? {};
  const byKey = new Map((snap?.metrics ?? []).map((m) => [m.key, m]));
  let board: number | null = null;
  let mla: number | null = null;
  let extra = 0;
  for (const [key, val] of Object.entries(values)) {
    if (typeof val !== "number" || !Number.isFinite(val)) continue;
    const meta = byKey.get(key);
    const unit = String(meta?.unit ?? "").toLowerCase();
    const group = String(meta?.group ?? "").toLowerCase();
    const blob = `${key} ${meta?.label ?? ""} ${group}`.toLowerCase();
    const isMla = group.includes("mla") || key.startsWith("rtsn_");
    const isTemp = TEMP_UNITS.has(unit) || blob.includes("temp");
    if (isTemp) {
      if (isMla) mla = mla == null ? val : Math.max(mla, val);
      else board = board == null ? val : Math.max(board, val);
    } else if (isMla && extra < MAX_MLA_SERIES && /^[\w.-]{1,60}$/.test(key)) {
      out[`${METRIC_MLA_PREFIX}${key}`] = val;
      extra++;
    }
  }
  if (board != null) out[METRIC_BOARD_TEMP] = board;
  if (mla != null) out[METRIC_MLA_TEMP] = mla;
  return out;
}

/** Allowed metric keys for a history request (keeps arbitrary strings out of queries). */
export function validMetricKey(key: string): boolean {
  return (KNOWN_METRICS as readonly string[]).includes(key) || /^mla:[\w.-]{1,60}$/.test(key);
}

/**
 * Split buckets only when the hole is wider than ~2.5 steps. The step is the
 * larger of the bucket and the device's posting cadence, so a GPU sample every
 * ~15s stays one line inside a 5s bucket (2.5 × 5s = 12.5s would otherwise dash it).
 */
export function segmentBuckets(
  points: TelemetryBucket[],
  bucketSec: number,
  cadenceSec = 0,
): TelemetryBucket[][] {
  const gapMs = Math.max(bucketSec, cadenceSec) * 1000 * 2.5;
  const segs: TelemetryBucket[][] = [];
  let cur: TelemetryBucket[] = [];
  for (const p of points) {
    const prev = cur[cur.length - 1];
    if (prev && p.t - prev.t > gapMs) {
      segs.push(cur);
      cur = [];
    }
    cur.push(p);
  }
  if (cur.length) segs.push(cur);
  return segs;
}

/** True when the line is drawn as more than one piece (a real hole in the samples). */
export function hasPointGap(points: TelemetryBucket[], bucketSec: number, cadenceSec = 0): boolean {
  return segmentBuckets(points, bucketSec, cadenceSec).length > 1;
}

export function bucketWidthLabel(sec: number): string {
  if (sec < 60) return `${sec}s`;
  if (sec < 3600) return `${sec / 60} min`;
  return `${sec / 3600} h`;
}

/** Footnote under the charts. The missing-readings sentence is only true when a break is drawn. */
export function telemetryFootnote(bucketSec: number, hasBreak: boolean): string {
  const base = `Line is the average per ${bucketWidthLabel(bucketSec)}, the band is min to max.`;
  return hasBreak ? `${base} A break means no readings arrived.` : base;
}

/**
 * Y axis for one chart. Power is pinned at 0. Other series get 10% padding, but
 * the padded minimum never goes below 0 (MLA memory was drawing a negative axis).
 */
export function chartYDomain(mins: number[], maxes: number[], zeroBased: boolean): { yMin: number; yMax: number } {
  const hi = maxes.length ? Math.max(...maxes) : 10;
  const lo = zeroBased || !mins.length ? 0 : Math.min(...mins);
  const pad = zeroBased ? 0 : Math.max(1, (hi - lo) * 0.1);
  const yMin = Math.max(0, zeroBased ? 0 : lo - pad);
  const yMax = Math.max(yMin + 1, zeroBased ? Math.max(hi, 1) * 1.1 : hi + pad);
  return { yMin, yMax };
}

/** Chart title for one non-temperature MLA series. Opaque shorts like MLAMB are not prefixed. */
export function mlaChartLabel(
  key: string,
  meta?: { label?: string; short?: string; unit?: string } | null,
): string {
  const bare = key.startsWith(METRIC_MLA_PREFIX) ? key.slice(METRIC_MLA_PREFIX.length) : key;
  const label = (meta?.label || "").trim();
  const short = (meta?.short || "").trim();
  const unit = (meta?.unit || "").trim();
  const blob = `${bare} ${label} ${short} ${unit}`.toLowerCase();
  if (blob.includes("mem") || blob.includes("mlamb")) return "MLA memory (MB)";
  const raw = label || short || bare;
  const name = raw.replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim();
  if (/^mla\b/i.test(name)) return name;
  return `MLA ${name}`;
}

/** Modalix session watts carried on the device payload (not the selected chart window). */
export function sinceBootWatts(avgW: number, peakW: number): string {
  const parts: string[] = [];
  if (avgW > 0) parts.push(`avg ${avgW.toFixed(1)} W since boot`);
  if (peakW > 0) parts.push(`peak ${peakW.toFixed(1)} W since boot`);
  return parts.join(" · ");
}

/** Window stats already formatted with their unit. */
export function rangeSummary(avg: string, peak: string): string {
  return `avg ${avg} · peak ${peak} for range`;
}

const GPU_AWAITING = "Awaiting first heartbeat from NODE-1 24GB GPU";

/**
 * Offline GPU copy. A missing seenAt is the first heartbeat. A prior seenAt
 * names the last one; the clock text is supplied by the caller in the device zone.
 */
export function gpuHeartbeatNote(input: {
  live: boolean;
  seenAt?: string | null;
  seenLabel?: string | null;
}): string {
  if (input.live) return "";
  if (!input.seenAt) return GPU_AWAITING;
  if (!input.seenLabel) return "No heartbeat since …";
  return `No heartbeat since ${input.seenLabel}`;
}

/** Card note: keep the server copy until a prior heartbeat needs a device-local clock. */
export function gpuCardNote(input: {
  live: boolean;
  note: string;
  seenAt?: string | null;
  seenLabel?: string | null;
}): string {
  if (!input.live && input.seenAt) {
    return gpuHeartbeatNote({ live: false, seenAt: input.seenAt, seenLabel: input.seenLabel });
  }
  return input.note;
}

/**
 * Device wall time for a last-seen instant. No timeZone option, so the runtime
 * cannot substitute UTC or a shop zone for the viewer's clock.
 */
export function formatDeviceStamp(at: Date): string {
  return at
    .toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })
    .replace(/[\u202f\u00a0]/g, " ");
}

/** This POST carried a Sentinel document long enough to be a real snapshot. */
export function hasFreshSentinel(stats: { sentinelJson?: unknown } | null | undefined): boolean {
  const raw = stats?.sentinelJson;
  return typeof raw === "string" && raw.length >= 8;
}

/**
 * Modalix heartbeat with no new snapshot keeps the last document on the card.
 * `stale` means those values must not be inserted again under a new timestamp.
 */
export function carryForwardSentinel(
  incoming: Record<string, string | number>,
  previous: Record<string, string | number> | null | undefined,
): { stats: Record<string, string | number>; stale: boolean } {
  if (hasFreshSentinel(incoming)) return { stats: incoming, stale: false };
  const oldJson = previous?.sentinelJson;
  if (typeof oldJson !== "string" || oldJson.length < 8) return { stats: incoming, stale: false };
  const stats: Record<string, string | number> = { ...incoming, sentinelJson: oldJson, sentinelStale: 1 };
  if (!stats.metricCount && previous?.metricCount) stats.metricCount = previous.metricCount;
  if (!stats.powerAvgW && previous?.powerAvgW) stats.powerAvgW = previous.powerAvgW;
  if (!stats.powerPeakW && previous?.powerPeakW) stats.powerPeakW = previous.powerPeakW;
  if (!stats.mlaTempC && previous?.mlaTempC) stats.mlaTempC = previous.mlaTempC;
  return { stats, stale: true };
}

/** True when Sentinel values on this payload were reused and must not be stored again. */
export function skipSentinelSamples(
  stats: { sentinelStale?: string | number } | null | undefined,
  flagged = false,
): boolean {
  return flagged || Number(stats?.sentinelStale) === 1;
}

/** Rows to write for one ingest. Power is included only when this POST measured watts. */
export function storedReadings(input: {
  deviceId: "edgekit" | "gpu";
  freshW: number;
  snap: SnapLike | null | undefined;
  gpuTempC?: number;
}): Record<string, number> {
  const readings: Record<string, number> = input.deviceId === "edgekit" ? sentinelSeries(input.snap) : {};
  if (
    input.deviceId === "gpu" &&
    typeof input.gpuTempC === "number" &&
    Number.isFinite(input.gpuTempC) &&
    input.gpuTempC > 0
  ) {
    readings[METRIC_GPU_TEMP] = input.gpuTempC;
  }
  if (input.freshW > 0) readings[METRIC_POWER] = input.freshW;
  return readings;
}

/** Sample-weighted average and highest max across buckets. */
export function windowStats(points: TelemetryBucket[]): { avg: number; peak: number } | null {
  let sum = 0;
  let n = 0;
  let peak = -Infinity;
  for (const p of points) {
    sum += p.avg * p.n;
    n += p.n;
    peak = Math.max(peak, p.max);
  }
  return n ? { avg: sum / n, peak } : null;
}

/** 5 evenly spaced tick times across [start, end]. */
export function timeTicks(start: number, end: number, count = 5): number[] {
  const span = Math.max(1, end - start);
  return Array.from({ length: count }, (_, i) => start + (span * i) / (count - 1));
}

export function formatTick(ms: number, minutes: number, timeZone = "America/New_York"): string {
  const d = new Date(ms);
  if (minutes <= 1440) return d.toLocaleTimeString("en-US", { timeZone, hour: "numeric", minute: "2-digit" });
  if (minutes <= 10080) return d.toLocaleString("en-US", { timeZone, weekday: "short", hour: "numeric" });
  return d.toLocaleDateString("en-US", { timeZone, month: "short", day: "numeric" });
}
