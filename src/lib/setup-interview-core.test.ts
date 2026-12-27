import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  companyProblem,
  hashSetupToken,
  looksLikeSetupToken,
  nextSetupStep,
  newSetupToken,
  ownerPasskeyRefusal,
  ownerProblem,
  passwordlessOwnerProblem,
  isRealOwner,
  setupIsComplete,
  setupRefusal,
  SETUP_TOKEN_TTL_HOURS,
} from "./setup-interview-core.ts";

describe("setup interview core", () => {
  it("steps advance owner → company → mail → done", () => {
    assert.equal(nextSetupStep({ complete: false, hasOwner: false, companyName: "", hasMail: false, mailSkipped: false, ownerEmail: "" }), "owner");
    assert.equal(nextSetupStep({ complete: false, hasOwner: true, companyName: "", hasMail: false, mailSkipped: false, ownerEmail: "a@b.co" }), "company");
    assert.equal(nextSetupStep({ complete: false, hasOwner: true, companyName: "Acme", hasMail: false, mailSkipped: false, ownerEmail: "a@b.co" }), "mail");
    assert.equal(nextSetupStep({ complete: false, hasOwner: true, companyName: "Acme", hasMail: false, mailSkipped: true, ownerEmail: "a@b.co" }), "done");
    assert.equal(nextSetupStep({ complete: false, hasOwner: true, companyName: "Acme", hasMail: true, mailSkipped: false, ownerEmail: "a@b.co" }), "done");
    assert.equal(nextSetupStep({ complete: true, hasOwner: true, companyName: "Acme", hasMail: true, mailSkipped: false, ownerEmail: "a@b.co" }), "done");
  });

  it("tokens look like base64url and hash stably", () => {
    const t = newSetupToken();
    assert.ok(looksLikeSetupToken(t));
    assert.equal(hashSetupToken(t), hashSetupToken(t));
    assert.notEqual(hashSetupToken(t), hashSetupToken(t + "x"));
    assert.ok(!looksLikeSetupToken("short"));
    assert.ok(!looksLikeSetupToken(""));
  });

  it("validates owner and company", () => {
    assert.match(String(ownerProblem("bad", "", "abcdefghijkl")), /email/i);
    assert.match(String(ownerProblem("a@b.co", "", "short")), /12/);
    assert.equal(ownerProblem("a@b.co", "Pat", "a-good-long-password"), null);
    assert.match(String(companyProblem("")), /company/i);
    assert.equal(companyProblem("Acme Controls"), null);
  });

  it("refuses a missing DATABASE_URL", () => {
    assert.match(String(setupRefusal({})), /DATABASE_URL/);
    assert.equal(setupRefusal({ DATABASE_URL: "postgresql://crok@localhost/crok" }), null);
  });

  it("token TTL is a day", () => {
    assert.equal(SETUP_TOKEN_TTL_HOURS, 24);
  });

  it("a real owner completes status; a sample owner does not", () => {
    assert.equal(setupIsComplete({ completedAt: null, owners: [] }), false);
    assert.equal(setupIsComplete({ owners: [{ email: "owner@sample.invalid", source: "sample" }] }), false);
    assert.equal(isRealOwner({ email: "owner@sample.invalid", source: "cli" }), false);
    assert.equal(setupIsComplete({ owners: [{ email: "pat@example.test", source: "cli" }] }), true);
    assert.equal(setupIsComplete({ completedAt: "2026-01-01", owners: [] }), true);
  });

  it("a passwordless owner saves a passkey before company and mail", () => {
    const base = { complete: false, hasOwner: true, companyName: "", hasMail: false, mailSkipped: false, ownerEmail: "a@b.co" };
    assert.equal(nextSetupStep({ ...base, ownerNeedsPasskey: true }), "passkey");
    assert.equal(nextSetupStep({ ...base, companyName: "Acme", mailSkipped: true, ownerNeedsPasskey: true }), "passkey");
    assert.equal(nextSetupStep({ ...base, ownerNeedsPasskey: false }), "company");
    assert.equal(nextSetupStep({ ...base, hasOwner: false, ownerNeedsPasskey: true }), "owner");
    assert.equal(passwordlessOwnerProblem("a@b.co", "Pat"), null);
    assert.match(String(passwordlessOwnerProblem("bad", "")), /email/i);
    assert.equal(ownerPasskeyRefusal({ complete: false, hasOwner: true, ownerHasPassword: false }), null);
    assert.match(String(ownerPasskeyRefusal({ complete: true, hasOwner: true, ownerHasPassword: false })), /finished/);
    assert.match(String(ownerPasskeyRefusal({ complete: false, hasOwner: false, ownerHasPassword: false })), /owner first/);
    assert.match(String(ownerPasskeyRefusal({ complete: false, hasOwner: true, ownerHasPassword: true })), /password/);
  });
});
