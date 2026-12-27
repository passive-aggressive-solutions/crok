/**
 * Polls CROK over HTTPS, runs one coding job at a time, then pushes the
 * branch and opens a pull request. The job's engine is OpenCode or Aider.
 * It does not merge, deploy, or migrate.
 *
 *   node --experimental-strip-types scripts/coder-runner.mjs
 *
 * The credential is a file, never an argument. See ops/coder/README.md.
 */
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { request as httpsRequest } from "node:https";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  CLEAN_FETCH_ARGS,
  CLEAN_UNTRACKED_ARGS,
  CODER_RUNNER_PATH,
  aiderArgs,
  aiderCaBundleJournal,
  aiderCaBundleReady,
  aiderCaBundleSummary,
  aiderChildEnv,
  aiderMessage,
  aiderReadFiles,
  aiderTestCommand,
  argsStayNarrow,
  changedWorkPaths,
  classifyChange,
  cleanGatewayBase,
  coderCaBundlePath,
  coderChildModel,
  coderJobModelId,
  coderJobsRoot,
  coderJobTimeoutMs,
  coderJobTimeoutText,
  coderWarmTimeoutSec,
  withCoderModelReady,
  dirtyWorkPaths,
  failedWorktreeMarker,
  isProtectedJobPath,
  jobWorktreePath,
  protectedChangeSummary,
  runnerCommitArgs,
  shouldDropFailedWorktree,
  stageAllowedArgs,
  worktreeAddArgs,
  worktreeRemoveArgs,
  cleanStartFailure,
  childOutputFilter,
  PR_CREATE_RETRY_MS,
  prCreateFailureText,
  stoppedEngineNote,
  clipChildOutput,
  coderChildExitLine,
  coderChildLogPath,
  coderChildEnv,
  coderPrompt,
  coderRunFinish,
  shouldReissueCoderTask,
  deleteLocalCoderBranchArgs,
  engineLabel,
  jobStatusLog,
  coderForgeMode,
  forgejoCreatePullBody,
  forgejoHeadQuery,
  forgejoOrigin,
  forgejoPullsCollection,
  forgejoPullView,
  forgejoPushArgs,
  forgejoRemoteName,
  hideForgejoToken,
  coderModelAllowed,
  missingAiderGateway,
  missingGatewayEnv,
  modelForTier,
  opencodeArgs,
  opencodeRunConfig,
  parseCrokChecks,
  prArgs,
  publicCrokUrl,
  pushArgs,
  redactSecrets,
  shouldPublishChange,
  spawnFailureText,
} from "../src/lib/coder-desk-core.ts";
import { skillBySlug } from "../src/lib/coder-skills.ts";
import { coderRiskSection } from "../src/lib/coder-risk-core.ts";
import {
  autonomySection,
  cleanCategories,
  cleanLevel,
  ownerApprovalCategories,
  ownerRequiredStatusBody,
  runnerPlan,
  suggestOnlySummary,
} from "../src/lib/coder-autonomy-core.ts";
import { prNumberFromUrl, reviewComment, reviewConfig, reviewDiff, reviewStatusBody } from "../src/lib/coder-review-core.ts";

/** After SIGTERM, the engine and its tools get this long before SIGKILL. */
const KILL_GRACE_MS = 30_000;
/** After the engine exits, a tool still holding its output pipe gets this long. */
const CLOSE_GRACE_MS = 10_000;

/**
 * Signal the engine and every process it started. The child leads its own
 * process group, so `npm run typecheck` or a test it launched stops with it.
 */
function signalTree(child, sig) {
  if (!child?.pid) return;
  try {
    process.kill(-child.pid, sig);
  } catch {
    try {
      child.kill(sig);
    } catch {
      // Already gone.
    }
  }
}

/** SIGTERM now, SIGKILL after the grace period if the group is still up. */
function stopTree(child) {
  signalTree(child, "SIGTERM");
  const late = setTimeout(() => signalTree(child, "SIGKILL"), KILL_GRACE_MS);
  late.unref?.();
}
const POLL_MS = 15_000;
/** One desk call. A hung request must not stop the heartbeat for good. */
const POST_TIMEOUT_MS = 30_000;
/** Heartbeat while a job is in setup, warm-up, or publish. The desk fails a silent job after 180 s. */
const JOB_BEAT_MS = 20_000;

function readTrim(path) {
  if (!path || !existsSync(path)) return "";
  return readFileSync(path, "utf8").trim();
}

function credentialPath(name, fallback) {
  const dir = process.env.CREDENTIALS_DIRECTORY || "";
  if (dir) return join(dir, name);
  return fallback;
}

function fail(message) {
  console.error(redactSecrets(message));
  process.exit(1);
}

const base = publicCrokUrl(process.env.CROK_URL || "https://crok.us.com");
if (!base) fail("CROK_URL must be https on crok.us.com. A LAN address is refused.");

const token = readTrim(credentialPath("token", process.env.CROK_CODER_TOKEN_FILE || "/etc/crok/coder-runner.token"));
if (token.length < 20) fail("The runner credential file is missing or empty.");

const cfId = readTrim(credentialPath("cf-id", "/etc/crok/coder-runner.cf-id"));
const cfSecret = readTrim(credentialPath("cf-secret", "/etc/crok/coder-runner.cf-secret"));
const repo = process.env.CROK_CODER_REPO || process.cwd();
const jobsRoot = coderJobsRoot(repo, process.env.CROK_CODER_JOBS);
const configuredModel = process.env.CROK_CODER_MODEL || "";
const idleModel = coderModelAllowed(configuredModel) ? configuredModel : modelForTier("fast");
const host = "coder-host";

function jobModelId(job) {
  return coderJobModelId(job);
}

function headers() {
  const out = {
    authorization: `Bearer ${token}`,
    "content-type": "application/json",
  };
  if (cfId && cfSecret) {
    out["cf-access-client-id"] = cfId;
    out["cf-access-client-secret"] = cfSecret;
  }
  return out;
}

