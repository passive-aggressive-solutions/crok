import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  UNKNOWN_PERSON,
  UNKNOWN_USER,
  checkedOutByLabel,
  loadShopPersonNames,
  looksLikeUserId,
  modifiedByLabel,
  shopPersonLabel,
} from "./shop-person.ts";

describe("shop person labels", () => {
  it("accepts a real name and rejects a raw user id", () => {
    assert.equal(shopPersonLabel("  Alex Rivera  "), "Alex Rivera");
    assert.equal(shopPersonLabel("e04adb8d-7489-4c1a-9b2e-0123456789ab"), null);
    assert.equal(shopPersonLabel(""), null);
    assert.equal(shopPersonLabel("   "), null);
    assert.equal(looksLikeUserId("e04adb8d-7489-4c1a-9b2e-0123456789ab"), true);
    assert.equal(looksLikeUserId("Alex Rivera"), false);
    const names = new Map([["ada", "Ada Cole"]]);
    assert.equal(checkedOutByLabel(null, names), null);
    assert.equal(checkedOutByLabel("ada", names), "Ada Cole");
    assert.equal(checkedOutByLabel("e04adb8d-7489-4c1a-9b2e-0123456789ab", names), UNKNOWN_PERSON);
    assert.equal(modifiedByLabel("ada", names), "Ada Cole");
    assert.equal(modifiedByLabel("e04adb8d-7489-4c1a-9b2e-0123456789ab", names), UNKNOWN_USER);
    assert.equal(modifiedByLabel(null, names), null);
  });

  it("loads names only for people in this company", async () => {
    const seen: unknown[][] = [];
    const sql = {
      query: async <T>(_text: string, params?: unknown[]) => {
        seen.push(params ?? []);
        return [
          { user_id: "ada", name: "Ada Cole" },
          { user_id: "bea", name: "e04adb8d-7489-4c1a-9b2e-0123456789ab" },
        ] as T[];
      },
    };
    const names = await loadShopPersonNames(sql as never, "shop-a", ["ada", "ada", "bea", "cam", "", null]);
    assert.deepEqual(seen[0], ["shop-a", ["ada", "bea", "cam"]]);
    assert.equal(names.get("ada"), "Ada Cole");
    assert.equal(names.has("bea"), false);
    assert.equal((await loadShopPersonNames(sql as never, "shop-a", [null, ""])).size, 0);
    assert.equal(seen.length, 1);
  });
});
