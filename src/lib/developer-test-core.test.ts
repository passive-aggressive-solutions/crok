import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  developerTestShortcutEmail,
  canEditDeveloperTest,
  copyCanApprove,
  developerTestSentences,
  dougOffer,
  isDougEmail,
  masterEnabled,
  testerCopyRecipients,
} from "./developer-test-core.ts";

process.env.CROK_ADMIN_EMAIL = "owner@example.com";
const SHORTCUT_EMAIL = "owner@example.com";

describe("developer test mode", () => {
  it("is owner and admin only, and defaults the master switch on", () => {
    assert.equal(canEditDeveloperTest({ isOwner: true, role: "estimator" }), true);
    assert.equal(canEditDeveloperTest({ isOwner: false, role: "admin" }), true);
    assert.equal(canEditDeveloperTest({ isOwner: false, role: "owner" }), true);
    assert.equal(canEditDeveloperTest({ isOwner: false, role: "developer" }), false);
    assert.equal(canEditDeveloperTest({ isOwner: false, role: "estimator" }), false);
    assert.equal(masterEnabled(null), true);
    assert.equal(masterEnabled(undefined), true);
    assert.equal(masterEnabled(false), false);
  });

  it("offers Doug once, and Testing copies stay off the approve path", () => {
    const doug = { userId: "doug", name: "Doug", email: SHORTCUT_EMAIL };
    const ann = { userId: "ann", name: "Ann", email: "ann@example.com" };
    assert.equal(isDougEmail(" Owner@Example.com "), true);
    assert.deepEqual(dougOffer([doug, ann], []), doug);
    assert.equal(dougOffer([doug], [{ userId: "doug" }]), null);
    assert.equal(copyCanApprove(), false);
    assert.deepEqual(
      testerCopyRecipients({
        masterOn: true,
        testers: [
          { userId: "doug", testing: true, email: SHORTCUT_EMAIL },
          { userId: "ann", testing: false, email: "ann@example.com" },
          { userId: "bee", testing: true, email: "not-an-email" },
        ],
      }),
      [{ userId: "doug", email: SHORTCUT_EMAIL }],
    );
    assert.deepEqual(testerCopyRecipients({ masterOn: false, testers: [{ userId: "doug", testing: true, email: SHORTCUT_EMAIL }] }), []);
  });

  it("writes a change sentence for every switch", () => {
    assert.match(developerTestSentences("master", "", true), /turned Developer Test Mode on/);
    assert.match(developerTestSentences("master", "", false), /off/);
    assert.match(developerTestSentences("add", "Doug", true), /added Doug/);
    assert.match(developerTestSentences("remove", "Doug", false), /removed Doug/);
    assert.match(developerTestSentences("testing", "Doug", true), /Testing on for Doug/);
    assert.match(developerTestSentences("testing", "Doug", false), /Testing off for Doug/);
  });
});