/** The job this runner is working. A poll names it so the desk never claims another job mid-run. */
let activeJobId = "";
/** Set when the desk says it no longer has `activeJobId` running. */
let lostJobId = "";

async function post(op, body = {}) {
  const reported = typeof body.model === "string" && coderModelAllowed(body.model) ? body.model : idleModel;
  const { model: _jobModel, ...rest } = body;
  const active = op === "poll" && activeJobId ? { jobId: activeJobId } : {};
  const response = await fetch(`${base}${CODER_RUNNER_PATH}`, {
    method: "POST",
    headers: headers(),
    body: JSON.stringify({ op, model: reported, version, aiderVersion, host, ...active, ...rest }),
    signal: AbortSignal.timeout(POST_TIMEOUT_MS),
  });
  const text = await response.text();
  if (!response.ok) {
    // A Cloudflare or proxy error page is HTML. One line is enough for the journal.
    const detail = /^\s*</.test(text) ? "(HTML error page)" : redactSecrets(text).replace(/\s+/g, " ").slice(0, 300);
    throw new Error(`coder desk answered ${response.status}: ${detail}`);
  }
  const parsed = JSON.parse(text);
  if (op === "poll" && parsed?.lost && activeJobId && lostJobId !== activeJobId) {
    lostJobId = activeJobId;
    console.error("coder runner: the desk no longer has this job running; stopping it");
    stopCurrent();
  }
  return parsed;
}

/** Stop the running engine. Uses the process-group stop when the runner has one. */
function stopCurrent() {
  const running = current;
  if (!running) return;
  if (typeof running.stop === "function") running.stop();
  else running.child?.kill("SIGTERM");
}

/**
 * Keep the desk's heartbeat fresh for one job, including npm ci, warm-up, and
 * publish, where no child beat runs. A cancel stops the child if one is up.
 */
function startJobBeat(job) {
  const modelId = jobModelId(job);
  let busy = false;
  const timer = setInterval(() => {
    if (busy) return;
    busy = true;
    void (async () => {
      try {
        const polled = await post("poll", { model: modelId });
        if (polled.job?.cancel && polled.job.id === job.id) stopCurrent();
      } catch (err) {
        console.error(redactSecrets(err instanceof Error ? err.message : "heartbeat failed"));
      } finally {
        busy = false;
      }
    })();
  }, JOB_BEAT_MS);
  return () => clearInterval(timer);
}

function errorCode(error) {
  if (error && typeof error === "object" && "code" in error && typeof error.code === "string") return error.code;
  return "error";
}

function run(cmd, args, cwd, env = process.env, secret = "") {
  if (!argsStayNarrow(args)) return Promise.reject(new Error(`Refusing ${cmd} ${args[0] || ""}`));
  const hide = (text) => {
    let out = String(text ?? "");
    if (typeof secret === "string" && secret.length >= 8) out = out.split(secret).join("[redacted]");
    const caFile = env && typeof env["GIT_SSL_CAINFO"] === "string" ? env["GIT_SSL_CAINFO"] : "";
    if (caFile) out = out.split(caFile).join("[ca]");
    return redactSecrets(out);
  };
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      fn(value);
    };
    const child = spawn(cmd, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    let spawnErr = null;
    child.stdout.on("data", (chunk) => {
      out += chunk;
    });
    child.stderr.on("data", (chunk) => {
      err += chunk;
    });
    child.on("error", (error) => {
      spawnErr = error;
      const wrapped = new Error(spawnFailureText(cmd, errorCode(error)));
      wrapped.code = errorCode(error);
      setImmediate(() => finish(reject, wrapped));
    });
    child.on("close", (code) => {
      if (spawnErr) {
        const wrapped = new Error(spawnFailureText(cmd, errorCode(spawnErr)));
        wrapped.code = errorCode(spawnErr);
        finish(reject, wrapped);
        return;
      }
      if (code === 0) finish(resolve, hide(out).trim());
      else finish(reject, new Error(hide(err || out || `${cmd} failed`).slice(0, 500)));
    });
  });
}

function jobEngine(job) {
  if (job?.engine === "aider") return "aider";
  if (job?.engine === "opencode" || !job?.engine) return "opencode";
  return "";
}

/** The job worktree. Empty when no job is using one. The checkout at `repo` is not switched. */
let workDir = "";

function markerStamp(path) {
  try {
    const text = readFileSync(path, "utf8").trim();
    const at = Number(text);
    return Number.isFinite(at) ? at : NaN;
  } catch {
    return NaN;
  }
}

async function discardWorktree(dir) {
  try {
    await run("git", ["-C", dir, "reset", "--hard", "HEAD"], repo);
  } catch {
    // A missing HEAD still falls through to removing the directory.
  }
  try {
    await run("git", ["-C", dir, ...CLEAN_UNTRACKED_ARGS], repo);
  } catch {
    // Ignored files, including node_modules, can stay. Removal deletes the directory.
  }
  const remove = worktreeRemoveArgs(dir);
  if (!remove) return;
  try {
    await run("git", remove, repo);
  } catch {
    rmSync(dir, { recursive: true, force: true });
    try {
      await run("git", ["worktree", "prune"], repo);
    } catch {
      // The directory is already gone.
    }
  }
}

/** Drop failed worktrees. The next job drops every one; an idle pass drops only expired ones. */
async function sweepFailedWorktrees(nextJob) {
  if (!jobsRoot || !existsSync(jobsRoot)) return;
  const now = Date.now();
  let names = [];
  try {
    names = readdirSync(jobsRoot);
  } catch {
    return;
  }
  for (const name of names) {
    if (!name.endsWith(".failed")) continue;
    const dir = join(jobsRoot, name.slice(0, -".failed".length));
    if (workDir && dir === workDir) continue;
    const drop = shouldDropFailedWorktree({ failedAt: markerStamp(join(jobsRoot, name)), now, nextJob });
    if (!drop) continue;
    if (existsSync(dir)) await discardWorktree(dir);
    try {
      unlinkSync(join(jobsRoot, name));
    } catch {
      // The marker was already removed.
    }
  }
}

