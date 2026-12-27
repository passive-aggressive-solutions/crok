/**
 * Forgejo reads for Pipeline timings. Server-only. Read-only: GET requests only.
 *
 *   PR opened and Merge: GET /commits/{merge sha}/pull  (created_at, merged_at)
 *   CI:                  GET /actions/runs?head_sha={sha} (started, stopped)
 *
 * The only host called is the configured Forgejo origin (CROK_FORGEJO_URL, see
 * forgejoOrigin). The token (CROK_FORGEJO_READ_TOKEN) goes in a header and is never
 * logged or returned. Redirects are refused and each read times out.
 *
 * One more read exists for the Runners tab: the organization runner list,
 * GET /orgs/{owner}/actions/runners, with its own optional token (CROK_FORGEJO_RUNNER_TOKEN,
 * scope read:organization). The owner is the owner of the configured repository. It uses the
 * same origin check, TLS pin, timeout and cache as every other read.
 */
import { forgejoOrigin } from "./coder-desk-core.ts";
import { cacheDecision } from "./pipeline-core.ts";
import { defaultRequest, type ForgejoRequest } from "./pipeline-live-ci.server.ts";
import { forgejoTarget } from "./pipeline-live-ci.ts";

export const TIMEOUT_MS = 8000;
export const TTL_MS = 60_000;

export type ForgejoSettings = {
  forgejoReadToken: string;
  /** Optional. Only the organization runner read uses it. Never log this. */
  forgejoRunnerToken?: string;
  forgejoUrl: string;
  forgejoRepo: string;
  forgejoTlsFingerprint: string;
};

export type ForgejoRead =
  | { ok: true; status: number; body: unknown }
  | { ok: false; reason: "no-token" | "bad-target" | "unreachable" | "refused" };

type Slot = { at: number; read: ForgejoRead };
const memory = new Map<string, Slot>();

export function resetForgejoCache(): void {
  memory.clear();
}

export function forgejoConfigured(env: ForgejoSettings): boolean {
  return (
    Boolean(env.forgejoReadToken) &&
    forgejoTarget({ url: env.forgejoUrl, repo: env.forgejoRepo }) != null
  );
}

const SHA = /^[0-9a-f]{7,40}$/;

/**
 * Path under /api/v1/repos/{owner}/{repo}. Fixed reads only: the pull request merged as a
 * commit, the runs for one head SHA, the recent runs, the recent pull requests, the recent
 * Actions tasks (one per job, with its own start and end), one commit's check list, and the
 * repository's runners (needs a token whose user may administer the repository).
 */
export function forgejoPath(
  kind: "pull" | "runs" | "recent" | "pulls" | "tasks" | "status" | "runners",
  sha = "",
  page = 1,
): string | null {
  const at = Number.isInteger(page) && page >= 1 && page <= 20 ? page : 1;
  if (kind === "recent") return `/actions/runs?limit=50&page=${at}`;
  if (kind === "tasks") return `/actions/tasks?limit=50&page=${at}`;
  if (kind === "runners") return "/actions/runners";
  if (kind === "pulls") return `/pulls?state=all&sort=recentupdate&limit=20&page=${at}`;
  const ref = sha.trim().toLowerCase();
  if (!SHA.test(ref)) return null;
  if (kind === "pull") return `/commits/${ref}/pull`;
  if (kind === "status") return `/commits/${ref}/status?limit=50`;
  return `/actions/runs?head_sha=${ref}&limit=50`;
}

type ReadOpts = { request?: ForgejoRequest; now?: number; ttlMs?: number };

/** One cached GET. Never throws, never returns the token. */
export async function forgejoGet(path: string, env: ForgejoSettings, opts: ReadOpts = {}): Promise<ForgejoRead> {
  if (!env.forgejoReadToken) return { ok: false, reason: "no-token" };
  const origin = forgejoOrigin(env.forgejoUrl);
  const target = forgejoTarget({ url: env.forgejoUrl, repo: env.forgejoRepo });
  if (!origin || !target) return { ok: false, reason: "bad-target" };
  const [owner, name] = target.repo.split("/");
  const url = `${target.origin}/api/v1/repos/${encodeURIComponent(owner!)}/${encodeURIComponent(name!)}${path}`;
  return cachedGet(url, origin, env.forgejoReadToken, env, opts);
}

