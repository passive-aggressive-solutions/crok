/**
 * Owner merge and deploy approvals. Server-only. Callers have already passed assertGateOwner.
 *
 * Merge: read the pull request from Forgejo, check it is open into main at the named head commit, spend a
 * merge.approve grant and record the approval in one install-scope transaction, then post the commit status
 * crok/owner-approval with CROK_FORGEJO_STATUS_TOKEN. Nothing here merges.
 * Deploy: spend a deploy.approve grant and record one approval for one commit and one target. Production
 * needs a staging approval and a healthy staging check for the same commit first.
 * Every approval needs step-up. A server with step-up off refuses instead of recording an approval.
 * Tokens go in headers only and are never logged or returned.
 */
import { commitMajorStep, stepUpRequired, type MfaMethod } from "./auth/mfa-methods-core.ts";
import { forgejoOrigin } from "./coder-desk-core.ts";
import { readMetricsEnv } from "./pipeline-env.ts";
import { forgejoTarget } from "./pipeline-live-ci.ts";
import { pinnedRequest } from "./pipeline-tls.ts";
import { withInstallScope } from "./shop-scope.ts";
import { isConfigured } from "../../scripts/config-registry.mjs";
import {
  deployApprovalRequired,
  deployScope,
  productionApprovalAllowed,
  stagingHealthy,
} from "../../scripts/deploy-approval-core.mjs";
import { mergeApprovalCheck, mergeScope, ownerStatusBody, pullFacts, type PullFacts } from "./owner-gates-core.ts";
import type { DeployApprovalRow, MergeApprovalRow, OwnerGatesView, OwnerGateResult } from "./owner-gates.ts";

const TIMEOUT_MS = 8000;
export const STEP_UP_OFF = "Approvals need step-up, and step-up is off on this server. Nothing was changed.";

type Q = <T = Record<string, unknown>>(text: string, params?: unknown[]) => Promise<T[]>;

function statusToken(env: NodeJS.ProcessEnv = process.env): string {
  return isConfigured(env.CROK_FORGEJO_STATUS_TOKEN) ? String(env.CROK_FORGEJO_STATUS_TOKEN).trim() : "";
}

function repoBase(): string | null {
  const m = readMetricsEnv();
  const origin = forgejoOrigin(m.forgejoUrl);
  const target = forgejoTarget({ url: m.forgejoUrl, repo: m.forgejoRepo });
  if (!origin || !target) return null;
  const [owner, name] = target.repo.split("/");
  return `${target.origin}/api/v1/repos/${encodeURIComponent(owner!)}/${encodeURIComponent(name!)}`;
}

/** One Forgejo call to the configured origin. Never throws, never returns the token. */
async function forgejoCall(
  method: "GET" | "POST",
  path: string,
  token: string,
  body?: unknown,
): Promise<{ ok: boolean; status: number; json: unknown }> {
  const base = repoBase();
  if (!base || !token) return { ok: false, status: 0, json: null };
  const url = `${base}${path}`;
  const fingerprint = readMetricsEnv().forgejoTlsFingerprint;
  const headers: Record<string, string> = { authorization: `token ${token}`, accept: "application/json" };
  const payload = body === undefined ? undefined : JSON.stringify(body);
  if (payload) headers["content-type"] = "application/json";
  try {
    let status = 0;
    let text = "";
    if (fingerprint) {
      const res = await pinnedRequest(url, fingerprint, { method, headers, timeoutMs: TIMEOUT_MS, body: payload });
      status = res.status;
      text = res.body;
    } else {
      const res = await fetch(url, { method, headers, body: payload, redirect: "error", signal: AbortSignal.timeout(TIMEOUT_MS) });
      status = res.status;
      text = (await res.text()).slice(0, 512 * 1024);
    }
    let json: unknown = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    return { ok: status >= 200 && status < 300, status, json };
  } catch {
    return { ok: false, status: 0, json: null };
  }
}

async function readPull(pr: number): Promise<PullFacts | null> {
  const res = await forgejoCall("GET", `/pulls/${pr}`, readMetricsEnv().forgejoReadToken);
  return res.ok ? pullFacts(res.json) : null;
}