function markFailed(dir) {
  if (!dir) return;
  try {
    writeFileSync(failedWorktreeMarker(dir), `${Date.now()}\n`, { mode: 0o600 });
  } catch {
    // The worktree itself is the record if the marker cannot be written.
  }
}

/**
 * Fetch origin/main and add a new worktree. The checkout at `repo` is left
 * on whatever branch it already has, including a package build.
 */
async function cleanStart(job) {
  const engine = jobEngine(job) || "opencode";
  if (!jobsRoot) throw new Error(cleanStartFailure("worktree", "The jobs directory must sit outside the checkout.", engine));
  const dir = jobWorktreePath(jobsRoot, job.id);
  const add = dir && worktreeAddArgs(dir, job.branch);
  if (!dir || !add) throw new Error(cleanStartFailure("branch", "The job branch is not a coder branch.", engine));
  mkdirSync(jobsRoot, { recursive: true });
  await sweepFailedWorktrees(true);
  try {
    await run("git", [...CLEAN_FETCH_ARGS], repo);
  } catch (err) {
    throw new Error(cleanStartFailure("fetch", err instanceof Error ? err.message : "fetch failed", engine));
  }
  let head = "";
  try {
    head = await run("git", ["rev-parse", "--abbrev-ref", "HEAD"], repo);
  } catch (err) {
    throw new Error(cleanStartFailure("branch", err instanceof Error ? err.message : "could not read HEAD", engine));
  }
  if (head !== job.branch) {
    const del = deleteLocalCoderBranchArgs(job.branch);
    if (del) {
      try {
        await run("git", del, repo);
      } catch {
        // Absent, or checked out somewhere else. worktree add reports that.
      }
    }
  }
  try {
    await run("git", add, repo);
  } catch (err) {
    throw new Error(cleanStartFailure("worktree", err instanceof Error ? err.message : "worktree add failed", engine));
  }
  workDir = dir;
  try {
    await run("npm", ["ci", "--prefer-offline"], dir);
  } catch (err) {
    throw new Error(cleanStartFailure("install", err instanceof Error ? err.message : "npm ci failed", engine));
  }
}

function linkSkills(job) {
  const root = join(homedir(), ".cache", "crok-coder", job.id);
  rmSync(root, { recursive: true, force: true });
  mkdirSync(root, { recursive: true });
  const linked = [];
  const source = workDir || repo;
  for (const slug of job.skills || []) {
    const meta = skillBySlug(slug);
    if (!meta) continue;
    const src = join(source, meta.path);
    if (!existsSync(join(src, "SKILL.md"))) continue;
    symlinkSync(src, join(root, slug));
    linked.push(slug);
  }
  return { root, linked };
}

let version = "";
let aiderVersion = "";
let current = null;
let logBuf = "";
let stopping = false;

/**
 * Forgejo API call. TLS verification stays on. `ca` is the optional CA file contents.
 * The credential is a header, never part of the URL or an error string.
 */
function forgejoApi(urlString, { method, credential, ca, body }) {
  const url = new URL(urlString);
  const payload = body === undefined ? "" : JSON.stringify(body);
  return new Promise((resolve, reject) => {
    let settled = false;
    const fail = (error) => {
      if (settled) return;
      settled = true;
      reject(error);
    };
    const ok = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    const headers = {
      accept: "application/json",
      authorization: `token ${credential}`,
    };
    if (payload) {
      headers["content-type"] = "application/json";
      headers["content-length"] = String(Buffer.byteLength(payload));
    }
    const options = {
      protocol: url.protocol,
      hostname: url.hostname,
      port: url.port || 443,
      path: `${url.pathname}${url.search}`,
      method,
      headers,
      rejectUnauthorized: true,
      timeout: 20_000,
    };
    if (ca) options.ca = ca;
    const req = httpsRequest(options, (res) => {
      const chunks = [];
      let size = 0;
      res.on("data", (chunk) => {
        size += chunk.length;
        if (size > 1_000_000) {
          req.destroy();
          fail(new Error("Forgejo response was too large."));
          return;
        }
        chunks.push(chunk);
      });
      res.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        let json = null;
        if (text) {
          try {
            json = JSON.parse(text);
          } catch {
            json = null;
          }
        }
        ok({ status: res.statusCode || 0, json });
      });
    });
    req.on("error", (err) => {
      fail(new Error(hideForgejoToken(err instanceof Error ? err.message : "Forgejo request failed", credential)));
    });
    req.on("timeout", () => {
      req.destroy();
      fail(new Error("Forgejo did not answer."));
    });
    if (payload) req.write(payload);
    req.end();
  });
}

function forgejoStatusError(status, json, credential) {
  const message =
    json && typeof json === "object" && !Array.isArray(json) && typeof json.message === "string" ? json.message : "";
  return hideForgejoToken(`Forgejo answered ${status}${message ? `: ${message}` : ""}`, credential)
    .replace(/\s+/g, " ")
    .slice(0, 300);
}

/** The level and owner categories the desk sent with the job. A job without them runs at level 1. */
function jobAutonomyOf(job) {
  const a = job && typeof job.autonomy === "object" && job.autonomy ? job.autonomy : {};
  return { level: cleanLevel(a.level), ownerCategories: cleanCategories(a.ownerCategories) };
}

/** Forgejo API base, credential and CA for statuses and comments. Null when Forgejo mode is not set up. */
function forgejoStatusAccess() {
  const collection = forgejoPullsCollection(process.env.CROK_FORGEJO_URL);
  if (!collection) return null;
  const credential = readTrim(process.env.CROK_FORGEJO_TOKEN_FILE || "/etc/crok/coder-forgejo.token");
  if (credential.length < 20) return null;
  const caFile = (process.env.CROK_FORGEJO_CA_FILE || "").trim();
  const ca = caFile && existsSync(caFile) ? readFileSync(caFile) : null;
  return { repoApi: collection.replace(/\/pulls$/, ""), credential, ca };
}

