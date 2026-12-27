/**
 * Time-bucketed history charts for the hardware cards (Modalix SoM and GPU): power, temperature
 * and MLA readings. One shared range selector; each chart draws the bucket average as a line
 * with a min/max band, breaks only where buckets are really missing, and shows a tooltip.
 */
import { useQuery } from "@tanstack/react-query";
import { useMemo, useState, type MouseEvent } from "react";
import { cn } from "@/lib/cn";
import { parseSentinel } from "@/lib/sentinel";
import { getTelemetryHistory } from "@/lib/telemetry";
import {
  bucketSecondsFor,
  chartYDomain,
  formatTick,
  hasPointGap,
  METRIC_BOARD_TEMP,
  METRIC_GPU_TEMP,
  METRIC_MLA_PREFIX,
  METRIC_MLA_TEMP,
  METRIC_POWER,
  mlaChartLabel,
  POST_CADENCE_SEC,
  rangeSummary,
  segmentBuckets,
  sentinelSeries,
  TELEMETRY_WINDOWS,
  telemetryFootnote,
  timeTicks,
  windowStats,
  type TelemetryBucket,
} from "@/lib/telemetry-core";

type TempUnit = "F" | "C";
type ChartDef = { key: string; label: string; unit: string; temp?: boolean };

function chartsFor(device: "edgekit" | "gpu", stats?: Record<string, string | number>): ChartDef[] {
  const defs: ChartDef[] = [{ key: METRIC_POWER, label: "Watts", unit: "W" }];
  if (device === "gpu") {
    defs.push({ key: METRIC_GPU_TEMP, label: "GPU temp", unit: "°", temp: true });
    return defs;
  }
  defs.push({ key: METRIC_BOARD_TEMP, label: "Board temp (hottest)", unit: "°", temp: true });
  defs.push({ key: METRIC_MLA_TEMP, label: "MLA temp (hottest)", unit: "°", temp: true });
  const snap = parseSentinel(stats);
  const meta = new Map((snap?.metrics ?? []).map((m) => [m.key, m]));
  for (const key of Object.keys(sentinelSeries(snap))) {
    if (!key.startsWith(METRIC_MLA_PREFIX)) continue;
    const m = meta.get(key.slice(METRIC_MLA_PREFIX.length));
    defs.push({ key, label: mlaChartLabel(key, m), unit: m?.unit || "" });
  }
  return defs;
}

export function TelemetryCharts({
  device,
  live,
  stats,
  tempUnit,
}: {
  device: "edgekit" | "gpu";
  live: boolean;
  stats?: Record<string, string | number>;
  tempUnit: TempUnit;
}) {
  const [minutes, setMinutes] = useState(60);
  const defs = chartsFor(device, stats);
  const metrics = defs.map((d) => d.key);
  const history = useQuery({
    queryKey: ["telemetry-history", device, minutes, metrics.join(",")],
    queryFn: () => getTelemetryHistory({ data: { device, minutes, metrics } }),
    refetchInterval: minutes <= 60 ? 10_000 : minutes <= 1440 ? 60_000 : 300_000,
  });
  const bucketSec = history.data?.bucketSec ?? bucketSecondsFor(minutes, POST_CADENCE_SEC[device]);
  const cadenceSec = history.data?.cadenceSec ?? POST_CADENCE_SEC[device];
  const now = Date.now();
  const broken = defs.some((def) => {
    const raw = history.data?.series[def.key] ?? [];
    if (def.key !== METRIC_POWER && !raw.length) return false;
    const start = now - minutes * 60_000;
    const pts = raw.filter((p) => p.t >= start - bucketSec * 1000 && p.t <= now + 60_000);
    return hasPointGap(pts, bucketSec, cadenceSec);
  });
  return (
    <div className="mt-3 space-y-3">
      <div className="flex flex-wrap justify-end gap-1">
        {TELEMETRY_WINDOWS.map((win) => (
          <button
            key={win.minutes}
            type="button"
            onClick={() => setMinutes(win.minutes)}
            className={cn(
              "rounded-md px-1.5 py-0.5 font-mono text-[10px]",
              minutes === win.minutes ? "bg-fg text-bg" : "text-muted hover:text-fg",
            )}
          >
            {win.label}
          </button>
        ))}
      </div>
      {defs.map((def) => {
        const raw = history.data?.series[def.key] ?? [];
        if (def.key !== METRIC_POWER && !raw.length && !history.isLoading) return null;
        const pts = def.temp && tempUnit === "F" ? raw.map(toF) : raw;
        return (
          <TelemetryChart
            key={def.key}
            label={def.label}
            unit={def.temp ? `°${tempUnit}` : def.unit}
            points={pts}
            bucketSec={bucketSec}
            cadenceSec={cadenceSec}
            minutes={minutes}
            live={live}
            zeroBased={def.key === METRIC_POWER}
          />
        );
      })}
      <p className="text-[10px] text-muted">{telemetryFootnote(bucketSec, broken)}</p>
    </div>
  );
}

function toF(b: TelemetryBucket): TelemetryBucket {
  const f = (c: number) => (c * 9) / 5 + 32;
  return { ...b, avg: f(b.avg), min: f(b.min), max: f(b.max) };
}


function fmt(v: number, unit: string) {
  const a = Math.abs(v);
  const n = a >= 100 ? v.toFixed(0) : a >= 10 ? v.toFixed(1) : v.toFixed(2);
  return unit ? `${n} ${unit}` : n;
}

