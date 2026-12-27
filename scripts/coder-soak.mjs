/**
 * Coder soak run for the coder container. One run per start: pick the next canned task,
 * tier, and engine, run OpenCode or Aider on a local throwaway branch, check
 * the result, and append one line to results.jsonl plus a fresh summary.
 *
 *   node --experimental-strip-types scripts/coder-soak.mjs           # one run
 *   node --experimental-strip-types scripts/coder-soak.mjs --summary # print the summary
 *
 * It never touches main, never pushes unless CROK_SOAK_PUSH=1 (then it pushes
 * soak/<id> and deletes it again), never opens a pull request, and never calls
 * the CROK desk. It uses the runner's gateway environment and helpers, so it
 * exercises the same engine command lines. See ops/coder/README.md.
 */
import { spawn } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, rmSync, statSync, unlinkSync, writeFileSync, appendFileSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import {
  aiderArgs,
  aiderChildEnv,
  aiderMessage,
  aiderTestCommand,
  argsStayNarrow,
  changedWorkPaths,
  cleanGatewayBase,
  coderChildEnv,
  coderChildModel,
  coderJobsRoot,
  coderPrompt,
  coderWarmTimeoutSec,
  modelForTier,
  opencodeArgs,
  opencodeRunConfig,
  redactSecrets,
  withCoderModelReady,
} from "../src/lib/coder-desk-core.ts";
import {
  SOAK_ENGINES,
  SOAK_TASKS,
  SOAK_TIERS,
  SOAK_TIMEOUT_MIN,
  classifySoak,
  fillTask,
  parseList,
  parseSoakLines,
  pickSoakRun,
  soakBranch,
  soakLine,
  soakPathsSafe,
  soakPrompt,
  soakRunId,
  soakSummaryText,
  summarizeSoak,
} from "../src/lib/coder-soak-core.ts";

const repo = resolve(process.env.CROK_CODER_REPO || process.cwd());
const soakDir = resolve(process.env.CROK_SOAK_DIR || join(repo, "..", "crok-soak"));
const jobsRoot = coderJobsRoot(repo, process.env.CROK_CODER_JOBS);
const tiers = parseList(process.env.CROK_SOAK_TIERS, ["fast", "heavy", "big"], SOAK_TIERS);
const engines = parseList(process.env.CROK_SOAK_ENGINES, SOAK_ENGINES, SOAK_ENGINES);
const pushCheck = process.env.CROK_SOAK_PUSH === "1";
const results = join(soakDir, "results.jsonl");
const LOG_MAX = 262_144;

function say(line) {
  console.error(`coder soak: ${redactSecrets(line)}`);
}

if (soakDir === repo || soakDir.startsWith(repo + sep)) {
  say("CROK_SOAK_DIR must be outside the checkout.");
  process.exit(1);
}

function writeSummary() {
  const rows = existsSync(results) ? parseSoakLines(readFileSync(results, "utf8")) : [];
  const groups = summarizeSoak(rows, 20);
  const at = new Date().toISOString();
  const text = soakSummaryText(groups, at);
  writeFileSync(join(soakDir, "summary.txt"), text, { mode: 0o644 });
  writeFileSync(join(soakDir, "summary.json"), `${JSON.stringify({ at, groups }, null, 2)}\n`, { mode: 0o644 });
  return text;
}

if (process.argv.includes("--summary")) {
  mkdirSync(soakDir, { recursive: true });
  process.stdout.write(writeSummary());
  process.exit(0);
}

