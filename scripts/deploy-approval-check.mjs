#!/usr/bin/env node
/**
 * Owner deploy approval check. crok update runs this before it backs up, migrates or installs,
 * only when CROK_DEPLOY_APPROVAL_REQUIRED is on. It is not an HTTP endpoint.
 *
 *   deploy-approval-check.mjs --build-info FILE [--consume]
 *
 * Reads the commit from the package's build-info.json, then (production only) requires a staging
 * approval, a healthy staging check, and an unused production approval for that exact commit.
 * --consume marks the production approval used, in the same transaction as the read.
 * Exit 0 = install may go ahead. Exit 3 = refused. Exit 4 = the check could not run (also refused).
 * Unlike deploy-record.mjs, a missing database or table refuses: this check fails closed.
 */
import { readFileSync } from "node:fs";
import { hostname } from "node:os";
import pg from "pg";
import { databaseUrlForClient, pgClientOptions } from "./db-ca.mjs";
import { environmentName, parseBuildInfo } from "./deploy-record-core.mjs";
import { deployApprovalRequired, deployDecision } from "./deploy-approval-core.mjs";

function arg(name) {
  const i = process.argv.indexOf(name);
  if (i < 0 || i + 1 >= process.argv.length) return "";
  return process.argv[i + 1] ?? "";
}

function redact(message) {
  return String(message ?? "").replace(/postgres(ql)?:\/\/\S+/gi, "[DATABASE_URL]");
}

function refuse(code, note) {
  console.error(`[deploy-approval] ${redact(note)}`);
  process.exit(code);
}

const environment = environmentName(process.env.CROK_DEPLOY_ENV, hostname());
const required = deployApprovalRequired(process.env);
let info;
try {
  info = parseBuildInfo(readFileSync(arg("--build-info"), "utf8"));
} catch {
  info = parseBuildInfo("");
}
const sha = info.sha;

if (!required || environment !== "production") {
  const d = deployDecision({ sha, environment, required, approvals: [], healthy: false });
  console.log(`[deploy-approval] ${d.note}`);
  process.exit(0);
}

const url = String(process.env.DATABASE_URL ?? "").trim();
if (!/^(postgres|postgresql):\/\//i.test(url)) refuse(4, "DATABASE_URL is not set, so the owner approval cannot be checked. Not installing.");

const client = new pg.Client(pgClientOptions(databaseUrlForClient(process.env), {}));
try {
  await client.connect();
  await client.query("begin");
  await client.query("select set_config('crok.install_scope', 'on', true)");
  const ready = await client.query(
    "select to_regclass('public.owner_deploy_approvals') as a, to_regclass('public.pipeline_stage_events') as e",
  );
  if (!ready.rows[0]?.a || !ready.rows[0]?.e) {
    await client.query("rollback");
    refuse(4, "The approval tables are missing (migrations 0278 and 0280). Not installing.");
  }
  const approvals = (
    await client.query(
      `select id, sha, target, used_at, revoked_at from owner_deploy_approvals where sha = $1 for update`,
      [sha || "-"],
    )
  ).rows.map((r) => ({
    id: String(r.id),
    sha: r.sha,
    target: r.target,
    usedAt: r.used_at ? String(r.used_at) : null,
    revokedAt: r.revoked_at ? String(r.revoked_at) : null,
  }));
  const events = (
    await client.query(
      `select sha, stage, phase, status from pipeline_stage_events
        where stage = 'staging-checks' and phase = 'end' and $1 like sha || '%'`,
      [sha || "-"],
    )
  ).rows;
  const healthy = events.some((e) => e.status === "ok");
  const decision = deployDecision({ sha, environment, required, approvals, healthy });
  if (!decision.allow) {
    await client.query("rollback");
    refuse(3, decision.note);
  }
  if (process.argv.includes("--consume") && decision.approvalId) {
    await client.query(
      `update owner_deploy_approvals set used_at = now(), used_note = $2 where id = $1 and used_at is null`,
      [decision.approvalId, `crok update on ${hostname().slice(0, 64)}`],
    );
  }
  await client.query("commit");
  console.log(`[deploy-approval] ${decision.note}`);
  process.exit(0);
} catch (err) {
  try {
    await client.query("rollback");
  } catch {
    // The connection may already be gone.
  }
  refuse(4, `The owner approval check failed: ${err instanceof Error ? err.message : "unknown error"}. Not installing.`);
} finally {
  await client.end().catch(() => {});
}
