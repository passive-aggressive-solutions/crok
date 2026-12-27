/**
 * Pure helpers for Diagnostics > Deploys. No database and no fetch, so the
 * page and the tests share one set of rules.
 */
import { instantIso } from "../../scripts/deploy-record-core.mjs";

export type ShippedCommit = {
  sha: string;
  subject: string;
  at: string;
  author: string;
};

export type DeployStepView = {
  name: string;
  status: string;
  startedAt: string;
  finishedAt: string | null;
  log: string;
};

const STEP_ORDER = ["backup", "migrate", "install", "restart", "health", "record"];

/** Default commit links. CROK_COMMIT_BASE may select git.example.com or the GitHub mirror. */
export const CROK_COMMIT_BASE = "https://192.0.2.27/crok/CROK/commit/";

const COMMIT_BASES = new Set([
  CROK_COMMIT_BASE,
  "https://git.example.com/crok/CROK/commit/",
  "https://github.com/passive-aggressive-solutions/crok/commit/",
]);

export { canSeeDeploys } from "./install-ops.ts";

function commitBaseEnv(): { CROK_COMMIT_BASE?: string } {
  if (typeof process === "undefined") return {};
  return { CROK_COMMIT_BASE: process.env.CROK_COMMIT_BASE };
}

/** Empty or an unknown host stays on the Forgejo default. The value must be a commit base, not an open redirect. */
export function crokCommitBase(env?: { CROK_COMMIT_BASE?: string }): string {
  const source = env ?? commitBaseEnv();
  const raw = String(source.CROK_COMMIT_BASE ?? "").trim();
  if (!raw) return CROK_COMMIT_BASE;
  const withSlash = raw.endsWith("/") ? raw : `${raw}/`;
  return COMMIT_BASES.has(withSlash) ? withSlash : CROK_COMMIT_BASE;
}

export function commitUrl(sha: string, base?: string): string | null {
  if (!/^[0-9a-f]{7,40}$/i.test(sha)) return null;
  const root = base === undefined ? crokCommitBase() : crokCommitBase({ CROK_COMMIT_BASE: base });
  return `${root}${sha}`;
}

export function shortSha(sha: string): string {
  const text = sha.trim().toLowerCase();
  if (!/^[0-9a-f]{7,40}$/.test(text)) return "";
  return text.slice(0, 7);
}

export function environmentLabel(id: string): string {
  if (id === "production") return "Production";
  if (id === "staging") return "Staging";
  return id || "This server";
}

/** null hides the section. An empty list means main has nothing newer. */
export function showPending(commits: ShippedCommit[] | null): boolean {
  return commits !== null;
}

function cleanStamp(value: string): string {
  return value.replace(/[\u202f\u00a0]/g, " ");
}

/**
 * Device-zone clock with a short zone name, for example "Oct 22, 2026, 12:24 PM EDT".
 * Pass `timeZone` only from a test. The page omits it so the viewer's zone is used.
 * Zone-less input is UTC (see instantIso), then formatted in that zone.
 */
export function formatDeviceStamp(iso: string | null | undefined, timeZone?: string): string {
  const instant = instantIso(iso);
  if (!instant) return "—";
  const date = new Date(instant);
  if (!Number.isFinite(date.getTime())) return "—";
  const options: Intl.DateTimeFormatOptions = {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  };
  if (timeZone) options.timeZone = timeZone;
  return cleanStamp(new Intl.DateTimeFormat("en-US", options).format(date));
}

export function formatDuration(
  startedAt: string,
  finishedAt: string | null,
  now = Date.now(),
): string {
  const start = Date.parse(startedAt);
  const end = finishedAt ? Date.parse(finishedAt) : now;
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return "—";
  const seconds = Math.round((end - start) / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  const rem = seconds % 60;
  if (minutes < 60) return `${minutes}m ${rem}s`;
  const hours = Math.floor(minutes / 60);
  return `${hours}h ${minutes % 60}m`;
}

export function resultLabel(result: string): string {
  if (result === "ok") return "Healthy";
  if (result === "failed") return "Failed";
  if (result === "rolled_back") return "Rolled back";
  if (result === "running") return "Running";
  return result || "—";
}

export function sortSteps<T extends { name: string }>(steps: readonly T[]): T[] {
  return [...steps].sort((a, b) => {
    const ia = STEP_ORDER.indexOf(a.name);
    const ib = STEP_ORDER.indexOf(b.name);
    return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || a.name.localeCompare(b.name);
  });
}

/**
 * GitHub compare payload (`base...head`). null when the body is not that shape,
 * so the page hides the section instead of showing a broken list.
 * Newest commit first.
 */
export function commitsFromGithubCompare(body: unknown): ShippedCommit[] | null {
  if (!body || typeof body !== "object") return null;
  const commits = (body as { commits?: unknown }).commits;
  if (!Array.isArray(commits)) return null;
  const out: ShippedCommit[] = [];
  for (const item of commits) {
    if (!item || typeof item !== "object") continue;
    const row = item as {
      sha?: unknown;
      commit?: { message?: unknown; author?: { name?: unknown; date?: unknown } };
    };
    const sha = typeof row.sha === "string" ? row.sha.trim().toLowerCase() : "";
    if (!/^[0-9a-f]{7,40}$/.test(sha)) continue;
    const message = typeof row.commit?.message === "string" ? row.commit.message : "";
    const subject = message.split("\n")[0]?.trim().slice(0, 200) || "(no subject)";
    const author =
      typeof row.commit?.author?.name === "string" ? row.commit.author.name.slice(0, 80) : "";
    const at = typeof row.commit?.author?.date === "string" ? row.commit.author.date : "";
    out.push({ sha, subject, at, author });
  }
  return out.reverse();
}

export function sourceLabel(source: string): string {
  if (source === "forgejo") return "Forgejo";
  if (source === "github") return "GitHub";
  if (source === "manual") return "Manual";
  if (source === "package") return "Package";
  return source || "—";
}

/**
 * The board query must throw when a restart hands back an empty value.
 * TanStack Query turns a resolved undefined into `["deploys-board"] data is undefined`.
 * A real board always has a version object and a history list.
 */
export function requireDeploysBoard<T>(value: T): T {
  if (!isDeploysBoardShape(value)) throw new Error("Could not read deploys.");
  return value;
}

function isDeploysBoardShape(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  const row = value as { version?: unknown; history?: unknown };
  return row.version != null && typeof row.version === "object" && Array.isArray(row.history);
}
