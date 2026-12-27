#!/usr/bin/env node
/**
 * Deploy-time database migrator (node-postgres, `pg`).
 *
 * Applies pending files in ../migrations as the owner login. Each file is one
 * transaction, recorded in `_migrations`, so it runs once and is safe to re-run.
 * The owner URL is DATABASE_OWNER_URL, or the line in /etc/crok/migrate.url.
 * When neither is set, DATABASE_URL is used and a warning is printed. The URL
 * itself is not printed. The app process does not read the owner URL.
 *
 * This is the only Postgres migration path: `crok migrate` and `crok update`
 * (which runs it before installing the new version). The app does not migrate
 * on the first request. A non-zero exit fails the deploy and must not restart
 * onto the new version.
 *
 * The read is non-recursive, so the opt-in auth schema under migrations/auth/
 * is not applied to an app that never asked for sign-in.
 *
 * No DATABASE_URL (local / preview builds) -> skip; the PGLite fallback applies
 * the same files at startup instead (see src/lib/db.ts).
 */
import { readdir, readFile } from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import pg from "pg";
import { applyDbCa, caFileFor, pgClientOptions } from "./db-ca.mjs";
import { assertDatabaseUtf8 } from "./db-encoding.mjs";
import { pendingMigrations } from "./migration-plan.mjs";
import { applyRolePreamble, jobQueueRepairSql, migrationBody } from "./app-role-migration.mjs";
import { ownerDatabaseUrl, usableDatabaseUrl } from "./db-owner-url.mjs";

/** Same statement as migrations/0089_pg_stat_statements.sql. Re-run every migrate. */
const PG_STAT_STATEMENTS = `
do $$
begin
  create extension if not exists pg_stat_statements;
exception
  when others then
    raise notice 'pg_stat_statements not created yet: %', sqlerrm;
end
$$;
`;

function loadEnvFile(path) {
  if (!existsSync(path)) return;
  const text = readFileSync(path, "utf8");
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq < 1) continue;
    const key = trimmed.slice(0, eq);
    if (process.env[key]) continue;
    let value = trimmed.slice(eq + 1);
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    process.env[key] = value;
  }
}

loadEnvFile(".env.production");
loadEnvFile(".env");

const owner = ownerDatabaseUrl(process.env);
if (!usableDatabaseUrl(owner.url)) {
  const localInstall = process.env.CROK_INSTALL === "1" || existsSync("/etc/crok/crok.env") || existsSync("/etc/crok/env.d/database.env");
  console.log(
    localInstall
      ? "[migrate] DATABASE_URL isn't set in /etc/crok/env.d/database.env or /etc/crok/crok.env, so no migrations ran."
      : "[migrate] DATABASE_URL is not set, so no migrations ran. Schema is not applied on request.",
  );
  process.exit(0);
}
if (owner.fallback) {
  console.warn(
    owner.unreadable
      ? "[migrate] /etc/crok/migrate.url is not readable by this user, so migrations are using the runtime login. The URL was not printed."
      : "[migrate] DATABASE_OWNER_URL is unset and /etc/crok/migrate.url is missing, so migrations are using the runtime login. The URL was not printed.",
  );
}
if (owner.source === "file" && owner.mode != null && (owner.mode & 0o077) !== 0) {
  console.warn("[migrate] /etc/crok/migrate.url is readable by someone other than its owner. Set mode 600. The URL was not printed.");
}
const databaseUrl = applyDbCa(owner.url, caFileFor(process.env));

const migrationsDir = join(dirname(fileURLToPath(import.meta.url)), "..", "migrations");

async function main() {
  let entries;
  try {
    entries = await readdir(migrationsDir);
  } catch {
    console.log("[migrate] no migrations/ directory — nothing to do.");
    return;
  }
  // An app with no schema of its own must not pay for a database connection.
  if (pendingMigrations(entries, []).length === 0) {
    console.log("[migrate] no migrations — nothing to do.");
    return;
  }

  const pool = new pg.Pool(pgClientOptions(databaseUrl, { max: 1 }));
  pool.on("error", (err) => console.error("[migrate] pool error:", err.message));
  try {
  const client = await pool.connect();
  try {
    await assertDatabaseUtf8(async (text, params) => (await client.query(text, params)).rows);
    await client.query(
      "CREATE TABLE IF NOT EXISTS _migrations (name TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())",
    );
    const applied = (await client.query("SELECT name FROM _migrations")).rows.map(
      (r) => r.name,
    );

    let count = 0;
    for (const { name } of pendingMigrations(entries, applied)) {
      const text = await readFile(join(migrationsDir, name), "utf8");
      const body = migrationBody(text);
      try {
        await applyRolePreamble(text, async (statement, params) => (await client.query(statement, params)).rows);
        await client.query("BEGIN");
        // pg's simple-query protocol runs a whole multi-statement file at once.
        // CREATE ROLE is not in this body. PostgreSQL rejects it inside a transaction.
        if (body.trim()) await client.query(body);
        await client.query("INSERT INTO _migrations (name) VALUES ($1)", [name]);
        await client.query("COMMIT");
      } catch (err) {
        console.error(`[migrate] error applying ${name}`);
        try {
          await client.query("ROLLBACK");
        } catch {
          // ROLLBACK fails when the connection died — keep the original error.
        }
        throw err;
      }
      console.log(`[migrate] applied ${name}`);
      count += 1;
    }
    console.log(count ? `[migrate] done — ${count} migration(s) applied.` : "[migrate] up to date.");

    const hadExt = await client.query("select 1 from pg_extension where extname = 'pg_stat_statements'");
    await client.query(PG_STAT_STATEMENTS);
    const hasExt = await client.query("select 1 from pg_extension where extname = 'pg_stat_statements'");
    if (hasExt.rowCount) {
      if (!hadExt.rowCount) console.log("[migrate] pg_stat_statements extension created.");
    } else {
      console.log("[migrate] pg_stat_statements is not installed yet. Run crok db tune, restart Postgres, then crok migrate.");
    }
  } finally {
    client.release();
  }
    const { runMigrations } = await import("graphile-worker");
    await runMigrations({ pgPool: pool });
    const repairClient = await pool.connect();
    try {
      const repairFile = join(migrationsDir, "0238_crok_app_role.sql");
      if (existsSync(repairFile)) {
        const repairSql = jobQueueRepairSql(await readFile(repairFile, "utf8"));
        await repairClient.query(repairSql);
      }
    } finally {
      repairClient.release();
    }
    console.log("[migrate] graphile-worker schema is ready.");
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error("[migrate] failed:", err?.message || err);
  // pg errors carry the context needed to debug a bad SQL file.
  for (const key of ["code", "detail", "hint", "position", "where"]) {
    if (err?.[key] != null) console.error(`[migrate]   ${key}: ${err[key]}`);
  }
  process.exit(1);
});
