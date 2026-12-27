/**
 * The AI map is generated and gitignored. This runs `scripts/ai-map.mjs`
 * into a temporary directory and fails when the generator fails or an
 * expected file is missing or empty. The file stays in the app test
 * shards (`scripts/test-app.mjs`), separate from schema drift.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

/** Names the generator writes. Add one here when it gains a file. */
const EXPECTED = [
  "auth.tsv",
  "db.tsv",
  "dep.tsv",
  "env.tsv",
  "ext.tsv",
  "flag.tsv",
  "fmt.tsv",
  "fn.tsv",
  "job.tsv",
  "mig.tsv",
  "mod.tsv",
  "n.tsv",
  "role.tsv",
  "route.tsv",
  "ui.tsv",
];

test("ai-map generator writes non-empty files", { timeout: 180_000 }, () => {
  const dir = mkdtempSync(join(tmpdir(), "crok-ai-map-"));
  try {
    const result = spawnSync(process.execPath, ["scripts/ai-map.mjs", "--out", dir], {
      cwd: root,
      encoding: "utf8",
    });
    assert.equal(result.status, 0, result.stderr || result.stdout || "generator failed");
    const names = readdirSync(dir).filter((name) => !name.startsWith(".")).sort();
    assert.deepEqual(names, EXPECTED);
    for (const name of EXPECTED) {
      const path = join(dir, name);
      const text = readFileSync(path, "utf8");
      assert.ok(statSync(path).size > 0, name);
      assert.ok(text.trim().length > 0, name);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
