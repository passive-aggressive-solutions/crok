#!/usr/bin/env node
/**
 * Mint (or report) the one-time setup interview link.
 *
 *   crok setup interview           print a fresh /setup?token=… URL
 *   crok setup interview --status  show whether setup is finished
 *
 * Run on the CROK server only (needs DATABASE_URL from /etc/crok/crok.env).
 */
import { readFileSync, existsSync, readdirSync } from "node:fs";
import { createHash, randomBytes } from "node:crypto";
import pg from "pg";
import { databaseUrlForClient, pgClientOptions } from "./db-ca.mjs";
import { readSetupStatus } from "./crok-setup-status.mjs";

const SETUP_TOKEN_TTL_HOURS = 24;
const hashSetupToken = (t) => createHash("sha256").update(`crok-setup-token:${t}`).digest("hex");
const newSetupToken = () => randomBytes(32).toString("base64url");

function readEnvFile(path, into) {
  if (!existsSync(path)) return;
  for (const line of readFileSync(path, "utf8").split("\n")) {
    const t = line.trim();
    if (!t || t.startsWith("#")) continue;
    const eq = t.indexOf("=");
    if (eq < 1) continue;
    const k = t.slice(0, eq);
    let v = t.slice(eq + 1);
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    into[k] = v;
  }
}

/** crok.env, then env.d/*.env in lexical order. A value already in the environment wins. */
function loadEnv() {
  const file = process.env.CROK_ENV_FILE || "/etc/crok/crok.env";
  const dir = process.env.CROK_ENV_DIR || "/etc/crok/env.d";
  const merged = {};
  readEnvFile(file, merged);
  let names = [];
  try {
    names = readdirSync(dir).filter((name) => name.endsWith(".env")).sort();
  } catch {
    names = [];
  }
  for (const name of names) readEnvFile(`${dir}/${name}`, merged);
  for (const [k, v] of Object.entries(merged)) {
    if (!process.env[k]) process.env[k] = v;
  }
}

function refusal(env) {
  if (!/^postgres(ql)?:\/\//i.test(String(env.DATABASE_URL ?? "").trim())) {
    return "DATABASE_URL isn't set. Run: sudo crok setup db";
  }
  return null;
}

function parseArgs(argv) {
  const out = { status: false };
  for (const a of argv) {
    if (a === "--status") out.status = true;
    else if (a === "-h" || a === "--help") out.help = true;
    else throw new Error(`Unknown option: ${a}`);
  }
  return out;
}

async function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (e) {
    console.error(e.message);
    process.exit(2);
  }
  if (args.help) {
    console.error("Usage: crok setup interview [--status]");
    process.exit(0);
  }
  loadEnv();
  if (process.env.DATABASE_URL) process.env.DATABASE_URL = databaseUrlForClient(process.env);
  const why = refusal(process.env);
  if (why) {
    console.error(why);
    process.exit(1);
  }
  const db = new pg.Client(pgClientOptions(process.env.DATABASE_URL));
  try {
    await db.connect();
  } catch (e) {
    console.error(`Can't reach the CROK database (${e && e.code ? e.code : "connect failed"}). Check DATABASE_URL and that PostgreSQL is running.`);
    process.exit(1);
  }
  try {
    const tables = await db.query(`select to_regclass('crok_setup')::text as a, to_regclass('crok_setup_token')::text as b`);
    if (!tables.rows[0]?.a || !tables.rows[0]?.b) {
      console.error("Setup tables are missing. Run: sudo crok migrate (or restart crok so migrations apply).");
      process.exit(1);
    }
    await db.query(`insert into crok_setup (id) values (1) on conflict (id) do nothing`);
    const q = async (text, params) => (await db.query(text, params)).rows;
    const status = await readSetupStatus(q);
    if (args.status) {
      console.log(`Setup:    ${status.complete ? "complete" : "needed"}`);
      console.log(`Owner:    ${status.ownerEmail || "not set"}`);
      console.log(`Company:  ${status.companyName || "(none)"}`);
      console.log(`Mail:     ${status.mailSkipped ? "skipped" : "see Settings / system_mail_settings"}`);
      process.exit(status.complete ? 0 : 1);
    }
    // A real owner does not close the wizard. Company and mail can still be filled in.
    if (status.wizardDone) {
      console.error("Setup is already finished. Sign in as the owner.");
      process.exit(1);
    }
    const token = newSetupToken();
    await db.query(`update crok_setup_token set used_at = now() where used_at is null`);
    await db.query(
      `insert into crok_setup_token (token_hash, expires_at) values ($1, now() + ($2 || ' hours')::interval)`,
      [hashSetupToken(token), String(SETUP_TOKEN_TTL_HOURS)],
    );
    const base = (process.env.CROK_PUBLIC_URL || process.env.BETTER_AUTH_URL || "").trim().replace(/\/+$/, "");
    const url = `${base || "https://<your-crok-address>"}/setup?token=${token}`;
    console.error(`[crok] setup interview link (one-time, ${SETUP_TOKEN_TTL_HOURS}h). Earlier links stop working.`);
    if (status.ownerEmail) console.error(`[crok] owner already set (${status.ownerEmail}); the wizard will continue from the next step.`);
    // Raw URL once, to stdout only.
    console.log(url);
    console.error("Open it in a browser to finish: owner → company → system mail → done.");
  } catch (e) {
    console.error(`[crok] setup interview failed: ${e.message}`);
    process.exitCode = 1;
  } finally {
    await db.end();
  }
}

try {
  await main();
} catch (e) {
  console.error(e.message || e);
  process.exit(1);
}
