#!/usr/bin/env node
/**
 * Record a deploy into the local database. crok update and the package
 * postinst call this. It is not an HTTP endpoint. A missing table, a missing
 * DATABASE_URL, or a database error prints "skip" and exits 0 so a deploy is
 * never blocked by its own history.
 *
 *   deploy-record.mjs start --build-info FILE --via gate|manual --version V --actor NAME
 *   deploy-record.mjs step ID NAME start|ok|failed [--line TEXT | --log-file FILE] [--started-at ISO] [--finished-at ISO]
 *       --started-at and --finished-at are for a step recorded after it ran (the dump and the migration run
 *       before the deploy row exists). Without them a step starts and ends at now(), as before.
 *   deploy-record.mjs finish ID ok|failed|rolled_back
 *   deploy-record.mjs note --result ok|rolled_back --build-info FILE --via gate|manual --version V --actor NAME [--line TEXT]
 */
import { readFileSync } from "node:fs";
import { hostname } from "node:os";
import pg from "pg";
import { databaseUrlForClient, pgClientOptions } from "./db-ca.mjs";
import {
  appendLog,
  deployId,
  deployResult,
  environmentName,
  parseBuildInfo,
  resolveStarter,
  utcTimestamp,
  sanitizeActor,
  shouldSkipNote,
  stepInstant,
  stepName,
  stepStatus,
} from "./deploy-record-core.mjs";

function arg(name) {
  const i = process.argv.indexOf(name);
  if (i < 0 || i + 1 >= process.argv.length) return "";
  return process.argv[i + 1] ?? "";
}

function redact(message) {
  return String(message ?? "").replace(/postgres(ql)?:\/\/\S+/gi, "[DATABASE_URL]");
}

function usable(url) {
  if (!url) return false;
  const v = url.trim();
  if (!v || v.includes("[SENSITIVE]")) return false;
  return /^(postgres|postgresql):\/\//i.test(v);
}

function readInfo() {
  const path = arg("--build-info");
  if (!path) return parseBuildInfo("");
  try {
    return parseBuildInfo(readFileSync(path, "utf8"));
  } catch {
    return parseBuildInfo("");
  }
}

function skip(why) {
  if (why) console.error(`[deploy-record] ${redact(why)}`);
  process.stdout.write("skip\n");
  process.exit(0);
}

const databaseUrl = usable(process.env.DATABASE_URL) ? databaseUrlForClient(process.env) : "";
if (!databaseUrl) skip("DATABASE_URL is not set");

const pool = new pg.Pool(pgClientOptions(databaseUrl, { max: 1 }));
pool.on("error", (err) => console.error("[deploy-record]", redact(err.message)));

function starter(info) {
  return resolveStarter({
    via: arg("--via"),
    sudoUser: arg("--actor"),
    builtBy: info.builtBy,
  });
}

function envName() {
  return environmentName(process.env.CROK_DEPLOY_ENV, hostname());
}

async function tableReady(client) {
  const found = await client.query("select to_regclass('public.deploys') as t");
  return Boolean(found.rows[0]?.t);
}

async function insertDeploy(client, info, result, finished) {
  const who = starter(info);
  const version = (arg("--version") || info.version || "").slice(0, 120);
  const ref = arg("--via") === "gate" ? info.ref : "crok update";
  const rows = await client.query(
    `insert into deploys
       (environment, sha, short_sha, version, build_time, started_by, source, trigger_ref, result, finished_at, shipped)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb)
     returning id`,
    [
      envName(),
      info.sha,
      info.shortSha,
      version,
      utcTimestamp(info.buildTime) || null,
      who.startedBy,
      who.source,
      (ref || "").slice(0, 300),
      result,
      finished ? utcTimestamp(new Date()) : null,
      JSON.stringify(info.commits),
    ],
  );
  return String(rows.rows[0].id);
}

async function upsertStep(client, id, name, status, extra, startedAt = "", finishedAt = "") {
  const addition = extra ? (extra.endsWith("\n") ? extra : `${extra}\n`) : "";
  await client.query(
    `insert into deploy_steps (deploy_id, name, status, started_at, finished_at, log)
     values ($1, $2, $3, coalesce($5::timestamptz, now()),
             case when $3 = 'running' then null else coalesce($6::timestamptz, now()) end, $4)
     on conflict (deploy_id, name) do update
       set status = excluded.status,
           finished_at = case when excluded.status = 'running' then deploy_steps.finished_at else coalesce($6::timestamptz, now()) end,
           log = left(deploy_steps.log || excluded.log, 200000)`,
    [id, name, status, appendLog("", addition), startedAt || null, finishedAt || null],
  );
}

async function main() {
  const cmd = process.argv[2] || "";
  const client = await pool.connect();
  try {
    // Zone-less timestamptz input is read in the session zone. Pin UTC so a
    // later literal cannot be stored as America/New_York wall time. now() is
    // still the same instant.
    await client.query("select set_config('TimeZone', 'UTC', false)");
    if (!(await tableReady(client))) skip("deploys table is not there yet");
    if (cmd === "start") {
      const info = readInfo();
      const id = await insertDeploy(client, info, "running", false);
      process.stdout.write(`${id}\n`);
      return;
    }
    if (cmd === "step") {
      const id = deployId(process.argv[3]);
      const name = stepName(process.argv[4]);
      const status = stepStatus(process.argv[5]);
      if (!id || !name || !status) skip("step needs an id, a name, and a status");
      let extra = arg("--line");
      const file = arg("--log-file");
      if (file) {
        try {
          extra = `${extra ? `${extra}\n` : ""}${readFileSync(file, "utf8").slice(-20_000)}`;
        } catch {
          extra = `${extra}\n(log file unreadable)`.trim();
        }
      }
      await upsertStep(
        client,
        id,
        name,
        status,
        extra,
        stepInstant(arg("--started-at")),
        stepInstant(arg("--finished-at")),
      );
      process.stdout.write(`${id}\n`);
      return;
    }
    if (cmd === "finish") {
      const id = deployId(process.argv[3]);
      const result = deployResult(process.argv[4]);
      if (!id || !result || result === "running") skip("finish needs an id and a result");
      await client.query("update deploys set result = $2, finished_at = now() where id = $1", [
        id,
        result,
      ]);
      process.stdout.write(`${id}\n`);
      return;
    }
    if (cmd === "note") {
      const info = readInfo();
      const result = deployResult(arg("--result"));
      if (!result || result === "running") skip("note needs a finished result");
      if (shouldSkipNote(false, info.sha) && !info.sha) skip("no sha to record");
      if (info.sha) {
        const running = await client.query(
          `select id from deploys
           where sha = $1 and result = 'running' and started_at > now() - interval '6 hours'
           limit 1`,
          [info.sha],
        );
        if (shouldSkipNote(running.rows.length > 0, info.sha)) {
          process.stdout.write("skip\n");
          return;
        }
      }
      const id = await insertDeploy(client, info, result, true);
      const line = arg("--line");
      await upsertStep(
        client,
        id,
        "install",
        result === "ok" ? "ok" : "failed",
        line || "Recorded by the package install.",
      );
      if (result === "ok") await upsertStep(client, id, "migrate", "ok", "");
      process.stdout.write(`${id}\n`);
      return;
    }
    skip(`unknown command ${sanitizeActor(cmd) || "missing"}`);
  } finally {
    client.release();
  }
}

main()
  .catch((err) => skip(err instanceof Error ? err.message : String(err)))
  .finally(() => pool.end());
