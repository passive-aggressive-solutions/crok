// @ts-check
/**
 * Owner deploy approvals: pure decisions shared by the Approvals tab (src/lib/owner-gates.server.ts)
 * and the check crok update runs before it installs a package (scripts/deploy-approval-check.mjs).
 * No database and no process.env, so tests can load it directly.
 *
 * Rules:
 *   - An approval names one full 40-character commit and one target, staging or production.
 *   - Production is approved only when the same commit already has a staging approval and a
 *     healthy staging check (a staging-checks end event with status ok in pipeline_stage_events).
 *   - When CROK_DEPLOY_APPROVAL_REQUIRED is on, crok update on production refuses a package whose
 *     commit has no unused production approval, or no staging approval and healthy staging check.
 *   - A production approval is spent by the deploy it allowed. A second deploy needs a new approval.
 */

export const FULL_SHA_RE = /^[0-9a-f]{40}$/;
export const DEPLOY_TARGETS = /** @type {const} */ (["staging", "production"]);

/**
 * @param {unknown} value
 * @returns {string} the lowercase 40-character commit, or ""
 */
export function fullSha(value) {
  const text = String(value ?? "").trim().toLowerCase();
  return FULL_SHA_RE.test(text) ? text : "";
}

/**
 * @param {unknown} value
 * @returns {"staging" | "production" | ""}
 */
export function deployTarget(value) {
  const text = String(value ?? "").trim().toLowerCase();
  if (text === "staging" || text === "stage") return "staging";
  if (text === "production" || text === "prod") return "production";
  return "";
}

/**
 * @param {Record<string, string | undefined>} env
 * @returns {boolean}
 */
export function deployApprovalRequired(env) {
  const v = String(env.CROK_DEPLOY_APPROVAL_REQUIRED ?? "").trim().toLowerCase();
  return v === "1" || v === "true" || v === "yes" || v === "on";
}

/** The step-up scope for one deploy approval. The Approvals tab and the server build the same string. */
/**
 * @param {string} target
 * @param {string} sha
 */
export function deployScope(target, sha) {
  return `deploy:${target}@${sha}`;
}

/**
 * True when a staging-checks stage ended ok for this commit.
 * @param {{ sha: string, stage: string, phase: string, status: string }[]} events
 * @param {string} sha full commit
 */
export function stagingHealthy(events, sha) {
  const want = fullSha(sha);
  if (!want) return false;
  return events.some(
    (e) =>
      e.stage === "staging-checks" &&
      e.phase === "end" &&
      e.status === "ok" &&
      typeof e.sha === "string" &&
      e.sha.length >= 7 &&
      want.startsWith(e.sha.toLowerCase()),
  );
}

/**
 * @typedef {{ id: string | number, sha: string, target: string, usedAt: string | null, revokedAt: string | null }} ApprovalRow
 */

/**
 * Whether production may be approved for this commit now.
 * @param {{ sha: string, approvals: ApprovalRow[], healthy: boolean }} input
 * @returns {{ ok: true } | { ok: false, reason: string }}
 */
export function productionApprovalAllowed({ sha, approvals, healthy }) {
  const want = fullSha(sha);
  if (!want) return { ok: false, reason: "Use the full 40-character commit." };
  const staged = approvals.some((a) => a.sha === want && a.target === "staging" && !a.revokedAt);
  if (!staged) return { ok: false, reason: "Approve this commit for staging first. Nothing was changed." };
  if (!healthy) {
    return { ok: false, reason: "Staging has no healthy check for this commit yet. Deploy it to staging and let the checks finish. Nothing was changed." };
  }
  return { ok: true };
}

/**
 * The decision crok update makes before it installs on production.
 * @param {{ sha: string, environment: string, required: boolean, approvals: ApprovalRow[], healthy: boolean }} input
 * @returns {{ allow: true, approvalId: string | null, note: string } | { allow: false, note: string }}
 */
export function deployDecision({ sha, environment, required, approvals, healthy }) {
  if (!required) return { allow: true, approvalId: null, note: "Owner deploy approval is not required on this server." };
  if (environment !== "production") {
    return { allow: true, approvalId: null, note: `Owner deploy approval is checked on production only (this is ${environment || "unknown"}).` };
  }
  const want = fullSha(sha);
  if (!want) return { allow: false, note: "The package does not name a full 40-character commit. Not installing." };
  const live = approvals.filter((a) => a.sha === want && !a.revokedAt);
  if (!live.some((a) => a.target === "staging")) {
    return { allow: false, note: `Commit ${want.slice(0, 12)} has no staging approval. Not installing.` };
  }
  if (!healthy) return { allow: false, note: `Commit ${want.slice(0, 12)} has no healthy staging check. Not installing.` };
  const prod = live.find((a) => a.target === "production" && !a.usedAt);
  if (!prod) return { allow: false, note: `Commit ${want.slice(0, 12)} has no unused production approval. Not installing.` };
  return { allow: true, approvalId: String(prod.id), note: `Production approval ${prod.id} for ${want.slice(0, 12)} accepted.` };
}
