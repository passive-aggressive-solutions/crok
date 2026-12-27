import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { applyOps, blocksToSlots, fillRange, planAddSlot, planFill, planRemoveSlot, planToggleSlot, slotsToBlocks, toggleSlot, type SlotEntry } from "./time-slots.ts";

const h = (hh: number, mm = 0) => hh * 60 + mm;
const E = (id: number, a: number, b: number, key = "j1"): SlotEntry => ({ id, inMin: a, outMin: b, key });

describe("time slots", () => {
  it("fills start through end inclusive, in either order", () => {
    assert.deepEqual(fillRange(h(6), h(6, 45)), [360, 375, 390, 405]);
    assert.deepEqual(fillRange(h(6, 45), h(6)), [360, 375, 390, 405]);
    assert.deepEqual(fillRange(h(6), h(6)), [360]);
  });
  it("turns slots into IN/OUT blocks", () => {
    assert.deepEqual(slotsToBlocks([h(6), h(6, 15), h(7)]), [{ inMin: 360, outMin: 390 }, { inMin: 420, outMin: 435 }]);
    assert.deepEqual(slotsToBlocks([]), []);
    assert.deepEqual(blocksToSlots([{ inMin: 360, outMin: 390 }]), [360, 375]);
  });
  it("toggles one slot", () => {
    assert.deepEqual(toggleSlot([360, 375], 375), [360]);
    assert.deepEqual(toggleSlot([360], 345), [345, 360]);
  });
  it("fills a whole day into one new entry", () => {
    assert.deepEqual(planFill([], h(6), h(15), "j1"), [{ kind: "create", inMin: h(6), outMin: h(15, 15), from: null }]);
  });
  it("skips slots used by other entries when filling", () => {
    const ops = planFill([E(1, h(9), h(10), "other")], h(8), h(11), "j1");
    assert.deepEqual(ops, [
      { kind: "create", inMin: h(8), outMin: h(9), from: null },
      { kind: "create", inMin: h(10), outMin: h(11, 15), from: null },
    ]);
  });
  it("removes a lunch from the middle: 6:00-3:15 minus 12:00-12:45 is two entries", () => {
    let list = [E(1, h(6), h(15, 15))];
    let n = 100;
    for (const m of [h(12), h(12, 15), h(12, 30), h(12, 45)]) {
      list = applyOps(list, planRemoveSlot(list, m), "j1", () => n++);
    }
    assert.deepEqual(list.map((e) => [e.inMin, e.outMin]), [[h(6), h(12)], [h(13), h(15, 15)]]);
    assert.equal(list[0].id, 1);
    assert.equal(list[1].key, "j1");
  });
  it("remove at the edges shrinks, and a single slot deletes", () => {
    assert.deepEqual(planRemoveSlot([E(1, 360, 420)], 360), [{ kind: "update", id: 1, inMin: 375, outMin: 420 }]);
    assert.deepEqual(planRemoveSlot([E(1, 360, 420)], 405), [{ kind: "update", id: 1, inMin: 360, outMin: 405 }]);
    assert.deepEqual(planRemoveSlot([E(1, 360, 375)], 360), [{ kind: "delete", id: 1 }]);
    assert.deepEqual(planRemoveSlot([E(1, 360, 375)], 600), []);
  });
  it("split puts the shrink before the create", () => {
    const ops = planRemoveSlot([E(1, 360, 480)], 420);
    assert.deepEqual(ops, [
      { kind: "update", id: 1, inMin: 360, outMin: 420 },
      { kind: "create", inMin: 435, outMin: 480, from: 1 },
    ]);
  });
  it("adding a slot next to the same job extends it, and bridges two entries", () => {
    assert.deepEqual(planAddSlot([E(1, 360, 420)], 420, "j1"), [{ kind: "update", id: 1, inMin: 360, outMin: 435 }]);
    assert.deepEqual(planAddSlot([E(1, 360, 420)], 345, "j1"), [{ kind: "update", id: 1, inMin: 345, outMin: 420 }]);
    assert.deepEqual(planAddSlot([E(1, 360, 420), E(2, 435, 480)], 420, "j1"), [
      { kind: "delete", id: 2 },
      { kind: "update", id: 1, inMin: 360, outMin: 480 },
    ]);
    assert.deepEqual(planAddSlot([E(1, 360, 420, "other")], 420, "j1"), [{ kind: "create", inMin: 420, outMin: 435, from: null }]);
  });
  it("toggle removes a filled slot and adds an empty one", () => {
    assert.equal(planToggleSlot([E(1, 360, 480)], 400, "j1")[0].kind, "update");
    assert.equal(planToggleSlot([E(1, 360, 480)], 600, "j1")[0].kind, "create");
  });
  it("adding the lunch back re-joins the day", () => {
    let list = [E(1, h(6), h(12)), E(2, h(13), h(15, 15))];
    let n = 100;
    for (const m of [h(12), h(12, 15), h(12, 30), h(12, 45)]) list = applyOps(list, planAddSlot(list, m, "j1"), "j1", () => n++);
    assert.deepEqual(list.map((e) => [e.id, e.inMin, e.outMin]), [[1, h(6), h(15, 15)]]);
  });
});
