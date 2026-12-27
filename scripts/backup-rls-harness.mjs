// Shared throwaway cluster for the backup-rls suites. The preflight ladder
// and the dump/restore path are separate test files so the runner can
// overlap them. This module is not a test.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import pg from "pg";

const procEnv = process["env"];
export const root = join(dirname(fileURLToPath(import.meta.url)), "..");
export const backupSh = join(root, "packaging/lib/backup.sh");
const pgpassJs = join(root, "packaging/lib/pgpass-from-url.mjs");
const shim = join(root, "scripts/backup-psql-shim.mjs");
const require = createRequire(import.meta.url);

export const linux = process.platform === "linux" && process.arch === "x64";

export function shQuote(s) {
  return `'${String(s).replaceAll("'", "'\\''")}'`;
}

export function dash(body, extra = {}) {
  return spawnSync("dash", ["-c", body], {
    encoding: "utf8",
    env: {
      PATH: procEnv.PATH || "",
      CROK_BACKUP_LIB: "1",
      CROK_NODE_BIN: process.execPath,
      CROK_PGPASS_JS: pgpassJs,
      ...extra,
    },
  });
}

export function assertDash(result, label) {
  assert.equal(result.status, 0, `${label}\nstdout: ${result.stdout}\nstderr: ${result.stderr}`);
}

