import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { CONFIG_VARS } from "./config-registry.mjs";
import {
  OFFICE_PUBLIC_DEFAULT,
  OFFICE_URL_NAME,
  classifyOfficeHealth,
  officeProbeUrls,
  officePublicOrigin,
  officeSessionReachable,
  probeOfficeHealth,
} from "./office-health.mjs";

const root = join(import.meta.dirname, "..");
const read = (path) => readFileSync(join(root, path), "utf8");

test("session is reachable on 401, 403, and 405, and down on 502, 503, 504, or no connection", () => {
  for (const code of [401, 403, 405, 200, 204, 302, 400, 404, 500]) {
    assert.equal(officeSessionReachable(code), true, String(code));
  }
  for (const code of [502, 503, 504, 0, null, undefined]) {
    assert.equal(officeSessionReachable(code), false, String(code));
  }

  const up = classifyOfficeHealth({ health: 200, session: 401 });
  assert.equal(up.ok, true);
  assert.match(up.detail, /the office container/);
  assert.match(up.detail, /healthcheck 200, session 401/);
  assert.equal(classifyOfficeHealth({ health: 200, session: 403 }).ok, true);
  assert.equal(classifyOfficeHealth({ health: 200, session: 405 }).ok, true);

  for (const session of [502, 503, 504, null]) {
    const down = classifyOfficeHealth({ health: 200, session });
    assert.equal(down.ok, false, String(session));
    assert.match(down.detail, /the office container/);
    assert.match(down.detail, /tank\/crok-cubby/);
    assert.match(down.detail, /node2/);
    assert.match(down.detail, session == null ? /session connection failed/ : new RegExp(`session returned ${session}`));
  }

  const healthDown = classifyOfficeHealth({ health: 502, session: 401 });
  assert.equal(healthDown.ok, false);
  assert.match(healthDown.detail, /healthcheck returned 502/);
  assert.match(healthDown.detail, /tank\/crok-cubby/);
  assert.equal(classifyOfficeHealth({ health: null, session: 403 }).ok, false);
  assert.match(classifyOfficeHealth({ health: null, session: null }).detail, /healthcheck connection failed/);
  assert.match(classifyOfficeHealth({ health: 404, session: 401 }).detail, /healthcheck returned 404/);
});

test("the office URL comes from the config registry and never keeps credentials", () => {
  assert.ok(CONFIG_VARS.some((row) => row.name === OFFICE_URL_NAME));
  assert.equal(OFFICE_PUBLIC_DEFAULT, "https://office.crok.us.com");
  assert.match(read("src/lib/office.ts"), /export const OFFICE_ORIGIN = "https:\/\/office\.crok\.us\.com"/);

  assert.equal(officePublicOrigin({}).origin, OFFICE_PUBLIC_DEFAULT);
  assert.equal(officePublicOrigin({ VITE_ONLYOFFICE_URL: "CHANGE_ME" }).origin, OFFICE_PUBLIC_DEFAULT);
  assert.equal(officePublicOrigin({ VITE_ONLYOFFICE_URL: "  https://office.example.test/docs/ " }).origin, "https://office.example.test");

  const planted = "planted-office-password";
  const bad = officePublicOrigin({ VITE_ONLYOFFICE_URL: `https://user:${planted}@office.example.test/crok` });
  assert.equal(bad.ok, false);
  assert.equal(bad.origin, "");
  assert.match(bad.detail, /the office container/);
  assert.match(bad.detail, /tank\/crok-cubby/);
  assert.doesNotMatch(bad.detail, new RegExp(planted));
  assert.doesNotMatch(bad.detail, /example\.test/);
  assert.doesNotMatch(bad.detail, /user:/);

  const junk = officePublicOrigin({ VITE_ONLYOFFICE_URL: "not a url" });
  assert.equal(junk.ok, false);
  assert.match(junk.detail, /tank\/crok-cubby/);
  assert.doesNotMatch(junk.detail, /not a url/);
});

test("the probe GETs healthcheck and /crok/session with no credentials", async () => {
  /** @type {{ url: string, init: RequestInit }[]} */
  const seen = [];
  const down = await probeOfficeHealth({ VITE_ONLYOFFICE_URL: "https://office.example.test" }, async (url, init) => {
    seen.push({ url, init: init ?? {} });
    if (url.endsWith("/healthcheck")) return { status: 200 };
    return { status: 502 };
  });
  assert.equal(down.ok, false);
  assert.match(down.detail, /Office signer on the office container is unreachable/);
  assert.match(down.detail, /session returned 502/);
  assert.match(down.detail, /tank\/crok-cubby/);
  assert.doesNotMatch(down.detail, /example\.test/);
  assert.deepEqual(officeProbeUrls("https://office.example.test"), {
    health: "https://office.example.test/healthcheck",
    session: "https://office.example.test/crok/session",
  });
  assert.deepEqual(seen.map((call) => call.url).sort(), [
    "https://office.example.test/crok/session",
    "https://office.example.test/healthcheck",
  ]);
  for (const call of seen) {
    assert.equal(call.init.method, "GET");
    assert.equal(call.init.credentials, "omit");
    assert.equal(call.init.redirect, "manual");
    const headers = /** @type {Record<string, string>} */ (call.init.headers ?? {});
    const names = Object.keys(headers).map((name) => name.toLowerCase());
    assert.equal(names.includes("authorization"), false);
    assert.equal(names.includes("cookie"), false);
  }

  const refused = await probeOfficeHealth({ VITE_ONLYOFFICE_URL: "https://office.example.test" }, async () => {
    throw new Error("connect ECONNREFUSED");
  });
  assert.equal(refused.ok, false);
  assert.match(refused.detail, /connection failed/);
  assert.match(refused.detail, /the office container/);
  assert.match(refused.detail, /tank\/crok-cubby/);

  const up = await probeOfficeHealth({ VITE_ONLYOFFICE_URL: "https://office.example.test" }, async (url) => {
    return { status: url.endsWith("/healthcheck") ? 200 : 405 };
  });
  assert.equal(up.ok, true);
  assert.match(up.detail, /session 405/);
});

