import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pg from "pg";
import { PGlite } from "@electric-sql/pglite";
import {
  appendLog,
  deployId,
  environmentName,
  instantIso,
  parseBuildInfo,
  resolveStarter,
  sanitizeActor,
  shouldSkipNote,
  stepInstant,
  stepName,
  stepStatus,
  utcTimestamp,
} from "./deploy-record-core.mjs";
import { acceptedBuildRef } from "./write-build-info.mjs";

const root = join(import.meta.dirname, "..");
const read = (path) => readFileSync(join(root, path), "utf8");

describe("deploy record decisions", () => {
  it("names production and staging without trusting a free-form string", () => {
    assert.equal(environmentName("Production", "crok-staging"), "production");
    assert.equal(environmentName("", "crok-staging"), "staging");
    assert.equal(environmentName("", "crok-app"), "production");
    assert.equal(environmentName("weird host!", "ignored"), "weirdhost");
  });
  it("trusts the signed package on the gate path and the sudo user on a manual update", () => {
    assert.deepEqual(
      resolveStarter({ via: "gate", sudoUser: "crokdeploy", builtBy: "example-owner" }),
      {
        startedBy: "example-owner",
        source: "github",
      },
    );
    assert.deepEqual(resolveStarter({ via: "manual", sudoUser: "owner", builtBy: "example-owner" }), {
      startedBy: "owner",
      source: "manual",
    });
    assert.equal(sanitizeActor("owner; rm -rf /"), "ownerrm-rf");
  });
  it("accepts a Forgejo or GitHub workflow link and drops anything else", () => {
    assert.equal(
      acceptedBuildRef("https://github.com/passive-aggressive-solutions/crok/actions/runs/1"),
      "https://github.com/passive-aggressive-solutions/crok/actions/runs/1",
    );
    assert.equal(
      acceptedBuildRef("https://192.0.2.27" + "/crok/CROK/actions/runs/9"),
      "https://192.0.2.27" + "/crok/CROK/actions/runs/9",
    );
    assert.equal(
      acceptedBuildRef("https://git.example.com/crok/CROK/commit/abc"),
      "https://git.example.com/crok/CROK/commit/abc",
    );
    assert.equal(acceptedBuildRef("https://192.0.2.27" + "/passive-aggressive-solutions/crok/commit/abc"), "");
    assert.equal(acceptedBuildRef("https://example.com/crok/CROK/commit/abc"), "");
    assert.equal(acceptedBuildRef("https://user:pw@git.example.com/crok/CROK/commit/abc"), "");
    assert.equal(acceptedBuildRef(""), "");
  });
  it("parses build info and drops a commit that is not a sha", () => {
    const info = parseBuildInfo(
      JSON.stringify({
        sha: "abc1234abc1234abc1234abc1234abc1234abc12",
        builtBy: "example-owner",
        ref: "https://github.com/passive-aggressive-solutions/crok/actions/runs/1",
        commits: [
          { sha: "nope", subject: "x" },
          {
            sha: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
            subject: "ship it",
            at: "2026-10-20T00:00:00Z",
            author: "A",
          },
        ],
      }),
    );
    assert.equal(info.shortSha, "abc1234");
    assert.equal(info.commits.length, 1);
    assert.equal(info.commits[0].at, "2026-10-20T00:00:00.000+00:00");
    assert.equal(info.ref.includes("actions/runs/1"), true);
    assert.equal(parseBuildInfo("not json").sha, "");
  });
  it("writes UTC with an explicit offset and reads a zone-less value as UTC", () => {
    assert.equal(utcTimestamp("2026-10-22T16:24:00.123Z"), "2026-10-22T16:24:00.123+00:00");
    assert.equal(utcTimestamp("2026-10-22T12:24:00-04:00"), "2026-10-22T16:24:00.000+00:00");
    assert.equal(utcTimestamp("2026-10-22 16:24:00.123456+00"), "2026-10-22T16:24:00.123+00:00");
    assert.equal(utcTimestamp("2026-10-22 12:24:00.123456-04"), "2026-10-22T16:24:00.123+00:00");
    assert.equal(utcTimestamp("2026-10-22T16:24:00"), "2026-10-22T16:24:00.000+00:00");
    assert.equal(utcTimestamp("2026-10-22 16:24:00"), "2026-10-22T16:24:00.000+00:00");
    assert.equal(utcTimestamp(""), "");
    assert.equal(utcTimestamp("not a time"), "");
    assert.equal(instantIso("2026-10-22 16:24:00"), "2026-10-22T16:24:00.000Z");
    assert.equal(instantIso(new Date("2026-10-22T16:24:00.000Z")), "2026-10-22T16:24:00.000Z");
    assert.equal(instantIso(null), null);
    const info = parseBuildInfo(
      JSON.stringify({
        sha: "abc1234abc1234abc1234abc1234abc1234abc12",
        buildTime: "2026-10-22T16:24:00",
      }),
    );
    assert.equal(info.buildTime, "2026-10-22T16:24:00.000+00:00");
  });
  it("does not let an Eastern clock shift a zone-less timestamp", () => {
    const script = `
      import { instantIso } from ${JSON.stringify(join(import.meta.dirname, "deploy-record-core.mjs"))};
      const shifted = new Date("2026-10-22T16:24:00").toISOString();
      if (shifted === "2026-10-22T16:24:00.000Z") {
        console.error("expected America/New_York to shift Date.parse");
        process.exit(2);
      }
      const out = instantIso("2026-10-22T16:24:00");
      if (out !== "2026-10-22T16:24:00.000Z") {
        console.error(out);
        process.exit(1);
      }
    `;
    const res = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
      env: { ...process.env, TZ: "America/New_York" },
      encoding: "utf8",
    });
    assert.equal(res.status, 0, res.stderr || res.stdout);
  });
  it("stores a zone-less literal four hours ahead when the session is Eastern, and the writer does not", async () => {
    const db = new PGlite();
    await db.exec("set time zone 'America/New_York'");
    const bare = "2026-10-22T16:24:00.000";
    const shifted = await db.query("select $1::timestamptz as t", [bare]);
    const fixed = await db.query("select $1::timestamptz as t", [utcTimestamp(bare)]);
    const withZ = await db.query("select $1::timestamptz as t", ["2026-10-22T16:24:00.000Z"]);
    const fromNow = await db.query("select now() as t");
    assert.equal(shifted.rows[0].t.toISOString(), "2026-10-22T20:24:00.000Z");
    assert.equal(fixed.rows[0].t.toISOString(), "2026-10-22T16:24:00.000Z");
    assert.equal(withZ.rows[0].t.toISOString(), "2026-10-22T16:24:00.000Z");
    assert.equal(instantIso(shifted.rows[0].t), "2026-10-22T20:24:00.000Z");
    assert.ok(Math.abs(fromNow.rows[0].t.getTime() - Date.now()) < 5_000);
    await db.close();
  });
  it("refuses to note a package with no sha, or one already being recorded", () => {
    assert.equal(shouldSkipNote(false, ""), true);
    assert.equal(shouldSkipNote(true, "abc1234abc1234abc1234abc1234abc1234abc12"), true);
    assert.equal(shouldSkipNote(false, "abc1234abc1234abc1234abc1234abc1234abc12"), false);
  });
  it("caps the log and only accepts a numeric id and a step name", () => {
    assert.equal(appendLog("abc", "def").length, 6);
    assert.equal(appendLog("x".repeat(200_000), "y").endsWith("y"), true);
    assert.equal(appendLog("x".repeat(200_000), "y").length, 200_000);
    assert.equal(deployId("12"), "12");
    assert.equal(deployId("skip"), "");
    assert.equal(deployId("0"), "");
    assert.equal(stepName("health"), "health");
    assert.equal(stepName("Health;"), "");
    assert.equal(stepStatus("start"), "running");
    assert.equal(stepStatus("Start"), "running");
    assert.equal(stepStatus("ok"), "ok");
    assert.equal(stepStatus("failed"), "failed");
    assert.equal(stepStatus("running"), "running");
    assert.equal(stepStatus("pending"), "");
    const statuses = [...read("packaging/lib/update.sh").matchAll(/^\s*deploy_step\s+\S+\s+(\S+)/gm)].map(
      (match) => match[1],
    );
    assert.deepEqual([...new Set(statuses)].sort(), ["failed", "ok", "start"]);
    for (const status of statuses) {
      assert.equal(stepStatus(status), status === "start" ? "running" : status, status);
    }
  });
});

