/**
 * Developer desk rules. No database and no server imports, so the page,
 * the runner, and the tests share one set of checks.
 *
 * OpenCode 1.19.5 loads a skill from SKILL.md. It scans
 * .opencode/skill and .opencode/skills, plus .claude/skills and
 * .agents/skills, and any directory in skills.paths. A skill whose
 * permission is deny is hidden. See docs/local-ai-coder.md.
 */
import { createHash, randomBytes } from "node:crypto";
import { join, resolve, sep } from "node:path";
import {
  AIDER_EDIT_FORMAT,
  CODER_MODEL_ALLOWLIST,
  CODER_MODEL_LIMITS,
  CODER_TIER_MODELS,
  coderModelAllowed,
  modelForTier,
  type CoderTier,
} from "./coder-tier.ts";

export {
  AIDER_EDIT_FORMAT,
  CODER_BIG_TIER_NOTE,
  CODER_CONTEXT_TOKENS,
  CODER_DEFAULT_TIER,
  CODER_OPT_IN_TIERS,
  CODER_QWEN4_CODE_CONTEXT_TOKENS,
  CODER_QWEN4_CODE_TIER_NOTE,
  CODER_STRATA_FLASH_CONTEXT_TOKENS,
  CODER_STRATA_QWEN4_CONTEXT_TOKENS,
  CODER_MODEL_ALLOWLIST,
  CODER_MODEL_LIMITS,
  CODER_OUTPUT_TOKENS,
  CODER_TIER_MODELS,
  CODER_TIERS,
  cleanTier,
  coderModelAllowed,
  modelForTier,
  type CoderTier,
} from "./coder-tier.ts";

export const CODER_SCOPE = "coder";
export const CODER_FORBIDDEN = "Only an Owner or Admin of this install can use the Developer desk.";
export const CODER_RUNNER_PATH = "/api/coder-runner";
export const HEARTBEAT_FRESH_MS = 90_000;
export const RUNNING_STALE_MS = 180_000;
export const LOG_TAIL_CHARS = 48_000;
/** Last bytes of a failed child's stdout and stderr kept beside the worktree. */
export const CODER_CHILD_LOG_MAX = 65_536;
export const TASK_MAX = 4_000;
export const SKILL_MAX = 4;

export const JOB_STATUSES = ["queued", "running", "cancelled", "succeeded", "failed"] as const;
export type JobStatus = (typeof JOB_STATUSES)[number];

export const CODER_ENGINES = ["opencode", "aider"] as const;
export type CoderEngine = (typeof CODER_ENGINES)[number];

export function engineLabel(engine: string | null | undefined): string {
  return engine === "aider" ? "Aider" : "OpenCode";
}

export type DeskActor = {
  signedIn: boolean;
  /** May open the desk. */
  installOps: boolean;
  /** May submit, cancel, change a skill, or mint a credential. A business owner is read-only. The software owner is not. */
  canWrite?: boolean;
};

export class CoderDeskError extends Error {
  status: 400 | 401 | 403 | 409;
  constructor(status: 400 | 401 | 403 | 409, message: string) {
    super(message);
    this.name = "CoderDeskError";
    this.status = status;
  }
}

export function deskAccess(actor: DeskActor): { ok: true } | { ok: false; status: 401 | 403 } {
  if (!actor.signedIn) return { ok: false, status: 401 };
  if (!actor.installOps) return { ok: false, status: 403 };
  return { ok: true };
}

export function cleanEngine(value: unknown): CoderEngine {
  const text = String(value ?? "").trim().toLowerCase();
  if (!text || text === "opencode") return "opencode";
  if (text === "aider") return "aider";
  throw new CoderDeskError(400, "Pick OpenCode or Aider.");
}

export function assertDesk(actor: DeskActor): void {
  const gate = deskAccess(actor);
  if (!gate.ok) {
    throw new CoderDeskError(gate.status, gate.status === 401 ? "Sign in required." : CODER_FORBIDDEN);
  }
}

/** Mutations. A business owner is 403. The software owner is allowed when canWrite is set. Older callers with only installOps keep write access. */
export function assertDeskWrite(actor: DeskActor): void {
  assertDesk(actor);
  if ((actor.canWrite ?? actor.installOps) !== true) {
    throw new CoderDeskError(403, CODER_FORBIDDEN);
  }
}

/** The runner credential may claim jobs and post logs. It may not do anything else. */
export function credentialScopeOk(scopes: readonly string[] | null | undefined): boolean {
  return Array.isArray(scopes) && scopes.length === 1 && scopes[0] === CODER_SCOPE;
}

export type RunnerAuth =
  | { ok: true; id: string }
  | { ok: false; status: 401 | 403 };

export function authenticateRunner(
  row: { id: string; scopes: string[] | null; revokedAt: string | null } | null,
): RunnerAuth {
  if (!row || row.revokedAt) return { ok: false, status: 401 };
  if (!credentialScopeOk(row.scopes)) return { ok: false, status: 403 };
  return { ok: true, id: row.id };
}

export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function newRunnerToken(): { token: string; hash: string; prefix: string } {
  const token = `crok_coder_${randomBytes(32).toString("base64url")}`;
  return { token, hash: hashToken(token), prefix: token.slice(0, 16) };
}

