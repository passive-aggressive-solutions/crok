import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { APP_MODULES } from "./modules.ts";
import {
  DIAGNOSTICS_PAGE,
  DEPLOYS_PAGE,
  FLYOUT_CLOSE_MS,
  FLYOUT_OPEN_MS,
  chevronOpens,
  flyoutClosed,
  flyoutPanelBox,
  flyoutVisible,
  menuHeightPx,
  nextMenuIndex,
  pointInTriangle,
  pointerInSafeTriangle,
  reduceFlyout,
  withMeOps,
  type FlyoutRect,
  type FlyoutState,
  type Point,
} from "./nav-flyout.ts";
import {
  activeModuleId,
  groupRail,
  headerModules,
  modulePages,
  moduleSelfCurrent,
  pageAllowedFor,
  pageIsCurrent,
  railCandidates,
  railEntries,
  type NavViewer,
} from "./nav-rail.ts";
import { emptyGrants } from "./screens.ts";

const allAccess = Object.fromEntries(APP_MODULES.map((m) => [m.id, "admin"]));

function viewer(patch: Partial<NavViewer> = {}): NavViewer {
  return { isOwner: false, isDeveloper: false, access: {}, canEnterCrokpit: false, ...patch };
}

function at(ms: number, state: FlyoutState, type: "tick"): FlyoutState {
  return reduceFlyout(state, { type, now: ms });
}

describe("safe triangle", () => {
  const origin: Point = { x: 40, y: 100 };
  const panel: FlyoutRect = { left: 190, top: 40, right: 420, bottom: 280 };

  it("covers the diagonal from the row to the panel edge and not the page above it", () => {
    assert.equal(pointerInSafeTriangle({ x: 100, y: 160 }, origin, panel), true);
    assert.equal(pointerInSafeTriangle({ x: 190, y: 40 }, origin, panel), true);
    assert.equal(pointerInSafeTriangle({ x: 190, y: 280 }, origin, panel), true);
    assert.equal(pointerInSafeTriangle({ x: 20, y: 20 }, origin, panel), false);
    assert.equal(pointerInSafeTriangle({ x: 300, y: 10 }, origin, panel), false);
    const [a, b, c] = [
      origin,
      { x: panel.left, y: panel.top },
      { x: panel.left, y: panel.bottom },
    ];
    assert.equal(pointInTriangle(origin, a, b, c), true);
  });
});

describe("hover open and close", () => {
  it("opens after 150ms of hover and not a moment sooner", () => {
    let state = reduceFlyout(flyoutClosed(), { type: "enter", now: 0, coarse: false });
    assert.equal(state.phase, "opening");
    assert.equal(flyoutVisible(state), false);
    state = at(FLYOUT_OPEN_MS - 1, state, "tick");
    assert.equal(state.phase, "opening");
    state = at(FLYOUT_OPEN_MS, state, "tick");
    assert.equal(state.phase, "open");
    assert.equal(flyoutVisible(state), true);
  });

  it("cancels when the pointer leaves before the panel opens", () => {
    const opening = reduceFlyout(flyoutClosed(), { type: "enter", now: 0, coarse: false });
    const left = reduceFlyout(opening, { type: "leave", now: 40, at: { x: 10, y: 10 }, coarse: false });
    assert.equal(left.phase, "closed");
    assert.equal(at(FLYOUT_OPEN_MS, left, "tick").phase, "closed");
  });

  it("stays up through the close grace, and a safe-triangle move holds it", () => {
    const open = reduceFlyout(flyoutClosed(), { type: "open", now: 0 });
    const panel: FlyoutRect = { left: 200, top: 0, right: 400, bottom: 200 };
    const origin = { x: 20, y: 20 };
    let state = reduceFlyout(open, { type: "leave", now: 0, at: origin, coarse: false });
    assert.equal(state.phase, "closing");
    assert.equal(flyoutVisible(state), true);
    state = at(FLYOUT_CLOSE_MS - 1, state, "tick");
    assert.equal(state.phase, "closing");
    state = reduceFlyout(state, { type: "move", now: 200, at: { x: 80, y: 80 }, inside: false, panel });
    assert.equal(state.until, null);
    assert.equal(at(10_000, state, "tick").phase, "closing");
    state = reduceFlyout(state, { type: "move", now: 300, at: { x: 10, y: 400 }, inside: false, panel });
    assert.equal(state.until, 300 + FLYOUT_CLOSE_MS);
    state = at(300 + FLYOUT_CLOSE_MS, state, "tick");
    assert.equal(state.phase, "closed");
  });

  it("ignores hover on a coarse pointer and opens immediately from the chevron", () => {
    const coarse = reduceFlyout(flyoutClosed(), { type: "enter", now: 0, coarse: true });
    assert.equal(coarse.phase, "closed");
    const toggled = reduceFlyout(flyoutClosed(), { type: "toggle", now: 0 });
    assert.equal(toggled.phase, "open");
    assert.equal(reduceFlyout(toggled, { type: "toggle", now: 1 }).phase, "closed");
    assert.equal(reduceFlyout(flyoutClosed(), { type: "open", now: 0 }).phase, "open");
  });
});

