import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { APP_MODULES, canSeeModule, headerTabOpen, withStatus, type ModuleStatus } from "./modules.ts";
import { emptyGrants } from "./screens.ts";
import {
  MODULE_TILE,
  NAV_RAIL_GROUPS,
  activeModuleId,
  chooseMenuPinSource,
  choosePinSource,
  displayModuleName,
  groupRail,
  headerModules,
  initialsFromName,
  modulePages,
  pageIsCurrent,
  NAV_MENU_PIN_STORAGE_KEY,
  NAV_RAIL_COLLAPSED_PX,
  NAV_RAIL_EXPANDED_PX,
  navRailOffsetPx,
  parseMenuPinPayload,
  parsePinList,
  parsePinPayload,
  railCandidates,
  railEntries,
  readMenuPinJson,
  resolveMenuPin,
  resolvePins,
  sanitizePins,
  shellTools,
  showsBetaBadge,
  showsStatusDot,
  tileColor,
  togglePin,
  type NavViewer,
} from "./nav-rail.ts";

const allAccess = Object.fromEntries(APP_MODULES.map((m) => [m.id, "admin"]));

function viewer(patch: Partial<NavViewer> = {}): NavViewer {
  return {
    isOwner: false,
    isDeveloper: false,
    access: {},
    canEnterCrokpit: false,
    ...patch,
  };
}

/** The filter the old header used, copied here so the rail cannot drift from it. */
function oldHeaderIds(v: NavViewer): string[] {
  return withStatus(APP_MODULES, v.moduleStatus)
    .filter((mod) =>
      canSeeModule(mod, {
        isOwner: v.isOwner,
        isDeveloper: v.isDeveloper,
        access: v.access,
        moduleStatus: v.moduleStatus,
        canEnterCrokpit: v.canEnterCrokpit === true,
        installOps: v.installOps === true,
      }),
    )
    .map((m) => m.id);
}

const owner = viewer({ isOwner: true, access: allAccess, canEnterCrokpit: true });
const developer = viewer({ isDeveloper: true, access: allAccess, canEnterCrokpit: true });
const estimator = viewer({
  access: {
    estimate: "edit",
    job: "view",
    time: "edit",
    report: "view",
    material: "view",
    chat: "edit",
  },
});

