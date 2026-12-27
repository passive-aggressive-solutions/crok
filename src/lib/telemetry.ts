/**
 * Hardware telemetry history (server side): records sentinel / GPU readings, keeps the
 * per-minute rollup, serves time-bucketed history to the Diagnostics charts, and prunes.
 */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql } from "@/lib/db";
import { parseSentinel } from "@/lib/sentinel";
import { noteWriterFault } from "@/lib/writer-fault";
import {
  bucketSecondsFor,
  MAX_WINDOW_MINUTES,
  METRIC_POWER,
  POST_CADENCE_SEC,
  RAW_KEEP_DAYS,
  ROLLUP_KEEP_DAYS,
  skipSentinelSamples,
  storedReadings,
  useRollupFor,
  validMetricKey,
  type TelemetryBucket,
} from "@/lib/telemetry-core";

type Sql = Awaited<ReturnType<typeof getSql>>;

let ready = false;
async function ensureTelemetry(sql: Sql) {
  if (ready) return;
  ready = true;
}

/**
 * Called from the ingest POST handler after the raw power row is written. Stores temperature /
 * MLA readings and folds every reading (power included) into the per-minute rollup.
 */
export async function recordTelemetry(
  sql: Sql,
  deviceId: "edgekit" | "gpu",
  freshW: number,
  stats: Record<string, string | number>,
  opts?: { staleSentinel?: boolean },
): Promise<void> {
  await ensureTelemetry(sql);
  const stale = skipSentinelSamples(stats, opts?.staleSentinel);
  const readings = storedReadings({
    deviceId,
    freshW,
    snap: stale ? null : parseSentinel(stats),
    gpuTempC: Number(stats.tempC),
  });
  const keys = Object.keys(readings).filter((k) => k !== METRIC_POWER);
  const vals = keys.map((k) => readings[k]!);
  if (keys.length) {
    await sql.query(
      `insert into sentinel_samples (device_id, metric_key, value, seen_at)
       select $1, k, v, now() from unnest($2::text[], $3::float8[]) as t(k, v)`,
      [deviceId, keys, vals],
    );
  }
  const rollKeys = Object.keys(readings);
  const rollVals = rollKeys.map((k) => readings[k]!);
  if (!rollKeys.length) return;
  await sql.query(
    `insert into ingest_samples_1m as r (device_id, metric_key, bucket, sum_value, n, min_value, max_value)
     select $1, k, date_trunc('minute', now()), v, 1, v, v from unnest($2::text[], $3::float8[]) as t(k, v)
     on conflict (device_id, metric_key, bucket) do update set
       sum_value = r.sum_value + excluded.sum_value,
       n = r.n + 1,
       min_value = least(r.min_value, excluded.min_value),
       max_value = greatest(r.max_value, excluded.max_value)`,
    [deviceId, rollKeys, rollVals],
  );
}

/** Hourly retention: raw rows 7 days, rollup 90 days. */
export async function pruneTelemetry(): Promise<{ raw: number; sentinel: number; rollup: number }> {
  const sql = await getSql();
  await ensureTelemetry(sql);
  const count = async (q: string) => (await sql.query<{ n: number }>(q)).length;
  const raw = await count(`delete from ingest_samples where seen_at < now() - interval '${RAW_KEEP_DAYS} days' returning 1 as n`);
  const sentinel = await count(`delete from sentinel_samples where seen_at < now() - interval '${RAW_KEEP_DAYS} days' returning 1 as n`);
  const rollup = await count(`delete from ingest_samples_1m where bucket < now() - interval '${ROLLUP_KEEP_DAYS} days' returning 1 as n`);
  return { raw, sentinel, rollup };
}

export type TelemetryHistory = {
  minutes: number;
  bucketSec: number;
  cadenceSec: number;
  source: "raw" | "rollup";
  series: Record<string, TelemetryBucket[]>;
};

type Row = { metric_key: string; b: string | Date; avg: number; min: number; max: number; n: number };

export const getTelemetryHistory = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        device: z.enum(["edgekit", "gpu"]),
        minutes: z.number().int().min(5).max(MAX_WINDOW_MINUTES),
        metrics: z.array(z.string().refine(validMetricKey)).min(1).max(12),
      })
      .parse(input),
  )
  .handler(async ({ data }): Promise<TelemetryHistory> => {
    const sql = await getSql();
    const cadenceSec = POST_CADENCE_SEC[data.device];
    const bucketSec = bucketSecondsFor(data.minutes, cadenceSec);
    const rollup = useRollupFor(data.minutes);
    const series: Record<string, TelemetryBucket[]> = Object.fromEntries(data.metrics.map((m) => [m, []]));
    let rows: Row[] = [];
    try {
      await ensureTelemetry(sql);
      if (rollup) {
        rows = await sql.query<Row>(
          `select metric_key, date_bin(make_interval(secs => $3), bucket, timestamptz 'epoch') as b,
                  sum(sum_value) / nullif(sum(n), 0) as avg, min(min_value) as min, max(max_value) as max, sum(n)::int as n
           from ingest_samples_1m
           where device_id = $1 and metric_key = any($4::text[]) and bucket >= now() - make_interval(mins => $2)
           group by 1, 2 order by 2`,
          [data.device, data.minutes, bucketSec, data.metrics],
        );
      } else {
        const others = data.metrics.filter((m) => m !== METRIC_POWER);
        const parts: string[] = [];
        if (data.metrics.includes(METRIC_POWER)) {
          parts.push(`select '${METRIC_POWER}'::text as metric_key, seen_at, power_w as value
                      from ingest_samples
                      where device_id = $1 and power_w > 0 and seen_at >= now() - make_interval(mins => $2)`);
        }
        if (others.length) {
          parts.push(`select metric_key, seen_at, value from sentinel_samples
                      where device_id = $1 and metric_key = any($4::text[]) and seen_at >= now() - make_interval(mins => $2)`);
        }
        rows = await sql.query<Row>(
          `select metric_key, date_bin(make_interval(secs => $3), seen_at, timestamptz 'epoch') as b,
                  avg(value) as avg, min(value) as min, max(value) as max, count(*)::int as n
           from (${parts.join(" union all ")}) s
           group by 1, 2 order by 2`,
          [data.device, data.minutes, bucketSec, others],
        );
      }
    } catch (err) {
      await noteWriterFault("telemetry_read", err);
      rows = [];
    }
    for (const r of rows) {
      const t = r.b instanceof Date ? r.b.getTime() : Date.parse(String(r.b));
      if (!Number.isFinite(t) || !series[r.metric_key]) continue;
      series[r.metric_key]!.push({ t, avg: Number(r.avg), min: Number(r.min), max: Number(r.max), n: Number(r.n) });
    }
    return { minutes: data.minutes, bucketSec, cadenceSec, source: rollup ? "rollup" : "raw", series };
  });