/**
 * After the pull request opens: mark it as needing the owner when it touches a flagged category, then run the
 * second review when CROK_CODER_REVIEW_MODEL is set. Neither step can fail the job; each one logs what it did.
 */
async function afterPullRequest(job, { dir, prUrl, files }) {
  const notes = [];
  const access = forgejoStatusAccess();
  let sha = "";
  try {
    sha = await run("git", ["rev-parse", "HEAD"], dir);
  } catch {
    sha = "";
  }
  const { ownerCategories } = jobAutonomyOf(job);
  const needOwner = ownerApprovalCategories(files, ownerCategories);
  if (needOwner.length) {
    if (access && /^[0-9a-f]{40}$/.test(sha)) {
      try {
        const res = await forgejoApi(`${access.repoApi}/statuses/${sha}`, {
          method: "POST",
          credential: access.credential,
          ca: access.ca,
          body: ownerRequiredStatusBody(needOwner),
        });
        notes.push(res.status >= 200 && res.status < 300 ? `owner approval required (${needOwner.join(", ")}): status posted` : `owner approval required: Forgejo answered ${res.status}`);
      } catch (err) {
        notes.push(`owner approval required: status not posted (${redactSecrets(err instanceof Error ? err.message : "error").slice(0, 120)})`);
      }
    } else {
      notes.push("owner approval required: status not posted (Forgejo mode is not set up)");
    }
  }
  const cfg = reviewConfig(process.env, jobModelId(job));
  if (!cfg.enabled) {
    notes.push(cfg.reason);
    return { notes, review: null };
  }
  let diff = "";
  try {
    diff = await run("git", ["diff", "origin/main...HEAD"], dir);
  } catch {
    diff = "";
  }
  const result = await reviewDiff(cfg, { task: job.task, diff }, (url, init) => fetch(url, init));
  notes.push(`second review (${cfg.model}): ${result.verdict}${cfg.blocking ? "" : " (advisory)"}`);
  const pr = prNumberFromUrl(prUrl);
  if (access && /^[0-9a-f]{40}$/.test(sha)) {
    try {
      await forgejoApi(`${access.repoApi}/statuses/${sha}`, {
        method: "POST",
        credential: access.credential,
        ca: access.ca,
        body: reviewStatusBody(result, cfg.blocking, prUrl),
      });
      if (pr) {
        await forgejoApi(`${access.repoApi}/issues/${pr}/comments`, {
          method: "POST",
          credential: access.credential,
          ca: access.ca,
          body: { body: reviewComment(result, cfg.blocking) },
        });
      }
    } catch (err) {
      notes.push(`second review not posted (${redactSecrets(err instanceof Error ? err.message : "error").slice(0, 120)})`);
    }
  } else {
    notes.push("second review not posted (Forgejo mode is not set up)");
  }
  return { notes, review: result };
}

async function publishForgejo(job, { stopped, dir, title, body }) {
  const origin = forgejoOrigin(process.env.CROK_FORGEJO_URL);
  const remote = forgejoRemoteName(process.env.CROK_FORGEJO_REMOTE);
  const push = remote ? forgejoPushArgs(job.branch, remote) : null;
  if (!origin || !push) throw new Error("Refusing to push that branch to Forgejo.");
  const credential = readTrim(process.env.CROK_FORGEJO_TOKEN_FILE || "/etc/crok/coder-forgejo.token");
  if (credential.length < 20) throw new Error("CROK_FORGEJO_TOKEN_FILE is missing or empty.");
  const caFile = (process.env.CROK_FORGEJO_CA_FILE || "").trim();
  let ca = null;
  if (caFile) {
    if (!existsSync(caFile)) throw new Error("CROK_FORGEJO_CA_FILE is missing.");
    ca = readFileSync(caFile);
  }
  const gitEnv = {
    ...process.env,
    GIT_TERMINAL_PROMPT: "0",
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: "http.extraHeader",
    GIT_CONFIG_VALUE_0: `Authorization: token ${credential}`,
  };
  if (caFile) gitEnv.GIT_SSL_CAINFO = caFile;
  await run("git", push, dir, gitEnv, credential);
  const createBody = forgejoCreatePullBody(job.branch, title, body, stopped);
  const collection = forgejoPullsCollection(process.env.CROK_FORGEJO_URL);
  if (!createBody || !collection) throw new Error("Refusing to open a pull request for that branch.");
  const head = forgejoHeadQuery(job.branch);
  let firstError = "";
  for (let attempt = 0; attempt <= PR_CREATE_RETRY_MS.length; attempt += 1) {
    try {
      const created = await forgejoApi(collection, { method: "POST", credential, ca, body: createBody });
      const view = forgejoPullView(created.json, job.branch);
      if (created.status >= 200 && created.status < 300 && view?.url) return view.url;
      throw new Error(forgejoStatusError(created.status, created.json, credential));
    } catch (err) {
      const text = err instanceof Error ? err.message : "Forgejo pull request failed";
      const safe = hideForgejoToken(text, credential).replace(/\s+/g, " ").slice(0, 300);
      if (!firstError) firstError = safe;
      console.error(`coder runner: Forgejo pull request failed (try ${attempt + 1}): ${safe}`);
      try {
        if (head) {
          const query = new URLSearchParams({ state: "open", limit: "20", head });
          const listed = await forgejoApi(`${collection}?${query.toString()}`, { method: "GET", credential, ca });
          const found = forgejoPullView(listed.json, job.branch);
          if (listed.status >= 200 && listed.status < 300 && found?.url) return found.url;
        }
      } catch {
        // No pull request yet.
      }
      if (attempt < PR_CREATE_RETRY_MS.length) await new Promise((resolve) => setTimeout(resolve, PR_CREATE_RETRY_MS[attempt]));
    }
  }
  throw new Error(prCreateFailureText(job.branch, firstError, "forgejo"));
}