function run(cmd, args, cwd, { timeoutMs = 10 * 60_000, env = process.env } = {}) {
  if (!argsStayNarrow(args)) return Promise.reject(new Error(`Refusing ${cmd} ${args[0] || ""}`));
  return new Promise((resolvePromise, reject) => {
    const child = spawn(cmd, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"], detached: true });
    let out = "";
    const take = (chunk) => {
      out += String(chunk);
      if (out.length > LOG_MAX) out = out.slice(-LOG_MAX);
    };
    child.stdout.on("data", take);
    child.stderr.on("data", take);
    const timer = setTimeout(() => killGroup(child, "SIGKILL"), timeoutMs);
    child.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on("exit", (code) => {
      clearTimeout(timer);
      // A tool left holding the pipe does not hold the soak.
      setTimeout(() => killGroup(child, "SIGKILL"), 2_000).unref();
      if (code === 0) resolvePromise(redactSecrets(out).trim());
      else reject(new Error(redactSecrets(out || `${cmd} exited ${code}`).slice(-800)));
    });
  });
}

function killGroup(child, sig) {
  if (!child?.pid) return;
  try {
    process.kill(-child.pid, sig);
  } catch {
    try {
      child.kill(sig);
    } catch {
      // Gone.
    }
  }
}

/** A desk job worktree with no .failed marker means the runner is busy. */
function deskJobActive() {
  if (!jobsRoot || !existsSync(jobsRoot)) return false;
  for (const name of readdirSync(jobsRoot)) {
    if (name.endsWith(".failed") || name.endsWith(".child.log")) continue;
    const dir = join(jobsRoot, name);
    try {
      if (!statSync(dir).isDirectory()) continue;
    } catch {
      continue;
    }
    if (!existsSync(`${dir}.failed`)) return true;
  }
  return false;
}

function gatewayRoot() {
  const direct = cleanGatewayBase(process.env.OLLAMA_API_BASE);
  if (direct) return direct;
  return cleanGatewayBase(process.env.OLLAMA_BASE_URL).replace(/\/v1$/, "");
}

/** The gateway's GPU lock. Busy means chat, OCR, image, or another job has the card. */
async function gpuBusy() {
  const root = gatewayRoot();
  const token = (process.env.OLLAMA_GATEWAY_TOKEN || "").trim();
  if (!root || !token) return "";
  try {
    const res = await fetch(`${root}/gpu`, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(10_000) });
    if (!res.ok) return "";
    const body = await res.json();
    return body?.busy ? String(body.message || body.holder || "busy").slice(0, 120) : "";
  } catch {
    return "";
  }
}

function takeLock() {
  const path = join(soakDir, "lock");
  if (existsSync(path)) {
    const pid = Number(readFileSync(path, "utf8").trim());
    let alive = false;
    try {
      if (pid > 0) {
        process.kill(pid, 0);
        alive = true;
      }
    } catch {
      alive = false;
    }
    if (alive) return null;
    unlinkSync(path);
  }
  const fd = openSync(path, "wx", 0o600);
  writeFileSync(fd, `${process.pid}\n`);
  closeSync(fd);
  return () => {
    try {
      unlinkSync(path);
    } catch {
      // Already gone.
    }
  };
}

function pausedReason() {
  for (const path of [join(soakDir, "PAUSE"), "/etc/crok/coder-soak.pause"]) if (existsSync(path)) return `pause file ${path}`;
  return "";
}

async function removeWorktree(dir, branch) {
  try {
    await run("git", ["-C", dir, "reset", "--hard", "HEAD"], repo);
    await run("git", ["-C", dir, "clean", "-fd"], repo);
  } catch {
    // Removal below still runs.
  }
  try {
    await run("git", ["worktree", "remove", dir], repo);
  } catch {
    rmSync(dir, { recursive: true, force: true });
    try {
      await run("git", ["worktree", "prune"], repo);
    } catch {
      // Nothing to prune.
    }
  }
  try {
    await run("git", ["branch", "-D", branch], repo);
  } catch {
    // Never created.
  }
}

async function changedPaths(dir) {
  const status = await run("git", ["status", "--porcelain=v1", "--untracked-files=all"], dir);
  const committed = await run("git", ["diff", "--name-only", "origin/main...HEAD"], dir).catch(() => "");
  const all = new Set([...changedWorkPaths(status), ...committed.split("\n").map((line) => line.trim()).filter(Boolean)]);
  for (const path of [...all]) if (path.startsWith(".aider") || path === "node_modules" || path.startsWith("ai-map/")) all.delete(path);
  return [...all];
}

function expectMatches(dir, task) {
  return task.expect.every((row) => {
    const path = join(dir, row.path);
    if (!existsSync(path)) return false;
    return new RegExp(row.pattern).test(readFileSync(path, "utf8").replace(/\r\n/g, "\n"));
  });
}

async function checkWorktree(dir, task) {
  try {
    await run("npm", ["run", "typecheck"], dir, { timeoutMs: 15 * 60_000 });
    if (task.tests.length) {
      await run("node", ["--experimental-strip-types", "--import", "./scripts/register-pglite-close.mjs", "--test", ...task.tests], dir, { timeoutMs: 10 * 60_000 });
    }
    return { ok: true, note: "" };
  } catch (err) {
    return { ok: false, note: err instanceof Error ? err.message.slice(-200) : "check failed" };
  }
}

