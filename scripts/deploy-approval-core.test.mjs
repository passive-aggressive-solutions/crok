import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  deployApprovalRequired,
  deployDecision,
  deployScope,
  deployTarget,
  fullSha,
  productionApprovalAllowed,
  stagingHealthy,
} from "./deploy-approval-core.mjs";

const A = "a".repeat(40);
const B = "b".repeat(40);
const ok = { sha: A.slice(0, 8), stage: "staging-checks", phase: "end", status: "ok" };

describe("owner deploy approvals", () => {
  it("parses commits, targets and the flag", () => {
    assert.equal(fullSha(A.toUpperCase()), A);
    assert.equal(fullSha("abc123"), "");
    assert.equal(deployTarget("prod"), "production");
    assert.equal(deployTarget("staging"), "staging");
    assert.equal(deployTarget("both"), "");
    assert.equal(deployApprovalRequired({ CROK_DEPLOY_APPROVAL_REQUIRED: "on" }), true);
    assert.equal(deployApprovalRequired({}), false);
    assert.equal(deployScope("production", A), `deploy:production@${A}`);
  });

  it("staging health needs an ok end event for the same commit", () => {
    assert.equal(stagingHealthy([ok], A), true);
    assert.equal(stagingHealthy([{ ...ok, status: "failed" }], A), false);
    assert.equal(stagingHealthy([{ ...ok, phase: "start" }], A), false);
    assert.equal(stagingHealthy([ok], B), false);
    assert.equal(stagingHealthy([{ ...ok, stage: "deb" }], A), false);
  });

  it("production approval needs a staging approval and a healthy staging check", () => {
    const staging = { id: 1, sha: A, target: "staging", usedAt: null, revokedAt: null };
    assert.equal(productionApprovalAllowed({ sha: A, approvals: [], healthy: true }).ok, false);
    assert.equal(productionApprovalAllowed({ sha: A, approvals: [staging], healthy: false }).ok, false);
    assert.equal(productionApprovalAllowed({ sha: A, approvals: [{ ...staging, revokedAt: "x" }], healthy: true }).ok, false);
    assert.equal(productionApprovalAllowed({ sha: A, approvals: [staging], healthy: true }).ok, true);
    assert.equal(productionApprovalAllowed({ sha: "short", approvals: [staging], healthy: true }).ok, false);
  });

  it("crok update on production refuses anything but the approved commit", () => {
    const staging = { id: 1, sha: A, target: "staging", usedAt: null, revokedAt: null };
    const prod = { id: 2, sha: A, target: "production", usedAt: null, revokedAt: null };
    const base = { sha: A, environment: "production", required: true, healthy: true };
    assert.equal(deployDecision({ ...base, required: false, approvals: [] }).allow, true);
    assert.equal(deployDecision({ ...base, environment: "staging", approvals: [] }).allow, true);
    assert.equal(deployDecision({ ...base, approvals: [prod] }).allow, false);
    assert.equal(deployDecision({ ...base, approvals: [staging] }).allow, false);
    assert.equal(deployDecision({ ...base, healthy: false, approvals: [staging, prod] }).allow, false);
    assert.equal(deployDecision({ ...base, approvals: [staging, { ...prod, usedAt: "2026-12-17T15:00:00Z" }] }).allow, false);
    assert.equal(deployDecision({ ...base, sha: B, approvals: [staging, prod] }).allow, false);
    assert.equal(deployDecision({ ...base, sha: "", approvals: [staging, prod] }).allow, false);
    const yes = deployDecision({ ...base, approvals: [staging, prod] });
    assert.equal(yes.allow, true);
    assert.equal(yes.allow && yes.approvalId, "2");
  });
});
