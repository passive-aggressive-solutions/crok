// Rollback on a split app/database: the update arms crok_restore itself,
// restarts CROK even when the restore fails, and the backup check accepts
// that arm only while this update holds the lock.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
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
  shQuote,
  withBackupCluster,
} from "./backup-rls-harness.mjs";

const updateSh = join(root, "packaging/lib/update.sh");
const armSqlStart = "CREATE OR REPLACE FUNCTION crok_private.crok_restore_arm";
const armSqlEnd = "GRANT EXECUTE ON FUNCTION crok_private.crok_restore_disarm() TO crok_backup;";
const failedLine = "DATABASE RESTORE FAILED. CROK was restarted on the previous package. The database was not restored.";

function armSql() {
  const docs = readFileSync(join(root, "docs/self-host-prod.md"), "utf8");
  const start = docs.indexOf(armSqlStart);
  const end = docs.indexOf(armSqlEnd, start);
  assert.ok(start > 0 && end > start, "step 3 includes crok_restore_arm and crok_restore_disarm");
  return docs.slice(start, end + armSqlEnd.length);
}

function deadPid() {
  for (let pid = 2_000_000_000; pid > 100_000; pid -= 997) {
    if (spawnSync("kill", ["-0", String(pid)]).status !== 0) return pid;
  }
  throw new Error("no unused pid");
}

