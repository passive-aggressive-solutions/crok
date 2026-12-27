/**
 * CROK background jobs. systemd unit crok-worker.service runs this.
 * Same env files as the app (/etc/crok/crok.env then /etc/crok/env.d/*.env).
 * Does not serve HTTP. Exits when DATABASE_URL is missing so a host without
 * a database does not pretend the queue is running.
 */
import pg from "pg";
import { createRequire } from "node:module";
import { databaseUrlForClient, pgClientOptions } from "./db-ca.mjs";
import tasks from "./job-tasks.mjs";
import { workerCrontab } from "../src/lib/job-feed-core.ts";
import { installWorkerShutdown } from "../src/lib/shutdown.ts";

const require = createRequire(import.meta.url);
const { run } = require("graphile-worker");

function positiveInt(raw, fallback) {
  if (raw == null || String(raw).trim() === "") return fallback;
  const n = Number(String(raw).trim());
  if (!Number.isFinite(n) || n < 1) return fallback;
  return Math.floor(n);
}

const databaseUrl = databaseUrlForClient(process.env);
if (!databaseUrl) {
  console.error("[crok-worker] DATABASE_URL is not set. Background jobs are off.");
  process.exit(1);
}

const pool = new pg.Pool(
  pgClientOptions(databaseUrl, {
    max: positiveInt(process.env.CROK_WORKER_POOL_MAX, 4),
    // Idle clients stay ref'd by default and keep the process up after stop.
    allowExitOnIdle: true,
  }),
);
pool.on("error", (err) => console.error("[crok-worker] pool error:", err.message));

const concurrency = positiveInt(process.env.CROK_WORKER_CONCURRENCY, 2);

const feedCrontab = workerCrontab(process.env.JOB_FEED_CRON);
const knoxCrontab = "40 3 * * * sweep_knox_drops";
const demoCrontab = "20 4 * * * wipe_industry_demos";
const mfgCrontab = "*/5 * * * * sweep_mfg_notices";
const crontab = [feedCrontab, knoxCrontab, demoCrontab, mfgCrontab].filter(Boolean).join("\n");
const runner = await run({
  pgPool: pool,
  taskList: tasks,
  concurrency,
  pollInterval: 1000,
  noHandleSignals: true,
  crontab,
});

installWorkerShutdown({ runner, pool });

console.log(`[crok-worker] listening for jobs (concurrency ${concurrency}).`);

await runner.promise;
await pool.end().catch(() => {});
