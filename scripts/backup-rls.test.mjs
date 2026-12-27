// Proves the backup path keeps ai_* rows under FORCE ROW LEVEL SECURITY.
// A throwaway Postgres 17 cluster (embedded-postgres) plus a real pg_dump.
// CI runners do not install a system Postgres; these binaries come from npm.
// Preflight cases live in the backup-rls-preflight-*.test.mjs files so they
// can run beside this dump and restore path instead of in front of it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pg from "pg";
import {
  applySteadyGrants,
  assertDash,
  backupSh,
  dash,
  linux,
  root,
  scramVerifierFromDocs,
  shQuote,
  withBackupCluster,
} from "./backup-rls-harness.mjs";

test("backup.sh refuses a remote dump that would run as crok", () => {
  const src = readFileSync(backupSh, "utf8");
  const code = src.split("\n").filter((line) => !line.trim().startsWith("#")).join("\n");
  assert.doesNotMatch(code, /enable-row-security/);
  const dataLines = src.split("\n").filter((line) => line.includes("--section=data"));
  assert.ok(dataLines.length >= 1, "loopback data section");
  for (const line of dataLines) assert.doesNotMatch(line, /--role/);
  const restoreFn = src.slice(src.indexOf("restore_database()"), src.indexOf("do_restore()"));
  assert.match(restoreFn, /restore_remote_transaction/);
  assert.match(restoreFn, /restore_local_swap/);
  assert.match(src, /restore-rls\.awk/);
  assert.match(src, /-1 -w/);
  assert.match(src, /was not changed/);
  assert.match(src, /crok_next/);
  assert.match(src, /crok_ext_members/);
  assert.doesNotMatch(src, /index\(obj, name "_"\)/);
  assert.doesNotMatch(src, /--section=pre-data --clean/);
  const awk = readFileSync(join(root, "packaging/lib/restore-rls.awk"), "utf8");
  assert.match(awk, /DISABLE ROW LEVEL SECURITY/);
  assert.match(awk, /FORCE ROW LEVEL SECURITY/);
  assert.match(awk, /NO FORCE ROW LEVEL SECURITY/);
  assert.doesNotMatch(restoreFn, /pg_as_backup/);
  assert.match(src, /crok_restore/);
  assert.match(src, /PASSWORD NULL/);
  assert.match(src, /Run the revoke/);
  assert.match(src, /pg_read_all_data/);
  assert.match(src, /pg_write_all_data/);
  assert.match(src, /crok_role_password_set/);
  assert.match(src, /-N crok_private/);
  assert.match(src, /-L "\$restore_list"/);
  assert.match(src, /prepare_restore_list/);
  assert.match(src, /\$4 == "EXTENSION"/);
  assert.match(src, /owner_filter/);
  assert.match(src, /pg_available_extension_versions/);
  assert.match(src, /trusted IS TRUE/);
  assert.match(src, /crok_private is missing/);
  assert.match(src, /can log in while unarmed/);
  assert.match(src, /has a password while unarmed/);
  assert.doesNotMatch(src, /restore_expect_armed/);
  assert.doesNotMatch(src, /load_restore_login/);
  assert.match(src, /REVOKE CREATE ON SCHEMA public FROM crok, PUBLIC/);
  assert.match(src, /CREATE EXTENSION IF NOT EXISTS pg_stat_statements/);
  assert.match(src, /CREATE SCHEMA IF NOT EXISTS crok_private/);
  assert.doesNotMatch(src, /ssh -/);
  assert.doesNotMatch(src, /root@/);
  assert.doesNotMatch(src, /\/etc\/crok\/restore\.url[^\n]*printf/);
  assert.match(src, /pg_dump" -p "\$PORT" -d crok -Fc/);
  assert.match(readFileSync(join(root, "packaging/lib/update.sh"), "utf8"), /backup\.sh check/);
  const docs = readFileSync(join(root, "docs/self-host-prod.md"), "utf8");
  assert.match(docs, /code-only reinstall/);
  assert.match(docs, /does not apply to `sudo crok update rollback --yes`/);
  assert.match(docs, /crok-db:5432/);
  assert.match(docs, /graphile_worker/);
  assert.match(docs, /mode 750 `root:crok`/);
  assert.doesNotMatch(docs, /install -d -m 755/);
  assert.doesNotMatch(docs, /printf '%s\\n' "\$pw"/);
  assert.doesNotMatch(docs, /crok_backup:%s@192\.0\.2\.33/);
  assert.doesNotMatch(docs, /PASSWORD 'PASTE'/);
  assert.match(docs, /efedc9c/);
  assert.match(docs, /192\.0\.2\.32\/32/);
  assert.match(docs, /192\.0\.2\.34/);
  assert.match(docs, /pg_read_all_data/);
  assert.match(docs, /pg_write_all_data/);
  assert.match(docs, /NOLOGIN/);
  assert.match(docs, /crok_role_password_set/);
  assert.match(docs, /crok-gpu-receipt\.py/);
  assert.match(docs, /crok-gpu-bid\.py/);
  assert.match(docs, /crok-gpu-push\.sh/);
  assert.match(docs, /node1/);
  assert.match(docs, /do not run on the GPU container/);
  assert.doesNotMatch(docs, /ssh -T root@crok-db/);
  assert.doesNotMatch(docs, /ssh -o BatchMode=yes root@crok-db/);
  assert.match(docs, /regexp_split_to_table\(btrim\(line\), '\[\[:space:\]\]\+'\)/);
  assert.match(docs, /must be owner of extension pg_stat_statements/);
  assert.match(docs, /COMMENT - EXTENSION/);
  assert.match(docs, /btree_gist/);
  assert.match(docs, /true for `crok`/);
  assert.match(docs, /A password on `crok` does not fail/);
  assert.match(docs, /the app container logs in as `crok`/);
  assert.doesNotMatch(docs, /false for `crok` and `crok_restore`/);
  assert.match(docs, /d\.deptype = 'e'/);
  assert.match(docs, /vault_files_pocket_id_fkey/);
  assert.match(docs, /was not changed/);
  assert.match(docs, /re-run CREATE EXTENSION and step 3/);
  assert.match(docs, /pg_depend/);
  assert.match(docs, /crok_next/);
  assert.match(src, /d\.deptype = 'e'/);
  assert.doesNotMatch(docs, /line <> allowed/);
  const privateAt = docs.indexOf("CREATE SCHEMA IF NOT EXISTS crok_private");
  const deployAt = docs.indexOf("Deploy this package only after");
  assert.ok(privateAt > deployAt, "crok_private is created after deploy, with the revoke");
  const verifier = scramVerifierFromDocs("bakpw");
  assert.doesNotMatch(verifier, /bakpw/);

  const dir = mkdtempSync(join(tmpdir(), "crok-backup-guard-"));
  const goodUrl = "postgresql://crok:apppw@10.1.0.5:5432/crok?sslmode=disable";
  const crokFile = join(dir, "crok.url");
  const openFile = join(dir, "open.url");
  writeFileSync(crokFile, "postgresql://crok:apppw@10.1.0.5:5432/crok?sslmode=disable\n", { mode: 0o600 });
  chmodSync(crokFile, 0o600);
  writeFileSync(openFile, "postgresql://crok_backup:bakpw@10.1.0.5:5432/crok?sslmode=disable\n", { mode: 0o644 });
  chmodSync(openFile, 0o644);
  const mismatchFile = join(dir, "mismatch.url");
  writeFileSync(mismatchFile, "postgresql://crok_backup:bakpw@" + ["192", "168", "15", "33"].join(".") + ":5432/crok?sslmode=disable\n", { mode: 0o600 });
  chmodSync(mismatchFile, 0o600);
  const script = (urlFile, body) => `
    set -eu
    export DATABASE_URL=${shQuote(goodUrl)}
    export CROK_BACKUP_URL_FILE=${shQuote(urlFile)}
    . ${shQuote(backupSh)}
    remote=1
    BIN=/bin
    PORT=5432
    ${body}
  `;
  try {
    const missing = dash(script(join(dir, "missing.url"), "backup_rls_preflight"));
    assert.notEqual(missing.status, 0);
    assert.match(missing.stderr, /zero rows/);
    assert.match(missing.stderr, /row-level security policy/);
    assert.match(missing.stderr, /crok_backup/);

    const open = dash(script(openFile, "backup_rls_preflight"));
    assert.notEqual(open.status, 0);
    assert.match(open.stderr, /mode 644/);

    const asCrok = dash(script(crokFile, `
      load_remote
      load_backup_login
    `));
    assert.notEqual(asCrok.status, 0, asCrok.stderr);
    assert.match(asCrok.stderr, /not crok_backup/);
    assert.doesNotMatch(asCrok.stdout + asCrok.stderr, /apppw/);

    const mismatch = dash(script(mismatchFile, `
      load_remote
      load_backup_login
    `));
    assert.notEqual(mismatch.status, 0, mismatch.stderr);
    assert.match(mismatch.stderr, /Copy the host, port, and database name from DATABASE_URL/);
    assert.match(mismatch.stderr, /exact text/);
    assert.match(mismatch.stderr, /192\.0\.2\.33/);
    assert.match(mismatch.stderr, /10\.1\.0\.5/);
    assert.match(mismatch.stderr, /certificate covers both/);
    assert.doesNotMatch(mismatch.stdout + mismatch.stderr, /bakpw/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("dump and restore keep forced-RLS rows on remote and local paths", { skip: !linux, timeout: 180_000 }, async () => {
  await withBackupCluster(async ({ db, port, dir, remoteBody, localBody, shellEnv, restoreVerifier, pgDump, pgRestore }) => {
    const allowedHba = "hostssl crok crok_restore " + ["192", "168", "15", "32"].join(".") + "/32 scram-sha-256";
    const hbaSame = async (line) => {
      const found = await db.query(
        `SELECT (
           (SELECT string_agg(tok, ' ' ORDER BY n) FROM regexp_split_to_table(btrim($1), '[[:space:]]+') WITH ORDINALITY AS s(tok, n))
           =
           (SELECT string_agg(tok, ' ' ORDER BY n) FROM regexp_split_to_table(btrim($2), '[[:space:]]+') WITH ORDINALITY AS s(tok, n))
         ) AS same`,
        [line, allowedHba],
      );
      return found.rows[0].same;
    };
    assert.equal(await hbaSame(allowedHba), true);
    assert.equal(await hbaSame("hostssl   crok\tcrok_restore   " + ["192", "168", "15", "32"].join(".") + "/32   scram-sha-256"), true);
    assert.equal(await hbaSame("hostssl crok crok_restore " + ["192", "168", "15", "34"].join(".") + "/32 scram-sha-256"), false);
    await applySteadyGrants(db);
    await db.end();

    const dumped = dash(`${remoteBody}
      do_backup --label remote
    `, shellEnv);
    assertDash(dumped, "remote do_backup");
    const remoteDump = dumped.stdout.trim().split("\n").pop().split(" (")[0];
    assert.ok(remoteDump.endsWith(".dump"), dumped.stdout);
    const remoteSql = spawnSync(pgRestore, ["-f", "-", remoteDump], { encoding: "utf8" });
    assert.equal(remoteSql.status, 0, remoteSql.stderr);
    assert.match(remoteSql.stdout, /row-alpha/);
    assert.match(remoteSql.stdout, /row-beta/);
    assert.match(remoteSql.stdout, /note-keep/);
    assert.match(remoteSql.stdout, /gw-keep/);
    assert.doesNotMatch(remoteSql.stdout, /crok_role_password_set/);
    assert.doesNotMatch(remoteSql.stdout, /crok_private/);

    const mid = new pg.Client({ host: "127.0.0.1", port, user: "postgres", password: "password", database: "crok" });
    mid.on("error", () => {});
    await mid.connect();
    await mid.query("INSERT INTO ai_access (shop_id, user_id, action, marker) VALUES ('shop-a', 'u1', 'query', 'row-gamma')");
    await mid.end();

    const unarmedRestore = dash(`${remoteBody}
      load_remote
      load_backup_login
      file=${shQuote(remoteDump)}
      restore_database
    `, shellEnv);
    assertDash(unarmedRestore, "unarmed remote restore");
    assert.doesNotMatch(unarmedRestore.stdout + unarmedRestore.stderr, /restorepw|bakpw/);

    const markedNote = new pg.Client({ host: "127.0.0.1", port, user: "postgres", password: "password", database: "crok" });
    markedNote.on("error", () => {});
    await markedNote.connect();
    const unarmedMarkers = await markedNote.query("SELECT marker FROM ai_access ORDER BY id");
    assert.deepEqual(unarmedMarkers.rows.map((row) => row.marker), ["row-alpha", "row-beta"]);
    await markedNote.query("UPDATE shop_note SET body = 'changed-after'");
    await markedNote.end();

    const armer = new pg.Client({ host: "127.0.0.1", port, user: "postgres", password: "password", database: "crok" });
    armer.on("error", () => {});
    await armer.connect();
    await armer.query("ALTER ROLE crok_restore NOINHERIT BYPASSRLS LOGIN");
    await armer.query(`ALTER ROLE crok_restore PASSWORD '${restoreVerifier}'`);
    await armer.end();

    const armedRestore = dash(`${remoteBody}
      load_remote
      load_backup_login
      file=${shQuote(remoteDump)}
      restore_database
    `, shellEnv);
    assert.notEqual(armedRestore.status, 0, armedRestore.stderr);
    assert.match(armedRestore.stderr, /can log in while unarmed/);
    assert.doesNotMatch(armedRestore.stdout + armedRestore.stderr, /restorepw|bakpw/);

    const disarmer = new pg.Client({ host: "127.0.0.1", port, user: "postgres", password: "password", database: "crok" });
    disarmer.on("error", () => {});
    await disarmer.connect();
    const kept = await disarmer.query("SELECT body FROM shop_note");
    assert.equal(kept.rows[0].body, "changed-after");
    await disarmer.query("UPDATE shop_note SET body = 'note-keep'");
    await disarmer.query("ALTER ROLE crok_restore NOLOGIN PASSWORD NULL");
    await disarmer.end();

    const after = new pg.Client({ host: "127.0.0.1", port, user: "postgres", password: "password", database: "crok" });
    after.on("error", () => {});
    await after.connect();
    const markers = await after.query("SELECT marker FROM ai_access ORDER BY id");
    assert.deepEqual(markers.rows.map((row) => row.marker), ["row-alpha", "row-beta"]);
    const note = await after.query("SELECT body FROM shop_note");
    assert.equal(note.rows[0].body, "note-keep");
    const jobs = await after.query("SELECT task_name FROM graphile_worker.jobs");
    assert.deepEqual(jobs.rows.map((row) => row.task_name), ["gw-keep"]);
    const owner = await after.query("SELECT r.rolname FROM pg_class c JOIN pg_roles r ON r.oid = c.relowner WHERE c.relname = 'ai_access'");
    assert.equal(owner.rows[0].rolname, "crok");
    const forced = await after.query("SELECT relforcerowsecurity FROM pg_class WHERE relname = 'ai_access'");
    assert.equal(forced.rows[0].relforcerowsecurity, true);
    const trigger = await after.query("SELECT tgname FROM pg_trigger WHERE tgname = 'ai_access_freeze'");
    assert.equal(trigger.rows.length, 1);
    await assert.rejects(after.query("DELETE FROM ai_access"), /append-only/);
    await after.query("SET ROLE crok");
    await after.query("BEGIN");
    await after.query("SELECT set_config('crok.shop_id', '', true)");
    const hidden = await after.query("SELECT count(*)::int AS n FROM ai_access");
    assert.equal(hidden.rows[0].n, 0);
    await after.query("SELECT set_config('crok.shop_id', 'shop-a', true)");
    const oneShop = await after.query("SELECT count(*)::int AS n FROM ai_access");
    assert.equal(oneShop.rows[0].n, 1);
    await after.query("ROLLBACK");
    await after.query("RESET ROLE");
    const fnBefore = await after.query("SELECT crok_private.crok_role_password_set('crok_restore') AS set");
    assert.equal(fnBefore.rows[0].set, false);
    await after.end();

    const privateDump = join(dir, "with-private.dump");
    const dumpPrivate = (user, password) => spawnSync(pgDump, ["-h", "127.0.0.1", "-p", String(port), "-U", user, "-d", "crok", "-Fc", "-f", privateDump], {
      encoding: "utf8",
      env: { ...process.env, PGPASSWORD: password, PGSSLMODE: "disable" },
    });
    let madePrivate = dumpPrivate("crok_backup", "bakpw");
    assert.equal(madePrivate.status, 0, madePrivate.stderr);
    let privateSql = spawnSync(pgRestore, ["-f", "-", privateDump], { encoding: "utf8" });
    assert.equal(privateSql.status, 0, privateSql.stderr);
    if (!/crok_private/.test(privateSql.stdout)) {
      madePrivate = dumpPrivate("postgres", "password");
      assert.equal(madePrivate.status, 0, madePrivate.stderr);
      privateSql = spawnSync(pgRestore, ["-f", "-", privateDump], { encoding: "utf8" });
      assert.equal(privateSql.status, 0, privateSql.stderr);
    }
    assert.match(privateSql.stdout, /crok_private/);
    assert.match(privateSql.stdout, /crok_role_password_set/);
    const marked = new pg.Client({ host: "127.0.0.1", port, user: "postgres", password: "password", database: "crok" });
    marked.on("error", () => {});
    await marked.connect();
    await marked.query("INSERT INTO ai_access (shop_id, user_id, action, marker) VALUES ('shop-a', 'u1', 'query', 'row-gamma')");
    await marked.end();
    const restoredPrivate = dash(`${remoteBody}
      load_remote
      load_backup_login
      file=${shQuote(privateDump)}
      restore_database
    `, shellEnv);
    assertDash(restoredPrivate, "restore a dump that contains crok_private");
    assert.doesNotMatch(restoredPrivate.stderr, /permission denied for schema crok_private/);
    assert.doesNotMatch(restoredPrivate.stderr, /DROP SCHEMA/);
    const afterPrivate = new pg.Client({ host: "127.0.0.1", port, user: "postgres", password: "password", database: "crok" });
    afterPrivate.on("error", () => {});
    await afterPrivate.connect();
    const privateMarkers = await afterPrivate.query("SELECT marker FROM ai_access ORDER BY id");
    assert.deepEqual(privateMarkers.rows.map((row) => row.marker), ["row-alpha", "row-beta"]);
    await afterPrivate.query(`ALTER ROLE crok_restore PASSWORD '${restoreVerifier}'`);
    const stillThere = await afterPrivate.query("SELECT crok_private.crok_role_password_set('crok_restore') AS set");
    assert.equal(stillThere.rows[0].set, true);
    await afterPrivate.query("ALTER ROLE crok_restore NOLOGIN PASSWORD NULL");
    const cleared = await afterPrivate.query("SELECT crok_private.crok_role_password_set('crok_restore') AS set");
    assert.equal(cleared.rows[0].set, false);
    await afterPrivate.end();

    const gist = new pg.Client({ host: "127.0.0.1", port, user: "postgres", password: "password", database: "crok" });
    gist.on("error", () => {});
    await gist.connect();
    await gist.query("CREATE EXTENSION pg_stat_statements");
    await gist.query("SET ROLE crok");
    await gist.query("CREATE EXTENSION btree_gist");
    await gist.query(`
      CREATE TABLE resource_assignments (
        shop_id int NOT NULL,
        employee_id int NOT NULL,
        field_job_id int NOT NULL,
        start_date date NOT NULL,
        end_date date NOT NULL,
        resource_kind text NOT NULL
      )
    `);
    await gist.query(`
      ALTER TABLE resource_assignments
        ADD CONSTRAINT resource_assignments_no_overlap
        EXCLUDE USING gist (
          shop_id WITH =,
          employee_id WITH =,
          field_job_id WITH =,
          daterange(start_date, end_date, '[]') WITH &&
        )
        WHERE (resource_kind = 'person')
    `);
    await gist.query("INSERT INTO resource_assignments VALUES (1, 2, 3, DATE '2024-01-01', DATE '2024-01-02', 'person')");
    await gist.query("RESET ROLE");
    await gist.end();
    const gistDump = dash(`${remoteBody}
      do_backup --label gist
    `, shellEnv);
    assertDash(gistDump, "dump with btree_gist");
    const gistFile = gistDump.stdout.trim().split("\n").pop().split(" (")[0];
    const dropGist = new pg.Client({ host: "127.0.0.1", port, user: "postgres", password: "password", database: "crok" });
    dropGist.on("error", () => {});
    await dropGist.connect();
    await dropGist.query("DROP EXTENSION btree_gist CASCADE");
    const goneExt = await dropGist.query("SELECT extname FROM pg_extension WHERE extname = 'btree_gist'");
    assert.equal(goneExt.rows.length, 0);
    const goneCon = await dropGist.query("SELECT conname FROM pg_constraint WHERE conname = 'resource_assignments_no_overlap'");
    assert.equal(goneCon.rows.length, 0);
    await dropGist.end();
    const restoredGist = dash(`${remoteBody}
      load_remote
      load_backup_login
      file=${shQuote(gistFile)}
      restore_database
    `, shellEnv);
    assertDash(restoredGist, "remote restore of a btree_gist dump");
    assert.doesNotMatch(restoredGist.stderr, /must be owner of extension/);
    assert.doesNotMatch(restoredGist.stderr, /permission denied to create extension/);
    assert.doesNotMatch(restoredGist.stderr, /no default operator class for access method "gist"/);
    const gistAfter = new pg.Client({ host: "127.0.0.1", port, user: "postgres", password: "password", database: "crok" });
    gistAfter.on("error", () => {});
    await gistAfter.connect();
    const remoteExt = await gistAfter.query(`
      SELECT e.extname, r.rolname AS owner
      FROM pg_extension e
      JOIN pg_roles r ON r.oid = e.extowner
      WHERE e.extname IN ('btree_gist', 'pg_stat_statements')
      ORDER BY 1
    `);
    assert.deepEqual(remoteExt.rows, [
      { extname: "btree_gist", owner: "crok" },
      { extname: "pg_stat_statements", owner: "postgres" },
    ]);
    const remoteCon = await gistAfter.query("SELECT conname FROM pg_constraint WHERE conname = 'resource_assignments_no_overlap'");
    assert.equal(remoteCon.rows.length, 1);
    const remoteAssign = await gistAfter.query("SELECT shop_id::text AS shop_id FROM resource_assignments");
    assert.deepEqual(remoteAssign.rows.map((row) => row.shop_id), ["1"]);
    await gistAfter.end();
    const localGist = dash(`${localBody}
      file=${shQuote(gistFile)}
      restore_database
    `, shellEnv);
    assertDash(localGist, "single-machine restore of a btree_gist dump");
    assert.doesNotMatch(localGist.stderr, /permission denied to create extension/);
    assert.doesNotMatch(localGist.stderr, /no default operator class for access method "gist"/);
    const localGistAfter = new pg.Client({ host: "127.0.0.1", port, user: "postgres", password: "password", database: "crok" });
    localGistAfter.on("error", () => {});
    await localGistAfter.connect();
    const localExt = await localGistAfter.query(`
      SELECT e.extname, r.rolname AS owner
      FROM pg_extension e
      JOIN pg_roles r ON r.oid = e.extowner
      WHERE e.extname IN ('btree_gist', 'pg_stat_statements')
      ORDER BY 1
    `);
    assert.deepEqual(localExt.rows, [
      { extname: "btree_gist", owner: "crok" },
      { extname: "pg_stat_statements", owner: "postgres" },
    ]);
    const localCon = await localGistAfter.query("SELECT conname FROM pg_constraint WHERE conname = 'resource_assignments_no_overlap'");
    assert.equal(localCon.rows.length, 1);
    const localAssign = await localGistAfter.query("SELECT shop_id::text AS shop_id FROM resource_assignments");
    assert.deepEqual(localAssign.rows.map((row) => row.shop_id), ["1"]);
    await localGistAfter.end();

    const asApp = new pg.Client({ host: "127.0.0.1", port, user: "crok", password: "apppw", database: "crok" });
    asApp.on("error", () => {});
    await asApp.connect();
    await assert.rejects(asApp.query("SET ROLE crok_backup"), /permission denied/i);
    await assert.rejects(asApp.query("SET ROLE crok_restore"), /permission denied/i);
    await asApp.end();

    const asCrok = spawnSync(pgDump, ["-h", "127.0.0.1", "-p", String(port), "-U", "crok", "-d", "crok", "-Fc", "-f", join(dir, "as-crok.dump")], {
      encoding: "utf8",
      env: { ...process.env, PGPASSWORD: "apppw", PGSSLMODE: "disable" },
    });
    assert.notEqual(asCrok.status, 0);
    assert.match(asCrok.stderr, /query would be affected by row-level security policy for table "ai_access"/);

    const enabled = spawnSync(pgDump, ["-h", "127.0.0.1", "-p", String(port), "-U", "crok", "-d", "crok", "--enable-row-security", "-Fc", "-f", join(dir, "enabled.dump")], {
      encoding: "utf8",
      env: { ...process.env, PGPASSWORD: "apppw", PGSSLMODE: "disable" },
    });
    assert.equal(enabled.status, 0, enabled.stderr);
    const enabledSql = spawnSync(pgRestore, ["-f", "-", join(dir, "enabled.dump")], { encoding: "utf8" });
    assert.equal(enabledSql.status, 0, enabledSql.stderr);
    assert.doesNotMatch(enabledSql.stdout, /row-alpha/);
    assert.doesNotMatch(enabledSql.stdout, /row-beta/);

    const member = new pg.Client({ host: "127.0.0.1", port, user: "postgres", password: "password", database: "crok" });
    member.on("error", () => {});
    await member.connect();
    await member.query("GRANT crok_backup TO crok");
    await member.end();
    const blocked = dash(`${remoteBody}
      load_remote
      load_backup_login
      backup_rls_preflight
    `, shellEnv);
    assert.notEqual(blocked.status, 0);
    assert.match(blocked.stderr, /must not be members/);
    assert.match(blocked.stderr, /zero rows/);
    const revoke = new pg.Client({ host: "127.0.0.1", port, user: "postgres", password: "password", database: "crok" });
    revoke.on("error", () => {});
    await revoke.connect();
    await revoke.query("REVOKE crok_backup FROM crok");
    await revoke.end();

    const localDump = dash(`${localBody}
      do_backup --label local
    `, shellEnv);
    assertDash(localDump, "local do_backup");
    const localFile = localDump.stdout.trim().split("\n").pop().split(" (")[0];
    const localSql = spawnSync(pgRestore, ["-f", "-", localFile], { encoding: "utf8" });
    assert.equal(localSql.status, 0, localSql.stderr);
    assert.match(localSql.stdout, /row-alpha/);
    assert.match(localSql.stdout, /row-beta/);

    const localRestore = dash(`${localBody}
      file=${shQuote(localFile)}
      restore_database
    `, shellEnv);
    assertDash(localRestore, "local restore_database");
    const localAfter = new pg.Client({ host: "127.0.0.1", port, user: "postgres", password: "password", database: "crok" });
    localAfter.on("error", () => {});
    await localAfter.connect();
    const localMarkers = await localAfter.query("SELECT marker FROM ai_access ORDER BY id");
    assert.deepEqual(localMarkers.rows.map((row) => row.marker), ["row-alpha", "row-beta"]);
    const localOwner = await localAfter.query("SELECT r.rolname FROM pg_class c JOIN pg_roles r ON r.oid = c.relowner WHERE c.relname = 'ai_access'");
    assert.equal(localOwner.rows[0].rolname, "crok");
    const localNote = await localAfter.query("SELECT body FROM shop_note");
    assert.equal(localNote.rows[0].body, "note-keep");
    const passwordSet = await localAfter.query("SELECT crok_private.crok_role_password_set('crok_restore') AS set");
    assert.equal(passwordSet.rows[0].set, false);
    const publicAcl = await localAfter.query("SELECT nspacl::text AS acl FROM pg_namespace WHERE nspname = 'public'");
    assert.match(publicAcl.rows[0].acl ?? "", /crok=U\//);
    assert.doesNotMatch(publicAcl.rows[0].acl ?? "", /crok=[^,}]*C/);
    await localAfter.end();
  });
});

test("single-machine restore of a prod dump skips pg_stat_statements grants", { skip: !linux, timeout: 180_000 }, async () => {
  await withBackupCluster(async ({ port, remoteBody, localBody, shellEnv, pgRestore }) => {
    const setup = new pg.Client({ host: "127.0.0.1", port, user: "postgres", password: "password", database: "crok" });
    setup.on("error", () => {});
    await setup.connect();
    await applySteadyGrants(setup);
    await setup.query("CREATE EXTENSION pg_stat_statements");
    await setup.query("GRANT SELECT ON TABLE public.pg_stat_statements TO crok");
    await setup.query("GRANT SELECT ON TABLE public.pg_stat_statements_info TO crok");
    await setup.query("SET ROLE crok");
    await setup.query("CREATE EXTENSION btree_gist");
    await setup.query(`
      CREATE TABLE resource_assignments (
        shop_id int NOT NULL,
        employee_id int NOT NULL,
        field_job_id int NOT NULL,
        start_date date NOT NULL,
        end_date date NOT NULL,
        resource_kind text NOT NULL
      )
    `);
    await setup.query(`
      ALTER TABLE resource_assignments
        ADD CONSTRAINT resource_assignments_no_overlap
        EXCLUDE USING gist (
          shop_id WITH =,
          employee_id WITH =,
          field_job_id WITH =,
          daterange(start_date, end_date, '[]') WITH &&
        )
        WHERE (resource_kind = 'person')
    `);
    await setup.query("INSERT INTO resource_assignments VALUES (1, 2, 3, DATE '2024-01-01', DATE '2024-01-02', 'person')");
    await setup.query("RESET ROLE");
    await setup.end();

    const dumped = dash(`${remoteBody}
      do_backup --label prod-ext
    `, shellEnv);
    assertDash(dumped, "dump with a postgres-owned pg_stat_statements grant");
    const file = dumped.stdout.trim().split("\n").pop().split(" (")[0];
    const toc = spawnSync(pgRestore, ["-l", file], { encoding: "utf8" });
    assert.equal(toc.status, 0, toc.stderr);
    const tocHits = toc.stdout.split("\n").filter((line) => /pg_stat_statements|EXTENSION - btree_gist/.test(line)).join("\n");
    assert.match(toc.stdout, /^[0-9].* EXTENSION - pg_stat_statements\s*$/m, tocHits);
    assert.match(toc.stdout, /^[0-9].* ACL public TABLE pg_stat_statements postgres\s*$/m, tocHits);
    assert.match(toc.stdout, /^[0-9].* ACL public TABLE pg_stat_statements_info postgres\s*$/m, tocHits);
    assert.match(toc.stdout, /^[0-9].* EXTENSION - btree_gist\s*$/m, tocHits);

    const drop = new pg.Client({ host: "127.0.0.1", port, user: "postgres", password: "password", database: "crok" });
    drop.on("error", () => {});
    await drop.connect();
    await drop.query("DROP EXTENSION pg_stat_statements CASCADE");
    const gone = await drop.query("SELECT extname FROM pg_extension WHERE extname = 'pg_stat_statements'");
    assert.equal(gone.rows.length, 0);
    const stillGist = await drop.query("SELECT extname FROM pg_extension WHERE extname = 'btree_gist'");
    assert.equal(stillGist.rows.length, 1);
    await drop.end();

    const listed = dash(`${localBody}
      prepare_restore_list ${shQuote(file)}
      cat "\$restore_list"
    `, shellEnv);
    assertDash(listed, "filter a prod dump when the target has no pg_stat_statements");
    assert.match(listed.stdout, /^;.* EXTENSION - pg_stat_statements\s*$/m);
    assert.match(listed.stdout, /^;.* ACL public TABLE pg_stat_statements /m);
    assert.match(listed.stdout, /^;.* ACL public TABLE pg_stat_statements_info /m);
    assert.match(listed.stdout, /^[0-9].* EXTENSION - btree_gist\s*$/m);
    assert.doesNotMatch(listed.stdout, /^[0-9].* EXTENSION - pg_stat_statements\s*$/m);
    assert.doesNotMatch(listed.stdout, /^[0-9].* ACL public TABLE pg_stat_statements /m);
    assert.doesNotMatch(listed.stdout, /^[0-9].* ACL public TABLE pg_stat_statements_info /m);

    const remoteRestored = dash(`${remoteBody}
      load_remote
      load_backup_login
      file=${shQuote(file)}
      restore_database
    `, shellEnv);
    assertDash(remoteRestored, "remote restore of a prod dump whose extension the target lacks");
    assert.doesNotMatch(remoteRestored.stderr, /permission denied to create extension/);
    assert.doesNotMatch(remoteRestored.stderr, /must be owner of extension/);
    assert.doesNotMatch(remoteRestored.stderr, /pg_stat_statements/);
    const remoteAfter = new pg.Client({ host: "127.0.0.1", port, user: "postgres", password: "password", database: "crok" });
    remoteAfter.on("error", () => {});
    await remoteAfter.connect();
    const remoteExt = await remoteAfter.query(`
      SELECT e.extname, r.rolname AS owner
      FROM pg_extension e
      JOIN pg_roles r ON r.oid = e.extowner
      WHERE e.extname IN ('btree_gist', 'pg_stat_statements')
      ORDER BY 1
    `);
    assert.deepEqual(remoteExt.rows, [{ extname: "btree_gist", owner: "crok" }]);
    assert.equal((await remoteAfter.query("SELECT to_regclass('public.pg_stat_statements') AS rel")).rows[0].rel, null);
    await remoteAfter.end();

    const restored = dash(`${localBody}
      file=${shQuote(file)}
      restore_database
    `, shellEnv);
    assertDash(restored, "single-machine restore of a prod dump");
    assert.doesNotMatch(restored.stderr, /permission denied to create extension/);
    assert.doesNotMatch(restored.stderr, /must be owner of extension/);
    assert.doesNotMatch(restored.stderr, /pg_stat_statements/);
    const after = new pg.Client({ host: "127.0.0.1", port, user: "postgres", password: "password", database: "crok" });
    after.on("error", () => {});
    await after.connect();
    const ext = await after.query(`
      SELECT e.extname, r.rolname AS owner
      FROM pg_extension e
      JOIN pg_roles r ON r.oid = e.extowner
      WHERE e.extname IN ('btree_gist', 'pg_stat_statements')
      ORDER BY 1
    `);
    assert.deepEqual(ext.rows, [{ extname: "btree_gist", owner: "crok" }]);
    assert.equal((await after.query("SELECT to_regclass('public.pg_stat_statements') AS rel")).rows[0].rel, null);
    const constraint = await after.query("SELECT conname FROM pg_constraint WHERE conname = 'resource_assignments_no_overlap'");
    assert.equal(constraint.rows.length, 1);
    const rows = await after.query("SELECT shop_id::text AS shop_id FROM resource_assignments");
    assert.deepEqual(rows.rows.map((row) => row.shop_id), ["1"]);
    await after.end();
  });
});