describe("header visibility parity", () => {
  const cases: [string, NavViewer][] = [
    ["owner", owner],
    ["developer", developer],
    ["estimator", estimator],
    ["empty role", viewer()],
    ["chat closed by the company", viewer({ access: { chat: "edit", apps: "edit" }, moduleStatus: { chat: "hidden" } })],
    ["apps hidden", viewer({ access: { apps: "admin" }, moduleStatus: { apps: "hidden" } })],
    ["report hidden", viewer({ access: { report: "view" }, moduleStatus: { report: "hidden" } })],
    ["recruit hidden", viewer({ access: { recruit: "edit" }, moduleStatus: { recruit: "hidden" } })],
    ["mail none", viewer({ access: { mail: "none", chat: "edit" } })],
  ];

  for (const [name, v] of cases) {
    it(`matches the old header for ${name}`, () => {
      const mods = headerModules(v);
      assert.deepEqual(mods.map((m) => m.id), oldHeaderIds(v), name);
      for (const mod of mods) {
        assert.equal(mod.open, headerTabOpen(mod), mod.id);
      }
    });
  }

  it("keeps Chat a link when the company status is closed", () => {
    for (const closed of ["hidden", "planned", "in_progress"] as const) {
      const mods = headerModules(viewer({ access: { chat: "edit" }, moduleStatus: { chat: closed } }));
      const chat = mods.find((m) => m.id === "chat");
      assert.ok(chat, closed);
      assert.equal(chat.open, true, closed);
      assert.equal(chat.status, "live", closed);
    }
  });

  it("shows a closed Apps mark when that role has Apps, and Manufacture only to a developer", () => {
    assert.equal(headerModules(viewer({ moduleStatus: { apps: "hidden" } })).some((m) => m.id === "apps"), false);
    const apps = headerModules(viewer({ access: { apps: "admin" }, moduleStatus: { apps: "hidden" } })).find((m) => m.id === "apps");
    assert.ok(apps);
    assert.equal(apps.open, false);
    assert.equal(headerModules(viewer({ isOwner: true, access: {}, moduleStatus: { apps: "hidden" } })).some((m) => m.id === "apps"), false);
    assert.equal(headerModules(estimator).some((m) => m.id === "manufacture"), false);
    assert.equal(headerModules(owner).some((m) => m.id === "manufacture"), false);
    const made = headerModules(developer).find((m) => m.id === "manufacture");
    assert.ok(made);
    assert.equal(made.open, false);
    assert.equal(showsStatusDot(made.status), true);
  });

  it("shows Me to everyone, Chat and Apps only with a grant, and every module to the owner", () => {
    const mods = headerModules(viewer());
    assert.ok(mods.some((m) => m.id === "me"));
    assert.equal(mods.some((m) => m.id === "chat"), false);
    assert.equal(mods.some((m) => m.id === "apps"), false);
    const granted = headerModules(viewer({ access: { chat: "view", apps: "edit" } }));
    assert.ok(granted.some((m) => m.id === "chat"));
    assert.ok(granted.some((m) => m.id === "apps"));
    const ownerMods = headerModules(viewer({ isOwner: true, access: {} }));
    for (const id of ["me", "chat", "apps", "estimate", "storage"]) assert.ok(ownerMods.some((m) => m.id === id), id);
    assert.equal(ownerMods.some((m) => m.id === "crok"), false);
    assert.equal(mods.some((m) => m.id === "crok"), false);
    assert.equal(headerModules(owner).find((m) => m.id === "crok")!.locked, false);
    assert.equal(headerModules(viewer({ canEnterCrokpit: true })).some((m) => m.id === "crok"), true);
  });

  it("does not put Windows on the module rail, and puts Diagnostics on it for a developer", () => {
    const ids = headerModules(developer).map((m) => m.id);
    assert.ok(!ids.includes("windows"));
    assert.ok(ids.includes("diagnostics"));
    assert.ok(!headerModules(viewer()).some((m) => m.id === "diagnostics"));
    assert.ok(headerModules(viewer({ isOwner: true, role: "owner" })).some((m) => m.id === "diagnostics"));
    assert.ok(!headerModules(viewer({ role: "admin" })).some((m) => m.id === "diagnostics"));
    assert.ok(headerModules(viewer({ role: "it_admin" })).some((m) => m.id === "diagnostics"));
  });
});

