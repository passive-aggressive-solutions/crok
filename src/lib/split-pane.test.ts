import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  SPLIT_DEFAULT,
  SPLIT_MIN,
  clampSplit,
  parseStoredSplit,
  splitKeyStep,
  splitMax,
  splitStorageKey,
} from "./split-pane-core.ts";

describe("split pane width", () => {
  it("clamps to min and 60% of the container", () => {
    assert.equal(clampSplit(100, 1600), SPLIT_MIN);
    assert.equal(clampSplit(2000, 1600), 960);
    assert.equal(clampSplit(500, 1600), 500);
    assert.equal(splitMax(1600), 960);
  });
  it("never lets max drop below min on narrow containers", () => {
    assert.equal(splitMax(300), SPLIT_MIN);
    assert.equal(clampSplit(400, 300), SPLIT_MIN);
  });
  it("handles unknown container and junk widths", () => {
    assert.equal(clampSplit(5000, 0), 5000);
    assert.equal(clampSplit(Number.NaN, 1600), SPLIT_DEFAULT);
  });
  it("parses stored values defensively", () => {
    assert.equal(parseStoredSplit("412"), 412);
    assert.equal(parseStoredSplit(null), SPLIT_DEFAULT);
    assert.equal(parseStoredSplit("abc"), SPLIT_DEFAULT);
    assert.equal(parseStoredSplit("-5"), SPLIT_DEFAULT);
  });
  it("keys storage per user", () => {
    assert.equal(splitStorageKey("crok.jobs.split", 7), "crok.jobs.split:7");
    assert.equal(splitStorageKey("crok.jobs.split", 0), "crok.jobs.split:anon");
  });
  it("arrow keys step and clamp", () => {
    assert.equal(splitKeyStep("ArrowRight", false, 320, 1600), 336);
    assert.equal(splitKeyStep("ArrowRight", true, 320, 1600), 384);
    assert.equal(splitKeyStep("ArrowLeft", false, 225, 1600), SPLIT_MIN);
    assert.equal(splitKeyStep("End", false, 320, 1600), 960);
    assert.equal(splitKeyStep("Home", false, 500, 1600), SPLIT_MIN);
    assert.equal(splitKeyStep("Enter", false, 700, 1600), SPLIT_DEFAULT);
    assert.equal(splitKeyStep("a", false, 320, 1600), null);
  });
});