describe("steps recorded after the fact keep their real times", () => {
  const now = Date.parse("2026-12-14T21:00:00Z");
  it("reads a start or end time as UTC and refuses a blank, a bad value, or the future", () => {
    assert.equal(stepInstant("2026-12-14T20:40:00.123Z", now), "2026-12-14T20:40:00.123+00:00");
    assert.equal(stepInstant("2026-12-14 20:40:00", now), "2026-12-14T20:40:00.000+00:00");
    assert.equal(stepInstant("", now), "");
    assert.equal(stepInstant("%3N", now), "");
    assert.equal(stepInstant("2026-12-14T21:05:00Z", now), "");
  });
  it("update.sh times the dump and the migration and passes the times to the recorder", () => {
    const update = readFileSync(new URL("../packaging/lib/update.sh", import.meta.url), "utf8");
    assert.match(update, /DUMP_FROM=\$\(deploy_now\)/);
    assert.match(update, /DUMP_TO=\$\(deploy_now\)/);
    assert.match(update, /--started-at "\$DEPLOY_STEP_FROM"/);
    assert.match(update, /--finished-at "\$DEPLOY_STEP_TO"/);
    assert.match(update, /DEPLOY_STEP_FROM=\$DUMP_FROM; DEPLOY_STEP_TO=\$DUMP_TO\n\s*deploy_step backup ok/);
    assert.match(update, /DEPLOY_STEP_FROM=\$MIGRATE_FROM; DEPLOY_STEP_TO=\$MIGRATE_TO\n\s*deploy_step migrate ok/);
  });
});

