// Runs the self-test built into the node1 GPU gateway (fake Ollama on loopback; checks lanes, lease, allowlist).
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const python = spawnSync("python3", ["--version"]).status === 0 ? "python3" : null;

test("infra/gpu-gateway/gateway.py --self-test", { skip: python ? false : "python3 not installed" }, () => {
  const run = spawnSync(python, [join(here, "..", "infra", "gpu-gateway", "gateway.py"), "--self-test"], { encoding: "utf8", timeout: 60_000 });
  assert.equal(run.status, 0, `${run.stdout}\n${run.stderr}`);
  assert.match(run.stdout, /self-test ok/);
});

test("infra/gpu-gateway/comfy-runner.py --self-test", { skip: python ? false : "python3 not installed" }, () => {
  const run = spawnSync(python, [join(here, "..", "infra", "gpu-gateway", "comfy-runner.py"), "--self-test"], { encoding: "utf8", timeout: 30_000 });
  assert.equal(run.status, 0, `${run.stdout}\n${run.stderr}`);
  assert.match(run.stdout, /comfy-runner self-test ok/);
});

test("infra/gpu-gateway/gateway.py --auth-self-test", { skip: python ? false : "python3 not installed" }, () => {
  const run = spawnSync(python, [join(here, "..", "infra", "gpu-gateway", "gateway.py"), "--auth-self-test"], { encoding: "utf8", timeout: 30_000 });
  assert.equal(run.status, 0, `${run.stdout}\n${run.stderr}`);
  assert.match(run.stdout, /auth-self-test ok/);
});