export function TelemetryChart({
  label,
  unit,
  points,
  bucketSec,
  cadenceSec,
  minutes,
  live,
  zeroBased,
}: {
  label: string;
  unit: string;
  points: TelemetryBucket[];
  bucketSec: number;
  cadenceSec: number;
  minutes: number;
  live: boolean;
  zeroBased?: boolean;
}) {
  const [hover, setHover] = useState<TelemetryBucket | null>(null);
  const now = Date.now();
  const start = now - minutes * 60_000;
  const pts = useMemo(() => points.filter((p) => p.t >= start - bucketSec * 1000 && p.t <= now + 60_000), [points, start, now, bucketSec]);
  const w = 360;
  const h = 112;
  const left = 36;
  const right = 8;
  const top = 8;
  const bottom = 22;
  const plotW = w - left - right;
  const plotH = h - top - bottom;
  const yDom = chartYDomain(
    pts.map((p) => p.min),
    pts.map((p) => p.max),
    Boolean(zeroBased),
  );
  const yMin = yDom.yMin;
  const yMax = yDom.yMax;
  const yAt = (v: number) => top + plotH - ((v - yMin) / (yMax - yMin)) * plotH;
  const xAt = (t: number) => left + Math.min(1, Math.max(0, (t - start) / (now - start))) * plotW;
  const segs = segmentBuckets(pts, bucketSec, cadenceSec);
  const stats = windowStats(pts);
  const ticks = timeTicks(start, now, 5);
  const yTicks = [yMax, (yMax + yMin) / 2, yMin];
  const onMove = (e: MouseEvent<SVGSVGElement>) => {
    if (!pts.length) return;
    const r = e.currentTarget.getBoundingClientRect();
    const x = ((e.clientX - r.left) / r.width) * w;
    const t = start + ((x - left) / plotW) * (now - start);
    let best = pts[0]!;
    for (const p of pts) if (Math.abs(p.t - t) < Math.abs(best.t - t)) best = p;
    setHover(best);
  };
  return (
    <div>
      <div className="mb-1 flex items-baseline justify-between gap-2">
        <p className="flex items-center gap-1.5 text-[10px] font-medium uppercase tracking-[0.14em] text-muted">
          <span className={cn("inline-block h-0.5 w-4", live ? "bg-trace" : "bg-muted")} />
          {label}
        </p>
        <p className="font-mono text-[10px] text-muted">
          {hover
            ? `${formatTick(hover.t, Math.min(minutes, 1440))} · avg ${fmt(hover.avg, unit)} · ${fmt(hover.min, "")}–${fmt(hover.max, unit)}`
            : stats
              ? rangeSummary(fmt(stats.avg, unit), fmt(stats.peak, unit))
              : live
                ? "collecting"
                : "no readings"}
        </p>
      </div>
      <svg
        viewBox={`0 0 ${w} ${h}`}
        className="h-28 w-full"
        role="img"
        aria-label={label}
        onMouseMove={onMove}
        onMouseLeave={() => setHover(null)}
      >
        {yTicks.map((tick, i) => (
          <g key={i}>
            <line x1={left} x2={w - right} y1={yAt(tick)} y2={yAt(tick)} className="stroke-border" strokeWidth="1" />
            <text x="0" y={yAt(tick) + 3} className="fill-muted font-mono" fontSize="10">
              {Math.abs(tick) >= 10 ? Math.round(tick) : tick.toFixed(1)}
            </text>
          </g>
        ))}
        {segs.map((seg, i) =>
          seg.length === 1 ? (
            <g key={i}>
              <line x1={xAt(seg[0]!.t)} x2={xAt(seg[0]!.t)} y1={yAt(seg[0]!.max)} y2={yAt(seg[0]!.min)} className="stroke-trace/30" strokeWidth="3" />
              <circle cx={xAt(seg[0]!.t)} cy={yAt(seg[0]!.avg)} r="1.8" className="fill-trace" />
            </g>
          ) : (
            <g key={i}>
              <path
                d={`${seg.map((p, j) => `${j ? "L" : "M"}${xAt(p.t).toFixed(1)} ${yAt(p.max).toFixed(1)}`).join(" ")} ${[...seg]
                  .reverse()
                  .map((p) => `L${xAt(p.t).toFixed(1)} ${yAt(p.min).toFixed(1)}`)
                  .join(" ")} Z`}
                className="fill-trace/15"
                stroke="none"
              />
              <path
                d={seg.map((p, j) => `${j ? "L" : "M"}${xAt(p.t).toFixed(1)} ${yAt(p.avg).toFixed(1)}`).join(" ")}
                fill="none"
                className={live ? "stroke-trace" : "stroke-trace/50"}
                strokeWidth="1.75"
                strokeLinejoin="round"
                strokeLinecap="round"
              />
            </g>
          ),
        )}
        {hover ? (
          <line x1={xAt(hover.t)} x2={xAt(hover.t)} y1={top} y2={top + plotH} className="stroke-muted" strokeWidth="1" strokeDasharray="2 2" />
        ) : null}
        {ticks.map((tick, i) => (
          <text
            key={i}
            x={xAt(tick)}
            y={h - 4}
            textAnchor={i === 0 ? "start" : i === ticks.length - 1 ? "end" : "middle"}
            className="fill-muted font-mono"
            fontSize="10"
          >
            {i === ticks.length - 1 ? "now" : formatTick(tick, minutes)}
          </text>
        ))}
      </svg>
    </div>
  );
}