async function publish(job, { stopped = false } = {}) {
  const dir = workDir;
  if (!dir) throw new Error("Refusing to publish outside a job worktree.");
  const head = await run("git", ["rev-parse", "--abbrev-ref", "HEAD"], dir);
  if (head !== job.branch) return "";
  const ahead = Number(await run("git", ["rev-list", "--count", "origin/main..HEAD"], dir)) || 0;
  const names = ahead > 0 ? await run("git", ["diff", "--name-only", "origin/main...HEAD"], dir) : "";
  const files = names.split("\n").map((line) => line.trim()).filter(Boolean);
  if (classifyChange({ onBranch: true, ahead, committedFiles: files }) !== "publish") return "";
  const push = pushArgs(job.branch);
  if (!push) throw new Error("Refusing to push that branch.");
  const title = job.task.split("\n")[0] || "Coder task";
  const label = engineLabel(job.engine);
  // Risk level and rollback plan first, so the body's length cap never cuts them (coder-pr-check.mjs reads them).
  const autonomy = jobAutonomyOf(job);
  const resolvedModel = jobModelId(job);
  const body = [
    coderRiskSection(files, { model: resolvedModel, labGpu: typeof job?.labGpu === "boolean" ? job.labGpu : undefined }),
    "",
    ...autonomySection(autonomy.level, ownerApprovalCategories(files, autonomy.ownerCategories)),
    "",
    "Queued from the Developer tab.",
    "",
    `Job ${job.id}.`,
    `Engine: ${label}.`,
    job.skills?.length ? `Skills: ${job.skills.join(", ")}.` : "No extra skill.",
    "",
    stopped ? stoppedEngineNote(label) : `The runner opened this pull request after ${label} finished. It is not merged.`,
  ].join("\n");
  if (coderForgeMode({ CROK_CODER_FORGE: process.env.CROK_CODER_FORGE }) === "forgejo") {
    return publishForgejo(job, { stopped, dir, title, body });
  }
  await run("git", push, dir);
  const create = prArgs(job.branch, title, body, { draft: stopped });
  if (!create) throw new Error("Refusing to open a pull request for that branch.");
  let firstError = "";
  for (let attempt = 0; attempt <= PR_CREATE_RETRY_MS.length; attempt += 1) {
    try {
      return await run("gh", create, dir);
    } catch (err) {
      const text = err instanceof Error ? err.message : "gh pr create failed";
      if (!firstError) firstError = text;
      console.error(`coder runner: gh pr create failed (try ${attempt + 1}): ${redactSecrets(text).replace(/\s+/g, " ").slice(0, 300)}`);
      try {
        const url = await run("gh", ["pr", "view", job.branch, "--json", "url", "--jq", ".url"], dir);
        if (url) return url;
      } catch {
        // No pull request yet.
      }
      if (attempt < PR_CREATE_RETRY_MS.length) await new Promise((resolve) => setTimeout(resolve, PR_CREATE_RETRY_MS[attempt]));
    }
  }
  throw new Error(prCreateFailureText(job.branch, firstError));
}

async function failJob(job, checkName, reason, extraLog = "") {
  const clean = redactSecrets(reason);
  const note = redactSecrets(extraLog).trim();
  const log = note ? `engine: ${checkName}\n${note.endsWith("\n") ? note : `${note}\n`}` : `engine: ${checkName}\n`;
  await post("finish", {
    id: job.id,
    ok: false,
    branch: job.branch,
    prUrl: "",
    checks: [{ name: checkName, status: "fail" }],
    summary: clean,
    error: clean,
    log,
  });
}

async function followChild(job, { command, args, env, checkName, modelId, attempt }) {
  const dir = workDir;
  if (!dir) throw new Error("Refusing to run outside a job worktree.");
  const readyId = modelId || jobModelId(job);
  let unsent = "";
  // Node's own fetch verifies TLS with NODE_EXTRA_CA_CERTS. Do not turn verification off.
  const gated = await withCoderModelReady({
    engine: checkName,
    modelId: readyId,
    env: process.env,
    timeoutSec: coderWarmTimeoutSec(process.env.CROK_CODER_WARM_TIMEOUT_SEC),
    fetchImpl: fetch,
    log: async (line) => {
      const text = redactSecrets(line.endsWith("\n") ? line : `${line}\n`);
      try {
        await post("log", { id: job.id, text });
      } catch (err) {
        unsent += text;
        console.error(redactSecrets(err instanceof Error ? err.message : "log post failed"));
      }
    },
    beat: async () => {
      const polled = await post("poll", { model: readyId });
      if (polled.job?.cancel && polled.job.id === job.id) return "cancel";
    },
    start: () => followChildSpawn(job, { command, args, env, checkName, modelId: readyId, attempt }),
  });
  if (!gated.ok) {
    await failJob(job, checkName, gated.error, unsent);
    return { keep: true, reissue: false };
  }
  return gated.value;
}

function rememberChildLog(dir, text) {
  if (!dir || !text.trim()) return;
  try {
    writeFileSync(coderChildLogPath(dir), clipChildOutput(text), { mode: 0o600 });
  } catch (err) {
    console.error(redactSecrets(err instanceof Error ? err.message : "child log was not written"));
  }
}

/** Runs the engine, then at most one reissue. `attempt` must grow or a failing child loops forever. */
async function runAttempts(job, start) {
  for (let attempt = 0; ; attempt += 1) {
    const result = await start(attempt);
    if (!result?.reissue || attempt >= 1) return result?.keep !== false;
    const line = "coder runner: reissuing the task once\n";
    console.error(line.trim());
    try {
      await post("log", { id: job.id, text: line });
    } catch (err) {
      console.error(redactSecrets(err instanceof Error ? err.message : "log post failed"));
    }
  }
}