describe("pins", () => {
  const visible = railCandidates(headerModules(owner)).map((m) => m.id);

  it("defaults to every module this person can see, except Me", () => {
    assert.deepEqual(resolvePins(null, visible), visible);
    assert.ok(!visible.includes("me"));
    assert.deepEqual(resolvePins(undefined, visible), visible);
  });

  it("keeps an explicit empty list empty", () => {
    assert.deepEqual(resolvePins([], visible), []);
  });

  it("drops modules they cannot see, unknown ids, and Me, and keeps header order", () => {
    const stored = ["boss", "nope", "estimate", "estimate", "me", "chat", "report"];
    const got = resolvePins(stored, visible);
    assert.deepEqual(got, visible.filter((id) => ["crok", "estimate", "chat", "report"].includes(id)));
    assert.ok(got.indexOf("estimate") < got.indexOf("chat"));
  });

  it("unpins and pins without leaving Me on the rail", () => {
    const pinned = togglePin(visible, "chat", visible);
    assert.ok(!pinned.includes("chat"));
    assert.deepEqual(togglePin(pinned, "chat", visible), visible);
    assert.deepEqual(togglePin(visible, "me", visible), visible);
  });

  it("shows an unpinned module only while it is the one open", () => {
    const pinned = togglePin(visible, "mail", visible);
    const open = railEntries(pinned, visible, "mail");
    const mail = open.find((e) => e.id === "mail");
    assert.ok(mail);
    assert.equal(mail.temporary, true);
    assert.equal(railEntries(pinned, visible, "estimate").some((e) => e.id === "mail"), false);
    assert.equal(railEntries(pinned, visible, "mail").filter((e) => e.id === "mail").length, 1);
  });

  it("groups the rail as Work, Money, Talk, Apps, Tools and files a stranger under More", () => {
    const entries = railEntries(visible, visible, null);
    const groups = groupRail(entries);
    assert.deepEqual(
      groups.map((g) => g.label),
      ["Work", "Money", "Talk", "Apps", "Tools"],
    );
    assert.deepEqual(
      groups.find((g) => g.id === "work")!.items.map((i) => i.id).slice(0, 3),
      ["estimate", "job", "time"],
    );
    assert.deepEqual(
      groups.find((g) => g.id === "money")!.items.map((i) => i.id),
      ["account", "expense", "material", "report"],
    );
    assert.deepEqual(groups.find((g) => g.id === "talk")!.items.map((i) => i.id).slice(0, 2), ["chat", "mail"]);
    assert.deepEqual(
      groups.find((g) => g.id === "tools")!.items.map((i) => i.id),
      ["storage", "diagnostics", "crok"],
    );
    assert.deepEqual(
      groups.find((g) => g.id === "apps")!.items.map((i) => i.id),
      ["apps"],
    );
    assert.equal(groupRail([{ id: "future" }])[0].label, "More");
    assert.deepEqual(
      NAV_RAIL_GROUPS.map((g) => g.label),
      ["Work", "Money", "Talk", "Tools"],
    );
  });

  it("parses a stored list and rejects junk", () => {
    assert.equal(parsePinList(null), null);
    assert.deepEqual(sanitizePins(parsePinList(["estimate", "boss", "estimate"])!), ["estimate", "crok"]);
    assert.deepEqual(parsePinPayload({ ids: ["chat", "me", "zzzz"] }), ["chat"]);
    assert.throws(() => parsePinList({ ids: [] }), /list/);
    assert.throws(() => parsePinList(["HAS SPACE"]), /Unknown/);
    assert.throws(() => parsePinPayload({ ids: ["not a pin"] }), /Unknown/);
    assert.throws(() => parsePinPayload(null), /list/);
  });

  it("stores the pin list on user_prefs", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    const mig = readFileSync(join(import.meta.dirname, "..", "..", "migrations", "0080_nav_pins.sql"), "utf8");
    await db.exec(mig);
    await db.exec(mig);
    await db.query(`insert into user_prefs (user_id, temp_unit) values ('ada', 'C')`);
    await db.query(`update user_prefs set pinned_modules = $1 where user_id = 'ada'`, [JSON.stringify(["estimate", "chat"])]);
    const row = (
      await db.query<{ temp_unit: string; pinned_modules: string }>(
        `select temp_unit, pinned_modules from user_prefs where user_id = 'ada'`,
      )
    ).rows[0];
    assert.equal(row.temp_unit, "C");
    assert.deepEqual(JSON.parse(row.pinned_modules), ["estimate", "chat"]);
  });

  it("stores whether the menu stays open on the same prefs row", async () => {
    assert.equal(NAV_MENU_PIN_STORAGE_KEY, "crok.nav-menu-pin.v1");
    assert.equal(readMenuPinJson(null), null);
    assert.equal(readMenuPinJson("1"), true);
    assert.equal(readMenuPinJson("0"), false);
    assert.equal(readMenuPinJson("true"), true);
    assert.equal(readMenuPinJson("nope"), null);
    assert.equal(resolveMenuPin(null), false);
    assert.equal(resolveMenuPin(false), false);
    assert.equal(resolveMenuPin(true), true);
    assert.equal(chooseMenuPinSource({ pinned: true, saved: true }, false), true);
    assert.equal(chooseMenuPinSource({ pinned: false, saved: true }, true), false);
    assert.equal(chooseMenuPinSource({ pinned: null, saved: false }, true), true);
    assert.equal(chooseMenuPinSource(null, null), null);
    assert.equal(parseMenuPinPayload({ pinned: false }), false);
    assert.throws(() => parseMenuPinPayload({ pinned: "yes" }), /true or false/);
    assert.throws(() => parseMenuPinPayload(null), /true or false/);

    const collapsedCut = 1 - NAV_RAIL_COLLAPSED_PX / 64;
    const expandedCut = 1 - NAV_RAIL_EXPANDED_PX / 220;
    assert.ok(collapsedCut >= 0.15 && collapsedCut <= 0.2, `collapsed ${collapsedCut}`);
    assert.ok(expandedCut >= 0.15 && expandedCut <= 0.2, `expanded ${expandedCut}`);

    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    await db.exec(readFileSync(join(import.meta.dirname, "..", "..", "migrations", "0080_nav_pins.sql"), "utf8"));
    const mig = readFileSync(join(import.meta.dirname, "..", "..", "migrations", "0092_nav_menu_pin.sql"), "utf8");
    await db.exec(mig);
    await db.exec(mig);
    await db.query(`insert into user_prefs (user_id, temp_unit, pinned_modules) values ('ada', 'C', $1)`, [
      JSON.stringify(["estimate"]),
    ]);
    await db.query(`update user_prefs set menu_pinned = true where user_id = 'ada'`);
    const row = (
      await db.query<{ temp_unit: string; pinned_modules: string; menu_pinned: boolean }>(
        `select temp_unit, pinned_modules, menu_pinned from user_prefs where user_id = 'ada'`,
      )
    ).rows[0];
    assert.equal(row.temp_unit, "C");
    assert.deepEqual(JSON.parse(row.pinned_modules), ["estimate"]);
    assert.equal(row.menu_pinned, true);
  });

  it("lets a saved server row beat this browser, and uses the browser until then", () => {
    assert.deepEqual(choosePinSource({ ids: ["chat"], saved: true }, ["estimate"]), ["chat"]);
    assert.deepEqual(choosePinSource({ ids: [], saved: true }, ["estimate"]), []);
    assert.deepEqual(choosePinSource({ ids: null, saved: false }, ["estimate"]), ["estimate"]);
    assert.equal(choosePinSource(null, null), null);
    assert.equal(choosePinSource(undefined, null), null);
  });
});

