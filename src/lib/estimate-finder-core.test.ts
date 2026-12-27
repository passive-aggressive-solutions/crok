import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { estimateFinderInHeader, showsEstimateFinder } from "./estimate-finder-core.ts";

describe("estimate finder", () => {
  it("stays on the lists and leaves one open estimate", () => {
    assert.equal(showsEstimateFinder("/estimates"), true);
    assert.equal(showsEstimateFinder("/estimates/"), true);
    assert.equal(showsEstimateFinder("/jobs"), true);
    assert.equal(showsEstimateFinder("/jobs/"), true);
    assert.equal(showsEstimateFinder("/jobs/000001-2026"), false);
    assert.equal(showsEstimateFinder("/jobs/2026-000001"), false);
    assert.equal(showsEstimateFinder("/print/000001-2026"), false);
    assert.equal(showsEstimateFinder("/new"), false);
    assert.equal(estimateFinderInHeader("/estimates"), false);
    assert.equal(estimateFinderInHeader("/estimates/"), false);
    assert.equal(estimateFinderInHeader("/jobs"), true);
    assert.equal(estimateFinderInHeader("/jobs/000001-2026"), false);
  });

  it("the shell uses that rule", () => {
    const shell = readFileSync(join(import.meta.dirname, "..", "components", "app-shell.tsx"), "utf8");
    assert.match(shell, /showsEstimateFinder\(pathname\)/);
    assert.doesNotMatch(shell, /pathname\.startsWith\("\/estimates"\)/);
  });
});
