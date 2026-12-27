// A remote restore used to run pre-data --clean while foreign keys still
// existed, so DROP TABLE public.vault_pockets failed and the transaction
// rolled back. The synthetic backup tests have no foreign keys, so they
// stayed green. This one applies the real migrations through 0129.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import pg from "pg";
import { pendingMigrations } from "./migration-plan.mjs";
import {
  applySteadyGrants,
  assertDash,
  dash,
  installPasswordFunction,
  linux,
  root,
  shQuote,
  withBackupCluster,
} from "./backup-rls-harness.mjs";

const countsSql = `
  SELECT
    (SELECT count(*)::int FROM vault_files) AS files,
    (SELECT count(*)::int FROM vault_pockets) AS pockets,
    (SELECT count(*)::int FROM projects) AS projects,
    (SELECT count(*)::int FROM estimate_revisions) AS revisions,
    (SELECT count(*)::int FROM field_jobs) AS jobs,
    (SELECT count(*)::int FROM pg_constraint WHERE conname = 'vault_files_pocket_id_fkey') AS pocket_fk,
    (SELECT count(*)::int FROM pg_constraint c JOIN pg_class r ON r.oid = c.conrelid WHERE r.relname = 'field_folders' AND c.contype = 'f') AS folder_fk
`;

function client(port, database, user = "postgres", password = "password") {
  const db = new pg.Client({ host: "127.0.0.1", port, user, password, database });
  db.on("error", () => {});
  return db;
}

async function applyThrough0129(db) {
  const entries = await readdir(join(root, "migrations"));
  const pending = pendingMigrations(entries, []).filter((item) => item.name < "0130");
  for (const { name } of pending) {
    const text = await readFile(join(root, "migrations", name), "utf8");
    try {
      await db.query("BEGIN");
      await db.query(text);
      await db.query("COMMIT");
    } catch (err) {
      try {
        await db.query("ROLLBACK");
      } catch {
        // The connection may already be dead.
      }
      const message = err instanceof Error ? err.message : String(err);
      throw new Error(`${name}: ${message}`);
    }
  }
  return pending.length;
}