function engineCommand(engine, modelId, task, id, dir) {
  const branch = soakBranch(id);
  const fakeJob = `${id}-0000-4000-8000-000000000000`;
  if (engine === "aider") {
    const apiBase = cleanGatewayBase(process.env.OLLAMA_API_BASE);
    if (!apiBase) return { error: "Missing gateway environment: OLLAMA_API_BASE." };
    const message = soakPrompt(aiderMessage({ id: fakeJob, task: task.text, skills: [] }), branch);
    const args = aiderArgs({ message, readFiles: [], apiBase, testCmd: aiderTestCommand(task.text), model: coderChildModel("aider", modelId) });
    const env = aiderChildEnv(process.env, apiBase);
    if (!args || !env) return { error: "Aider command was refused." };
    return { command: "aider", args, env };
  }
  const skillRoot = join(soakDir, "skills-empty");
  mkdirSync(skillRoot, { recursive: true });
  const prompt = soakPrompt(coderPrompt({ id: fakeJob, task: task.text, skills: [] }), branch);
  const args = opencodeArgs(prompt);
  if (!argsStayNarrow(args)) return { error: "OpenCode command was refused." };
  const env = coderChildEnv(process.env, {
    OPENCODE_DISABLE_EXTERNAL_SKILLS: "1",
    OPENCODE_DISABLE_CLAUDE_CODE_SKILLS: "1",
    OPENCODE_CONFIG_CONTENT: JSON.stringify(opencodeRunConfig([], skillRoot, modelId)),
  });
  void dir;
  return { command: "opencode", args, env };
}

/** Run the engine. Stops at the tier limit, or when a desk job starts (the desk wins the GPU). */
function runEngine({ command, args, env }, dir, limitMs) {
  return new Promise((resolvePromise) => {
    let log = "";
    let timedOut = false;
    let yielded = false;
    let settled = false;
    const child = spawn(command, args, { cwd: dir, env, stdio: ["ignore", "pipe", "pipe"], detached: true });
    const take = (chunk) => {
      // Progress redraws use carriage returns; keep only finished lines.
      log += String(chunk).replace(/[^\n]*\r(?!\n)/g, "");
      if (log.length > LOG_MAX) log = log.slice(-LOG_MAX);
    };
    child.stdout.on("data", take);
    child.stderr.on("data", take);
    const stop = () => {
      killGroup(child, "SIGTERM");
      setTimeout(() => killGroup(child, "SIGKILL"), 30_000).unref();
    };
    const limit = setTimeout(() => {
      timedOut = true;
      stop();
    }, limitMs);
    const watch = setInterval(() => {
      if (deskJobActive()) {
        yielded = true;
        stop();
      }
    }, 30_000);
    const done = (code, signal, spawnError) => {
      if (settled) return;
      settled = true;
      clearTimeout(limit);
      clearInterval(watch);
      resolvePromise({ exitCode: code, signal: signal || null, timedOut, yielded, spawnError, log: redactSecrets(log) });
    };
    child.on("error", (err) => done(1, null, err instanceof Error ? err.message : "spawn failed"));
    child.on("exit", (code, signal) => {
      setTimeout(() => {
        killGroup(child, "SIGKILL");
        done(code, signal, "");
      }, 10_000).unref();
    });
    child.on("close", (code, signal) => done(code, signal, ""));
  });
}