async function openPulls(): Promise<PullFacts[]> {
  const res = await forgejoCall("GET", "/pulls?state=open&limit=30", readMetricsEnv().forgejoReadToken);
  if (!res.ok || !Array.isArray(res.json)) return [];
  return res.json.map(pullFacts).filter((p): p is PullFacts => p != null && p.baseRef === "main");
}

function iso(value: unknown): string | null {
  if (value == null) return null;
  const d = value instanceof Date ? value : new Date(String(value));
  return Number.isFinite(d.getTime()) ? d.toISOString() : null;
}

function method(value: unknown): MfaMethod {
  return value === "passkey" || value === "email" || value === "totp" ? value : "passkey";
}

async function readDeployRows(q: Q, sha?: string): Promise<DeployApprovalRow[]> {
  const rows = await q<Record<string, unknown>>(
    sha
      ? `select id, sha, target, approver_email, method, approved_at, used_at, used_note, revoked_at
           from owner_deploy_approvals where sha = $1 order by id desc`
      : `select id, sha, target, approver_email, method, approved_at, used_at, used_note, revoked_at
           from owner_deploy_approvals order by id desc limit 20`,
    sha ? [sha] : [],
  );
  return rows.map((r) => ({
    id: String(r.id),
    sha: String(r.sha),
    target: r.target === "production" ? "production" : "staging",
    method: method(r.method),
    approvedAt: iso(r.approved_at) ?? new Date(0).toISOString(),
    usedAt: iso(r.used_at),
    usedNote: String(r.used_note ?? ""),
    revokedAt: iso(r.revoked_at),
  }));
}

async function stagingEvents(q: Q, sha: string): Promise<{ sha: string; stage: string; phase: string; status: string }[]> {
  try {
    return await q<{ sha: string; stage: string; phase: string; status: string }>(
      `select sha, stage, phase, status from pipeline_stage_events
        where stage = 'staging-checks' and phase = 'end' and $1 like sha || '%'`,
      [sha],
    );
  } catch {
    // 0278 not applied: no staging evidence.
    return [];
  }
}

export async function loadOwnerGates(): Promise<OwnerGatesView> {
  const m = readMetricsEnv();
  let merges: MergeApprovalRow[] = [];
  let deploys: DeployApprovalRow[] = [];
  let healthyShas: string[] = [];
  let tableError: string | null = null;
  try {
    await withInstallScope(async (sql) => {
      const q: Q = (text, params) => sql.query(text, params ?? []);
      const rows = await q<Record<string, unknown>>(
        `select id, pr_number, head_sha, approver_email, method, approved_at, status_posted, status_note, revoked_at
           from owner_merge_approvals order by id desc limit 20`,
      );
      merges = rows.map((r) => ({
        id: String(r.id),
        pr: Number(r.pr_number),
        headSha: String(r.head_sha),
        method: method(r.method),
        approvedAt: iso(r.approved_at) ?? new Date(0).toISOString(),
        statusPosted: r.status_posted === true,
        statusNote: String(r.status_note ?? ""),
        revokedAt: iso(r.revoked_at),
      }));
      deploys = await readDeployRows(q);
      try {
        const ok = await q<{ sha: string }>(
          `select sha from pipeline_stage_events
            where stage = 'staging-checks' and phase = 'end' and status = 'ok'
            group by sha order by max(id) desc limit 10`,
        );
        healthyShas = ok.map((r) => String(r.sha));
      } catch {
        healthyShas = [];
      }
    });
  } catch {
    tableError = "The approval tables are not on this server yet (migration 0280).";
  }
  return {
    allowed: true,
    stepUpOn: stepUpRequired(process.env),
    readTokenSet: Boolean(m.forgejoReadToken),
    statusTokenSet: Boolean(statusToken()),
    deployApprovalRequired: deployApprovalRequired(process.env),
    openPulls: (await openPulls()).map((p) => ({ number: p.number, title: p.title, headSha: p.headSha, url: p.url })),
    merges,
    deploys,
    healthyStagingShas: healthyShas,
    tableError,
  };
}