test("real schema restore keeps foreign keys on the remote and loopback paths", { skip: !linux, timeout: 600_000 }, async () => {
  await withBackupCluster(async ({ db, port, remoteBody, localBody, shellEnv }) => {
    await db.end();
    const admin = client(port, "postgres");
    await admin.connect();
    await admin.query("DROP DATABASE crok WITH (FORCE)");
    await admin.query("CREATE DATABASE crok OWNER crok TEMPLATE template0");
    await admin.end();

    const owner = client(port, "crok", "crok", "apppw");
    await owner.connect();
    const applied = await applyThrough0129(owner);
    assert.ok(applied >= 120, `applied ${applied} migrations`);
    await owner.end();

    const grant = client(port, "crok");
    await grant.connect();
    await installPasswordFunction(grant);
    await applySteadyGrants(grant);
    const project = await grant.query(
      "INSERT INTO projects (user_id, year, seq, number, name) VALUES ('u1', 2026, 1, '2026-001', 'Bridge') RETURNING id",
    );
    const projectId = project.rows[0].id;
    await grant.query("INSERT INTO estimate_revisions (user_id, project_id, rev) VALUES ('u1', $1, 1)", [projectId]);
    const job = await grant.query(
      "INSERT INTO field_jobs (user_id, number, name) VALUES ('u1', 'J-1', 'Bridge job') RETURNING id",
    );
    await grant.query("INSERT INTO field_folders (job_id, name) VALUES ($1, 'Plans')", [job.rows[0].id]);
    await grant.query(`
      INSERT INTO vault_files (user_id, created_by, updated_by, filename, pocket_id)
      SELECT 'u1', 'u1', 'u1', 'plan.pdf', id FROM vault_pockets WHERE slug = 'estimating'
    `);
    const before = (await grant.query(countsSql)).rows[0];
    assert.equal(before.files, 1);
    assert.ok(before.pockets >= 1);
    assert.equal(before.projects, 1);
    assert.equal(before.revisions, 1);
    assert.equal(before.jobs, 1);
    assert.equal(before.pocket_fk, 1);
    assert.ok(before.folder_fk >= 1);
    await grant.end();

    const mutate = async () => {
      const row = client(port, "crok");
      await row.connect();
      await row.query("UPDATE projects SET name = 'mutated' WHERE number = '2026-001'");
      await row.query("DELETE FROM vault_files");
      await row.end();
    };
    const snapshot = async () => {
      const row = client(port, "crok");
      await row.connect();
      const counts = (await row.query(countsSql)).rows[0];
      const name = (await row.query("SELECT name FROM projects WHERE number = '2026-001'")).rows[0]?.name ?? null;
      const pgss = (await row.query("SELECT extname FROM pg_extension WHERE extname = 'pg_stat_statements'")).rows.length;
      await row.end();
      return { counts, name, pgss };
    };
    const expectRestored = async (label) => {
      const got = await snapshot();
      assert.deepEqual(got.counts, before, label);
      assert.equal(got.name, "Bridge", label);
      assert.equal(got.pgss, 0, label);
    };
    const expectCreateRevoked = async (label) => {
      const row = client(port, "crok");
      await row.connect();
      const acl = (await row.query("SELECT nspacl::text AS acl FROM pg_namespace WHERE nspname = 'public'")).rows[0].acl ?? "";
      assert.match(acl, /crok=U\//, label);
      assert.doesNotMatch(acl, /crok=[^,}]*C/, label);
      const set = (await row.query("SELECT crok_private.crok_role_password_set('crok_restore') AS set")).rows[0].set;
      assert.equal(set, false, label);
      await row.end();
    };

    const dumped = dash(`${remoteBody}\n      do_backup --label schema\n    `, shellEnv);
    assertDash(dumped, "dump the migrated schema");
    const file = dumped.stdout.trim().split("\n").pop().split(" (")[0];

    await mutate();
    const remotePlain = dash(`${remoteBody}
      load_remote
      load_backup_login
      file=${shQuote(file)}
      restore_database
    `, shellEnv);
    assertDash(remotePlain, "remote restore of a schema with foreign keys");
    assert.doesNotMatch(remotePlain.stderr, /cannot drop table/);
    await expectRestored("remote restore without pg_stat_statements");

    const localPlain = dash(`${localBody}
      file=${shQuote(file)}
      restore_database
    `, shellEnv);
    assertDash(localPlain, "loopback restore of a schema with foreign keys");
    assert.doesNotMatch(localPlain.stderr, /empty database/);
    await expectRestored("loopback restore without pg_stat_statements");
    await expectCreateRevoked("loopback restore without pg_stat_statements");

    const withExt = client(port, "crok");
    await withExt.connect();
    await withExt.query("CREATE EXTENSION pg_stat_statements");
    await withExt.query("GRANT SELECT ON TABLE public.pg_stat_statements TO crok, crok_backup");
    await withExt.query("GRANT SELECT ON TABLE public.pg_stat_statements_info TO crok, crok_backup");
    await withExt.end();

    const dumpedExt = dash(`${remoteBody}\n      do_backup --label schema-pgss\n    `, shellEnv);
    assertDash(dumpedExt, "dump the schema with pg_stat_statements");
    const extFile = dumpedExt.stdout.trim().split("\n").pop().split(" (")[0];

    const drop = client(port, "crok");
    await drop.connect();
    await drop.query("DROP EXTENSION pg_stat_statements CASCADE");
    await drop.end();
    await mutate();
    const remoteExt = dash(`${remoteBody}
      load_remote
      load_backup_login
      file=${shQuote(extFile)}
      restore_database
    `, shellEnv);
    assertDash(remoteExt, "remote restore when the target has no pg_stat_statements");
    assert.doesNotMatch(remoteExt.stderr, /permission denied to create extension/);
    assert.doesNotMatch(remoteExt.stderr, /must be owner of extension/);
    await expectRestored("remote restore of a pg_stat_statements dump");

    const localExt = dash(`${localBody}
      file=${shQuote(extFile)}
      restore_database
    `, shellEnv);
    assertDash(localExt, "loopback restore when the dump has pg_stat_statements");
    assert.doesNotMatch(localExt.stderr, /permission denied to create extension/);
    assert.doesNotMatch(localExt.stderr, /empty database/);
    assert.doesNotMatch(localExt.stderr, /pg_stat_statements/);
    await expectRestored("loopback restore of a pg_stat_statements dump");
    await expectCreateRevoked("loopback restore of a pg_stat_statements dump");

    const names = client(port, "postgres");
    await names.connect();
    const left = await names.query("SELECT datname FROM pg_database WHERE datname IN ('crok', 'crok_next', 'crok_prev', 'crok_ext_members') ORDER BY 1");
    assert.deepEqual(left.rows.map((row) => row.datname), ["crok"]);
    await names.end();
  });
});