const SECRET_ASSIGNMENT =
  /\b(token|secret|password|api[_-]?key|authorization)\b\s*[=:]\s*([^\s'"]+|(['"])(?:\\.|(?!\3).)*\3)/gi;
const ENV_ASSIGNMENT = /\b([A-Za-z0-9_]*(?:TOKEN|SECRET|PASSWORD|API_KEY|APIKEY))\s*=\s*\S+/gi;
const BEARER = /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi;
const CODER_TOKEN = /\bcrok_coder_[A-Za-z0-9_-]{12,}/g;
const GITHUB_TOKEN = /\b(?:ghp|gho|ghu|ghs|github_pat)_[A-Za-z0-9_]{8,}/g;
const SK_TOKEN = /\bsk-[A-Za-z0-9_-]{12,}/g;

/** Hide values that look like a credential. The surrounding words stay. */
export function redactSecrets(text: string): string {
  return text
    .replace(BEARER, "Bearer [redacted]")
    .replace(CODER_TOKEN, "crok_coder_[redacted]")
    .replace(GITHUB_TOKEN, "[redacted]")
    .replace(SK_TOKEN, "[redacted]")
    .replace(ENV_ASSIGNMENT, (_all, key: string) => `${key}=[redacted]`)
    .replace(SECRET_ASSIGNMENT, (_all, key: string) => `${key}=[redacted]`);
}

export function clip(text: string, max: number): string {
  const clean = text.replace(/\u0000/g, "").trim();
  return clean.length <= max ? clean : clean.slice(0, max);
}

export function cleanTask(task: string): string {
  const text = redactSecrets(clip(task, TASK_MAX));
  if (!text) throw new CoderDeskError(400, "Write a task first.");
  return text;
}

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export function cleanSkillSlugs(slugs: readonly string[], known: ReadonlySet<string>, enabled: ReadonlySet<string>): string[] {
  const out: string[] = [];
  for (const raw of slugs) {
    const slug = raw.trim().toLowerCase();
    if (!slug) continue;
    if (!SLUG.test(slug) || slug.length > 64) throw new CoderDeskError(400, "That skill is not in the library.");
    if (!known.has(slug)) throw new CoderDeskError(400, "That skill is not in the library.");
    if (!enabled.has(slug)) throw new CoderDeskError(400, "That skill is turned off.");
    if (!out.includes(slug)) out.push(slug);
  }
  if (out.length > SKILL_MAX) throw new CoderDeskError(400, `Pick at most ${SKILL_MAX} skills.`);
  return out;
}

export function branchForJob(id: string): string {
  const hex = id.replace(/-/g, "").toLowerCase();
  if (!/^[0-9a-f]{8,}$/.test(hex)) return "";
  return `coder/${hex.slice(0, 8)}`;
}

/**
 * Written by a generator. A job whose commits touch only these paths did no shop work.
 * `src/lib/build-info.generated.json` is gitignored; the other two are tracked.
 */
export const GENERATED_JOB_FILES = [
  "src/routeTree.gen.ts",
  "src/lib/build-info.generated.ts",
  "src/lib/build-info.generated.json",
] as const;

export function isGeneratedJobFile(path: string): boolean {
  let text = path.trim().replaceAll("\\", "/");
  if (text.startsWith('"') && text.endsWith('"') && text.length >= 2) text = text.slice(1, -1);
  text = text.replace(/^\.\//, "");
  if ((GENERATED_JOB_FILES as readonly string[]).includes(text)) return true;
  return text === "ai-map" || text.startsWith("ai-map/");
}

export function coderPrompt(input: { id: string; task: string; skills: readonly string[] }): string {
  const branch = branchForJob(input.id);
  const skills = input.skills.length
    ? `Load each of these skills with the skill tool before you edit: ${input.skills.join(", ")}.`
    : "No extra skill is selected.";
  return [
    `You are already on branch ${branch}. Stay on that branch.`,
    skills,
    "Do not push, merge, deploy, or run migrations. Do not pass --auto.",
    "The runner commits allowed files after you exit. Do not commit .github, .forgejo, migrations, opencode.json, AGENTS.md, or a .env file.",
    `Do not edit or commit generated files: ${GENERATED_JOB_FILES.join(", ")}.`,
    "If you cannot make the change, say No change made and why. Do not claim success.",
    "Follow AGENTS.md. When you finish a real change, add one line and nothing after it:",
    "CROK_CHECKS typecheck=pass tests=pass",
    "Use pass or fail for each command you actually ran. Omit a command you did not run.",
    "",
    input.task,
  ].join("\n");
}

export type SkillPermission = Record<string, "allow" | "deny">;

/**
 * Per-run config merged on top of opencode.json. The deny rule is first.
 * OpenCode keeps the last matching rule, so each selected name is allowed
 * and every other skill stays hidden.
 */
export function skillOverlay(skills: readonly string[], skillPath: string): {
  skills: { paths: string[] };
  agent: { "crok-headless": { permission: { skill: SkillPermission } } };
} {
  const skill: SkillPermission = { "*": "deny" };
  for (const name of skills) {
    if (SLUG.test(name)) skill[name] = "allow";
  }
  return {
    skills: { paths: [skillPath] },
    agent: { "crok-headless": { permission: { skill } } },
  };
}

export function opencodeArgs(prompt: string): string[] {
  return ["run", "--agent", "crok-headless", "--", prompt];
}

/** OpenCode 1.19 SSE idle and header wait. A Heavy first token can take about 20 minutes. */
export const CODER_PROVIDER_TIMEOUT_MS = 60 * 60 * 1000;
/** Enough 429 retries for a title or compaction call queued behind one long completion. */
export const CODER_PROVIDER_MAX_RETRIES = 8;

const OPENCODE_MODEL_NAMES: Record<(typeof CODER_MODEL_ALLOWLIST)[number], string> = {
  "qwen3-coder-30b-q4": "Qwen3-Coder 30B Q4 (fast)",
  "qwen3-coder-30b-q5": "Qwen3-Coder 30B Q5",
  "glm-4.5-air-q4": "GLM 4.5 Air Q4 (heavy)",
  "gpt-oss-120b-mxfp4": "GPT-OSS 120B (heavy)",
  "qwen3-coder-480b-udq2": "Qwen3-Coder 480B (big)",
  "qwen4-code": "Qwen4 code (opt-in)",
  "strata-qwen38-flash-125b": "Strata Qwen3.8 Flash 125B (opt-in)",
  "strata-qwen4-35b": "Strata Qwen4 35B (opt-in)",
};

/**
 * Provider block merged into the job. Limits are on every llama-swap id so
 * OpenCode compacts against the real window. Title and summary stay off in
 * the agent block beside this, so those calls do not take the card.
 */
export function opencodeProviderConfig(): {
  ollama: {
    npm: string;
    name: string;
    options: {
      baseURL: string;
      apiKey: string;
      chunkTimeout: number;
      headerTimeout: number;
      timeout: false;
      maxRetries: number;
    };
    models: Record<string, { name: string; limit: { context: number; output: number } }>;
  };
} {
  const models: Record<string, { name: string; limit: { context: number; output: number } }> = {};
  for (const id of CODER_MODEL_ALLOWLIST) {
    models[id] = { name: OPENCODE_MODEL_NAMES[id], limit: { ...CODER_MODEL_LIMITS[id] } };
  }
  return {
    ollama: {
      npm: "@ai-sdk/openai-compatible",
      name: "Ollama (local)",
      options: {
        baseURL: "{env:OLLAMA_BASE_URL}",
        apiKey: "{env:OLLAMA_GATEWAY_TOKEN}",
        chunkTimeout: CODER_PROVIDER_TIMEOUT_MS,
        headerTimeout: CODER_PROVIDER_TIMEOUT_MS,
        timeout: false,
        maxRetries: CODER_PROVIDER_MAX_RETRIES,
      },
      models,
    },
  };
}

/**
 * Per-job OpenCode config. The model id is an allowlisted llama-swap name.
 * The gateway translates it. A missing or foreign id falls back to Fast.
 * Title and summary are disabled so they do not sit on the card beside the task.
 */
export function opencodeRunConfig(skills: readonly string[], skillPath: string, modelId: string): ReturnType<typeof skillOverlay> & {
  model: string;
  provider: ReturnType<typeof opencodeProviderConfig>;
  agent: ReturnType<typeof skillOverlay>["agent"] & {
    title: { disable: true };
    summary: { disable: true };
  };
} {
  const id = coderModelAllowed(modelId) ? modelId.trim() : modelForTier("fast");
  const overlay = skillOverlay(skills, skillPath);
  return {
    ...overlay,
    model: `ollama/${id}`,
    provider: opencodeProviderConfig(),
    agent: {
      ...overlay.agent,
      title: { disable: true },
      summary: { disable: true },
    },
  };
}

const SPAWN_NAME = /^[A-Za-z0-9._+/-]+$/;
const SPAWN_CODE = /^[A-Za-z0-9]+$/;

/**
 * A failed spawn, safe to store. The code and the command only.
 * Arguments and environment values stay out.
 */
export function spawnFailureText(command: string, code: string): string {
  const cmd = SPAWN_NAME.test(command) ? command : "command";
  const reason = SPAWN_CODE.test(code) ? code : "error";
  return redactSecrets(`spawn ${cmd} ${reason}`);
}

/** Gateway names the runner needs. Values are never returned. */
export const CODER_GATEWAY_ENV = ["OLLAMA_BASE_URL", "OLLAMA_GATEWAY_TOKEN", "NODE_EXTRA_CA_CERTS"] as const;

export function missingGatewayEnv(env: Readonly<Record<string, string | undefined>>): string[] {
  return CODER_GATEWAY_ENV.filter((name) => !(env[name] ?? "").trim());
}

/** Flag check for a command we spawn. The task text may mention a blocked word. */
export function argsStayNarrow(args: readonly string[]): boolean {
  for (const arg of args) {
    if (arg === "--auto" || arg === "--force" || arg === "-f" || arg.startsWith("--force")) return false;
    if (arg === "merge") return false;
    if (arg === "seed-sample" || arg.includes("seed-sample --replace")) return false;
  }
  return true;
}

const BRANCH = /^coder\/[0-9a-f]{8}$/;

export function pushArgs(branch: string): string[] | null {
  if (!BRANCH.test(branch)) return null;
  return ["push", "-u", "origin", `HEAD:refs/heads/${branch}`];
}

export function prArgs(branch: string, title: string, body: string, opts: { draft?: boolean } = {}): string[] | null {
  if (!pushArgs(branch)) return null;
  const safeTitle = clip(redactSecrets(title), 72) || "Coder task";
  const safeBody = clip(redactSecrets(body), 2_000);
  const args = ["pr", "create", "--base", "main", "--head", branch, "--title", safeTitle, "--body", safeBody];
  if (opts.draft) args.push("--draft");
  return args;
}

/** Waits between `gh pr create` tries. The branch is already pushed, so a retry is safe. */
export const PR_CREATE_RETRY_MS = [5_000, 20_000] as const;

/**
 * Desk text when the branch was pushed and no pull request could be opened.
 * The first `gh pr create` error is kept, redacted and on one line, so the
 * cause is not hidden behind the fallback lookup.
 */
export function prCreateFailureText(branch: string, createError: string, tool = "gh"): string {
  const detail = redactSecrets(createError).replace(/\s+/g, " ").trim().slice(0, 240);
  const name = pushArgs(branch) ? branch : "the job branch";
  const via = tool === "forgejo" ? "forgejo" : "gh";
  return `The branch ${name} was pushed, but the pull request was not opened.${detail ? ` ${via}: ${detail}` : ""}`;
}

/** Body lines for a pull request opened after the engine was stopped. */
export function stoppedEngineNote(label: string): string {
  return `${label} was stopped before it finished, so this pull request is a draft. Its checks were not confirmed by the engine. Review before marking it ready.`;
}

const PROGRESS_LINE = /^\s*(?:Scanning repo|Updating repo map|Initial repo scan)[^\n]*?\b\d{1,3}%\|/;

/**
 * Drop tqdm progress frames from engine output. Aider redraws "Scanning repo"
 * with carriage returns, and thousands of frames pushed the useful lines out
 * of the 48 KB desk tail. The 100% frame is kept as one line.
 */
export function dropProgressFrames(lines: readonly string[]): string[] {
  const out: string[] = [];
  for (const line of lines) {
    if (PROGRESS_LINE.test(line) && !/\b100%\|/.test(line)) continue;
    out.push(line);
  }
  return out;
}

/**
 * Stateful line filter for one child. Feed raw chunks; get back whole lines
 * with progress frames removed. `flush` returns the partial last line.
 */
export function childOutputFilter(): { push(chunk: string): string; flush(): string } {
  let pending = "";
  return {
    push(chunk: string): string {
      pending += chunk;
      const parts = pending.split(/\r\n|\r|\n/);
      pending = parts.pop() ?? "";
      if (pending.length > 8_192) {
        parts.push(pending);
        pending = "";
      }
      const kept = dropProgressFrames(parts);
      return kept.length ? `${kept.join("\n")}\n` : "";
    },
    flush(): string {
      const rest = pending;
      pending = "";
      const kept = dropProgressFrames([rest]).filter((line) => line.length > 0);
      return kept.length ? `${kept.join("\n")}\n` : "";
    },
  };
}

/** Fetch, then hard-reset this checkout onto origin/main. Ignored files stay. */
export const CLEAN_FETCH_ARGS = ["fetch", "origin", "main"] as const;
export const CLEAN_RESET_ARGS = ["reset", "--hard", "origin/main"] as const;
/** Untracked files and directories that are not gitignored. Not `-x`. */
export const CLEAN_UNTRACKED_ARGS = ["clean", "-fd"] as const;
/** Leave the current branch so a stale `coder/*` branch can be deleted. */
export const CLEAN_DETACH_ARGS = ["checkout", "--detach", "origin/main"] as const;
export const LIST_LOCAL_CODER_BRANCHES_ARGS = ["for-each-ref", "--format=%(refname:short)", "refs/heads/coder"] as const;

/** Local job branches only. Anything else, including `main`, is refused. */
export function deleteLocalCoderBranchArgs(name: string): string[] | null {
  if (!BRANCH.test(name)) return null;
  return ["branch", "-D", name];
}

export function createJobBranchArgs(branch: string): string[] | null {
  if (!BRANCH.test(branch)) return null;
  return ["checkout", "-b", branch];
}

/** Failed job worktrees are removed after this long, or when the next job starts. */
export const JOB_WORKTREE_KEEP_MS = 6 * 60 * 60 * 1000;

const JOB_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Sibling of the checkout unless `CROK_CODER_JOBS` is set. Never inside the checkout. */
export function coderJobsRoot(repo: string, override?: string | null): string | null {
  const raw = (override ?? "").trim();
  const root = resolve(raw || join(repo, "..", "crok-jobs"));
  const base = resolve(repo);
  if (root === base || root.startsWith(base + sep)) return null;
  return root;
}

export function jobWorktreePath(jobsRoot: string, jobId: string): string | null {
  const id = jobId.trim().toLowerCase();
  if (!JOB_ID.test(id)) return null;
  const root = resolve(jobsRoot);
  if (root === sep) return null;
  return join(root, id);
}

export function failedWorktreeMarker(worktree: string): string {
  return `${worktree}.failed`;
}

export function shouldDropFailedWorktree(input: { failedAt: number; now: number; nextJob: boolean }): boolean {
  if (!Number.isFinite(input.failedAt)) return true;
  if (input.nextJob) return true;
  return input.now - input.failedAt >= JOB_WORKTREE_KEEP_MS;
}

/** New worktree on `origin/main`. Does not switch the checkout that owns the git dir. */
export function worktreeAddArgs(worktree: string, branch: string): string[] | null {
  if (!BRANCH.test(branch)) return null;
  if (!worktree || worktree.startsWith("-") || worktree.includes("\0")) return null;
  return ["worktree", "add", "-b", branch, worktree, "origin/main"];
}

export function worktreeRemoveArgs(worktree: string): string[] | null {
  if (!worktree || worktree.startsWith("-") || worktree.includes("\0")) return null;
  return ["worktree", "remove", worktree];
}

export function normalizeJobPath(path: string): string {
  let text = path.trim().replaceAll("\\", "/");
  if (text.startsWith('"') && text.endsWith('"') && text.length >= 2) text = text.slice(1, -1);
  text = text.replace(/^\.\//, "").replace(/\/+$/, "");
  return text;
}

/** Paths the runner will not stage or push. */
export function isProtectedJobPath(path: string): boolean {
  const text = normalizeJobPath(path);
  if (!text || text.startsWith("/") || text.startsWith("-")) return true;
  const parts = text.split("/");
  if (parts.some((seg) => !seg || seg === "." || seg === "..")) return true;
  if (text === "opencode.json" || text === "AGENTS.md") return true;
  if (text === ".github" || text.startsWith(".github/")) return true;
  if (text === ".forgejo" || text.startsWith(".forgejo/")) return true;
  if (text === "migrations" || text.startsWith("migrations/")) return true;
  const base = parts[parts.length - 1] ?? "";
  return base.startsWith(".env");
}

export type StagePlan = { ok: true; args: string[] } | { ok: false; blocked: string[] };

/** `git add -- <paths>`. Any protected path refuses the whole set. */
export function stageAllowedArgs(paths: readonly string[]): StagePlan {
  const allowed: string[] = [];
  const blocked: string[] = [];
  const seen = new Set<string>();
  for (const raw of paths) {
    const text = normalizeJobPath(raw);
    if (!text || seen.has(text)) continue;
    seen.add(text);
    if (isProtectedJobPath(text)) blocked.push(text);
    else allowed.push(text);
  }
  if (blocked.length) return { ok: false, blocked };
  if (!allowed.length) return { ok: true, args: [] };
  return { ok: true, args: ["add", "--", ...allowed] };
}

/** Task title line. The git identity already configured for the coder user is not replaced. */
export function runnerCommitArgs(task: string): string[] {
  const title = clip(redactSecrets((task.split("\n")[0] || "").trim()), 72) || "Coder task";
  return ["commit", "-m", title];
}

export function protectedChangeSummary(paths: readonly string[]): string {
  const list = [...new Set(paths.map((path) => normalizeJobPath(path)).filter(Boolean))];
  const shown = list.slice(0, 12);
  const extra = list.length > shown.length ? `, and ${list.length - shown.length} more` : "";
  return `Refusing the job. These paths are not committed or pushed: ${shown.join(", ")}${extra}.`;
}

export function cleanStartFailure(
  step: "fetch" | "reset" | "clean" | "branch" | "worktree" | "install",
  detail: string,
  engine = "opencode",
): string {
  const label = engineLabel(engine);
  const lead =
    step === "fetch"
      ? `Could not fetch origin. ${label} was not started.`
      : step === "reset"
        ? `Could not reset the coder checkout to origin/main. ${label} was not started.`
        : step === "clean"
          ? `Could not clean untracked files in the coder checkout. ${label} was not started.`
          : step === "worktree"
            ? `Could not prepare the job worktree. ${label} was not started.`
            : step === "install"
              ? `Could not install dependencies in the job worktree. ${label} was not started.`
              : `Could not prepare the job branch. ${label} was not started.`;
  const extra = redactSecrets(detail).replace(/\s+/g, " ").trim().slice(0, 240);
  return extra ? `${lead} ${extra}` : lead;
}

export function noChangeSummary(engine?: string | null): string {
  return `No change made: ${engineLabel(engine)} finished without a commit, and the runner found no files to commit.`;
}

/**
 * Files were still uncommitted after the engine exited.
 * The runner commits allowed paths itself; this is the leftover case.
 */
export function uncommittedSummary(count: number): string {
  const n = Math.max(0, Math.trunc(count));
  const files = n === 1 ? "1 file" : `${n} files`;
  return `OpenCode left ${files} uncommitted. The runner commits allowed files with git add -- <paths>. git add . is blocked.`;
}

const PORCELAIN_STATUS = new Set([" ", "M", "A", "D", "R", "C", "U", "T", "?", "!"]);

function unquotePorcelain(path: string): string {
  const text = path.trim();
  if (text.length >= 2 && text.startsWith('"') && text.endsWith('"')) return text.slice(1, -1);
  return text;
}

/** One porcelain line, or null when it is ignored, a header, or not a path line. */
function porcelainLine(line: string): { xy: string; paths: string[] } | null {
  if (!line || line.startsWith("##")) return null;
  const first = line[0] ?? "";
  const second = line[1] ?? "";
  let xy = "";
  let rest = "";
  if (line.length >= 4 && line[2] === " " && PORCELAIN_STATUS.has(first) && PORCELAIN_STATUS.has(second)) {
    xy = line.slice(0, 2);
    rest = line.slice(3);
  } else if (line.length >= 3 && second === " " && first !== " " && PORCELAIN_STATUS.has(first)) {
    xy = ` ${first}`;
    rest = line.slice(2);
  } else {
    return null;
  }
  if (xy.includes("!")) return null;
  const renamed = (xy.includes("R") || xy.includes("C")) && rest.includes(" -> ");
  const parts = renamed ? [rest.slice(0, rest.lastIndexOf(" -> ")), rest.slice(rest.lastIndexOf(" -> ") + 4)] : [rest];
  const paths = parts.map((part) => unquotePorcelain(part)).filter(Boolean);
  if (!paths.length) return null;
  return { xy, paths };
}

/**
 * Paths from `git status --porcelain=v1` or `git status --short`.
 * Modified, deleted, renamed, and untracked paths count. Ignored (`!!`) lines do not.
 * A rename counts as its new path. A first line that lost its leading space still counts.
 */
export function dirtyWorkPaths(statusShort: string): string[] {
  const out: string[] = [];
  for (const raw of statusShort.split(/\r?\n/)) {
    const parsed = porcelainLine(raw.replace(/\s+$/, ""));
    if (!parsed) continue;
    const path = parsed.paths[parsed.paths.length - 1];
    if (path) out.push(path);
  }
  return out;
}

/** Every path a porcelain line names, including a rename's old path. */
export function changedWorkPaths(statusShort: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of statusShort.split(/\r?\n/)) {
    const parsed = porcelainLine(raw.replace(/\s+$/, ""));
    if (!parsed) continue;
    for (const path of parsed.paths) {
      if (seen.has(path)) continue;
      seen.add(path);
      out.push(path);
    }
  }
  return out;
}

export const NO_CHANGE_SUMMARY = noChangeSummary("opencode");
export const GENERATED_ONLY_SUMMARY = "Only generated files changed.";

export type ChangeKind = "publish" | "no-commits" | "generated-only";

/**
 * Commits on the job branch ahead of origin/main.
 * No commits, or only generated files, do not publish.
 */
export function classifyChange(input: {
  onBranch: boolean;
  ahead: number;
  committedFiles: readonly string[];
}): ChangeKind {
  if (!input.onBranch || !(input.ahead > 0)) return "no-commits";
  const files = input.committedFiles.map((file) => file.trim()).filter(Boolean);
  if (files.length === 0) return "no-commits";
  if (files.every((file) => isGeneratedJobFile(file))) return "generated-only";
  return "publish";
}

export function shouldPublishChange(input: { stopping: boolean; inspectError: string; change: ChangeKind }): boolean {
  return !input.stopping && !input.inspectError && input.change === "publish";
}

export const STATUS_LOG_MAX = 2_000;

/** `git status --short`, redacted and truncated. Empty means no note, unless `always`. */
export function jobStatusLog(statusShort: string, always: boolean): string {
  const clean = redactSecrets(statusShort).replace(/\u0000/g, "").trim();
  if (!clean && !always) return "";
  const body = !clean ? "(clean)" : clean.length <= STATUS_LOG_MAX ? clean : `${clean.slice(0, STATUS_LOG_MAX)}\n…`;
  return `git status --short:\n${body}`;
}

const CHILD_SIGNAL = /^SIG[A-Z0-9]+$/;

/** One journal line. Code and signal only. */
export function coderChildExitLine(input: { code: number | null; signal: string | null }): string {
  const code = typeof input.code === "number" && Number.isFinite(input.code) ? String(Math.trunc(input.code)) : "none";
  const signal = input.signal && CHILD_SIGNAL.test(input.signal) ? input.signal : "none";
  return `child exit code=${code} signal=${signal}`;
}

/** Redacted tail. The runner writes this beside a failed worktree. */
export function clipChildOutput(text: string, max = CODER_CHILD_LOG_MAX): string {
  const clean = redactSecrets(text).replace(/\u0000/g, "");
  const limit = Math.max(1, Math.trunc(max));
  if (clean.length <= limit) return clean;
  return clean.slice(-limit);
}

export function coderChildLogPath(worktree: string): string {
  return `${worktree}.child.log`;
}

/** The log shows the stream was cut and then resumed, or the gateway saw the client drop it. */
export function coderStreamRecovered(log: string): boolean {
  return /recovered from upstream disconnection|no valid JSON data found in stream|client closed the stream/i.test(log);
}

/**
 * Desk error text. A recovered stream that still exits is not worded as a crash.
 * A signal is the process being stopped.
 */
export function coderDeskError(input: {
  error: string;
  exitCode: number;
  signal?: string | null;
  log?: string;
}): string {
  const base = input.error.trim();
  if (input.exitCode === 0) return base;
  if (coderStreamRecovered(input.log ?? "")) {
    return `${base} The model stream recovered after a disconnect, then the process exited ${input.exitCode}.`;
  }
  const signal = input.signal && CHILD_SIGNAL.test(input.signal) ? input.signal : "";
  if (signal) return `${base} The process was stopped (${signal}).`;
  return base;
}

/**
 * One more run of the original task. A signal, a protected path, or a second
 * attempt does not run again. Exit 0 with no commits runs again only when the
 * log shows an overflow or a compaction.
 */
export function shouldReissueCoderTask(input: {
  attempt: number;
  exitCode: number;
  signal?: string | null;
  stopping: boolean;
  change: ChangeKind;
  blocked: boolean;
  inspectError: string;
  log: string;
}): boolean {
  if (input.stopping || input.blocked || input.inspectError.trim()) return false;
  if (input.signal && CHILD_SIGNAL.test(input.signal)) return false;
  if (!Number.isInteger(input.attempt) || input.attempt !== 0) return false;
  if (input.change !== "no-commits") return false;
  if (input.exitCode !== 0) return true;
  if (coderStreamRecovered(input.log)) return true;
  return /context window|context length|exceeds the context|compact(?:ed|ion|ing)\b/i.test(input.log);
}

export function coderRunFinish(input: {
  exitCode: number;
  stopping: boolean;
  change: ChangeKind;
  inspectError: string;
  prUrl: string;
  publishError: string;
  startLine: string;
  engine?: string;
  /** Uncommitted paths when the job branch has no commits ahead of origin/main. */
  dirtyCount?: number;
  /** Protected paths. No commit and no push. */
  blockedSummary?: string;
  signal?: string | null;
  /** Child output, used only to tell a recovered stream from a crash. */
  log?: string;
}): { ok: boolean; summary: string; error: string; logAlways: boolean; changeFailed: boolean } {
  const label = engineLabel(input.engine);
  if (input.stopping) {
    return { ok: false, summary: "", error: "Cancelled.", logAlways: false, changeFailed: false };
  }
  if (input.inspectError) {
    return { ok: false, summary: input.inspectError, error: input.inspectError, logAlways: false, changeFailed: false };
  }
  if (input.blockedSummary) {
    return { ok: false, summary: input.blockedSummary, error: input.blockedSummary, logAlways: true, changeFailed: true };
  }
  if (input.exitCode === 0 && input.change === "no-commits") {
    const dirty = input.dirtyCount ?? 0;
    const summary =
      dirty > 0 && (input.engine ?? "opencode") !== "aider" ? uncommittedSummary(dirty) : noChangeSummary(input.engine);
    return { ok: false, summary, error: summary, logAlways: true, changeFailed: true };
  }
  if (input.exitCode === 0 && input.change === "generated-only") {
    return { ok: false, summary: GENERATED_ONLY_SUMMARY, error: GENERATED_ONLY_SUMMARY, logAlways: true, changeFailed: true };
  }
  if (input.publishError && input.exitCode === 0) {
    return { ok: false, summary: input.publishError, error: input.publishError, logAlways: false, changeFailed: false };
  }
  if (input.exitCode !== 0) {
    const error = coderDeskError({
      error: input.startLine || input.publishError || `${label} did not finish cleanly.`,
      exitCode: input.exitCode,
      signal: input.signal,
      log: input.log,
    });
    return {
      ok: false,
      summary: input.prUrl ? "Opened a pull request." : error,
      error,
      logAlways: false,
      changeFailed: false,
    };
  }
  if (!input.prUrl) {
    return {
      ok: false,
      summary: "The pull request was not opened.",
      error: "The pull request was not opened.",
      logAlways: false,
      changeFailed: false,
    };
  }
  return { ok: true, summary: "Opened a pull request.", error: "", logAlways: false, changeFailed: false };
}

const SECRET_ENV = /TOKEN|SECRET|PASSWORD|DATABASE_URL/i;

/** Env for the OpenCode child. The runner credential never crosses into it. */
export function coderChildEnv(source: Readonly<Record<string, string | undefined>>, extra: Record<string, string>): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(source)) {
    if (value === undefined) continue;
    if (SECRET_ENV.test(key) && key !== "OLLAMA_GATEWAY_TOKEN") continue;
    env[key] = value;
  }
  return { ...env, ...extra };
}

export function publicCrokUrl(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "https:") return null;
  if (url.port && url.port !== "443") return null;
  const host = url.hostname.toLowerCase();
  if (host === "localhost" || host.endsWith(".local")) return null;
  if (/^(?:\d{1,3}\.){3}\d{1,3}$/.test(host)) return null;
  if (host.includes(":")) return null;
  if (host !== "crok.us.com" && !host.endsWith(".crok.us.com")) return null;
  return url.origin;
}

