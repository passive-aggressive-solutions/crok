// The files host must not answer /health (or any other route) without its bearer.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const python = spawnSync("python3", ["--version"]).status === 0 ? "python3" : null;
const host = join(here, "files-host-inbox.py");

test("scripts/files-host-inbox.py --self-test", { skip: python ? false : "python3 not installed" }, () => {
  const run = spawnSync(python, [host, "--self-test"], { encoding: "utf8", timeout: 30_000 });
  assert.equal(run.status, 0, `${run.stdout}\n${run.stderr}`);
  assert.match(run.stdout, /self-test ok/);
});

test("files host source does not exempt /health from the bearer check", () => {
  const src = readFileSync(host, "utf8");
  assert.match(src, /if not self\._auth\(\):\n\s+self\._send\(401, b"unauthorized"\)/);
  assert.doesNotMatch(src, /path in \("\/health", "\/healthcheck"\)[\s\S]{0,80}return True/);
  assert.match(src, /callers config missing/);
  assert.match(src, /symlink escape/);
});

test("separated callers refuse the other environment and a missing config", { skip: python ? false : "python3 not installed" }, () => {
  const run = spawnSync(python, [host, "--self-test"], { encoding: "utf8", timeout: 30_000 });
  assert.equal(run.status, 0, `${run.stdout}\n${run.stderr}`);
  assert.match(run.stderr, /callers config missing/);
  assert.match(run.stderr, /outside knox\/crok/);
  assert.match(run.stderr, /symlink escape/);
  assert.doesNotMatch(run.stderr, /prod-token-value|staging-token-value|s3cret-token/);
});
