#!/usr/bin/env node
/**
 * crok developers seed --email ADDR
 *
 * Turns on the stored Developer flag for an account that already exists.
 * Does not create a sign-in, does not print the address, and does not read a
 * secret. Run on the CROK server as root.
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { hostname, userInfo } from "node:os";
import { join } from "node:path";
import pg from "pg";
import { databaseUrlForClient, pgClientOptions } from "./db-ca.mjs";
import { serverRefusal } from "./crok-admin-core.mjs";
import { parseDeveloperArgs, seedDeveloperEmail } from "./crok-developers-core.mjs";

function loadEnv(path, override) {
  if (!existsSync(path)) return;
  for (const line of readFileSync(path, "utf8").split("\n")) {
    const t = line.trim();
    if (!t || t.startsWith("#")) continue;
    const eq = t.indexOf("=");
    if (eq < 1) continue;
    const k = t.slice(0, eq);
    if (!override && process.env[k]) continue;
    let v = t.slice(eq + 1);
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    process.env[k] = v;
  }
}

function loadEnvDir(dir) {
  if (!existsSync(dir)) return;
  for (const name of readdirSync(dir).filter((n) => n.endsWith(".env")).sort()) loadEnv(join(dir, name), true);
}

async function main() {
  let email;
  try {
    email = parseDeveloperArgs(process.argv.slice(2)).email;
  } catch (err) {
    console.error(err instanceof Error ? err.message : "Usage: crok developers seed --email ADDR");
    process.exit(2);
  }
  loadEnv(process.env.CROK_ENV_FILE || "/etc/crok/crok.env");
  loadEnvDir("/etc/crok/env.d");
  if (process.env.DATABASE_URL) process.env.DATABASE_URL = databaseUrlForClient(process.env);
  const refusal = serverRefusal(process.env);
  if (refusal) {
    console.error(refusal);
    process.exit(1);
  }
  const db = new pg.Client(pgClientOptions(process.env.DATABASE_URL));
  const actor = `${userInfo().username}@${hostname()}`;
  try {
    await db.connect();
  } catch (err) {
    console.error(`Can't reach the CROK database (${err && err.code ? err.code : "connect failed"}). Check DATABASE_URL in /etc/crok/env.d/database.env and that PostgreSQL is running.`);
    process.exit(1);
  }
  const q = async (text, params) => (await db.query(text, params)).rows;
  try {
    const result = await seedDeveloperEmail(q, email, actor);
    if (result === "missing") {
      console.error("No sign-in account for that email. They sign in once, then run this again.");
      process.exitCode = 1;
      return;
    }
    process.stdout.write(result === "already" ? "Developer flag is already on for that account.\n" : "Seeded the Developer flag for that account.\n");
  } catch (err) {
    const missing = err && (err.code === "42P01" || (/user_flags/.test(String(err.message || "")) && /does not exist/i.test(String(err.message || ""))));
    console.error(missing ? "Developer flags are not in this database yet. Run: sudo crok migrate" : "Could not seed the Developer flag.");
    process.exitCode = 1;
  } finally {
    await db.end();
  }
}

await main();