export type CheckStatus = "pass" | "fail";
export type CheckView = { name: string; status: CheckStatus };

export function parseCrokChecks(log: string): CheckView[] {
  const matches = [...log.matchAll(/^CROK_CHECKS\b(.*)$/gm)];
  const last = matches.at(-1);
  if (!last) return [];
  const out: CheckView[] = [];
  for (const part of last[1]!.trim().split(/\s+/)) {
    const match = /^([a-z0-9:_-]{1,40})=(pass|fail)$/.exec(part);
    if (!match) continue;
    out.push({ name: match[1]!, status: match[2] as CheckStatus });
    if (out.length >= 12) break;
  }
  return out;
}

const PULL_URL =
  /^https:\/\/(?:github\.com\/passive-aggressive-solutions\/crok\/pull|192\.0\.2\.27\/crok\/CROK\/pulls|git\.example\.com\/crok\/CROK\/pulls)\/\d+$/;

export function safePrUrl(value: string): string {
  const text = value.trim();
  if (!PULL_URL.test(text)) return "";
  return text;
}

/** Unset, or any value other than forgejo, keeps the GitHub `gh` path. */
export function coderForgeMode(env: { CROK_CODER_FORGE?: string }): "github" | "forgejo" {
  return (env.CROK_CODER_FORGE ?? "").trim().toLowerCase() === "forgejo" ? "forgejo" : "github";
}