export function scramVerifierFromDocs(password) {
  const docs = readFileSync(join(root, "docs/self-host-prod.md"), "utf8");
  const marker = "/opt/crok/bin/crok-node -e '\n";
  const start = docs.indexOf(marker);
  assert.notEqual(start, -1, "docs include the crok-node SCRAM verifier");
  const bodyStart = start + marker.length;
  const end = docs.indexOf("\n')", bodyStart);
  assert.notEqual(end, -1, "docs close the crok-node script");
  const script = docs.slice(bodyStart, end);
  const result = spawnSync(process.execPath, ["-e", script], {
    input: password,
    encoding: "utf8",
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.match(result.stdout, /^SCRAM-SHA-256\$4096:[A-Za-z0-9+/]+=*\$[A-Za-z0-9+/]+=*:[A-Za-z0-9+/]+=*$/);
  assert.doesNotMatch(result.stdout, /bakpw|apppw|PASSWORD/);
  return result.stdout;
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

function localeSnapshot() {
  const saved = {};
  for (const key of Object.keys(procEnv)) {
    if (key === "LANG" || key === "LANGUAGE" || key.startsWith("LC_")) saved[key] = procEnv[key];
  }
  return saved;
}

function applyLocale() {
  for (const key of Object.keys(procEnv)) {
    if ((key === "LANGUAGE" || key.startsWith("LC_")) && key !== "LC_ALL") delete procEnv[key];
  }
  procEnv.LANG = "C";
  procEnv.LC_ALL = "C";
}

function restoreLocale(saved) {
  for (const key of Object.keys(procEnv)) {
    if ((key === "LANG" || key === "LANGUAGE" || key.startsWith("LC_")) && !(key in saved)) delete procEnv[key];
  }
  for (const [key, value] of Object.entries(saved)) procEnv[key] = value;
}

export async function installPasswordFunction(db) {
  await db.query("CREATE SCHEMA IF NOT EXISTS crok_private");
  await db.query("REVOKE ALL ON SCHEMA crok_private FROM PUBLIC");
  await db.query("GRANT USAGE ON SCHEMA crok_private TO crok_backup");
  await db.query(`
    CREATE OR REPLACE FUNCTION crok_private.crok_role_password_set(role_name text)
    RETURNS boolean
    LANGUAGE plpgsql
    STABLE
    SECURITY DEFINER
    SET search_path = pg_catalog
    AS $fn$
    BEGIN
      RETURN EXISTS (SELECT 1 FROM pg_authid WHERE rolname = role_name AND rolpassword IS NOT NULL);
    END
    $fn$
  `);
  await db.query("REVOKE ALL ON FUNCTION crok_private.crok_role_password_set(text) FROM PUBLIC");
  await db.query("GRANT EXECUTE ON FUNCTION crok_private.crok_role_password_set(text) TO crok_backup");
}

/** Grants crok_backup and crok_restore on every schema crok already owns. */
export async function applyOwnedSchemaGrants(db) {
  await db.query(`
    DO $$
    DECLARE
      s text;
      rel record;
    BEGIN
      FOR s IN
        SELECT n.nspname
        FROM pg_namespace n
        JOIN pg_roles owner ON owner.oid = n.nspowner
        JOIN pg_database d ON d.datname = current_database()
        JOIN pg_roles dbowner ON dbowner.oid = d.datdba
        WHERE n.nspname <> 'information_schema'
          AND n.nspname !~ '^pg_'
          AND (
            owner.rolname = 'crok'
            OR (owner.rolname = 'pg_database_owner' AND dbowner.rolname = 'crok')
          )
      LOOP
        EXECUTE format('GRANT USAGE ON SCHEMA %I TO crok_backup, crok_restore', s);
        EXECUTE format('GRANT SELECT ON ALL TABLES IN SCHEMA %I TO crok_backup', s);
        EXECUTE format('GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA %I TO crok_backup', s);
        EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE crok IN SCHEMA %I GRANT SELECT ON TABLES TO crok_backup', s);
        EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE crok IN SCHEMA %I GRANT USAGE, SELECT ON SEQUENCES TO crok_backup', s);
        FOR rel IN
          SELECT c.relname, c.relkind
          FROM pg_class c
          JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = s
            AND c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S')
            AND NOT EXISTS (
              SELECT 1
              FROM pg_depend d
              JOIN pg_extension e ON e.oid = d.refobjid
              JOIN pg_roles extowner ON extowner.oid = e.extowner
              WHERE d.classid = 'pg_class'::regclass
                AND d.objid = c.oid
                AND d.refclassid = 'pg_extension'::regclass
                AND d.deptype = 'e'
                AND extowner.rolname <> 'crok'
            )
        LOOP
          IF rel.relkind = 'S' THEN
            EXECUTE format('GRANT USAGE, SELECT, UPDATE ON SEQUENCE %I.%I TO crok_restore', s, rel.relname);
          ELSE
            EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE, TRUNCATE ON TABLE %I.%I TO crok_restore', s, rel.relname);
          END IF;
        END LOOP;
        FOR rel IN
          SELECT c.relname, c.relkind
          FROM pg_class c
          JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = s
            AND c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S')
            AND EXISTS (
              SELECT 1
              FROM pg_depend d
              JOIN pg_extension e ON e.oid = d.refobjid
              JOIN pg_roles extowner ON extowner.oid = e.extowner
              WHERE d.classid = 'pg_class'::regclass
                AND d.objid = c.oid
                AND d.refclassid = 'pg_extension'::regclass
                AND d.deptype = 'e'
                AND extowner.rolname <> 'crok'
            )
        LOOP
          IF rel.relkind = 'S' THEN
            EXECUTE format('REVOKE USAGE, SELECT, UPDATE ON SEQUENCE %I.%I FROM crok_restore', s, rel.relname);
          ELSE
            EXECUTE format('REVOKE SELECT, INSERT, UPDATE, DELETE, TRUNCATE ON TABLE %I.%I FROM crok_restore', s, rel.relname);
          END IF;
        END LOOP;
        EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE crok IN SCHEMA %I GRANT SELECT, INSERT, UPDATE, DELETE, TRUNCATE ON TABLES TO crok_restore', s);
        EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE crok IN SCHEMA %I GRANT USAGE, SELECT, UPDATE ON SEQUENCES TO crok_restore', s);
      END LOOP;
    END $$
  `);
}

/**
 * The quiet catalog the dump path uses: owned-schema grants, plus a schema
 * created afterwards that is covered only by global default privileges.
 */
export async function applySteadyGrants(db) {
  await applyOwnedSchemaGrants(db);
  await db.query("CREATE SCHEMA extra AUTHORIZATION crok");
  await db.query("GRANT USAGE ON SCHEMA extra TO crok_backup");
  await db.query("GRANT USAGE ON SCHEMA extra TO crok_restore");
  await db.query("ALTER DEFAULT PRIVILEGES FOR ROLE crok GRANT SELECT ON TABLES TO crok_backup");
  await db.query("ALTER DEFAULT PRIVILEGES FOR ROLE crok GRANT USAGE, SELECT ON SEQUENCES TO crok_backup");
  await db.query("ALTER DEFAULT PRIVILEGES FOR ROLE crok GRANT SELECT, INSERT, UPDATE, DELETE, TRUNCATE ON TABLES TO crok_restore");
  await db.query("ALTER DEFAULT PRIVILEGES FOR ROLE crok GRANT USAGE, SELECT, UPDATE ON SEQUENCES TO crok_restore");
}

async function bootCluster() {
  const { default: EmbeddedPostgres } = await import("embedded-postgres");
  const pgDump = join(dirname(require.resolve("@equin/pg-client-linux-x64/package.json")), "native/bin/pg_dump");
  const pgRestore = join(dirname(require.resolve("@equin/pg-client-linux-x64/package.json")), "native/bin/pg_restore");
  const dir = mkdtempSync(join(tmpdir(), "crok-backup-rls-"));
  const dataDir = join(dir, "data");
  const bin = join(dir, "bin");
  const dumps = join(dir, "dumps");
  mkdirSync(bin);
  const port = await freePort();
  const ep = new EmbeddedPostgres({
    databaseDir: dataDir,
    port,
    user: "postgres",
    password: "password",
    persistent: false,
    // CI runners often have an unset or ungenerated locale. initdb inherits
    // the process environment and fails with "invalid locale settings"
    // unless LANG/LC_ALL are a locale that exists. C always does.
    initdbFlags: ["--locale=C", "--encoding=UTF8"],
    postgresFlags: ["-c", "shared_preload_libraries=pg_stat_statements"],
    onLog: () => {},
    onError: () => {},
  });
  let db;
  try {
    await ep.initialise();
    await ep.start();
    const appUrl = `postgresql://crok:apppw@127.0.0.1:${port}/crok?sslmode=disable`;
    const backupUrlFile = join(dir, "backup.url");
    const restoreUrlFile = join(dir, "restore.url");
    writeFileSync(backupUrlFile, `postgresql://crok_backup:bakpw@127.0.0.1:${port}/crok?sslmode=disable\n`, { mode: 0o600 });
    chmodSync(backupUrlFile, 0o600);
    writeFileSync(restoreUrlFile, `postgresql://crok_restore:restorepw@127.0.0.1:${port}/crok?sslmode=disable\n`, { mode: 0o600 });
    chmodSync(restoreUrlFile, 0o600);
    for (const name of ["psql", "dropdb", "createdb"]) {
      writeFileSync(join(bin, name), `#!/bin/sh\nexec ${shQuote(process.execPath)} ${shQuote(shim)} ${name} "$@"\n`, { mode: 0o755 });
    }
    symlinkSync(pgDump, join(bin, "pg_dump"));
    symlinkSync(pgRestore, join(bin, "pg_restore"));

    const admin = new pg.Client({ host: "127.0.0.1", port, user: "postgres", password: "password", database: "postgres" });
    admin.on("error", () => {});
    await admin.connect();
    await admin.query("CREATE ROLE crok LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT PASSWORD 'apppw'");
    await admin.query("CREATE ROLE crok_backup LOGIN NOSUPERUSER BYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT");
    await admin.query("CREATE ROLE crok_restore NOLOGIN NOSUPERUSER BYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT PASSWORD NULL");
    const verifier = scramVerifierFromDocs("bakpw");
    await admin.query(`ALTER ROLE crok_backup PASSWORD '${verifier}'`);
    const restoreVerifier = scramVerifierFromDocs("restorepw");
    const wrong = new pg.Client({ host: "127.0.0.1", port, user: "crok_backup", password: "not-the-password", database: "postgres" });
    wrong.on("error", () => {});
    await assert.rejects(wrong.connect(), /password/);
    const asBackup = new pg.Client({ host: "127.0.0.1", port, user: "crok_backup", password: "bakpw", database: "postgres" });
    asBackup.on("error", () => {});
    await asBackup.connect();
    await asBackup.end();
    await admin.query("CREATE DATABASE crok OWNER crok");
    await admin.end();

    db = new pg.Client({ host: "127.0.0.1", port, user: "postgres", password: "password", database: "crok" });
    db.on("error", () => {});
    await db.connect();
    await db.query("GRANT CONNECT ON DATABASE crok TO crok, crok_backup, crok_restore");
    await installPasswordFunction(db);
    await db.query("GRANT USAGE ON SCHEMA public TO crok_backup");
    await db.query("GRANT CREATE ON SCHEMA public TO crok");
    await db.query("SET ROLE crok");
    await db.query(`
      CREATE TABLE ai_access (
        id bigserial PRIMARY KEY,
        shop_id text NOT NULL,
        user_id text NOT NULL,
        action text NOT NULL,
        marker text NOT NULL
      )
    `);
    await db.query("ALTER TABLE ai_access ENABLE ROW LEVEL SECURITY");
    await db.query("ALTER TABLE ai_access FORCE ROW LEVEL SECURITY");
    await db.query(`
      CREATE POLICY ai_access_shop ON ai_access
        USING (shop_id = current_setting('crok.shop_id', true))
        WITH CHECK (shop_id = current_setting('crok.shop_id', true))
    `);
    await db.query(`
      CREATE FUNCTION ai_access_freeze() RETURNS trigger LANGUAGE plpgsql AS $fn$
      BEGIN
        RAISE EXCEPTION 'ai_access is append-only';
      END $fn$
    `);
    await db.query(`
      CREATE TRIGGER ai_access_freeze BEFORE UPDATE OR DELETE ON ai_access
        FOR EACH ROW EXECUTE FUNCTION ai_access_freeze()
    `);
    await db.query("CREATE TABLE shop_note (id int PRIMARY KEY, body text NOT NULL)");
    await db.query("INSERT INTO shop_note (id, body) VALUES (1, 'note-keep')");
    await db.query("RESET ROLE");
    await db.query("INSERT INTO ai_access (shop_id, user_id, action, marker) VALUES ('shop-a', 'u1', 'query', 'row-alpha'), ('shop-b', 'u2', 'ingest', 'row-beta')");
    await db.query("GRANT SELECT ON ALL TABLES IN SCHEMA public TO crok_backup");
    await db.query("GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO crok_backup");
    await db.query("ALTER DEFAULT PRIVILEGES FOR ROLE crok IN SCHEMA public GRANT SELECT ON TABLES TO crok_backup");
    await db.query("ALTER DEFAULT PRIVILEGES FOR ROLE crok IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO crok_backup");
    await db.query("CREATE SCHEMA graphile_worker AUTHORIZATION crok");
    await db.query("SET ROLE crok");
    await db.query(`
      CREATE TABLE graphile_worker.jobs (
        id bigserial PRIMARY KEY,
        task_name text NOT NULL
      )
    `);
    await db.query("CREATE VIEW graphile_worker.jobs_v AS SELECT id, task_name FROM graphile_worker.jobs");
    await db.query("RESET ROLE");
    await db.query("INSERT INTO graphile_worker.jobs (task_name) VALUES ('gw-keep')");

    const shellEnv = {
      DATABASE_URL: appUrl,
      CROK_BACKUP_URL_FILE: backupUrlFile,
      CROK_RESTORE_URL_FILE: restoreUrlFile,
    };
    const remoteBody = `
      set -eu
      . ${shQuote(backupSh)}
      trap cleanup EXIT
      remote=1
      BIN=${shQuote(bin)}
      DIR=${shQuote(dumps)}
      PORT=${port}
    `;
    const localBody = `
      set -eu
      . ${shQuote(backupSh)}
      trap cleanup EXIT
      remote=0
      BIN=${shQuote(bin)}
      DIR=${shQuote(dumps)}
      PORT=${port}
      pgu() {
        tool=$(basename "$1")
        shift
        PGPASSWORD=password PGSSLMODE=disable "$BIN/$tool" -h 127.0.0.1 -U postgres "$@"
      }
    `;
    const preflight = () => dash(`${remoteBody}
      load_remote
      load_backup_login
      backup_rls_preflight
    `, shellEnv);
    const ctx = { db, port, dir, remoteBody, localBody, shellEnv, preflight, restoreVerifier, pgDump, pgRestore };
    const cleanup = async () => {
      try {
        await db.end();
      } catch {
        // The caller may already have closed this client.
      }
      try {
        await ep.stop();
      } catch {
        // The cluster may already be down after a failed start.
      }
      rmSync(dir, { recursive: true, force: true });
    };
    return { ctx, cleanup };
  } catch (err) {
    if (db) {
      try { await db.end(); } catch { /* not connected */ }
    }
    try { await ep.stop(); } catch { /* not started */ }
    rmSync(dir, { recursive: true, force: true });
    throw err;
  }
}

function addrInUse(err) {
  const text = `${err?.message || ""} ${err?.stderr || ""} ${err}`;
  return /EADDRINUSE|address already in use/i.test(text);
}

export async function withBackupCluster(run) {
  const saved = localeSnapshot();
  applyLocale();
  // EmbeddedPostgres can briefly leave no open handles during initdb/start.
  // node --test then cancels the still-pending test with
  // "Promise resolution is still pending but the event loop has already resolved".
  const keepAlive = setInterval(() => {}, 1_000);
  let handle;
  try {
    let last;
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        handle = await bootCluster();
        last = null;
        break;
      } catch (err) {
        last = err;
        if (!addrInUse(err)) throw err;
      }
    }
    if (!handle) throw last;
    await run(handle.ctx);
  } finally {
    try {
      if (handle) await handle.cleanup();
    } finally {
      clearInterval(keepAlive);
      restoreLocale(saved);
    }
  }
}
