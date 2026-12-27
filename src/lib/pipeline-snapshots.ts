/**
 * Hourly container samples. The sweep is in-process. It does not change the schema.
 */
import type { Sql } from "./db.ts";
import { readMetricsEnv } from "./pipeline-env.ts";
import { discoverContainers, liveGet, readContainer } from "./pipeline-pve.ts";
import { downsampleHours, pruneBeforeMs, type HourSnapshot } from "./pipeline-core.ts";

type Query = Sql["query"];

let started = false;
let sweepTimer: ReturnType<typeof setInterval> | null = null;
let sweepFirst: ReturnType<typeof setTimeout> | null = null;

export async function upsertSnapshots(
  query: Query,
  rows: readonly HourSnapshot[],
): Promise<number> {
  let n = 0;
  for (const row of rows) {
    await query(
      `insert into lxc_metric_hours (ts, node, vmid, cpu_avg, cpu_max, mem_avg, mem_max, maxmem)
       values ($1, $2, $3, $4, $5, $6, $7, $8)
       on conflict (ts, node, vmid) do update set
         cpu_avg = excluded.cpu_avg,
         cpu_max = excluded.cpu_max,
         mem_avg = excluded.mem_avg,
         mem_max = excluded.mem_max,
         maxmem = excluded.maxmem`,
      [row.ts, row.node, row.vmid, row.cpuAvg, row.cpuMax, row.memAvg, row.memMax, row.maxmem],
    );
    n += 1;
  }
  return n;
}

export async function pruneSnapshots(query: Query, nowMs: number): Promise<number> {
  const cutoff = new Date(pruneBeforeMs(nowMs)).toISOString();
  const rows = await query<{ ts: unknown }>(
    `delete from lxc_metric_hours where ts < $1 returning ts`,
    [cutoff],
  );
  return rows.length;
}

export async function runLxcMetricSweep(
  nowMs = Date.now(),
): Promise<{ upserted: number; pruned: number; skipped: boolean }> {
  const env = readMetricsEnv();
  const { getSql } = await import("./db.ts");
  const sql = await getSql();
  let pruned = 0;
  try {
    pruned = await pruneSnapshots(sql.query.bind(sql), nowMs);
  } catch {
    pruned = 0;
  }
  if (!env.pve.ok) return { upserted: 0, pruned, skipped: true };
  const get = liveGet(env.pve.tokenId, env.pve.tokenSecret);
  let containers;
  try {
    const found = await discoverContainers(env.pve.hosts, get);
    containers = found.containers;
    if (!found.reachable) return { upserted: 0, pruned, skipped: true };
  } catch {
    return { upserted: 0, pruned, skipped: true };
  }
  const rows: HourSnapshot[] = [];
  for (const ct of containers) {
    try {
      const read = await readContainer(env.pve.hosts, get, ct.node, ct.vmid, "hour");
      rows.push(...downsampleHours(ct.node, ct.vmid, read.points));
    } catch {
      /* one container does not stop the hour */
    }
  }
  let upserted = 0;
  try {
    upserted = await upsertSnapshots(sql.query.bind(sql), rows);
  } catch {
    upserted = 0;
  }
  return { upserted, pruned, skipped: false };
}

/** Stop the hourly container sweep so it cannot open a pool during shutdown. */
export function stopLxcMetricSweep(): void {
  if (sweepFirst) clearTimeout(sweepFirst);
  if (sweepTimer) clearInterval(sweepTimer);
  sweepFirst = null;
  sweepTimer = null;
}

/** Hourly, and once shortly after the process is up. */
export function startLxcMetricSweep(): void {
  if (started) return;
  if (process.execArgv.some((arg) => arg === "--test" || arg.startsWith("--test="))) return;
  started = true;
  const run = () => {
    void runLxcMetricSweep().catch(() => undefined);
  };
  sweepFirst = setTimeout(run, 20_000);
  sweepTimer = setInterval(run, 60 * 60 * 1000);
  if (typeof sweepFirst.unref === "function") sweepFirst.unref();
  if (typeof sweepTimer.unref === "function") sweepTimer.unref();
}
