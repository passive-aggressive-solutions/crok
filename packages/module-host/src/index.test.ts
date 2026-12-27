import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  canViewModuleTracking,
  createModuleCapabilities,
  createPersonalOwnerCapabilities,
  type ModuleIdentity,
} from "./index.ts";
import {
  canSeeFavorite,
  cleanVisibility,
  filterVisibleFavorites,
  normalizeSharedWith,
  summarizeRatings,
} from "../../globe/src/index.ts";

describe("@crok/module-host capabilities", () => {
  it("defaults every capability to false unless explicitly granted", () => {
    const caps = createModuleCapabilities();
    for (const value of Object.values(caps)) {
      assert.equal(value, false);
    }
  });

  it("builds personal owner capabilities without company work layers", () => {
    const caps = createPersonalOwnerCapabilities();
    assert.equal(caps.view, true);
    assert.equal(caps.addFavorite, true);
    assert.equal(caps.rate, true);
    assert.equal(caps.viewTracking, true);
    assert.equal(caps.seeOffices, false);
    assert.equal(caps.seeJobs, false);
    assert.equal(caps.seeProspects, false);
    assert.equal(caps.moderate, false);

    const noTrack = createPersonalOwnerCapabilities({ tracking: false });
    assert.equal(noTrack.viewTracking, false);
  });

  it("gates live tracking strictly on identity + view + viewTracking", () => {
    const allowed: ModuleIdentity = {
      userId: "u-1",
      displayName: "Owner",
      capabilities: createPersonalOwnerCapabilities({ tracking: true }),
    };
    const denied: ModuleIdentity = {
      userId: "u-2",
      displayName: "Guest",
      capabilities: createPersonalOwnerCapabilities({ tracking: false }),
    };
    assert.equal(canViewModuleTracking(allowed), true);
    assert.equal(canViewModuleTracking(denied), false);
    assert.equal(canViewModuleTracking(null), false);
  });
});

describe("@crok/globe shared favorites helpers", () => {
  it("keeps personal favorites private to creator and explicit share list", () => {
    const list = [
      { id: "c1", createdBy: "u-1", visibility: cleanVisibility("company"), sharedWith: [] },
      { id: "p1", createdBy: "u-1", visibility: cleanVisibility("personal"), sharedWith: normalizeSharedWith(["u-2", "u-1", ""], "u-1") },
      { id: "p2", createdBy: "u-1", visibility: cleanVisibility("personal"), sharedWith: [] },
    ];
    assert.deepEqual(
      filterVisibleFavorites(list, "u-1").map((f) => f.id),
      ["c1", "p1", "p2"],
    );
    assert.deepEqual(
      filterVisibleFavorites(list, "u-2").map((f) => f.id),
      ["c1", "p1"],
    );
    assert.deepEqual(
      filterVisibleFavorites(list, "u-3").map((f) => f.id),
      ["c1"],
    );
    assert.equal(canSeeFavorite("", list[1]!), false);
  });

  it("averages latest rating per user to one decimal", () => {
    const summary = summarizeRatings(
      [
        { userId: "u-1", userName: "A", stars: 3, comment: "", updatedAt: "2026-01-01T00:00:00Z" },
        { userId: "u-1", userName: "A", stars: 5, comment: "", updatedAt: "2026-01-02T00:00:00Z" },
        { userId: "u-2", userName: "B", stars: 4, comment: "", updatedAt: "2026-01-02T00:00:00Z" },
      ],
      "u-1",
    );
    assert.deepEqual(summary, { average: 4.5, count: 2, mine: 5 });
  });
});