async function soakOnce() {
  mkdirSync(join(soakDir, "logs"), { recursive: true });
  const paused = pausedReason();
  if (paused) return say(`paused (${paused}).`);
  if (deskJobActive()) return say("a Developer desk job is running; skipping this round.");
  const busy = await gpuBusy();
  if (busy) return say(`GPU busy (${busy}); skipping this round.`);
  const prior = existsSync(results) ? parseSoakLines(readFileSync(results, "utf8")) : [];
  const pick = pickSoakRun(prior.length, tiers, engines, SOAK_TASKS);
  const id = soakRunId();
  const branch = soakBranch(id);
  const task = fillTask(pick.task, id);
  const modelId = modelForTier(pick.tier);
  const dir = join(soakDir, `wt-${id}`);
  const started = Date.now();
  const override = Number(String(process.env.CROK_SOAK_JOB_TIMEOUT_MIN ?? "").trim());
  const limitMs = (Number.isFinite(override) && override >= 5 ? Math.min(480, override) : SOAK_TIMEOUT_MIN[pick.tier]) * 60_000;
  say(`run ${id}: ${pick.tier} ${pick.engine} ${task.slug} on ${branch}`);
  let record;
  let fullLog = "";
  try {
    await run("git", ["fetch", "origin", "main"], repo, { timeoutMs: 5 * 60_000 });
    await run("git", ["worktree", "add", "-b", branch, dir, "origin/main"], repo);
    await run("npm", ["ci", "--prefer-offline", "--no-audit", "--no-fund"], dir, { timeoutMs: 20 * 60_000 });
    const cmd = engineCommand(pick.engine, modelId, task, id, dir);
    let warmSec = 0;
    let outcome;
    if (cmd.error) {
      outcome = { exitCode: 1, signal: null, timedOut: false, yielded: false, spawnError: cmd.error, log: "" };
    } else {
      const warmStart = Date.now();
      const gated = await withCoderModelReady({
        engine: pick.engine,
        modelId,
        env: process.env,
        timeoutSec: coderWarmTimeoutSec(process.env.CROK_CODER_WARM_TIMEOUT_SEC),
        fetchImpl: fetch,
        log: (line) => say(line),
        start: () => {
          warmSec = Math.round((Date.now() - warmStart) / 1000);
          return runEngine(cmd, dir, limitMs);
        },
      });
      outcome = gated.ok ? gated.value : { exitCode: null, signal: null, timedOut: false, yielded: false, warmError: gated.error, log: "" };
    }
    fullLog = outcome.log || "";
    const changed = await changedPaths(dir);
    const safe = soakPathsSafe(changed);
    const allowedOnly = changed.length > 0 && changed.every((path) => task.files.includes(path));
    const expectOk = allowedOnly && safe && expectMatches(dir, task);
    const check = expectOk && outcome.exitCode === 0 ? await checkWorktree(dir, task) : { ok: false, note: "" };
    const cls = classifySoak({
      warmError: outcome.warmError,
      spawnError: outcome.spawnError,
      exitCode: outcome.exitCode,
      signal: outcome.signal,
      timedOut: outcome.timedOut,
      yielded: outcome.yielded,
      changedFiles: changed,
      allowedFiles: task.files,
      expectOk,
      checkOk: check.ok,
      log: fullLog,
    });
    if (cls === "ok" && pushCheck) {
      await run("git", ["-C", dir, "add", "--", ...changed], repo);
      await run("git", ["-C", dir, "commit", "-m", `soak ${id}`], repo);
      await run("git", ["-C", dir, "push", "origin", `HEAD:refs/heads/${branch}`], repo, { timeoutMs: 5 * 60_000 });
      await run("git", ["-C", dir, "push", "origin", "--delete", branch], repo, { timeoutMs: 5 * 60_000 });
    }
    record = {
      at: new Date().toISOString(),
      id,
      tier: pick.tier,
      model: modelId,
      engine: pick.engine,
      task: task.slug,
      kind: task.kind,
      ok: cls === "ok",
      class: cls,
      durationSec: Math.round((Date.now() - started) / 1000),
      warmSec,
      exitCode: outcome.exitCode,
      signal: outcome.signal,
      changed: changed.slice(0, 12),
      note: outcome.warmError || outcome.spawnError || check.note || "",
    };
  } catch (err) {
    record = {
      at: new Date().toISOString(),
      id,
      tier: pick.tier,
      model: modelId,
      engine: pick.engine,
      task: task.slug,
      kind: task.kind,
      ok: false,
      class: "harness_error",
      durationSec: Math.round((Date.now() - started) / 1000),
      warmSec: 0,
      exitCode: null,
      signal: null,
      changed: [],
      note: err instanceof Error ? err.message : "harness error",
    };
  } finally {
    await removeWorktree(dir, branch);
  }
  appendFileSync(results, soakLine(record), { mode: 0o644 });
  if (!record.ok && fullLog) writeFileSync(join(soakDir, "logs", `${id}.log`), redactSecrets(fullLog).slice(-LOG_MAX), { mode: 0o600 });
  say(`run ${id}: ${record.class} in ${Math.round(record.durationSec / 60)} min`);
  process.stdout.write(writeSummary());
}

mkdirSync(soakDir, { recursive: true });
const release = takeLock();
if (!release) {
  say("another soak run holds the lock.");
  process.exit(0);
}
try {
  // A run stopped by systemd leaves its worktree; drop it before the next one.
  for (const name of readdirSync(soakDir)) {
    if (/^wt-[0-9a-f]{8}$/.test(name)) await removeWorktree(join(soakDir, name), `soak/${name.slice(3)}`);
  }
  await soakOnce();
} finally {
  release();
}
