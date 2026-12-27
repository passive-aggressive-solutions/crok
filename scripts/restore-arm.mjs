#!/usr/bin/env node
/**
 * Arm or disarm crok_restore for one crok update rollback.
 *
 *   restore-arm.mjs arm
 *   restore-arm.mjs disarm
 *
 * `arm` reads the password from $CREDENTIALS_DIRECTORY/crok_restore when
 * systemd passed it with LoadCredential, otherwise from stdin. The database
 * URL is read from $CREDENTIALS_DIRECTORY/database_url in that same case, so
 * it is not placed in the transient unit environment. Otherwise it is read
 * from DATABASE_URL in this process. The password is not an argument.
 * Nothing in this process prints the password or the URL.
 */
import { chmodSync, existsSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import pg from "pg";
import { pgClientOptions, POSTGRES_CA } from "./db-ca.mjs";

const RESTORE_URL = "/run/crok-restore.url";
const BACKUP_URL = "/etc/crok/backup.url";

function fail(message) {
  const text = String(message).replace(/postgres(?:ql)?:\/\/\S+/gi, "postgresql://redacted");
  console.error(`crok update: ${text}`);
  process.exit(1);
}

function envPath(name, fallback) {
  const value = String(process.env[name] || "").trim();
  return value || fallback;
}

function backupUrlPath() {
  return envPath("CROK_BACKUP_URL_FILE", BACKUP_URL);
}

function restoreUrlPath() {
  return envPath("CROK_RESTORE_URL_FILE", RESTORE_URL);
}

function credentialFile(name) {
  const dir = String(process.env.CREDENTIALS_DIRECTORY || "").trim();
  if (!dir) return "";
  const path = join(dir, name);
  if (!existsSync(path)) return "";
  return readFileSync(path, "utf8").replace(/\r?\n$/, "");
}

function readPassword() {
  const dir = String(process.env.CREDENTIALS_DIRECTORY || "").trim();
  let raw;
  if (dir) {
    const path = join(dir, "crok_restore");
    if (existsSync(path)) raw = readFileSync(path);
  }
  if (!raw) raw = readFileSync(0);
  let password = raw.toString("utf8");
  if (password.endsWith("\n")) password = password.slice(0, -1);
  if (password.endsWith("\r")) password = password.slice(0, -1);
  if (password.length < 32 || /\s/.test(password)) {
    fail("restore password must be at least 32 characters with no whitespace.");
  }
  return password;
}

function databaseTarget() {
  const raw = credentialFile("database_url") || String(process.env.DATABASE_URL || "").trim();
  if (!raw) fail("DATABASE_URL is not set.");
  let url;
  try {
    url = new URL(raw);
  } catch {
    fail("DATABASE_URL could not be read.");
  }
  const database = decodeURIComponent(url.pathname.replace(/^\//, ""));
  if (!url.hostname || !database) fail("DATABASE_URL is missing a host or database.");
  const host = url.hostname.includes(":") ? `[${url.hostname}]` : url.hostname;
  const port = url.port ? `:${url.port}` : "";
  const params = new URLSearchParams();
  const sslmode = url.searchParams.get("sslmode");
  if (sslmode) params.set("sslmode", sslmode);
  const namedCa = credentialFile("db_ca") || String(process.env.CROK_DB_CA || "").trim();
  const root = url.searchParams.get("sslrootcert") || namedCa;
  if (root) params.set("sslrootcert", root);
  else if (sslmode && sslmode !== "disable" && existsSync(POSTGRES_CA)) params.set("sslrootcert", POSTGRES_CA);
  const query = params.toString();
  return { host, port, database, query };
}

function writeRestoreUrl(password) {
  const target = databaseTarget();
  const auth = `crok_restore:${encodeURIComponent(password)}`;
  const query = target.query ? `?${target.query}` : "";
  const body = `postgresql://${auth}@${target.host}${target.port}/${target.database}${query}\n`;
  const path = restoreUrlPath();
  const tmp = join(dirname(path), `.crok-restore-url.${process.pid}`);
  writeFileSync(tmp, body, { mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, path);
  chmodSync(path, 0o600);
}

function removeRestoreUrl() {
  try {
    unlinkSync(restoreUrlPath());
  } catch (err) {
    if (err && err.code !== "ENOENT") throw err;
  }
}

async function connect() {
  const path = backupUrlPath();
  let backupUrl;
  try {
    backupUrl = readFileSync(path, "utf8").trim();
  } catch {
    fail(`could not read the backup login file.`);
  }
  if (!backupUrl) fail("the backup login file is empty.");
  const client = new pg.Client(pgClientOptions(backupUrl));
  client.on("error", () => {});
  await client.connect();
  return client;
}

async function main() {
  const action = process.argv[2];
  if (process.argv.length !== 3 || (action !== "arm" && action !== "disarm")) {
    console.error("usage: restore-arm.mjs arm|disarm");
    process.exit(2);
  }
  const client = await connect();
  try {
    if (action === "disarm") {
      await client.query("SELECT crok_private.crok_restore_disarm()");
      removeRestoreUrl();
      return;
    }
    const password = readPassword();
    await client.query("SELECT crok_private.crok_restore_arm($1)", [password]);
    try {
      writeRestoreUrl(password);
    } catch (err) {
      try {
        await client.query("SELECT crok_private.crok_restore_disarm()");
      } catch {
        // The caller keeps the lock so the next check can disarm.
      }
      removeRestoreUrl();
      throw err;
    }
  } finally {
    try {
      await client.end();
    } catch {
      // The server already closed the connection.
    }
  }
}

main().catch((err) => fail(err instanceof Error ? err.message : String(err)));
