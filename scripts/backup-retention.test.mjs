// Retention for nightly and pre-update dumps. No database: prune, pins, and a
// failed dump are exercised by sourcing backup.sh under dash.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  lstatSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname, basename } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const backupSh = join(root, "packaging/lib/backup.sh");
const loadEnvSh = join(root, "packaging/lib/load-env.sh");
const cli = join(root, "packaging/bin/crok");

function dash(script) {
  return spawnSync("dash", ["-c", script], {
    encoding: "utf8",
    env: { PATH: process.env.PATH },
  });
}

function assertOk(result, label) {
  assert.equal(result.status, 0, `${label}\nstdout:\n${result.stdout}\nstderr:\n${result.stderr}`);
}

function shQuote(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

function writeDump(dir, name, body, opts = {}) {
  const path = join(dir, name);
  writeFileSync(path, body);
  if (opts.mtime) {
    const touched = spawnSync("touch", ["-d", opts.mtime, path], { encoding: "utf8" });
    assert.equal(touched.status, 0, touched.stderr);
  }
  if (opts.sidecar !== false) {
    if (opts.badHash) {
      writeFileSync(
        join(dir, `${name}.sha256`),
        `0000000000000000000000000000000000000000000000000000000000000000  ${name}\n`,
      );
    } else {
      const sum = spawnSync("sha256sum", [name], { cwd: dir, encoding: "utf8" });
      assert.equal(sum.status, 0, sum.stderr);
      writeFileSync(join(dir, `${name}.sha256`), sum.stdout);
    }
  }
  return path;
}

function dumpNames(dir) {
  return readdirSync(dir)
    .filter((name) => name.endsWith(".dump"))
    .sort();
}

function history(rel) {
  const path = join(rel, "history");
  return existsSync(path) ? readFileSync(path, "utf8") : "";
}

function prune(dir, rel, prelude = "") {
  return dash(`
    set -eu
    CROK_BACKUP_LIB=1
    . ${shQuote(backupSh)}
    DIR=${shQuote(dir)}
    CROK_RELEASES_DIR=${shQuote(rel)}
    ${prelude}
    do_prune "$@"
  `);
}

test("backup.sh is valid dash", () => {
  const result = spawnSync("dash", ["-n", backupSh], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
});

test("retention keeps the newest N, including an explicit 7, and logs the sidecar", () => {
  const dir = mkdtempSync(join(tmpdir(), "crok-retain-n-"));
  const rel = mkdtempSync(join(tmpdir(), "crok-retain-rel-"));
  try {
    for (let i = 0; i < 11; i++) {
      writeDump(dir, `crok-20260101-${String(i).padStart(6, "0")}-nightly.dump`, `dump-${i}\n`, {
        mtime: `2026-10-20 ${String(i).padStart(2, "0")}:00:00`,
      });
    }
    const oldest = "crok-20260101-000000-nightly.dump";
    const kept = "crok-20260101-000001-nightly.dump";
    const result = prune(dir, rel, "CROK_BACKUP_KEEP_MIN=10\nCROK_BACKUP_KEEP_DAYS=0");
    assertOk(result, "cap 10");
    assert.equal(dumpNames(dir).length, 10);
    assert.equal(existsSync(join(dir, oldest)), false);
    assert.equal(existsSync(join(dir, `${oldest}.sha256`)), false);
    assert.equal(existsSync(join(dir, `${kept}.sha256`)), true);
    const log = history(rel);
    assert.match(log, new RegExp(`backup prune: removed ${oldest} 7 bytes 7 B beyond newest 10`));
    assert.match(log, new RegExp(`backup prune: removed ${oldest}\\.sha256 \\d+ bytes .+ sidecar$`, "m"));
    assert.match(result.stderr, new RegExp(`crok backup: prune removed ${oldest} 7 bytes 7 B beyond newest 10`));
    assert.doesNotMatch(log, /orphan sidecar/);
    assert.doesNotMatch(result.stdout, /prune/);

    const exact = mkdtempSync(join(tmpdir(), "crok-retain-exact-"));
    const exactRel = mkdtempSync(join(tmpdir(), "crok-retain-exact-rel-"));
    try {
      for (let i = 0; i < 10; i++) {
        writeDump(exact, `crok-20260102-${String(i).padStart(6, "0")}-nightly.dump`, `x${i}\n`, {
          mtime: `2026-10-21 ${String(i).padStart(2, "0")}:00:00`,
        });
      }
      const same = prune(exact, exactRel, "CROK_BACKUP_KEEP_MIN=10\nCROK_BACKUP_KEEP_DAYS=0");
      assertOk(same, "exact 10");
      assert.equal(dumpNames(exact).length, 10);
      assert.equal(history(exactRel), "");
      assert.doesNotMatch(same.stderr, /removed/);
    } finally {
      rmSync(exact, { recursive: true, force: true });
      rmSync(exactRel, { recursive: true, force: true });
    }

    const sevenDir = mkdtempSync(join(tmpdir(), "crok-retain-7-"));
    const sevenRel = mkdtempSync(join(tmpdir(), "crok-retain-7-rel-"));
    try {
      for (let i = 0; i < 8; i++) {
        writeDump(sevenDir, `crok-20260103-${String(i).padStart(6, "0")}-nightly.dump`, `y${i}\n`, {
          mtime: `2026-10-22 ${String(i).padStart(2, "0")}:00:00`,
        });
      }
      const seven = prune(sevenDir, sevenRel, "CROK_BACKUP_KEEP_MIN=7\nCROK_BACKUP_KEEP_DAYS=0");
      assertOk(seven, "explicit 7");
      assert.equal(dumpNames(sevenDir).length, 7);
      assert.match(history(sevenRel), /beyond newest 7/);
    } finally {
      rmSync(sevenDir, { recursive: true, force: true });
      rmSync(sevenRel, { recursive: true, force: true });
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(rel, { recursive: true, force: true });
  }
});

test("age does not remove dumps inside the newest KEEP_MIN, and empty or 0 days does not", () => {
  const dir = mkdtempSync(join(tmpdir(), "crok-retain-age-"));
  const rel = mkdtempSync(join(tmpdir(), "crok-retain-age-rel-"));
  try {
    writeDump(dir, "crok-20200101-000000-nightly.dump", "old\n", { mtime: "40 days ago" });
    writeDump(dir, "crok-20261024-000000-nightly.dump", "new\n", { mtime: "1 hour ago" });
    const aged = prune(dir, rel, "CROK_BACKUP_KEEP_MIN=10\nCROK_BACKUP_KEEP_DAYS=14");
    assertOk(aged, "age inside the floor");
    assert.deepEqual(dumpNames(dir).sort(), [
      "crok-20200101-000000-nightly.dump",
      "crok-20261024-000000-nightly.dump",
    ]);
    assert.doesNotMatch(history(rel), /older than 14 days/);

    const paused = prune(dir, rel, "CROK_BACKUP_KEEP_MIN=10\nCROK_BACKUP_KEEP_DAYS=0");
    assertOk(paused, "days 0");
    assert.equal(dumpNames(dir).length, 2);
    const emptyDir = mkdtempSync(join(tmpdir(), "crok-retain-empty-days-"));
    const emptyRel = mkdtempSync(join(tmpdir(), "crok-retain-empty-days-rel-"));
    try {
      writeDump(emptyDir, "crok-20200101-000000-nightly.dump", "old\n", { mtime: "40 days ago" });
      const empty = prune(emptyDir, emptyRel, "CROK_BACKUP_KEEP_MIN=10\nCROK_BACKUP_KEEP_DAYS=");
      assertOk(empty, "days empty");
      assert.deepEqual(dumpNames(emptyDir), ["crok-20200101-000000-nightly.dump"]);
    } finally {
      rmSync(emptyDir, { recursive: true, force: true });
      rmSync(emptyRel, { recursive: true, force: true });
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(rel, { recursive: true, force: true });
  }
});

test("unset retention keeps dumps that are not yet 14 days old", () => {
  const dir = mkdtempSync(join(tmpdir(), "crok-retain-default-"));
  const rel = mkdtempSync(join(tmpdir(), "crok-retain-default-rel-"));
  try {
    for (let i = 0; i < 12; i++) {
      writeDump(dir, `crok-20261024-${String(i).padStart(6, "0")}-nightly.dump`, `n${i}\n`, {
        mtime: "1 hour ago",
      });
    }
    const capped = prune(dir, rel, "");
    assertOk(capped, "default age keeps young dumps past the floor");
    assert.equal(dumpNames(dir).length, 12);
    assert.doesNotMatch(history(rel), /removed|beyond newest/);

    const oldDir = mkdtempSync(join(tmpdir(), "crok-retain-default-old-"));
    const oldRel = mkdtempSync(join(tmpdir(), "crok-retain-default-old-rel-"));
    try {
      writeDump(oldDir, "crok-20200101-000000-nightly.dump", "old\n", { mtime: "40 days ago" });
      writeDump(oldDir, "crok-20261024-000000-nightly.dump", "new\n", { mtime: "1 hour ago" });
      const aged = prune(oldDir, oldRel, "");
      assertOk(aged, "default age");
      assert.deepEqual(dumpNames(oldDir).sort(), [
        "crok-20200101-000000-nightly.dump",
        "crok-20261024-000000-nightly.dump",
      ]);
      assert.doesNotMatch(history(oldRel), /older than 14 days/);
    } finally {
      rmSync(oldDir, { recursive: true, force: true });
      rmSync(oldRel, { recursive: true, force: true });
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(rel, { recursive: true, force: true });
  }
});

test("the newest verified pre-update dump stays, and a bad checksum does not pin", () => {
  const dir = mkdtempSync(join(tmpdir(), "crok-retain-pre-"));
  const rel = mkdtempSync(join(tmpdir(), "crok-retain-pre-rel-"));
  try {
    writeDump(dir, "crok-20261024-000004-nightly.dump", "n4\n", { mtime: "2026-10-24 00:00:00" });
    writeDump(dir, "crok-20261023-000003-nightly.dump", "n3\n", { mtime: "2026-10-23 00:00:00" });
    writeDump(dir, "crok-20261022-000002-pre-update-9.dump", "bad\n", {
      mtime: "2026-10-22 00:00:00",
      badHash: true,
    });
    writeDump(dir, "crok-20261021-000001-nightly.dump", "n1\n", { mtime: "2026-10-21 00:00:00" });
    writeDump(dir, "crok-20200101-000000-pre-update-1.dump", "good\n", { mtime: "2020-01-01 00:00:00" });
    const result = prune(dir, rel, "CROK_BACKUP_KEEP_MIN=2\nCROK_BACKUP_KEEP_DAYS=0");
    assertOk(result, "pre-update pin");
    assert.deepEqual(dumpNames(dir), [
      "crok-20200101-000000-pre-update-1.dump",
      "crok-20261023-000003-nightly.dump",
      "crok-20261024-000004-nightly.dump",
    ]);
    assert.match(history(rel), /crok-20261022-000002-pre-update-9.dump/);
    assert.match(history(rel), /crok-20261021-000001-nightly.dump/);

    const lone = mkdtempSync(join(tmpdir(), "crok-retain-pre-lone-"));
    const loneRel = mkdtempSync(join(tmpdir(), "crok-retain-pre-lone-rel-"));
    try {
      writeDump(lone, "crok-20200101-000000-pre-update-1.dump", "good\n", { mtime: "40 days ago" });
      const kept = prune(lone, loneRel, "CROK_BACKUP_KEEP_MIN=10\nCROK_BACKUP_KEEP_DAYS=14");
      assertOk(kept, "old verified pre-update");
      assert.deepEqual(dumpNames(lone), ["crok-20200101-000000-pre-update-1.dump"]);

      const unverified = mkdtempSync(join(tmpdir(), "crok-retain-pre-none-"));
      const unverifiedRel = mkdtempSync(join(tmpdir(), "crok-retain-pre-none-rel-"));
      try {
        writeDump(unverified, "crok-20200101-000000-pre-update-1.dump", "plain\n", {
          mtime: "40 days ago",
          sidecar: false,
        });
        const dropped = prune(unverified, unverifiedRel, "CROK_BACKUP_KEEP_MIN=10\nCROK_BACKUP_KEEP_DAYS=14");
        assertOk(dropped, "unverified pre-update inside the floor");
        assert.deepEqual(dumpNames(unverified), ["crok-20200101-000000-pre-update-1.dump"]);
      } finally {
        rmSync(unverified, { recursive: true, force: true });
        rmSync(unverifiedRel, { recursive: true, force: true });
      }
    } finally {
      rmSync(lone, { recursive: true, force: true });
      rmSync(loneRel, { recursive: true, force: true });
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(rel, { recursive: true, force: true });
  }
});

test("a restore lock skips pruning, and PRE_BACKUP is pinned without one", () => {
  const dir = mkdtempSync(join(tmpdir(), "crok-retain-lock-"));
  const rel = mkdtempSync(join(tmpdir(), "crok-retain-lock-rel-"));
  const outside = mkdtempSync(join(tmpdir(), "crok-retain-outside-"));
  try {
    for (let i = 0; i < 8; i++) {
      writeDump(dir, `crok-2026102${i}-00000${i}-nightly.dump`, `d${i}\n`, {
        mtime: `2026-10-1${i} 00:00:00`,
      });
    }
    const oldest = join(dir, "crok-20261020-000000-nightly.dump");
    const lock = join(rel, "restore.lock");
    writeFileSync(outsideFile(outside), "leave me\n");
    writeFileSync(lock, "4242\n");
    const pidOnly = dash(`
      set -eu
      CROK_BACKUP_LIB=1
      CROK_BACKUP_KEEP_MIN=2
      CROK_BACKUP_KEEP_DAYS=14
      CROK_UPDATE_RESTORE_LOCK=${shQuote(lock)}
      . ${shQuote(backupSh)}
      DIR=${shQuote(dir)}
      CROK_RELEASES_DIR=${shQuote(rel)}
      do_prune
    `);
    assertOk(pidOnly, "pid lock");
    assert.equal(dumpNames(dir).length, 8);
    assert.match(pidOnly.stderr, /prune skipped: restore lock .+ exists/);
    assert.doesNotMatch(history(rel), /removed/);
    assert.equal(readFileSync(join(outside, "crok-out.dump"), "utf8"), "leave me\n");

    rmSync(lock);
    symlinkSync(join(outside, "crok-out.dump"), lock);
    const linked = dash(`
      set -eu
      CROK_BACKUP_LIB=1
      CROK_BACKUP_KEEP_MIN=2
      CROK_BACKUP_KEEP_DAYS=0
      CROK_UPDATE_RESTORE_LOCK=${shQuote(lock)}
      . ${shQuote(backupSh)}
      DIR=${shQuote(dir)}
      CROK_RELEASES_DIR=${shQuote(rel)}
      do_prune
    `);
    assertOk(linked, "symlink lock");
    assert.equal(dumpNames(dir).length, 8);
    assert.match(linked.stderr, /prune skipped: restore lock .+ exists/);
    rmSync(lock);

    writeFileSync(join(rel, "last"), `PREV_DEB=\nPRE_BACKUP=${oldest}\nFROM=1\nTO=2\n`);
    const rolled = prune(dir, rel, "CROK_BACKUP_KEEP_MIN=2\nCROK_BACKUP_KEEP_DAYS=0");
    assertOk(rolled, "last without lock");
    assert.equal(existsSync(oldest), true);
    assert.equal(dumpNames(dir).length, 3);

    const slash = dash(`
      set -eu
      CROK_BACKUP_LIB=1
      CROK_BACKUP_KEEP_MIN=2
      CROK_BACKUP_KEEP_DAYS=0
      . ${shQuote(backupSh)}
      DIR=${shQuote(`${dir}/`)}
      CROK_RELEASES_DIR=${shQuote(rel)}
      do_prune
    `);
    assertOk(slash, "trailing slash");
    assert.equal(existsSync(oldest), true);

    const dot = dash(`
      set -eu
      cd ${shQuote(dirname(dir))}
      CROK_BACKUP_LIB=1
      CROK_BACKUP_KEEP_MIN=2
      CROK_BACKUP_KEEP_DAYS=0
      . ${shQuote(backupSh)}
      DIR=${shQuote(`./${basename(dir)}`)}
      CROK_RELEASES_DIR=${shQuote(rel)}
      do_prune
    `);
    assertOk(dot, "dot slash dir");
    assert.equal(existsSync(oldest), true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(rel, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  }
});

test("a dump named by PRUNE_ALSO or PRUNE_CREATED stays", () => {
  const dir = mkdtempSync(join(tmpdir(), "crok-retain-also-"));
  const rel = mkdtempSync(join(tmpdir(), "crok-retain-also-rel-"));
  try {
    writeDump(dir, "crok-20261019-000009-nightly.dump", "v\n", { mtime: "2026-10-19 00:00:00" });
    const oldest = writeDump(dir, "crok-20261020-000000-nightly.dump", "w\n", { mtime: "2026-10-20 00:00:00" });
    writeDump(dir, "crok-20261021-000001-nightly.dump", "x\n", { mtime: "2026-10-21 00:00:00" });
    writeDump(dir, "crok-20261022-000002-nightly.dump", "y\n", { mtime: "2026-10-22 00:00:00" });
    writeDump(dir, "crok-20261023-000003-nightly.dump", "z\n", { mtime: "2026-10-23 00:00:00" });
    const result = dash(`
      set -eu
      CROK_BACKUP_LIB=1
      CROK_BACKUP_KEEP_MIN=2
      CROK_BACKUP_KEEP_DAYS=0
      . ${shQuote(backupSh)}
      DIR=${shQuote(dir)}
      CROK_RELEASES_DIR=${shQuote(rel)}
      PRUNE_ALSO=${shQuote(oldest)}
      PRUNE_CREATED=${shQuote(join(dir, "crok-20261021-000001-nightly.dump"))}
      do_prune
    `);
    assertOk(result, "also and created");
    assert.equal(existsSync(oldest), true);
    assert.equal(existsSync(join(dir, "crok-20261021-000001-nightly.dump")), true);
    assert.equal(existsSync(join(dir, "crok-20261022-000002-nightly.dump")), true);
    assert.equal(existsSync(join(dir, "crok-20261023-000003-nightly.dump")), true);
    assert.equal(existsSync(join(dir, "crok-20261019-000009-nightly.dump")), false);
    assert.match(result.stderr, /beyond newest 2/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(rel, { recursive: true, force: true });
  }
});

test("orphan sidecars are removed and symlinks are not followed", () => {
  const dir = mkdtempSync(join(tmpdir(), "crok-retain-orphan-"));
  const rel = mkdtempSync(join(tmpdir(), "crok-retain-orphan-rel-"));
  const outside = mkdtempSync(join(tmpdir(), "crok-retain-orphan-out-"));
  try {
    writeDump(dir, "crok-20261024-000000-nightly.dump", "keep\n", { mtime: "1 hour ago" });
    writeFileSync(join(dir, "crok-19990101-000000-nightly.dump.sha256"), "not a dump\n");
    const outsideDump = join(outside, "secret.dump");
    writeFileSync(outsideDump, "secret\n");
    symlinkSync(outsideDump, join(dir, "crok-19990101-000001-nightly.dump"));
    const outsideSide = join(outside, "secret.sha256");
    writeFileSync(outsideSide, "side\n");
    symlinkSync(outsideSide, join(dir, "crok-19990101-000001-nightly.dump.sha256"));
    const result = prune(dir, rel, "CROK_BACKUP_KEEP_MIN=10\nCROK_BACKUP_KEEP_DAYS=0");
    assertOk(result, "orphan");
    assert.equal(existsSync(join(dir, "crok-19990101-000000-nightly.dump.sha256")), false);
    assert.equal(existsSync(join(dir, "crok-20261024-000000-nightly.dump.sha256")), true);
    assert.equal(existsSync(join(dir, "crok-19990101-000001-nightly.dump")), true);
    assert.equal(readFileSync(outsideDump, "utf8"), "secret\n");
    assert.equal(existsSync(join(dir, "crok-19990101-000001-nightly.dump.sha256")), true);
    assert.equal(readFileSync(outsideSide, "utf8"), "side\n");
    assert.match(history(rel), /removed crok-19990101-000000-nightly.dump.sha256 \d+ bytes .+ orphan sidecar/);

    writeDump(dir, "crok-20200101-000000-nightly.dump", "old\n", { mtime: "40 days ago" });
    const link = join(tmpdir(), `crok-retain-dirlink-${process.pid}`);
    symlinkSync(dir, link);
    const parent = mkdtempSync(join(tmpdir(), "crok-retain-parent-"));
    const nested = join(parent, "backups");
    mkdirSync(nested);
    writeDump(nested, "crok-20261024-000000-nightly.dump", "keep\n", { mtime: "1 hour ago" });
    writeDump(nested, "crok-20200101-000000-nightly.dump", "old\n", { mtime: "40 days ago" });
    const parentLink = join(tmpdir(), `crok-retain-parentlink-${process.pid}`);
    symlinkSync(parent, parentLink);
    try {
      for (const dirArg of [link, `${link}/`, `${link}/.`]) {
        const refused = dash(`
          set -eu
          CROK_BACKUP_LIB=1
          CROK_BACKUP_KEEP_MIN=1
          CROK_BACKUP_KEEP_DAYS=0
          . ${shQuote(backupSh)}
          DIR=${shQuote(dirArg)}
          CROK_RELEASES_DIR=${shQuote(rel)}
          do_prune
        `);
        assert.notEqual(refused.status, 0, `${dirArg}\n${refused.stderr}`);
        assert.match(refused.stderr, /refusing to prune: .+ is a symlink/);
      }
      assert.equal(dumpNames(dir).length, 3);
      assert.equal(dumpNames(nested).length, 2);
      const parentOk = dash(`
        set -eu
        CROK_BACKUP_LIB=1
        CROK_BACKUP_KEEP_MIN=1
        CROK_BACKUP_KEEP_DAYS=0
        . ${shQuote(backupSh)}
        DIR=${shQuote(`${parentLink}/backups`)}
        CROK_RELEASES_DIR=${shQuote(rel)}
        do_prune
      `);
      assertOk(parentOk, "ancestor symlink");
      assert.equal(existsSync(join(nested, "crok-20200101-000000-nightly.dump")), false);
      assert.equal(existsSync(join(nested, "crok-20261024-000000-nightly.dump")), true);
      assert.equal(dumpNames(dir).length, 3, "an ancestor symlink does not prune a different directory");
      const usage = dash(`
        set -eu
        CROK_BACKUP_LIB=1
        . ${shQuote(backupSh)}
        df() {
          printf '%s\\n' 'Filesystem 1024-blocks Used Available Capacity Mounted on'
          printf '%s\\n' 'fake 100 10 90 10% /'
        }
        DIR=${shQuote(`${parentLink}/backups`)}
        backup_usage_report
      `);
      assertOk(usage, "doctor usage through an ancestor symlink");
      assert.doesNotMatch(usage.stderr, /is a symlink/);
      const alarmed = dash(`
        set -eu
        CROK_BACKUP_LIB=1
        . ${shQuote(backupSh)}
        DIR=${shQuote(`${link}/.`)}
        backup_usage_report
      `);
      assert.notEqual(alarmed.status, 0, alarmed.stdout);
      assert.match(alarmed.stderr, /alarm: backup dir .+ is a symlink/);
      const followed = dash(`
        set -eu
        CROK_BACKUP_LIB=1
        CROK_BACKUP_KEEP_MIN=1
        CROK_BACKUP_KEEP_DAYS=0
        . ${shQuote(backupSh)}
        DIR=${shQuote(`${dir}/.`)}
        CROK_RELEASES_DIR=${shQuote(rel)}
        do_prune
      `);
      assertOk(followed, "real dir with a dot segment");
      assert.equal(existsSync(join(dir, "crok-20200101-000000-nightly.dump")), false);
      assert.equal(existsSync(join(dir, "crok-20261024-000000-nightly.dump")), true);
    } finally {
      rmSync(link, { force: true });
      rmSync(parentLink, { force: true });
      rmSync(parent, { recursive: true, force: true });
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(rel, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  }
});

test("dry-run logs deletions and removes nothing", () => {
  const dir = mkdtempSync(join(tmpdir(), "crok-retain-dry-"));
  const rel = mkdtempSync(join(tmpdir(), "crok-retain-dry-rel-"));
  try {
    for (let i = 0; i < 11; i++) {
      writeDump(dir, `crok-20260101-${String(i).padStart(6, "0")}-nightly.dump`, `d${i}\n`, {
        mtime: `2026-10-20 ${String(i).padStart(2, "0")}:00:00`,
      });
    }
    writeFileSync(join(dir, "crok-19990101-000000-nightly.dump.sha256"), "orphan\n");
    const dry = dash(`
      set -eu
      CROK_BACKUP_LIB=1
      CROK_BACKUP_KEEP_MIN=10
      CROK_BACKUP_KEEP_DAYS=0
      . ${shQuote(backupSh)}
      DIR=${shQuote(dir)}
      CROK_RELEASES_DIR=${shQuote(rel)}
      do_prune --dry-run
    `);
    assertOk(dry, "dry-run");
    assert.equal(dumpNames(dir).length, 11);
    assert.equal(existsSync(join(dir, "crok-19990101-000000-nightly.dump.sha256")), true);
    assert.match(dry.stderr, /crok backup: prune dry-run would remove crok-20260101-000000-nightly.dump/);
    assert.match(dry.stderr, /orphan sidecar/);
    assert.doesNotMatch(history(rel), /would remove/);
    assert.doesNotMatch(history(rel), /backup prune: removed /);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(rel, { recursive: true, force: true });
  }
});

test("crok backup prune forwards arguments from the CLI", () => {
  const backup = readFileSync(backupSh, "utf8");
  const crok = readFileSync(cli, "utf8");
  assert.match(backup, /backup\) do_backup "\$@" ;;/);
  assert.match(backup, /restore\) do_restore "\$@" ;;/);
  assert.match(backup, /prune\) do_prune "\$@" ;;/);
  assert.match(backup, /\*\) die "unknown option \$1" ;;/);
  assert.match(crok, /list\|prune\) sub=\$1; shift; sh "\$LIB\/backup\.sh" "\$sub" "\$@"/);
  assert.match(crok, /sh "\$LIB\/backup\.sh" backup "\$@"/);
  assert.match(crok, /sh "\$LIB\/backup\.sh" restore "\$@"/);
  assert.equal(crok.includes("LIB=/opt/crok/lib"), true);

  function seed() {
    const dir = mkdtempSync(join(tmpdir(), "crok-cli-prune-"));
    const rel = mkdtempSync(join(tmpdir(), "crok-cli-prune-rel-"));
    for (let i = 0; i < 12; i++) {
      writeDump(dir, `crok-20200101-${String(i).padStart(6, "0")}-nightly.dump`, `p${i}\n`, {
        mtime: `2020-01-01 00:${String(i).padStart(2, "0")}:00`,
        sidecar: false,
      });
    }
    return { dir, rel };
  }

  function crokBackup(dir, rel, args) {
    const home = mkdtempSync(join(tmpdir(), "crok-cli-home-"));
    const lib = join(home, "lib");
    const bin = join(home, "bin");
    const pg = join(home, "pg");
    const envDir = join(home, "env.d");
    const secret = join(home, "run");
    mkdirSync(lib);
    mkdirSync(bin);
    mkdirSync(pg);
    mkdirSync(envDir);
    mkdirSync(secret);
    copyFileSync(backupSh, join(lib, "backup.sh"));
    copyFileSync(loadEnvSh, join(lib, "load-env.sh"));
    writeFileSync(join(pg, "pg_dump"), "#!/bin/sh\nexit 0\n");
    chmodSync(join(pg, "pg_dump"), 0o755);
    writeFileSync(join(bin, "id"), "#!/bin/sh\necho 0\n");
    chmodSync(join(bin, "id"), 0o755);
    const envFile = join(home, "crok.env");
    writeFileSync(envFile, `DATABASE_URL=postgresql://crok@127.0.0.1:5432/crok\nCROK_BACKUP_DIR=${dir}\nCROK_BACKUP_KEEP_MIN=10\nCROK_BACKUP_KEEP_DAYS=0\n`);
    const launcher = join(home, "crok");
    const rewritten = crok.replace("LIB=/opt/crok/lib", `LIB=${lib}`);
    assert.equal(rewritten.includes("LIB=/opt/crok/lib"), false);
    writeFileSync(launcher, rewritten);
    chmodSync(launcher, 0o755);
    const result = spawnSync("dash", [launcher, "backup", ...args], {
      encoding: "utf8",
      env: {
        PATH: `${bin}:${process.env.PATH || ""}`,
        HOME: home,
        LANG: "C",
        LC_ALL: "C",
        CROK_BACKUP_LIB: "1",
        CROK_PG_BIN: pg,
        CROK_RELEASES_DIR: rel,
        CROK_SECRET_RUN: secret,
        CROK_ENV_FILE: envFile,
        CROK_ENV_DIR: envDir,
      },
    });
    rmSync(home, { recursive: true, force: true });
    return result;
  }

  const dry = seed();
  const bogus = seed();
  const plain = seed();
  try {
    const dryRun = crokBackup(dry.dir, dry.rel, ["prune", "--dry-run"]);
    assertOk(dryRun, "crok backup prune --dry-run");
    assert.equal(dumpNames(dry.dir).length, 12);
    assert.match(dryRun.stderr, /prune dry-run would remove /);
    assert.doesNotMatch(dryRun.stderr, /prune removed /);
    assert.equal(existsSync(join(dry.rel, "history")), false);

    const unknown = crokBackup(bogus.dir, bogus.rel, ["prune", "--bogus"]);
    assert.notEqual(unknown.status, 0, unknown.stdout + unknown.stderr);
    assert.match(unknown.stderr, /unknown option --bogus/);
    assert.equal(dumpNames(bogus.dir).length, 12);
    assert.equal(existsSync(join(bogus.rel, "history")), false);
    assert.doesNotMatch(unknown.stderr, /would remove|prune removed /);

    const real = crokBackup(plain.dir, plain.rel, ["prune"]);
    assertOk(real, "crok backup prune");
    assert.equal(dumpNames(plain.dir).length, 10);
    assert.match(history(plain.rel), /backup prune: removed /);
  } finally {
    rmSync(dry.dir, { recursive: true, force: true });
    rmSync(dry.rel, { recursive: true, force: true });
    rmSync(bogus.dir, { recursive: true, force: true });
    rmSync(bogus.rel, { recursive: true, force: true });
    rmSync(plain.dir, { recursive: true, force: true });
    rmSync(plain.rel, { recursive: true, force: true });
  }
});

test("a failed new dump deletes nothing, and a verified dump then prunes", () => {
  const dir = mkdtempSync(join(tmpdir(), "crok-retain-fail-"));
  const rel = mkdtempSync(join(tmpdir(), "crok-retain-fail-rel-"));
  const bin = mkdtempSync(join(tmpdir(), "crok-retain-bin-"));
  try {
    for (let i = 0; i < 12; i++) {
      writeDump(dir, `crok-20260101-${String(i).padStart(6, "0")}-nightly.dump`, `f${i}\n`, {
        mtime: `2026-10-01 ${String(i).padStart(2, "0")}:00:00`,
      });
    }
    const before = dumpNames(dir);
    writeFileSync(join(bin, "pg_dump"), "#!/bin/sh\nexit 1\n");
    writeFileSync(join(bin, "pg_restore"), "#!/bin/sh\nexit 0\n");
    chmodSync(join(bin, "pg_dump"), 0o755);
    chmodSync(join(bin, "pg_restore"), 0o755);
    const failed = dash(`
      set -eu
      CROK_BACKUP_LIB=1
      CROK_BACKUP_SKIP_PREFLIGHT=1
      CROK_BACKUP_KEEP_MIN=10
      CROK_BACKUP_KEEP_DAYS=0
      . ${shQuote(backupSh)}
      pgu() { "$@"; }
      remote=0
      PORT=5432
      BIN=${shQuote(bin)}
      DIR=${shQuote(dir)}
      CROK_RELEASES_DIR=${shQuote(rel)}
      do_backup --label nightly --prune
    `);
    assert.notEqual(failed.status, 0);
    assert.match(failed.stderr, /pg_dump failed/);
    assert.deepEqual(dumpNames(dir), before);
    assert.equal(readdirSync(dir).some((name) => name.includes(".part")), false);
    assert.doesNotMatch(history(rel), /removed/);

    writeFileSync(join(bin, "pg_dump"), "#!/bin/sh\nprintf 'PGDMP-fake\\n'\nexit 0\n");
    writeFileSync(join(bin, "pg_restore"), "#!/bin/sh\nexit 1\n");
    chmodSync(join(bin, "pg_dump"), 0o755);
    chmodSync(join(bin, "pg_restore"), 0o755);
    const unverified = dash(`
      set -eu
      CROK_BACKUP_LIB=1
      CROK_BACKUP_SKIP_PREFLIGHT=1
      CROK_BACKUP_KEEP_MIN=10
      CROK_BACKUP_KEEP_DAYS=0
      . ${shQuote(backupSh)}
      pgu() { "$@"; }
      remote=0
      PORT=5432
      BIN=${shQuote(bin)}
      DIR=${shQuote(dir)}
      CROK_RELEASES_DIR=${shQuote(rel)}
      do_backup --label nightly
    `);
    assert.notEqual(unverified.status, 0);
    assert.match(unverified.stderr, /did not verify/);
    assert.deepEqual(dumpNames(dir), before);
    assert.equal(readdirSync(dir).some((name) => name.includes(".part")), false);
    assert.doesNotMatch(history(rel), /removed/);

    writeFileSync(join(bin, "pg_restore"), "#!/bin/sh\nexit 0\n");
    chmodSync(join(bin, "pg_restore"), 0o755);
    const ok = dash(`
      set -eu
      CROK_BACKUP_LIB=1
      CROK_BACKUP_SKIP_PREFLIGHT=1
      CROK_BACKUP_KEEP_MIN=10
      CROK_BACKUP_KEEP_DAYS=0
      . ${shQuote(backupSh)}
      pgu() { "$@"; }
      remote=0
      PORT=5432
      BIN=${shQuote(bin)}
      DIR=${shQuote(dir)}
      CROK_RELEASES_DIR=${shQuote(rel)}
      do_backup --prune --label nightly
    `);
    assertOk(ok, "verified then prune");
    const left = dumpNames(dir);
    assert.equal(left.length, 10);
    assert.equal(ok.stdout.trim().split("\n").length, 1);
    assert.match(ok.stdout.trim(), /^\S+ \(\d+(\.\d+)? [KMGTPE]?i?B\)$/);
    const split = dash(`
      set -eu
      out=${shQuote(ok.stdout.trim())}
      path=\${out%% (*}
      [ -f "$path" ]
      printf '%s\\n' "$path"
    `);
    assertOk(split, "path split");
    assert.match(history(rel), /backup prune: removed /);
    const src = readFileSync(backupSh, "utf8");
    const body = src.slice(src.indexOf("do_backup()"), src.indexOf("\ndo_prune()"));
    assert.equal(body.split("do_prune").length - 1, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(rel, { recursive: true, force: true });
    rmSync(bin, { recursive: true, force: true });
  }
});

test("doctor reports count, size, and disk use, warning at 70 and alarming at 90", () => {
  const dir = mkdtempSync(join(tmpdir(), "crok-retain-disk-"));
  try {
    writeDump(dir, "crok-20261024-000000-nightly.dump", "a".repeat(100), { sidecar: false });
    writeDump(dir, "crok-20261024-000001-nightly.dump", "b".repeat(50), { sidecar: false });
    const tone = dash(`
      set -eu
      CROK_BACKUP_LIB=1
      . ${shQuote(backupSh)}
      printf '%s\\n' "$(backup_disk_tone 69)"
      printf '%s\\n' "$(backup_disk_tone 70)"
      printf '%s\\n' "$(backup_disk_tone 89)"
      printf '%s\\n' "$(backup_disk_tone 90)"
      printf '%s\\n' "$(backup_disk_tone 91)"
    `);
    assertOk(tone, "tone");
    assert.deepEqual(tone.stdout.trim().split("\n"), ["ok", "warn", "warn", "alarm", "alarm"]);

    const report = (pct) => dash(`
      set -eu
      CROK_BACKUP_LIB=1
      . ${shQuote(backupSh)}
      DIR=${shQuote(dir)}
      df() {
        printf '%s\\n' 'Filesystem 1024-blocks Used Available Capacity Mounted on'
        printf '%s\\n' "fake 100 70 30 ${pct}% /"
      }
      if ! backup_usage_report; then
        echo failed-before-ok >&2
        exit 1
      fi
      echo "backup check ok"
    `);
    const ok = report(69);
    assertOk(ok, "69");
    assert.match(ok.stdout, /2 dumps, 150 bytes, 150 B, disk 69%/);
    assert.match(ok.stdout, /backup check ok/);
    assert.doesNotMatch(ok.stderr, /warning|alarm/);
    const warn = report(70);
    assertOk(warn, "70");
    assert.match(warn.stderr, /warning: backup disk is 70% full/);
    assert.match(warn.stdout, /backup check ok/);
    const alarm = report(90);
    assert.notEqual(alarm.status, 0);
    assert.match(alarm.stdout, /disk 90%/);
    assert.match(alarm.stderr, /alarm: backup disk is 90% full/);
    assert.match(alarm.stderr, /failed-before-ok/);
    assert.doesNotMatch(alarm.stdout, /backup check ok/);

    const src = readFileSync(backupSh, "utf8");
    const check = src.slice(src.indexOf("check)"), src.indexOf('*) die "usage:'));
    assert.ok(check.indexOf("backup_usage_report") < check.indexOf('echo "backup check ok"'));
    assert.match(readFileSync(cli, "utf8"), /sub=\$1; shift; sh "\$LIB\/backup\.sh" "\$sub" "\$@"/);
    assert.doesNotMatch(src, /\bdu\b/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("young dumps past KEEP_MIN stay until they are older than KEEP_DAYS", () => {
  const dir = mkdtempSync(join(tmpdir(), "crok-retain-young-"));
  const rel = mkdtempSync(join(tmpdir(), "crok-retain-young-rel-"));
  try {
    for (let i = 0; i < 12; i++) {
      writeDump(dir, `crok-20261024-${String(i).padStart(6, "0")}-nightly.dump`, `y${i}\n`, {
        mtime: "1 hour ago",
      });
    }
    const young = prune(dir, rel, "CROK_BACKUP_KEEP_MIN=10\nCROK_BACKUP_KEEP_DAYS=14");
    assertOk(young, "twelve one-hour dumps");
    assert.equal(dumpNames(dir).length, 12);
    assert.doesNotMatch(history(rel), /removed|beyond newest|older than/);
    assert.doesNotMatch(young.stderr, /removed/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(rel, { recursive: true, force: true });
  }
});

test("age applies only past the newest KEEP_MIN and uses seconds", () => {
  const dir = mkdtempSync(join(tmpdir(), "crok-retain-age-floor-"));
  const rel = mkdtempSync(join(tmpdir(), "crok-retain-age-floor-rel-"));
  try {
    for (let i = 0; i < 12; i++) {
      writeDump(dir, `crok-20200101-${String(i).padStart(6, "0")}-nightly.dump`, `o${i}\n`, {
        mtime: "40 days ago",
      });
    }
    const piled = prune(dir, rel, "CROK_BACKUP_KEEP_MIN=10\nCROK_BACKUP_KEEP_DAYS=14");
    assertOk(piled, "twelve old dumps");
    assert.equal(dumpNames(dir).length, 10);

    const edge = mkdtempSync(join(tmpdir(), "crok-retain-age-edge-"));
    const edgeRel = mkdtempSync(join(tmpdir(), "crok-retain-age-edge-rel-"));
    try {
      const older = writeDump(edge, "crok-20200101-000000-nightly.dump", "old\n");
      writeDump(edge, "crok-20261024-000000-nightly.dump", "new\n", { mtime: "1 hour ago" });
      const stamped = spawnSync("touch", ["-d", "342 hours ago", older], { encoding: "utf8" });
      assert.equal(stamped.status, 0, stamped.stderr);
      const one = prune(edge, edgeRel, "CROK_BACKUP_KEEP_MIN=1\nCROK_BACKUP_KEEP_DAYS=14");
      assertOk(one, "past the floor and older than 14 days");
      assert.deepEqual(dumpNames(edge), ["crok-20261024-000000-nightly.dump"]);
      assert.match(history(edgeRel), /older than 14 days/);
      assert.doesNotMatch(history(edgeRel), /beyond newest 1/);

      writeDump(edge, "crok-20200101-000000-nightly.dump", "old\n");
      const again = spawnSync("touch", ["-d", "342 hours ago", join(edge, "crok-20200101-000000-nightly.dump")]);
      assert.equal(again.status, 0, again.stderr);
      const both = prune(edge, edgeRel, "CROK_BACKUP_KEEP_MIN=2\nCROK_BACKUP_KEEP_DAYS=14");
      assertOk(both, "both inside the floor");
      assert.equal(dumpNames(edge).length, 2);

      const exact = mkdtempSync(join(tmpdir(), "crok-retain-age-exact-"));
      const exactRel = mkdtempSync(join(tmpdir(), "crok-retain-age-exact-rel-"));
      try {
        const file = writeDump(exact, "crok-20200101-000000-nightly.dump", "exact\n");
        writeDump(exact, "crok-20261024-000000-nightly.dump", "new\n", { mtime: "1 hour ago" });
        const now = spawnSync("date", ["+%s"], { encoding: "utf8" });
        assert.equal(now.status, 0, now.stderr);
        const at = String(Number(now.stdout.trim()) - 14 * 86400 + 120);
        const touched = spawnSync("touch", ["-d", `@${at}`, file], { encoding: "utf8" });
        assert.equal(touched.status, 0, touched.stderr);
        const boundary = prune(exact, exactRel, "CROK_BACKUP_KEEP_MIN=1\nCROK_BACKUP_KEEP_DAYS=14");
        assertOk(boundary, "exactly 14 days stays");
        assert.deepEqual(dumpNames(exact).sort(), [
          "crok-20200101-000000-nightly.dump",
          "crok-20261024-000000-nightly.dump",
        ]);
        assert.equal(history(exactRel), "");
        assert.doesNotMatch(boundary.stderr, /removed/);
      } finally {
        rmSync(exact, { recursive: true, force: true });
        rmSync(exactRel, { recursive: true, force: true });
      }
    } finally {
      rmSync(edge, { recursive: true, force: true });
      rmSync(edgeRel, { recursive: true, force: true });
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(rel, { recursive: true, force: true });
  }
});

test("a bad retention number deletes nothing", () => {
  const dir = mkdtempSync(join(tmpdir(), "crok-retain-bad-"));
  const rel = mkdtempSync(join(tmpdir(), "crok-retain-bad-rel-"));
  try {
    writeDump(dir, "crok-20260101-000000-nightly.dump", "z\n", { mtime: "2026-10-01 00:00:00" });
    writeDump(dir, "crok-20260101-000001-nightly.dump", "z\n", { mtime: "2026-10-02 00:00:00" });
    const result = prune(dir, rel, "CROK_BACKUP_KEEP_MIN=lots\nCROK_BACKUP_KEEP_DAYS=1");
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /CROK_BACKUP_KEEP_MIN must be a whole number of at least 1/);
    assert.equal(dumpNames(dir).length, 2);
    const zero = prune(dir, rel, "CROK_BACKUP_KEEP_MIN=0\nCROK_BACKUP_KEEP_DAYS=14");
    assert.notEqual(zero.status, 0);
    assert.match(zero.stderr, /at least 1/);
    assert.equal(dumpNames(dir).length, 2);
    assert.doesNotMatch(history(rel), /removed/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(rel, { recursive: true, force: true });
  }
});

test("backup check rejects overlapping crok-owned schema names", () => {
  const src = readFileSync(backupSh, "utf8");
  const fn = src.slice(src.indexOf("backup_schema_names_overlap() {"), src.indexOf("\ncrok_backup_main() {"));
  assert.match(fn, /strpos\(b\.nspname, a\.nspname \|\| ' '\) = 1/);
  assert.match(fn, /information_schema/);
  assert.match(fn, /\^pg_/);
  assert.match(fn, /crok_private/);
  assert.match(fn, /pg_database_owner/);
  assert.match(fn, /psql_backup/);
  assert.match(fn, /psql_local/);
  assert.doesNotMatch(fn, /\b(DROP|DELETE|INSERT|UPDATE|ALTER|TRUNCATE)\b/);
  const check = src.slice(src.indexOf("\n    check)"), src.indexOf('*) die "usage:'));
  assert.ok(check.indexOf("backup_schema_names_overlap") < check.indexOf('echo "backup check ok"'));
  assert.doesNotMatch(check, /fail_backup/);
  const docs = readFileSync(join(root, "docs/self-host-prod.md"), "utf8");
  const readme = readFileSync(join(root, "packaging/README.md"), "utf8");
  assert.match(docs, /one crok-owned schema name starts with another/);
  assert.match(docs, /`odd` and `oddsch` do not overlap/);
  assert.doesNotMatch(docs, /symlink anywhere/);
  assert.doesNotMatch(readme, /symlink anywhere/);
  assert.match(docs, /\/var` or `\/var\/lib`/);
  assert.match(docs, /ancestor of this directory is intended/);
  assert.match(readme, /ancestor is intended/);
  assert.doesNotMatch(src, /symlink in any component/);

  function overlaps(left, right) {
    return right.startsWith(`${left} `);
  }
  assert.equal(overlaps("odd", "odd sch"), true);
  assert.equal(overlaps("odd", "oddsch"), false);
  assert.equal(overlaps("odd sch", "odd"), false);

  const log = join(tmpdir(), `crok-overlap-${process.pid}.log`);
  function run(body) {
    rmSync(log, { force: true });
    return dash(`
      set -eu
      CROK_BACKUP_LIB=1
      . ${shQuote(backupSh)}
      psql_backup() { printf '%s\\n' backup >> ${shQuote(log)}; printf '%s\\n' "$*" >> ${shQuote(log)}; }
      psql_local() { printf '%s\\n' local >> ${shQuote(log)}; printf '%s\\n' "$*" >> ${shQuote(log)}; }
      ${body}
    `);
  }
  try {
    const hit = run(`
      remote=1
      psql_backup() { printf '%s\\n' backup >> ${shQuote(log)}; printf '%s\\n' "$*" >> ${shQuote(log)}; printf '%s\\n' 'odd sch'; }
      if backup_schema_names_overlap; then echo overlap-ok; else echo overlap-fail; fi
    `);
    assertOk(hit, "overlap hit");
    assert.match(hit.stdout, /overlap-fail/);
    assert.doesNotMatch(hit.stdout, /backup check ok/);
    assert.match(hit.stderr, /schema names overlap/);
    assert.match(hit.stderr, /will not migrate/);
    assert.match(hit.stderr, /was not changed/);
    assert.doesNotMatch(hit.stderr, /row-level security policy/);
    assert.match(readFileSync(log, "utf8"), /strpos\(b\.nspname, a\.nspname \|\| ' '\) = 1/);
    assert.match(readFileSync(log, "utf8"), /^backup/m);
    assert.doesNotMatch(readFileSync(log, "utf8"), /^local/m);

    const clear = run(`
      remote=0
      if backup_schema_names_overlap; then echo overlap-ok; else echo overlap-fail; fi
    `);
    assertOk(clear, "no overlap");
    assert.match(clear.stdout, /overlap-ok/);
    assert.doesNotMatch(clear.stderr, /schema names overlap/);
    assert.match(readFileSync(log, "utf8"), /^local/m);
    assert.doesNotMatch(readFileSync(log, "utf8"), /^backup/m);

    const unread = run(`
      remote=1
      psql_backup() { return 1; }
      if backup_schema_names_overlap; then echo overlap-ok; else echo overlap-fail; fi
    `);
    assertOk(unread, "schema read failed");
    assert.match(unread.stdout, /overlap-fail/);
    assert.match(unread.stderr, /could not read crok-owned schema names/);
    assert.match(unread.stderr, /was not changed/);
    assert.doesNotMatch(unread.stderr, /row-level security policy/);
  } finally {
    rmSync(log, { force: true });
  }
});

test("helper status file has time, size, checksum, count, and disk percent, and no path", () => {
  const dir = mkdtempSync(join(tmpdir(), "crok-status-"));
  const stamp = join(dir, "status.json");
  try {
    const name = "crok-20261101-023000-nightly.dump";
    writeFileSync(join(dir, name), "abc");
    const sum = spawnSync("sha256sum", [name], { cwd: dir, encoding: "utf8" });
    assert.equal(sum.status, 0, sum.stderr);
    writeFileSync(join(dir, `${name}.sha256`), sum.stdout);
    const published = dash(`
      set -eu
      CROK_BACKUP_LIB=1
      CROK_BACKUP_STATUS=${shQuote(stamp)}
      DIR=${shQuote(dir)}
      . ${shQuote(backupSh)}
      backup_publish_status
    `);
    assertOk(published, "publish status");
    assert.equal(published.stdout, "");
    const raw = readFileSync(stamp, "utf8");
    assert.doesNotMatch(raw, /\/|password|secret|UTC|nightly/);
    const body = JSON.parse(raw);
    assert.equal(body.lastAt, "2026-11-01T02:30:00Z");
    assert.equal(body.sizeBytes, 3);
    assert.equal(body.checksumOk, true);
    assert.equal(body.kept, 1);
    assert.equal(Number.isInteger(body.diskPct), true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

function outsideFile(dir) {
  const path = join(dir, "crok-out.dump");
  writeFileSync(path, "leave me\n");
  return path;
}

function gitSha(ch) {
  if (!/^[0-9a-f]$/.test(ch)) throw new Error(`bad sha digit ${ch}`);
  return ch.repeat(40);
}

/** Helper pre-<full sha> plus the pre-update dump whose version ends in g<short>. */
function deployPair(dir, ch, day) {
  const full = gitSha(ch);
  const short = full.slice(0, 7);
  const helper = `crok-202611${day}-120000-pre-${full}.dump`;
  const update = `crok-202611${day}-110000-pre-update-0.1.0_202611${day}120000_g${short}.dump`;
  writeDump(dir, helper, `h${ch}\n`, { mtime: `2026-11-${day} 12:00:00` });
  writeDump(dir, update, `u${ch}\n`, { mtime: `2026-11-${day} 11:00:00` });
  return { full, short, helper, update };
}

test("KEEP_DEPLOYS=3 keeps the newest 3 pre-update groups and leaves pre-sha dumps inside the newest 10", () => {
  const dir = mkdtempSync(join(tmpdir(), "crok-retain-deploys-"));
  const rel = mkdtempSync(join(tmpdir(), "crok-retain-deploys-rel-"));
  const outside = mkdtempSync(join(tmpdir(), "crok-retain-deploys-out-"));
  try {
    const groups = ["1", "2", "3", "4", "5"].map((ch, i) => deployPair(dir, ch, String(i + 1).padStart(2, "0")));
    writeDump(dir, "crok-20261106-080000-nightly.dump", "night\n", { mtime: "2026-11-06 08:00:00" });
    writeDump(dir, "crok-20261106-070000-pre-restore.dump", "safe\n", { mtime: "2026-11-06 07:00:00" });
    writeDump(dir, "crok-20261106-060000-pre-upgrade-0.1.0.dump", "up\n", { mtime: "2026-11-06 06:00:00" });
    const outsideDump = outsideFile(outside);
    const result = prune(dir, rel, "CROK_BACKUP_KEEP_MIN=10\nCROK_BACKUP_KEEP_DAYS=14\nCROK_BACKUP_KEEP_DEPLOYS=3");
    assertOk(result, "keep 3 deploy groups");
    const names = dumpNames(dir);
    for (const group of groups) {
      assert.equal(existsSync(join(dir, group.helper)), true, group.helper);
      assert.equal(existsSync(join(dir, `${group.helper}.sha256`)), true);
    }
    for (const group of groups.slice(2)) {
      assert.equal(existsSync(join(dir, group.update)), true, group.update);
      assert.equal(existsSync(join(dir, `${group.update}.sha256`)), true);
    }
    for (const group of groups.slice(0, 2)) {
      assert.equal(existsSync(join(dir, group.update)), false, group.update);
      assert.equal(existsSync(join(dir, `${group.update}.sha256`)), false);
    }
    assert.equal(existsSync(join(dir, "crok-20261106-080000-nightly.dump")), true);
    assert.equal(existsSync(join(dir, "crok-20261106-070000-pre-restore.dump")), true);
    assert.equal(existsSync(join(dir, "crok-20261106-060000-pre-upgrade-0.1.0.dump")), true);
    assert.equal(names.length, 11);
    assert.match(history(rel), /beyond newest 3 deploy groups/);
    assert.doesNotMatch(history(rel), /pre-deploy older than/);
    assert.doesNotMatch(history(rel), /nightly|pre-restore|pre-upgrade/);
    assert.equal(readFileSync(outsideDump, "utf8"), "leave me\n");
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(rel, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  }
});

test("nightlies follow KEEP_MIN and KEEP_DAYS while old pre-sha dumps stay inside the newest 10", () => {
  const dir = mkdtempSync(join(tmpdir(), "crok-retain-deploys-age-"));
  const rel = mkdtempSync(join(tmpdir(), "crok-retain-deploys-age-rel-"));
  try {
    for (let i = 0; i < 4; i++) {
      writeDump(dir, `crok-2020010${i + 1}-000000-nightly.dump`, `n${i}\n`, {
        mtime: `2020-01-0${i + 1} 00:00:00`,
      });
    }
    const keptDeploy = [];
    for (let i = 0; i < 5; i++) {
      const ch = String(i + 1);
      const name = `crok-2020011${i}-120000-pre-${gitSha(ch)}.dump`;
      writeDump(dir, name, `d${ch}\n`, { mtime: `2020-02-0${i + 1} 12:00:00` });
      keptDeploy.push(name);
    }
    const result = prune(dir, rel, "CROK_BACKUP_KEEP_MIN=2\nCROK_BACKUP_KEEP_DAYS=14\nCROK_BACKUP_KEEP_DEPLOYS=3");
    assertOk(result, "age and deploy policies");
    assert.deepEqual(
      dumpNames(dir).filter((name) => name.includes("nightly")),
      ["crok-20200103-000000-nightly.dump", "crok-20200104-000000-nightly.dump"],
    );
    for (const name of keptDeploy) {
      assert.equal(existsSync(join(dir, name)), true, name);
      assert.equal(existsSync(join(dir, `${name}.sha256`)), true, name);
    }
    assert.match(history(rel), /older than 14 days/);
    assert.doesNotMatch(history(rel), /beyond newest 3 deploy groups|pre-deploy older than/);
    assert.doesNotMatch(history(rel), /crok-20200114-120000|crok-20200113-120000|crok-20200112-120000/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(rel, { recursive: true, force: true });
  }
});

test("unset, empty, and 0 KEEP_DEPLOYS leave the age gate in place", () => {
  function seed() {
    const dir = mkdtempSync(join(tmpdir(), "crok-retain-deploys-off-"));
    const rel = mkdtempSync(join(tmpdir(), "crok-retain-deploys-off-rel-"));
    for (let i = 0; i < 4; i++) {
      writeDump(dir, `crok-2026110${i + 1}-120000-pre-${gitSha(String(i + 1))}.dump`, `d${i}\n`, {
        mtime: `2026-11-0${i + 1} 12:00:00`,
      });
    }
    return { dir, rel };
  }
  const cases = [
    ["", "unset"],
    ["CROK_BACKUP_KEEP_DEPLOYS=0", "zero"],
    ["CROK_BACKUP_KEEP_DEPLOYS=", "empty"],
    ["CROK_BACKUP_KEEP_DEPLOYS=00", "double zero"],
  ];
  for (const [line, label] of cases) {
    const box = seed();
    try {
      const result = prune(box.dir, box.rel, `CROK_BACKUP_KEEP_MIN=1\nCROK_BACKUP_KEEP_DAYS=14\n${line}`);
      assertOk(result, label);
      assert.equal(dumpNames(box.dir).length, 4, label);
      assert.doesNotMatch(history(box.rel), /removed/);
    } finally {
      rmSync(box.dir, { recursive: true, force: true });
      rmSync(box.rel, { recursive: true, force: true });
    }
  }
  const badDir = mkdtempSync(join(tmpdir(), "crok-retain-deploys-bad-"));
  const badRel = mkdtempSync(join(tmpdir(), "crok-retain-deploys-bad-rel-"));
  try {
    writeDump(badDir, `crok-20261101-120000-pre-${gitSha("a")}.dump`, "a\n", { mtime: "2026-11-01 12:00:00" });
    writeDump(badDir, `crok-20261102-120000-pre-${gitSha("b")}.dump`, "b\n", { mtime: "2026-11-02 12:00:00" });
    for (const value of ["nope", "-1", "1.5"]) {
      const bad = prune(badDir, badRel, `CROK_BACKUP_KEEP_MIN=1\nCROK_BACKUP_KEEP_DAYS=0\nCROK_BACKUP_KEEP_DEPLOYS=${value}`);
      assert.notEqual(bad.status, 0, value);
      assert.match(bad.stderr, /CROK_BACKUP_KEEP_DEPLOYS must be a whole number or empty/);
      assert.equal(dumpNames(badDir).length, 2, value);
    }
    assert.doesNotMatch(history(badRel), /removed/);
  } finally {
    rmSync(badDir, { recursive: true, force: true });
    rmSync(badRel, { recursive: true, force: true });
  }
});

test("deploy retention pins the running package, the previous package, and the rollback dump", () => {
  const dir = mkdtempSync(join(tmpdir(), "crok-retain-deploys-pin-"));
  const rel = mkdtempSync(join(tmpdir(), "crok-retain-deploys-pin-rel-"));
  const outside = mkdtempSync(join(tmpdir(), "crok-retain-deploys-pin-out-"));
  try {
    const current = gitSha("a");
    const previous = gitSha("b");
    const rolled = gitSha("c");
    const verified = gitSha("d");
    const newest = gitSha("e");
    const extra = gitSha("f");
    const newestDump = `crok-20261106-180000-pre-${newest}.dump`;
    const extraDump = `crok-20261105-170000-pre-${extra}.dump`;
    const rolledDump = writeDump(dir, `crok-20261104-160000-pre-${rolled}.dump`, "roll\n", { mtime: "2026-11-04 16:00:00" });
    const prevDump = `crok-20261103-150000-pre-${previous}.dump`;
    const currentDump = `crok-20261102-140000-pre-${current}.dump`;
    const verifiedDump = `crok-20261101-130000-pre-update-0.1.0_20261101130000_g${verified.slice(0, 7)}.dump`;
    writeDump(dir, newestDump, "new\n", { mtime: "2026-11-06 18:00:00" });
    writeDump(dir, extraDump, "extra\n", { mtime: "2026-11-05 17:00:00" });
    writeDump(dir, prevDump, "prev\n", { mtime: "2026-11-03 15:00:00" });
    writeDump(dir, currentDump, "cur\n", { mtime: "2026-11-02 14:00:00" });
    writeDump(dir, verifiedDump, "ver\n", { mtime: "2026-11-01 13:00:00" });
    writeDump(dir, "crok-20261106-090000-nightly.dump", "n1\n", { mtime: "2026-11-06 09:00:00" });
    writeDump(dir, "crok-20261105-080000-nightly.dump", "n0\n", { mtime: "2026-11-05 08:00:00" });
    const shaFile = join(rel, "SHA");
    writeFileSync(shaFile, `${current}\n`);
    writeFileSync(
      join(rel, "last"),
      `PREV_DEB=\nPRE_BACKUP=${rolledDump}\nFROM=0.1.0~20261103150000+g${previous.slice(0, 7)}\nTO=0.1.0~20261106180000+g${newest.slice(0, 7)}\n`,
    );
    const outsideDump = outsideFile(outside);
    const result = prune(
      dir,
      rel,
      `CROK_BACKUP_KEEP_MIN=1\nCROK_BACKUP_KEEP_DAYS=0\nCROK_BACKUP_KEEP_DEPLOYS=1\nCROK_PACKAGE_SHA_FILE=${shQuote(shaFile)}`,
    );
    assertOk(result, "pins");
    for (const name of [newestDump, prevDump, currentDump, verifiedDump, "crok-20261106-090000-nightly.dump"]) {
      assert.equal(existsSync(join(dir, name)), true, name);
      assert.equal(existsSync(join(dir, `${name}.sha256`)), true, `${name}.sha256`);
    }
    assert.equal(existsSync(rolledDump), true);
    assert.equal(existsSync(`${rolledDump}.sha256`), true);
    assert.equal(existsSync(join(dir, extraDump)), true);
    assert.equal(existsSync(join(dir, `${extraDump}.sha256`)), true);
    assert.equal(existsSync(join(dir, "crok-20261105-080000-nightly.dump")), false);
    assert.doesNotMatch(history(rel), /beyond newest 1 deploy groups|pre-deploy older than/);
    assert.match(history(rel), /beyond newest 1$/m);
    assert.equal(readFileSync(outsideDump, "utf8"), "leave me\n");
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(rel, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  }
});

test("pre-deploy retention dry-run and a restore lock delete nothing", () => {
  const dir = mkdtempSync(join(tmpdir(), "crok-retain-deploys-dry-"));
  const rel = mkdtempSync(join(tmpdir(), "crok-retain-deploys-dry-rel-"));
  try {
    const names = [];
    for (let i = 0; i < 12; i++) {
      const ch = "0123456789ab"[i];
      const name = `crok-20200101-${String(i).padStart(6, "0")}-pre-${gitSha(ch)}.dump`;
      writeDump(dir, name, `d${ch}\n`, { mtime: `${10 + i} days ago` });
      names.push(name);
    }
    const dry = dash(`
      set -eu
      CROK_BACKUP_LIB=1
      CROK_BACKUP_KEEP_MIN=10
      CROK_BACKUP_KEEP_DAYS=14
      CROK_BACKUP_KEEP_DEPLOYS=1
      . ${shQuote(backupSh)}
      DIR=${shQuote(dir)}
      CROK_RELEASES_DIR=${shQuote(rel)}
      do_prune --dry-run
    `);
    assertOk(dry, "pre-deploy dry-run");
    assert.equal(dumpNames(dir).length, 12);
    assert.equal(existsSync(join(dir, `${names[11]}.sha256`)), true);
    assert.match(dry.stderr, new RegExp(`dry-run would remove ${names[10]}`));
    assert.match(dry.stderr, new RegExp(`dry-run would remove ${names[11]}`));
    assert.match(dry.stderr, /pre-deploy older than 7 days past newest 10/);
    assert.doesNotMatch(dry.stderr, /beyond newest 1 deploy groups/);
    assert.doesNotMatch(history(rel), /removed|would remove/);

    const lock = join(rel, "restore.lock");
    writeFileSync(lock, "99\n");
    const locked = dash(`
      set -eu
      CROK_BACKUP_LIB=1
      CROK_BACKUP_KEEP_MIN=1
      CROK_BACKUP_KEEP_DAYS=0
      CROK_BACKUP_KEEP_DEPLOYS=1
      CROK_UPDATE_RESTORE_LOCK=${shQuote(lock)}
      . ${shQuote(backupSh)}
      DIR=${shQuote(dir)}
      CROK_RELEASES_DIR=${shQuote(rel)}
      do_prune
    `);
    assertOk(locked, "pre-deploy lock");
    assert.equal(dumpNames(dir).length, 12);
    assert.match(locked.stderr, /prune skipped: restore lock .+ exists/);
    assert.doesNotMatch(history(rel), /removed/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(rel, { recursive: true, force: true });
  }
});

test("a verified helper pre-sha backup prunes pre-deploy dumps past the age and count", () => {
  const dir = mkdtempSync(join(tmpdir(), "crok-retain-deploys-run-"));
  const rel = mkdtempSync(join(tmpdir(), "crok-retain-deploys-run-rel-"));
  const bin = mkdtempSync(join(tmpdir(), "crok-retain-deploys-bin-"));
  try {
    const aged = [];
    for (let i = 0; i < 11; i++) {
      const ch = "0123456789a"[i];
      const name = `crok-20200101-${String(i).padStart(6, "0")}-pre-${gitSha(ch)}.dump`;
      writeDump(dir, name, `old${ch}\n`, { mtime: `${30 + i} days ago` });
      aged.push(name);
    }
    writeDump(dir, "crok-20261101-080000-nightly.dump", "night\n", { mtime: "1 hour ago" });
    writeFileSync(join(bin, "pg_dump"), "#!/bin/sh\nprintf 'PGDMP-fake\\n'\nexit 0\n");
    writeFileSync(join(bin, "pg_restore"), "#!/bin/sh\nexit 0\n");
    chmodSync(join(bin, "pg_dump"), 0o755);
    chmodSync(join(bin, "pg_restore"), 0o755);
    const sha = gitSha("b");
    const ok = dash(`
      set -eu
      CROK_BACKUP_LIB=1
      CROK_BACKUP_SKIP_PREFLIGHT=1
      CROK_BACKUP_KEEP_MIN=10
      CROK_BACKUP_KEEP_DAYS=14
      CROK_BACKUP_KEEP_DEPLOYS=1
      . ${shQuote(backupSh)}
      pgu() { "$@"; }
      remote=0
      PORT=5432
      BIN=${shQuote(bin)}
      DIR=${shQuote(dir)}
      CROK_RELEASES_DIR=${shQuote(rel)}
      do_backup --label pre-${sha}
    `);
    assertOk(ok, "verified pre-sha then prune");
    assert.equal(existsSync(join(dir, aged[9])), false);
    assert.equal(existsSync(join(dir, `${aged[9]}.sha256`)), false);
    assert.equal(existsSync(join(dir, aged[10])), false);
    assert.equal(existsSync(join(dir, `${aged[10]}.sha256`)), false);
    assert.equal(existsSync(join(dir, aged[0])), true);
    assert.equal(existsSync(join(dir, "crok-20261101-080000-nightly.dump")), true);
    const left = dumpNames(dir);
    assert.equal(left.length, 11);
    assert.ok(left.some((name) => name.includes(`pre-${sha}`)));
    assert.match(history(rel), /pre-deploy older than 7 days past newest 10/);
    assert.doesNotMatch(history(rel), /beyond newest 1 deploy groups/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(rel, { recursive: true, force: true });
    rmSync(bin, { recursive: true, force: true });
  }
});

function preShaName(n) {
  const sha = n.toString(16).padStart(40, "0");
  return `crok-20260115-${String(n).padStart(6, "0")}-pre-${sha}.dump`;
}

function writePre(dir, n, mtime) {
  const name = preShaName(n);
  writeDump(dir, name, `p${n}\n`, { mtime });
  return name;
}

test("six pre-deploy dumps from the same day all stay", () => {
  const dir = mkdtempSync(join(tmpdir(), "crok-retain-pre-sameday-"));
  const rel = mkdtempSync(join(tmpdir(), "crok-retain-pre-sameday-rel-"));
  try {
    const names = [];
    for (let i = 0; i < 6; i++) names.push(writePre(dir, i, `${(i + 1) * 10} minutes ago`));
    const result = prune(dir, rel, "CROK_BACKUP_KEEP_MIN=10\nCROK_BACKUP_KEEP_DAYS=14\nCROK_BACKUP_KEEP_DEPLOYS=5");
    assertOk(result, "same day");
    assert.deepEqual(dumpNames(dir), [...names].sort());
    for (const name of names) assert.equal(existsSync(join(dir, `${name}.sha256`)), true, name);
    assert.doesNotMatch(history(rel), /removed/);
    assert.doesNotMatch(result.stderr, /removed|would remove/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(rel, { recursive: true, force: true });
  }
});

test("fifteen pre-deploy dumps younger than 7 days all stay", () => {
  const dir = mkdtempSync(join(tmpdir(), "crok-retain-pre-young-"));
  const rel = mkdtempSync(join(tmpdir(), "crok-retain-pre-young-rel-"));
  try {
    const names = [];
    for (let i = 0; i < 15; i++) names.push(writePre(dir, i, `${i + 1} hours ago`));
    const result = prune(dir, rel, "CROK_BACKUP_KEEP_MIN=10\nCROK_BACKUP_KEEP_DAYS=14\nCROK_BACKUP_KEEP_DEPLOYS=5");
    assertOk(result, "fifteen young");
    assert.deepEqual(dumpNames(dir), [...names].sort());
    assert.doesNotMatch(history(rel), /removed/);
    assert.doesNotMatch(result.stderr, /pre-deploy older than/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(rel, { recursive: true, force: true });
  }
});

test("fifteen pre-deploy dumps older than 7 days keep the newest 10", () => {
  const dir = mkdtempSync(join(tmpdir(), "crok-retain-pre-old-"));
  const rel = mkdtempSync(join(tmpdir(), "crok-retain-pre-old-rel-"));
  try {
    const names = [];
    for (let i = 0; i < 15; i++) names.push(writePre(dir, i, `${8 + i} days ago`));
    const result = prune(dir, rel, "CROK_BACKUP_KEEP_MIN=10\nCROK_BACKUP_KEEP_DAYS=14\nCROK_BACKUP_KEEP_DEPLOYS=5");
    assertOk(result, "fifteen old");
    const kept = names.slice(0, 10);
    const dropped = names.slice(10);
    assert.deepEqual(dumpNames(dir), [...kept].sort());
    for (const name of kept) assert.equal(existsSync(join(dir, `${name}.sha256`)), true, name);
    for (const name of dropped) {
      assert.equal(existsSync(join(dir, name)), false, name);
      assert.equal(existsSync(join(dir, `${name}.sha256`)), false, name);
      assert.match(history(rel), new RegExp(`removed ${name} `));
      assert.match(result.stderr, new RegExp(`prune removed ${name} `));
    }
    assert.match(history(rel), /pre-deploy older than 7 days past newest 10/);
    assert.doesNotMatch(history(rel), /beyond newest 5 deploy groups/);
    assert.equal(existsSync(join(dir, names[0])), true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(rel, { recursive: true, force: true });
  }
});

test("mixed pre-deploy ages keep every young dump and the newest 10", () => {
  const dir = mkdtempSync(join(tmpdir(), "crok-retain-pre-mixed-"));
  const rel = mkdtempSync(join(tmpdir(), "crok-retain-pre-mixed-rel-"));
  try {
    const young = [];
    for (let i = 0; i < 12; i++) young.push(writePre(dir, i, `${i + 1} hours ago`));
    const old = [];
    for (let i = 0; i < 6; i++) old.push(writePre(dir, 20 + i, `${20 + i} days ago`));
    writeDump(dir, "crok-20200101-000000-nightly.dump", "night\n", { mtime: "1 hour ago" });
    writeDump(dir, "crok-20200101-000001-pre-restore.dump", "safe\n", { mtime: "40 days ago" });
    const result = prune(dir, rel, "CROK_BACKUP_KEEP_MIN=10\nCROK_BACKUP_KEEP_DAYS=14\nCROK_BACKUP_KEEP_DEPLOYS=5");
    assertOk(result, "mixed ages");
    for (const name of young) assert.equal(existsSync(join(dir, name)), true, name);
    for (const name of old) {
      assert.equal(existsSync(join(dir, name)), false, name);
      assert.match(history(rel), new RegExp(`removed ${name} `));
    }
    assert.equal(existsSync(join(dir, "crok-20200101-000000-nightly.dump")), true);
    assert.equal(existsSync(join(dir, "crok-20200101-000001-pre-restore.dump")), true);
    assert.equal(dumpNames(dir).length, 14);
    assert.match(history(rel), /pre-deploy older than 7 days past newest 10/);
    assert.doesNotMatch(history(rel), /nightly|pre-restore/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(rel, { recursive: true, force: true });
  }
});

test("a single old pre-deploy dump stays", () => {
  const dir = mkdtempSync(join(tmpdir(), "crok-retain-pre-one-"));
  const rel = mkdtempSync(join(tmpdir(), "crok-retain-pre-one-rel-"));
  try {
    const name = writePre(dir, 1, "40 days ago");
    const result = prune(dir, rel, "CROK_BACKUP_KEEP_MIN=1\nCROK_BACKUP_KEEP_DAYS=0\nCROK_BACKUP_KEEP_DEPLOYS=1");
    assertOk(result, "single old");
    assert.deepEqual(dumpNames(dir), [name]);
    assert.equal(existsSync(join(dir, `${name}.sha256`)), true);
    assert.doesNotMatch(history(rel), /removed/);
    assert.doesNotMatch(result.stderr, /removed|would remove/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(rel, { recursive: true, force: true });
  }
});

test("pre-deploy prune ignores other backup kinds, unparsed names, and symlinks", () => {
  const dir = mkdtempSync(join(tmpdir(), "crok-retain-pre-other-"));
  const rel = mkdtempSync(join(tmpdir(), "crok-retain-pre-other-rel-"));
  const outside = mkdtempSync(join(tmpdir(), "crok-retain-pre-other-out-"));
  try {
    const names = [];
    for (let i = 0; i < 12; i++) names.push(writePre(dir, i, `${10 + i} days ago`));
    const nightly = "crok-20200101-000000-nightly.dump";
    const restore = "crok-20200101-000001-pre-restore.dump";
    const upgrade = "crok-20200101-000002-pre-upgrade-0.1.0.dump";
    const update = "crok-20200101-000003-pre-update-0.1.0.dump";
    const words = "crok-20200101-000004-pre-notasha.dump";
    const shortSha = "crok-20200101-000005-pre-abc123.dump";
    writeDump(dir, nightly, "night\n", { mtime: "40 days ago" });
    writeDump(dir, restore, "safe\n", { mtime: "40 days ago" });
    writeDump(dir, upgrade, "up\n", { mtime: "40 days ago" });
    writeDump(dir, update, "upd\n", { mtime: "40 days ago" });
    writeDump(dir, words, "nope\n", { mtime: "40 days ago" });
    writeDump(dir, shortSha, "short\n", { mtime: "40 days ago" });
    writeFileSync(join(dir, "notes.txt"), "leave\n");
    const outsideDump = outsideFile(outside);
    const linkName = `crok-20200102-120000-pre-${"c".repeat(40)}.dump`;
    symlinkSync(outsideDump, join(dir, linkName));
    const result = prune(dir, rel, "CROK_BACKUP_KEEP_MIN=40\nCROK_BACKUP_KEEP_DAYS=14\nCROK_BACKUP_KEEP_DEPLOYS=0");
    assertOk(result, "other kinds");
    for (const name of names.slice(0, 10)) assert.equal(existsSync(join(dir, name)), true, name);
    for (const name of names.slice(10)) assert.equal(existsSync(join(dir, name)), false, name);
    for (const name of [nightly, restore, upgrade, update, words, shortSha]) {
      assert.equal(existsSync(join(dir, name)), true, name);
      assert.equal(existsSync(join(dir, `${name}.sha256`)), true, name);
      assert.doesNotMatch(history(rel), new RegExp(name.replace(/[.]/g, "\\.")));
    }
    assert.equal(readFileSync(join(dir, "notes.txt"), "utf8"), "leave\n");
    assert.equal(lstatSync(join(dir, linkName)).isSymbolicLink(), true);
    assert.equal(readFileSync(outsideDump, "utf8"), "leave me\n");
    assert.match(history(rel), /pre-deploy older than 7 days past newest 10/);
    assert.doesNotMatch(result.stderr, /nightly|pre-restore|pre-upgrade|pre-update|notasha|abc123|notes/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(rel, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  }
});

test("pre-deploy age and count follow the env settings", () => {
  const youngDir = mkdtempSync(join(tmpdir(), "crok-retain-pre-env-young-"));
  const youngRel = mkdtempSync(join(tmpdir(), "crok-retain-pre-env-young-rel-"));
  const oldDir = mkdtempSync(join(tmpdir(), "crok-retain-pre-env-old-"));
  const oldRel = mkdtempSync(join(tmpdir(), "crok-retain-pre-env-old-rel-"));
  try {
    const young = [];
    for (let i = 0; i < 6; i++) young.push(writePre(youngDir, i, "1 day ago"));
    const youngResult = prune(
      youngDir,
      youngRel,
      "CROK_BACKUP_KEEP_MIN=1\nCROK_BACKUP_KEEP_DAYS=0\nCROK_BACKUP_KEEP_PRE_MIN=3\nCROK_BACKUP_KEEP_PRE_DAYS=2",
    );
    assertOk(youngResult, "custom age keeps a young pile");
    assert.equal(dumpNames(youngDir).length, 6);

    const old = [];
    for (let i = 0; i < 6; i++) old.push(writePre(oldDir, i, `${9 + i} days ago`));
    const oldResult = prune(
      oldDir,
      oldRel,
      "CROK_BACKUP_KEEP_MIN=1\nCROK_BACKUP_KEEP_DAYS=0\nCROK_BACKUP_KEEP_PRE_MIN=3\nCROK_BACKUP_KEEP_PRE_DAYS=2",
    );
    assertOk(oldResult, "custom count");
    assert.deepEqual(dumpNames(oldDir), old.slice(0, 3).sort());
    assert.match(history(oldRel), /pre-deploy older than 2 days past newest 3/);
    for (const name of old.slice(3)) assert.equal(existsSync(join(oldDir, name)), false, name);
  } finally {
    rmSync(youngDir, { recursive: true, force: true });
    rmSync(youngRel, { recursive: true, force: true });
    rmSync(oldDir, { recursive: true, force: true });
    rmSync(oldRel, { recursive: true, force: true });
  }
});

test("bad pre-deploy retention settings delete nothing", () => {
  const dir = mkdtempSync(join(tmpdir(), "crok-retain-pre-bad-"));
  const rel = mkdtempSync(join(tmpdir(), "crok-retain-pre-bad-rel-"));
  try {
    writePre(dir, 1, "40 days ago");
    writePre(dir, 2, "41 days ago");
    for (const line of [
      "CROK_BACKUP_KEEP_PRE_MIN=0",
      "CROK_BACKUP_KEEP_PRE_MIN=",
      "CROK_BACKUP_KEEP_PRE_MIN=nope",
      "CROK_BACKUP_KEEP_PRE_MIN=-1",
      "CROK_BACKUP_KEEP_PRE_MIN=1.5",
      "CROK_BACKUP_KEEP_PRE_DAYS=nope",
      "CROK_BACKUP_KEEP_PRE_DAYS=-1",
      "CROK_BACKUP_KEEP_PRE_DAYS=1.5",
    ]) {
      const bad = prune(dir, rel, `CROK_BACKUP_KEEP_MIN=10\nCROK_BACKUP_KEEP_DAYS=14\n${line}`);
      assert.notEqual(bad.status, 0, line);
      assert.match(bad.stderr, /CROK_BACKUP_KEEP_PRE_(MIN|DAYS) must be a whole number/);
      assert.equal(dumpNames(dir).length, 2, line);
    }
    assert.doesNotMatch(history(rel), /removed/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(rel, { recursive: true, force: true });
  }
});
