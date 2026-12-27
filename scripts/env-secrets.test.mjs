import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

const lib = new URL("../packaging/lib/env-secrets.sh", import.meta.url).pathname;

function ask(crokEnv, envDir, key) {
  const script = `
    . ${JSON.stringify(lib)}
    if should_generate_secret ${key} ${JSON.stringify(crokEnv)} ${JSON.stringify(envDir)}; then
      echo generate
    else
      echo skip
    fi
  `;
  const run = spawnSync("sh", ["-c", script], { encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  return run.stdout.trim();
}

test("env.d wins: do not generate a secret that is already defined", () => {
  const dir = mkdtempSync(join(tmpdir(), "crok-env-"));
  const envd = join(dir, "env.d");
  mkdirSync(envd);
  const crok = join(dir, "crok.env");
  writeFileSync(crok, "BETTER_AUTH_SECRET=CHANGE_ME\n");
  writeFileSync(join(envd, "auth.env"), "BETTER_AUTH_SECRET=abc123\n");
  writeFileSync(join(envd, "cron.env"), "CRON_SECRET=def456\n");
  assert.equal(ask(crok, envd, "BETTER_AUTH_SECRET"), "skip");
  assert.equal(ask(crok, envd, "CRON_SECRET"), "skip");
});

test("an existing crok.env value is not replaced", () => {
  const dir = mkdtempSync(join(tmpdir(), "crok-env-"));
  const envd = join(dir, "env.d");
  mkdirSync(envd);
  const crok = join(dir, "crok.env");
  writeFileSync(crok, "BETTER_AUTH_SECRET=already-set\nCRON_SECRET=already-cron\n");
  assert.equal(ask(crok, envd, "BETTER_AUTH_SECRET"), "skip");
  assert.equal(ask(crok, envd, "CRON_SECRET"), "skip");
});

test("CHANGE_ME and a missing line still generate when env.d is empty", () => {
  const dir = mkdtempSync(join(tmpdir(), "crok-env-"));
  const envd = join(dir, "env.d");
  mkdirSync(envd);
  const crok = join(dir, "crok.env");
  writeFileSync(crok, "BETTER_AUTH_SECRET=CHANGE_ME\n");
  assert.equal(ask(crok, envd, "BETTER_AUTH_SECRET"), "generate");
  assert.equal(ask(crok, envd, "CRON_SECRET"), "generate");
});
