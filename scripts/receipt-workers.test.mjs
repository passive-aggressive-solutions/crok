// Runs the self-tests built into the receipt workers (Modalix and 4090).
// Parser, gate, and date checks need only python3; the rotation check also uses Pillow when present.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const python = spawnSync("python3", ["--version"]).status === 0 ? "python3" : null;

for (const script of ["crok-modalix-receipt.py", "crok-gpu-receipt.py", "crok-gpu-bid.py"]) {
  test(`${script} --self-test`, { skip: python ? false : "python3 not installed" }, () => {
    const run = spawnSync(python, [join(here, script), "--self-test"], { encoding: "utf8", timeout: 60_000 });
    assert.equal(run.status, 0, `${run.stdout}\n${run.stderr}`);
    assert.match(run.stdout, /self-test ok/);
  });
}
