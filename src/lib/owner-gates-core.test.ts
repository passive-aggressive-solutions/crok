import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  OWNER_APPROVAL_CONTEXT,
  isGateApprover,
  mergeApprovalCheck,
  mergeScope,
  ownerStatusBody,
  prNumber,
  pullFacts,
} from "./owner-gates-core.ts";
import { MAJOR_ACTIONS } from "./auth/mfa-methods-core.ts";

const A = "a".repeat(40);
const B = "b".repeat(40);
const pull = { number: 7, title: "x", state: "open", merged: false, html_url: "https://git.example.com/crok/CROK/pulls/7", head: { sha: A }, base: { ref: "main" } };

describe("owner merge approvals", () => {
  it("only the listed software owner approves", () => {
    assert.equal(isGateApprover("Owner@Example.com", ["owner@example.com"]), true);
    assert.equal(isGateApprover("admin@example.com", ["owner@example.com"]), false);
    assert.equal(isGateApprover("", ["owner@example.com"]), false);
  });

  it("binds the approval to the pull request and its exact head commit", () => {
    const facts = pullFacts(pull);
    assert.ok(facts);
    assert.equal(mergeApprovalCheck(facts, 7, A).ok, true);
    assert.equal(mergeApprovalCheck(facts, 7, B).ok, false);
    assert.equal(mergeApprovalCheck(facts, 8, A).ok, false);
    assert.equal(mergeApprovalCheck(pullFacts({ ...pull, state: "closed" }), 7, A).ok, false);
    assert.equal(mergeApprovalCheck(pullFacts({ ...pull, merged: true }), 7, A).ok, false);
    assert.equal(mergeApprovalCheck(pullFacts({ ...pull, base: { ref: "dev" } }), 7, A).ok, false);
    assert.equal(mergeApprovalCheck(null, 7, A).ok, false);
    assert.equal(pullFacts({ ...pull, head: { sha: "abc" } }), null);
    assert.equal(mergeScope(7, A), `merge:#7@${A}`);
  });

  it("posts one success status under the owner context", () => {
    const body = ownerStatusBody(7, A, "https://crok.example/deploys");
    assert.equal(body.context, OWNER_APPROVAL_CONTEXT);
    assert.equal(body.state, "success");
    assert.match(body.description, /#7 at aaaaaaaa/);
    assert.equal(ownerStatusBody(7, A, "javascript:x").target_url, "");
  });

  it("parses pull request numbers", () => {
    assert.equal(prNumber("#12"), 12);
    assert.equal(prNumber(0), null);
    assert.equal(prNumber("x"), null);
  });

  it("both approvals are major actions on the step-up gate", () => {
    assert.equal("merge.approve" in MAJOR_ACTIONS, true);
    assert.equal("deploy.approve" in MAJOR_ACTIONS, true);
  });
});