const FORGEJO_HOST = /^(?:192\.0\.2\.27|git\.example\.com)$/;
const REMOTE_NAME = /^[A-Za-z][A-Za-z0-9._-]{0,40}$/;

/** Origin only. Empty means https://192.0.2.27. A credential or a repo path is refused. */
export function forgejoOrigin(raw: string | undefined): string | null {
  const text = (raw ?? "").trim() || "https://192.0.2.27";
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  if (url.protocol !== "https:") return null;
  if (url.username || url.password) return null;
  if (url.port && url.port !== "443") return null;
  if (!FORGEJO_HOST.test(url.hostname.toLowerCase())) return null;
  if (url.pathname !== "" && url.pathname !== "/") return null;
  if (url.search || url.hash) return null;
  return url.origin;
}

export function forgejoRemoteName(raw: string | undefined): string {
  const text = (raw ?? "").trim() || "forgejo";
  return REMOTE_NAME.test(text) ? text : "";
}

/** Push the job branch to the Forgejo remote. The credential is not an argument. */
export function forgejoPushArgs(branch: string, remote: string): string[] | null {
  if (!pushArgs(branch) || !REMOTE_NAME.test(remote)) return null;
  return ["push", "-u", remote, `HEAD:refs/heads/${branch}`];
}

export function forgejoPullsCollection(raw: string | undefined): string | null {
  const origin = forgejoOrigin(raw);
  if (!origin) return null;
  return `${origin}/api/v1/repos/crok/CROK/pulls`;
}

