import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { MODULE_REGISTRY } from "./modules.ts";
import {
  BADGE_FACE,
  DEFAULT_BADGE_THRESHOLDS,
  MEDAL_COLOR,
  answerKey,
  badgeTier,
  countedPoints,
  estimateAward,
  estimateCreator,
  moduleForScreen,
  thresholdError,
  wikiAward,
} from "./merit-core.ts";

describe("CROKpoints", () => {
  it("awards an estimate point only after that person printed a proposal that is then accepted", () => {
    assert.equal(estimateAward({ creatorId: "ada", printedBy: ["ada"], fresh: true })?.points, 1);
    assert.equal(estimateAward({ creatorId: "ada", printedBy: ["ada"], fresh: true })?.userId, "ada");
    assert.equal(estimateAward({ creatorId: "ada", printedBy: [], fresh: true }), null);
    assert.equal(estimateAward({ creatorId: "ada", printedBy: ["bea"], fresh: true }), null);
    assert.equal(estimateAward({ creatorId: "ada", printedBy: ["ada"], fresh: false }), null);
    assert.equal(estimateAward({ creatorId: "  ", printedBy: ["ada"], fresh: true }), null);
    assert.equal(estimateCreator({ user_id: "shop", created_by: "ada" }), "ada");
    assert.equal(estimateCreator({ user_id: "ada", created_by: "  " }), "ada");
  });

  it("awards a wiki point only when the text changed, and drops reverted events", () => {
    assert.equal(wikiAward(true), 1);
    assert.equal(wikiAward(false), 0);
    assert.equal(countedPoints([{ points: 1, undone: false }, { points: 1, undone: true }, { points: 0, undone: false }]), 1);
  });

  it("uses medal colors and 1 / 5 / 15 until IT Admin changes them", () => {
    assert.equal(DEFAULT_BADGE_THRESHOLDS.bronze, 1);
    assert.equal(DEFAULT_BADGE_THRESHOLDS.silver, 5);
    assert.equal(DEFAULT_BADGE_THRESHOLDS.gold, 15);
    assert.equal(badgeTier(0), "none");
    assert.equal(badgeTier(1), "bronze");
    assert.equal(badgeTier(4), "bronze");
    assert.equal(badgeTier(5), "silver");
    assert.equal(badgeTier(15), "gold");
    assert.equal(badgeTier(15, { bronze: 2, silver: 8, gold: 20 }), "silver");
    assert.equal(MEDAL_COLOR.bronze, "#CD7F32");
    assert.equal(MEDAL_COLOR.silver, "#C0C0C0");
    assert.equal(MEDAL_COLOR.gold, "#FFD700");
    assert.equal(thresholdError({ bronze: 1, silver: 5, gold: 15 }), null);
    assert.ok(thresholdError({ bronze: 5, silver: 5, gold: 15 }));
    assert.ok(thresholdError({ bronze: 0, silver: 5, gold: 15 }));
  });
});

describe("badges", () => {
  it("gives every company module its own mark and ribbon", () => {
    const marks = new Set<string>();
    const ribbons = new Set<string>();
    for (const mod of MODULE_REGISTRY) {
      const face = BADGE_FACE[mod.id];
      assert.ok(face, mod.id);
      assert.equal(marks.has(face.mark), false, face.mark);
      assert.equal(ribbons.has(face.ribbon), false, face.ribbon);
      marks.add(face.mark);
      ribbons.add(face.ribbon);
      for (const metal of Object.values(MEDAL_COLOR)) assert.notEqual(face.ribbon, metal);
    }
  });

  it("keeps the question out of the answer key and files the screen's module", () => {
    const key = answerKey("estimates", "How do I print the Harbor proposal?");
    assert.equal(key.includes("Harbor"), false);
    assert.equal(key.includes("print"), false);
    assert.equal(answerKey("estimates", "How do I print the Harbor proposal?"), key);
    assert.notEqual(answerKey("estimates", "Something else"), key);
    assert.equal(moduleForScreen("estimates"), "estimate");
    assert.equal(moduleForScreen("no-such"), "local-ai");
  });
});