describe("active module and tools", () => {
  const mods = headerModules(owner);

  it("follows Mail and Purchasing onto the page they open", () => {
    assert.equal(activeModuleId("/me/inbox", "", mods), "mail");
    assert.equal(activeModuleId("/purchasing", "", mods), "material");
    assert.equal(activeModuleId("/approvals", "?tab=purchase", mods), "me");
    assert.equal(activeModuleId("/approvals", "", mods), "me");
    assert.equal(activeModuleId("/estimates", "", mods), "estimate");
    assert.equal(activeModuleId("/chat/room", "", mods), "chat");
    assert.equal(activeModuleId("/", "", mods), null);
    assert.equal(activeModuleId("/settings", "", mods), null);
    assert.equal(activeModuleId("/diagnostics", "", mods), "diagnostics");
    assert.equal(activeModuleId("/diagnostics/deploys", "", mods), "diagnostics");
  });

  it("does not mark Mail current when this person cannot see Mail", () => {
    const mods = headerModules(estimator);
    assert.equal(mods.some((m) => m.id === "mail"), false);
    assert.equal(activeModuleId("/me/inbox", "", mods), "me");
  });

  it("keeps Windows off the pages unless it is allowed, and leaves the org chart when CROKPIT is shut", () => {
    assert.ok(shellTools("apps", { windowsShown: true, crokpitShut: false }).some((t) => t.id === "apps-windows"));
    assert.ok(!shellTools("apps", { windowsShown: false, crokpitShut: false }).some((t) => t.id === "apps-windows"));
    assert.deepEqual(
      shellTools("crok", { windowsShown: true, crokpitShut: true }).map((tool) => tool.id),
      ["desk-org"],
    );
    assert.ok(shellTools("estimate", { windowsShown: false, crokpitShut: true }).some((t) => t.id === "new"));
    assert.ok(modulePages("estimate", { windowsShown: false, crokpitShut: true }).some((p) => p.id === "new"));
  });
});