export function forgejoHeadQuery(branch: string): string | null {
  if (!pushArgs(branch)) return null;
  return `crok:${branch}`;
}

export function forgejoCreatePullBody(
  branch: string,
  title: string,
  body: string,
  draft: boolean,
): { title: string; body: string; head: string; base: string; draft: boolean } | null {
  if (!pushArgs(branch)) return null;
  return {
    title: clip(redactSecrets(title), 72) || "Coder task",
    body: clip(redactSecrets(body), 2_000),
    head: branch,
    base: "main",
    draft: Boolean(draft),
  };
}

export type ForgejoPullView = { url: string; state: string };

/** An open pull request for this head. The URL must be one safePrUrl accepts. */
export function forgejoPullView(body: unknown, branch: string): ForgejoPullView | null {
  if (!pushArgs(branch)) return null;
  const list = Array.isArray(body);
  const rows = list ? body : body && typeof body === "object" ? [body] : [];
  for (const item of rows) {
    if (!item || typeof item !== "object") continue;
    const row = item as { html_url?: unknown; state?: unknown; head?: { ref?: unknown } };
    const ref = typeof row.head?.ref === "string" ? row.head.ref : "";
    // A list must match this head. A create response with no head is the pull we just opened.
    if (list) {
      if (ref !== branch) continue;
    } else if (ref && ref !== branch) {
      continue;
    }
    const url = typeof row.html_url === "string" ? safePrUrl(row.html_url) : "";
    if (!url) continue;
    const state = typeof row.state === "string" ? row.state.toLowerCase() : "";
    if (state !== "open") continue;
    return { url, state };
  }
  return null;
}

/** Drop a known credential before redactSecrets. A short value is left alone so a sha is not eaten. */
export function hideForgejoToken(text: string, token: string): string {
  const raw = String(text ?? "");
  const secret = typeof token === "string" ? token : "";
  const hidden = secret.length >= 8 ? raw.split(secret).join("[redacted]") : raw;
  return redactSecrets(hidden);
}

export function runnerLiveness(
  seenAt: string | null,
  state: string,
  now = Date.now(),
): "idle" | "busy" | "quiet" {
  if (!seenAt) return "quiet";
  const at = Date.parse(seenAt);
  if (!Number.isFinite(at) || now - at > HEARTBEAT_FRESH_MS) return "quiet";
  return state === "busy" ? "busy" : "idle";
}

