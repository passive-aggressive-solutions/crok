/**
 * Refresh scripts/test-shard-timings.json from a real run.
 *
 *   node scripts/refresh-test-timings.mjs            # print the heaviest files, write nothing
 *   node scripts/refresh-test-timings.mjs --write    # rewrite scripts/test-shard-timings.json
 *   node scripts/refresh-test-timings.mjs --jobs 6   # files timed at once (default 4)
 *   node scripts/refresh-test-timings.mjs --only a.test.mjs,b.test.ts --write   # re-time just those, keep the rest
 *
 * Each app test file runs by itself in its own `node --test` process, the same
 * way test-app.mjs starts them, and its wall time is recorded in milliseconds.
 * Run it on an otherwise idle machine. Shards are balanced from these numbers
 * (see filesForShard in test-app.mjs), so a stale file leaves one shard long.
 * A file that fails is still timed and is listed so it can be looked at.
 * DATABASE_URL must be unset, the same rule as CI.
 */
import { spawn } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { scriptTests, srcTests } from "./test-app.mjs";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const register = pathToFileURL(join(root, "scripts/register-pglite-close.mjs")).href;
const timingsPath = join(root, "scripts/test-shard-timings.json");

const args = process.argv.slice(2);
const write = args.includes("--write");
const jobsAt = args.indexOf("--jobs");
const jobs = jobsAt >= 0 ? Math.max(1, Number(args[jobsAt + 1]) || 4) : 4;

if (process.env.DATABASE_URL) {
  console.error("Unset DATABASE_URL first. Tests must not touch a real database.");
  process.exit(2);
}

const skip = new Set(["NODE_TEST_CONTEXT", "NODE_CHANNEL_FD"]);
// Same as "npm run test:app": a few files (pane-popup-layout, rail-offset-layout) skip themselves inside the suite.
const env = { ...process.env, npm_lifecycle_event: "test:app" };
for (const key of Object.keys(env)) if (skip.has(key)) delete env[key];

function timeOne(file) {
  const started = Date.now();
  return new Promise((resolve) => {
    const child = spawn(
      process.execPath,
      ["--experimental-strip-types", "--import", register, "--test", "--test-concurrency=1", file],
      { cwd: root, env, stdio: "ignore" },
    );
    child.on("error", () => resolve({ file, ms: Date.now() - started, code: 1 }));
    child.on("close", (code) => resolve({ file, ms: Date.now() - started, code: code ?? 1 }));
  });
}

const onlyAt = args.indexOf("--only");
const only = onlyAt >= 0 ? new Set(String(args[onlyAt + 1] || "").split(",").filter(Boolean)) : null;
const files = [...new Set([...scriptTests, ...srcTests])].filter((file) => !only || only.has(file));
if (files.length === 0) {
  console.error("No matching test files.");
  process.exit(2);
}
const queue = [...files];
const results = [];
async function worker() {
  while (queue.length > 0) {
    const file = queue.shift();
    const r = await timeOne(file);
    results.push(r);
    if (results.length % 25 === 0) console.error(`timed ${results.length}/${files.length}`);
  }
}
await Promise.all(Array.from({ length: jobs }, worker));

const old = JSON.parse(readFileSync(timingsPath, "utf8"));
const merged = { ...(only ? old.files : {}) };
for (const r of results) merged[r.file] = Math.round(r.ms);
const next = { defaultMs: old.defaultMs, files: Object.fromEntries(Object.entries(merged).sort(([a], [b]) => (a < b ? -1 : 1))) };

const total = results.reduce((sum, r) => sum + r.ms, 0);
console.error(`${results.length} files, ${Math.round(total / 1000)} s of file time`);
for (const r of [...results].sort((a, b) => b.ms - a.ms).slice(0, 15)) console.error(`  ${String(Math.round(r.ms)).padStart(7)} ms  ${r.file}`);
const failed = results.filter((r) => r.code !== 0);
if (failed.length > 0) console.error(`failed while timing: ${failed.map((r) => r.file).join(", ")}`);
if (write) {
  writeFileSync(timingsPath, JSON.stringify(next, null, 2) + "\n");
  console.error("wrote scripts/test-shard-timings.json");
}
