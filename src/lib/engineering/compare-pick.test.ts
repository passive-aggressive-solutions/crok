import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { comparable, comparePlan, COMPARE_INSTRUCTION, COMPARE_PICK_BOTH, COMPARE_PICK_DIFFERENT } from "./compare-pick.ts";
import { OVERLAY_STYLE } from "./overlay-style.ts";

const compare = readFileSync(new URL("../../components/drawing-compare.tsx", import.meta.url), "utf8");
const tab = readFileSync(new URL("../../components/vault-compare-tab.tsx", import.meta.url), "utf8");
const files = readFileSync(new URL("../../components/vault-files.tsx", import.meta.url), "utf8");
const desk = readFileSync(new URL("../../components/engineering-desk.tsx", import.meta.url), "utf8");

describe("Compare tab", () => {
  it("needs A and B, and two different revisions", () => {
    assert.deepEqual(comparePlan(null, { drawingId: "2" }), { ok: false, message: COMPARE_PICK_BOTH });
    assert.deepEqual(comparePlan({ drawingId: "1" }, {}), { ok: false, message: COMPARE_PICK_BOTH });
    assert.deepEqual(comparePlan({ drawingId: "1" }, { drawingId: "1" }), { ok: false, message: COMPARE_PICK_DIFFERENT });
    assert.deepEqual(comparePlan({ drawingId: "1", revisionId: "9" }, { drawingId: "1", revisionId: "9" }), { ok: false, message: COMPARE_PICK_DIFFERENT });
    assert.deepEqual(comparePlan({ drawingId: "1", revisionId: "9" }, { drawingId: "1", revisionId: "8" }), {
      ok: true,
      args: { leftDrawingId: "1", leftRevisionId: "9", rightDrawingId: "1", rightRevisionId: "8" },
    });
    assert.deepEqual(comparePlan({ drawingId: "1" }, { drawingId: "2" }), {
      ok: true,
      args: { leftDrawingId: "1", leftRevisionId: undefined, rightDrawingId: "2", rightRevisionId: undefined },
    });
  });

  it("offers drawings only, and goes through the existing authed server calls", () => {
    assert.equal(comparable("dwg"), true);
    assert.equal(comparable("dxf"), true);
    assert.equal(comparable("pdf"), false);
    assert.match(tab, /browseDrawingVault\(/);
    assert.match(tab, /getDrawingHistory\(/);
    assert.match(tab, /<DrawingCompare /);
    assert.doesNotMatch(tab, /fetch\(/);
    assert.doesNotMatch(tab, />Set as A</);
    assert.doesNotMatch(tab, />Set as B</);
    assert.match(tab, /vault-compare-pick-\$\{lower\}/);
    assert.match(tab, /vault-compare-drawing-\$\{lower\}/);
    assert.match(tab, /vault-compare-find-\$\{lower\}/);
    assert.equal(COMPARE_INSTRUCTION, "Pick the older drawing as A and the newer one as B, then Compare.");
    assert.match(tab, /COMPARE_INSTRUCTION/);
    assert.match(tab, /disabled=\{!plan\.ok\}/);
    assert.match(files, /Compare with…/);
    assert.match(files, /Set as A/);
    assert.match(files, /Set as B/);
    assert.doesNotMatch(desk, /<DrawingBrowser/);
    assert.doesNotMatch(desk, />Set as A</);
    // The diff runs in the compare worker now, and only for Overlay or Changes.
    assert.match(readFileSync(new URL("./compare-core-inline.ts", import.meta.url), "utf8"), /diffFlatScenes/);
    assert.match(compare, /<OverlayLegend /);
  });
});

describe("Compare overlay without color alone", () => {
  it("gives A-only, B-only, and both a different line, and names them in words", () => {
    const looks = Object.values(OVERLAY_STYLE).map((row) => `${row.dash.join(",")}|${row.width}`);
    assert.equal(new Set(looks).size, 3);
    assert.ok(OVERLAY_STYLE.removed.dash.length > 0, "A-only is dashed");
    assert.equal(OVERLAY_STYLE.added.dash.length, 0);
    assert.ok(OVERLAY_STYLE.added.width > OVERLAY_STYLE.same.width * 2, "B-only is clearly heavier than both");
    assert.deepEqual(Object.values(OVERLAY_STYLE).map((row) => row.label), ["Only in A", "Only in B", "Both"]);
    assert.match(compare, /<OverlayLegend /);
    assert.doesNotMatch(compare, /Red is only on A/);
  });
});