export function forgejoRunnerTokenSet(env: ForgejoSettings): boolean {
  return Boolean(env.forgejoRunnerToken);
}

/**
 * The organization runner list, GET /api/v1/orgs/{owner}/actions/runners, read with
 * CROK_FORGEJO_RUNNER_TOKEN. The owner comes from the configured repository (CROK_FORGEJO_REPO,
 * default crok/CROK). Same origin check, TLS pin, timeout and cache as forgejoGet.
 */
export async function forgejoOrgRunnersGet(env: ForgejoSettings, opts: ReadOpts = {}): Promise<ForgejoRead> {
  if (!env.forgejoRunnerToken) return { ok: false, reason: "no-token" };
  const origin = forgejoOrigin(env.forgejoUrl);
  const target = forgejoTarget({ url: env.forgejoUrl, repo: env.forgejoRepo });
  if (!origin || !target) return { ok: false, reason: "bad-target" };
  const owner = target.repo.split("/")[0]!;
  const url = `${target.origin}/api/v1/orgs/${encodeURIComponent(owner)}/actions/runners`;
  return cachedGet(url, origin, env.forgejoRunnerToken, env, opts);
}

/**
 * The runner list for the Runners tab. With CROK_FORGEJO_RUNNER_TOKEN set it is the organization
 * list; otherwise it is the repository list read with CROK_FORGEJO_READ_TOKEN, as before.
 */
export async function forgejoRunnersRead(env: ForgejoSettings, opts: ReadOpts = {}): Promise<ForgejoRead> {
  if (forgejoRunnerTokenSet(env)) return forgejoOrgRunnersGet(env, opts);
  const path = forgejoPath("runners");
  return path ? forgejoGet(path, env, opts) : { ok: false, reason: "bad-target" };
}

async function cachedGet(
  url: string,
  origin: string,
  token: string,
  env: ForgejoSettings,
  opts: ReadOpts,
): Promise<ForgejoRead> {
  try {
    if (new URL(url).origin !== origin) return { ok: false, reason: "bad-target" };
  } catch {
    return { ok: false, reason: "bad-target" };
  }
  const now = opts.now ?? Date.now();
  const cached = memory.get(url);
  if (
    cached &&
    cacheDecision(cached, now, opts.ttlMs ?? TTL_MS, { remaining: null, resetAt: null }) === "hit"
  )
    return cached.read;
  let read: ForgejoRead;
  try {
    const res = await (opts.request ?? defaultRequest)(url, {
      headers: { authorization: `token ${token}`, accept: "application/json" },
      timeoutMs: TIMEOUT_MS,
      fingerprint: env.forgejoTlsFingerprint,
    });
    if (res.status === 401 || res.status === 403) read = { ok: false, reason: "refused" };
    else if (res.status === 404) read = { ok: true, status: 404, body: null };
    else if (res.status !== 200) read = { ok: false, reason: "unreachable" };
    else {
      let body: unknown = null;
      try {
        body = JSON.parse(res.body);
      } catch {
        body = null;
      }
      read = body == null ? { ok: false, reason: "unreachable" } : { ok: true, status: 200, body };
    }
  } catch {
    read = { ok: false, reason: "unreachable" };
  }
  memory.set(url, { at: now, read });
  return read;
}

/** Words for the note under the lead time. Never names the URL or token. */
export function forgejoNote(reason: "no-token" | "bad-target" | "unreachable" | "refused"): string {
  if (reason === "no-token") return "Forgejo timings not configured";
  if (reason === "bad-target")
    return "Forgejo timings: CROK_FORGEJO_URL or CROK_FORGEJO_REPO is not allowed.";
  if (reason === "refused") return "Forgejo refused the read. Check CROK_FORGEJO_READ_TOKEN.";
  return "Forgejo did not answer. Cached timings are shown when we have them.";
}
