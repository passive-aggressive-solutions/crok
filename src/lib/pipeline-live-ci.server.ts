/**
 * Forgejo Actions reader for the Live pipeline. Server-only.
 *
 * Forgejo 15 sends a webhook only when a whole workflow run finishes, so this
 * reads the commit's check list from Forgejo:
 *   - once after each run webhook,
 *   - and every FOLLOW_EVERY_MS after a push or pull request webhook while any
 *     check is waiting or running, so each check moves on the board live.
 * The only host called is the configured Forgejo origin (see commitStatusUrl).
 * The token is sent as a header and never logged. Each request times out.
 */
import { readMetricsEnv } from "./pipeline-env.ts";
import {
  checkSignature,
  commitStatusUrl,
  draftsFromCommitStatus,
  forgejoTarget,
  type CheckRead,
} from "./pipeline-live-ci.ts";
import type { LiveDraft } from "./pipeline-live-core.ts";
import { pinnedRequest } from "./pipeline-tls.ts";

export const READ_TIMEOUT_MS = 6000;
export const FOLLOW_EVERY_MS = 20_000;
export const FOLLOW_FOR_MS = 75 * 60_000;
export const MAX_FOLLOWS = 12;
const MAX_BODY = 512 * 1024;

export type ReadResult =
  | { ok: true; read: CheckRead }
  | { ok: false; reason: "no-token" | "bad-target" | "unreachable" | "refused" };

export type ForgejoRequest = (
  url: string,
  init: { headers: Record<string, string>; timeoutMs: number; fingerprint: string },
) => Promise<{ status: number; body: string }>;

export async function defaultRequest(
  url: string,
  init: { headers: Record<string, string>; timeoutMs: number; fingerprint: string },
): Promise<{ status: number; body: string }> {
  if (init.fingerprint) {
    return pinnedRequest(url, init.fingerprint, { headers: init.headers, timeoutMs: init.timeoutMs });
  }
  const res = await fetch(url, {
    headers: init.headers,
    redirect: "error",
    signal: AbortSignal.timeout(init.timeoutMs),
  });
  const body = await res.text();
  return { status: res.status, body: body.slice(0, MAX_BODY) };
}

export function perCheckConfigured(env = readMetricsEnv()): boolean {
  return Boolean(env.forgejoReadToken) && forgejoTarget({ url: env.forgejoUrl, repo: env.forgejoRepo }) != null;
}

/** Read one commit's check list. Never throws. Never returns the token. */
export async function readCommitChecks(
  input: { sha: string; branch: string; prNumber: number | null },
  opts: {
    env?: ReturnType<typeof readMetricsEnv>;
    request?: ForgejoRequest;
    now?: () => string;
  } = {},
): Promise<ReadResult> {
  const env = opts.env ?? readMetricsEnv();
  if (!env.forgejoReadToken) return { ok: false, reason: "no-token" };
  const target = forgejoTarget({ url: env.forgejoUrl, repo: env.forgejoRepo });
  const url = target ? commitStatusUrl(target, input.sha) : null;
  if (!url) return { ok: false, reason: "bad-target" };
  try {
    const res = await (opts.request ?? defaultRequest)(url, {
      headers: { authorization: `token ${env.forgejoReadToken}`, accept: "application/json" },
      timeoutMs: READ_TIMEOUT_MS,
      fingerprint: env.forgejoTlsFingerprint,
    });
    if (res.status === 401 || res.status === 403) return { ok: false, reason: "refused" };
    if (res.status !== 200) return { ok: false, reason: "unreachable" };
    let body: unknown;
    try {
      body = JSON.parse(res.body);
    } catch {
      return { ok: false, reason: "unreachable" };
    }
    const recordedAt = opts.now ? opts.now() : new Date().toISOString();
    return { ok: true, read: draftsFromCommitStatus(body, { ...input, recordedAt }) };
  } catch {
    return { ok: false, reason: "unreachable" };
  }
}

type Follow = { until: number; timer: ReturnType<typeof setTimeout> | null; branch: string; prNumber: number | null };

const follows = new Map<string, Follow>();
const lastWritten = new Map<string, string>();
let warned = "";

function warnOnce(reason: string): void {
  if (warned === reason) return;
  warned = reason;
  // The reason is a fixed word. No URL, token, or body is printed.
  console.warn(`pipeline live: Forgejo check list not read (${reason}).`);
}

async function writeIfChanged(sha: string, drafts: LiveDraft[]): Promise<void> {
  const sig = checkSignature(drafts);
  if (!drafts.length || lastWritten.get(sha) === sig) return;
  lastWritten.set(sha, sig);
  // Loaded on first write so the reader and its tests do not open the database.
  const { storeLiveDrafts } = await import("./pipeline-live-store.ts");
  if (lastWritten.size > 400) {
    const first = lastWritten.keys().next().value;
    if (first) lastWritten.delete(first);
  }
  await storeLiveDrafts(drafts);
}

/**
 * Read the checks for one commit now. When any check is still waiting or
 * running, keep reading every FOLLOW_EVERY_MS until they finish or
 * FOLLOW_FOR_MS passes. At most MAX_FOLLOWS commits are followed at once.
 */
export async function noteCommitChecks(input: {
  sha: string;
  branch: string;
  prNumber: number | null;
  follow: boolean;
}): Promise<void> {
  const sha = input.sha.trim().toLowerCase();
  if (!/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(sha)) return;
  if (!perCheckConfigured()) return;
  const result = await readCommitChecks({ sha, branch: input.branch, prNumber: input.prNumber });
  if (!result.ok) {
    warnOnce(result.reason);
    return;
  }
  try {
    await writeIfChanged(sha, result.read.drafts);
  } catch {
    /* the board read path reports a missing table on its own */
  }
  const existing = follows.get(sha);
  if (!result.read.pending) {
    if (existing?.timer) clearTimeout(existing.timer);
    follows.delete(sha);
    return;
  }
  if (!input.follow && !existing) return;
  if (existing) return;
  if (follows.size >= MAX_FOLLOWS) return;
  const follow: Follow = { until: Date.now() + FOLLOW_FOR_MS, timer: null, branch: input.branch, prNumber: input.prNumber };
  follows.set(sha, follow);
  const tick = async () => {
    follow.timer = null;
    if (Date.now() > follow.until || follows.get(sha) !== follow) {
      follows.delete(sha);
      return;
    }
    const next = await readCommitChecks({ sha, branch: follow.branch, prNumber: follow.prNumber });
    if (next.ok) {
      try {
        await writeIfChanged(sha, next.read.drafts);
      } catch {
        /* keep following */
      }
      if (!next.read.pending) {
        follows.delete(sha);
        return;
      }
    } else {
      warnOnce(next.reason);
    }
    if (follows.get(sha) === follow) {
      follow.timer = setTimeout(() => void tick(), FOLLOW_EVERY_MS);
      if (typeof follow.timer.unref === "function") follow.timer.unref();
    }
  };
  follow.timer = setTimeout(() => void tick(), FOLLOW_EVERY_MS);
  if (typeof follow.timer.unref === "function") follow.timer.unref();
}

/** Test hook. */
export function followCount(): number {
  return follows.size;
}
