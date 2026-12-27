import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { SCREENS, screenForPath } from "./screens.ts";

describe("screen registry", () => {
  it("every screen number and id is unique", () => {
    const nos = SCREENS.map((s) => s.no);
    const ids = SCREENS.map((s) => s.id);
    assert.equal(new Set(nos).size, nos.length, "duplicate screen number");
    assert.equal(new Set(ids).size, ids.length, "duplicate screen id");
  });
  it("no two screens share the same path and query", () => {
    const keys = SCREENS.map((s) => `${s.path}?${s.query ?? ""}`);
    assert.equal(new Set(keys).size, keys.length, "two screens claim the same URL");
  });
  it("resolves the URLs that used to collide or had no number", () => {
    const no = (p: string, q = "") => screenForPath(p, q)?.no;
    assert.equal(no("/field"), 410);
    assert.equal(no("/field", "?tab=jobs"), 411);
    assert.equal(no("/field", "tab=jobs&x=1"), 411);
    assert.equal(no("/apps/spreadsheet"), 710);
    assert.equal(no("/apps/document"), 720);
    assert.equal(no("/apps/doc"), 780);
    assert.equal(no("/time/settings"), 610);
    assert.equal(no("/time"), 600);
    assert.equal(no("/feedback"), 14);
    assert.equal(no("/approvals/settings"), 16);
    assert.equal(no("/approvals/settings", "?tab=estimates"), 16);
    assert.equal(no("/approvals"), 15);
    assert.equal(no("/purchasing"), 176);
    assert.equal(no("/account"), 1000);
    assert.equal(no("/jobs/000001-2026"), 120);
    assert.equal(no("/"), undefined);
    assert.ok(!SCREENS.some((s) => s.path === "/" || s.no === 10));
  });
  it("the removed Jobs folder-group screens are gone", () => {
    assert.ok(!SCREENS.some((s) => s.no === 412 || s.no === 413));
    assert.ok(!SCREENS.some((s) => s.no === 730 || s.no === 740));
  });
});
