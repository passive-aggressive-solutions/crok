import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  MFA_LAPSE_WINDOW_MS,
  MFA_REQUIRED_MESSAGE,
  isMfaRequiredError,
  mfaLapseTarget,
} from "./mfa-lapse-core.ts";

describe("MFA required in the middle of a page", () => {
  it("recognises the server answer however it arrives", () => {
    assert.equal(isMfaRequiredError(new Error(MFA_REQUIRED_MESSAGE)), true);
    assert.equal(isMfaRequiredError({ message: " MFA required " }), true);
    assert.equal(isMfaRequiredError({ name: "MfaRequiredError", message: "x" }), true);
    assert.equal(isMfaRequiredError("MFA required"), true);
    assert.equal(isMfaRequiredError(new Error("Unauthorized")), false);
    assert.equal(isMfaRequiredError(new Error("Only the owner can change this.")), false);
    assert.equal(isMfaRequiredError(null), false);
    assert.equal(isMfaRequiredError(undefined), false);
  });

  it("starts the step-up and returns to the page the person was on", () => {
    const now = 1_000_000;
    assert.equal(
      mfaLapseTarget({ pathname: "/ai", search: "?tab=models", now }),
      `/mfa?next=${encodeURIComponent("/ai?tab=models")}`,
    );
    assert.equal(mfaLapseTarget({ pathname: "/me", now }), "/mfa");
    assert.equal(mfaLapseTarget({ pathname: "/", now }), "/mfa");
  });

  it("does not loop: nothing on the sign-in screens, nothing twice in a row", () => {
    const now = 5_000_000;
    for (const pathname of ["/mfa", "/login", "/auth/popup", "/api/health"]) {
      assert.equal(mfaLapseTarget({ pathname, now }), null, pathname);
    }
    assert.equal(mfaLapseTarget({ pathname: "/ai", now, lastAt: now - 1000 }), null, "just redirected");
    assert.notEqual(mfaLapseTarget({ pathname: "/ai", now, lastAt: now - MFA_LAPSE_WINDOW_MS - 1 }), null);
    assert.notEqual(mfaLapseTarget({ pathname: "/ai", now, lastAt: Number.NaN }), null);
    assert.notEqual(mfaLapseTarget({ pathname: "/ai", now, lastAt: null }), null);
  });
});