async function followChildSpawn(job, { command, args, env, checkName, modelId, attempt }) {
  const dir = workDir;
  if (!dir) throw new Error("Refusing to run outside a job worktree.");
  logBuf = `engine: ${checkName}\nmodel: ${modelId}\n`;
  // The heartbeat drains logBuf every 5 s. `fullTail` keeps the whole recent
  // output so the reissue check, the desk error, and the child.log see it.
  let fullTail = logBuf;
  const filter = childOutputFilter();
  let startLine = "";
  let exitSignal = "";
  const child = spawn(command, args, { cwd: dir, env, stdio: ["ignore", "pipe", "pipe"], detached: true });
  current = { job, child, started: Date.now(), stop: () => stopTree(child) };
  const limitMs = coderJobTimeoutMs(modelId, process.env.CROK_CODER_JOB_TIMEOUT_MIN);
  let timedOut = false;
  const keep = (text) => {
    if (!text) return;
    const clean = redactSecrets(text);
    logBuf += clean;
    if (logBuf.length > 65_536) logBuf = logBuf.slice(-65_536);
    fullTail += clean;
    if (fullTail.length > 131_072) fullTail = fullTail.slice(-65_536);
  };
  const take = (chunk) => keep(filter.push(String(chunk)));
  child.stdout.on("data", take);
  child.stderr.on("data", take);
  let pumping = false;
  const beat = setInterval(() => {
    if (pumping) return;
    pumping = true;
    void (async () => {
      const text = logBuf;
      logBuf = "";
      try {
        const polled = await post("poll", { model: modelId });
        if (polled.job?.cancel && polled.job.id === job.id) stopTree(child);
        if (text) await post("log", { id: job.id, text });
      } catch (err) {
        if (text) logBuf = text + logBuf;
        console.error(redactSecrets(err instanceof Error ? err.message : "log post failed"));
      } finally {
        pumping = false;
      }
    })();
  }, 5_000);
  const outcome = await new Promise((resolve) => {
    let settled = false;
    let closeWait = null;
    const timer = setTimeout(() => {
      timedOut = true;
      const line = `coder runner: ${coderJobTimeoutText(modelId, limitMs)} Stopping the engine.`;
      console.error(line);
      keep(`${line}\n`);
      stopTree(child);
    }, limitMs);
    const finish = (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (closeWait) clearTimeout(closeWait);
      clearInterval(beat);
      resolve(code);
    };
    // A tool the engine started can keep the output pipe open after the engine exits.
    // Wait briefly for "close", then stop the group and use the exit status.
    child.on("exit", (code, signal) => {
      exitSignal = typeof signal === "string" ? signal : "";
      closeWait = setTimeout(() => {
        signalTree(child, "SIGKILL");
        finish(code);
      }, CLOSE_GRACE_MS);
    });
    child.on("close", (code, signal) => {
      if (typeof signal === "string") exitSignal = signal;
      finish(code);
    });
    child.on("error", (spawned) => {
      startLine = spawnFailureText(command, errorCode(spawned));
      keep(`${startLine}\n`);
      finish(1);
    });
  });
  current = null;
  keep(filter.flush());
  if (timedOut && !startLine) startLine = coderJobTimeoutText(modelId, limitMs);
  const rawCode = typeof outcome === "number" ? outcome : null;
  const exitLine = coderChildExitLine({ code: rawCode, signal: exitSignal || null });
  console.error(exitLine);
  keep(`${exitLine}\n`);
  let prUrl = "";
  let statusShort = "";
  let change = "no-commits";
  let inspectError = "";
  let dirtyCount = 0;
  let blockedSummary = "";
  try {
    statusShort = await run("git", ["status", "--porcelain=v1", "--untracked-files=all"], dir);
    if (!stopping) {
      const head = await run("git", ["rev-parse", "--abbrev-ref", "HEAD"], dir);
      const onBranch = head === job.branch;
      let ahead = 0;
      let files = [];
      if (onBranch) {
        ahead = Number(await run("git", ["rev-list", "--count", "origin/main..HEAD"], dir)) || 0;
        if (ahead > 0) {
          const names = await run("git", ["diff", "--name-only", "origin/main...HEAD"], dir);
          files = names.split("\n").map((line) => line.trim()).filter(Boolean);
        }
      }
      if (!onBranch) {
        inspectError = "The job worktree left its branch. Nothing was committed or pushed.";
      } else {
        const dirty = changedWorkPaths(statusShort);
        const blocked = [...dirty, ...files].filter((path) => isProtectedJobPath(path));
        if (blocked.length) {
          blockedSummary = protectedChangeSummary(blocked);
        } else if (dirty.length) {
          const staged = stageAllowedArgs(dirty);
          if (!staged.ok) blockedSummary = protectedChangeSummary(staged.blocked);
          else if (staged.args.length) {
            await run("git", staged.args, dir);
            await run("git", runnerCommitArgs(job.task), dir);
            statusShort = await run("git", ["status", "--porcelain=v1", "--untracked-files=all"], dir);
            ahead = Number(await run("git", ["rev-list", "--count", "origin/main..HEAD"], dir)) || 0;
            const names = ahead > 0 ? await run("git", ["diff", "--name-only", "origin/main...HEAD"], dir) : "";
            files = names.split("\n").map((line) => line.trim()).filter(Boolean);
          }
        }
        dirtyCount = dirtyWorkPaths(statusShort).length;
      }
      change = classifyChange({ onBranch, ahead, committedFiles: files });
    }
  } catch (err) {
    if (!stopping) inspectError = err instanceof Error ? err.message : "Could not read the job branch.";
  }
  let publishError = "";
  let suggestOnly = null;
  let afterNotes = [];
  const plan0 = runnerPlan(jobAutonomyOf(job).level);
  if (!blockedSummary && shouldPublishChange({ stopping, inspectError, change }) && !plan0.openPullRequest) {
    // Level 0, suggest only: keep the change on this checkout and put the diff in the job log. No push.
    let diff = "";
    let names = [];
    try {
      names = (await run("git", ["diff", "--name-only", "origin/main...HEAD"], dir)).split("\n").map((l) => l.trim()).filter(Boolean);
      diff = await run("git", ["diff", "origin/main...HEAD"], dir);
    } catch {
      diff = "";
    }
    suggestOnly = { files: names.length };
    logBuf += redactSecrets(`suggest only: the diff below was not pushed\n${redactSecrets(diff).slice(0, 6000)}\n`);
  } else if (!blockedSummary && shouldPublishChange({ stopping, inspectError, change })) {
    try {
      // A stopped engine (limit, cancel, crash) with real commits still gets a draft pull request.
      prUrl = await publish(job, { stopped: rawCode !== 0 || Boolean(exitSignal) });
    } catch (err) {
      publishError = err instanceof Error ? err.message : "The pull request was not opened.";
    }
    if (prUrl) {
      let names = [];
      try {
        names = (await run("git", ["diff", "--name-only", "origin/main...HEAD"], dir)).split("\n").map((l) => l.trim()).filter(Boolean);
      } catch {
        names = [];
      }
      try {
        afterNotes = (await afterPullRequest(job, { dir, prUrl, files: names })).notes;
      } catch (err) {
        afterNotes = [`after pull request: ${redactSecrets(err instanceof Error ? err.message : "error").slice(0, 160)}`];
      }
      for (const note of afterNotes) logBuf += redactSecrets(`${note}\n`);
      if (plan0.requestStaging) logBuf += redactSecrets("staging deploy requested after merge; a person approves and runs it (never production)\n");
    }
  }
  const exitCode = rawCode === null ? 1 : rawCode;
  const engine = jobEngine(job) || checkName;
  const childLog = fullTail;
  const reissue = shouldReissueCoderTask({
    attempt: attempt ?? 0,
    exitCode,
    signal: exitSignal || null,
    stopping,
    change,
    blocked: Boolean(blockedSummary),
    inspectError,
    log: childLog,
  });
  if (reissue) {
    rememberChildLog(dir, childLog);
    try {
      if (logBuf) await post("log", { id: job.id, text: logBuf });
    } catch (err) {
      console.error(redactSecrets(err instanceof Error ? err.message : "log post failed"));
    }
    logBuf = "";
    return { keep: true, reissue: true };
  }
  let plan = coderRunFinish({
    exitCode,
    stopping,
    change,
    inspectError,
    prUrl,
    publishError,
    startLine,
    engine,
    dirtyCount,
    blockedSummary,
    signal: exitSignal || null,
    log: childLog,
  });
  if (suggestOnly && exitCode === 0 && !stopping && !inspectError) {
    plan = { ok: true, summary: suggestOnlySummary(suggestOnly.files), error: "", logAlways: true, changeFailed: false };
  } else if (plan.ok && plan0.requestStaging && prUrl) {
    plan = { ...plan, summary: `${plan.summary} Staging deploy requested after merge.`.trim() };
  }
  const log = [logBuf.trimEnd(), jobStatusLog(statusShort, plan.logAlways)].filter(Boolean).join("\n");
  logBuf = "";
  if (!plan.ok) rememberChildLog(dir, [fullTail.trimEnd(), jobStatusLog(statusShort, plan.logAlways)].filter(Boolean).join("\n"));
  const checks = [{ name: checkName, status: exitCode === 0 ? "pass" : "fail" }, ...parseCrokChecks(fullTail)];
  if (plan.changeFailed) checks.push({ name: "change", status: "fail" });
  if (prUrl) checks.push({ name: "pull-request", status: "pass" });
  else if (!plan.ok && plan.error.includes("pull request")) checks.push({ name: "pull-request", status: "fail" });
  await post("finish", {
    id: job.id,
    ok: plan.ok,
    branch: job.branch,
    prUrl,
    checks,
    summary: plan.summary,
    error: plan.error,
    log,
  });
  return { keep: !plan.ok, reissue: false };
}