export async function approveMergeAt(
  userId: string,
  email: string,
  pr: number,
  sha: string,
  grantId: string,
  origin: string,
): Promise<OwnerGateResult> {
  if (!stepUpRequired(process.env)) throw new Error(STEP_UP_OFF);
  if (!readMetricsEnv().forgejoReadToken) throw new Error("CROK_FORGEJO_READ_TOKEN is not set, so the pull request cannot be checked. Nothing was changed.");
  const pull = await readPull(pr);
  const check = mergeApprovalCheck(pull, pr, sha);
  if (!check.ok) throw new Error(check.reason);
  const { value: id, proof } = await withInstallScope(async (sql) => {
    const q: Q = (text, params) => sql.query(text, params ?? []);
    return commitMajorStep(q, userId, "merge.approve", grantId, process.env, mergeScope(pr, sha), async () => {
      const rows = await q<{ id: string | number }>(
        `insert into owner_merge_approvals (pr_number, head_sha, approver_user_id, approver_email, method)
         values ($1, $2, $3, $4, (select method from shop_mfa_step where id = $5 and user_id = $3))
         returning id`,
        [pr, sha, userId, email, grantId.trim()],
      );
      await q(`insert into shop_changes (user_id, kind, sentence) values ($1, 'company', $2)`, [
        userId,
        `Approved the merge of pull request #${pr} at commit ${sha.slice(0, 12)}.`,
      ]);
      return String(rows[0]!.id);
    });
  });
  // Post the status after the record commits. A failed post leaves the approval recorded and says so.
  const token = statusToken();
  let note = "";
  if (!token) {
    note = "Recorded. The Forgejo status was not posted: CROK_FORGEJO_STATUS_TOKEN is not set.";
  } else {
    const posted = await forgejoCall("POST", `/statuses/${sha}`, token, ownerStatusBody(pr, sha, `${origin}/deploys`));
    note = posted.ok
      ? `Recorded and posted crok/owner-approval on ${sha.slice(0, 8)}.`
      : `Recorded. Forgejo did not accept the status (${posted.status || "no answer"}). Approve again to retry.`;
    await withInstallScope((sql) =>
      sql.query(`update owner_merge_approvals set status_posted = $2, status_note = $3 where id = $1`, [id, posted.ok, note]),
    );
  }
  return { ok: true, proof, note };
}

export async function approveDeployAt(
  userId: string,
  email: string,
  sha: string,
  target: "staging" | "production",
  grantId: string,
): Promise<OwnerGateResult> {
  if (!stepUpRequired(process.env)) throw new Error(STEP_UP_OFF);
  const { value: note, proof } = await withInstallScope(async (sql) => {
    const q: Q = (text, params) => sql.query(text, params ?? []);
    const existing = await readDeployRows(q, sha);
    let evidence = "";
    if (target === "production") {
      const events = await stagingEvents(q, sha);
      const healthy = stagingHealthy(events, sha);
      const allowed = productionApprovalAllowed({ sha, approvals: existing, healthy });
      if (!allowed.ok) throw new Error(allowed.reason);
      evidence = "staging approval and staging-checks ok";
    }
    if (existing.some((a) => a.target === target && !a.usedAt && !a.revokedAt)) {
      throw new Error(`Commit ${sha.slice(0, 12)} already has an unused ${target} approval. Nothing was changed.`);
    }
    return commitMajorStep(q, userId, "deploy.approve", grantId, process.env, deployScope(target, sha), async () => {
      await q(
        `insert into owner_deploy_approvals (sha, target, approver_user_id, approver_email, method, staging_evidence)
         values ($1, $2, $3, $4, (select method from shop_mfa_step where id = $5 and user_id = $3), $6)`,
        [sha, target, userId, email, grantId.trim(), evidence],
      );
      await q(`insert into shop_changes (user_id, kind, sentence) values ($1, 'company', $2)`, [
        userId,
        `Approved deploying commit ${sha.slice(0, 12)} to ${target}.`,
      ]);
      return `Approved ${sha.slice(0, 12)} for ${target}.`;
    });
  });
  return { ok: true, proof, note };
}
