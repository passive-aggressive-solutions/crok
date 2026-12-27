import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { after, beforeEach, describe, it } from "node:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { CODER_SKILLS } from "./coder-skills.ts";
import {
  CLEAN_DETACH_ARGS,
  CLEAN_FETCH_ARGS,
  CLEAN_RESET_ARGS,
  CLEAN_UNTRACKED_ARGS,
  CoderDeskError,
  GENERATED_ONLY_SUMMARY,
  LIST_LOCAL_CODER_BRANCHES_ARGS,
  NO_CHANGE_SUMMARY,
  STATUS_LOG_MAX,
  argsStayNarrow,
  authenticateRunner,
  blockedSkillSlug,
  changedWorkPaths,
  classifyChange,
  cleanStartFailure,
  coderJobsRoot,
  dirtyWorkPaths,
  failedWorktreeMarker,
  isProtectedJobPath,
  jobWorktreePath,
  protectedChangeSummary,
  runnerCommitArgs,
  shouldDropFailedWorktree,
  stageAllowedArgs,
  worktreeAddArgs,
  JOB_WORKTREE_KEEP_MS,
  coderChildEnv,
  coderPrompt,
  coderRunFinish,
  createJobBranchArgs,
  credentialScopeOk,
  deleteLocalCoderBranchArgs,
  deskAccess,
  hashToken,
  isGeneratedJobFile,
  jobStatusLog,
  licenseAllowsVendor,
  missingGatewayEnv,
  AIDER_MODEL,
  CODER_ENGINES,
  CODER_MODEL_ALLOWLIST,
  CODER_TIERS,
  CODER_TIER_MODELS,
  CODER_WARM_TIMEOUT_DEFAULT_SEC,
  CODER_WARM_TIMEOUT_MAX_SEC,
  CODER_WARM_TIMEOUT_MIN_SEC,
  AIDER_EDIT_FORMAT,
  CODER_CHILD_LOG_MAX,
  CODER_CONTEXT_TOKENS,
  CODER_OUTPUT_TOKENS,
  CODER_QWEN4_CODE_CONTEXT_TOKENS,
  CODER_STRATA_FLASH_CONTEXT_TOKENS,
  CODER_STRATA_QWEN4_CONTEXT_TOKENS,
  CODER_DEFAULT_TIER,
  CODER_OPT_IN_TIERS,
  cleanTier,
  CODER_MODEL_LIMITS,
  CODER_PROVIDER_MAX_RETRIES,
  CODER_PROVIDER_TIMEOUT_MS,
  aiderArgs,
  aiderEditFormat,
  aiderModelArg,
  clipChildOutput,
  coderChildExitLine,
  coderChildLogPath,
  coderDeskError,
  coderWarmShouldWait,
  coderChildModel,
  coderJobModelId,
  coderModelAllowed,
  coderWarmTimeoutSec,
  modelForTier,
  withCoderModelReady,
  opencodeProviderConfig,
  opencodeRunConfig,
  shouldReissueCoderTask,
  DEFAULT_CODER_CA_BUNDLE,
  aiderCaBundleJournal,
  aiderCaBundleReady,
  aiderCaBundleSummary,
  aiderChildEnv,
  coderCaBundlePath,
  aiderReadFiles,
  aiderTestCommand,
  cleanEngine,
  cleanGatewayBase,
  noChangeSummary,
  opencodeArgs,
  uncommittedSummary,
  prArgs,
  publicCrokUrl,
  pushArgs,
  coderForgeMode,
  forgejoCreatePullBody,
  forgejoHeadQuery,
  forgejoOrigin,
  forgejoPullsCollection,
  forgejoPullView,
  forgejoPushArgs,
  forgejoRemoteName,
  hideForgejoToken,
  safePrUrl,
  redactSecrets,
  shouldPublishChange,
  skillOverlay,
  spawnFailureText,
  coderJobTimeoutMs,
  coderJobTimeoutText,
  coderTierForModel,
  PR_CREATE_RETRY_MS,
  childOutputFilter,
  dropProgressFrames,
  prCreateFailureText,
  stoppedEngineNote,
} from "./coder-desk-core.ts";
import {
  appendLog,
  cancelJob,
  claimNext,
  cleanActiveJobId,
  sweepStaleRunning,
  createCredential,
  finishJob,
  readDesk,
  runnerByHash,
  setSkillEnabled,
  submitJob,
} from "./coder-desk-store.ts";

const root = join(import.meta.dirname, "..", "..");
const read = (path: string) => readFileSync(join(root, path), "utf8");

/** OpenCode's last matching bash rule. A trailing space and star makes arguments optional. */
function bashMatch(text: string, pattern: string): boolean {
  const str = text.replaceAll("\\", "/");
  let escaped = pattern
    .replaceAll("\\", "/")
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replaceAll("*", ".*")
    .replaceAll("?", ".");
  if (escaped.endsWith(" .*")) escaped = `${escaped.slice(0, -3)}( .*)?`;
  return new RegExp(`^${escaped}$`, "s").test(str);
}
const owner = { signedIn: true, installOps: true, userId: "doug" };
const staff = { signedIn: true, installOps: false, userId: "ada" };

let db: PGlite | undefined;
let q: <T = Record<string, unknown>>(text: string, params?: unknown[]) => Promise<T[]> = async () => [];

beforeEach(async () => {
  if (!db) {
    db = new PGlite();
    const pg = db;
    q = async (text, params) => (await pg.query(text, params)).rows as never;
    await pg.exec(read("migrations/0159_coder_desk.sql"));
    await pg.exec(read("migrations/0160_coder_engine.sql"));
    const tierSql = read("migrations/0236_lab_gpu_coder_tier.sql")
      .split("\n")
      .filter((line) => !line.trim().toLowerCase().startsWith("set local"))
      .join("\n");
    await pg.exec(tierSql);
    const qwen4Sql = read("migrations/0285_coder_qwen4_code_tier.sql")
      .split("\n")
      .filter((line) => !line.trim().toLowerCase().startsWith("set local"))
      .join("\n");
    await pg.exec(qwen4Sql);
    const strataSql = read("migrations/0288_coder_strata_tiers.sql")
      .split("\n")
      .filter((line) => !line.trim().toLowerCase().startsWith("set local"))
      .join("\n");
    await pg.exec(strataSql);
  }
  await db.exec(
    `delete from coder_jobs;
     delete from coder_credentials;
     delete from coder_skill_flags;
     update coder_runner
        set credential_id = '', seen_at = null, state = 'idle', model = '', host_label = '',
            opencode_version = '', aider_version = '', job_id = ''
      where id = 1`,
  );
});

after(async () => {
  await db?.close();
});

