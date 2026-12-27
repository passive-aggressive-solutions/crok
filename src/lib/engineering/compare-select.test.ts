import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import {
  clearCompareSlot,
  comparePicksReady,
  compareSlotOf,
  emptyCompareSlots,
  setCompareSlot,
  toggleComparePick,
} from "./compare-select.ts";

const files = readFileSync(new URL("../../components/vault-files.tsx", import.meta.url), "utf8");
const browser = readFileSync(new URL("../../components/file-browser.tsx", import.meta.url), "utf8");
const desk = readFileSync(new URL("../../components/engineering-desk.tsx", import.meta.url), "utf8");

describe("compare pick slots", () => {
  it("fills A then B, replaces the oldest on a third pick, and clears a slot without moving the other", () => {
    let slots = emptyCompareSlots();
    slots = toggleComparePick(slots, "one");
    assert.deepEqual(compareSlotOf(slots, "one"), "A");
    assert.equal(comparePicksReady(slots), false);
    slots = toggleComparePick(slots, "two");
    assert.deepEqual(slots.a, "one");
    assert.deepEqual(slots.b, "two");
    assert.equal(compareSlotOf(slots, "two"), "B");
    assert.equal(comparePicksReady(slots), true);
    slots = toggleComparePick(slots, "three");
    assert.deepEqual({ a: slots.a, b: slots.b }, { a: "three", b: "two" });
    slots = toggleComparePick(slots, "four");
    assert.deepEqual({ a: slots.a, b: slots.b }, { a: "three", b: "four" });
    slots = toggleComparePick(slots, "three");
    assert.deepEqual({ a: slots.a, b: slots.b }, { a: null, b: "four" });
    assert.equal(compareSlotOf(slots, "four"), "B");
    slots = toggleComparePick(slots, "four");
    assert.deepEqual({ a: slots.a, b: slots.b }, { a: null, b: null });
  });

  it("sets A or B in place, and a chip clear leaves the other pick", () => {
    let slots = setCompareSlot(emptyCompareSlots(), "one", "B");
    assert.deepEqual({ a: slots.a, b: slots.b }, { a: null, b: "one" });
    slots = setCompareSlot(slots, "two", "A");
    assert.deepEqual({ a: slots.a, b: slots.b }, { a: "two", b: "one" });
    slots = setCompareSlot(slots, "two", "B");
    assert.deepEqual({ a: slots.a, b: slots.b }, { a: null, b: "two" });
    slots = setCompareSlot(slots, "three", "A");
    slots = clearCompareSlot(slots, "B");
    assert.deepEqual({ a: slots.a, b: slots.b }, { a: "three", b: null });
    slots = setCompareSlot(slots, "four", "A");
    assert.deepEqual({ a: slots.a, b: slots.b }, { a: "four", b: null });
  });
});

describe("Library compare pick chrome", () => {
  it("puts a lettered pick column next to Status, a disabled Compare until two picks, and chips that can clear A or B", () => {
    assert.match(files, /compareSelect=/);
    assert.match(files, /<DrawingCompare/);
    assert.match(files, /setCompareSlot/);
    assert.match(files, /clearCompareSlot/);
    assert.match(files, /toggleComparePick/);
    assert.match(files, /onCompare\(drawing, "with"\)/);
    assert.doesNotMatch(files, /onCompare\(drawing, "a"\)/);
    assert.doesNotMatch(files, /onCompare\(drawing, "b"\)/);
    assert.match(browser, /vault-compare-open/);
    assert.match(browser, /vault-compare-chip-\$\{slot\.toLowerCase\(\)\}/);
    assert.match(browser, /vault-compare-clear-\$\{slot\.toLowerCase\(\)\}/);
    assert.match(browser, /compare-pick-\$\{/);
    assert.match(browser, /Compare pick/);
    assert.match(browser, /GitCompare/);
    assert.match(browser, /slot === "B"/);
    assert.match(browser, /disabled=\{!ready/);
    assert.doesNotMatch(browser, /vault-compare-select-start/);
    assert.doesNotMatch(browser, /vault-compare-select-cancel/);
    assert.doesNotMatch(desk, /<DrawingBrowser/);
  });
});
