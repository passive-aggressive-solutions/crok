import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  hashSetupToken,
  looksLikeSetupToken,
  newSetupToken,
  isRealOwner,
  nextSetupStep,
  setupIsComplete,
  setupRefusal,
  SETUP_TOKEN_TTL_HOURS,
} from "./crok-setup-interview-core.mjs";

describe("crok-setup-interview-core", () => {
  it("hashes and shapes tokens like the app", () => {
    const t = newSetupToken();
    assert.ok(looksLikeSetupToken(t));
    assert.equal(hashSetupToken("abc"), hashSetupToken("abc"));
    assert.equal(SETUP_TOKEN_TTL_HOURS, 24);
  });
  it("orders wizard steps", () => {
    assert.equal(nextSetupStep({ complete: false, hasOwner: false, companyName: "", hasMail: false, mailSkipped: false }), "owner");
    assert.equal(nextSetupStep({ complete: false, hasOwner: true, companyName: "X", hasMail: false, mailSkipped: true }), "done");
  });
  it("refuses a missing DATABASE_URL", () => {
    assert.match(setupRefusal({}), /DATABASE_URL/);
    assert.equal(setupRefusal({ DATABASE_URL: "postgres://x" }), null);
  });
  it("treats a real owner as setup complete and a sample owner as not", () => {
    assert.equal(setupIsComplete({ completedAt: null, owners: [] }), false);
    assert.equal(setupIsComplete({ completedAt: null, owners: [{ email: "owner@sample.invalid", source: "sample" }] }), false);
    assert.equal(isRealOwner({ email: "owner@sample.invalid", source: "cli" }), false);
    assert.equal(setupIsComplete({ completedAt: null, owners: [{ email: "pat@example.test", source: "cli" }] }), true);
    assert.equal(setupIsComplete({ completedAt: "2026-01-01", owners: [] }), true);
  });
});