describe("panel placement", () => {
  it("keeps a desktop panel beside the rail", () => {
    const box = flyoutPanelBox({
      anchorRight: 184,
      rowTop: 200,
      panelHeight: 240,
      viewportWidth: 1280,
      viewportHeight: 800,
      chevron: { left: 140, top: 200, right: 172, bottom: 232 },
    });
    assert.equal(box.left, 190);
    assert.equal(box.top, 200);
  });

  it("drops a phone panel below the chevron it would cover", () => {
    const chevron = { left: 244, top: 120, right: 284, bottom: 160 };
    const box = flyoutPanelBox({
      anchorRight: 288,
      rowTop: 120,
      panelHeight: 280,
      viewportWidth: 390,
      viewportHeight: 844,
      chevron,
    });
    assert.equal(box.left, 390 - 8 - 224);
    assert.equal(box.top, chevron.bottom + 4);
    const panelBottom = box.top + Math.min(280, box.maxHeight);
    assert.ok(box.top >= chevron.bottom, "panel still covers the arrow");
    assert.ok(panelBottom <= 844 - 8);
  });

  it("lifts the panel above a chevron sitting on the bottom edge", () => {
    const chevron = { left: 244, top: 780, right: 284, bottom: 820 };
    const box = flyoutPanelBox({
      anchorRight: 288,
      rowTop: 780,
      panelHeight: 280,
      viewportWidth: 390,
      viewportHeight: 844,
      chevron,
    });
    assert.ok(box.top + Math.min(280, box.maxHeight) <= chevron.top - 4);
  });
});

describe("keyboard", () => {
  it("opens from the chevron keys and moves inside the menu", () => {
    assert.equal(chevronOpens("ArrowRight"), true);
    assert.equal(chevronOpens("Enter"), true);
    assert.equal(chevronOpens(" "), true);
    assert.equal(chevronOpens("ArrowDown"), false);
    assert.equal(nextMenuIndex(-1, 4, "ArrowDown"), 0);
    assert.equal(nextMenuIndex(0, 4, "ArrowDown"), 1);
    assert.equal(nextMenuIndex(3, 4, "ArrowDown"), 0);
    assert.equal(nextMenuIndex(0, 4, "ArrowUp"), 3);
    assert.equal(nextMenuIndex(2, 4, "Home"), 0);
    assert.equal(nextMenuIndex(2, 4, "End"), 3);
    assert.equal(nextMenuIndex(1, 4, "Escape"), "close");
    assert.equal(nextMenuIndex(1, 4, "ArrowLeft"), "close");
    assert.equal(nextMenuIndex(1, 4, "a"), null);
  });
});