test("update rollback arms inside its own run and the check stays strict otherwise", () => {
  const update = readFileSync(updateSh, "utf8");
  const backup = readFileSync(backupSh, "utf8");
  const doctor = readFileSync(join(root, "packaging/bin/crok"), "utf8");
  const nightly = readFileSync(join(root, "packaging/systemd/crok-backup.service"), "utf8");
  const main = update.slice(update.indexOf("# 1. Get and verify"));
  const rollback = update.slice(update.indexOf("do_rollback() {"), update.indexOf("rollback_or_exit() {"));
  const restoring = rollback.slice(rollback.indexOf("Restoring database"));
  assert.ok(main.includes("backup.sh check"), "update still checks before it changes anything");
  assert.equal(main.includes("arm_restore_for_rollback"), false, "the pre-update check is not inside the arm window");
  assert.ok(update.indexOf("backup.sh check") < update.indexOf('backup --label "pre-update-'));
  assert.ok(restoring.indexOf("rollback_disarm") < restoring.indexOf("restart_crok"));
  assert.ok(restoring.indexOf("restart_crok") < restoring.indexOf("return 1"));
  assert.doesNotMatch(rollback, /die "database restore failed/);
  assert.match(update, /trap rollback_cleanup EXIT/);
  assert.match(update, /rollback_disarm/);
  assert.match(update, /LoadCredential=crok_restore:/);
  assert.match(update, /LoadCredential=database_url:/);
  assert.match(update, /arm < "\$RESTORE_SECRET"/);
  assert.doesNotMatch(update, /--setenv=/);
  assert.doesNotMatch(update, /arm "\$RESTORE_SECRET"|arm "\$pw"|PASSWORD=/);
  assert.match(update, /CROK RESTORE DISARM FAILED/);
  assert.match(update, /\{ exec 8>&-; \}/);
  assert.doesNotMatch(update, /exec 8>&- 2>\/dev\/null/);
  assert.match(update, /rollback_note_line/);
  assert.match(update, /rollback_cleanup \|\| true; exit 1/);
  assert.match(backup, /permission denied/);
  assert.match(backup, /\*does\*not\*exist\*/);
  assert.match(backup, /rollback was interrupted/);
  const dropFn = backup.slice(backup.indexOf("restore_drop_extra_sql() {"), backup.indexOf("restore_remote_transaction() {"));
  assert.doesNotMatch(dropFn, /CASCADE/);
  assert.match(dropFn, /c\.relowner/);
  assert.match(dropFn, /restore_toc/);
  assert.match(dropFn, /outside that drop/);
  assert.match(backup, /restore_drop_extra_sql "\$restore_toc"/);
  assert.match(dropFn, /1259/);
  assert.match(dropFn, /%I/);
  assert.match(update, /restore_script_needs_arm/);
  assert.match(update, /RESTORE_ARM_ATTEMPTED/);
  assert.match(update, /armed_this_run/);
  assert.match(update, /sweep_stale_secret_files/);
  assert.match(update, /crok-private\.\$\$\./);
  assert.match(update, /crok-restore-secret\.\$\$\./);
  assert.match(update, /trap 'rollback_on_signal' INT TERM/);
  assert.match(update, /ROLLBACK_IN_PROGRESS/);
  assert.match(update, /ROLLBACK INTERRUPTED/);
  assert.match(update, /RESTORE_FINISHED/);
  assert.match(update, /RESTORE_RUNNING/);
  assert.match(update, /ROLLBACK_HEALTH/);
  assert.match(update, /rollback_restored/);
  assert.match(update, /rollback_record_failed/);
  assert.match(update, /deploy_note failed/);
  assert.match(update, /rollback_keep_lock restored/);
  assert.match(update, /signal_status=\$\?/);
  const restoredLines = update.slice(update.indexOf("ROLLBACK_RESTORED_LINE="), update.indexOf("\nROLLBACK_IN_PROGRESS=0"));
  assert.match(restoredLines, /after pg_restore finished/);
  assert.match(restoredLines, /during the health check/);
  assert.doesNotMatch(restoredLines, /post-migration/);
  const signalFn = update.slice(update.indexOf("rollback_on_signal() {"), update.indexOf("RESTORE_FAILED_LINE="));
  assert.ok(signalFn.indexOf("signal_status=$?") < signalFn.indexOf("RESTORE_RUNNING"));
  assert.match(backup, /lock_state" = restored/);
  const rollbackFn = update.slice(update.indexOf("do_rollback() {"), update.indexOf("rollback_or_exit() {"));
  const restoreAt = rollbackFn.indexOf('restore "$PRE_BACKUP"');
  const finishedAt = rollbackFn.indexOf("RESTORE_FINISHED=1");
  const disarmAt = rollbackFn.indexOf("rollback_disarm");
  assert.ok(rollbackFn.indexOf("RESTORE_FINISHED=0") >= 0 && rollbackFn.indexOf("RESTORE_FINISHED=0") < restoreAt);
  assert.ok(restoreAt >= 0 && finishedAt > restoreAt && disarmAt > finishedAt);
  assert.ok(signalFn.indexOf("RESTORE_FINISHED") < signalFn.indexOf("rollback_interrupted"));
  const runningAt = rollbackFn.indexOf("RESTORE_RUNNING=1");
  const runningOff = rollbackFn.indexOf("RESTORE_RUNNING=0", runningAt);
  assert.ok(runningAt >= 0 && runningAt < restoreAt && finishedAt < runningOff);
  assert.ok(rollbackFn.indexOf("ROLLBACK_HEALTH=1") > disarmAt);
  assert.match(backup, /restore_role_is_quiet/);
  assert.match(backup, /sweep_stale_secret_files/);
  assert.match(backup, /crok-pgpass\.\$\$\./);
  assert.match(backup, /crok-backup-pgpass\.\$\$\./);
  assert.match(backup, /crok-restore-sql\.\$\$\./);
  assert.match(backup, /crok-restore-toc\.\$\$\./);
  assert.match(backup, /crok-restore-list\.\$\$\./);
  assert.match(backup, /crok-restore-schemas\.\$\$\./);
  assert.match(backup, /crok-restore-pgpass\./);
  assert.match(backup, /pg_call_pass/);
  assert.doesNotMatch(backup, /pgpass=\$backup_pgpass/);
  assert.match(backup, /trap 'cleanup \|\| true; exit 1' INT TERM/);
  assert.match(backup, /newline or a tab/);
  assert.match(backup, /more than one crok-owned schema/);
  assert.ok(rollback.indexOf("restore_script_needs_arm") < rollback.indexOf("arm_restore_for_rollback"));
  assert.match(backup, /crok_restore_keep/);
  assert.match(backup, /crok_drop_extra/);
  assert.match(backup, /A stale lock is not a held flock/);
  assert.match(update, new RegExp(failedLine.replace(/[.]/g, "\\.")));
  assert.doesNotMatch(update, /deploy_finish failed\n\s*rollback_or_exit/);
  assert.equal((update.match(/if \[ "\$rollback" != 1 \]; then\n\s*deploy_finish failed/g) || []).length, 3);
  const finish = update.slice(update.indexOf("rollback_or_exit() {"), update.indexOf("# A test sources this file"));
  assert.ok(finish.indexOf("do_rollback") < finish.indexOf("deploy_finish failed"));
  assert.match(doctor, /backup\.sh" check/);
  assert.match(nightly, /crok backup --prune --label nightly/);
  assert.match(backup, /update_owns_restore_arm/);
  assert.match(backup, /clear_stale_restore_arm/);
  assert.match(backup, /can log in while unarmed/);
  assert.match(readFileSync(join(root, "docs/self-host-prod.md"), "utf8"), /crok_private\.crok_restore_disarm/);
  assert.match(readFileSync(join(root, "docs/self-host-prod.md"), "utf8"), /not itself protected/);
  const docs = readFileSync(join(root, "docs/self-host-prod.md"), "utf8");
  assert.match(docs, /before the next `crok update`/);
  assert.match(docs, /pg_class\.relowner/);
  assert.match(docs, /unfiltered `pg_restore -l`/);
  assert.match(docs, /outside that drop/);
  assert.match(docs, /pg_buffercache/);
  assert.match(docs, /does not grant SELECT/);
  assert.match(docs, /While `crok` is down the lock stays/);
  assert.match(docs, /already `NOLOGIN` with no password/);
  assert.match(docs, /longest crok-owned schema name/);
  assert.match(docs, /only held the lock/);
});

test("releasing the restore lock does not silence later errors", { skip: !linux }, () => {
  const dir = mkdtempSync(join(tmpdir(), "crok-lock-stderr-"));
  const lock = join(dir, "restore.lock");
  const result = spawnSync("dash", ["-c", `
    set -eu
    . ${shQuote(updateSh)}
    restore_arm_node() { printf '%s\\n' /bin/sh; }
    restore_arm_script() { printf '%s\\n' /bin/sh; }
    run_restore_arm() { return 1; }
    exec 8>${shQuote(lock)}
    flock -n 8
    RESTORE_LOCK_HELD=1
    RESTORE_ARMED=1
    rollback_disarm
    echo STILL_ON_STDERR >&2
  `], {
    encoding: "utf8",
    env: {
      ...process.env,
      CROK_UPDATE_LIB: "1",
      CROK_RELEASES_DIR: dir,
      CROK_UPDATE_RESTORE_LOCK: lock,
    },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /CROK RESTORE DISARM FAILED/);
  assert.match(result.stderr, /STILL_ON_STDERR/);
  assert.equal(spawnSync("flock", ["-n", lock, "true"]).status, 0);
  rmSync(dir, { recursive: true, force: true });
});

test("rollback arms crok_restore only when the installed backup.sh reads that login", { skip: !linux }, () => {
  const dir = mkdtempSync(join(tmpdir(), "crok-arm-need-"));
  const calls = join(dir, "calls");
  const node = join(dir, "node");
  const asCrokSh = join(dir, "backup-as-crok.sh");
  const armedSh = join(dir, "backup-armed.sh");
  const loginSh = join(dir, "backup-login.sh");
  const deb = join(dir, "prev.deb");
  writeFileSync(deb, "previous\n");
  const armJs = join(dir, "arm.mjs");
  writeFileSync(armJs, "#!/bin/sh\nexit 1\n");
  writeFileSync(node, `#!/bin/sh\nprintf '%s\\n' "$*" >> ${shQuote(calls)}\nexit 1\n`);
  writeFileSync(asCrokSh, `#!/bin/sh\nprintf '%s\\n' "restore:$*" >> ${shQuote(calls)}\nexit 0\n`);
  writeFileSync(armedSh, `#!/bin/sh\nrestore_expect_armed=1\nprintf '%s\\n' "restore:$*" >> ${shQuote(calls)}\nexit 0\n`);
  writeFileSync(loginSh, `#!/bin/sh\nload_restore_login() { :; }\nprintf '%s\\n' "restore:$*" >> ${shQuote(calls)}\nexit 0\n`);
  chmodSync(node, 0o755);
  chmodSync(asCrokSh, 0o755);
  chmodSync(armedSh, 0o755);
  chmodSync(loginSh, 0o755);
  function run(script) {
    rmSync(calls, { force: true });
    return spawnSync("dash", ["-c", `
      set -eu
      . ${shQuote(updateSh)}
      apt_install() { return 0; }
      healthy() { return 0; }
      deb_version() { printf '%s\\n' 0.9.0; }
      installed() { printf '%s\\n' 0.9.0; }
      deploy_record() { printf '%s\\n' skip; }
      PREV_DEB=${shQuote(deb)}
      PRE_BACKUP=${shQuote(deb)}
      if do_rollback; then echo ROLLBACK_OK; else echo ROLLBACK_FAIL; fi
    `], {
      encoding: "utf8",
      env: {
        PATH: process.env.PATH || "",
        HOME: process.env.HOME || "/tmp",
        LANG: "C",
        LC_ALL: "C",
        CROK_UPDATE_LIB: "1",
        CROK_BACKUP_REMOTE: "1",
        CROK_RELEASES_DIR: dir,
        CROK_UPDATE_RESTORE_LOCK: join(dir, "lock"),
        CROK_BACKUP_SH: script,
        CROK_NODE_BIN: node,
        CROK_RESTORE_ARM: armJs,
      },
    });
  }
  const asCrok = run(asCrokSh);
  assert.match(asCrok.stdout, /ROLLBACK_OK/, `${asCrok.stdout}\n${asCrok.stderr}`);
  assert.match(readFileSync(calls, "utf8"), /restore:restore/);
  assert.doesNotMatch(readFileSync(calls, "utf8"), /arm\.mjs/);
  assert.doesNotMatch(asCrok.stderr, /CROK RESTORE DISARM FAILED/);
  assert.equal(existsSync(join(dir, "lock")), false);
  const needs = run(armedSh);
  assert.match(needs.stdout, /ROLLBACK_FAIL/, `${needs.stdout}\n${needs.stderr}`);
  assert.match(readFileSync(calls, "utf8"), /arm\.mjs arm/);
  assert.doesNotMatch(readFileSync(calls, "utf8"), /restore:restore/);
  const login = run(loginSh);
  assert.match(login.stdout, /ROLLBACK_FAIL/, `${login.stdout}\n${login.stderr}`);
  assert.match(readFileSync(calls, "utf8"), /arm\.mjs arm/);
  assert.doesNotMatch(readFileSync(calls, "utf8"), /restore:restore/);
  rmSync(dir, { recursive: true, force: true });
});

test("a remote rollback restarts on the previous version and clears its own arm", { skip: !linux, timeout: 180_000 }, async () => {
  await withBackupCluster(async (ctx) => {
    const { db, port, dir, remoteBody, shellEnv } = ctx;
    const scriptNeedsArm = readFileSync(backupSh, "utf8").includes("restore_expect_armed")
      || readFileSync(backupSh, "utf8").includes("load_restore_login");
    const keepNames = ["bait space", "bait'q", "bait.dot", "bait'); DROP TABLE shop_note;--"];
    const dropNames = ["late space", "late'q", "late.dot", "late'); DROP TABLE shop_note;--", "bait", "space"];
    const qi = (name) => `"${String(name).replaceAll('"', '""')}"`;
    await applySteadyGrants(db);
    await db.query(armSql());
    await db.query("CREATE EXTENSION IF NOT EXISTS pg_stat_statements");
    await assert.rejects(
      db.query("SELECT crok_private.crok_restore_arm($1)", ["a".repeat(40)]),
      /only by crok_backup/,
    );
    const asCrok = new pg.Client({ host: "127.0.0.1", port, user: "crok", password: "apppw", database: "crok" });
    asCrok.on("error", () => {});
    await asCrok.connect();
    await assert.rejects(
      asCrok.query("SELECT crok_private.crok_restore_arm($1)", ["a".repeat(40)]),
      /permission denied/,
    );
    await asCrok.end();
    const asBackup = new pg.Client({ host: "127.0.0.1", port, user: "crok_backup", password: "bakpw", database: "crok" });
    asBackup.on("error", () => {});
    await asBackup.connect();
    await assert.rejects(
      asBackup.query("SELECT crok_private.crok_restore_arm($1)", ["too-short"]),
      /32 characters/,
    );

    const bin = join(dir, "stubs");
    const rel = join(dir, "releases");
    const restoreUrl = join(dir, "run-restore.url");
    const lockPath = join(dir, "restore.lock");
    mkdirSync(bin);
    mkdirSync(rel);
    const argvLog = join(dir, "argv.log");
    const svcLog = join(dir, "systemctl.log");
    const stateFile = join(dir, "crok-state");
    const aptLog = join(dir, "apt.log");
    const deployLog = join(dir, "deploy.log");
    const cliLog = join(dir, "cli.log");
    const nodeWrapper = join(bin, "node-wrap");
    const systemctl = join(bin, "systemctl");
    const cli = join(bin, "crok");
    writeFileSync(nodeWrapper, `#!/bin/sh
if env | grep -E '^[A-Za-z0-9_]+=[0-9a-f]{64}$' >/dev/null; then
  echo secret-in-env >&2
  exit 97
fi
printf '%s\\n' "$*" >> ${shQuote(argvLog)}
exec ${shQuote(process.execPath)} "$@"
`);
    writeFileSync(systemctl, `#!/bin/sh
printf '%s\\n' "$*" >> ${shQuote(svcLog)}
case "$1" in
  stop) printf '%s\\n' stopped > ${shQuote(stateFile)} ;;
  start|restart) printf '%s\\n' running > ${shQuote(stateFile)} ;;
  is-active) [ "$(cat ${shQuote(stateFile)} 2>/dev/null)" = running ]; exit $? ;;
esac
exit 0
`);
    writeFileSync(cli, `#!/bin/sh
printf '%s\\n' "$*" >> ${shQuote(cliLog)}
exit 0
`);
    chmodSync(nodeWrapper, 0o755);
    chmodSync(systemctl, 0o755);
    chmodSync(cli, 0o755);
    writeFileSync(stateFile, "running\n");
    const prevDeb = join(dir, "prev.deb");
    writeFileSync(prevDeb, "previous package\n");
    const env = {
      PATH: `${bin}:${process.env.PATH || ""}`,
      HOME: process.env.HOME || "/tmp",
      LANG: "C",
      LC_ALL: "C",
      CROK_BACKUP_LIB: "1",
      CROK_UPDATE_LIB: "1",
      CROK_BACKUP_REMOTE: "1",
      CROK_NODE_BIN: nodeWrapper,
      CROK_PGPASS_JS: join(root, "packaging/lib/pgpass-from-url.mjs"),
      CROK_PG_BIN: join(dir, "bin"),
      CROK_BACKUP_DIR: join(dir, "dumps"),
      CROK_BACKUP_URL_FILE: shellEnv.CROK_BACKUP_URL_FILE,
      CROK_RESTORE_URL_FILE: restoreUrl,
      CROK_UPDATE_RESTORE_LOCK: lockPath,
      CROK_BACKUP_SH: backupSh,
      CROK_RESTORE_ARM: join(root, "scripts/restore-arm.mjs"),
      CROK_CLI: cli,
      CROK_SYSTEMD_STUB: "1",
      CROK_RELEASES_DIR: rel,
      DATABASE_URL: shellEnv.DATABASE_URL,
    };
    await db.query("REVOKE ALL ON TABLE public.pg_stat_statements FROM PUBLIC, crok_backup");
    const extCheck = spawnSync("dash", [backupSh, "check"], { encoding: "utf8", env });
    assert.equal(extCheck.status, 0, `extension view without SELECT\nstdout: ${extCheck.stdout}\nstderr: ${extCheck.stderr}`);
    await db.query("GRANT SELECT ON TABLE public.pg_stat_statements TO PUBLIC");
    await db.query(`
      CREATE TABLE public.bait_pg_t (id int);
      CREATE VIEW public.bait_pg_v AS SELECT id FROM public.bait_pg_t;
      CREATE SEQUENCE public.bait_pg_s;
      CREATE ROLE bait_owner NOLOGIN;
      CREATE TABLE public.bait_role_t (id int);
      ALTER TABLE public.bait_role_t OWNER TO bait_owner
    `);
    await db.query("GRANT SELECT ON public.bait_pg_t, public.bait_pg_v, public.bait_role_t TO crok_backup");
    await db.query("GRANT SELECT, INSERT, UPDATE, DELETE, TRUNCATE ON public.bait_pg_t, public.bait_role_t TO crok_restore");
    await db.query("GRANT USAGE, SELECT ON SEQUENCE public.bait_pg_s TO crok_backup");
    await db.query("GRANT USAGE, SELECT, UPDATE ON SEQUENCE public.bait_pg_s TO crok_restore");
    const asKeep = new pg.Client({ host: "127.0.0.1", port, user: "crok", password: "apppw", database: "crok" });
    asKeep.on("error", () => {});
    await asKeep.connect();
    for (const name of keepNames) {
      await asKeep.query(`CREATE TABLE public.${qi(name)} (id int)`);
      await asKeep.query(`INSERT INTO public.${qi(name)} (id) VALUES (7)`);
    }
    await asKeep.query(`CREATE SCHEMA ${qi("odd sch")}`);
    await asKeep.query(`CREATE TABLE ${qi("odd sch")}.${qi("kept table")} (id int)`);
    await asKeep.query(`INSERT INTO ${qi("odd sch")}.${qi("kept table")} (id) VALUES (7)`);
    await asKeep.query(`GRANT USAGE ON SCHEMA ${qi("odd sch")} TO crok_backup, crok_restore`);
    await asKeep.end();
    const dumped = dash(`${remoteBody}
      do_backup --label pre-update
    `, shellEnv);
    assertDash(dumped, "pre-update dump");
    const dump = dumped.stdout.trim().split("\n").pop().split(" (")[0];
    await db.query("UPDATE shop_note SET body = 'after-migrate' WHERE id = 1");
    const asOwner = new pg.Client({ host: "127.0.0.1", port, user: "crok", password: "apppw", database: "crok" });
    asOwner.on("error", () => {});
    await asOwner.connect();
    await asOwner.query("CREATE TABLE migration_extra (id int)");
    await asOwner.query(`
      CREATE TABLE public.drawing_like (
        id int GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
        shop_id text NOT NULL,
        note_id int REFERENCES public.shop_note (id)
      );
      CREATE INDEX drawing_like_shop_idx ON public.drawing_like (shop_id);
      ALTER TABLE public.drawing_like ENABLE ROW LEVEL SECURITY;
      ALTER TABLE public.drawing_like FORCE ROW LEVEL SECURITY;
      CREATE POLICY drawing_like_shop ON public.drawing_like USING (true) WITH CHECK (true);
    `);
    for (const name of dropNames) {
      await asOwner.query(`CREATE TABLE public.${qi(name)} (id int)`);
    }
    await asOwner.query(`CREATE TABLE ${qi("odd sch")}.${qi("late table")} (id int)`);
    await asOwner.end();
    await db.query("CREATE TABLE public.late_pg_t (id int)");
    await db.query("GRANT SELECT ON public.late_pg_t TO crok_backup");
    await db.query("GRANT SELECT, INSERT, UPDATE, DELETE, TRUNCATE ON public.late_pg_t TO crok_restore");
    await db.query("SELECT pg_stat_statements_reset()");

    function runUpdate(body) {
      return spawnSync("dash", ["-c", body], { encoding: "utf8", env });
    }
    const prelude = `
      set -eu
      . ${shQuote(updateSh)}
      apt_install() { printf '%s\\n' "$1" > ${shQuote(aptLog)}; return 0; }
      healthy() { return 0; }
      deb_version() { printf '%s\\n' 1.0.0; }
      installed() { printf '%s\\n' 0.9.0; }
      deploy_record() { printf '%s\\n' "$*" >> ${shQuote(deployLog)}; printf '%s\\n' skip; }
      DEPLOY_ID=deploy-test
      PREV_DEB=${shQuote(prevDeb)}
    `;
    const ok = runUpdate(`${prelude}
      PRE_BACKUP=${shQuote(dump)}
      if do_rollback; then echo ROLLBACK_OK; else echo ROLLBACK_FAIL; fi
    `);
    assert.equal(ok.status, 0, `success rollback\nstdout: ${ok.stdout}\nstderr: ${ok.stderr}`);
    assert.match(ok.stdout, /ROLLBACK_OK/, `stdout: ${ok.stdout}\nstderr: ${ok.stderr}`);
    assert.doesNotMatch(`${ok.stdout}\n${ok.stderr}`, /postgresql:\/\/crok_restore:[0-9a-f]{32}@/);
    assert.equal(readFileSync(aptLog, "utf8").trim(), prevDeb);
    assert.equal(readFileSync(stateFile, "utf8").trim(), "running");
    const svc = readFileSync(svcLog, "utf8");
    assert.ok(svc.indexOf("stop") < svc.lastIndexOf("restart"), svc);
    assert.equal(existsSync(restoreUrl), false);
    assert.equal(existsSync(lockPath), false);
    if (scriptNeedsArm) {
      const argv = readFileSync(argvLog, "utf8");
      assert.match(argv, /restore-arm\.mjs arm/);
      assert.match(argv, /restore-arm\.mjs disarm/);
      assert.doesNotMatch(argv, /[0-9a-f]{64}/);
    } else {
      const argv = existsSync(argvLog) ? readFileSync(argvLog, "utf8") : "";
      assert.doesNotMatch(argv, /restore-arm\.mjs/, argv);
    }
    const recordErr = existsSync(join(rel, "record.err")) ? readFileSync(join(rel, "record.err"), "utf8") : "";
    assert.doesNotMatch(recordErr, /postgresql:\/\/crok_restore:/);
    const role = await db.query("SELECT rolcanlogin, rolpassword IS NOT NULL AS password_set FROM pg_authid WHERE rolname = 'crok_restore'");
    assert.equal(role.rows[0].rolcanlogin, false);
    assert.equal(role.rows[0].password_set, false);
    const note = await db.query("SELECT body FROM shop_note WHERE id = 1");
    assert.equal(note.rows[0].body, "note-keep");
    assert.equal((await db.query("SELECT to_regclass('public.migration_extra')")).rows[0].to_regclass, null);
    assert.equal((await db.query("SELECT to_regclass('public.drawing_like')")).rows[0].to_regclass, null);
    assert.equal((await db.query("SELECT to_regclass('public.shop_note')")).rows[0].to_regclass, "shop_note");
    const kept = await db.query(`
      SELECT n.nspname || '.' || c.relname AS rel, r.rolname AS owner
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      JOIN pg_roles r ON r.oid = c.relowner
      WHERE n.nspname = 'public'
        AND c.relname IN ('bait_pg_t', 'bait_pg_v', 'bait_pg_s', 'bait_role_t', 'late_pg_t')
      ORDER BY c.relname
    `);
    assert.deepEqual(kept.rows, [
      { rel: "public.bait_pg_s", owner: "postgres" },
      { rel: "public.bait_pg_t", owner: "postgres" },
      { rel: "public.bait_pg_v", owner: "postgres" },
      { rel: "public.bait_role_t", owner: "bait_owner" },
      { rel: "public.late_pg_t", owner: "postgres" },
    ]);
    const stillNamed = await db.query(
      "SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relname = ANY($1::text[])",
      [keepNames],
    );
    assert.deepEqual(stillNamed.rows.map((row) => row.relname).sort(), [...keepNames].sort());
    const droppedNamed = await db.query(
      "SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relname = ANY($1::text[])",
      [dropNames],
    );
    assert.deepEqual(droppedNamed.rows, []);
    const marker = await db.query(`SELECT id FROM public.${qi("bait space")}`);
    assert.equal(Number(marker.rows[0].id), 7);
    const oddKept = await db.query(`SELECT id FROM ${qi("odd sch")}.${qi("kept table")}`);
    assert.equal(Number(oddKept.rows[0].id), 7);
    assert.equal((await db.query("SELECT to_regclass($1) AS rel", ['"odd sch"."late table"'])).rows[0].rel, null);
    const tocOne = join(dir, "toc-one.txt");
    writeFileSync(tocOne, "1; 1259 1 TABLE odd sch kept table crok\n");
    const oneSplit = dash(`${remoteBody}
      load_remote
      load_backup_login
      restore_drop_extra_sql ${shQuote(tocOne)}
    `, shellEnv);
    assert.equal(oneSplit.status, 0, `one schema split\nstdout: ${oneSplit.stdout}\nstderr: ${oneSplit.stderr}`);
    assert.match(oneSplit.stdout, /kept table/);
    const asOdd = new pg.Client({ host: "127.0.0.1", port, user: "crok", password: "apppw", database: "crok" });
    asOdd.on("error", () => {});
    await asOdd.connect();
    await asOdd.query(`CREATE SCHEMA ${qi("odd")}`);
    await asOdd.query(`CREATE TABLE ${qi("odd")}.${qi("sch t")} (id int)`);
    await asOdd.query(`INSERT INTO ${qi("odd")}.${qi("sch t")} (id) VALUES (9)`);
    await asOdd.query(`CREATE TABLE ${qi("odd sch")}.${qi("late table")} (id int)`);
    await asOdd.query(`GRANT USAGE ON SCHEMA ${qi("odd")} TO crok_backup, crok_restore`);
    await asOdd.query(`GRANT SELECT ON ALL TABLES IN SCHEMA ${qi("odd")} TO crok_backup`);
    const tocOdd = join(dir, "toc-odd.txt");
    writeFileSync(tocOdd, "1; 1259 1 TABLE odd sch kept table crok\n2; 1259 2 TABLE odd sch t crok\n");
    const refusedOdd = dash(`${remoteBody}
      load_remote
      load_backup_login
      if restore_drop_extra_sql ${shQuote(tocOdd)}; then echo SHOULD_FAIL; exit 1; fi
      echo REFUSED
    `, shellEnv);
    assert.equal(refusedOdd.status, 0, `overlapping schemas\nstdout: ${refusedOdd.stdout}\nstderr: ${refusedOdd.stderr}`);
    assert.match(refusedOdd.stdout, /REFUSED/);
    assert.match(refusedOdd.stderr, /more than one crok-owned schema/);
    assert.doesNotMatch(refusedOdd.stdout, /SHOULD_FAIL/);
    assert.equal(Number((await db.query(`SELECT id FROM ${qi("odd")}.${qi("sch t")}`)).rows[0].id), 9);
    assert.notEqual((await db.query("SELECT to_regclass($1) AS rel", ['"odd sch"."late table"'])).rows[0].rel, null);
    assert.equal(Number((await db.query(`SELECT id FROM ${qi("odd sch")}.${qi("kept table")}`)).rows[0].id), 7);
    await asOdd.query(`DROP SCHEMA ${qi("odd")} CASCADE`);
    await asOdd.query(`DROP TABLE ${qi("odd sch")}.${qi("late table")}`);
    await asOdd.end();
    const asNl = new pg.Client({ host: "127.0.0.1", port, user: "crok", password: "apppw", database: "crok" });
    asNl.on("error", () => {});
    await asNl.connect();
    await asNl.query('CREATE SCHEMA "nl\nsch"');
    await asNl.end();
    const tocNl = join(dir, "toc-nl.txt");
    writeFileSync(tocNl, "1; 1259 1 TABLE public shop_note crok\n");
    const refusedNl = dash(`${remoteBody}
      load_remote
      load_backup_login
      if restore_drop_extra_sql ${shQuote(tocNl)}; then echo SHOULD_FAIL; exit 1; fi
      echo REFUSED
    `, shellEnv);
    assert.equal(refusedNl.status, 0, `newline schema\nstdout: ${refusedNl.stdout}\nstderr: ${refusedNl.stderr}`);
    assert.match(refusedNl.stdout, /REFUSED/);
    assert.match(refusedNl.stderr, /newline or a tab/);
    await db.query('DROP SCHEMA "nl\nsch"');
    const tracked = await db.query("SELECT query FROM pg_stat_statements WHERE query ILIKE '%crok_restore_arm%' OR query ILIKE '%crok_restore_disarm%'");
    for (const row of tracked.rows) {
      assert.match(row.query, /\$1|crok_restore_disarm/);
      assert.doesNotMatch(row.query, /[0-9a-f]{64}/);
    }
    const leaked = await db.query("SELECT query FROM pg_stat_statements WHERE query ~ '[0-9a-f]{64}'");
    assert.deepEqual(leaked.rows, []);

    await db.query("UPDATE shop_note SET body = 'outside-dep' WHERE id = 1");
    const asProbe = new pg.Client({ host: "127.0.0.1", port, user: "crok", password: "apppw", database: "crok" });
    asProbe.on("error", () => {});
    await asProbe.connect();
    await asProbe.query("CREATE TABLE public.probe (id int PRIMARY KEY)");
    await asProbe.query("CREATE SEQUENCE public.probe_n_seq");
    await asProbe.end();
    await db.query("CREATE SCHEMA other");
    await db.query("CREATE TABLE other.late_fk_t (probe_id int, n int)");
    await db.query("ALTER TABLE other.late_fk_t ADD CONSTRAINT late_fk_t_probe_id_fkey FOREIGN KEY (probe_id) REFERENCES public.probe (id)");
    await db.query("CREATE VIEW other.late_dep_v AS SELECT id FROM public.probe");
    await db.query("ALTER TABLE other.late_fk_t ALTER COLUMN n SET DEFAULT nextval('public.probe_n_seq')");
    await db.query("GRANT USAGE ON SCHEMA other TO crok_backup");
    await db.query("GRANT SELECT ON ALL TABLES IN SCHEMA other TO crok_backup");
    const expectsArmed = readFileSync(backupSh, "utf8").includes("restore_expect_armed");
    if (expectsArmed) {
      const outsidePassword = "c".repeat(40);
      await asBackup.query("SELECT crok_private.crok_restore_arm($1)", [outsidePassword]);
      writeFileSync(restoreUrl, `postgresql://crok_restore:${outsidePassword}@127.0.0.1:${port}/crok?sslmode=disable\n`, { mode: 0o600 });
    }
    const outside = spawnSync("dash", [backupSh, "restore", dump, "--yes"], { encoding: "utf8", env });
    assert.notEqual(outside.status, 0, outside.stdout);
    assert.match(outside.stderr, /other\.late_dep_v/);
    assert.match(outside.stderr, /late_fk_t_probe_id_fkey/);
    assert.match(outside.stderr, /other\.late_fk_t\.n/);
    assert.match(outside.stderr, /was not changed/);
    assert.equal((await db.query("SELECT body FROM shop_note WHERE id = 1")).rows[0].body, "outside-dep");
    assert.equal((await db.query("SELECT to_regclass('public.probe')")).rows[0].to_regclass, "probe");
    assert.equal((await db.query("SELECT to_regclass('other.late_dep_v')")).rows[0].to_regclass, "other.late_dep_v");
    assert.equal((await db.query("SELECT to_regclass('public.late_pg_t')")).rows[0].to_regclass, "late_pg_t");
    const fkStill = await db.query("SELECT conname FROM pg_constraint WHERE conname = 'late_fk_t_probe_id_fkey'");
    assert.equal(fkStill.rows.length, 1);
    const defStill = await db.query(`
      SELECT a.attname
      FROM pg_attrdef d
      JOIN pg_attribute a ON a.attrelid = d.adrelid AND a.attnum = d.adnum
      JOIN pg_class c ON c.oid = d.adrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'other' AND c.relname = 'late_fk_t' AND a.attname = 'n'
    `);
    assert.equal(defStill.rows.length, 1);
    await db.query("DROP VIEW other.late_dep_v");
    await db.query("ALTER TABLE other.late_fk_t ALTER COLUMN n DROP DEFAULT");
    await db.query("ALTER TABLE other.late_fk_t DROP CONSTRAINT late_fk_t_probe_id_fkey");
    await db.query("DROP TABLE public.probe");
    await db.query("DROP SEQUENCE public.probe_n_seq");
    await db.query("DROP TABLE other.late_fk_t");
    await db.query("DROP SCHEMA other");
    if (expectsArmed) {
      await asBackup.query("SELECT crok_private.crok_restore_disarm()");
      rmSync(restoreUrl, { force: true });
    }
    writeFileSync(stateFile, "running\n");
    assert.equal((await db.query("SELECT rolcanlogin FROM pg_authid WHERE rolname = 'crok_restore'")).rows[0].rolcanlogin, false);

    await db.query("UPDATE shop_note SET body = 'after-migrate' WHERE id = 1");
    rmSync(svcLog, { force: true });
    const bad = join(dir, "bad.dump");
    writeFileSync(bad, "not a database dump\n");
    const failed = runUpdate(`${prelude}
      PRE_BACKUP=${shQuote(bad)}
      if do_rollback; then echo ROLLBACK_OK; else echo ROLLBACK_FAIL; exit 1; fi
    `);
    assert.notEqual(failed.status, 0, failed.stdout);
    assert.match(failed.stdout, /ROLLBACK_FAIL/);
    assert.match(`${failed.stderr}\n${readFileSync(join(rel, "history"), "utf8")}`, new RegExp(failedLine.replace(/[.]/g, "\\.")));
    assert.match(readFileSync(deployLog, "utf8"), new RegExp(failedLine.replace(/[.]/g, "\\.")));
    assert.equal(readFileSync(stateFile, "utf8").trim(), "running");
    assert.match(readFileSync(svcLog, "utf8"), /restart/);
    assert.equal((await db.query("SELECT body FROM shop_note WHERE id = 1")).rows[0].body, "after-migrate");
    const still = await db.query("SELECT rolcanlogin, rolpassword IS NOT NULL AS password_set FROM pg_authid WHERE rolname = 'crok_restore'");
    assert.equal(still.rows[0].rolcanlogin, false);
    assert.equal(still.rows[0].password_set, false);
    assert.equal(existsSync(restoreUrl), false);
    assert.doesNotMatch(`${failed.stdout}\n${failed.stderr}`, /postgresql:\/\/crok_restore:[0-9a-f]{32}@/);

    const crashed = runUpdate(`${prelude}
      trap rollback_cleanup EXIT
      arm_restore_for_rollback || die "arm failed"
      die "simulated crash"
    `);
    assert.notEqual(crashed.status, 0, crashed.stdout);
    assert.match(crashed.stderr, /simulated crash/);
    assert.doesNotMatch(crashed.stderr, /postgresql:\/\/crok_restore:/);
    const afterCrash = await db.query("SELECT rolcanlogin, rolpassword IS NOT NULL AS password_set FROM pg_authid WHERE rolname = 'crok_restore'");
    assert.equal(afterCrash.rows[0].rolcanlogin, false, "trap disarms after a crash");
    assert.equal(afterCrash.rows[0].password_set, false);
    assert.equal(existsSync(restoreUrl), false);

    const password = "c".repeat(40);
    await asBackup.query("SELECT crok_private.crok_restore_arm($1)", [password]);
    writeFileSync(restoreUrl, `postgresql://crok_restore:${password}@127.0.0.1:${port}/crok?sslmode=disable\n`, { mode: 0o600 });
    const flag = join(dir, "hold-lock");
    writeFileSync(flag, "hold\n");
    const holder = spawn("dash", ["-c", `
      set -eu
      exec 8>${shQuote(lockPath)}
      flock 8
      printf '%s\\n' "$$" >&8
      echo ready
      while [ -f ${shQuote(flag)} ]; do sleep 0.05; done
    `], { stdio: ["ignore", "pipe", "pipe"] });
    let holderErr = "";
    holder.stderr.on("data", (chunk) => { holderErr += chunk; });
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`lock holder did not start\n${holderErr}`)), 5000);
      const onExit = (code) => {
        clearTimeout(timer);
        reject(new Error(`lock holder exited ${code}\n${holderErr}`));
      };
      holder.once("exit", onExit);
      holder.stdout.on("data", (chunk) => {
        if (String(chunk).includes("ready")) {
          clearTimeout(timer);
          holder.removeListener("exit", onExit);
          resolve();
        }
      });
    });
    const owned = spawnSync("dash", [backupSh, "check"], { encoding: "utf8", env });
    assert.equal(owned.status, 0, `owned arm\nstdout: ${owned.stdout}\nstderr: ${owned.stderr}`);
    assert.match(owned.stdout, /backup check ok/);
    const during = await db.query("SELECT rolcanlogin FROM pg_authid WHERE rolname = 'crok_restore'");
    assert.equal(during.rows[0].rolcanlogin, true, "a live update keeps the arm");
    rmSync(flag);
    await new Promise((resolve) => holder.once("exit", resolve));
    const stale = spawnSync("dash", [backupSh, "check"], { encoding: "utf8", env });
    assert.equal(stale.status, 0, `stale arm\nstdout: ${stale.stdout}\nstderr: ${stale.stderr}`);
    assert.match(stale.stdout, /backup check ok/);
    const cleaned = await db.query("SELECT rolcanlogin, rolpassword IS NOT NULL AS password_set FROM pg_authid WHERE rolname = 'crok_restore'");
    assert.equal(cleaned.rows[0].rolcanlogin, false);
    assert.equal(cleaned.rows[0].password_set, false);
    assert.equal(existsSync(restoreUrl), false);
    assert.equal(existsSync(lockPath), false);

    await asBackup.query("SELECT crok_private.crok_restore_arm($1)", [password]);
    const manual = spawnSync("dash", [backupSh, "check"], { encoding: "utf8", env });
    assert.notEqual(manual.status, 0, manual.stdout);
    assert.match(manual.stderr, /can log in while unarmed/);
    const nightlyRun = spawnSync("dash", [backupSh, "backup", "--label", "nightly"], { encoding: "utf8", env });
    assert.notEqual(nightlyRun.status, 0, nightlyRun.stdout);
    assert.match(nightlyRun.stderr, /can log in while unarmed/);
    writeFileSync(restoreUrl, `postgresql://crok_restore:${password}@127.0.0.1:${port}/crok?sslmode=disable\n`, { mode: 0o600 });
    const manualUrl = spawnSync("dash", [backupSh, "check"], { encoding: "utf8", env });
    assert.notEqual(manualUrl.status, 0, manualUrl.stdout);
    assert.match(manualUrl.stderr, /\/run\/crok-restore\.url exists while crok_restore is unarmed/);
    writeFileSync(lockPath, `${deadPid()}\n`);
    await db.query("REVOKE EXECUTE ON FUNCTION crok_private.crok_restore_disarm() FROM crok_backup");
    const denied = spawnSync("dash", [backupSh, "check"], { encoding: "utf8", env });
    assert.notEqual(denied.status, 0, denied.stdout);
    assert.match(denied.stderr, /permission denied/);
    assert.doesNotMatch(denied.stderr, /is missing/);
    assert.equal(existsSync(lockPath), true, "a denied disarm leaves the lock for the next doctor");
    await db.query("GRANT EXECUTE ON FUNCTION crok_private.crok_restore_disarm() TO crok_backup");
    const doctorStale = spawnSync("dash", [backupSh, "check"], { encoding: "utf8", env });
    assert.equal(doctorStale.status, 0, `doctor clears a dead pid\nstdout: ${doctorStale.stdout}\nstderr: ${doctorStale.stderr}`);
    const gone = await db.query("SELECT rolcanlogin FROM pg_authid WHERE rolname = 'crok_restore'");
    assert.equal(gone.rows[0].rolcanlogin, false);
    assert.equal(existsSync(lockPath), false);
    assert.equal(existsSync(restoreUrl), false);

    writeFileSync(lockPath, `${deadPid()}\n`);
    writeFileSync(restoreUrl, `postgresql://crok_restore:quiet@127.0.0.1:${port}/crok?sslmode=disable\n`, { mode: 0o600 });
    await db.query("REVOKE EXECUTE ON FUNCTION crok_private.crok_restore_disarm() FROM crok_backup");
    const quietLock = spawnSync("dash", [backupSh, "check"], { encoding: "utf8", env });
    assert.equal(quietLock.status, 0, `quiet stale lock\nstdout: ${quietLock.stdout}\nstderr: ${quietLock.stderr}`);
    assert.match(quietLock.stdout, /backup check ok/);
    assert.doesNotMatch(quietLock.stderr, /permission denied/);
    assert.equal(existsSync(lockPath), false);
    assert.equal(existsSync(restoreUrl), false);
    assert.equal((await db.query("SELECT rolcanlogin FROM pg_authid WHERE rolname = 'crok_restore'")).rows[0].rolcanlogin, false);
    await db.query("GRANT EXECUTE ON FUNCTION crok_private.crok_restore_disarm() TO crok_backup");

    await asBackup.query("SELECT crok_private.crok_restore_arm($1)", [password]);
    writeFileSync(lockPath, `${deadPid()}\n`);
    writeFileSync(join(rel, "last"), `PREV_DEB=${prevDeb}\nPRE_BACKUP=${dump}\nFROM=0.9.0\nTO=1.0.0\n`);
    writeFileSync(stateFile, "stopped\n");
    const interrupted = spawnSync("dash", [backupSh, "check"], { encoding: "utf8", env });
    assert.notEqual(interrupted.status, 0, interrupted.stdout);
    assert.match(interrupted.stderr, /rollback was interrupted/);
    assert.match(interrupted.stderr, /crok is down/);
    assert.match(interrupted.stderr, /from 0\.9\.0 to 1\.0\.0/);
    assert.match(interrupted.stderr, /sudo crok update rollback --yes/);
    assert.match(interrupted.stderr, /unrestored post-migration database/);
    writeFileSync(lockPath, `${deadPid()} restored\n`);
    const restoredDown = spawnSync("dash", [backupSh, "check"], { encoding: "utf8", env });
    assert.notEqual(restoredDown.status, 0, restoredDown.stdout);
    assert.match(restoredDown.stderr, /restored pre-update copy/);
    assert.match(restoredDown.stderr, /restart after that restore did not succeed/);
    assert.doesNotMatch(restoredDown.stderr, /unrestored post-migration/);
    assert.equal(existsSync(lockPath), true, "a restored lock stays while crok is down");
    writeFileSync(lockPath, `${deadPid()}\n`);
    assert.equal((await db.query("SELECT rolcanlogin FROM pg_authid WHERE rolname = 'crok_restore'")).rows[0].rolcanlogin, false);
    assert.equal(existsSync(lockPath), true, "the lock stays while crok is down");
    const interruptedAgain = spawnSync("dash", [backupSh, "check"], { encoding: "utf8", env });
    assert.notEqual(interruptedAgain.status, 0, interruptedAgain.stdout);
    assert.match(interruptedAgain.stderr, /rollback was interrupted/);
    assert.match(interruptedAgain.stderr, /crok is down/);
    assert.equal(existsSync(lockPath), true);
    writeFileSync(stateFile, "running\n");
    const interruptedClear = spawnSync("dash", [backupSh, "check"], { encoding: "utf8", env });
    assert.equal(interruptedClear.status, 0, `doctor clears the lock once crok is running\nstdout: ${interruptedClear.stdout}\nstderr: ${interruptedClear.stderr}`);
    assert.equal(existsSync(lockPath), false);

    const systemdLog = join(dir, "systemd-run.log");
    const credFiles = join(dir, "cred-files.log");
    const systemdRun = join(bin, "systemd-run");
    writeFileSync(systemdRun, `#!/bin/sh
printf '%s\\n' "$*" >> ${shQuote(systemdLog)}
for arg in "$@"; do
  case "$arg" in
    *--setenv*|*DATABASE_URL=*|*postgresql://*) echo secret-on-argv >&2; exit 96 ;;
  esac
done
cred=$(mktemp -d)
prev=""
for arg in "$@"; do
  case "$prev" in
    -p)
      case "$arg" in
        LoadCredential=*:*)
          spec=\${arg#LoadCredential=}
          file=\${spec#*:}
          name=\${spec%%:*}
          mode=$(stat -c %a "$file")
          [ "$mode" = 600 ] || { echo "bad-mode $mode" >&2; exit 95; }
          cp "$file" "$cred/$name"
          printf '%s\\n' "$file" >> ${shQuote(credFiles)}
          ;;
      esac
      ;;
  esac
  prev=$arg
done
[ -s "$cred/crok_restore" ] && [ -s "$cred/database_url" ] || { echo missing-credential >&2; exit 94; }
prev=""
prev2=""
last=""
for arg in "$@"; do
  prev2=$prev
  prev=$last
  last=$arg
done
env -u DATABASE_URL -u CROK_DB_CA CREDENTIALS_DIRECTORY="$cred" "$prev2" "$prev" "$last"
rc=$?
rm -rf "$cred"
exit $rc
`);
    chmodSync(systemdRun, 0o755);
    await db.query("UPDATE shop_note SET body = 'after-migrate' WHERE id = 1");
    rmSync(svcLog, { force: true });
    rmSync(join(rel, "record.err"), { force: true });
    const viaUnit = spawnSync("dash", ["-c", `${prelude}
      PRE_BACKUP=${shQuote(dump)}
      if do_rollback; then echo ROLLBACK_OK; else echo ROLLBACK_FAIL; exit 1; fi
    `], {
      encoding: "utf8",
      env: { ...env, CROK_SYSTEMD_RUN_STUB: "1" },
    });
    assert.equal(viaUnit.status, 0, `systemd credential arm\nstdout: ${viaUnit.stdout}\nstderr: ${viaUnit.stderr}`);
    assert.match(viaUnit.stdout, /ROLLBACK_OK/);
    if (scriptNeedsArm) {
      const unitArgv = readFileSync(systemdLog, "utf8");
      assert.match(unitArgv, /LoadCredential=crok_restore:/);
      assert.match(unitArgv, /LoadCredential=database_url:/);
      assert.doesNotMatch(unitArgv, /--setenv|postgresql:\/\/|DATABASE_URL=/);
      for (const file of readFileSync(credFiles, "utf8").split("\n").filter(Boolean)) {
        assert.equal(existsSync(file), false, file);
      }
    } else {
      const unitArgv = existsSync(systemdLog) ? readFileSync(systemdLog, "utf8") : "";
      assert.doesNotMatch(unitArgv, /LoadCredential=crok_restore:/, unitArgv);
    }
    assert.equal((await db.query("SELECT body FROM shop_note WHERE id = 1")).rows[0].body, "note-keep");
    assert.equal((await db.query("SELECT rolcanlogin FROM pg_authid WHERE rolname = 'crok_restore'")).rows[0].rolcanlogin, false);
    assert.equal(existsSync(restoreUrl), false);
    assert.equal(existsSync(lockPath), false);
    const unitErr = existsSync(join(rel, "record.err")) ? readFileSync(join(rel, "record.err"), "utf8") : "";
    assert.doesNotMatch(unitErr, /postgresql:\/\/|apppw/);

    const failNode = join(bin, "node-fail-disarm");
    writeFileSync(failNode, `#!/bin/sh
case "$*" in
  *disarm*) echo disarm-refused >&2; exit 1 ;;
esac
exec ${shQuote(nodeWrapper)} "$@"
`);
    chmodSync(failNode, 0o755);
    rmSync(deployLog, { force: true });
    const refused = runUpdate(`${prelude}
      trap rollback_cleanup EXIT
      arm_restore_for_rollback || die "arm failed"
      CROK_NODE_BIN=${shQuote(failNode)}
      die "disarm should fail"
    `);
    assert.notEqual(refused.status, 0, refused.stdout);
    assert.match(`${refused.stderr}\n${readFileSync(join(rel, "history"), "utf8")}\n${readFileSync(deployLog, "utf8")}`, /CROK RESTORE DISARM FAILED/);
    assert.match(refused.stderr, /STILL_ON_STDERR|CROK RESTORE DISARM FAILED/);
    assert.equal((await db.query("SELECT rolcanlogin FROM pg_authid WHERE rolname = 'crok_restore'")).rows[0].rolcanlogin, true);
    const buildInfo = join(dir, "build-info.json");
    writeFileSync(buildInfo, "{}\n");
    rmSync(deployLog, { force: true });
    await db.query("UPDATE shop_note SET body = 'after-migrate' WHERE id = 1");
    const noted = runUpdate(`${prelude}
      PRE_BACKUP=${shQuote(dump)}
      BUILD_INFO_FILE=${shQuote(buildInfo)}
      new=1.0.0
      CROK_NODE_BIN=${shQuote(failNode)}
      rollback_or_exit "health check failed; previous package restored"
    `);
    assert.notEqual(noted.status, 0, noted.stdout);
    assert.doesNotMatch(noted.stderr, /DATABASE RESTORE FAILED/);
    const noteLine = readFileSync(deployLog, "utf8").split("\n").find((line) => line.includes("note --result rolled_back"));
    assert.ok(noteLine, readFileSync(deployLog, "utf8"));
    assert.match(noteLine, /health check failed/);
    assert.equal((await db.query("SELECT body FROM shop_note WHERE id = 1")).rows[0].body, "note-keep");
    if (scriptNeedsArm) {
      assert.match(noted.stderr, /CROK RESTORE DISARM FAILED/);
      assert.match(noteLine, /CROK RESTORE DISARM FAILED/);
      assert.equal(existsSync(lockPath), true);
      const taken = spawnSync("flock", ["-n", lockPath, "true"], { encoding: "utf8" });
      assert.equal(taken.status, 0, "a failed disarm must release the flock");
    } else {
      assert.doesNotMatch(noted.stderr, /CROK RESTORE DISARM FAILED/);
      assert.doesNotMatch(noteLine, /CROK RESTORE DISARM FAILED/);
      assert.equal(existsSync(lockPath), false);
      // The step above armed the role and then failed to disarm. This
      // rollback never armed, so it must leave that role alone. Clear it
      // here so the following restore, which loads as crok, is not refused
      // for a login this run did not create.
      assert.equal((await db.query("SELECT rolcanlogin FROM pg_authid WHERE rolname = 'crok_restore'")).rows[0].rolcanlogin, true);
      await db.query("ALTER ROLE crok_restore NOLOGIN PASSWORD NULL");
      rmSync(restoreUrl, { force: true });
    }
    const duringRestore = spawnSync("dash", [backupSh, "restore", dump, "--yes"], { encoding: "utf8", env });
    assert.equal(duringRestore.status, 0, `restore while the lock is stale\nstdout: ${duringRestore.stdout}\nstderr: ${duringRestore.stderr}`);
    const cleared = spawnSync("dash", [backupSh, "check"], { encoding: "utf8", env });
    assert.equal(cleared.status, 0, `stale lock after a failed disarm\nstdout: ${cleared.stdout}\nstderr: ${cleared.stderr}`);
    assert.match(cleared.stdout, /backup check ok/);
    assert.equal((await db.query("SELECT rolcanlogin, rolpassword IS NOT NULL AS password_set FROM pg_authid WHERE rolname = 'crok_restore'")).rows[0].rolcanlogin, false);
    assert.equal(existsSync(lockPath), false);
    assert.equal(existsSync(restoreUrl), false);
    await db.query("UPDATE shop_note SET body = 'after-migrate' WHERE id = 1");
    rmSync(svcLog, { force: true });
    const again = runUpdate(`${prelude}
      PRE_BACKUP=${shQuote(dump)}
      if do_rollback; then echo ROLLBACK_OK; else echo ROLLBACK_FAIL; exit 1; fi
    `);
    assert.equal(again.status, 0, `rollback after a stale lock\nstdout: ${again.stdout}\nstderr: ${again.stderr}`);
    assert.match(again.stdout, /ROLLBACK_OK/);
    assert.equal(readFileSync(stateFile, "utf8").trim(), "running");
    assert.equal((await db.query("SELECT body FROM shop_note WHERE id = 1")).rows[0].body, "note-keep");
    assert.equal((await db.query("SELECT rolcanlogin FROM pg_authid WHERE rolname = 'crok_restore'")).rows[0].rolcanlogin, false);

    writeFileSync(stateFile, "stopped\n");
    writeFileSync(join(rel, "last"), `PREV_DEB=${prevDeb}\nPRE_BACKUP=${dump}\nFROM=0.9.0\nTO=1.0.0\n`);
    rmSync(deployLog, { force: true });
    rmSync(svcLog, { force: true });
    const signaled = spawnSync("dash", ["-c", `
      set -eu
      . ${shQuote(updateSh)}
      deploy_record() { printf '%s\\n' "$*" >> ${shQuote(deployLog)}; printf '%s\\n' skip; }
      ROLLBACK_IN_PROGRESS=1
      DEPLOY_ID=deploy-signal
      hold_restore_lock
      rollback_on_signal
    `], { encoding: "utf8", env });
    assert.notEqual(signaled.status, 0, signaled.stdout);
    assert.match(signaled.stderr, /ROLLBACK INTERRUPTED/);
    assert.equal(existsSync(lockPath), true);
    assert.match(readFileSync(deployLog, "utf8"), /finish deploy-signal failed/);
    assert.match(readFileSync(join(rel, "history"), "utf8"), /ROLLBACK INTERRUPTED/);
    assert.equal(existsSync(svcLog), false);
    const signaledDoctor = spawnSync("dash", [backupSh, "check"], { encoding: "utf8", env });
    assert.notEqual(signaledDoctor.status, 0, signaledDoctor.stdout);
    assert.match(signaledDoctor.stderr, /rollback was interrupted/);
    assert.equal(existsSync(lockPath), true, "doctor leaves the lock while crok is down");
    writeFileSync(stateFile, "running\n");
    await asBackup.end();
  });
});