describe("module pages replace the old text tabs", () => {
  const open = { windowsShown: false, crokpitShut: false };

  it("lists every former tab, with the desk query split off the path", () => {
    const estimate = modulePages("estimate", open).map((p) => p.id);
    assert.deepEqual(estimate, ["new", "material-editor", "terms", "scorecards", "lists", "print-options"]);
    const people = modulePages("crok", open).find((p) => p.id === "desk-people");
    assert.equal(people?.to, "/desk");
    assert.equal(people?.search, undefined);
    const org = modulePages("crok", open).find((p) => p.id === "desk-org");
    assert.equal(org?.to, "/desk");
    assert.deepEqual(org?.search, { section: "org" });
    assert.equal(modulePages("crok", open).some((p) => p.id === "desk-employees"), false);
    assert.deepEqual(modulePages("mail", open), []);
    assert.deepEqual(
      modulePages("crok", { windowsShown: true, crokpitShut: true }).map((page) => page.id),
      ["desk-org"],
    );
  });

  it("marks the open page without treating a home link as every child", () => {
    const home = { id: "me-home", to: "/me" };
    const files = { id: "me-files", to: "/me/files" };
    assert.equal(pageIsCurrent(home, "/me", ""), true);
    assert.equal(pageIsCurrent(home, "/me/files", ""), false);
    assert.equal(pageIsCurrent(files, "/me/files", ""), true);
    const hr = { id: "desk-employees", to: "/desk", search: { pane: "employees" } };
    const people = { id: "desk-people", to: "/desk" };
    assert.equal(pageIsCurrent(hr, "/desk", "?pane=employees"), true);
    assert.equal(pageIsCurrent(people, "/desk", "?pane=employees"), false);
    assert.equal(pageIsCurrent(people, "/desk", ""), true);
    const org = { id: "desk-org", to: "/desk", search: { section: "org" } };
    assert.equal(pageIsCurrent(org, "/desk", "?section=org"), true);
    assert.equal(pageIsCurrent(org, "/desk", ""), false);
    assert.equal(pageIsCurrent(people, "/desk", "?section=org"), false);
    assert.equal(pageIsCurrent(people, "/desk", "?section=record"), true);
    const grants = emptyGrants();
    grants.screens[100] = true;
    const fromGrant = headerModules(viewer({ access: { estimate: "none" }, grants }));
    assert.ok(fromGrant.some((m) => m.id === "estimate"));
    assert.equal(fromGrant.some((m) => m.id === "job"), false);
  });

  it("the shell no longer draws a top tab bar, and a Beta label cannot widen the menu", () => {
    const ui = readFileSync(join(import.meta.dirname, "..", "components", "nav-rail.tsx"), "utf8");
    const shell = readFileSync(join(import.meta.dirname, "..", "components", "app-shell.tsx"), "utf8");
    assert.doesNotMatch(shell, /data-testid="tool-strip"/);
    assert.doesNotMatch(shell, /toolBarClass/);
    assert.match(ui, /data-testid="mobile-nav"/);
    assert.match(ui, /size-11 shrink-0/);
    assert.match(ui, /overflow-x-hidden/);
    assert.match(ui, /nav-beta-/);
    assert.match(ui, /pointer-events-none absolute/);
    assert.doesNotMatch(ui, /shrink-0 rounded-full bg-black\/25/);
  });
});

