/**
 * An open PGLite used to keep the test process alive for several seconds
 * after the assertion. The import hook closes it when the suite ends.
 *
 * The child must not inherit the parent's test-runner environment.
 * `NODE_TEST_CONTEXT` makes `node --test` skip the file and exit 0, which
 * would pass this check without ever opening a database.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const register = new URL("./register-pglite-close.mjs", import.meta.url).href;
/** Time from the assertion to process exit. A missing close holds the loop for several seconds. */
const HOLD_MS = 3000;

test("an unclosed PGLite does not hold the test process", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pglite-close-"));
  const file = join(dir, "open.test.mjs");
  const stamp = join(dir, "done");
  writeFileSync(
    file,
    [
      'import test from "node:test";',
      'import assert from "node:assert/strict";',
      'import { writeFileSync } from "node:fs";',
      'import { PGlite } from "@electric-sql/pglite";',
      "test('select 1', async () => {",
      "  const db = new PGlite();",
      '  const res = await db.query("select 1 as n");',
      "  assert.equal(Number(res.rows[0].n), 1);",
      `  writeFileSync(${JSON.stringify(stamp)}, String(Date.now()));`,
      "});",
      "",
    ].join("\n"),
  );
  const env = { ...process.env };
  const skip = new Set(["NODE_TEST_CONTEXT", "NODE_CHANNEL_FD"]);
  for (const key of Object.keys(env)) {
    if (skip.has(key)) delete env[key];
  }
  const started = Date.now();
  /** @type {{ code: number | null, out: string, held: number | null, killed: boolean }} */
  const result = await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--import", register, "--test", file], {
      cwd: root,
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      clearInterval(watch);
      clearTimeout(overall);
      resolve(value);
    };
    const heldFor = () => {
      try {
        const doneAt = Number(readFileSync(stamp, "utf8"));
        return Number.isFinite(doneAt) ? Date.now() - doneAt : null;
      } catch {
        return null;
      }
    };
    const watch = setInterval(() => {
      const held = heldFor();
      if (held != null && held > HOLD_MS) {
        child.kill("SIGKILL");
        finish({ code: null, out, held, killed: true });
      }
    }, 50);
    // WASM boot can be slow on a busy runner. This only stops a process that never reaches the assertion.
    const overall = setTimeout(() => {
      child.kill("SIGKILL");
      finish({ code: null, out, held: heldFor(), killed: true });
    }, 60_000);
    child.stdout.on("data", (chunk) => {
      out += chunk;
    });
    child.stderr.on("data", (chunk) => {
      out += chunk;
    });
    child.on("error", (err) => {
      if (settled) return;
      settled = true;
      clearInterval(watch);
      clearTimeout(overall);
      reject(err);
    });
    child.on("close", (code) => finish({ code, out, held: heldFor(), killed: false }));
  });
  const elapsed = Date.now() - started;
  rmSync(dir, { recursive: true, force: true });
  assert.equal(result.killed, false, `PGLite held the process for ${result.held}ms after the assertion\n${result.out}`);
  assert.equal(result.code, 0, result.out);
  assert.match(result.out, /select 1/);
  assert.match(result.out, /# pass 1/);
  assert.match(result.out, /# fail 0/);
  assert.doesNotMatch(result.out, /skipping running files/);
  // A skipped run exits in a few tens of milliseconds. Booting WASM is the slow part
  // and varies with CPU contention, so the hang check is measured from the assertion,
  // not from process start. Without the close hook the same file stays up for several
  // more seconds after the assertion.
  assert.ok(elapsed > 300, `expected a real PGLite boot, took ${elapsed}ms\n${result.out}`);
  assert.ok(
    result.held != null && result.held < HOLD_MS,
    `expected the process to exit promptly after the assertion, held ${result.held}ms (boot ${elapsed}ms)\n${result.out}`,
  );
});
