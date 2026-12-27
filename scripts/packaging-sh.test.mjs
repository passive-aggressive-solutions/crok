import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const pkg = join(root, "packaging");

function dash(script, extraEnv = {}) {
  return spawnSync("dash", ["-c", script], {
    encoding: "utf8",
    env: { PATH: process.env.PATH, ...extraEnv },
  });
}

function assertOk(result, label) {
  assert.equal(result.status, 0, `${label}\nstdout: ${result.stdout}\nstderr: ${result.stderr}`);
}

test("dash cleanup exits 0 with and without a pgpass file", () => {
  const dir = mkdtempSync(join(tmpdir(), "crok-pgpass-"));
  const pass = join(dir, "pgpass");
  writeFileSync(pass, "secret\n", { mode: 0o600 });
  const backup = join(pkg, "lib/backup.sh");
  try {
    const none = dash(`
      set -eu
      CROK_BACKUP_LIB=1
      . '${backup}'
      pgpass=
      trap cleanup EXIT
      echo dumped
      exit 0
    `);
    assertOk(none, "no pgpass");
    assert.match(none.stdout, /dumped/);
    assert.doesNotMatch(none.stderr, /not found/);

    const kept = dash(`
      set -eu
      CROK_BACKUP_LIB=1
      . '${backup}'
      pgpass='${pass}'
      trap cleanup EXIT
      echo dumped
      exit 0
    `);
    assertOk(kept, "with pgpass");
    assert.match(kept.stdout, /dumped/);
    assert.equal(spawnSync("test", ["-e", pass]).status, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("dash pg_env exports PGSSLROOTCERT only when it is set", () => {
  const backup = join(pkg, "lib/backup.sh");
  const withCert = dash(`
    set -eu
    CROK_BACKUP_LIB=1
    . '${backup}'
    pgpass=/tmp/crok-pgpass-unused
    PGSSLMODE=verify-full
    PGSSLROOTCERT=/etc/crok/postgres-ca.crt
    pg_env dash -c 'printf %s "$PGSSLROOTCERT"'
  `);
  assertOk(withCert, "with cert");
  assert.equal(withCert.stdout, "/etc/crok/postgres-ca.crt");
  assert.doesNotMatch(withCert.stderr, /not found/);

  const without = dash(`
    set -eu
    CROK_BACKUP_LIB=1
    . '${backup}'
    pgpass=/tmp/crok-pgpass-unused
    PGSSLMODE=verify-full
    PGSSLROOTCERT=
    pg_env dash -c 'if [ -n "\${PGSSLROOTCERT+x}" ]; then printf SET; else printf UNSET; fi'
  `);
  assertOk(without, "without cert");
  assert.equal(without.stdout, "UNSET");
  assert.doesNotMatch(without.stderr, /not found/);

  const backupSrc = readFileSync(backup, "utf8");
  assert.doesNotMatch(backupSrc, /\$\{PGSSLROOTCERT:\+/);
});

test("a signal during pg_as_backup still removes the app pgpass", async () => {
  const dir = mkdtempSync(join(tmpdir(), "crok-pgpass-signal-"));
  const app = join(dir, "crok-pgpass.app");
  const bak = join(dir, "crok-backup-pgpass.bak");
  const ready = join(dir, "ready");
  writeFileSync(app, "app-secret\n", { mode: 0o600 });
  writeFileSync(bak, "backup-secret\n", { mode: 0o600 });
  const backup = join(pkg, "lib/backup.sh");
  const env = { PATH: process.env.PATH, HOME: process.env.HOME || "/tmp", LANG: "C", LC_ALL: "C" };
  try {
    const picked = dash(`
      set -eu
      CROK_BACKUP_LIB=1
      . '${backup}'
      pgpass='${app}'
      backup_pgpass='${bak}'
      got=$(pg_as_backup dash -c 'printf %s "$PGPASSFILE"')
      next=$(pg_env dash -c 'printf %s "$PGPASSFILE"')
      printf '%s\\n' "$got" "$next"
    `, env);
    assertOk(picked, "pgpass selection");
    assert.equal(picked.stdout, `${bak}\n${app}\n`);

    const self = dash(`
      set -eu
      CROK_BACKUP_LIB=1
      . '${backup}'
      pgpass='${app}'
      backup_pgpass='${bak}'
      trap cleanup EXIT
      trap 'cleanup || true; exit 1' TERM
      pg_as_backup dash -c 'kill -TERM '"$$"'; sleep 5'
      echo survived
    `, env);
    assert.notEqual(self.status, 0, self.stdout);
    assert.doesNotMatch(self.stdout, /survived/);
    assert.equal(existsSync(app), false, "the app pgpass is removed when the trap runs");
    assert.equal(existsSync(bak), false, "the backup pgpass is removed too");

    writeFileSync(app, "app-secret\n", { mode: 0o600 });
    writeFileSync(bak, "backup-secret\n", { mode: 0o600 });
    const child = spawn("dash", ["-c", `
      set -eu
      CROK_BACKUP_LIB=1
      . '${backup}'
      pgpass='${app}'
      backup_pgpass='${bak}'
      trap cleanup EXIT
      trap 'cleanup || true; exit 1' TERM
      printf ready > '${ready}'
      pg_as_backup sleep 30
    `], { detached: true, stdio: "ignore", env });
    const started = Date.now();
    while (!existsSync(ready)) {
      if (Date.now() - started > 5000) throw new Error("pg_as_backup did not start");
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    process.kill(-child.pid, "SIGTERM");
    const code = await new Promise((resolve) => child.once("exit", resolve));
    assert.notEqual(code, 0);
    assert.equal(existsSync(app), false, "a process-group signal still removes the app pgpass");
    assert.equal(existsSync(bak), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("dash env loader lets a later env.d file replace crok.env", () => {
  const dir = mkdtempSync(join(tmpdir(), "crok-env-"));
  const envDir = join(dir, "env.d");
  const emptyDir = join(dir, "empty.d");
  spawnSync("mkdir", ["-p", envDir, emptyDir]);
  const envFile = join(dir, "crok.env");
  const emptyFile = join(dir, "empty.env");
  writeFileSync(envFile, "DATABASE_URL=postgres://from-crok/db\nFOO=base\nBAR=keep\n");
  writeFileSync(join(envDir, "10-a.env"), "FOO=mid\n");
  writeFileSync(join(envDir, "20-b.env"), "DATABASE_URL=postgres://from-envd/db?sslmode=require\nFOO=late\n");
  writeFileSync(emptyFile, "FOO=only\n");
  const loader = join(pkg, "lib/load-env.sh");
  try {
    const result = dash(`
      set -eu
      CROK_ENV_FILE='${envFile}'
      CROK_ENV_DIR='${envDir}'
      CROK_DB_CA=
      . '${loader}'
      crok_load_env
      printf '%s\\n' "$DATABASE_URL" "$FOO" "$BAR" "$CROK_ENV_LOADED"
      if [ -n "\${DATABASE_URL:-}" ]; then echo url-present; else echo url-missing; fi
    `);
    assertOk(result, "env.d");
    const lines = result.stdout.trim().split("\n");
    assert.equal(lines[0], "postgres://from-envd/db?sslmode=require");
    assert.equal(lines[1], "late");
    assert.equal(lines[2], "keep");
    assert.equal(lines[3], "1");
    assert.equal(lines[4], "url-present");

    const missing = dash(`
      set -eu
      CROK_ENV_FILE='${emptyFile}'
      CROK_ENV_DIR='${emptyDir}'
      CROK_DB_CA=
      . '${loader}'
      crok_load_env
      if [ -n "\${DATABASE_URL:-}" ]; then echo url-present; else echo url-missing; fi
    `);
    assertOk(missing, "no url");
    assert.match(missing.stdout, /url-missing/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("crok update fails closed when DATABASE_URL was not loaded", () => {
  const update = readFileSync(join(pkg, "lib/update.sh"), "utf8");
  assert.match(update, /DATABASE_URL isn't set in \/etc\/crok\/env\.d\/\*\.env/);
  assert.doesNotMatch(update, /grep -q '\^DATABASE_URL='/);
  const cli = readFileSync(join(pkg, "bin/crok"), "utf8");
  assert.match(cli, /crok_load_env/);
  assert.match(cli, /DATABASE_URL isn't set in \$ENV or \/etc\/crok\/env\.d/);
});

test("secret_usable is safe under dash set -e", () => {
  const result = dash(`
    set -eu
    . '${join(pkg, "lib/env-secrets.sh")}'
    if secret_usable ""; then echo YES; else echo NO; fi
    if secret_usable "CHANGE_ME"; then echo YES; else echo NO; fi
    if secret_usable "real-secret"; then echo YES; else echo NO; fi
    echo survived
  `);
  assertOk(result, "secret_usable");
  assert.match(result.stdout, /NO\nNO\nYES\nsurvived/);
});

test("no /bin/sh packaging function ends on a bare &&", () => {
  const files = [];
  const walk = (dir) => {
    for (const name of spawnSync("find", [dir, "-type", "f"], { encoding: "utf8" }).stdout.split("\n").filter(Boolean)) {
      const text = readFileSync(name, "utf8");
      const first = text.split("\n", 1)[0];
      if (first.startsWith("#!") && first.includes("bin/sh")) files.push({ name, text });
    }
  };
  walk(pkg);
  const offenders = [];
  for (const { name, text } of files) {
    const lines = text.split("\n");
    for (let i = 0; i < lines.length; i++) {
      const open = lines[i].match(/^([A-Za-z_][A-Za-z0-9_]*)\(\)\s*\{(.*)$/);
      if (!open) continue;
      const rest = open[2].trim();
      let last = "";
      if (rest && rest !== "}") {
        last = rest.replace(/}$/, "").trim();
        if (rest.endsWith("}")) {
          if (last.includes("&&") && !last.includes("|| true") && !last.startsWith("if ")) {
            offenders.push(`${name}:${i + 1} ${open[1]} ${last}`);
          }
          continue;
        }
      }
      let j = i + 1;
      const body = [];
      while (j < lines.length && lines[j].trim() !== "}") {
        body.push(lines[j]);
        j++;
      }
      for (let k = body.length - 1; k >= 0; k--) {
        const s = body[k].trim();
        if (!s || s.startsWith("#")) continue;
        last = s;
        break;
      }
      if (last.includes("&&") && !last.includes("|| true") && !last.startsWith("if ") && !last.startsWith("return ")) {
        offenders.push(`${name}:${j + 1} ${open[1]} ${last}`);
      }
    }
  }
  assert.deepEqual(offenders, []);
});

test("loopback pg_restore can open the restore list", () => {
  const backup = readFileSync(join(pkg, "lib/backup.sh"), "utf8");
  const prepare = backup.slice(backup.indexOf("publish_restore_list() {"), backup.indexOf("pg_env() {"));
  const wrote = prepare.indexOf('crok-restore-list.$$.');
  const published = prepare.indexOf('publish_restore_list "$restore_list"');
  assert.ok(wrote > 0 && published > wrote, "the list is published after it is written");
  const local = backup.slice(backup.indexOf("restore_local_swap() {"), backup.indexOf("restore_database() {"));
  assert.match(local, /pgu "\$BIN\/pg_restore" -L "\$restore_list"/);

  const dir = mkdtempSync(join(tmpdir(), "crok-restore-list-"));
  // /run is mode 0755. Another user can traverse it and is then stopped by the file mode.
  chmodSync(dir, 0o755);
  const file = join(dir, "crok-restore-list.1.abcdef");
  const sudoOk = spawnSync("sudo", ["-n", "true"]).status === 0;
  try {
    writeFileSync(file, "1; 0 0 TABLE DATA public jobs crok\n", { mode: 0o600 });
    if (sudoOk) {
      const denied = spawnSync("sudo", ["-n", "runuser", "-u", "nobody", "--", "/usr/bin/head", "-c", "1", file], {
        encoding: "utf8",
      });
      assert.notEqual(denied.status, 0, "mode 0600 must be unreadable by another user");
    }
    const publishedMode = dash(`
      set -eu
      CROK_BACKUP_LIB=1
      . ${shQuote(join(pkg, "lib/backup.sh"))}
      publish_restore_list ${shQuote(file)}
      stat -c %a ${shQuote(file)}
    `);
    assertOk(publishedMode, "publish restore list");
    const mode = publishedMode.stdout.trim();
    assert.ok(mode === "644" || mode === "640", mode);
    if (!sudoOk) return;
    const reader = mode === "640" ? "postgres" : "nobody";
    const opened = spawnSync("sudo", ["-n", "runuser", "-u", reader, "--", "/usr/bin/head", "-c", "1", file], {
      encoding: "utf8",
    });
    assert.equal(opened.status, 0, `${reader} could not read mode ${mode}: ${opened.stderr}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

function shQuote(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}