describe("who may use the Developer desk", () => {
  it("refuses a signed-out caller and a signed-in person who is not an Owner or Admin", () => {
    assert.deepEqual(deskAccess({ signedIn: false, installOps: false }), { ok: false, status: 401 });
    assert.deepEqual(deskAccess(staff), { ok: false, status: 403 });
    assert.deepEqual(deskAccess(owner), { ok: true });
  });

  it("does not write a job for someone who is not an Owner or Admin", async () => {
    await assert.rejects(
      () => submitJob(q, staff, { task: "Change the header.", skills: [] }),
      (err: unknown) => err instanceof CoderDeskError && err.status === 403,
    );
    await assert.rejects(
      () => readDesk(q, staff),
      (err: unknown) => err instanceof CoderDeskError && err.status === 403,
    );
    const rows = await q<{ n: number }>(`select count(*)::int as n from coder_jobs`);
    assert.equal(Number(rows[0]?.n), 0);
  });

  it("the page and the server functions stay behind the install check", () => {
    const page = read("src/components/deploys-page.tsx");
    const desk = read("src/lib/coder-desk.ts");
    const api = read("src/routes/api/coder-runner.ts");
    const ui = read("src/components/coder-desk.tsx");
    assert.match(page, /label: "Developer"/);
    assert.match(page, /CoderDesk/);
    assert.match(desk, /authMiddleware/);
    assert.match(desk, /installOps/);
    assert.equal((desk.match(/createServerFn\(/g) ?? []).length, (desk.match(/\.middleware\(\[authMiddleware\]\)/g) ?? []).length);
    assert.match(api, /authorizeRoute\(/);
    assert.match(api, /deniedResponse\(auth\.status\)/);
    assert.doesNotMatch(api, /sessionUserId/);
    assert.match(ui, /formatDeviceStamp\(iso\)/);
    assert.doesNotMatch(ui, /timeZone/);
    assert.doesNotMatch(ui, /\bUTC\b/);
    assert.match(ui, /job\.error/);
    assert.match(ui, /id="coder-engine"/);
    assert.match(ui, /id="coder-tier"/);
    assert.match(ui, /coder-tier-big-note/);
    assert.match(ui, /engineWord\(job\.engine\)/);
    assert.match(ui, /data\.runner\.aiderVersion/);
    assert.match(desk, /z\.enum\(\["opencode", "aider"\]\)/);
  });
});

describe("runner credential scope", () => {
  it("accepts only the coder scope, and a revoked row is refused", () => {
    assert.equal(credentialScopeOk(["coder"]), true);
    assert.equal(credentialScopeOk(["coder", "deploy"]), false);
    assert.equal(credentialScopeOk([]), false);
    assert.equal(credentialScopeOk(null), false);
    assert.deepEqual(authenticateRunner(null), { ok: false, status: 401 });
    assert.deepEqual(authenticateRunner({ id: "1", scopes: ["coder"], revokedAt: "2026-10-29T00:00:00.000Z" }), {
      ok: false,
      status: 401,
    });
    assert.deepEqual(authenticateRunner({ id: "1", scopes: ["coder", "deploy"], revokedAt: null }), {
      ok: false,
      status: 403,
    });
    assert.deepEqual(authenticateRunner({ id: "1", scopes: ["coder"], revokedAt: null }), { ok: true, id: "1" });
  });

  it("stores a hash and a prefix, and a wider scope does not pass the gate", async () => {
    const minted = await createCredential(q, owner, { label: "the coder container" });
    const rows = await q<{ token_hash: string; token_prefix: string; scopes: string[] }>(
      `select token_hash, token_prefix, scopes from coder_credentials`,
    );
    assert.equal(rows[0]?.token_hash, hashToken(minted.token));
    assert.equal(JSON.stringify(rows).includes(minted.token), false);
    assert.equal(minted.token.startsWith(rows[0]!.token_prefix), true);
    const found = await runnerByHash(q, hashToken(minted.token));
    assert.deepEqual(authenticateRunner(found), { ok: true, id: found?.id });

    await q(`update coder_credentials set scopes = array['coder','deploy']::text[] where id = $1`, [found?.id]);
    const wide = await runnerByHash(q, hashToken(minted.token));
    assert.deepEqual(authenticateRunner(wide), { ok: false, status: 403 });
  });
});

describe("one job at a time", () => {
  it("keeps the second job queued until the first finishes", async () => {
    const cred = await createCredential(q, owner, { label: "the coder container" });
    const first = await submitJob(q, owner, { task: "First change.", skills: ["crok-review"] });
    const second = await submitJob(q, owner, { task: "Second change.", skills: [] });
    const beat = { model: "qwen3-coder:30b", version: "1.19.5", host: "coder-host" };
    const claimed = await claimNext(q, cred.id, beat);
    assert.equal(claimed.job?.id, first.id);
    assert.equal(claimed.job?.fresh, true);
    assert.deepEqual(claimed.job?.skills, ["crok-review"]);
    const again = await claimNext(q, cred.id, beat);
    assert.equal(again.job?.id, first.id);
    assert.equal(again.job?.fresh, false);
    assert.equal(again.busy, true);
    const other = await claimNext(q, "someone-else", beat);
    assert.equal(other.job, null);
    assert.equal(other.busy, true);
    const waiting = await q<{ id: string; status: string }>(`select id, status from coder_jobs order by created_at`);
    assert.deepEqual(
      waiting.map((row) => row.status),
      ["running", "queued"],
    );
    await finishJob(q, cred.id, {
      id: first.id,
      ok: true,
      branch: first.branch,
      prUrl: "https://github.com/passive-aggressive-solutions/crok/pull/12",
      checks: [{ name: "opencode", status: "pass" }],
      summary: "done",
      error: "",
      log: "",
    });
    const next = await claimNext(q, cred.id, beat);
    assert.equal(next.job?.id, second.id);
    assert.equal(next.job?.fresh, true);
    const model = await q<{ model: string }>(`select model from coder_runner where id = 1`);
    assert.equal(model[0]?.model, "qwen3-coder:30b");
  });

  it("cancels a queued job immediately and a running job when the runner reports back", async () => {
    const cred = await createCredential(q, owner, { label: "the coder container" });
    const queued = await submitJob(q, owner, { task: "Wait.", skills: [] });
    await assert.rejects(() => cancelJob(q, staff, queued.id), (err: unknown) => err instanceof CoderDeskError && err.status === 403);
    assert.equal((await cancelJob(q, owner, queued.id)).status, "cancelled");
    const running = await submitJob(q, owner, { task: "Run.", skills: [] });
    const claimed = await claimNext(q, cred.id, { model: "qwen3-coder:30b", version: "1.19.5", host: "coder-host" });
    assert.equal(claimed.job?.id, running.id);
    assert.equal((await cancelJob(q, owner, running.id)).status, "running");
    const seen = await claimNext(q, cred.id, { model: "qwen3-coder:30b", version: "1.19.5", host: "coder-host" });
    assert.equal(seen.job?.cancel, true);
    const done = await finishJob(q, cred.id, {
      id: running.id,
      ok: true,
      branch: running.branch,
      prUrl: "",
      checks: [],
      summary: "stopped",
      error: "",
      log: "",
    });
    assert.equal(done.status, "cancelled");
  });

  it("does not claim the next job for a runner that is still working a failed one", async () => {
    const cred = await createCredential(q, owner, { label: "the coder container" });
    const first = await submitJob(q, owner, { task: "Long setup.", skills: [] });
    const second = await submitJob(q, owner, { task: "Next in line.", skills: [] });
    const beat = { model: "qwen3-coder:30b", version: "1.19.5", host: "coder-host" };
    const claimed = await claimNext(q, cred.id, beat);
    assert.equal(claimed.job?.id, first.id);
    const alive = await claimNext(q, cred.id, beat, { activeJobId: first.id });
    assert.equal(alive.job?.id, first.id);
    assert.equal(alive.lost, undefined);
    await q(`update coder_jobs set started_at = now() - interval '10 minutes' where id = $1`, [first.id]);
    await q(`update coder_runner set seen_at = now() - interval '10 minutes' where id = 1`);
    await sweepStaleRunning(q);
    const lost = await claimNext(q, cred.id, beat, { activeJobId: first.id });
    assert.equal(lost.lost, true);
    assert.equal(lost.job, null);
    const rows = await q<{ id: string; status: string }>(`select id, status from coder_jobs order by created_at`);
    assert.deepEqual(
      rows.map((row) => row.status),
      ["failed", "queued"],
    );
    const idle = await claimNext(q, cred.id, beat);
    assert.equal(idle.job?.id, second.id);
    assert.equal(idle.job?.fresh, true);
  });

  it("the runner beats through setup and publish, names its job, and times out a desk call", () => {
    const runner = read("scripts/coder-runner.mjs");
    assert.match(runner, /signal: AbortSignal\.timeout\(POST_TIMEOUT_MS\)/);
    assert.match(runner, /op === "poll" && activeJobId \? \{ jobId: activeJobId \}/);
    const jobBody = runner.slice(runner.indexOf("async function runJob"));
    const beatAt = jobBody.indexOf("startJobBeat(job)");
    const cleanAt = jobBody.indexOf("await cleanStart(job)");
    const stopAt = jobBody.indexOf("stopBeat()");
    const finishAt = jobBody.indexOf("await finishWorktree(job, keep)");
    assert.ok(beatAt > 0 && cleanAt > beatAt && stopAt > cleanAt && finishAt > stopAt);
    assert.match(read("src/routes/api/coder-runner.ts"), /activeJobId: cleanActiveJobId\(body\.jobId\)/);
  });

  it("ignores an active job id that is not a job id", () => {
    assert.equal(cleanActiveJobId("not-a-job"), "");
    assert.equal(cleanActiveJobId(42), "");
    assert.equal(cleanActiveJobId(" 0F0E0D0C-0000-4000-8000-000000000001 "), "0f0e0d0c-0000-4000-8000-000000000001");
  });

  it("turns a skill off and then refuses it on a new job", async () => {
    await setSkillEnabled(q, owner, { slug: "frontend-design", enabled: false });
    await assert.rejects(
      () => submitJob(q, owner, { task: "Restyle the header.", skills: ["frontend-design"] }),
      (err: unknown) => err instanceof CoderDeskError && err.status === 400,
    );
    const desk = await readDesk(q, owner);
    assert.equal(desk.skills.find((skill) => skill.slug === "frontend-design")?.enabled, false);
    assert.equal(desk.skills.find((skill) => skill.slug === "crok-review")?.enabled, true);
    assert.equal(desk.skills.find((skill) => skill.slug === "crok-change")?.enabled, true);
  });
});

describe("log redaction", () => {
  it("hides bearer values and leaves ordinary sentences alone", () => {
    const raw = [
      "Bearer crok_coder_abcdefghijklmnopqrstuvwxyz012345",
      "token=ghp_abcdefghijklmnopqrstuvwxyz",
      "OLLAMA_GATEWAY_TOKEN=gateway-value",
      "The task says not to paste a credential.",
    ].join("\n");
    const clean = redactSecrets(raw);
    assert.match(clean, /Bearer \[redacted\]/);
    assert.match(clean, /token=\[redacted\]/);
    assert.match(clean, /OLLAMA_GATEWAY_TOKEN=\[redacted\]/);
    assert.doesNotMatch(clean, /abcdefghijklmnopqrstuvwxyz012345/);
    assert.doesNotMatch(clean, /ghp_abcdefghijklmnopqrstuvwxyz/);
    assert.doesNotMatch(clean, /gateway-value/);
    assert.match(clean, /The task says not to paste a credential\./);
  });

  it("stores the redacted tail", async () => {
    const cred = await createCredential(q, owner, { label: "the coder container" });
    const job = await submitJob(q, owner, { task: "Look at the log.", skills: [] });
    await claimNext(q, cred.id, { model: "qwen3-coder:30b", version: "1.19.5", host: "coder-host" });
    const marker = `crok_coder_${"b".repeat(24)}`;
    await appendLog(q, cred.id, job.id, `Authorization: Bearer ${marker}\nEdited a file.`);
    const rows = await q<{ log_text: string }>(`select log_text from coder_jobs where id = $1`, [job.id]);
    assert.match(rows[0]?.log_text ?? "", /redacted/);
    assert.match(rows[0]?.log_text ?? "", /Edited a file/);
    assert.doesNotMatch(rows[0]?.log_text ?? "", new RegExp("b".repeat(24)));
  });
});

describe("the OpenCode command stays narrow", () => {
  it("uses crok-headless, allows only the selected skills, and will not push main", () => {
    const id = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
    const prompt = coderPrompt({ id, task: "Do not merge this.", skills: ["frontend-design"] });
    const args = opencodeArgs(prompt);
    assert.deepEqual(args.slice(0, 4), ["run", "--agent", "crok-headless", "--"]);
    assert.equal(args.includes("--auto"), false);
    assert.equal(argsStayNarrow(args), true);
    assert.match(prompt, /already on branch coder\/aaaaaaaa/);
    assert.match(prompt, /runner commits allowed files/);
    assert.doesNotMatch(prompt, /checkout -b/);
    assert.match(prompt, /src\/routeTree\.gen\.ts/);
    const overlay = skillOverlay(["frontend-design"], "/tmp/crok-skills");
    const skill = overlay.agent["crok-headless"].permission.skill;
    assert.deepEqual(Object.keys(skill), ["*", "frontend-design"]);
    assert.equal(skill["*"], "deny");
    assert.equal(skill["frontend-design"], "allow");
    assert.equal(pushArgs("main"), null);
    assert.equal(pushArgs("coder/aaaaaaaa")?.includes("--force"), false);
    assert.equal(prArgs("coder/aaaaaaaa", "A task", "It is not merged.")?.includes("merge"), false);
    assert.equal(coderForgeMode({}), "github");
    assert.equal(coderForgeMode({ CROK_CODER_FORGE: "GitHub" }), "github");
    assert.equal(coderForgeMode({ CROK_CODER_FORGE: "forgejo" }), "forgejo");
    assert.equal(safePrUrl("https://github.com/passive-aggressive-solutions/crok/pull/12"), "https://github.com/passive-aggressive-solutions/crok/pull/12");
    assert.equal(safePrUrl("https://192.0.2.27" + "/crok/CROK/pulls/12"), "https://192.0.2.27" + "/crok/CROK/pulls/12");
    assert.equal(safePrUrl("https://git.example.com/crok/CROK/pulls/12"), "https://git.example.com/crok/CROK/pulls/12");
    assert.equal(safePrUrl("https://192.0.2.27" + "/crok/CROK/pull/12"), "");
    assert.equal(safePrUrl("https://github.com/passive-aggressive-solutions/crok/pulls/12"), "");
    assert.equal(safePrUrl("https://evil.example/crok/CROK/pulls/12"), "");
    assert.equal(safePrUrl("https://user:secret@192.0.2.27" + "/crok/CROK/pulls/12"), "");
    assert.equal(publicCrokUrl("http://" + ["192", "168", "15", "40"].join(".") + ":3000"), null);
    assert.equal(publicCrokUrl("https://crok.us.com/api/coder-runner"), "https://crok.us.com");
    assert.equal(publicCrokUrl("https://estimate.crok.us.com"), "https://estimate.crok.us.com");
  });

  it("drops a runner credential from the model environment and keeps the gateway", () => {
    const env = coderChildEnv(
      {
        PATH: "/usr/bin",
        OLLAMA_GATEWAY_TOKEN: "gateway",
        CROK_CODER_TOKEN: "desk",
        DATABASE_URL: "postgres://local/crok",
        NODE_EXTRA_CA_CERTS: "/etc/crok/ca.pem",
      },
      { OPENCODE_DISABLE_EXTERNAL_SKILLS: "1" },
    );
    assert.equal(env.OLLAMA_GATEWAY_TOKEN, "gateway");
    assert.equal(env.CROK_CODER_TOKEN, undefined);
    assert.equal(env.DATABASE_URL, undefined);
    assert.equal(env.NODE_EXTRA_CA_CERTS, "/etc/crok/ca.pem");
    assert.equal(env.OPENCODE_DISABLE_EXTERNAL_SKILLS, "1");
  });

  it("the runner script does not merge, force-push, or pass --auto", () => {
    const runner = read("scripts/coder-runner.mjs");
    const unit = read("ops/coder/crok-coder-runner.service");
    assert.doesNotMatch(runner, /"--auto"/);
    assert.doesNotMatch(runner, /--force/);
    assert.doesNotMatch(runner, /pr merge/);
    assert.doesNotMatch(runner, /Finished with no branch to publish/);
    const jobBody = runner.slice(runner.indexOf("async function runJob"));
    const cleanAt = jobBody.indexOf("await cleanStart(job)");
    const opencodeAt = jobBody.indexOf("runOpenCode(job)");
    const aiderAt = jobBody.indexOf("runAider(job)");
    assert.ok(cleanAt !== -1 && opencodeAt > cleanAt && aiderAt > cleanAt);
    assert.match(runner, /spawn\(command, args/);
    assert.match(runner, /command: "opencode"/);
    assert.match(runner, /command: "aider"/);
    assert.doesNotMatch(runner, /console\.log/);
    assert.match(runner, /opencodeArgs/);
    assert.match(runner, /pushArgs/);
    assert.match(runner, /coderForgeMode\(\{ CROK_CODER_FORGE: process\.env\.CROK_CODER_FORGE \}\) === "forgejo"/);
    assert.match(runner, /forgejoPullsCollection/);
    assert.match(read("src/lib/coder-desk-core.ts"), /\/api\/v1\/repos\/crok\/CROK\/pulls/);
    assert.match(runner, /hideForgejoToken/);
    assert.doesNotMatch(runner, /rejectUnauthorized:\s*false/);
    const forgejoFn = runner.slice(runner.indexOf("async function publishForgejo"), runner.indexOf("async function publish("));
    assert.match(forgejoFn, /POST/);
    assert.doesNotMatch(forgejoFn, /console\.error\([^;\n]*credential/);
    assert.match(runner, /dirtyWorkPaths\(statusShort\)/);
    assert.match(runner, /--porcelain=v1/);
    assert.match(runner, /--untracked-files=all/);
    assert.match(runner, /worktreeAddArgs/);
    assert.match(runner, /stageAllowedArgs/);
    assert.match(runner, /runnerCommitArgs/);
    assert.doesNotMatch(runner, /git add \./);
    assert.doesNotMatch(runner, /"add", "-A"/);
    assert.doesNotMatch(unit, /crok_coder_/);
    const config = read("opencode.json");
    assert.match(config, /"skill": \{\s*"\*": "deny"\s*\}/);
  });

  it("allows the ai-map commands and still denies git add .", () => {
    const bash = JSON.parse(read("opencode.json")).agent["crok-headless"].permission.bash as Record<string, string>;
    const stillDenied = [
      "*",
      "git commit",
      "git add -A *",
      "git add --all *",
      "git add -u *",
      "git add . *",
      "git add *.github*",
      "git add *.forgejo*",
      "git add *migrations/*",
      "git add *opencode.json*",
      "git add *AGENTS.md*",
      "git add *.env*",
      "git push *",
      "git merge *",
      "rm -rf*",
      "rm -fr*",
      "rm -r -f *",
      "rm --recursive --force*",
      "*seed-sample*",
      "printenv*",
      "*printenv*",
      "env *",
      "*/env *",
      "*--amend*",
      "*--no-verify*",
      "*TOKEN*",
      "*token*",
      "*SECRET*",
      "*secret*",
      "*DATABASE_URL*",
      "*.env*",
    ];
    for (const pattern of stillDenied) assert.equal(bash[pattern], "deny", pattern);
    assert.equal(bash["git add *"], "allow");
    const mapCommand = "node scripts/ai-map.mjs *";
    const driftCommand =
      "node --experimental-strip-types --import ./scripts/register-pglite-close.mjs --test scripts/ai-map-drift.test.mjs *";
    assert.equal(bash[mapCommand], "allow");
    assert.equal(bash[driftCommand], "allow");
    const action = (command: string) => {
      let result = "ask";
      for (const [pattern, value] of Object.entries(bash)) {
        if (bashMatch(command, pattern)) result = value;
      }
      return result;
    };
    assert.equal(action("git add ."), "deny");
    assert.equal(action("git add -A"), "deny");
    assert.equal(action("git add --all"), "deny");
    assert.equal(action("git add -u"), "deny");
    assert.equal(action("git add .github/workflows/ci.yml"), "deny");
    assert.equal(action("git add .forgejo/workflows/ci.yml"), "deny");
    assert.equal(action("git add migrations/0161_example.sql"), "deny");
    assert.equal(action("git add opencode.json"), "deny");
    assert.equal(action("git add AGENTS.md"), "deny");
    assert.equal(action("git add .env"), "deny");
    assert.equal(action("git add src/lib/coder-desk-core.ts"), "allow");
    assert.equal(action("git add ai-map/fn.tsv"), "allow");
    assert.equal(action("node scripts/ai-map.mjs"), "allow");
    assert.equal(
      action(
        "node --experimental-strip-types --import ./scripts/register-pglite-close.mjs --test scripts/ai-map-drift.test.mjs",
      ),
      "allow",
    );
    assert.equal(action("node scripts/other.mjs"), "deny");
    assert.equal(action("npm run typecheck"), "allow");
    assert.match(read("docs/local-ai-coder.md"), /node scripts\/ai-map\.mjs/);
    assert.match(read("docs/local-ai-coder.md"), /git add \. is blocked/);
  });

  it("records a spawn miss as the code and the command", () => {
    assert.equal(spawnFailureText("opencode", "ENOENT"), "spawn opencode ENOENT");
    assert.equal(spawnFailureText("gh", "EACCES"), "spawn gh EACCES");
    assert.equal(spawnFailureText("opencode", "ENOENT token=value"), "spawn opencode error");
    assert.equal(spawnFailureText("opencode --auto", "ENOENT"), "spawn command ENOENT");
    assert.doesNotMatch(spawnFailureText("opencode", "Bearer abcdefghijklmnop"), /abcdefghijklmnop/);
  });

  it("names missing gateway variables and does not return their values", () => {
    assert.deepEqual(missingGatewayEnv({}), ["OLLAMA_BASE_URL", "OLLAMA_GATEWAY_TOKEN", "NODE_EXTRA_CA_CERTS"]);
    assert.deepEqual(
      missingGatewayEnv({
        OLLAMA_BASE_URL: "   ",
        OLLAMA_GATEWAY_TOKEN: "present",
        NODE_EXTRA_CA_CERTS: "/etc/ssl/certs/crok-gpu-ca.pem",
      }),
      ["OLLAMA_BASE_URL"],
    );
    assert.deepEqual(
      missingGatewayEnv({
        OLLAMA_BASE_URL: "https://gpu.example/v1",
        OLLAMA_GATEWAY_TOKEN: "present",
        NODE_EXTRA_CA_CERTS: "/etc/ssl/certs/crok-gpu-ca.pem",
      }),
      [],
    );
    const joined = missingGatewayEnv({ OLLAMA_GATEWAY_TOKEN: "present" }).join(", ");
    assert.equal(joined.includes("present"), false);
  });

  it("the unit starts Node 22, loads the gateway file, and the runner reports a miss", () => {
    const unit = read("ops/coder/crok-coder-runner.service");
    const runner = read("scripts/coder-runner.mjs");
    assert.match(unit, /^ExecStart=\/usr\/local\/bin\/node /m);
    assert.doesNotMatch(unit, /\/usr\/bin\/node/);
    assert.match(unit, /^Environment=PATH=\/home\/opencode\/\.opencode\/bin:\/home\/opencode\/\.local\/bin:\/usr\/local\/sbin:\/usr\/local\/bin:\/usr\/sbin:\/usr\/bin:\/sbin:\/bin$/m);
    assert.match(unit, /^Environment=NODE_EXTRA_CA_CERTS=\/etc\/ssl\/certs\/crok-gpu-ca\.pem$/m);
    assert.match(unit, /^EnvironmentFile=\/home\/opencode\/\.config\/opencode\/gateway\.env$/m);
    for (const line of unit.split("\n")) {
      if (line.startsWith("EnvironmentFile=")) assert.equal(line.startsWith("EnvironmentFile=-"), false);
    }
    assert.match(runner, /spawnFailureText\(command, errorCode\(spawned\)\)/);
    assert.match(runner, /keep\(`\$\{startLine\}\\n`\)/);
    assert.match(runner, /startLine,/);
    assert.match(runner, /missingGatewayEnv\(process\.env\)/);
    assert.match(runner, /missingAiderGateway\(process\.env\)/);
    assert.match(runner, /coder runner: missing gateway environment/);
    assert.match(runner, /commandVersion\("opencode"\)/);
    assert.match(runner, /commandVersion\("aider"\)/);
    assert.match(runner, /commandVersion\("gh"\)/);
    assert.match(runner, /aiderArgs\(/);
    assert.doesNotMatch(runner, /--openai-api-key/);
    assert.doesNotMatch(runner, /api\.openai\.com/);
    assert.match(read("ops/coder/README.md"), /aider-chat==0\.86\.2/);
    assert.match(read("ops/coder/README.md"), /\/home\/opencode\/\.local\/bin/);
    assert.doesNotMatch(runner, /console\.error\([^)\n]*process\.env\[/);
    for (const path of ["ops/coder/README.md", "docs/local-ai-coder.md"]) {
      const text = read(path);
      assert.match(text, /\/home\/opencode\/\.config\/opencode\/gateway\.env/);
      assert.match(text, /0600/);
      assert.match(text, /[Oo]wner `opencode`/);
      assert.match(text, /\/etc\/ssl\/certs\/crok-gpu-ca\.pem/);
    }
  });
});

describe("vendored skills", () => {
  it("keeps Apache-2.0 upstream skills and refuses the proprietary document set", () => {
    assert.equal(licenseAllowsVendor(read("ops/coder/skills/frontend-design/LICENSE.txt")), true);
    assert.equal(licenseAllowsVendor(read("ops/coder/skills/webapp-testing/LICENSE.txt")), true);
    assert.equal(
      licenseAllowsVendor("All rights reserved. Users may not copy these materials outside the Services."),
      false,
    );
    for (const slug of ["docx", "pdf", "pptx", "xlsx"]) assert.equal(blockedSkillSlug(slug), true);
    for (const skill of CODER_SKILLS) {
      const text = read(`${skill.path}/SKILL.md`);
      assert.match(text, new RegExp(`^name:\\s*${skill.slug}\\s*$`, "m"));
      assert.equal(skill.name, skill.slug);
    }
    const review = CODER_SKILLS.find((skill) => skill.slug === "crok-review");
    const change = CODER_SKILLS.find((skill) => skill.slug === "crok-change");
    assert.ok(review && change);
    assert.equal(change.source, review.source);
    assert.equal(change.commit, "");
    assert.equal(change.upstreamPath, "");
    assert.match(read("ops/coder/README.md"), /crok-change/);
    assert.match(read("docs/local-ai-coder.md"), /crok-change/);
  });

  it("the update script re-pins and does not commit", () => {
    const script = read("scripts/update-coder-skills.mjs");
    assert.match(script, /licenseAllowsVendor/);
    assert.match(script, /blockedSkillSlug/);
    assert.match(script, /did not commit/);
    assert.doesNotMatch(script, /git commit/);
    assert.doesNotMatch(script, /docx/);
  });
});

describe("a coder job that does not change the shop", () => {
  const finish = (change: "publish" | "no-commits" | "generated-only", prUrl = "") =>
    coderRunFinish({
      exitCode: 0,
      stopping: false,
      change,
      inspectError: "",
      prUrl,
      publishError: "",
      startLine: "",
    });

  it("exit 0 with no commits fails and does not publish", () => {
    assert.equal(classifyChange({ onBranch: true, ahead: 0, committedFiles: [] }), "no-commits");
    assert.equal(classifyChange({ onBranch: false, ahead: 2, committedFiles: ["src/lib/note.ts"] }), "no-commits");
    assert.equal(shouldPublishChange({ stopping: false, inspectError: "", change: "no-commits" }), false);
    const plan = finish("no-commits");
    assert.equal(plan.ok, false);
    assert.equal(plan.summary, NO_CHANGE_SUMMARY);
    assert.equal(plan.error, NO_CHANGE_SUMMARY);
    assert.equal(plan.changeFailed, true);
    assert.equal(plan.logAlways, true);
    const note = jobStatusLog(" M src/routeTree.gen.ts\n?? token=abcdefghijklmnop", true);
    assert.match(note, /^git status --short:/);
    assert.match(note, /src\/routeTree\.gen\.ts/);
    assert.match(note, /token=\[redacted\]/);
    assert.doesNotMatch(note, /abcdefghijklmnop/);
    assert.equal(jobStatusLog("", false), "");
    assert.match(jobStatusLog("", true), /\(clean\)/);
    assert.doesNotMatch(jobStatusLog(`${"x".repeat(STATUS_LOG_MAX)}TAILMARKER`, true), /TAILMARKER/);
  });

  it("uncommitted files on a branch with no commits get a distinct summary", () => {
    assert.equal(classifyChange({ onBranch: true, ahead: 0, committedFiles: [] }), "no-commits");
    assert.equal(shouldPublishChange({ stopping: false, inspectError: "", change: "no-commits" }), false);
    const status = [
      " M src/lib/coder-desk-core.ts",
      "?? src/lib/note.ts",
      "?? \"src/my file.ts\"",
      " D src/lib/gone.ts",
      "R  src/old.ts -> src/new.ts",
      "!! notes.keep",
      "## coder/aaaaaaaa",
      "",
    ].join("\n");
    assert.deepEqual(dirtyWorkPaths(status), [
      "src/lib/coder-desk-core.ts",
      "src/lib/note.ts",
      "src/my file.ts",
      "src/lib/gone.ts",
      "src/new.ts",
    ]);
    assert.deepEqual(dirtyWorkPaths(""), []);
    assert.deepEqual(dirtyWorkPaths("!! notes.keep\n"), []);
    assert.deepEqual(dirtyWorkPaths("M src/a.ts\n?? src/b.ts"), ["src/a.ts", "src/b.ts"]);
    assert.deepEqual(dirtyWorkPaths("A  src/staged.ts"), ["src/staged.ts"]);
    const one = uncommittedSummary(1);
    const many = uncommittedSummary(dirtyWorkPaths(status).length);
    assert.equal(one, "OpenCode left 1 file uncommitted. The runner commits allowed files with git add -- <paths>. git add . is blocked.");
    assert.equal(many, "OpenCode left 5 files uncommitted. The runner commits allowed files with git add -- <paths>. git add . is blocked.");
    const plan = coderRunFinish({
      exitCode: 0,
      stopping: false,
      change: "no-commits",
      inspectError: "",
      prUrl: "",
      publishError: "",
      startLine: "",
      engine: "opencode",
      dirtyCount: 5,
    });
    assert.equal(plan.ok, false);
    assert.equal(plan.summary, many);
    assert.equal(plan.error, many);
    assert.equal(plan.changeFailed, true);
    assert.equal(plan.logAlways, true);
    const clean = coderRunFinish({
      exitCode: 0,
      stopping: false,
      change: "no-commits",
      inspectError: "",
      prUrl: "",
      publishError: "",
      startLine: "",
      dirtyCount: 0,
    });
    assert.equal(clean.summary, NO_CHANGE_SUMMARY);
    const generated = coderRunFinish({
      exitCode: 0,
      stopping: false,
      change: "generated-only",
      inspectError: "",
      prUrl: "",
      publishError: "",
      startLine: "",
      dirtyCount: 5,
    });
    assert.equal(generated.summary, GENERATED_ONLY_SUMMARY);
    assert.equal(shouldPublishChange({ stopping: false, inspectError: "", change: "generated-only" }), false);
    const published = coderRunFinish({
      exitCode: 0,
      stopping: false,
      change: "publish",
      inspectError: "",
      prUrl: "https://github.com/passive-aggressive-solutions/crok/pull/12",
      publishError: "",
      startLine: "",
      dirtyCount: 5,
    });
    assert.equal(published.ok, true);
    assert.equal(published.summary, "Opened a pull request.");
    const crashed = coderRunFinish({
      exitCode: 1,
      stopping: false,
      change: "no-commits",
      inspectError: "",
      prUrl: "",
      publishError: "",
      startLine: "",
      engine: "opencode",
      dirtyCount: 5,
    });
    assert.equal(crashed.error, "OpenCode did not finish cleanly.");
    const aider = coderRunFinish({
      exitCode: 0,
      stopping: false,
      change: "no-commits",
      inspectError: "",
      prUrl: "",
      publishError: "",
      startLine: "",
      engine: "aider",
      dirtyCount: 5,
    });
    assert.equal(aider.summary, "No change made: Aider finished without a commit, and the runner found no files to commit.");
  });

  it("a generated-only commit fails and does not publish", () => {
    assert.equal(isGeneratedJobFile("./src/routeTree.gen.ts"), true);
    assert.equal(isGeneratedJobFile("src/lib/build-info.generated.ts"), true);
    assert.equal(isGeneratedJobFile("src/lib/build-info.generated.json"), true);
    assert.equal(isGeneratedJobFile("src/lib/note.ts"), false);
    assert.equal(isGeneratedJobFile("ai-map/mod.tsv"), true);
    assert.equal(
      classifyChange({ onBranch: true, ahead: 1, committedFiles: ["ai-map/mod.tsv", "src/routeTree.gen.ts"] }),
      "generated-only",
    );
    assert.equal(
      classifyChange({ onBranch: true, ahead: 1, committedFiles: ["ai-map/mod.tsv", "src/lib/note.ts"] }),
      "publish",
    );
    const only = classifyChange({
      onBranch: true,
      ahead: 1,
      committedFiles: ["src/routeTree.gen.ts", "src/lib/build-info.generated.ts"],
    });
    assert.equal(only, "generated-only");
    assert.equal(shouldPublishChange({ stopping: false, inspectError: "", change: only }), false);
    const plan = finish(only);
    assert.equal(plan.ok, false);
    assert.equal(plan.summary, GENERATED_ONLY_SUMMARY);
    assert.equal(plan.error, GENERATED_ONLY_SUMMARY);
  });

  it("a real commit still publishes", () => {
    const kind = classifyChange({
      onBranch: true,
      ahead: 1,
      committedFiles: ["src/routeTree.gen.ts", "src/components/job-materials.tsx"],
    });
    assert.equal(kind, "publish");
    assert.equal(shouldPublishChange({ stopping: false, inspectError: "", change: kind }), true);
    assert.equal(shouldPublishChange({ stopping: true, inspectError: "", change: kind }), false);
    const plan = finish(kind, "https://github.com/passive-aggressive-solutions/crok/pull/12");
    assert.equal(plan.ok, true);
    assert.equal(plan.summary, "Opened a pull request.");
    assert.equal(plan.error, "");
    assert.equal(plan.changeFailed, false);
  });

  it("clean start commands stay on this checkout and refuse a wide branch", () => {
    assert.deepEqual(CLEAN_FETCH_ARGS, ["fetch", "origin", "main"]);
    assert.deepEqual(CLEAN_RESET_ARGS, ["reset", "--hard", "origin/main"]);
    assert.deepEqual(CLEAN_UNTRACKED_ARGS, ["clean", "-fd"]);
    assert.deepEqual(CLEAN_DETACH_ARGS, ["checkout", "--detach", "origin/main"]);
    const lists = [
      CLEAN_FETCH_ARGS,
      CLEAN_RESET_ARGS,
      CLEAN_UNTRACKED_ARGS,
      CLEAN_DETACH_ARGS,
      LIST_LOCAL_CODER_BRANCHES_ARGS,
      deleteLocalCoderBranchArgs("coder/aaaaaaaa"),
      createJobBranchArgs("coder/bbbbbbbb"),
    ];
    for (const args of lists) {
      assert.ok(args);
      const list = [...args];
      assert.equal(argsStayNarrow(list), true);
      assert.equal(list.includes("--force"), false);
      assert.equal(list.includes("-f"), false);
      assert.equal(list.includes("-x"), false);
      assert.equal(list.includes("-fdx"), false);
    }
    assert.equal(deleteLocalCoderBranchArgs("main"), null);
    assert.equal(deleteLocalCoderBranchArgs("coder/../../main"), null);
    assert.equal(createJobBranchArgs("main"), null);
    const fetchMiss = cleanStartFailure("fetch", "fatal: token=abcdefghijklmnop");
    assert.match(fetchMiss, /Could not fetch origin\. OpenCode was not started\./);
    assert.doesNotMatch(fetchMiss, /abcdefghijklmnop/);
    const resetMiss = cleanStartFailure("reset", "could not read origin/main");
    assert.match(resetMiss, /Could not reset the coder checkout to origin\/main/);
    assert.match(resetMiss, /OpenCode was not started/);
  });

  it("resets a dirty runner checkout, then classifies empty, generated, and real commits", () => {
    const dir = mkdtempSync(join(tmpdir(), "crok-coder-"));
    const origin = join(dir, "origin.git");
    const work = join(dir, "work");
    const env = {
      ...process.env,
      GIT_AUTHOR_NAME: "Crok Test",
      GIT_AUTHOR_EMAIL: "crok-test@example.com",
      GIT_COMMITTER_NAME: "Crok Test",
      GIT_COMMITTER_EMAIL: "crok-test@example.com",
    };
    const git = (cwd: string, args: readonly string[]) => {
      const result = spawnSync("git", args, { cwd, encoding: "utf8", env });
      assert.equal(result.status, 0, `${args.join(" ")}\n${result.stderr || result.stdout}`);
      return (result.stdout ?? "").replace(/\s+$/, "");
    };
    try {
      git(dir, ["init", "--bare", origin]);
      git(dir, ["init", "-b", "main", work]);
      writeFileSync(join(work, ".gitignore"), "*.keep\n");
      writeFileSync(join(work, "README.md"), "base\n");
      git(work, ["add", ".gitignore", "README.md"]);
      git(work, ["commit", "-m", "base"]);
      git(work, ["remote", "add", "origin", origin]);
      git(work, ["push", "origin", "HEAD:refs/heads/main"]);
      git(work, ["checkout", "-b", "coder/aaaaaaaa"]);
      writeFileSync(join(work, "README.md"), "dirty\n");
      writeFileSync(join(work, "junk.txt"), "junk\n");
      mkdirSync(join(work, "junk-dir"));
      writeFileSync(join(work, "junk-dir", "a.txt"), "a\n");
      writeFileSync(join(work, "notes.keep"), "keep\n");

      for (const args of [CLEAN_FETCH_ARGS, CLEAN_RESET_ARGS, CLEAN_UNTRACKED_ARGS, CLEAN_DETACH_ARGS]) {
        git(work, args);
      }
      for (const name of git(work, LIST_LOCAL_CODER_BRANCHES_ARGS).split("\n")) {
        const del = deleteLocalCoderBranchArgs(name.trim());
        if (del) git(work, del);
      }
      const create = createJobBranchArgs("coder/bbbbbbbb");
      assert.ok(create);
      git(work, create);

      assert.equal(git(work, ["rev-parse", "--abbrev-ref", "HEAD"]), "coder/bbbbbbbb");
      assert.equal(git(work, ["rev-parse", "HEAD"]), git(work, ["rev-parse", "origin/main"]));
      assert.equal(readFileSync(join(work, "README.md"), "utf8"), "base\n");
      assert.equal(existsSync(join(work, "junk.txt")), false);
      assert.equal(existsSync(join(work, "junk-dir")), false);
      assert.equal(readFileSync(join(work, "notes.keep"), "utf8"), "keep\n");
      assert.equal(git(work, ["branch", "--list", "coder/aaaaaaaa"]), "");
      assert.equal(git(work, ["status", "--porcelain"]), "");
      assert.equal(classifyChange({ onBranch: true, ahead: 0, committedFiles: [] }), "no-commits");

      mkdirSync(join(work, "src/lib"), { recursive: true });
      writeFileSync(join(work, "src/routeTree.gen.ts"), "export {}\n");
      git(work, ["add", "src/routeTree.gen.ts"]);
      git(work, ["commit", "-m", "generated only"]);
      const generated = git(work, ["diff", "--name-only", "origin/main...HEAD"]).split("\n").filter(Boolean);
      const generatedAhead = Number(git(work, ["rev-list", "--count", "origin/main..HEAD"]));
      assert.equal(classifyChange({ onBranch: true, ahead: generatedAhead, committedFiles: generated }), "generated-only");

      writeFileSync(join(work, "src/lib/note.ts"), "export const note = true;\n");
      git(work, ["add", "src/lib/note.ts"]);
      git(work, ["commit", "-m", "a real change"]);
      const real = git(work, ["diff", "--name-only", "origin/main...HEAD"]).split("\n").filter(Boolean);
      const realAhead = Number(git(work, ["rev-list", "--count", "origin/main..HEAD"]));
      assert.equal(classifyChange({ onBranch: true, ahead: realAhead, committedFiles: real }), "publish");
      assert.equal(shouldPublishChange({ stopping: false, inspectError: "", change: "publish" }), true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("engine selection", () => {
  it("defaults to opencode and refuses anything else", () => {
    assert.equal(cleanEngine(undefined), "opencode");
    assert.equal(cleanEngine(""), "opencode");
    assert.equal(cleanEngine("opencode"), "opencode");
    assert.equal(cleanEngine("aider"), "aider");
    assert.throws(() => cleanEngine("gpt"), (err: unknown) => err instanceof CoderDeskError && err.status === 400);
  });

  it("stores the engine on the job and the aider version on the runner", async () => {
    const cred = await createCredential(q, owner, { label: "the coder container" });
    const open = await submitJob(q, owner, { task: "Keep OpenCode.", skills: [] });
    const aider = await submitJob(q, owner, { task: "Use Aider on the header.", skills: ["crok-change"], engine: "aider" });
    await assert.rejects(
      () => submitJob(q, owner, { task: "Use a cloud model.", skills: [], engine: "gpt" }),
      (err: unknown) => err instanceof CoderDeskError && err.status === 400,
    );
    assert.equal(open.engine, "opencode");
    assert.equal(aider.engine, "aider");
    const stored = await q<{ id: string; engine: string }>(`select id, engine from coder_jobs order by created_at`);
    assert.deepEqual(
      stored.map((row) => row.engine),
      ["opencode", "aider"],
    );
    const first = await claimNext(q, cred.id, {
      model: "qwen3-coder:30b",
      version: "1.19.5",
      host: "coder-host",
      aiderVersion: "aider 0.86.2",
    });
    assert.equal(first.job?.id, open.id);
    assert.equal(first.job?.engine, "opencode");
    await finishJob(q, cred.id, {
      id: open.id,
      ok: true,
      branch: open.branch,
      prUrl: "https://github.com/passive-aggressive-solutions/crok/pull/12",
      checks: [{ name: "opencode", status: "pass" }],
      summary: "done",
      error: "",
      log: "engine: opencode\n",
    });
    const kept = await readDesk(q, owner);
    assert.equal(kept.runner.aiderVersion, "aider 0.86.2");
    assert.equal(kept.runner.engines.aider, true);
    assert.equal(kept.runner.engines.opencode, true);
    assert.equal(kept.history.find((job) => job.id === open.id)?.engine, "opencode");
    const second = await claimNext(q, cred.id, {
      model: "qwen3-coder:30b",
      version: "1.19.5",
      host: "coder-host",
      aiderVersion: "aider 0.86.2",
    });
    assert.equal(second.job?.id, aider.id);
    assert.equal(second.job?.engine, "aider");
    const desk = await readDesk(q, owner);
    assert.equal(desk.running?.engine, "aider");
    assert.match(desk.running?.task ?? "", /Use Aider/);
  });
});

describe("the Aider command stays on the gateway", () => {
  const gateway = "https://gpu.example:11434";
  const readFile = "/home/opencode/work/CROK/ops/coder/skills/crok-change/SKILL.md";

  it("includes the offline flags, no secret, and no foreign base", () => {
    const args = aiderArgs({
      message: "Fix the header.\nDo not paste token=supersecretvalue or https://api.openai.com/v1.",
      readFiles: [readFile, "/tmp/repo/ops/coder/skills/crok-review/SKILL.md"],
      apiBase: gateway,
    });
    assert.ok(args);
    for (const flag of ["--no-analytics", "--no-check-update", "--no-detect-urls", "--no-show-release-notes", "--no-browser", "--no-gitignore", "--no-auto-lint", "--yes-always", "--architect", "--no-auto-commits", "--no-dirty-commits", "--auto-test", "--disable-playwright", "--no-suggest-shell-commands"]) {
      assert.equal(args.includes(flag), true, flag);
    }
    assert.equal(args.includes("--analytics"), false);
    assert.equal(args.includes("--detect-urls"), false);
    assert.equal(args.includes("--check-update"), false);
    assert.deepEqual(
      args.filter((arg) => arg.startsWith("ollama_chat/")),
      [AIDER_MODEL, AIDER_MODEL, AIDER_MODEL],
    );
    assert.equal(args.filter((arg) => /^https?:\/\//.test(arg)).length, 0);
    const joined = args.join("\n");
    assert.doesNotMatch(joined, /supersecretvalue/);
    assert.doesNotMatch(joined, /api\.openai\.com/);
    assert.doesNotMatch(joined, /sk-/);
    assert.doesNotMatch(joined, /gateway-token/);
    assert.equal(args.includes("--read"), true);
    assert.equal(args.filter((arg) => arg.endsWith("SKILL.md")).length, 2);
    assert.equal(argsStayNarrow(args), true);
    assert.equal(args[args.indexOf("--test-cmd") + 1], "npm run typecheck");
  });

  it("uses a lint command when one is set, and refuses a cloud base", () => {
    const withLint = aiderArgs({
      message: "Fix the header.",
      readFiles: [],
      apiBase: `${gateway}/`,
      lintCmd: "npm run lint",
    });
    assert.ok(withLint);
    assert.equal(withLint.includes("--no-auto-lint"), false);
    assert.equal(withLint[withLint.indexOf("--lint-cmd") + 1], "npm run lint");
    assert.equal(cleanGatewayBase(`${gateway}/`), gateway);
    assert.equal(aiderArgs({ message: "Fix.", readFiles: [], apiBase: "https://api.openai.com/v1" }), null);
    assert.equal(aiderArgs({ message: "Fix.", readFiles: [], apiBase: "https://api.anthropic.com" }), null);
    assert.equal(aiderArgs({ message: "Fix.", readFiles: [], apiBase: "" }), null);
    assert.equal(aiderArgs({ message: "Fix.", readFiles: [], apiBase: "https://user:secret@gpu.example:11434" }), null);
    assert.equal(aiderArgs({ message: "Fix.", readFiles: ["/etc/passwd"], apiBase: gateway }), null);
    assert.equal(aiderArgs({ message: "Fix.", readFiles: ["ops/coder/skills/frontend-design/SKILL.md"], apiBase: gateway }), null);
    assert.equal(aiderArgs({ message: "Fix.", readFiles: [], apiBase: gateway, lintCmd: "curl https://evil.example" }), null);
  });

  it("puts only the gateway base in the child environment", () => {
    const env = aiderChildEnv(
      {
        PATH: "/usr/bin",
        OLLAMA_API_BASE: gateway,
        OLLAMA_GATEWAY_TOKEN: "gateway-token",
        OPENAI_API_KEY: "sk-abcdefghijklmnopqrstuvwxyz",
        ANTHROPIC_API_KEY: "anthropic-secret",
        OPENAI_API_BASE: "https://api.openai.com/v1",
        GH_TOKEN: "ghp_abcdefghijklmnopqrstuvwxyz",
      },
      gateway,
    );
    assert.ok(env);
    assert.equal(env.OLLAMA_API_BASE, gateway);
    assert.equal(env.OLLAMA_API_KEY, "gateway-token");
    assert.equal(env.OLLAMA_GATEWAY_TOKEN, undefined);
    assert.equal(env.OPENAI_API_KEY, undefined);
    assert.equal(env.OPENAI_API_BASE, undefined);
    assert.equal(env.ANTHROPIC_API_KEY, undefined);
    assert.equal(env.GH_TOKEN, undefined);
    assert.equal(env.AIDER_ANALYTICS, "false");
    assert.equal(env.SSL_CERT_FILE, DEFAULT_CODER_CA_BUNDLE);
    assert.equal(env.REQUESTS_CA_BUNDLE, DEFAULT_CODER_CA_BUNDLE);
    assert.equal(env.SSL_CERT_FILE.includes("gateway-token"), false);
    assert.equal(env.REQUESTS_CA_BUNDLE.includes("gateway-token"), false);
    assert.equal(aiderChildEnv({ OLLAMA_API_BASE: "https://api.openai.com/v1" }, "https://api.openai.com/v1"), null);
    const reads = aiderReadFiles("/home/opencode/work/CROK", ["crok-change", "frontend-design", "crok-review"]);
    assert.deepEqual(reads, [
      "/home/opencode/work/CROK/ops/coder/skills/crok-change/SKILL.md",
      "/home/opencode/work/CROK/ops/coder/skills/crok-review/SKILL.md",
    ]);
    assert.equal(aiderTestCommand("Change the header."), "npm run typecheck");
    assert.match(aiderTestCommand("Cover src/lib/coder-desk-core.test.ts"), /src\/lib\/coder-desk-core\.test\.ts/);
    assert.match(aiderTestCommand("Cover src/lib/coder-desk-core.test.ts"), /^npm run typecheck && /);
  });

  it("gives Aider the CA bundle and leaves OpenCode alone", () => {
    const token = "gateway-token";
    const custom = aiderChildEnv(
      {
        PATH: "/usr/bin",
        CROK_CODER_CA_BUNDLE: "/var/lib/crok/ca-bundle.crt",
        SSL_CERT_FILE: "/etc/ssl/certs/crok-gpu-ca.pem",
        REQUESTS_CA_BUNDLE: "/etc/ssl/certs/crok-gpu-ca.pem",
        OLLAMA_GATEWAY_TOKEN: token,
      },
      gateway,
    );
    assert.ok(custom);
    assert.equal(custom.SSL_CERT_FILE, "/var/lib/crok/ca-bundle.crt");
    assert.equal(custom.REQUESTS_CA_BUNDLE, "/var/lib/crok/ca-bundle.crt");
    assert.equal(custom.OLLAMA_API_KEY, token);
    assert.equal(custom.SSL_CERT_FILE.includes(token), false);
    const open = coderChildEnv(
      {
        PATH: "/usr/bin",
        NODE_EXTRA_CA_CERTS: "/etc/ssl/certs/crok-gpu-ca.pem",
        OLLAMA_GATEWAY_TOKEN: token,
      },
      { OPENCODE_DISABLE_EXTERNAL_SKILLS: "1" },
    );
    assert.equal(open.SSL_CERT_FILE, undefined);
    assert.equal(open.REQUESTS_CA_BUNDLE, undefined);
    assert.equal(open.NODE_EXTRA_CA_CERTS, "/etc/ssl/certs/crok-gpu-ca.pem");
    assert.equal(open.OPENCODE_DISABLE_EXTERNAL_SKILLS, "1");
    const passed = coderChildEnv(
      { SSL_CERT_FILE: DEFAULT_CODER_CA_BUNDLE, REQUESTS_CA_BUNDLE: DEFAULT_CODER_CA_BUNDLE },
      {},
    );
    assert.equal(passed.SSL_CERT_FILE, DEFAULT_CODER_CA_BUNDLE);
    assert.equal(passed.REQUESTS_CA_BUNDLE, DEFAULT_CODER_CA_BUNDLE);
    const refused = "https://user:gateway-token@gpu.example/ca.pem";
    assert.equal(coderCaBundlePath({ CROK_CODER_CA_BUNDLE: refused }), "");
    assert.equal(coderCaBundlePath({}), DEFAULT_CODER_CA_BUNDLE);
    const dropped = aiderChildEnv(
      {
        CROK_CODER_CA_BUNDLE: refused,
        SSL_CERT_FILE: "/etc/ssl/certs/crok-gpu-ca.pem",
        REQUESTS_CA_BUNDLE: "/etc/ssl/certs/crok-gpu-ca.pem",
        OLLAMA_GATEWAY_TOKEN: token,
      },
      gateway,
    );
    assert.ok(dropped);
    assert.equal(dropped.SSL_CERT_FILE, undefined);
    assert.equal(dropped.REQUESTS_CA_BUNDLE, undefined);
    assert.equal(dropped.OLLAMA_API_KEY, token);
    assert.equal(aiderCaBundleReady(DEFAULT_CODER_CA_BUNDLE, () => true), true);
    assert.equal(aiderCaBundleReady(DEFAULT_CODER_CA_BUNDLE, () => false), false);
    assert.equal(aiderCaBundleReady("", () => true), false);
    assert.equal(
      aiderCaBundleReady("/tmp/missing.crt", () => {
        throw new Error(`unreadable ${token}`);
      }),
      false,
    );
    const journal = aiderCaBundleJournal();
    const summary = aiderCaBundleSummary();
    assert.match(journal, /CROK_CODER_CA_BUNDLE/);
    assert.match(summary, /CROK_CODER_CA_BUNDLE/);
    assert.equal(journal.includes(token), false);
    assert.equal(summary.includes(token), false);
    assert.equal(journal.includes("/"), false);
    assert.equal(summary.includes("/"), false);
    assert.equal(journal.includes(refused), false);
    const leaked = redactSecrets(`${journal}\nOLLAMA_API_KEY=${token}\nSSL_CERT_FILE=${DEFAULT_CODER_CA_BUNDLE}`);
    assert.doesNotMatch(leaked, new RegExp(token));
    assert.match(leaked, /OLLAMA_API_KEY=\[redacted\]/);
    assert.match(leaked, /ca-certificates\.crt/);
    const runner = read("scripts/coder-runner.mjs");
    assert.match(runner, /aiderCaBundleReady\(coderCaBundlePath\(process\.env\), existsSync\)/);
    assert.match(runner, /console\.error\(aiderCaBundleJournal\(\)\)/);
    assert.match(runner, /failJob\(job, "aider", aiderCaBundleSummary\(\)\)/);
    assert.doesNotMatch(runner, /SSL_CERT_FILE=\$\{/);
    assert.doesNotMatch(runner, /REQUESTS_CA_BUNDLE=\$\{/);
    const readme = read("ops/coder/README.md");
    assert.match(readme, /cp \/etc\/ssl\/certs\/crok-gpu-ca\.pem \/usr\/local\/share\/ca-certificates\/crok-gpu-ca\.crt/);
    assert.match(readme, /update-ca-certificates/);
    assert.match(readme, /systemctl restart crok-coder-runner\.service/);
    assert.match(readme, /CROK_CODER_CA_BUNDLE/);
    assert.match(readme, /SSL_CERT_FILE/);
    assert.match(readme, /REQUESTS_CA_BUNDLE/);
    assert.doesNotMatch(readme, /NODE_TLS_REJECT_UNAUTHORIZED|verify\s*=\s*False|CURL_CA_BUNDLE/);
  });

  it("the config blocks generated files and does not carry a key", () => {
    const conf = read("ops/coder/aider.conf.yml");
    const settings = read("ops/coder/aider.model.settings.yml");
    const ignore = read(".aiderignore");
    assert.match(conf, /analytics:\s*false/);
    assert.match(conf, /check-update:\s*false/);
    assert.match(conf, /detect-urls:\s*false/);
    assert.match(conf, /ollama_chat\/qwen3-coder-30b-q4/);
    assert.doesNotMatch(conf, /sk-|api\.openai\.com|OLLAMA_GATEWAY_TOKEN=/);
    assert.match(settings, /ollama_chat\/qwen3-coder-30b-q4/);
    assert.match(settings, /ollama_chat\/glm-4.5-air-q4/);
    assert.match(settings, /ollama_chat\/qwen3-coder-480b-udq2/);
    assert.doesNotMatch(settings, /openai\.com|anthropic\.com/);
    assert.match(ignore, /src\/routeTree\.gen\.ts/);
    assert.match(ignore, /build-info\.generated/);
    assert.match(read("ops/coder/README.md"), /uv tool install --python 3\.12 aider-chat==0\.86\.2/);
  });
});

describe("publish rules for an Aider run", () => {
  const finish = (change: "publish" | "no-commits" | "generated-only", prUrl = "", exitCode = 0) =>
    coderRunFinish({
      exitCode,
      stopping: false,
      change,
      inspectError: "",
      prUrl,
      publishError: "",
      startLine: "",
      engine: "aider",
    });

  it("no commits fails and does not publish", () => {
    assert.equal(noChangeSummary("aider"), "No change made: Aider finished without a commit, and the runner found no files to commit.");
    assert.equal(shouldPublishChange({ stopping: false, inspectError: "", change: "no-commits" }), false);
    const plan = finish("no-commits");
    assert.equal(plan.ok, false);
    assert.equal(plan.summary, "No change made: Aider finished without a commit, and the runner found no files to commit.");
    assert.equal(plan.error, plan.summary);
    assert.equal(plan.changeFailed, true);
    assert.equal(plan.logAlways, true);
    const open = coderRunFinish({
      exitCode: 1,
      stopping: false,
      change: "no-commits",
      inspectError: "",
      prUrl: "",
      publishError: "",
      startLine: "",
      engine: "opencode",
    });
    assert.equal(open.error, "OpenCode did not finish cleanly.");
  });

  it("a generated-only commit fails, and a real commit still publishes", () => {
    const generated = finish("generated-only");
    assert.equal(generated.ok, false);
    assert.equal(generated.summary, GENERATED_ONLY_SUMMARY);
    assert.equal(shouldPublishChange({ stopping: false, inspectError: "", change: "generated-only" }), false);
    const published = finish("publish", "https://github.com/passive-aggressive-solutions/crok/pull/21");
    assert.equal(published.ok, true);
    assert.equal(published.summary, "Opened a pull request.");
    const task = "Fix the header clock\nMore detail";
    const title = prArgs("coder/aaaaaaaa", task.split("\n")[0] || "Coder task", "Engine: Aider.");
    assert.equal(title?.[title.indexOf("--title") + 1], "Fix the header clock");
    assert.equal(title?.includes("merge"), false);
    const crashed = finish("publish", "", 1);
    assert.equal(crashed.ok, false);
    assert.equal(crashed.error, "Aider did not finish cleanly.");
    assert.match(cleanStartFailure("fetch", "token=abcdefghijklmnop", "aider"), /Aider was not started/);
    assert.doesNotMatch(cleanStartFailure("fetch", "token=abcdefghijklmnop", "aider"), /abcdefghijklmnop/);
  });

  it("the runner counts attempts so a failing child is reissued once, not forever", () => {
    const runner = read("scripts/coder-runner.mjs");
    const body = runner.slice(runner.indexOf("async function runAttempts("), runner.indexOf("async function followChildSpawn("));
    assert.match(body, /for \(let attempt = 0; ; attempt \+= 1\)/);
    assert.match(body, /attempt >= 1\) return/);
    assert.doesNotMatch(body, /let attempt = 0;\n\s*for \(;;\)/);
    // The same loop as the runner, with a child that fails every time.
    const calls: number[] = [];
    let reissues = 0;
    for (let attempt = 0; ; attempt += 1) {
      calls.push(attempt);
      const reissue = shouldReissueCoderTask({
        attempt,
        exitCode: 1,
        stopping: false,
        change: "no-commits",
        blocked: false,
        inspectError: "",
        log: "",
      });
      if (!reissue || attempt >= 1) break;
      reissues += 1;
      if (calls.length > 5) break;
    }
    assert.deepEqual(calls, [0, 1]);
    assert.equal(reissues, 1);
  });

  it("gives Heavy and Big a longer run limit than Fast, and an override clamps", () => {
    assert.equal(coderJobTimeoutMs("qwen3-coder-30b-q4"), 45 * 60_000);
    assert.equal(coderJobTimeoutMs("qwen3-coder-30b-q5"), 45 * 60_000);
    assert.equal(coderJobTimeoutMs("glm-4.5-air-q4"), 150 * 60_000);
    assert.equal(coderJobTimeoutMs("gpt-oss-120b-mxfp4"), 150 * 60_000);
    assert.equal(coderJobTimeoutMs("qwen3-coder-480b-udq2"), 240 * 60_000);
    assert.equal(coderJobTimeoutMs("glm-4.5-air-q4", ""), 150 * 60_000);
    assert.equal(coderJobTimeoutMs("glm-4.5-air-q4", "abc"), 150 * 60_000);
    assert.equal(coderJobTimeoutMs("glm-4.5-air-q4", "90"), 90 * 60_000);
    assert.equal(coderJobTimeoutMs("qwen3-coder-30b-q4", "1"), 10 * 60_000);
    assert.equal(coderJobTimeoutMs("qwen3-coder-30b-q4", "99999"), 480 * 60_000);
    assert.equal(coderTierForModel("not-a-model"), "fast");
    assert.equal(coderJobTimeoutText("glm-4.5-air-q4", 150 * 60_000), "The job reached its 150-minute limit for the Heavy tier.");
    const finish = coderRunFinish({
      exitCode: 1,
      stopping: false,
      change: "no-commits",
      inspectError: "",
      prUrl: "",
      publishError: "",
      startLine: coderJobTimeoutText("glm-4.5-air-q4", 150 * 60_000),
      engine: "aider",
      signal: "SIGTERM",
    });
    assert.match(finish.error, /150-minute limit for the Heavy tier/);
  });

  it("the runner stops the engine's whole process group and does not wait forever on a held pipe", () => {
    const runner = read("scripts/coder-runner.mjs");
    assert.doesNotMatch(runner, /const JOB_MS = 45/);
    assert.match(runner, /coderJobTimeoutMs\(modelId, process\.env\.CROK_CODER_JOB_TIMEOUT_MIN\)/);
    assert.match(runner, /detached: true/);
    assert.match(runner, /process\.kill\(-child\.pid, sig\)/);
    assert.match(runner, /signalTree\(child, "SIGKILL"\), KILL_GRACE_MS/);
    assert.match(runner, /child\.on\("exit"/);
    assert.match(runner, /CLOSE_GRACE_MS/);
    assert.doesNotMatch(runner, /current\?\.child\.kill/);
    assert.match(read("scripts/config-registry.mjs"), /CROK_CODER_JOB_TIMEOUT_MIN/);
    assert.match(read("docs/self-host-prod.md"), /CROK_CODER_JOB_TIMEOUT_MIN/);
    assert.match(read("ops/coder/README.md"), /CROK_CODER_JOB_TIMEOUT_MIN/);
  });

  it("Forgejo mode builds a pull request without putting a credential on the command line", () => {
    assert.equal(coderForgeMode({ CROK_CODER_FORGE: " Forgejo " }), "forgejo");
    assert.equal(forgejoOrigin(undefined), "https://192.0.2.27");
    assert.equal(forgejoOrigin("https://git.example.com"), "https://git.example.com");
    assert.equal(forgejoOrigin("https://GIT.EXAMPLE.COM/"), "https://git.example.com");
    assert.equal(forgejoOrigin("https://192.0.2.27" + "/crok/CROK.git"), null);
    assert.equal(forgejoOrigin("http://192.0.2.27"), null);
    assert.equal(forgejoOrigin("https://user:pw@192.0.2.27"), null);
    assert.equal(forgejoRemoteName(undefined), "forgejo");
    assert.equal(forgejoRemoteName("-forgejo"), "");
    const push = forgejoPushArgs("coder/aaaaaaaa", "forgejo");
    assert.deepEqual(push, ["push", "-u", "forgejo", "HEAD:refs/heads/coder/aaaaaaaa"]);
    assert.equal(push?.includes("--force"), false);
    assert.equal(argsStayNarrow(push ?? []), true);
    assert.equal(forgejoPushArgs("main", "forgejo"), null);
    assert.equal(forgejoPullsCollection(undefined), "https://192.0.2.27" + "/api/v1/repos/crok/CROK/pulls");
    assert.equal(forgejoPullsCollection("https://git.example.com"), "https://git.example.com/api/v1/repos/crok/CROK/pulls");
    assert.equal(forgejoHeadQuery("coder/aaaaaaaa"), "crok:coder/aaaaaaaa");
    const created = forgejoCreatePullBody("coder/aaaaaaaa", "Fix the header clock", "Body.", true);
    assert.equal(created?.title, "Fix the header clock");
    assert.equal(created?.head, "coder/aaaaaaaa");
    assert.equal(created?.base, "main");
    assert.equal(created?.draft, true);
    assert.equal("token" in (created ?? {}), false);
    const open = forgejoPullView(
      {
        html_url: "https://192.0.2.27" + "/crok/CROK/pulls/4",
        state: "open",
        head: { ref: "coder/aaaaaaaa" },
      },
      "coder/aaaaaaaa",
    );
    assert.equal(open?.url, "https://192.0.2.27" + "/crok/CROK/pulls/4");
    assert.equal(
      forgejoPullView(
        { html_url: "https://git.example.com/crok/CROK/pulls/8", state: "open" },
        "coder/aaaaaaaa",
      )?.url,
      "https://git.example.com/crok/CROK/pulls/8",
    );
    assert.equal(
      forgejoPullView(
        [{ html_url: "https://git.example.com/crok/CROK/pulls/5", state: "closed", head: { ref: "coder/aaaaaaaa" } }],
        "coder/aaaaaaaa",
      ),
      null,
    );
    assert.equal(
      forgejoPullView(
        [{ html_url: "https://github.com/passive-aggressive-solutions/crok/pull/5", state: "open", head: { ref: "coder/aaaaaaaa" } }],
        "coder/aaaaaaaa",
      )?.url,
      "https://github.com/passive-aggressive-solutions/crok/pull/5",
    );
    const planted = "crok-forge-credential-0123456789abcdef";
    const hidden = hideForgejoToken(`push failed ${planted} header`, planted);
    assert.equal(hidden.includes(planted), false);
    assert.match(hidden, /\[redacted\]/);
    const runner = read("scripts/coder-runner.mjs");
    assert.match(runner, /process\.env\.CROK_FORGEJO_TOKEN_FILE/);
    assert.match(runner, /process\.env\.CROK_FORGEJO_CA_FILE/);
    assert.match(runner, /process\.env\.CROK_FORGEJO_URL/);
    assert.match(runner, /process\.env\.CROK_FORGEJO_REMOTE/);
    assert.match(read("ops/coder/README.md"), /CROK_CODER_FORGE/);
    assert.match(read("ops/coder/README.md"), /CROK_FORGEJO_CA_FILE/);
  });

  it("opens a draft pull request after a stopped engine and keeps the gh error", () => {
    const plain = prArgs("coder/aaaaaaaa", "A task", "Body.");
    assert.equal(plain?.includes("--draft"), false);
    const draft = prArgs("coder/aaaaaaaa", "A task", "Body.", { draft: true });
    assert.equal(draft?.at(-1), "--draft");
    assert.equal(argsStayNarrow(draft ?? []), true);
    const text = prCreateFailureText("coder/330c0cdf", "pull request create failed:\n GraphQL: token ghp_abcdefghijklmnopqrstuvwxyz was refused");
    assert.match(text, /^The branch coder\/330c0cdf was pushed, but the pull request was not opened\. gh: pull request create failed: GraphQL/);
    assert.doesNotMatch(text, /ghp_abcdefghijklmnopqrstuvwxyz/);
    assert.doesNotMatch(text, /\n/);
    assert.match(stoppedEngineNote("Aider"), /draft/);
    assert.deepEqual([...PR_CREATE_RETRY_MS], [5_000, 20_000]);
    const runner = read("scripts/coder-runner.mjs");
    const publishBody = runner.slice(runner.indexOf("async function publish("), runner.indexOf("async function failJob("));
    assert.match(publishBody, /prArgs\(job\.branch, title, body, \{ draft: stopped \}\)/);
    assert.match(publishBody, /throw new Error\(prCreateFailureText\(job\.branch, firstError\)\)/);
    assert.doesNotMatch(publishBody, /\} catch \{\n\s*return run\("gh", \["pr", "view"/);
    assert.match(runner, /publish\(job, \{ stopped: rawCode !== 0 \|\| Boolean\(exitSignal\) \}\)/);
  });

  it("drops Aider progress frames and keeps the whole tail for the reissue check", () => {
    const filter = childOutputFilter();
    const frames = Array.from({ length: 200 }, (_, i) => `Scanning repo:  ${Math.floor(i / 2)}%|███   | ${i}/1940 [00:01<00:10, 58.02it/s]`).join("\r");
    let out = filter.push(`Aider v0.86.2\n${frames}\r`);
    out += filter.push("Scanning repo: 100%|██████████| 1940/1940 [00:31<00:00, 61.2it/s]\nApplied edit to src/a.ts\npartial");
    out += filter.flush();
    assert.equal(out, "Aider v0.86.2\nScanning repo: 100%|██████████| 1940/1940 [00:31<00:00, 61.2it/s]\nApplied edit to src/a.ts\npartial\n");
    assert.deepEqual(dropProgressFrames(["Updating repo map:  12%|█  | 1/8", "Tokens: 17k sent, 10k received."]), ["Tokens: 17k sent, 10k received."]);
    const runner = read("scripts/coder-runner.mjs");
    assert.match(runner, /const childLog = fullTail;/);
    assert.match(runner, /parseCrokChecks\(fullTail\)/);
    assert.match(runner, /const take = \(chunk\) => keep\(filter\.push\(String\(chunk\)\)\);/);
  });

  it("the runner still titles the pull request from the task and does not merge", () => {
    const runner = read("scripts/coder-runner.mjs");
    assert.match(runner, /job\.task\.split\("\\n"\)\[0\]/);
    assert.match(runner, /engineLabel\(job\.engine\)/);
    assert.match(runner, /engine: \$\{checkName\}/);
    assert.doesNotMatch(runner, /pr merge/);
    assert.doesNotMatch(runner, /--force/);
  });
});

describe("a job worktree and a runner commit", () => {
  const idA = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
  const idB = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";

  it("puts each job in its own directory outside the checkout", () => {
    const repo = "/home/opencode/work/CROK";
    const root = coderJobsRoot(repo, "");
    assert.equal(root, join("/home/opencode/work", "crok-jobs"));
    assert.equal(coderJobsRoot(repo, join(repo, "jobs")), null);
    const first = jobWorktreePath(root || "", idA);
    const second = jobWorktreePath(root || "", idB);
    assert.ok(first && second);
    assert.notEqual(first, second);
    assert.equal(first.endsWith(idA), true);
    assert.equal(first.includes(`${sep}CROK${sep}`), false);
    assert.equal(jobWorktreePath(root || "", "not-a-job"), null);
    assert.equal(failedWorktreeMarker(first), `${first}.failed`);
    const now = Date.parse("2026-11-04T00:00:00Z");
    assert.equal(shouldDropFailedWorktree({ failedAt: now, now: now + 60_000, nextJob: true }), true);
    assert.equal(shouldDropFailedWorktree({ failedAt: now, now: now + 60_000, nextJob: false }), false);
    assert.equal(shouldDropFailedWorktree({ failedAt: now, now: now + JOB_WORKTREE_KEEP_MS, nextJob: false }), true);
    assert.equal(shouldDropFailedWorktree({ failedAt: Number.NaN, now, nextJob: false }), true);
    const add = worktreeAddArgs(first, "coder/aaaaaaaa");
    assert.deepEqual(add, ["worktree", "add", "-b", "coder/aaaaaaaa", first, "origin/main"]);
    assert.equal(worktreeAddArgs(first, "main"), null);
    assert.equal(add?.includes("--force"), false);
  });

  it("stages allowed paths and refuses a protected path with no commit", () => {
    const allowed = stageAllowedArgs(["src/lib/note.ts", "src/lib/note.ts", "ai-map/mod.tsv"]);
    assert.equal(allowed.ok, true);
    if (allowed.ok) {
      assert.deepEqual(allowed.args, ["add", "--", "src/lib/note.ts", "ai-map/mod.tsv"]);
      assert.equal(allowed.args.includes("."), false);
      assert.equal(allowed.args.includes("-A"), false);
      assert.equal(allowed.args.includes("--all"), false);
    }
    const blocked = stageAllowedArgs([
      "src/lib/note.ts",
      ".github/workflows/ci.yml",
      "migrations/0181_note.sql",
      "opencode.json",
      "AGENTS.md",
      ".env",
      "src/.env.local",
    ]);
    assert.equal(blocked.ok, false);
    if (!blocked.ok) {
      assert.deepEqual(blocked.blocked, [
        ".github/workflows/ci.yml",
        "migrations/0181_note.sql",
        "opencode.json",
        "AGENTS.md",
        ".env",
        "src/.env.local",
      ]);
      assert.equal(blocked.blocked.includes("src/lib/note.ts"), false);
    }
    assert.equal(isProtectedJobPath("src/lib/note.ts"), false);
    assert.equal(isProtectedJobPath(".forgejo/workflows/ci.yml"), true);
    assert.equal(isProtectedJobPath(".forgejo"), true);
    assert.equal(isProtectedJobPath("src/.forgejo/note.ts"), false);
    assert.equal(isProtectedJobPath("../AGENTS.md"), true);
    const summary = protectedChangeSummary([".github/workflows/ci.yml", "migrations/0181_note.sql", ".env"]);
    assert.match(summary, /not committed or pushed/);
    assert.match(summary, /\.github\/workflows\/ci\.yml/);
    assert.match(summary, /migrations\/0181_note\.sql/);
    assert.match(summary, /\.env/);
    const refused = coderRunFinish({
      exitCode: 0,
      stopping: false,
      change: "publish",
      inspectError: "",
      prUrl: "",
      publishError: "",
      startLine: "",
      blockedSummary: summary,
    });
    assert.equal(refused.ok, false);
    assert.equal(refused.summary, summary);
    assert.equal(refused.changeFailed, true);
    assert.equal(shouldPublishChange({ stopping: false, inspectError: "", change: "publish" }), true);
    const commit = runnerCommitArgs("Fix the header clock\nMore detail");
    assert.deepEqual(commit, ["commit", "-m", "Fix the header clock"]);
    assert.equal(commit.includes("--author"), false);
    const renamed = changedWorkPaths('R  AGENTS.md -> src/note.ts\n?? src/ok.ts\n!! notes.keep\n');
    assert.deepEqual(renamed, ["AGENTS.md", "src/note.ts", "src/ok.ts"]);
    const renamePlan = stageAllowedArgs(renamed);
    assert.equal(renamePlan.ok, false);
  });

  it("commits in a fresh worktree and leaves the other checkout alone", () => {
    const dir = mkdtempSync(join(tmpdir(), "crok-worktree-"));
    const origin = join(dir, "origin.git");
    const build = join(dir, "build");
    const jobs = join(dir, "crok-jobs");
    const env = {
      ...process.env,
      GIT_AUTHOR_NAME: "Crok Test",
      GIT_AUTHOR_EMAIL: "crok-test@example.com",
      GIT_COMMITTER_NAME: "Crok Test",
      GIT_COMMITTER_EMAIL: "crok-test@example.com",
    };
    const git = (cwd: string, args: readonly string[]) => {
      const result = spawnSync("git", args, { cwd, encoding: "utf8", env });
      assert.equal(result.status, 0, `${args.join(" ")}\n${result.stderr || result.stdout}`);
      return (result.stdout ?? "").replace(/\s+$/, "");
    };
    try {
      git(dir, ["init", "--bare", origin]);
      git(dir, ["init", "-b", "main", build]);
      writeFileSync(join(build, "README.md"), "base\n");
      mkdirSync(join(build, "src/lib"), { recursive: true });
      writeFileSync(join(build, "src/lib/note.ts"), "export const note = false;\n");
      git(build, ["add", "README.md", "src/lib/note.ts"]);
      git(build, ["commit", "-m", "base"]);
      git(build, ["remote", "add", "origin", origin]);
      git(build, ["push", "origin", "HEAD:refs/heads/main"]);
      git(build, ["checkout", "-b", "release"]);
      writeFileSync(join(build, "README.md"), "build dirty\n");
      mkdirSync(join(build, "ops/coder/skills/leftover"), { recursive: true });
      writeFileSync(join(build, "ops/coder/skills/leftover/SKILL.md"), "leftover\n");

      const root = coderJobsRoot(build, jobs);
      assert.equal(root, jobs);
      const wt = jobWorktreePath(jobs, idA);
      assert.ok(wt);
      const add = worktreeAddArgs(wt, "coder/aaaaaaaa");
      assert.ok(add);
      mkdirSync(jobs, { recursive: true });
      git(build, ["fetch", "origin", "main"]);
      git(build, add);

      assert.equal(git(build, ["rev-parse", "--abbrev-ref", "HEAD"]), "release");
      assert.equal(readFileSync(join(build, "README.md"), "utf8"), "build dirty\n");
      assert.equal(readFileSync(join(build, "ops/coder/skills/leftover/SKILL.md"), "utf8"), "leftover\n");
      assert.equal(existsSync(join(wt, "ops/coder/skills/leftover/SKILL.md")), false);
      assert.equal(readFileSync(join(wt, "README.md"), "utf8"), "base\n");

      writeFileSync(join(wt, "src/lib/note.ts"), "export const note = true;\n");
      const plan = stageAllowedArgs(changedWorkPaths(git(wt, ["status", "--porcelain=v1", "--untracked-files=all"])));
      assert.equal(plan.ok, true);
      assert.ok(plan.ok && plan.args.length > 0);
      if (plan.ok) git(wt, plan.args);
      git(wt, runnerCommitArgs("Fix the header clock\nMore detail"));
      assert.equal(git(wt, ["log", "-1", "--format=%an %ae %s"]), "Crok Test crok-test@example.com Fix the header clock");
      assert.equal(git(build, ["rev-parse", "--abbrev-ref", "HEAD"]), "release");
      assert.equal(readFileSync(join(build, "README.md"), "utf8"), "build dirty\n");
      assert.equal(readFileSync(join(build, "ops/coder/skills/leftover/SKILL.md"), "utf8"), "leftover\n");

      mkdirSync(join(wt, ".github/workflows"), { recursive: true });
      writeFileSync(join(wt, ".github/workflows/ci.yml"), "name: ci\n");
      writeFileSync(join(wt, "opencode.json"), "{}\n");
      writeFileSync(join(wt, ".env"), "X=1\n");
      const bad = stageAllowedArgs(changedWorkPaths(git(wt, ["status", "--porcelain=v1", "--untracked-files=all"])));
      assert.equal(bad.ok, false);
      if (!bad.ok) {
        assert.equal(bad.blocked.includes(".github/workflows/ci.yml"), true);
        assert.equal(bad.blocked.includes("opencode.json"), true);
        assert.equal(bad.blocked.includes(".env"), true);
      }
      assert.equal(git(wt, ["rev-list", "--count", "HEAD"]), "2");
      assert.equal(git(build, ["rev-parse", "--abbrev-ref", "HEAD"]), "release");
      assert.equal(readFileSync(join(build, "README.md"), "utf8"), "build dirty\n");

      const other = jobWorktreePath(jobs, idB);
      assert.ok(other);
      const otherAdd = worktreeAddArgs(other, "coder/bbbbbbbb");
      assert.ok(otherAdd);
      git(build, otherAdd);
      writeFileSync(join(other, "src/routeTree.gen.ts"), "export {}\n");
      const only = stageAllowedArgs(["src/routeTree.gen.ts"]);
      assert.equal(only.ok, true);
      if (only.ok) git(other, only.args);
      git(other, runnerCommitArgs("Generated only"));
      const names = git(other, ["diff", "--name-only", "origin/main...HEAD"]).split("\n").filter(Boolean);
      assert.equal(classifyChange({ onBranch: true, ahead: 1, committedFiles: names }), "generated-only");
      assert.equal(shouldPublishChange({ stopping: false, inspectError: "", change: "generated-only" }), false);
      assert.equal(git(build, ["rev-parse", "--abbrev-ref", "HEAD"]), "release");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("coder model tiers", () => {
  it("maps each tier to one allowlisted llama-swap id and treats a missing tier as Fast", () => {
    assert.equal(modelForTier("fast"), CODER_TIER_MODELS.fast);
    assert.equal(modelForTier("heavy"), CODER_TIER_MODELS.heavy);
    assert.equal(modelForTier("big"), CODER_TIER_MODELS.big);
    assert.equal(modelForTier(undefined), CODER_TIER_MODELS.fast);
    assert.equal(modelForTier(""), CODER_TIER_MODELS.fast);
    assert.equal(modelForTier("gpt-4"), CODER_TIER_MODELS.fast);
    assert.equal(modelForTier("qwen3-coder:30b"), CODER_TIER_MODELS.fast);
    for (const id of Object.values(CODER_TIER_MODELS)) assert.equal(coderModelAllowed(id), true);
    for (const id of CODER_MODEL_ALLOWLIST) assert.equal(coderModelAllowed(id), true);
    assert.equal(coderModelAllowed("qwen3-coder:30b"), false);
    assert.equal(coderModelAllowed("gpt-4o"), false);
    assert.equal(coderModelAllowed(""), false);
  });

  it("stores Fast when the tier is omitted and returns the mapped id on claim", async () => {
    const cred = await createCredential(q, owner, { label: "the coder container" });
    const fast = await submitJob(q, owner, { task: "Keep the header.", skills: [] });
    const heavy = await submitJob(q, owner, { task: "Use the heavy model.", skills: [], tier: "heavy" });
    const junk = await submitJob(q, owner, { task: "Ignore a foreign model.", skills: [], tier: "gpt-4o" });
    assert.equal(fast.tier, "fast");
    assert.equal(fast.model, CODER_TIER_MODELS.fast);
    assert.equal(heavy.tier, "heavy");
    assert.equal(heavy.model, CODER_TIER_MODELS.heavy);
    assert.equal(junk.tier, "fast");
    const stored = await q<{ tier: string }>(`select tier from coder_jobs order by created_at`);
    assert.deepEqual(
      stored.map((row) => row.tier),
      ["fast", "heavy", "fast"],
    );
    const claimed = await claimNext(q, cred.id, { model: "qwen3-coder:30b", version: "1.19.5", host: "coder-host" });
    assert.equal(claimed.job?.id, fast.id);
    assert.equal(claimed.job?.tier, "fast");
    assert.equal(claimed.job?.model, CODER_TIER_MODELS.fast);
    assert.equal(coderModelAllowed(claimed.job?.model ?? ""), true);
    const overlay = opencodeRunConfig(["crok-review"], "/tmp/skills", claimed.job?.model ?? "");
    assert.equal(overlay.model, `ollama/${CODER_TIER_MODELS.fast}`);
    const heavyArgs = aiderArgs({
      message: "Use the heavy model.",
      readFiles: [],
      apiBase: "https://gpu.example:11434",
      model: `ollama_chat/${CODER_TIER_MODELS.heavy}`,
    });
    assert.ok(heavyArgs);
    assert.equal(heavyArgs?.includes(`ollama_chat/${CODER_TIER_MODELS.heavy}`), true);
    assert.equal(
      aiderArgs({
        message: "Use a cloud model.",
        readFiles: [],
        apiBase: "https://gpu.example:11434",
        model: "ollama_chat/gpt-4o",
      }),
      null,
    );
  });
});

describe("coder model warm-up", () => {
  const token = "gateway-token-value";
  const task = "Edit src/lib/clock-time.ts and mention the shop repository.";
  const env = {
    OLLAMA_BASE_URL: "https://gpu.example/v1",
    OLLAMA_API_BASE: "https://gpu.example:11434",
    OLLAMA_GATEWAY_TOKEN: token,
    NODE_EXTRA_CA_CERTS: "/etc/ssl/certs/crok-gpu-ca.pem",
  };

  function clock() {
    let now = 1_000_000;
    const sleeps: number[] = [];
    return {
      now: () => now,
      sleeps,
      sleep: async (ms: number) => {
        sleeps.push(ms);
        now += ms;
      },
    };
  }

  function headersOf(retryAfter?: string) {
    return {
      get(name: string) {
        return name.toLowerCase() === "retry-after" ? (retryAfter ?? null) : null;
      },
    };
  }

  it("is ready on the first try and does not log a wait", async () => {
    const time = clock();
    const logs: string[] = [];
    let started: string | null = null;
    const result = await withCoderModelReady({
      engine: "opencode",
      modelId: modelForTier("fast"),
      env,
      timeoutSec: 60,
      now: time.now,
      sleep: time.sleep,
      log: (line) => {
        logs.push(line);
      },
      fetchImpl: async (_url, init) => {
        assert.deepEqual(Object.keys(init).sort(), ["body", "headers", "method", "signal"]);
        assert.equal(init.method, "POST");
        assert.equal(init.headers.authorization, `Bearer ${token}`);
        assert.equal("dispatcher" in init, false);
        const body = JSON.parse(init.body) as { model: string; messages: { content: string }[]; max_tokens: number };
        assert.equal(body.model, CODER_TIER_MODELS.fast);
        assert.equal(body.messages[0]?.content, ".");
        assert.equal(body.max_tokens, 1);
        assert.equal(init.body.includes(task), false);
        assert.equal(init.body.includes(token), false);
        return { status: 200, headers: headersOf(), text: async () => "{\"ok\":true}" };
      },
      start: (id) => {
        started = id;
      },
    });
    assert.equal(result.ok, true);
    if (result.ok) assert.equal(result.modelId, CODER_TIER_MODELS.fast);
    assert.equal(started, CODER_TIER_MODELS.fast);
    assert.deepEqual(time.sleeps, []);
    assert.deepEqual(logs, []);
  });

  it("is ready after 503s and honors retry-after", async () => {
    const time = clock();
    const logs: string[] = [];
    const modelId = modelForTier("heavy");
    const steps = [
      { status: 503, body: `{"error":"Loading ${modelId}... (1:16)","retry_after":15,"loading":true}`, retryAfter: "15" },
      { status: 503, body: `{"error":"Loading ${modelId}... (1:31)","retry_after":15,"loading":true}` },
      { status: 503, body: `Loading ${modelId}... (1:46)`, retryAfter: "15" },
      { status: 503, body: `Loading ${modelId}... (2:01) Bearer ${token}`, retryAfter: "90" },
      { status: 200, body: "{\"ok\":true}" },
    ];
    let n = 0;
    let started = false;
    const result = await withCoderModelReady({
      engine: "aider",
      modelId,
      env,
      timeoutSec: 120,
      now: time.now,
      sleep: time.sleep,
      log: (line) => {
        logs.push(line);
      },
      fetchImpl: async (url, init) => {
        assert.equal(started, false);
        assert.equal(url, "https://gpu.example:11434/api/generate");
        const body = JSON.parse(init.body) as { model: string; prompt: string; options: { num_predict: number } };
        assert.equal(body.model, modelId);
        assert.equal(body.prompt, ".");
        assert.equal(body.options.num_predict, 1);
        assert.equal(init.body.includes(task), false);
        const step = steps[n];
        n += 1;
        assert.ok(step);
        return { status: step.status, headers: headersOf(step.retryAfter), text: async () => step.body };
      },
      start: () => {
        started = true;
      },
    });
    assert.equal(result.ok, true);
    assert.equal(started, true);
    assert.equal(n, steps.length);
    assert.deepEqual(time.sleeps, [15_000, 15_000, 15_000, 30_000]);
    assert.deepEqual(logs, [
      `waiting for model ${modelId} to load, 30s`,
      `waiting for model ${modelId} to load, 60s`,
    ]);
    assert.equal(logs.some((line) => line.includes(token)), false);
  });

  it("treats a connection reset as still loading", async () => {
    const time = clock();
    const modelId = modelForTier("fast");
    const cause = Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET" });
    const wrapped = new TypeError("fetch failed");
    wrapped.cause = cause;
    let n = 0;
    let started = false;
    const result = await withCoderModelReady({
      engine: "opencode",
      modelId,
      env,
      timeoutSec: 30,
      now: time.now,
      sleep: time.sleep,
      fetchImpl: async () => {
        n += 1;
        if (n === 1) throw wrapped;
        return { status: 200, headers: headersOf(), text: async () => "" };
      },
      start: () => {
        started = true;
      },
    });
    assert.equal(result.ok, true);
    assert.equal(started, true);
    assert.deepEqual(time.sleeps, [2_000]);
  });

  it("fails on timeout and does not start the child", async () => {
    for (const engine of CODER_ENGINES) {
      const time = clock();
      const logs: string[] = [];
      const modelId = modelForTier("big");
      let started = false;
      let calls = 0;
      const result = await withCoderModelReady({
        engine,
        modelId,
        env,
        timeoutSec: 40,
        now: time.now,
        sleep: time.sleep,
        log: (line) => {
        logs.push(line);
      },
        fetchImpl: async () => {
          calls += 1;
          return {
            status: 503,
            headers: headersOf("15"),
            text: async () => `Loading ${modelId}... (0:15) Bearer ${token}`,
          };
        },
        start: () => {
          started = true;
        },
      });
      assert.equal(started, false, engine);
      assert.equal(result.ok, false, engine);
      if (!result.ok) {
        assert.equal(result.error, `The model ${modelId} did not load in time. ${engine === "aider" ? "Aider" : "OpenCode"} was not started.`);
        assert.equal(result.error.includes(token), false);
      }
      assert.ok(calls >= 2, engine);
      assert.deepEqual(logs, [`waiting for model ${modelId} to load, 30s`]);
      assert.equal(logs.join("\n").includes(token), false);
    }
  });

  it("warms every tier on both engines before the child, with that tier's model id", async () => {
    assert.equal(coderJobModelId({ tier: "fast" }), CODER_TIER_MODELS.fast);
    assert.equal(coderJobModelId({ tier: "heavy" }), CODER_TIER_MODELS.heavy);
    assert.equal(coderJobModelId({ tier: "big" }), CODER_TIER_MODELS.big);
    assert.equal(coderJobModelId({ tier: "heavy", model: "gpt-4o" }), CODER_TIER_MODELS.heavy);
    assert.equal(coderJobModelId(undefined), CODER_TIER_MODELS.fast);
    for (const tier of CODER_TIERS) {
      const modelId = coderJobModelId({ tier, model: modelForTier(tier) });
      assert.equal(modelId, modelForTier(tier));
      for (const engine of CODER_ENGINES) {
        let fetched = false;
        let started: string | null = null;
        const result = await withCoderModelReady({
          engine,
          modelId,
          env,
          timeoutSec: 60,
          now: () => 0,
          sleep: async () => {
            throw new Error(`sleep before ready ${engine} ${tier}`);
          },
          fetchImpl: async (url, init) => {
            assert.equal(started, null, `${engine} ${tier}`);
            fetched = true;
            const body = JSON.parse(init.body) as { model: string; prompt?: string; messages?: { content: string }[] };
            assert.equal(body.model, modelId, `${engine} ${tier}`);
            assert.equal(JSON.stringify(body).includes(task), false);
            assert.equal(JSON.stringify(body).includes("AGENTS.md"), false);
            assert.equal(init.headers.authorization, `Bearer ${token}`);
            assert.equal(url.includes(token), false);
            if (engine === "aider") {
              assert.equal(url, "https://gpu.example:11434/api/generate");
              assert.equal(body.prompt, ".");
            } else {
              assert.equal(url, "https://gpu.example/v1/chat/completions");
              assert.equal(body.messages?.[0]?.content, ".");
            }
            return { status: 200, headers: headersOf(), text: async () => "" };
          },
          start: (id) => {
            assert.equal(fetched, true, `${engine} ${tier}`);
            started = id;
            const child = coderChildModel(engine, id);
            if (engine === "aider") {
              assert.equal(child, `ollama_chat/${modelId}`);
              assert.equal(aiderModelArg(child), child);
            } else {
              assert.equal(child, `ollama/${modelId}`);
              assert.equal(opencodeRunConfig([], "/tmp/skills", id).model, child);
            }
          },
        });
        assert.equal(result.ok, true, `${engine} ${tier}`);
        assert.equal(started, modelId, `${engine} ${tier}`);
      }
    }
  });

  it("clamps the warm timeout and refuses a cloud host before any request", async () => {
    assert.equal(coderWarmTimeoutSec(undefined), CODER_WARM_TIMEOUT_DEFAULT_SEC);
    assert.equal(coderWarmTimeoutSec(""), CODER_WARM_TIMEOUT_DEFAULT_SEC);
    assert.equal(coderWarmTimeoutSec("nope"), CODER_WARM_TIMEOUT_DEFAULT_SEC);
    assert.equal(coderWarmTimeoutSec("10"), CODER_WARM_TIMEOUT_MIN_SEC);
    assert.equal(coderWarmTimeoutSec("600"), 600);
    assert.equal(coderWarmTimeoutSec("90.9"), 90);
    assert.equal(coderWarmTimeoutSec("99999"), CODER_WARM_TIMEOUT_MAX_SEC);
    let called = false;
    const cloud = await withCoderModelReady({
      engine: "opencode",
      modelId: modelForTier("fast"),
      env: { ...env, OLLAMA_BASE_URL: "https://api.openai.com/v1" },
      timeoutSec: 30,
      fetchImpl: async () => {
        called = true;
        return { status: 200, headers: headersOf(), text: async () => "" };
      },
      start: () => {
        called = true;
      },
    });
    assert.equal(called, false);
    assert.equal(cloud.ok, false);
    if (!cloud.ok) {
      assert.match(cloud.error, /OpenCode was not started/);
      assert.equal(cloud.error.includes("openai.com"), false);
      assert.equal(cloud.error.includes(token), false);
    }
    const missing = await withCoderModelReady({
      engine: "aider",
      modelId: modelForTier("heavy"),
      env: { OLLAMA_GATEWAY_TOKEN: token },
      timeoutSec: 30,
      fetchImpl: async () => {
        called = true;
        return { status: 200, headers: headersOf(), text: async () => "" };
      },
      start: () => {
        called = true;
      },
    });
    assert.equal(called, false);
    assert.equal(missing.ok, false);
    if (!missing.ok) assert.match(missing.error, /OLLAMA_API_BASE/);
    const cert = Object.assign(new Error(`unable to verify ${token} /etc/ssl/certs/crok-gpu-ca.pem`), {
      code: "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
    });
    let certCalls = 0;
    let certStarted = false;
    const untrusted = await withCoderModelReady({
      engine: "opencode",
      modelId: modelForTier("fast"),
      env,
      timeoutSec: 600,
      now: () => 0,
      sleep: async () => {
        throw new Error("cert error must not wait");
      },
      fetchImpl: async () => {
        certCalls += 1;
        throw cert;
      },
      start: () => {
        certStarted = true;
      },
    });
    assert.equal(certCalls, 1);
    assert.equal(certStarted, false);
    assert.equal(untrusted.ok, false);
    if (!untrusted.ok) {
      assert.match(untrusted.error, /certificate was not trusted/);
      assert.match(untrusted.error, /OpenCode was not started/);
      assert.equal(untrusted.error.includes(token), false);
      assert.equal(untrusted.error.includes("crok-gpu-ca"), false);
    }
  });

  it("the runner waits before either engine starts, and the timeout is registered", () => {
    const runner = read("scripts/coder-runner.mjs");
    const follow = runner.slice(runner.indexOf("async function followChild("));
    const gate = follow.indexOf("withCoderModelReady(");
    const start = follow.indexOf("start: () => followChildSpawn");
    const spawnFn = follow.indexOf("async function followChildSpawn");
    const spawn = follow.indexOf("spawn(command, args");
    assert.ok(gate > 0 && start > gate && spawnFn > start && spawn > spawnFn);
    assert.match(runner, /checkName: "opencode", modelId/);
    assert.match(runner, /checkName: "aider", modelId/);
    assert.match(runner, /coderChildModel\("opencode", modelId\)/);
    assert.match(runner, /coderChildModel\("aider", modelId\)/);
    assert.match(runner, /process\.env\.CROK_CODER_WARM_TIMEOUT_SEC/);
    assert.match(runner, /fetchImpl: fetch/);
    assert.doesNotMatch(runner, /NODE_TLS_REJECT_UNAUTHORIZED|rejectUnauthorized\s*:\s*false/);
    const registry = read("scripts/config-registry.mjs");
    assert.match(registry, /CROK_CODER_WARM_TIMEOUT_SEC/);
    assert.match(read("docs/self-host-prod.md"), /CROK_CODER_WARM_TIMEOUT_SEC/);
    assert.match(read("ops/coder/README.md"), /CROK_CODER_WARM_TIMEOUT_SEC/);
    assert.match(read("docs/local-ai-coder.md"), /CROK_CODER_WARM_TIMEOUT_SEC/);
    assert.match(read("ops/coder/README.md"), /waiting for model <id> to load, <N>s/);
    assert.match(runner, /shouldReissueCoderTask\(/);
    assert.match(runner, /coderChildExitLine\(/);
    assert.match(runner, /rememberChildLog\(/);
    assert.match(runner, /reissuing the task once/);
  });

  it("retries a 429 while the card is busy and then starts", async () => {
    const time = clock();
    const modelId = modelForTier("heavy");
    let n = 0;
    let started = false;
    const result = await withCoderModelReady({
      engine: "opencode",
      modelId,
      env,
      timeoutSec: 120,
      now: time.now,
      sleep: time.sleep,
      fetchImpl: async () => {
        n += 1;
        if (n === 1) {
          return { status: 429, headers: headersOf("15"), text: async () => '{"error":"GPU busy","retry_after":15}' };
        }
        return { status: 200, headers: headersOf(), text: async () => "" };
      },
      start: () => {
        started = true;
      },
    });
    assert.equal(coderWarmShouldWait({ status: 429, body: "" }), true);
    assert.equal(coderWarmShouldWait({ status: 400, body: "context window" }), false);
    assert.equal(result.ok, true);
    assert.equal(started, true);
    assert.equal(n, 2);
    assert.deepEqual(time.sleeps, [15_000]);
  });
});

describe("long coder jobs", () => {
  it("records the child exit and keeps a redacted tail", () => {
    assert.equal(coderChildExitLine({ code: 0, signal: null }), "child exit code=0 signal=none");
    assert.equal(coderChildExitLine({ code: 1, signal: "" }), "child exit code=1 signal=none");
    assert.equal(coderChildExitLine({ code: null, signal: "SIGTERM" }), "child exit code=none signal=SIGTERM");
    assert.equal(coderChildExitLine({ code: null, signal: "token=abc" }), "child exit code=none signal=none");
    const tail = clipChildOutput(`${"z".repeat(CODER_CHILD_LOG_MAX)}\nOLLAMA_API_KEY=${"x".repeat(40)}\n`, CODER_CHILD_LOG_MAX);
    assert.equal(tail.length, CODER_CHILD_LOG_MAX);
    assert.equal(tail.includes("x".repeat(40)), false);
    assert.match(tail, /\[redacted\]/);
    assert.equal(coderChildLogPath("/home/opencode/work/crok-jobs/job"), "/home/opencode/work/crok-jobs/job.child.log");
  });

  it("words a recovered stream differently from a stopped process", () => {
    const recovered = coderRunFinish({
      exitCode: 1,
      stopping: false,
      change: "no-commits",
      inspectError: "",
      prUrl: "",
      publishError: "",
      startLine: "",
      engine: "opencode",
      log: "recovered from upstream disconnection during streaming\nno valid JSON data found in stream",
    });
    assert.match(recovered.error, /recovered after a disconnect/);
    assert.match(recovered.error, /exited 1/);
    assert.doesNotMatch(recovered.error, /stopped/);
    const crashed = coderRunFinish({
      exitCode: 1,
      stopping: false,
      change: "no-commits",
      inspectError: "",
      prUrl: "",
      publishError: "",
      startLine: "",
      signal: "SIGTERM",
      log: "",
    });
    assert.match(crashed.error, /stopped \(SIGTERM\)/);
    assert.equal(
      coderDeskError({ error: "OpenCode did not finish cleanly.", exitCode: 1, log: "client closed the stream" }).includes("recovered"),
      true,
    );
  });

  it("reissues the original task once and not after a signal or a second try", () => {
    const base = {
      attempt: 0,
      exitCode: 1,
      stopping: false,
      change: "no-commits" as const,
      blocked: false,
      inspectError: "",
      log: "",
    };
    assert.equal(shouldReissueCoderTask(base), true);
    assert.equal(shouldReissueCoderTask({ ...base, attempt: 1 }), false);
    assert.equal(shouldReissueCoderTask({ ...base, signal: "SIGTERM" }), false);
    assert.equal(shouldReissueCoderTask({ ...base, blocked: true }), false);
    assert.equal(shouldReissueCoderTask({ ...base, change: "publish" }), false);
    assert.equal(shouldReissueCoderTask({ ...base, exitCode: 0, log: "no files" }), false);
    assert.equal(shouldReissueCoderTask({ ...base, exitCode: 0, log: "context window exceeded, compacting" }), true);
    assert.equal(shouldReissueCoderTask({ ...base, stopping: true }), false);
  });

  it("puts context and output limits and the long timeouts on every llama-swap model", () => {
    const overlay = opencodeRunConfig(["crok-change"], "/tmp/skills", "glm-4.5-air-q4");
    assert.equal(overlay.model, "ollama/glm-4.5-air-q4");
    assert.equal(overlay.agent.title.disable, true);
    assert.equal(overlay.agent.summary.disable, true);
    assert.equal(overlay.provider.ollama.options.chunkTimeout, CODER_PROVIDER_TIMEOUT_MS);
    assert.equal(overlay.provider.ollama.options.headerTimeout, CODER_PROVIDER_TIMEOUT_MS);
    assert.equal(overlay.provider.ollama.options.timeout, false);
    assert.equal(overlay.provider.ollama.options.maxRetries, CODER_PROVIDER_MAX_RETRIES);
    for (const id of CODER_MODEL_ALLOWLIST) {
      assert.deepEqual(overlay.provider.ollama.models[id].limit, CODER_MODEL_LIMITS[id]);
      const context =
        id === "qwen4-code"
          ? CODER_QWEN4_CODE_CONTEXT_TOKENS
          : id === "strata-qwen38-flash-125b"
            ? CODER_STRATA_FLASH_CONTEXT_TOKENS
            : CODER_CONTEXT_TOKENS;
      assert.equal(CODER_MODEL_LIMITS[id].context, context);
      assert.equal(CODER_MODEL_LIMITS[id].output, CODER_OUTPUT_TOKENS);
      assert.ok(CODER_MODEL_LIMITS[id].output < CODER_MODEL_LIMITS[id].context);
    }
    const file = JSON.parse(read("opencode.json")) as {
      provider: { ollama: { options: { chunkTimeout: number; maxRetries: number }; models: Record<string, { limit: { context: number; output: number } }> } };
      agent: { title: { disable: boolean }; summary: { disable: boolean } };
    };
    assert.equal(file.agent.title.disable, true);
    assert.equal(file.agent.summary.disable, true);
    assert.equal(file.provider.ollama.options.chunkTimeout, CODER_PROVIDER_TIMEOUT_MS);
    assert.equal(file.provider.ollama.options.maxRetries, CODER_PROVIDER_MAX_RETRIES);
    assert.deepEqual(file.provider.ollama.models["glm-4.5-air-q4"].limit, opencodeProviderConfig().ollama.models["glm-4.5-air-q4"].limit);
    for (const id of CODER_MODEL_ALLOWLIST) {
      assert.deepEqual(file.provider.ollama.models[id].limit, CODER_MODEL_LIMITS[id], id);
    }
  });

  it("sets the Aider edit format per tier on the command and in the settings file", () => {
    assert.equal(aiderEditFormat("ollama_chat/qwen3-coder-30b-q4"), "diff");
    assert.equal(aiderEditFormat("glm-4.5-air-q4"), AIDER_EDIT_FORMAT["glm-4.5-air-q4"]);
    assert.equal(AIDER_EDIT_FORMAT["glm-4.5-air-q4"], "diff");
    assert.equal(AIDER_EDIT_FORMAT["qwen3-coder-480b-udq2"], "diff");
    const heavy = aiderArgs({
      message: "Fix the header.",
      readFiles: [],
      apiBase: "https://gpu.example:11434",
      model: "ollama_chat/glm-4.5-air-q4",
    });
    assert.ok(heavy);
    assert.equal(heavy[heavy.indexOf("--edit-format") + 1], "diff");
    assert.equal(heavy[heavy.indexOf("--editor-edit-format") + 1], "diff");
    // The runner commits. A Heavy commit-message call was the completion cut off at the limit in 330c0cdf.
    assert.equal(heavy.includes("--no-auto-commits"), true);
    assert.equal(heavy.includes("--auto-commits"), false);
    const fast = aiderArgs({
      message: "Fix the header.",
      readFiles: [],
      apiBase: "https://gpu.example:11434",
      model: "ollama_chat/qwen3-coder-30b-q4",
    });
    assert.equal(fast?.[fast.indexOf("--edit-format") + 1], "diff");
    const settings = read("ops/coder/aider.model.settings.yml");
    assert.match(settings, /name: ollama_chat\/glm-4\.5-air-q4\n {2}edit_format: diff/);
    assert.doesNotMatch(settings, /edit_format: whole/);
    assert.match(read("ops/coder/aider.conf.yml"), /^auto-commits: false$/m);
    assert.match(settings, /name: ollama_chat\/qwen3-coder-30b-q4\n {2}edit_format: diff/);
    assert.match(settings, /num_ctx: 65536/);
  });
});

describe("qwen4-code opt-in coder tier", () => {
  it("is on the allowlist and maps to its own llama-swap id", () => {
    assert.equal(CODER_TIERS.includes("qwen4-code"), true);
    assert.equal(coderModelAllowed("qwen4-code"), true);
    assert.equal(CODER_TIER_MODELS["qwen4-code"], "qwen4-code");
    assert.equal(modelForTier("qwen4-code"), "qwen4-code");
    assert.equal(modelForTier(" QWEN4-CODE "), "qwen4-code");
    assert.equal(cleanTier("qwen4-code"), "qwen4-code");
    assert.equal(coderJobModelId({ tier: "qwen4-code" }), "qwen4-code");
    assert.equal(coderChildModel("aider", "qwen4-code"), "ollama_chat/qwen4-code");
    assert.equal(coderChildModel("opencode", "qwen4-code"), "ollama/qwen4-code");
    assert.equal(aiderModelArg("ollama_chat/qwen4-code"), "ollama_chat/qwen4-code");
    assert.equal(coderTierForModel("qwen4-code"), "qwen4-code");
  });

  it("is opt-in and never the default tier", () => {
    assert.equal(CODER_DEFAULT_TIER, "fast");
    assert.deepEqual([...CODER_OPT_IN_TIERS], ["qwen4-code", "strata-qwen38-flash-125b", "strata-qwen4-35b"]);
    for (const value of [undefined, null, "", "fast", "gpt-4o", "qwen4", "qwen4-code:latest"]) {
      assert.equal(cleanTier(value), "fast", String(value));
      assert.equal(modelForTier(value), CODER_TIER_MODELS.fast, String(value));
    }
    assert.equal(coderJobModelId(undefined), CODER_TIER_MODELS.fast);
    assert.equal(coderJobModelId({ tier: "qwen4" }), CODER_TIER_MODELS.fast);
    const desk = read("src/components/coder-desk.tsx");
    assert.match(desk, /useState<CoderTier>\("fast"\)/);
    assert.match(desk, /<option value="qwen4-code">Qwen4 code \(opt-in\)<\/option>/);
    assert.equal(JSON.parse(read("opencode.json")).model, "ollama/qwen3-coder-30b-q4");
    assert.match(read("ops/coder/aider.conf.yml"), /^model: ollama_chat\/qwen3-coder-30b-q4$/m);
  });

  it("uses the 98304 context window and the Heavy run limit", () => {
    assert.equal(CODER_QWEN4_CODE_CONTEXT_TOKENS, 98_304);
    assert.deepEqual(CODER_MODEL_LIMITS["qwen4-code"], { context: 98_304, output: CODER_OUTPUT_TOKENS });
    assert.ok(CODER_MODEL_LIMITS["qwen4-code"].output < CODER_MODEL_LIMITS["qwen4-code"].context);
    assert.equal(coderJobTimeoutMs("qwen4-code"), 150 * 60_000);
    assert.equal(coderJobTimeoutMs("qwen4-code"), coderJobTimeoutMs("glm-4.5-air-q4"));
    assert.match(coderJobTimeoutText("qwen4-code", 150 * 60_000), /150-minute limit for the Qwen4 code tier/);
    const overlay = opencodeRunConfig(["crok-change"], "/tmp/skills", "qwen4-code");
    assert.equal(overlay.model, "ollama/qwen4-code");
    assert.deepEqual(overlay.provider.ollama.models["qwen4-code"].limit, { context: 98_304, output: 16_384 });
  });

  it("sets the Aider edit format to diff on the command and in the settings file", () => {
    assert.equal(AIDER_EDIT_FORMAT["qwen4-code"], "diff");
    assert.equal(aiderEditFormat("ollama_chat/qwen4-code"), "diff");
    const args = aiderArgs({
      message: "Fix the header.",
      readFiles: [],
      apiBase: "https://gpu.example:11434",
      model: "ollama_chat/qwen4-code",
    });
    assert.ok(args);
    assert.equal(args[args.indexOf("--edit-format") + 1], "diff");
    assert.equal(args[args.indexOf("--editor-edit-format") + 1], "diff");
    const settings = read("ops/coder/aider.model.settings.yml");
    assert.match(settings, /name: ollama_chat\/qwen4-code\n {2}edit_format: diff/);
    assert.match(settings, /name: ollama_chat\/qwen4-code[\s\S]*?num_ctx: 98304/);
  });

  it("stores the qwen4-code tier only when it is picked and returns its id on claim", async () => {
    const cred = await createCredential(q, owner, { label: "the coder container" });
    const picked = await submitJob(q, owner, { task: "Use the opt-in model.", skills: [], tier: "qwen4-code" });
    const plain = await submitJob(q, owner, { task: "Keep the header.", skills: [] });
    assert.equal(picked.tier, "qwen4-code");
    assert.equal(picked.model, "qwen4-code");
    assert.equal(plain.tier, "fast");
    assert.equal(plain.model, CODER_TIER_MODELS.fast);
    const first = await claimNext(q, cred.id, { model: "qwen3-coder-30b-q4", version: "1.19.5", host: "coder-host" });
    assert.equal(first.job?.id, picked.id);
    assert.equal(first.job?.tier, "qwen4-code");
    assert.equal(first.job?.model, "qwen4-code");
  });

  it("keeps the tier check migration additive and reversible", () => {
    const up = read("migrations/0285_coder_qwen4_code_tier.sql");
    assert.match(up, /check \(tier in \('fast', 'heavy', 'big', 'qwen4-code'\)\)/);
    assert.doesNotMatch(up, /drop column|delete from coder_jobs/i);
    assert.match(read("migrations/0236_lab_gpu_coder_tier.sql"), /tier text not null default 'fast'/);
    const down = read("migrations/down/0285_coder_qwen4_code_tier.sql");
    assert.match(down, /check \(tier in \('fast', 'heavy', 'big'\)\)/);
  });
});

describe("Strata opt-in coder tiers", () => {
  const strata = [
    { tier: "strata-qwen38-flash-125b", context: 131_072, label: "Strata Qwen3.8 Flash 125B" },
    { tier: "strata-qwen4-35b", context: 65_536, label: "Strata Qwen4 35B" },
  ] as const;

  it("are on the allowlist and map to their own llama-swap ids", () => {
    for (const { tier } of strata) {
      assert.equal(CODER_TIERS.includes(tier), true, tier);
      assert.equal(coderModelAllowed(tier), true, tier);
      assert.equal(CODER_TIER_MODELS[tier], tier);
      assert.equal(modelForTier(tier), tier);
      assert.equal(modelForTier(` ${tier.toUpperCase()} `), tier);
      assert.equal(cleanTier(tier), tier);
      assert.equal(coderJobModelId({ tier }), tier);
      assert.equal(coderChildModel("aider", tier), `ollama_chat/${tier}`);
      assert.equal(coderChildModel("opencode", tier), `ollama/${tier}`);
      assert.equal(aiderModelArg(`ollama_chat/${tier}`), `ollama_chat/${tier}`);
      assert.equal(coderTierForModel(tier), tier);
    }
    assert.equal(coderModelAllowed("strata-qwen38-flash"), false);
  });

  it("are opt-in, never the default, and fit the submit validator", () => {
    assert.equal(CODER_DEFAULT_TIER, "fast");
    for (const value of ["strata", "strata-qwen38-flash-125b:latest", "strata-qwen4", ""]) {
      assert.equal(cleanTier(value), "fast", value);
      assert.equal(modelForTier(value), CODER_TIER_MODELS.fast, value);
    }
    const desk = read("src/components/coder-desk.tsx");
    assert.match(desk, /useState<CoderTier>\("fast"\)/);
    for (const { tier, label } of strata) {
      assert.ok(desk.includes(`<option value="${tier}">${label} (opt-in)</option>`), tier);
    }
    // The submit validator used to cap tier at 16 characters, which is shorter than the 125B tier id.
    const submit = read("src/lib/coder-desk.ts");
    const cap = Number(/tier: z\.string\(\)\.max\((\d+)\)\.optional\(\)/.exec(submit)?.[1]);
    for (const { tier } of strata) assert.ok(tier.length <= cap, `${tier} is ${tier.length} chars, cap ${cap}`);
    assert.equal(JSON.parse(read("opencode.json")).model, "ollama/qwen3-coder-30b-q4");
  });

  it("use their own context windows and the Heavy run limit", () => {
    assert.equal(CODER_STRATA_FLASH_CONTEXT_TOKENS, 131_072);
    assert.equal(CODER_STRATA_QWEN4_CONTEXT_TOKENS, 65_536);
    const file = JSON.parse(read("opencode.json")) as {
      provider: { ollama: { models: Record<string, { limit: { context: number; output: number } }> } };
    };
    for (const { tier, context, label } of strata) {
      assert.deepEqual(CODER_MODEL_LIMITS[tier], { context, output: CODER_OUTPUT_TOKENS });
      assert.ok(CODER_MODEL_LIMITS[tier].output < CODER_MODEL_LIMITS[tier].context);
      assert.equal(coderJobTimeoutMs(tier), 150 * 60_000);
      assert.match(coderJobTimeoutText(tier, 150 * 60_000), new RegExp(`150-minute limit for the ${label.replace(/\./g, "\\.")} tier`));
      const overlay = opencodeRunConfig(["crok-change"], "/tmp/skills", tier);
      assert.equal(overlay.model, `ollama/${tier}`);
      assert.deepEqual(overlay.provider.ollama.models[tier].limit, { context, output: 16_384 });
      assert.deepEqual(file.provider.ollama.models[tier].limit, { context, output: 16_384 });
    }
  });

  it("set the Aider edit format to diff on the command and in the settings file", () => {
    const settings = read("ops/coder/aider.model.settings.yml");
    for (const { tier, context } of strata) {
      assert.equal(AIDER_EDIT_FORMAT[tier], "diff");
      assert.equal(aiderEditFormat(`ollama_chat/${tier}`), "diff");
      const args = aiderArgs({
        message: "Fix the header.",
        readFiles: [],
        apiBase: "https://gpu.example:11434",
        model: `ollama_chat/${tier}`,
      });
      assert.ok(args);
      assert.equal(args[args.indexOf("--edit-format") + 1], "diff");
      assert.equal(args[args.indexOf("--editor-edit-format") + 1], "diff");
      assert.ok(settings.includes(`name: ollama_chat/${tier}\n  edit_format: diff`), tier);
      assert.match(settings, new RegExp(`name: ollama_chat/${tier}[\\s\\S]*?num_ctx: ${context}`));
    }
  });

  it("store a Strata tier only when it is picked and return its id on claim", async () => {
    const cred = await createCredential(q, owner, { label: "strata runner" });
    const flash = await submitJob(q, owner, { task: "Use the 125B model.", skills: [], tier: "strata-qwen38-flash-125b" });
    const small = await submitJob(q, owner, { task: "Use the 35B model.", skills: [], tier: "strata-qwen4-35b" });
    assert.equal(flash.tier, "strata-qwen38-flash-125b");
    assert.equal(flash.model, "strata-qwen38-flash-125b");
    assert.equal(small.tier, "strata-qwen4-35b");
    assert.equal(small.model, "strata-qwen4-35b");
    const first = await claimNext(q, cred.id, { model: "qwen3-coder-30b-q4", version: "1.19.5", host: "runner" });
    assert.equal(first.job?.id, flash.id);
    assert.equal(first.job?.tier, "strata-qwen38-flash-125b");
    assert.equal(first.job?.model, "strata-qwen38-flash-125b");
  });

  it("keep the tier check migration additive and reversible", () => {
    const up = read("migrations/0288_coder_strata_tiers.sql");
    assert.match(
      up,
      /check \(tier in \('fast', 'heavy', 'big', 'qwen4-code', 'strata-qwen38-flash-125b', 'strata-qwen4-35b'\)\)/,
    );
    assert.doesNotMatch(up, /drop column|delete from coder_jobs/i);
    const down = read("migrations/down/0288_coder_strata_tiers.sql");
    assert.match(down, /check \(tier in \('fast', 'heavy', 'big', 'qwen4-code'\)\)/);
  });
});
