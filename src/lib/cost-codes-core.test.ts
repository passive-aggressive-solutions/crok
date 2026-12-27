import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { DEFAULT_COST_CODE, keepCostCode, needsRecode, orderCostCodes, costCodeLabel, isDuplicateCode, normalizeCostCode, normalizeDescription, searchCostCodes } from "./cost-codes-core.ts";

describe("cost codes", () => {
  it("accepts flexible codes and upper-cases them", () => {
    assert.equal(normalizeCostCode(" a "), "A");
    assert.equal(normalizeCostCode("abc"), "ABC");
    assert.equal(normalizeCostCode("1-abc-005"), "1-ABC-005");
    assert.equal(normalizeCostCode("26.01"), "26.01");
  });
  it("rejects bad codes", () => {
    for (const bad of ["", "   ", "-A", "A B", "A_B", "12345678901", "Å"]) assert.throws(() => normalizeCostCode(bad), bad);
  });
  it("is case-insensitive unique per job", () => {
    const list = [{ id: 1, code: "ABC" }, { id: 2, code: "1-ABC-005" }];
    assert.equal(isDuplicateCode(list, "abc"), true);
    assert.equal(isDuplicateCode(list, "abc", 1), false);
    assert.equal(isDuplicateCode(list, "ABD"), false);
  });
  it("searches code and description, prefix first", () => {
    const list = [
      { code: "B-1", description: "Abatement System #1 Control Panel" },
      { code: "AB", description: "Site" },
    ];
    assert.deepEqual(searchCostCodes(list, "ab").map((c) => c.code), ["AB", "B-1"]);
    assert.deepEqual(searchCostCodes(list, "control").map((c) => c.code), ["B-1"]);
    assert.equal(searchCostCodes(list, "").length, 2);
  });
  it("normalizes descriptions and labels", () => {
    assert.equal(normalizeDescription("  Control   panel "), "Control panel");
    assert.throws(() => normalizeDescription("x".repeat(201)));
    assert.equal(costCodeLabel({ code: "A", description: "" }), "A");
    assert.equal(costCodeLabel({ code: "A", description: "Panel" }), "A · Panel");
  });
  it("default code fits the code rule and pins last", () => {
    assert.equal(normalizeCostCode(DEFAULT_COST_CODE), "TBD");
    const list = [
      { id: 1, sortOrder: 1e9, isDefault: true },
      { id: 2, sortOrder: 2, isDefault: false },
      { id: 3, sortOrder: 1, isDefault: false },
    ];
    assert.deepEqual(orderCostCodes(list).map((c) => c.id), [3, 2, 1]);
  });
  it("flags entries on the default code", () => {
    assert.deepEqual(needsRecode([{ id: 1, costCodeIsDefault: true }, { id: 2, costCodeIsDefault: false }, { id: 3 }]).map((r) => r.id), [1]);
  });
  it("keeps a cost code picked before the list finishes loading", () => {
    const base = { current: "42", remembered: "", loadedIds: [] as string[], loading: true };
    assert.equal(keepCostCode({ ...base, jobChanged: false, picked: "" }), "42", "placeholder snap while loading");
    assert.equal(keepCostCode({ ...base, jobChanged: false, picked: "", loading: false, loadedIds: ["7"] }), "42", "list has not caught up");
    assert.equal(keepCostCode({ ...base, jobChanged: false, picked: "7", loading: false, loadedIds: ["7", "42"] }), "7", "a real new pick");
    assert.equal(keepCostCode({ ...base, jobChanged: false, picked: "", loading: false, loadedIds: ["42"] }), "", "cleared on purpose");
    assert.equal(keepCostCode({ ...base, jobChanged: false, picked: null, loading: false, loadedIds: ["42"] }), "42", "same job, list refreshed");
    assert.equal(keepCostCode({ jobChanged: true, current: "42", remembered: "", picked: null, loadedIds: [], loading: true }), "", "new job, nothing remembered");
    assert.equal(keepCostCode({ jobChanged: true, current: "42", remembered: "9", picked: null, loadedIds: [], loading: true }), "9");
  });
});