describe("deploy scripts record locally", () => {
  it("crok update and the package install call the recorder, and the SSH line stays the old gate command", () => {
    const update = read("packaging/lib/update.sh");
    assert.match(update, /deploy-record\.mjs/);
    assert.match(update, /deploy_step migrate/);
    assert.match(update, /deploy_step install/);
    assert.match(update, /deploy_step restart/);
    assert.match(update, /deploy_step health/);
    assert.match(read("packaging/debian/postinst"), /deploy-record\.mjs note/);
    assert.match(read("packaging/build-deb.sh"), /write-build-info\.mjs/);
    assert.match(read("packaging/build-deb.sh"), /deploy-record\.mjs,deploy-record-core\.mjs/);
    assert.match(read("packaging/build-deb.sh"), /build-info\.json/);
    const ssh = read(".github/workflows/ssh-deploy.sh");
    assert.match(ssh, /deploy \$sha \$sig/);
    assert.doesNotMatch(ssh, /deploy \$sha \$sig \$/);
    const gate = read("packaging/lib/deploy-gate.sh");
    assert.match(gate, /\^deploy \[0-9a-f\]\{64\} \[A-Za-z0-9\+\/=\]\+\$/);
    assert.match(read(".github/workflows/deploy-self-host.yml"), /CROK_BUILD_ACTOR/);
    const recorder = read("scripts/deploy-record.mjs");
    assert.match(recorder, /utcTimestamp\(/);
    assert.match(recorder, /set_config\('TimeZone', 'UTC', false\)/);
    assert.doesNotMatch(recorder, /createServer|listen\(/);
    assert.match(update, /2>>"\$REL\/record\.err"/);
  });
});

const linux = process.platform === "linux" && process.arch === "x64";

function shQuote(value) {
  return `'${String(value).replaceAll("'", "'\\''")}'`;
}

function recordFns() {
  const update = read("packaging/lib/update.sh");
  const start = update.indexOf("deploy_record()");
  const end = update.indexOf("# App healthy");
  assert.ok(start > 0 && end > start, "deploy record functions");
  return update.slice(start, end);
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

describe("a full deploy run", { skip: !linux }, () => {
  it("writes nothing to record.err", { timeout: 120_000 }, async () => {
    const { default: EmbeddedPostgres } = await import("embedded-postgres");
    const dir = mkdtempSync(join(tmpdir(), "crok-deploy-record-"));
    const port = await freePort();
    const ep = new EmbeddedPostgres({
      databaseDir: join(dir, "data"),
      port,
      user: "postgres",
      password: "password",
      persistent: false,
      initdbFlags: ["--locale=C", "--encoding=UTF8"],
      onLog: () => {},
      onError: () => {},
    });
    const url = `postgresql://postgres:password@127.0.0.1:${port}/postgres?sslmode=disable`;
    const rel = join(dir, "releases");
    const info = join(dir, "build-info.json");
    writeFileSync(
      info,
      JSON.stringify({
        sha: "39679b65548c4f037ef60865165a9e7b84e2e73a",
        version: "1.2.3",
        builtBy: "example-owner",
        buildTime: "2026-10-24T15:22:52Z",
        commits: [],
      }),
    );
    const savedLocale = {};
    for (const key of Object.keys(process.env)) {
      if (key === "LANG" || key === "LANGUAGE" || key.startsWith("LC_")) {
        savedLocale[key] = process.env[key];
        if (key !== "LANG" && key !== "LC_ALL") delete process.env[key];
      }
    }
    const previousLang = process.env.LANG;
    const previousLc = process.env.LC_ALL;
    process.env.LANG = "C";
    process.env.LC_ALL = "C";
    const errFile = () => {
      try {
        return readFileSync(join(rel, "record.err"), "utf8");
      } catch {
        return "";
      }
    };
    const run = (body, extra = {}) => {
      const script = [
        "set -eu",
        `REL=${shQuote(rel)}`,
        `export CROK_DEPLOY_RECORD=${shQuote(join(root, "scripts/deploy-record.mjs"))}`,
        `export CROK_NODE_BIN=${shQuote(process.execPath)}`,
        `export DATABASE_URL=${shQuote(url)}`,
        "export CROK_DEPLOY_ENV=staging",
        `BUILD_INFO_FILE=${shQuote(info)}`,
        "new=1.2.3",
        "SUDO_USER=doug",
        "deb=/tmp/crok-not-incoming.deb",
        "PRE_BACKUP=/var/lib/crok/backups/pre-update",
        "cur=0.9.0",
        "DEPLOY_ID=${DEPLOY_ID:-}",
        recordFns(),
        body,
        "printf '%s\\n' \"$DEPLOY_ID\"",
      ].join("\n");
      return spawnSync("dash", ["-c", script], {
        encoding: "utf8",
        env: { ...process.env, ...extra, CROK_DB_CA: "" },
      });
    };
    try {
      await ep.initialise();
      await ep.start();
      const client = new pg.Client({ connectionString: url });
      await client.connect();
      await client.query(read("migrations/0101_deploys.sql"));
      const began = run(`
        deploy_start
        DEPLOY_STEP_FROM=2026-01-01T10:00:00.000Z; DEPLOY_STEP_TO=2026-01-01T10:00:30.500Z
        deploy_step backup ok "backup \${PRE_BACKUP:-none}; from \${cur:-none}"
        DEPLOY_STEP_FROM=""; DEPLOY_STEP_TO=""
        deploy_step migrate ok
        deploy_step install start
        deploy_step restart start
        deploy_step health start
      `);
      assert.equal(began.status, 0, began.stderr || began.stdout);
      const id = began.stdout.trim();
      assert.match(id, /^[1-9][0-9]*$/);
      assert.equal(errFile(), "");
      const running = await client.query(
        "select name, status from deploy_steps where deploy_id = $1 order by id",
        [id],
      );
      assert.deepEqual(
        running.rows.map((row) => `${row.name} ${row.status}`),
        ["backup ok", "migrate ok", "install running", "restart running", "health running"],
      );
      // The dump ran before the deploy row existed: it keeps its real start and end, not the time it was recorded.
      const dump = await client.query(
        "select started_at, finished_at from deploy_steps where deploy_id = $1 and name = 'backup'",
        [id],
      );
      assert.equal(new Date(dump.rows[0].started_at).toISOString(), "2026-01-01T10:00:00.000Z");
      assert.equal(new Date(dump.rows[0].finished_at).toISOString(), "2026-01-01T10:00:30.500Z");
      const migrate = await client.query(
        "select started_at, finished_at from deploy_steps where deploy_id = $1 and name = 'migrate'",
        [id],
      );
      assert.equal(
        new Date(migrate.rows[0].started_at).getTime() >= Date.parse("2026-06-01T00:00:00Z"),
        true,
      );
      const finished = run(
        `
        deploy_step install ok
        deploy_step restart ok
        deploy_step health ok
        deploy_finish ok
      `,
        { DEPLOY_ID: id },
      );
      assert.equal(finished.status, 0, finished.stderr || finished.stdout);
      assert.equal(errFile(), "");
      const done = await client.query(
        "select name, status from deploy_steps where deploy_id = $1 order by id",
        [id],
      );
      assert.deepEqual(
        done.rows.map((row) => `${row.name} ${row.status}`),
        ["backup ok", "migrate ok", "install ok", "restart ok", "health ok"],
      );
      const deploy = await client.query("select result from deploys where id = $1", [id]);
      assert.equal(deploy.rows[0].result, "ok");
      await client.end();
    } finally {
      if (previousLang === undefined) delete process.env.LANG;
      else process.env.LANG = previousLang;
      if (previousLc === undefined) delete process.env.LC_ALL;
      else process.env.LC_ALL = previousLc;
      for (const [key, value] of Object.entries(savedLocale)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      try {
        await ep.stop();
      } catch {
        /* cluster already stopped */
      }
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