async function runOpenCode(job) {
  const modelId = jobModelId(job);
  const { root, linked } = linkSkills(job);
  const prompt = coderPrompt({ id: job.id, task: job.task, skills: linked });
  const args = opencodeArgs(prompt);
  if (!argsStayNarrow(args)) {
    await failJob(job, "opencode", "Refusing the OpenCode command.");
    return true;
  }
  const overlay = opencodeRunConfig(linked, root, modelId);
  if (overlay.model !== coderChildModel("opencode", modelId)) {
    await failJob(job, "opencode", "OpenCode was not started. The model is not on the allowlist.");
    return true;
  }
  const env = coderChildEnv(process.env, {
    OPENCODE_DISABLE_EXTERNAL_SKILLS: "1",
    OPENCODE_DISABLE_CLAUDE_CODE_SKILLS: "1",
    OPENCODE_CONFIG_CONTENT: JSON.stringify(overlay),
  });
  return runAttempts(job, (attempt) => followChild(job, { command: "opencode", args, env, checkName: "opencode", modelId, attempt }));
}

async function runAider(job) {
  const modelId = jobModelId(job);
  const childModel = coderChildModel("aider", modelId);
  const gateway = cleanGatewayBase(process.env.OLLAMA_API_BASE);
  if (!gateway) {
    await failJob(job, "aider", "Aider was not started. Missing gateway environment: OLLAMA_API_BASE.");
    return true;
  }
  if (!aiderCaBundleReady(coderCaBundlePath(process.env), existsSync)) {
    console.error(aiderCaBundleJournal());
    await failJob(job, "aider", aiderCaBundleSummary());
    return true;
  }
  const skills = Array.isArray(job.skills) ? job.skills : [];
  const readFiles = aiderReadFiles(workDir, skills).filter((path) => existsSync(path));
  const message = aiderMessage({ id: job.id, task: job.task, skills });
  const args = aiderArgs({
    message,
    readFiles,
    apiBase: gateway,
    testCmd: aiderTestCommand(job.task),
    model: childModel,
  });
  if (!args || !argsStayNarrow(args)) {
    await failJob(job, "aider", "Aider was not started. The command was refused.");
    return true;
  }
  // OLLAMA_API_KEY, SSL_CERT_FILE, and REQUESTS_CA_BUNDLE are set for this process only.
  const env = aiderChildEnv(process.env, gateway);
  if (!env) {
    await failJob(job, "aider", "Aider was not started. Missing gateway environment: OLLAMA_API_BASE.");
    return true;
  }
  return runAttempts(job, (attempt) => followChild(job, { command: "aider", args, env, checkName: "aider", modelId, attempt }));
}