describe("active page and role filter", () => {
  const open = { windowsShown: false, crokpitShut: false };

  it("highlights Diagnostics, not Me, and marks only the current flyout item", () => {
    const mods = headerModules(viewer({ isOwner: true, role: "owner", access: allAccess, canEnterCrokpit: true }));
    assert.equal(activeModuleId("/diagnostics", "", mods), "diagnostics");
    assert.equal(activeModuleId("/diagnostics/deploys", "", mods), "diagnostics");
    assert.equal(moduleSelfCurrent({ to: "/estimates" }, "/estimates", ""), true);
    assert.equal(moduleSelfCurrent({ to: "/estimates" }, "/new", ""), false);
    assert.equal(moduleSelfCurrent({ to: "/approvals", search: { tab: "purchase" } }, "/approvals", "?tab=purchase"), true);
    assert.equal(pageIsCurrent(DIAGNOSTICS_PAGE, "/diagnostics", ""), true);
    assert.equal(pageIsCurrent(DIAGNOSTICS_PAGE, "/diagnostics/deploys", ""), false);
    assert.equal(pageIsCurrent(DEPLOYS_PAGE, "/diagnostics/deploys", ""), true);
  });

  it("hides a sub-page the role turned off, and hides Diagnostics without install access", () => {
    const settings = modulePages("estimate", open).find((page) => page.id === "print-options");
    assert.ok(settings);
    const blocked = pageAllowedFor(settings, {
      isOwner: true,
      isDeveloper: false,
      access: allAccess,
      grants: { screens: { 170: false }, objects: {} },
    });
    assert.equal(blocked, false);
    const allowed = pageAllowedFor(settings, {
      isOwner: false,
      isDeveloper: false,
      access: { estimate: "edit" },
      grants: emptyGrants(),
    });
    assert.equal(allowed, true);
    const developer = pageAllowedFor(DIAGNOSTICS_PAGE, {
      isOwner: false,
      isDeveloper: true,
      role: "developer",
      access: allAccess,
      grants: emptyGrants(),
      installOps: false,
    });
    assert.equal(developer, true);
    const owner = pageAllowedFor(DIAGNOSTICS_PAGE, {
      isOwner: true,
      isDeveloper: false,
      role: "owner",
      access: allAccess,
      grants: emptyGrants(),
      installOps: false,
    });
    assert.equal(owner, true);
    const admin = pageAllowedFor(DIAGNOSTICS_PAGE, {
      isOwner: false,
      isDeveloper: false,
      role: "admin",
      access: allAccess,
      grants: emptyGrants(),
      installOps: true,
    });
    assert.equal(admin, false);
  });

  it("does not put Diagnostics or Deploys back in the Me menu", () => {
    const home = [{ id: "me-home", label: "Home", to: "/me" }, DIAGNOSTICS_PAGE, DEPLOYS_PAGE];
    assert.deepEqual(withMeOps(home, { diagnostics: true, deploys: true }).map((page) => page.id), ["me-home"]);
    assert.deepEqual(withMeOps([{ id: "me-home", label: "Home", to: "/me" }], { diagnostics: false, deploys: false }).map((page) => page.id), [
      "me-home",
    ]);
  });
});

describe("owner menu height", () => {
  it("fits a 1280×800 laptop for a typical owner", () => {
    const owner = headerModules(viewer({ isOwner: true, access: allAccess, canEnterCrokpit: true, installOps: true }));
    const ids = railCandidates(owner).map((mod) => mod.id);
    assert.equal(ids.includes("manufacture"), false);
    assert.equal(ids.includes("diagnostics"), true);
    const groups = groupRail(railEntries(ids, ids, null));
    const height = menuHeightPx(ids.length, groups.length);
    assert.ok(height <= 840, `owner menu is ${height}px`);
    assert.ok(ids.length >= 14, `expected the owner set, saw ${ids.join(",")}`);
  });
});

describe("flyout markup", () => {
  it("keeps the panel, the chevron, and the dividers in the components", () => {
    const ui = readFileSync(join(import.meta.dirname, "..", "components", "nav-flyout.tsx"), "utf8");
    const rail = readFileSync(join(import.meta.dirname, "..", "components", "nav-rail.tsx"), "utf8");
    assert.match(ui, /aria-haspopup="menu"/);
    assert.match(ui, /role="menu"/);
    assert.match(ui, /role="menuitem"/);
    assert.match(ui, /data-testid="nav-flyout-bridge"/);
    assert.match(ui, /data-testid="nav-flyout-title"/);
    assert.match(ui, /pointer-coarse:grid/);
    assert.match(ui, /hover-none:grid/);
    assert.match(ui, /history\.pushState/);
    assert.match(ui, /popstate/);
    assert.doesNotMatch(rail, /group-hover\/rail:flex-row/);
    assert.doesNotMatch(rail, /group-has-\[:focus-visible\]\/rail:flex-row/);
    assert.match(rail, /group-data-\[pinned=true\]\/rail:flex-row/);
    assert.match(rail, /pointer-coarse:w-\[var\(--rail-expanded\)\]/);
    assert.match(rail, /hover-none:w-\[var\(--rail-expanded\)\]/);
    assert.match(rail, /data-testid="nav-divider"/);
    assert.match(rail, /role="group"/);
    assert.match(rail, /aria-label=\{group\.label\}/);
    assert.match(rail, /data-testid="diag-link"/);
    assert.doesNotMatch(rail, /function PageLinks/);
    assert.doesNotMatch(rail, /uppercase tracking-\[0\.16em\]/);
  });
});