test("doctor and Diagnostics fail the signer check; crok update only warns", () => {
  const doctor = read("scripts/crok-doctor.mjs");
  assert.match(doctor, /probeOfficeHealth/);
  assert.match(doctor, /!office\.ok \|\| !scan\.ok \|\| math\.fail \|\| appRole\.fail \? 1/);
  const update = read("packaging/lib/update.sh");
  const healthyStart = update.indexOf("healthy() {");
  const healthy = update.slice(healthyStart, update.indexOf("\n}", healthyStart));
  assert.match(healthy, /\/login/);
  assert.doesNotMatch(healthy, /office-health/);
  assert.doesNotMatch(healthy, /warn_office_signer/);
  const warnStart = update.indexOf("warn_office_signer() {");
  const warn = update.slice(warnStart, update.indexOf("\n}", warnStart));
  assert.match(warn, /office_health_script/);
  assert.match(warn, /deploy_step office failed/);
  assert.match(warn, /return 0/);
  assert.match(update, /office-health\.mjs/);
  const success = update.slice(update.indexOf('say "Health check'), update.indexOf('deploy_step health failed'));
  assert.match(success, /if healthy; then/);
  assert.match(success, /warn_office_signer \|\| true/);
  assert.doesNotMatch(success, /office-health/);
  assert.match(success, /exit 0/);
  assert.doesNotMatch(success, /rollback_or_exit/);
  assert.ok(success.indexOf("warn_office_signer") < success.indexOf("exit 0"));
  assert.doesNotMatch(update, /\/api\/health/);
  assert.match(read("packaging/build-deb.sh"), /office-health\.mjs/);
  const diagnostics = read("src/lib/diagnostics.ts");
  assert.match(diagnostics, /probeOfficeHealth/);
  assert.match(diagnostics, /id: "office"/);
  assert.match(diagnostics, /authMiddleware/);
  assert.match(read("src/components/diagnostics-core.tsx"), /h\.services\.map/);
  const doc = read("docs/self-host-prod.md");
  assert.match(doc, /tank\/crok-cubby/);
  assert.match(doc, /zfs load-key tank\/crok-cubby/);
  assert.match(doc, /zfs mount tank\/crok-cubby/);
  assert.match(doc, /the office container/);
  assert.match(doc, /pct start <container-id>/);
  assert.match(doc, /does not fail the update/);
  assert.match(doc, /does not roll the release back/);
  assert.match(read("docs/self-host.md"), /does not roll the release back/);
});

test("a down office signer warns and leaves the update exit code at 0", () => {
  const dir = mkdtempSync(join(tmpdir(), "crok-office-warn-"));
  const node = join(dir, "node");
  const script = join(dir, "office-health.mjs");
  writeFileSync(
    node,
    "#!/bin/sh\necho 'Office signer on the office container is unreachable (session returned 502). Unlock and mount tank/crok-cubby on node2, then restart the office container.' >&2\nexit 1\n",
  );
  writeFileSync(script, "#!/bin/sh\nexit 0\n");
  chmodSync(node, 0o755);
  const update = join(root, "packaging/lib/update.sh");
  try {
    const down = spawnSync(
      "dash",
      ["-c", `set -eu\n. '${update}'\nwarn_office_signer\necho EXIT:$?\n`],
      {
        encoding: "utf8",
        env: {
          PATH: process.env.PATH,
          CROK_UPDATE_LIB: "1",
          CROK_RELEASES_DIR: dir,
          CROK_NODE_BIN: node,
          CROK_OFFICE_HEALTH_SCRIPT: script,
        },
      },
    );
    assert.equal(down.status, 0, down.stderr);
    assert.match(down.stdout, /EXIT:0/);
    assert.match(down.stderr, /^WARNING$/m);
    assert.match(down.stderr, /the office container/);
    assert.match(down.stderr, /tank\/crok-cubby/);
    assert.match(down.stderr, /zfs load-key tank\/crok-cubby/);
    assert.match(down.stderr, /zfs mount tank\/crok-cubby/);
    assert.match(down.stderr, /pct start <container-id>/);
    assert.match(down.stderr, /not rolled back/);
    const history = readFileSync(join(dir, "history"), "utf8");
    assert.match(history, /WARN office signer the office container tank\/crok-cubby/);
    assert.match(history, /session returned 502/);

    writeFileSync(node, "#!/bin/sh\necho 'Office signer on the office container is reachable (healthcheck 200, session 401).'\nexit 0\n");
    const up = spawnSync(
      "dash",
      ["-c", `set -eu\n. '${update}'\nwarn_office_signer\necho EXIT:$?\n`],
      {
        encoding: "utf8",
        env: {
          PATH: process.env.PATH,
          CROK_UPDATE_LIB: "1",
          CROK_RELEASES_DIR: dir,
          CROK_NODE_BIN: node,
          CROK_OFFICE_HEALTH_SCRIPT: script,
        },
      },
    );
    assert.equal(up.status, 0, up.stderr);
    assert.match(up.stdout, /EXIT:0/);
    assert.doesNotMatch(up.stderr, /WARNING/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