test("a signal during rollback keeps the lock and marks the deploy failed", { skip: !linux }, () => {
  const dir = mkdtempSync(join(tmpdir(), "crok-rollback-signal-"));
  const lock = join(dir, "restore.lock");
  const rel = join(dir, "releases");
  const deployLog = join(dir, "deploy.log");
  mkdirSync(rel);
  const env = {
    PATH: process.env.PATH || "",
    HOME: process.env.HOME || "/tmp",
    LANG: "C",
    LC_ALL: "C",
    CROK_UPDATE_LIB: "1",
    CROK_UPDATE_RESTORE_LOCK: lock,
    CROK_RELEASES_DIR: rel,
  };
  function signal(body) {
    return spawnSync("dash", ["-c", `
      set -eu
      . ${shQuote(updateSh)}
      deploy_record() { printf '%s\\n' "$*" >> ${shQuote(deployLog)}; printf '%s\\n' skip; }
      ${body}
    `], { encoding: "utf8", env });
  }
  try {
    const held = signal(`
      ROLLBACK_IN_PROGRESS=1
      DEPLOY_ID=deploy-signal
      hold_restore_lock
      rollback_on_signal
    `);
    assert.notEqual(held.status, 0, held.stdout);
    assert.match(held.stderr, /ROLLBACK INTERRUPTED/);
    assert.equal(existsSync(lock), true);
    const deploy = readFileSync(deployLog, "utf8");
    assert.match(deploy, /step deploy-signal rollback failed/);
    assert.match(deploy, /finish deploy-signal failed/);
    assert.match(readFileSync(join(rel, "history"), "utf8"), /ROLLBACK INTERRUPTED/);
    assert.equal(spawnSync("flock", ["-n", lock, "true"]).status, 0);
    rmSync(lock);
    rmSync(deployLog, { force: true });
    const created = signal(`
      ROLLBACK_IN_PROGRESS=1
      DEPLOY_ID=deploy-signal
      rollback_on_signal
    `);
    assert.notEqual(created.status, 0, created.stdout);
    assert.equal(existsSync(lock), true, "a signal before the lock is opened still leaves one");
    rmSync(lock);
    const plain = signal(`
      ROLLBACK_IN_PROGRESS=0
      exec 8>${shQuote(lock)}
      flock -n 8
      printf '%s\\n' "$$" >&8
      RESTORE_LOCK_HELD=1
      rollback_on_signal
    `);
    assert.notEqual(plain.status, 0, plain.stdout);
    assert.equal(existsSync(lock), false, "a signal outside rollback still releases the lock");
    assert.doesNotMatch(plain.stderr, /ROLLBACK INTERRUPTED/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a signal after pg_restore finished restarts crok", { skip: !linux }, () => {
  const dir = mkdtempSync(join(tmpdir(), "crok-rollback-restored-"));
  const lock = join(dir, "restore.lock");
  const rel = join(dir, "releases");
  const deployLog = join(dir, "deploy.log");
  const bin = join(dir, "bin");
  const svcLog = join(dir, "systemctl.log");
  const stateFile = join(dir, "crok-state");
  const failFile = join(dir, "restart-fail");
  const buildInfo = join(dir, "build-info.json");
  mkdirSync(bin);
  mkdirSync(rel);
  writeFileSync(buildInfo, "{}\n");
  writeFileSync(join(bin, "systemctl"), `#!/bin/sh
printf '%s\\n' "$*" >> ${shQuote(svcLog)}
if [ -f ${shQuote(failFile)} ]; then
  exit 1
fi
case "$1" in
  start|restart) printf '%s\\n' running > ${shQuote(stateFile)} ;;
esac
exit 0
`);
  chmodSync(join(bin, "systemctl"), 0o755);
  const env = {
    PATH: `${bin}:${process.env.PATH || ""}`,
    HOME: process.env.HOME || "/tmp",
    LANG: "C",
    LC_ALL: "C",
    CROK_UPDATE_LIB: "1",
    CROK_SYSTEMD_STUB: "1",
    CROK_UPDATE_RESTORE_LOCK: lock,
    CROK_RELEASES_DIR: rel,
  };
  function signal(body) {
    return spawnSync("dash", ["-c", `
      set -eu
      . ${shQuote(updateSh)}
      deploy_record() { printf '%s\\n' "$*" >> ${shQuote(deployLog)}; printf '%s\\n' skip; }
      BUILD_INFO_FILE=${shQuote(buildInfo)}
      new=1.0.0
      ${body}
    `], { encoding: "utf8", env });
  }
  try {
    const during = signal(`
      ROLLBACK_IN_PROGRESS=1
      DEPLOY_ID=deploy-signal
      hold_restore_lock
      rollback_on_signal
    `);
    assert.notEqual(during.status, 0, during.stdout + during.stderr);
    assert.match(during.stderr, /may still be the post-migration database/);
    assert.equal(existsSync(lock), true);
    assert.equal(existsSync(svcLog), false, "a signal during restore must not restart crok");
    assert.doesNotMatch(readFileSync(deployLog, "utf8"), /note --result failed/);
    rmSync(lock);
    rmSync(deployLog, { force: true });

    const finished = signal(`
      ROLLBACK_IN_PROGRESS=1
      RESTORE_FINISHED=1
      DEPLOY_ID=deploy-signal
      hold_restore_lock
      rollback_on_signal
    `);
    assert.notEqual(finished.status, 0, finished.stdout + finished.stderr);
    assert.match(finished.stderr, /after pg_restore finished/);
    assert.match(finished.stderr, /was restarted/);
    assert.doesNotMatch(finished.stderr, /post-migration/);
    assert.match(readFileSync(svcLog, "utf8"), /restart crok/);
    assert.equal(readFileSync(stateFile, "utf8").trim(), "running");
    assert.equal(existsSync(lock), false, "a finished restore releases the lock when crok restarts");
    const finishedDeploy = readFileSync(deployLog, "utf8");
    assert.match(finishedDeploy, /finish deploy-signal failed/);
    assert.match(finishedDeploy, /note --result failed/);
    assert.match(finishedDeploy, /--version 1\.0\.0/);
    assert.match(finishedDeploy, /after pg_restore finished/);
    assert.match(readFileSync(join(rel, "history"), "utf8"), /after pg_restore finished/);
    rmSync(deployLog, { force: true });
    rmSync(svcLog, { force: true });
    writeFileSync(stateFile, "stopped\n");
    writeFileSync(failFile, "1\n");

    const down = signal(`
      ROLLBACK_IN_PROGRESS=1
      RESTORE_FINISHED=1
      DEPLOY_ID=deploy-signal
      hold_restore_lock
      rollback_on_signal
    `);
    assert.notEqual(down.status, 0, down.stdout + down.stderr);
    assert.match(down.stderr, /could not be restarted/);
    assert.doesNotMatch(down.stderr, /post-migration/);
    assert.equal(existsSync(lock), true, "a failed restart leaves the lock");
    assert.match(readFileSync(lock, "utf8"), /^\d+ restored\n/);
    assert.match(readFileSync(svcLog, "utf8"), /restart crok/);
    assert.equal(readFileSync(stateFile, "utf8").trim(), "stopped");
    const downDeploy = readFileSync(deployLog, "utf8");
    assert.match(downDeploy, /note --result failed/);
    assert.match(downDeploy, /could not be restarted/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a TERM to the update shell after pg_restore exits records the failed deploy", { skip: !linux }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "crok-rollback-term-"));
  const lock = join(dir, "restore.lock");
  const rel = join(dir, "releases");
  const deployLog = join(dir, "deploy.log");
  const bin = join(dir, "bin");
  const svcLog = join(dir, "systemctl.log");
  const stateFile = join(dir, "crok-state");
  const buildInfo = join(dir, "build-info.json");
  mkdirSync(bin);
  mkdirSync(rel);
  writeFileSync(buildInfo, "{}\n");
  writeFileSync(join(bin, "systemctl"), `#!/bin/sh
printf '%s\\n' "$*" >> ${shQuote(svcLog)}
case "$1" in
  start|restart) printf '%s\\n' running > ${shQuote(stateFile)} ;;
esac
exit 0
`);
  chmodSync(join(bin, "systemctl"), 0o755);
  const env = {
    PATH: `${bin}:${process.env.PATH || ""}`,
    HOME: process.env.HOME || "/tmp",
    LANG: "C",
    LC_ALL: "C",
    CROK_UPDATE_LIB: "1",
    CROK_SYSTEMD_STUB: "1",
    CROK_UPDATE_RESTORE_LOCK: lock,
    CROK_RELEASES_DIR: rel,
  };
  function termDuring(body) {
    rmSync(deployLog, { force: true });
    rmSync(svcLog, { force: true });
    rmSync(lock, { force: true });
    return new Promise((resolve) => {
      const child = spawn("dash", ["-c", `
        set -eu
        . ${shQuote(updateSh)}
        trap rollback_on_signal TERM
        deploy_record() { printf '%s\\n' "$*" >> ${shQuote(deployLog)}; printf '%s\\n' skip; }
        BUILD_INFO_FILE=${shQuote(buildInfo)}
        new=1.0.0
        ${body}
      `], { env });
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (chunk) => {
        stdout += chunk;
      });
      child.stderr.on("data", (chunk) => {
        stderr += chunk;
      });
      const timer = setTimeout(() => child.kill("SIGTERM"), 250);
      child.on("close", (status) => {
        clearTimeout(timer);
        resolve({ status, stdout, stderr });
      });
    });
  }
  try {
    const finished = await termDuring(`
      ROLLBACK_IN_PROGRESS=1
      RESTORE_RUNNING=1
      DEPLOY_ID=deploy-signal
      hold_restore_lock
      if sh -c 'sleep 2; exit 0'; then
        RESTORE_FINISHED=1
        echo THEN_BRANCH
      fi
      echo AFTER_IF
    `);
    assert.notEqual(finished.status, 0, finished.stdout + finished.stderr);
    assert.match(finished.stderr, /after pg_restore finished/);
    assert.match(finished.stderr, /was restarted/);
    assert.doesNotMatch(finished.stderr, /post-migration/);
    assert.doesNotMatch(finished.stdout, /THEN_BRANCH|AFTER_IF/);
    assert.match(readFileSync(svcLog, "utf8"), /restart crok/);
    assert.equal(existsSync(lock), false);
    const finishedDeploy = readFileSync(deployLog, "utf8");
    assert.match(finishedDeploy, /note --result failed/);
    assert.match(finishedDeploy, /after pg_restore finished/);
    assert.match(finishedDeploy, /--version 1\.0\.0/);

    const failedRestore = await termDuring(`
      ROLLBACK_IN_PROGRESS=1
      RESTORE_RUNNING=1
      DEPLOY_ID=deploy-signal
      hold_restore_lock
      if sh -c 'sleep 2; exit 1'; then
        echo THEN_BRANCH
      else
        echo ELSE_BRANCH
      fi
    `);
    assert.notEqual(failedRestore.status, 0, failedRestore.stdout + failedRestore.stderr);
    assert.match(failedRestore.stderr, /may still be the post-migration database/);
    assert.doesNotMatch(failedRestore.stdout, /THEN_BRANCH|ELSE_BRANCH/);
    assert.equal(existsSync(svcLog), false);
    assert.equal(existsSync(lock), true);
    assert.doesNotMatch(readFileSync(lock, "utf8"), /restored/);
    assert.doesNotMatch(readFileSync(deployLog, "utf8"), /note --result failed/);

    const health = await termDuring(`
      ROLLBACK_IN_PROGRESS=1
      RESTORE_FINISHED=1
      ROLLBACK_HEALTH=1
      DEPLOY_ID=deploy-signal
      hold_restore_lock
      sleep 2
      echo AFTER_HEALTH
    `);
    assert.notEqual(health.status, 0, health.stdout + health.stderr);
    assert.match(health.stderr, /during the health check after pg_restore finished/);
    assert.match(health.stderr, /was restarted/);
    assert.doesNotMatch(health.stderr, /post-migration/);
    assert.doesNotMatch(health.stdout, /AFTER_HEALTH/);
    assert.match(readFileSync(svcLog, "utf8"), /restart crok/);
    const healthDeploy = readFileSync(deployLog, "utf8");
    assert.match(healthDeploy, /note --result failed/);
    assert.match(healthDeploy, /during the health check/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("doctor says the database was restored when the lock is marked restored", () => {
  const dir = mkdtempSync(join(tmpdir(), "crok-lock-restored-"));
  const lock = join(dir, "restore.lock");
  const rel = join(dir, "releases");
  mkdirSync(rel);
  writeFileSync(join(rel, "last"), "FROM=0.9.0\nTO=1.0.0\nPRE_BACKUP=/var/lib/crok/backups/crok-pre.dump\n");
  function message() {
    return spawnSync("dash", ["-c", `
      set -eu
      CROK_BACKUP_LIB=1
      . ${shQuote(backupSh)}
      CROK_UPDATE_RESTORE_LOCK=${shQuote(lock)}
      CROK_RELEASES_DIR=${shQuote(rel)}
      printf '%s\\n' "$(interrupted_rollback_message)"
    `], { encoding: "utf8", env: { PATH: process.env.PATH || "" } });
  }
  try {
    writeFileSync(lock, "99999\n");
    const plain = message();
    assert.equal(plain.status, 0, plain.stderr);
    assert.match(plain.stdout, /unrestored post-migration database/);
    writeFileSync(lock, "99999 restored\n");
    const restored = message();
    assert.equal(restored.status, 0, restored.stderr);
    assert.match(restored.stdout, /restored pre-update copy/);
    assert.match(restored.stdout, /restart after that restore did not succeed/);
    assert.doesNotMatch(restored.stdout, /unrestored post-migration/);
    assert.match(readFileSync(join(root, "docs/self-host-prod.md"), "utf8"), /<pid> restored/);
    assert.match(readFileSync(join(root, "docs/self-host-prod.md"), "utf8"), /ancestor of this directory is intended/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("stale secret files are removed when their pid is gone", { skip: !linux }, () => {
  const dir = mkdtempSync(join(tmpdir(), "crok-secret-run-"));
  const dead = deadPid();
  const live = process.pid;
  const proc = join(dir, "proc");
  const blocked = join(proc, "11", "fd");
  writeFileSync(join(dir, `crok-pgpass.${dead}.aaaaaa`), "db-password\n", { mode: 0o600 });
  writeFileSync(join(dir, `crok-private.${dead}.bbbbbb`), "db-password\n", { mode: 0o600 });
  writeFileSync(join(dir, `crok-pgpass.${live}.cccccc`), "db-password\n", { mode: 0o600 });
  writeFileSync(join(dir, `crok-backup-pgpass.${dead}.dddddd`), "db-password\n", { mode: 0o600 });
  writeFileSync(join(dir, `crok-restore-secret.${dead}.eeeeee`), "db-password\n", { mode: 0o600 });
  writeFileSync(join(dir, `crok-restore-sql.${dead}.ffffff`), "db-password\n", { mode: 0o600 });
  writeFileSync(join(dir, `crok-restore-toc.${dead}.gggggg`), "db-password\n", { mode: 0o600 });
  writeFileSync(join(dir, `crok-restore-list.${dead}.hhhhhh`), "db-password\n", { mode: 0o600 });
  writeFileSync(join(dir, `crok-restore-schemas.${dead}.iiiiii`), "db-password\n", { mode: 0o600 });
  writeFileSync(join(dir, `crok-restore-pgpass.${dead}.jjjjjj`), "db-password\n", { mode: 0o600 });
  writeFileSync(join(dir, `crok-restore-secret.${live}.kkkkkk`), "db-password\n", { mode: 0o600 });
  const legacy = join(dir, "crok-pgpass.legacy1");
  const legacyOpen = join(dir, "crok-private.legacy2");
  const legacySql = join(dir, "crok-restore-sql.nopid");
  writeFileSync(legacy, "db-password\n", { mode: 0o600 });
  writeFileSync(legacyOpen, "db-password\n", { mode: 0o600 });
  writeFileSync(legacySql, "db-password\n", { mode: 0o600 });
  mkdirSync(join(proc, "10", "fd"), { recursive: true });
  symlinkSync(legacyOpen, join(proc, "10", "fd", "3"));
  function sweep(script, libName) {
    return spawnSync("dash", ["-c", `
      set -eu
      . ${shQuote(script)}
      sweep_stale_secret_files
    `], {
      encoding: "utf8",
      env: {
        PATH: process.env.PATH || "",
        HOME: process.env.HOME || "/tmp",
        LANG: "C",
        LC_ALL: "C",
        [libName]: "1",
        CROK_SECRET_RUN: dir,
        CROK_SECRET_PROC: proc,
      },
    });
  }
  try {
    const first = sweep(backupSh, "CROK_BACKUP_LIB");
    assert.equal(first.status, 0, first.stderr);
    assert.equal(existsSync(join(dir, `crok-pgpass.${dead}.aaaaaa`)), false);
    assert.equal(existsSync(join(dir, `crok-private.${dead}.bbbbbb`)), false);
    assert.equal(existsSync(join(dir, `crok-pgpass.${live}.cccccc`)), true);
    assert.equal(existsSync(join(dir, `crok-backup-pgpass.${dead}.dddddd`)), false);
    assert.equal(existsSync(join(dir, `crok-restore-secret.${dead}.eeeeee`)), false);
    assert.equal(existsSync(join(dir, `crok-restore-sql.${dead}.ffffff`)), false);
    assert.equal(existsSync(join(dir, `crok-restore-toc.${dead}.gggggg`)), false);
    assert.equal(existsSync(join(dir, `crok-restore-list.${dead}.hhhhhh`)), false);
    assert.equal(existsSync(join(dir, `crok-restore-schemas.${dead}.iiiiii`)), false);
    assert.equal(existsSync(join(dir, `crok-restore-pgpass.${dead}.jjjjjj`)), false);
    assert.equal(existsSync(join(dir, `crok-restore-secret.${live}.kkkkkk`)), true);
    assert.equal(existsSync(legacy), false);
    assert.equal(existsSync(legacySql), false);
    assert.equal(existsSync(legacyOpen), true);
    writeFileSync(join(dir, `crok-restore-sql.${dead}.llllll`), "db-password\n", { mode: 0o600 });
    const second = sweep(updateSh, "CROK_UPDATE_LIB");
    assert.equal(second.status, 0, second.stderr);
    assert.equal(existsSync(join(dir, `crok-restore-sql.${dead}.llllll`)), false);
    assert.equal(existsSync(join(dir, `crok-restore-secret.${live}.kkkkkk`)), true);
    assert.equal(existsSync(legacyOpen), true);
    mkdirSync(blocked, { recursive: true });
    chmodSync(blocked, 0);
    const legacyStay = join(dir, "crok-pgpass.legacy3");
    writeFileSync(legacyStay, "db-password\n", { mode: 0o600 });
    const third = sweep(backupSh, "CROK_BACKUP_LIB");
    assert.equal(third.status, 0, third.stderr);
    assert.equal(existsSync(legacyStay), true, "an unreadable fd directory keeps a legacy file");
  } finally {
    try { chmodSync(blocked, 0o755); } catch { /* not created */ }
    rmSync(dir, { recursive: true, force: true });
  }
});
