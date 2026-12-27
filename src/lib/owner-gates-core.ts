/**
 * Owner merge approvals: pure rules for Diagnostics > Deploys > Approvals.
 * No database, no process.env, no network.
 *
 * An approval names one pull request and its exact head commit. CROK then posts the commit status
 * OWNER_APPROVAL_CONTEXT (success) for that commit to Forgejo. Branch protection on main can require that
 * status (ops/owner-gates/README.md), so a merge needs the checks and this approval. A new push makes a new
 * head commit with no status, so an approval never carries over to code the owner did not approve.
 */
import { fullSha } from "../../scripts/deploy-approval-core.mjs";

export const OWNER_APPROVAL_CONTEXT = "crok/owner-approval";

/** Only these accounts may approve merges and deploys: the software owner, not a shop's business owner. */
export function isGateApprover(email: string, approvers: readonly string[]): boolean {
  const e = String(email ?? "").trim().toLowerCase();
  return e.length > 0 && approvers.some((a) => a.trim().toLowerCase() === e);
}

export function prNumber(value: unknown): number | null {
  const n = typeof value === "number" ? value : Number(String(value ?? "").trim().replace(/^#/, ""));
  return Number.isInteger(n) && n > 0 && n < 1_000_000 ? n : null;
}

/** The step-up scope for one merge approval. The Approvals tab and the server build the same string. */
export function mergeScope(pr: number, sha: string): string {
  return `merge:#${pr}@${sha}`;
}

export type PullFacts = { number: number; title: string; headSha: string; baseRef: string; state: string; merged: boolean; url: string };

/** The fields CROK needs from one Forgejo pull request object. Null when the shape is wrong. */
export function pullFacts(body: unknown): PullFacts | null {
  if (!body || typeof body !== "object") return null;
  const p = body as {
    number?: unknown;
    title?: unknown;
    state?: unknown;
    merged?: unknown;
    html_url?: unknown;
    head?: { sha?: unknown };
    base?: { ref?: unknown };
  };
  const number = prNumber(p.number);
  const headSha = fullSha(p.head?.sha);
  if (!number || !headSha) return null;
  return {
    number,
    title: typeof p.title === "string" ? p.title.slice(0, 200) : "",
    headSha,
    baseRef: typeof p.base?.ref === "string" ? p.base.ref : "",
    state: typeof p.state === "string" ? p.state : "",
    merged: p.merged === true,
    url: typeof p.html_url === "string" && /^https:\/\//.test(p.html_url) ? p.html_url : "",
  };
}

/** The approval must name the open pull request into main at its current head commit. */
export function mergeApprovalCheck(
  pull: PullFacts | null,
  pr: number,
  sha: string,
): { ok: true } | { ok: false; reason: string } {
  if (!pull || pull.number !== pr) return { ok: false, reason: `Pull request #${pr} was not found. Nothing was changed.` };
  if (pull.merged || pull.state !== "open") return { ok: false, reason: `Pull request #${pr} is not open. Nothing was changed.` };
  if (pull.baseRef !== "main") return { ok: false, reason: `Pull request #${pr} does not target main. Nothing was changed.` };
  if (pull.headSha !== sha) {
    return { ok: false, reason: `Pull request #${pr} moved to ${pull.headSha.slice(0, 8)}. Review the new commit and approve that one. Nothing was changed.` };
  }
  return { ok: true };
}

/** The Forgejo commit status body. Forgejo shows the description beside the check. */
export function ownerStatusBody(pr: number, sha: string, targetUrl: string): {
  state: "success";
  context: string;
  description: string;
  target_url: string;
} {
  return {
    state: "success",
    context: OWNER_APPROVAL_CONTEXT,
    description: `Owner approved #${pr} at ${sha.slice(0, 8)} with step-up`,
    target_url: /^https:\/\//.test(targetUrl) ? targetUrl : "",
  };
}