export function asIso(value: unknown): string | null {
  if (value == null || value === "") return null;
  if (value instanceof Date) {
    return Number.isFinite(value.getTime()) ? value.toISOString() : null;
  }
  const date = new Date(String(value));
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

export function asTextArray(value: unknown): string[] {
  if (Array.isArray(value)) return value.map((item) => String(item));
  if (typeof value !== "string" || !value.startsWith("{") || !value.endsWith("}")) return [];
  const body = value.slice(1, -1).trim();
  if (!body) return [];
  return body.split(",").map((item) => item.trim().replace(/^"|"$/g, ""));
}

export function asChecks(value: unknown): CheckView[] {
  let raw = value;
  if (typeof raw === "string") {
    try {
      raw = JSON.parse(raw);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(raw)) return [];
  const out: CheckView[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const name = String((item as { name?: unknown }).name ?? "").trim();
    const status = String((item as { status?: unknown }).status ?? "");
    if (!/^[a-z0-9:_-]{1,40}$/.test(name)) continue;
    if (status !== "pass" && status !== "fail") continue;
    out.push({ name, status });
    if (out.length >= 12) break;
  }
  return out;
}

/** Apache-2.0 or MIT only. The proprietary document skills fail this check. */
export function licenseAllowsVendor(text: string): boolean {
  const body = text.replace(/\s+/g, " ");
  if (/All rights reserved/i.test(body) && /may not/i.test(body)) return false;
  if (/not open source/i.test(body)) return false;
  const apache = /Apache License/i.test(body) && /Version 2\.0/i.test(body);
  const mit = /Permission is hereby granted, free of charge/i.test(body) && /MIT License/i.test(body);
  return apache || mit;
}

export const BLOCKED_SKILL_SLUGS = new Set(["docx", "pdf", "pptx", "xlsx"]);

export function blockedSkillSlug(slug: string): boolean {
  return BLOCKED_SKILL_SLUGS.has(slug.trim().toLowerCase());
}

const HOST = /^[A-Za-z0-9._-]{1,40}$/;

export function cleanHost(value: string): string {
  const text = value.trim();
  return HOST.test(text) ? text : "";
}

export function cleanModel(value: string): string {
  return clip(value, 80).replace(/[^A-Za-z0-9._:/-]/g, "");
}

/** A `--version` line. Spaces stay so "aider 0.86.2" is readable. Credentials do not. */
export function cleanVersion(value: string): string {
  return clip(redactSecrets(value), 80).replace(/[^A-Za-z0-9._:/-]+/g, " ").replace(/\s+/g, " ").trim();
}

export function runnerEngines(input: { opencodeVersion: string; aiderVersion: string }): { opencode: boolean; aider: boolean } {
  return {
    opencode: input.opencodeVersion.trim().length > 0,
    aider: input.aiderVersion.trim().length > 0,
  };
}

/** Pinned aider-chat release. Apache-2.0. Install steps are in ops/coder/README.md. */
export const AIDER_PIN = "0.86.2";
/** Fast tier, as Aider names a local model. Other tiers use the same prefix plus an allowlisted id. */
export const AIDER_MODEL = `ollama_chat/${CODER_TIER_MODELS.fast}`;

/** Edit format for this llama-swap id. Unknown ids stay on diff. */
export function aiderEditFormat(model: string | undefined | null): "diff" | "whole" {
  const id = String(model ?? "")
    .trim()
    .replace(/^ollama_chat\//, "");
  if (id in AIDER_EDIT_FORMAT) return AIDER_EDIT_FORMAT[id as keyof typeof AIDER_EDIT_FORMAT];
  return "diff";
}

export function aiderModelArg(value: string | undefined | null): string | null {
  const text = String(value ?? "").trim();
  if (!text) return AIDER_MODEL;
  if (!text.startsWith("ollama_chat/")) return null;
  const id = text.slice("ollama_chat/".length);
  if (!coderModelAllowed(id)) return null;
  return `ollama_chat/${id}`;
}
export const AIDER_CONFIG = "ops/coder/aider.conf.yml";
export const AIDER_MODEL_SETTINGS = "ops/coder/aider.model.settings.yml";
export const AIDER_IGNORE = ".aiderignore";
export const AIDER_ENV_FILE = "ops/coder/aider.env";
export const AIDER_DEFAULT_TEST_CMD = "npm run typecheck";
export const CROK_CONTEXT_SKILLS = ["crok-change", "crok-review"] as const;

const CLOUD_API_HOST =
  /(^|\.)(?:openai\.com|anthropic\.com|openrouter\.ai|googleapis\.com|azure\.com|groq\.com|deepseek\.com|mistral\.ai|together\.ai|together\.xyz|fireworks\.ai|x\.ai|cohere\.ai)$/i;

/**
 * The Ollama root from gateway.env. A cloud API host, a userinfo token, or a
 * query string is refused. The cleaned value is the only base Aider may use.
 */
export function cleanGatewayBase(value: string | undefined | null): string {
  const text = String(value ?? "").trim();
  if (!text || /\s/.test(text) || text.length > 200) return "";
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return "";
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return "";
  if (url.username || url.password || url.search || url.hash) return "";
  const host = url.hostname.toLowerCase();
  if (!host || CLOUD_API_HOST.test(host)) return "";
  const path = url.pathname.replace(/\/+$/, "");
  if (path.split("/").includes("..")) return "";
  return `${url.origin}${path}`;
}

export function missingAiderGateway(env: Readonly<Record<string, string | undefined>>): string[] {
  return cleanGatewayBase(env.OLLAMA_API_BASE) ? [] : ["OLLAMA_API_BASE"];
}

const NARROW_SHELL = /^[A-Za-z0-9_./:=@+, &-]+$/;

/** A test or lint command Aider may run. One line, no credential, no shop reset. */
export function narrowShellCommand(value: string): string {
  const text = value.trim();
  if (!text || text.length > 1_200) return "";
  if (!NARROW_SHELL.test(text)) return "";
  if (/seed-sample|DATABASE_URL|--force|\bmerge\b|printenv|\brm\s+-rf\b|https?:\/\//i.test(text)) return "";
  if (/\b(token|secret|password)\b/i.test(text)) return "";
  return text;
}

/**
 * Typecheck, plus test files the task names. Otherwise typecheck alone.
 * The command is one shell string for `--test-cmd`. Paths come from a fixed pattern.
 */
export function aiderTestCommand(task: string): string {
  const named = /(?:^|[\s`'"(])((?:src|scripts)\/[A-Za-z0-9._/-]+\.test\.(?:ts|mjs))\b/g;
  const files: string[] = [];
  for (const match of task.matchAll(named)) {
    const file = match[1] ?? "";
    if (!file || files.includes(file)) continue;
    files.push(file);
    if (files.length >= 8) break;
  }
  if (!files.length) return AIDER_DEFAULT_TEST_CMD;
  const command = `npm run typecheck && node --experimental-strip-types --import ./scripts/register-pglite-close.mjs --test ${files.join(" ")}`;
  return narrowShellCommand(command) || AIDER_DEFAULT_TEST_CMD;
}

const SKILL_READ = /(?:^|\/)ops\/coder\/skills\/(crok-change|crok-review)\/SKILL\.md$/;

export function isAiderSkillRead(path: string): boolean {
  const text = path.replaceAll("\\", "/");
  if (!text || text.includes("\0") || text.split("/").includes("..")) return false;
  return SKILL_READ.test(text);
}

export function aiderReadFiles(repo: string, skills: readonly string[]): string[] {
  const wanted = new Set(skills);
  const out: string[] = [];
  for (const slug of CROK_CONTEXT_SKILLS) {
    if (!wanted.has(slug)) continue;
    const path = join(repo, "ops", "coder", "skills", slug, "SKILL.md");
    if (isAiderSkillRead(path)) out.push(path);
  }
  return out;
}

export function aiderMessage(input: { id: string; task: string; skills: readonly string[] }): string {
  const branch = branchForJob(input.id) || "the job branch";
  const reads = CROK_CONTEXT_SKILLS.filter((slug) => input.skills.includes(slug));
  const skills = reads.length
    ? `Read-only skill files are attached: ${reads.join(", ")}. Follow them.`
    : "No CROK skill file is attached.";
  return [
    `You are already on branch ${branch}. Stay on that branch.`,
    skills,
    "Do not push, merge, deploy, or run migrations. Do not edit files under migrations/, .github/, or .forgejo/.",
    `Do not edit or commit generated files: ${GENERATED_JOB_FILES.join(", ")}.`,
    "Do not commit. The runner commits your edits after you exit, opens the pull request, and does not merge.",
    "If you cannot make the change, say No change made and why. Do not claim success.",
    "",
    input.task,
  ].join("\n");
}

function messageForAider(message: string): string {
  return redactSecrets(message)
    .replace(/\u0000/g, "")
    .replace(/https?:\/\/[^\s<>)\]]+/gi, "[link removed]")
    .trim();
}

const SECRET_ARG =
  /(?:\b(?:sk-|ghp_|gho_|github_pat_|crok_coder_|Bearer\s+[A-Za-z0-9._~+/=-]{8,}))|(?:(?:TOKEN|SECRET|PASSWORD|API_KEY)\s*=\s*(?!\[redacted\])\S+)/i;

/**
 * Headless Aider. The API base is checked and then left in the environment.
 * It is not placed on the command line. A cloud host, a secret, or a foreign
 * URL makes the whole command refuse.
 */
export function aiderArgs(input: {
  message: string;
  readFiles: readonly string[];
  apiBase: string;
  lintCmd?: string;
  testCmd?: string;
  /** `ollama_chat/` plus an allowlisted llama-swap id. Omitted means Fast. */
  model?: string;
}): string[] | null {
  if (!cleanGatewayBase(input.apiBase)) return null;
  const model = aiderModelArg(input.model);
  if (!model) return null;
  const editFormat = aiderEditFormat(model);
  const message = messageForAider(input.message);
  if (!message) return null;
  const testCmd = narrowShellCommand((input.testCmd ?? "").trim() || AIDER_DEFAULT_TEST_CMD);
  if (!testCmd) return null;
  const lint = (input.lintCmd ?? "").trim();
  let lintArgs = ["--no-auto-lint"];
  if (lint) {
    const safeLint = narrowShellCommand(lint);
    if (!safeLint) return null;
    lintArgs = ["--lint-cmd", safeLint];
  }
  const args = [
    "--config",
    AIDER_CONFIG,
    "--model-settings-file",
    AIDER_MODEL_SETTINGS,
    "--aiderignore",
    AIDER_IGNORE,
    "--env-file",
    AIDER_ENV_FILE,
    "--model",
    model,
    "--editor-model",
    model,
    "--weak-model",
    model,
    "--architect",
    "--edit-format",
    editFormat,
    "--editor-edit-format",
    editFormat,
    "--message",
    message,
    "--yes-always",
    "--no-auto-commits",
    "--no-dirty-commits",
    "--no-analytics",
    "--no-check-update",
    "--no-show-release-notes",
    "--no-gitignore",
    "--no-detect-urls",
    "--no-browser",
    "--disable-playwright",
    "--no-suggest-shell-commands",
    "--no-fancy-input",
    "--no-pretty",
    "--no-show-model-warnings",
    "--no-check-model-accepts-settings",
    "--no-restore-chat-history",
    "--test-cmd",
    testCmd,
    "--auto-test",
    ...lintArgs,
  ];
  for (const file of input.readFiles) {
    if (!isAiderSkillRead(file)) return null;
    args.push("--read", file);
  }
  if (!argsStayNarrow(args)) return null;
  if (args.some((arg) => SECRET_ARG.test(arg) || /^https?:\/\//i.test(arg))) return null;
  if (args.some((arg) => /openai\.com|anthropic\.com|openrouter\.ai|googleapis\.com/i.test(arg))) return null;
  const models = args.filter((arg) => arg.startsWith("ollama_chat/") || arg.includes("://"));
  if (models.some((arg) => arg !== model)) return null;
  return args;
}

const CLOUD_CHILD_ENV =
  /^(?:OPENAI_|ANTHROPIC_|GEMINI_|GROQ_|OPENROUTER_|AZURE_|DEEPSEEK_|MISTRAL_|TOGETHER_|FIREWORKS_|XAI_|COHERE_|GITHUB_TOKEN$|GH_TOKEN$|AIDER_ANALYTICS)/i;

/** Debian system trust store. It must include the public roots and the GPU gateway CA. */
export const DEFAULT_CODER_CA_BUNDLE = "/etc/ssl/certs/ca-certificates.crt";

const CA_BUNDLE_PATH = /^\/[A-Za-z0-9._/-]{1,240}$/;

/**
 * CA bundle for the Aider process. Unset uses the system store.
 * A value that is not one absolute file path is refused. Callers do not print it.
 */
export function coderCaBundlePath(env: Readonly<Record<string, string | undefined>>): string {
  const configured = (env.CROK_CODER_CA_BUNDLE ?? "").trim();
  if (!configured) return DEFAULT_CODER_CA_BUNDLE;
  return CA_BUNDLE_PATH.test(configured) ? configured : "";
}

/** True when path is one absolute file path and fileExists says that file is there. */
export function aiderCaBundleReady(path: string, fileExists: (file: string) => boolean): boolean {
  if (!CA_BUNDLE_PATH.test(path)) return false;
  try {
    return fileExists(path) === true;
  } catch {
    return false;
  }
}

/** Journal line. The variable name only. No path and no other value. */
export function aiderCaBundleJournal(): string {
  return "coder runner: CA bundle file is missing. CROK_CODER_CA_BUNDLE names the file.";
}

/** Stored on the job. Aider is not started, so the TLS failure is not retried. */
export function aiderCaBundleSummary(): string {
  return "Aider was not started. The CA bundle file is missing. CROK_CODER_CA_BUNDLE names the file.";
}

/**
 * Environment for the Aider child. OLLAMA_API_BASE is the cleaned gateway root.
 * The gateway token is copied to OLLAMA_API_KEY inside the process. Cloud keys
 * are dropped. SSL_CERT_FILE and REQUESTS_CA_BUNDLE name the CA bundle so Python
 * verifies the gateway and GitHub. Nothing here is an argument or a log line.
 */
export function aiderChildEnv(
  source: Readonly<Record<string, string | undefined>>,
  apiBase: string,
): Record<string, string> | null {
  const base = cleanGatewayBase(apiBase);
  if (!base) return null;
  const env = coderChildEnv(source, {});
  for (const key of Object.keys(env)) {
    if (CLOUD_CHILD_ENV.test(key)) delete env[key];
  }
  env.OLLAMA_API_BASE = base;
  const token = (source.OLLAMA_GATEWAY_TOKEN ?? "").trim();
  if (token) env.OLLAMA_API_KEY = token;
  delete env.OLLAMA_GATEWAY_TOKEN;
  delete env.OPENAI_API_BASE;
  delete env.OPENAI_BASE_URL;
  const bundle = coderCaBundlePath(source);
  if (bundle) {
    env.SSL_CERT_FILE = bundle;
    env.REQUESTS_CA_BUNDLE = bundle;
  } else {
    delete env.SSL_CERT_FILE;
    delete env.REQUESTS_CA_BUNDLE;
  }
  env.AIDER_ANALYTICS = "false";
  env.AIDER_CHECK_UPDATE = "false";
  env.LITELLM_LOCAL_MODEL_COST_MAP = "True";
  return env;
}

/** How long the runner waits for a cold model. Unset or unreadable means 10 minutes. */
export const CODER_WARM_TIMEOUT_DEFAULT_SEC = 600;
export const CODER_WARM_TIMEOUT_MIN_SEC = 30;
export const CODER_WARM_TIMEOUT_MAX_SEC = 1_800;
/** Progress line cadence while the gateway is still loading. */
export const CODER_WARM_LOG_SEC = 30;
/** Upper bound on one retry-after or backoff sleep. */
export const CODER_WARM_DELAY_MAX_SEC = 30;
const CODER_WARM_DELAY_MIN_SEC = 1;
/** Long enough for the child to send its first request. The gateway may ignore it. */
const CODER_WARM_KEEP_ALIVE = "1m";

export function coderWarmTimeoutSec(value: unknown): number {
  const text = String(value ?? "").trim();
  if (!text) return CODER_WARM_TIMEOUT_DEFAULT_SEC;
  const parsed = Number(text);
  if (!Number.isFinite(parsed)) return CODER_WARM_TIMEOUT_DEFAULT_SEC;
  return Math.min(CODER_WARM_TIMEOUT_MAX_SEC, Math.max(CODER_WARM_TIMEOUT_MIN_SEC, Math.trunc(parsed)));
}

/**
 * Llama-swap id for this job. An allowlisted `model` wins. Anything else,
 * including a missing tier, is the tier default. Fast is the default tier.
 */
export function coderJobModelId(job: { model?: unknown; tier?: unknown } | null | undefined): string {
  const id = String(job?.model ?? "").trim();
  return coderModelAllowed(id) ? id : modelForTier(job?.tier);
}

/** The model string the child process is given. The warm-up uses the id after the slash. */
export function coderChildModel(engine: CoderEngine | string, modelId: string): string {
  const id = coderModelAllowed(modelId) ? modelId.trim() : modelForTier("fast");
  return engine === "aider" ? `ollama_chat/${id}` : `ollama/${id}`;
}

/**
 * Minutes one engine run may take, per tier. Heavy and Big run their experts
 * on the CPU. One Heavy completion measured about 40 minutes on the GPU container, and an
 * Aider round is at least two completions, so 45 minutes stopped Heavy jobs
 * just before they finished.
 */
export const CODER_JOB_TIMEOUT_MIN = {
  fast: 45,
  heavy: 150,
  big: 240,
  "qwen4-code": 150,
  "strata-qwen38-flash-125b": 150,
  "strata-qwen4-35b": 150,
} as const;
export const CODER_JOB_TIMEOUT_MIN_FLOOR = 10;
export const CODER_JOB_TIMEOUT_MIN_CEILING = 480;

/** Tier for an allowlisted llama-swap id. The other Fast quant is Fast; the other Heavy id is Heavy. */
export function coderTierForModel(modelId: string): CoderTier {
  const id = String(modelId ?? "").trim();
  if (id === CODER_TIER_MODELS["qwen4-code"]) return "qwen4-code";
  if (id === CODER_TIER_MODELS["strata-qwen38-flash-125b"]) return "strata-qwen38-flash-125b";
  if (id === CODER_TIER_MODELS["strata-qwen4-35b"]) return "strata-qwen4-35b";
  if (id === CODER_TIER_MODELS.big) return "big";
  if (id === CODER_TIER_MODELS.heavy || id === "gpt-oss-120b-mxfp4") return "heavy";
  return "fast";
}

/**
 * Engine run limit in milliseconds. `CROK_CODER_JOB_TIMEOUT_MIN` replaces the
 * tier default for every tier, clamped between 10 and 480 minutes. Unset or
 * unreadable keeps the tier default.
 */
export function coderJobTimeoutMs(modelId: string, override?: unknown): number {
  const text = String(override ?? "").trim();
  const parsed = text ? Number(text) : NaN;
  const minutes = Number.isFinite(parsed)
    ? Math.min(CODER_JOB_TIMEOUT_MIN_CEILING, Math.max(CODER_JOB_TIMEOUT_MIN_FLOOR, Math.trunc(parsed)))
    : CODER_JOB_TIMEOUT_MIN[coderTierForModel(modelId)];
  return minutes * 60 * 1000;
}

/** Desk text when the run limit stops the engine. */
export function coderJobTimeoutText(modelId: string, ms: number): string {
  const tier = coderTierForModel(modelId);
  const label =
    tier === "qwen4-code"
      ? "Qwen4 code"
      : tier === "strata-qwen38-flash-125b"
        ? "Strata Qwen3.8 Flash 125B"
        : tier === "strata-qwen4-35b"
          ? "Strata Qwen4 35B"
          : tier === "big"
            ? "Big"
            : tier === "heavy"
              ? "Heavy"
              : "Fast";
  return `The job reached its ${Math.round(ms / 60_000)}-minute limit for the ${label} tier.`;
}

export function coderWarmProgressLine(modelId: string, elapsedSec: number): string {
  const id = coderModelAllowed(modelId) ? modelId.trim() : modelForTier("fast");
  const seconds = Math.max(0, Math.trunc(elapsedSec));
  return `waiting for model ${id} to load, ${seconds}s`;
}

export function coderWarmTimeoutMessage(modelId: string, engine: string): string {
  const id = coderModelAllowed(modelId) ? modelId.trim() : modelForTier("fast");
  return `The model ${id} did not load in time. ${engineLabel(engine)} was not started.`;
}

export type CoderWarmCall = {
  url: string;
  modelId: string;
  /** Gateway bearer. Callers send it as a header and do not log it. */
  token: string;
  body: Record<string, unknown>;
};

/**
 * One-token request that forces the gateway to load this model.
 * OpenCode uses its OpenAI base. Aider uses its Ollama base. No repo text.
 */
export function coderWarmCall(
  engine: CoderEngine | string,
  modelId: string,
  env: Readonly<Record<string, string | undefined>>,
): { ok: true; call: CoderWarmCall } | { ok: false; error: string } {
  const label = engineLabel(engine);
  const id = String(modelId ?? "").trim();
  if (!coderModelAllowed(id)) {
    return { ok: false, error: `${label} was not started. The model is not on the allowlist.` };
  }
  const token = (env.OLLAMA_GATEWAY_TOKEN ?? "").trim();
  if (!token) {
    return { ok: false, error: `${label} was not started. Missing gateway environment: OLLAMA_GATEWAY_TOKEN.` };
  }
  if (engine === "aider") {
    const base = cleanGatewayBase(env.OLLAMA_API_BASE);
    if (!base) return { ok: false, error: "Aider was not started. Missing gateway environment: OLLAMA_API_BASE." };
    return {
      ok: true,
      call: {
        url: `${base}/api/generate`,
        modelId: id,
        token,
        body: { model: id, prompt: ".", stream: false, keep_alive: CODER_WARM_KEEP_ALIVE, options: { num_predict: 1 } },
      },
    };
  }
  const base = cleanGatewayBase(env.OLLAMA_BASE_URL);
  if (!base) return { ok: false, error: "OpenCode was not started. Missing gateway environment: OLLAMA_BASE_URL." };
  return {
    ok: true,
    call: {
      url: `${base}/chat/completions`,
      modelId: id,
      token,
      body: {
        model: id,
        messages: [{ role: "user", content: "." }],
        max_tokens: 1,
        stream: false,
        keep_alive: CODER_WARM_KEEP_ALIVE,
      },
    },
  };
}

const WARM_RESET_CODES = new Set(["ECONNRESET", "ECONNREFUSED", "EPIPE", "UND_ERR_SOCKET"]);

function errorCodes(error: unknown): string[] {
  const codes: string[] = [];
  let current: unknown = error;
  const seen = new Set<unknown>();
  for (let depth = 0; depth < 5 && current && typeof current === "object" && !seen.has(current); depth += 1) {
    seen.add(current);
    if ("code" in current && typeof current.code === "string") codes.push(current.code);
    current = "cause" in current ? current.cause : undefined;
  }
  return codes;
}

function coderWarmIsReset(error: unknown): boolean {
  if (!error) return false;
  if (errorCodes(error).some((code) => WARM_RESET_CODES.has(code))) return true;
  const message = error instanceof Error ? error.message : "";
  return /ECONNRESET|socket hang up|connection reset/i.test(message);
}

function coderWarmIsCert(error: unknown): boolean {
  if (!error) return false;
  if (errorCodes(error).some((code) => /CERT_|UNABLE_TO_VERIFY|SELF_SIGNED|DEPTH_ZERO/.test(code))) return true;
  const message = error instanceof Error ? error.message : "";
  return /certificate|self-signed|unable to verify/i.test(message);
}

function coderWarmIsAbort(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const name = "name" in error && typeof error.name === "string" ? error.name : "";
  if (name === "AbortError" || name === "TimeoutError") return true;
  return errorCodes(error).includes("ABORT_ERR");
}

/** 503, a Loading body, or a dropped connection. A 2xx is ready and is not loading. */
export function coderWarmIsLoading(input: { status?: number; body?: string; error?: unknown }): boolean {
  if (typeof input.status === "number" && input.status >= 200 && input.status < 300) return false;
  if (input.status === 503) return true;
  if (/loading/i.test(input.body ?? "")) return true;
  return coderWarmIsReset(input.error);
}

/**
 * Keep waiting. A 429 is the card still finishing another completion.
 * Retry-After is applied by `coderWarmDelayMs`. Any other status fails the wait.
 */
export function coderWarmShouldWait(input: { status?: number; body?: string; error?: unknown }): boolean {
  if (input.status === 429) return true;
  return coderWarmIsLoading(input);
}

function retryAfterSeconds(header: string | null, now: number): number | null {
  const text = (header ?? "").trim();
  if (!text) return null;
  if (/^\d+(\.\d+)?$/.test(text)) return Number(text);
  const at = Date.parse(text);
  if (!Number.isFinite(at)) return null;
  return Math.max(0, Math.ceil((at - now) / 1000));
}

function retryAfterBodySeconds(body: string): number | null {
  const match = /"retry_after"\s*:\s*(\d+)/.exec(body);
  if (!match) return null;
  return Number(match[1]);
}

/** Honor retry-after. Otherwise a short exponential backoff. Both stay inside 1–30 seconds. */
export function coderWarmDelayMs(input: { retryAfterHeader: string | null; body: string; attempt: number; now: number }): number {
  const stated = retryAfterSeconds(input.retryAfterHeader, input.now) ?? retryAfterBodySeconds(input.body);
  if (stated != null && Number.isFinite(stated)) {
    return Math.min(CODER_WARM_DELAY_MAX_SEC, Math.max(CODER_WARM_DELAY_MIN_SEC, Math.trunc(stated))) * 1000;
  }
  const backoff = Math.min(CODER_WARM_DELAY_MAX_SEC, 2 ** Math.min(Math.max(0, input.attempt) + 1, 5));
  return backoff * 1000;
}

export type CoderWarmResponse = {
  status: number;
  headers: { get(name: string): string | null };
  text(): Promise<string>;
};

export type CoderWarmFetch = (
  url: string,
  init: { method: string; headers: Record<string, string>; body: string; signal?: AbortSignal },
) => Promise<CoderWarmResponse>;

/**
 * Ask the gateway to load this model, then call `start`.
 * `start` runs only after a 2xx for that model. The fetch uses the caller's
 * Node trust store, including NODE_EXTRA_CA_CERTS. TLS verification stays on.
 */
export async function withCoderModelReady<T>(input: {
  engine: CoderEngine | string;
  modelId: string;
  env: Readonly<Record<string, string | undefined>>;
  timeoutSec: number;
  fetchImpl: CoderWarmFetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  log?: (line: string) => void | Promise<void>;
  beat?: () => void | Promise<void | "cancel">;
  start: (modelId: string) => T | Promise<T>;
}): Promise<{ ok: true; modelId: string; value: T } | { ok: false; modelId: string; error: string }> {
  const engine = input.engine === "aider" ? "aider" : "opencode";
  const prepared = coderWarmCall(engine, input.modelId, input.env);
  const modelId = prepared.ok ? prepared.call.modelId : coderJobModelId({ model: input.modelId });
  if (!prepared.ok) return { ok: false, modelId, error: prepared.error };

  const now = input.now ?? Date.now;
  const sleep = input.sleep ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)));
  const log = input.log ?? (() => undefined);
  const started = now();
  const deadline = started + Math.max(0, input.timeoutSec) * 1000;
  let nextLogSec = CODER_WARM_LOG_SEC;
  let attempt = 0;
  let cancelled = false;
  let settled = false;
  let current: AbortController | null = null;

  const note = async () => {
    if (settled) return;
    const elapsed = Math.floor((now() - started) / 1000);
    while (elapsed >= nextLogSec) {
      const at = nextLogSec;
      nextLogSec += CODER_WARM_LOG_SEC;
      await log(coderWarmProgressLine(modelId, at));
    }
  };

  const beatEvery = setInterval(() => {
    void (async () => {
      try {
        await note();
        if (!input.beat) return;
        const result = await input.beat();
        if (result === "cancel") {
          cancelled = true;
          current?.abort();
        }
      } catch {
        // The next tick tries the desk again.
      }
    })();
  }, 15_000);
  if (typeof beatEvery.unref === "function") beatEvery.unref();

  const failed = (error: string): { ok: false; modelId: string; error: string } => {
    settled = true;
    clearInterval(beatEvery);
    return {
      ok: false,
      modelId,
      error: redactSecrets(error).replace(/\s+/g, " ").trim(),
    };
  };

  try {
    while (now() < deadline) {
      if (cancelled) return failed("Cancelled.");
      if (input.beat) {
        try {
          const result = await input.beat();
          if (result === "cancel") return failed("Cancelled.");
        } catch {
          // A missed poll does not start the child and does not end the wait.
        }
      }
      const remaining = deadline - now();
      const controller = new AbortController();
      current = controller;
      const killer = setTimeout(() => controller.abort(), Math.max(1, remaining));
      if (typeof killer.unref === "function") killer.unref();
      let status: number | undefined;
      let body = "";
      let retryAfter: string | null = null;
      let failure: unknown;
      try {
        const response = await input.fetchImpl(prepared.call.url, {
          method: "POST",
          headers: {
            authorization: `Bearer ${prepared.call.token}`,
            "content-type": "application/json",
            accept: "application/json",
          },
          body: JSON.stringify(prepared.call.body),
          signal: controller.signal,
        });
        const got = response.status;
        const retry = response.headers.get("retry-after");
        const text = await response.text();
        status = got;
        retryAfter = retry;
        body = text;
      } catch (error) {
        failure = error;
      } finally {
        clearTimeout(killer);
        if (current === controller) current = null;
      }
      if (cancelled) return failed("Cancelled.");
      if (typeof status === "number" && status >= 200 && status < 300) {
        settled = true;
        clearInterval(beatEvery);
        const value = await input.start(modelId);
        return { ok: true, modelId, value };
      }
      if (failure && coderWarmIsAbort(failure)) break;
      if (failure && coderWarmIsCert(failure)) {
        return failed(`The model ${modelId} was not loaded. The gateway certificate was not trusted. ${engineLabel(engine)} was not started.`);
      }
      if (!coderWarmShouldWait({ status, body, error: failure })) {
        const detail = failure instanceof Error ? failure.message : "";
        const safeDetail = redactSecrets(detail).replace(/\s+/g, " ").trim().slice(0, 180);
        const answered = typeof status === "number" ? ` The gateway answered ${status}.` : "";
        const extra = safeDetail && !/https?:\/\//i.test(safeDetail) ? ` ${safeDetail}` : "";
        return failed(`The model ${modelId} was not loaded.${answered}${extra} ${engineLabel(engine)} was not started.`);
      }
      const delay = coderWarmDelayMs({ retryAfterHeader: retryAfter, body, attempt, now: now() });
      attempt += 1;
      const wait = Math.min(delay, Math.max(0, deadline - now()));
      if (wait <= 0) break;
      await sleep(wait);
      await note();
    }
    return failed(coderWarmTimeoutMessage(modelId, engine));
  } finally {
    clearInterval(beatEvery);
  }
}
