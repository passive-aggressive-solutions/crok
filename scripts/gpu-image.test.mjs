// Runs the image gateway self-test (fake Ollama, fake worker, no torch).
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const python = spawnSync("python3", ["--version"]).status === 0 ? "python3" : null;

test("infra/gpu-image/worker.py --self-test", { skip: python ? false : "python3 not installed" }, () => {
  const run = spawnSync(python, [join(here, "..", "infra", "gpu-image", "worker.py"), "--self-test"], {
    encoding: "utf8",
    timeout: 30_000,
  });
  assert.equal(run.status, 0, `${run.stdout}\n${run.stderr}`);
  assert.match(run.stdout, /self-test ok/);
});

test("worker exits before importing diffusers when SDXL_CONFIG is missing", { skip: python ? false : "python3 not installed" }, () => {
  const dir = mkdtempSync(join(tmpdir(), "crok-sdxl-"));
  const weights = join(dir, "sd_xl_base_1.0.safetensors");
  writeFileSync(weights, "not-a-weight");
  const run = spawnSync(python, [
    join(here, "..", "infra", "gpu-image", "worker.py"),
    "--model", "sdxl",
    "--prompt-file", join(dir, "prompt.txt"),
    "--width", "1024",
    "--height", "1024",
    "--steps", "10",
    "--seed", "1",
    "--out", join(dir, "out.png"),
  ], {
    encoding: "utf8",
    timeout: 30_000,
    env: {
      ...process.env,
      SDXL_WEIGHTS: weights,
      SDXL_CONFIG: join(dir, "missing-config"),
    },
  });
  assert.notEqual(run.status, 0, run.stdout);
  assert.match(run.stderr, /SDXL_CONFIG is missing/);
  assert.match(run.stderr, /will not fetch/);
  assert.match(run.stderr, /stays offline/);
  assert.doesNotMatch(`${run.stdout}\n${run.stderr}`, /No module named ['"]torch['"]|No module named ['"]diffusers['"]/);
});

test("image unit tolerates missing cache and output paths", () => {
  const unit = readFileSync(join(here, "..", "infra", "gpu-image", "crok-image.service"), "utf8");
  assert.ok(unit.includes("ReadWritePaths=-/var/lib/crok-image/cache -/var/lib/crok-image/output "));
  assert.ok(unit.includes("Environment=HF_HOME=/var/lib/crok-image/cache"));
  assert.ok(unit.includes("Environment=HUGGINGFACE_HUB_CACHE=/var/lib/crok-image/cache"));
  const readme = readFileSync(join(here, "..", "infra", "gpu-image", "README.md"), "utf8");
  assert.ok(readme.includes("## Migrate an existing GPU container install"));
  assert.ok(readme.includes("HF_HOME=/var/lib/crok-image/cache"));
  assert.equal(readme.includes("ReadWritePaths=/var/lib/crok-image/cache "), false);
});

test("infra/gpu-image/gateway.py --self-test", { skip: python ? false : "python3 not installed" }, () => {
  const run = spawnSync(python, [join(here, "..", "infra", "gpu-image", "gateway.py"), "--self-test"], {
    encoding: "utf8",
    timeout: 60_000,
  });
  assert.equal(run.status, 0, `${run.stdout}\n${run.stderr}`);
  assert.match(run.stdout, /self-test ok/);
});
