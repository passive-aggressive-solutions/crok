import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ESTIMATE_READ_ONLY_MESSAGE, resolveEstimateScope, type EstimateCaller } from "./estimate-scope-core.ts";

const SHOP_A = "owner-a"; // shop id == the owner's user id
const SHOP_B = "owner-b";
const person = (over: Partial<EstimateCaller>): EstimateCaller => ({
  userId: "emp-1",
  shopId: SHOP_A,
  level: "none",
  isOwner: false,
  isDeveloper: false,
  ...over,
});

describe("estimate visibility by role", () => {
  it("an estimator with edit sees and edits the shop's estimates, not only their own", () => {
    for (const mode of ["view", "edit"] as const) {
      const s = resolveEstimateScope(person({ level: "edit" }), mode);
      assert.equal(s.dataUserId, SHOP_A);
      assert.equal(s.actorUserId, "emp-1");
      assert.equal(s.canEdit, true);
      assert.equal(s.shared, true);
    }
  });

  it("admin access behaves like edit", () => {
    assert.equal(resolveEstimateScope(person({ level: "admin" }), "edit").dataUserId, SHOP_A);
  });

  it("view access sees the shop's estimates read-only and cannot change them", () => {
    const s = resolveEstimateScope(person({ level: "view" }), "view");
    assert.equal(s.dataUserId, SHOP_A);
    assert.equal(s.canEdit, false);
    assert.throws(() => resolveEstimateScope(person({ level: "view" }), "edit"), { message: ESTIMATE_READ_ONLY_MESSAGE });
  });

  it("no estimate access never reaches shop data (only their own rows)", () => {
    for (const mode of ["view", "edit"] as const) {
      assert.equal(resolveEstimateScope(person({ level: "none" }), mode).dataUserId, "emp-1");
    }
  });

  it("owner and developer get the shop's estimates with full edit", () => {
    const owner = resolveEstimateScope(person({ userId: SHOP_A, isOwner: true }), "edit");
    assert.equal(owner.dataUserId, SHOP_A);
    assert.equal(owner.shared, false);
    assert.equal(resolveEstimateScope(person({ isDeveloper: true }), "edit").dataUserId, SHOP_A);
  });
});

describe("estimate shop isolation", () => {
  it("each caller is scoped to their own shop only", () => {
    const a = resolveEstimateScope(person({ userId: "emp-a", shopId: SHOP_A, level: "edit" }), "view");
    const b = resolveEstimateScope(person({ userId: "emp-b", shopId: SHOP_B, level: "edit" }), "view");
    assert.equal(a.dataUserId, SHOP_A);
    assert.equal(b.dataUserId, SHOP_B);
    assert.notEqual(a.dataUserId, b.dataUserId);
  });

  it("a missing shop id falls back to the caller, never to another shop", () => {
    assert.equal(resolveEstimateScope(person({ shopId: "", level: "edit" }), "view").dataUserId, "emp-1");
  });

  it("every job server function is scoped (core Jobs scope); reads use view, writes use edit", () => {
    const src = readFileSync(join(import.meta.dirname, "jobs.ts"), "utf8");
    const fns = [...src.matchAll(/export const (\w+) = createServerFn\(\{ method: "(GET|POST)" \}\)([\s\S]*?)\.handler/g)];
    assert.ok(fns.length >= 16);
    for (const [, name, method, chain] of fns) {
      if (name === "readyLine") continue;
      const want = method === "GET" ? "jobViewMiddleware" : "jobEditMiddleware";
      assert.match(chain, new RegExp(`\\.middleware\\(\\[${want}\\]\\)`), `${name} must use ${want}`);
    }
  });

  it("the shop id is resolved on the server from the caller, never from input", () => {
    for (const f of ["estimate-scope.ts", "job-scope.ts"]) {
      const src = readFileSync(join(import.meta.dirname, f), "utf8");
      assert.match(src, /shopIdFor\(userId\)/);
      assert.doesNotMatch(src, /data\.shopId|input\.shopId/);
    }
  });
});