async function finishWorktree(job, keep) {
  const dir = workDir;
  if (!dir) return;
  workDir = "";
  if (keep) {
    markFailed(dir);
    return;
  }
  await discardWorktree(dir);
  try {
    unlinkSync(failedWorktreeMarker(dir));
  } catch {
    // No failure marker on a job that succeeded.
  }
  try {
    const head = await run("git", ["rev-parse", "--abbrev-ref", "HEAD"], repo);
    const del = deleteLocalCoderBranchArgs(job.branch);
    if (del && head !== job.branch) await run("git", del, repo);
  } catch {
    // The checkout is on that branch, so the branch stays.
  }
}

async function runJob(job) {
  const engine = jobEngine(job);
  if (!engine) {
    await failJob(job, "opencode", "That engine is not available.");
    return;
  }
  let keep = true;
  activeJobId = String(job.id || "");
  lostJobId = "";
  const stopBeat = startJobBeat(job);
  try {
    try {
      await cleanStart(job);
    } catch (err) {
      const reason = err instanceof Error ? err.message : "The checkout was not ready.";
      await failJob(job, engine, reason);
      return;
    }
    keep = (engine === "aider" ? await runAider(job) : await runOpenCode(job)) === true;
  } finally {
    stopBeat();
    await finishWorktree(job, keep);
    activeJobId = "";
  }
}

async function tick() {
  if (stopping) return;
  if (!current && !workDir) {
    try {
      await sweepFailedWorktrees(false);
    } catch (err) {
      console.error(redactSecrets(err instanceof Error ? err.message : "worktree sweep failed"));
    }
  }
  const polled = await post("poll", {});
  if (current) return;
  if (polled.busy && !polled.job?.fresh) {
    if (polled.job) {
      const checkName = polled.job.engine === "aider" ? "aider" : "opencode";
      await post("finish", {
        id: polled.job.id,
        ok: false,
        branch: polled.job.branch,
        prUrl: "",
        checks: [{ name: checkName, status: "fail" }],
        summary: "",
        error: "The runner restarted during this job.",
        log: `engine: ${checkName}\n`,
      });
    }
    return;
  }
  if (polled.job?.fresh) {
    try {
      await runJob(polled.job);
    } catch (err) {
      try {
        const checkName = polled.job.engine === "aider" ? "aider" : "opencode";
        await post("finish", {
          id: polled.job.id,
          ok: false,
          branch: polled.job.branch,
          prUrl: "",
          checks: [{ name: checkName, status: "fail" }],
          summary: "",
          error: err instanceof Error ? err.message : "The job did not start.",
          log: `engine: ${checkName}\n`,
        });
      } catch {
        // The job was already reported, or the desk refused a second finish.
      }
    }
  }
}

async function commandVersion(cmd) {
  try {
    const text = await run(cmd, ["--version"], repo);
    return text.split("\n")[0]?.slice(0, 40) || "";
  } catch (err) {
    const code = err && typeof err === "object" && "code" in err && typeof err.code === "string" ? err.code : "error";
    console.error(`coder runner: ${spawnFailureText(cmd, code)}`);
    return "";
  }
}

/** Names a missing binary or gateway variable. Values are not printed. */
async function selfCheck() {
  const missing = missingGatewayEnv(process.env);
  if (missing.length) console.error(`coder runner: missing gateway environment: ${missing.join(", ")}`);
  const aiderMissing = missingAiderGateway(process.env);
  if (aiderMissing.length) console.error(`coder runner: missing gateway environment: ${aiderMissing.join(", ")}`);
  if (!aiderCaBundleReady(coderCaBundlePath(process.env), existsSync)) console.error(aiderCaBundleJournal());
  if (coderForgeMode({ CROK_CODER_FORGE: process.env.CROK_CODER_FORGE }) === "forgejo") {
    if (!forgejoOrigin(process.env.CROK_FORGEJO_URL)) console.error("coder runner: CROK_FORGEJO_URL is not the Forgejo host.");
    if (!forgejoRemoteName(process.env.CROK_FORGEJO_REMOTE)) console.error("coder runner: CROK_FORGEJO_REMOTE is not a remote name.");
    const credentialFile = process.env.CROK_FORGEJO_TOKEN_FILE || "/etc/crok/coder-forgejo.token";
    if (readTrim(credentialFile).length < 20) console.error("coder runner: CROK_FORGEJO_TOKEN_FILE is missing or empty.");
    const caFile = (process.env.CROK_FORGEJO_CA_FILE || "").trim();
    if (caFile && !existsSync(caFile)) console.error("coder runner: CROK_FORGEJO_CA_FILE is missing.");
  }
  version = await commandVersion("opencode");
  aiderVersion = await commandVersion("aider");
  if (coderForgeMode({ CROK_CODER_FORGE: process.env.CROK_CODER_FORGE }) !== "forgejo") {
    await commandVersion("gh");
  }
}

async function loop() {
  await selfCheck();
  for (;;) {
    if (stopping) return;
    try {
      await tick();
    } catch (err) {
      console.error(redactSecrets(err instanceof Error ? err.message : "poll failed"));
    }
    await new Promise((resolve) => setTimeout(resolve, current ? 5_000 : POLL_MS));
  }
}

process.on("SIGTERM", () => {
  stopping = true;
  current?.stop();
});

loop();