describe("chrome copy", () => {
  it("uses a corner dot for beta and planned, and a Beta badge only for beta", () => {
    for (const status of ["beta", "planned", "in_progress"] as ModuleStatus[]) assert.equal(showsStatusDot(status), true);
    for (const status of ["live", "hidden"] as ModuleStatus[]) assert.equal(showsStatusDot(status), false);
    assert.equal(showsBetaBadge("beta"), true);
    assert.equal(showsBetaBadge("planned"), false);
  });

  it("names modules in title case and never with the old product word", () => {
    for (const mod of APP_MODULES) {
      const name = displayModuleName(mod);
      assert.ok(!/boss/i.test(name), name);
      assert.ok(MODULE_TILE[mod.id], `${mod.id} needs a tile`);
      assert.equal(tileColor(mod.id), MODULE_TILE[mod.id]);
    }
    assert.equal(displayModuleName(APP_MODULES.find((m) => m.id === "crok")!), "CROKPIT");
    assert.equal(displayModuleName(APP_MODULES.find((m) => m.id === "storage")!), "Sandbox");
    assert.equal(displayModuleName(APP_MODULES.find((m) => m.id === "account")!), "Account");
    assert.equal(initialsFromName("Doug"), "D");
    assert.equal(initialsFromName("Doug Smith"), "DS");
    assert.equal(initialsFromName(""), "");
  });

  it("the rail component has no inline beta label and no old product name", () => {
    const ui = readFileSync(join(import.meta.dirname, "..", "components", "nav-rail.tsx"), "utf8");
    const shell = readFileSync(join(import.meta.dirname, "..", "components", "app-shell.tsx"), "utf8");
    assert.match(ui, /data-nav-closed/);
    assert.match(ui, /aria-current/);
    assert.doesNotMatch(ui, /BOSS|boss/);
    assert.doesNotMatch(shell, /normal-case text-muted">beta/);
    assert.doesNotMatch(shell, /BOSS/);
  });

  it("narrows the desktop rail and pins it open without a phone control", () => {
    const ui = readFileSync(join(import.meta.dirname, "..", "components", "nav-rail.tsx"), "utf8");
    assert.match(ui, /Pin menu open/);
    assert.match(ui, /Unpin menu/);
    assert.match(ui, /data-testid="nav-menu-pin"/);
    assert.match(ui, /aria-pressed=\{menuPinned\}/);
    assert.match(ui, /data-pinned=/);
    assert.match(ui, /NAV_RAIL_COLLAPSED_PX/);
    assert.match(ui, /NAV_RAIL_EXPANDED_PX/);
    assert.doesNotMatch(ui, /\bw-16\b/);
    assert.doesNotMatch(ui, /w-\[220px\]/);
    const mobile = ui.slice(ui.indexOf("export function MobileNavBar"), ui.indexOf("export function NavDrawer"));
    assert.equal(mobile.includes("nav-menu-pin"), false);
    assert.match(ui, /pointer-events-none absolute/);
  });

  it("adds and removes rail modules only from the module grid", () => {
    const ui = readFileSync(join(import.meta.dirname, "..", "components", "nav-rail.tsx"), "utf8");
    const help = readFileSync(join(import.meta.dirname, "help", "screen-help.ts"), "utf8");
    const rail = ui.slice(ui.indexOf("function RailGroups"), ui.indexOf("function MeButton"));
    const desktop = ui.slice(ui.indexOf("export function NavRail"), ui.indexOf("export function MobileNavBar"));
    const drawer = ui.slice(ui.indexOf("export function NavDrawer"), ui.indexOf("function GridTile"));
    const grid = ui.slice(ui.indexOf("function GridTile"), ui.indexOf("export function navShellClass"));
    assert.ok(rail.length > 0 && desktop.length > 0 && drawer.length > 0 && grid.length > 0);
    for (const chunk of [rail, desktop, drawer]) {
      assert.doesNotMatch(chunk, /Unpin \$\{/);
      assert.doesNotMatch(chunk, /grid-pin-/);
      assert.doesNotMatch(chunk, /onTogglePin/);
    }
    assert.match(grid, /data-testid=\{`grid-pin-\$\{mod\.id\}`\}/);
    assert.match(grid, /aria-pressed=\{pinned\}/);
    assert.match(grid, /Unpin \$\{name\}/);
    assert.match(grid, /Pin \$\{name\}/);
    assert.match(grid, /<SaveStatus status=\{pinStatus\}/);
    assert.match(desktop, /data-testid="nav-menu-pin"/);
    assert.match(desktop, /Unpin menu/);
    assert.match(ui, /NAV_RAIL_EXPANDED_PX/);
    assert.match(ui, /nav-beta-/);
    assert.doesNotMatch(help, /x on a name unpins/);
    assert.match(help, /Pin or unpin a module from that grid/);
  });

  it("reserves one rail width and lets hover overlay without moving the page", () => {
    assert.equal(navRailOffsetPx(false, false), 0);
    assert.equal(navRailOffsetPx(false, true), 0);
    assert.equal(navRailOffsetPx(true, false), NAV_RAIL_COLLAPSED_PX);
    assert.equal(navRailOffsetPx(true, true), NAV_RAIL_EXPANDED_PX);

    const ui = readFileSync(join(import.meta.dirname, "..", "components", "nav-rail.tsx"), "utf8");
    const shell = readFileSync(join(import.meta.dirname, "..", "components", "app-shell.tsx"), "utf8");
    const keep = readFileSync(join(import.meta.dirname, "..", "components", "office-keep.tsx"), "utf8");
    const css = readFileSync(join(import.meta.dirname, "..", "styles.css"), "utf8");
    const desktop = ui.slice(ui.indexOf("export function NavRail"), ui.indexOf("export function MobileNavBar"));
    const drawer = ui.slice(ui.indexOf("export function NavDrawer"), ui.indexOf("function GridTile"));

    assert.match(shell, /document\.documentElement/);
    assert.match(shell, /setProperty\("--nav-rail-offset"/);
    assert.match(shell, /navRailOffsetPx\(mq\.matches, menuPin\.pinned\)/);
    assert.match(shell, /gridTemplateColumns: "var\(--nav-rail-offset, 0px\) minmax\(0, 1fr\)"/);
    const effect = shell.slice(shell.indexOf("useLayoutEffect"), shell.indexOf("const shellStyle"));
    assert.doesNotMatch(effect, /hover|focus/);
    assert.match(ui, /w-full/);
    assert.match(ui, /group-hover\/rail:w-\[var\(--rail-expanded\)\]/);
    assert.match(ui, /group-has-\[:focus-visible\]\/rail:w-\[var\(--rail-expanded\)\]/);
    assert.match(ui, /pointer-coarse:w-\[var\(--rail-expanded\)\]/);
    assert.match(ui, /hover-none:w-\[var\(--rail-expanded\)\]/);
    assert.doesNotMatch(ui, /group-data-\[pinned=true\]\/rail:w-\[var\(--rail-expanded\)\]/);
    assert.doesNotMatch(ui, /group-hover\/rail:flex-row/);
    assert.match(ui, /group-data-\[pinned=true\]\/rail:flex-row/);
    assert.match(desktop, /data-testid="nav-menu-pin"/);
    assert.doesNotMatch(desktop, /Close menu/);
    assert.match(drawer, /Close menu/);
    assert.match(drawer, /w-\[min\(100%,18rem\)\]/);
    assert.match(drawer, /md:hidden/);
    assert.match(keep, /data-testid="office-keep"/);
    assert.match(keep, /left: "var\(--nav-rail-offset, 0px\)"/);
    assert.match(keep, /right-0 bottom-0/);
    assert.match(keep, /overflow-hidden/);
    assert.doesNotMatch(keep, /inset-x-0/);
    assert.match(css, /html \{\s*--nav-rail-offset: 0px;/);
    assert.match(css, /@media \(min-width: 768px\) \{\s*html \{\s*--nav-rail-offset: 52px;/);
    assert.match(css, /\.crok-corner[\s\S]*--nav-rail-offset/);
    assert.match(css, /\.crok-bubble-corner[\s\S]*--nav-rail-offset/);
    assert.equal(NAV_RAIL_COLLAPSED_PX, 52);
    assert.equal(NAV_RAIL_EXPANDED_PX, 184);
  });

  it("collapses the unpinned rail when the pointer leaves, without waiting for the pin button to blur", () => {
    const ui = readFileSync(join(import.meta.dirname, "..", "components", "nav-rail.tsx"), "utf8");
    const session = readFileSync(join(import.meta.dirname, "..", "components", "shop-session.tsx"), "utf8");
    assert.doesNotMatch(ui, /group-focus-within\/rail/);
    assert.doesNotMatch(session, /group-focus-within\/rail/);
    assert.match(ui, /group-has-\[:focus-visible\]\/rail/);
    assert.match(session, /group-has-\[:focus-visible\]\/rail/);
    assert.match(ui, /onPointerLeave/);
    assert.match(ui, /active\.blur\(\)/);
  });
});
