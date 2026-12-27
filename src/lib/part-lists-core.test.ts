import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  PURCHASED_LOCK_ERROR,
  assertLineEditable,
  assertListDeletable,
  canMarkPurchased,
  describeLineChange,
  normalizePartListName,
  partListNameTaken,
  totalsByList,
} from "./part-lists-core.ts";

describe("part list names", () => {
  it("accepts 1 to 10 letters or digits and stores uppercase", () => {
    assert.deepEqual(normalizePartListName("w"), { ok: true, name: "W" });
    assert.deepEqual(normalizePartListName(" widget1 "), { ok: true, name: "WIDGET1" });
    assert.deepEqual(normalizePartListName("ABCDE12345"), { ok: true, name: "ABCDE12345" });
  });
  it("rejects blank, too long, spaces and symbols", () => {
    for (const bad of ["", "   ", "ABCDEF123456", "AB CD", "AB-1", "A_B", "ÄB", "a.b"]) {
      assert.equal(normalizePartListName(bad).ok, false, bad);
    }
  });
  it("is unique per estimate, ignoring case", () => {
    const lists = [{ id: 1, name: "WIDGET" }, { id: 2, name: "FRAME" }];
    assert.match(partListNameTaken("widget", lists) ?? "", /already has a list named WIDGET/);
    assert.equal(partListNameTaken("BRACKET", lists), null);
    assert.equal(partListNameTaken("widget", lists, 1), null, "renaming a list to itself is fine");
    assert.ok(partListNameTaken("frame", lists, 1));
  });
});

describe("purchased lock", () => {
  it("blocks edits and deletes of purchased lines", () => {
    assert.throws(() => assertLineEditable({ purchased: true }), { message: PURCHASED_LOCK_ERROR });
    assert.doesNotThrow(() => assertLineEditable({ purchased: false }));
    assert.doesNotThrow(() => assertLineEditable(undefined));
  });
  it("blocks deleting a list that holds a purchased line", () => {
    assert.throws(() => assertListDeletable([{ purchased: false }, { purchased: true }]));
    assert.doesNotThrow(() => assertListDeletable([{ purchased: false }]));
  });
  it("only owners, admins and developers can mark purchased", () => {
    assert.equal(canMarkPurchased({ role: "estimator", isOwner: false, isDeveloper: false }), false);
    assert.equal(canMarkPurchased({ role: "admin", isOwner: false, isDeveloper: false }), true);
    assert.equal(canMarkPurchased({ role: "viewer", isOwner: true, isDeveloper: false }), true);
  });
});

describe("totals and history", () => {
  it("totals each list as its own category", () => {
    const t = totalsByList(
      [{ id: 1, name: "A" }, { id: 2, name: "B" }],
      [
        { partListId: 1, qty: 2, unitCost: 1.25 },
        { partListId: 1, qty: 1, unitCost: 10 },
        { partListId: null, qty: 5, unitCost: 100 },
      ],
    );
    assert.deepEqual(t, { A: 12.5, B: 0 });
  });
  it("describes only changed fields", () => {
    assert.equal(describeLineChange({ qty: 2, notes: "" }, { qty: 3, notes: "" }), "qty 2 -> 3");
  });
});
