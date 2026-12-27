import assert from "node:assert/strict";
import test from "node:test";
import { APP_MODULES, moduleTitle } from "./modules.ts";
import { MINT_MENU_GROUPS, mintCatalog, normalizeMenuPath } from "./nav-menu.ts";
import {
  groupRail,
  railCandidates,
  railEntries,
  sidebarMenuGroups,
  type HeaderModule,
  type NavPage,
} from "./nav-rail.ts";
import { mintFlyoutBox, mintSidebarRows, mintSidebarSearch, mintSidebarVisibleRows } from "./mint-sidebar-menu.ts";

function header(mods: readonly (typeof APP_MODULES)[number][], lockedCrok = false): HeaderModule[] {
  return mods.map((mod) => ({ ...mod, open: true, locked: mod.id === "crok" && lockedCrok }));
}

const PAGES: Record<string, NavPage[]> = {
  estimate: [
    { id: "new", label: "New estimate", to: "/new" },
    { id: "material-editor", label: "Material", to: "/material" },
    { id: "terms", label: "T&C editor", to: "/terms" },
  ],
  job: [{ id: "field-all", label: "All Jobs", to: "/field", search: { tab: "jobs" } }],
  me: [{ id: "me-inbox", label: "Inbox", to: "/me/inbox" }],
};

test("Applications is one Mint row, after the Apps divider, and its flyout lists the apps with their click flags", () => {
  const apps: NavPage[] = [
    { id: "apps-windows", label: "Windows", to: "/apps/windows" },
    { id: "apps-spreadsheet", label: "Spreadsheet", to: "/apps/spreadsheet" },
    { id: "apps-pdf", label: "PDF", to: "/apps/pdf" },
  ];
  const mods = header(APP_MODULES);
  const pins = APP_MODULES.map((m) => m.id);
  const rows = mintSidebarRows({ modules: mods, pins, activeId: null, pagesByModule: { ...PAGES, apps } });
  const ids = rows.map((r) => r.moduleId);
  assert.ok(!ids.some((id) => id.startsWith("apps-")));
  const at = ids.indexOf("apps");
  assert.equal(rows[at].label, "Applications");
  assert.equal(rows[at].dividerBefore, true);
  assert.deepEqual(rows[at].pages.map((p) => p.id), ["apps-spreadsheet", "apps-pdf", "apps-windows"]);
  assert.deepEqual(rows[at].pages[0].search, { new: "1" });
  assert.deepEqual(rows[at].pages[1].search, { open: "1" });
  const found = mintSidebarSearch(rows, "windows").map((r) => r.searchLabel);
  assert.ok(found.includes("Applications > Windows"), found.join(", "));
  const classic = sidebarMenuGroups(mods, pins, null, apps).groups.flatMap((g) => g.items.map((i) => i.id));
  assert.deepEqual(rows.filter((r) => r.moduleId !== "me").map((r) => r.moduleId), classic);
});

test("the Mint menu lists the Classic sidebar's modules, in its order, with its dividers", () => {
  for (const pins of [APP_MODULES.map((m) => m.id), ["estimate", "chat", "apps"], []]) {
    for (const activeId of [null, "job", "crm"]) {
      const mods = header(APP_MODULES);
      const rows = mintSidebarRows({ modules: mods, pins, activeId, pagesByModule: PAGES });
      // What RailGroups draws: sidebarMenuGroups (groupRail over railEntries, with Apps split into its apps).
      const classic = sidebarMenuGroups(mods, pins, activeId, PAGES.apps ?? []).groups;
      const classicIds = classic.flatMap((group) => group.items.map((item) => item.id));
      const classicDividers = classic.slice(1).map((group) => group.items[0]?.id);
      const mintIds = rows.filter((row) => row.moduleId !== "me").map((row) => row.moduleId);
      const mintDividers = rows.filter((row) => row.dividerBefore && row.moduleId !== "me").map((row) => row.moduleId);
      assert.deepEqual(mintIds, classicIds);
      assert.deepEqual(mintDividers, classicDividers);
      // Without any app this person may open, Apps leaves the menu (no empty launcher row).
      const plain = groupRail(railEntries(pins, railCandidates(mods).map((m) => m.id), activeId));
      assert.deepEqual(
        plain.flatMap((g) => g.items.map((i) => i.id)).filter((id) => id !== "apps"),
        classic.flatMap((g) => g.items.map((i) => i.id)),
      );
      // Me sits under the list in Classic, so it is last in Mint, after a divider.
      const me = mods.some((m) => m.id === "me");
      if (me) {
        assert.equal(rows.at(-1)?.moduleId, "me");
        assert.equal(rows.at(-1)?.dividerBefore, rows.length > 1);
      }
    }
  }
});

test("the Mint menu uses the Classic sub-pages and labels (CROKPIT, Purchasing)", () => {
  const rows = mintSidebarRows({ modules: header(APP_MODULES), pins: APP_MODULES.map((m) => m.id), activeId: null, pagesByModule: PAGES });
  const estimate = rows.find((row) => row.moduleId === "estimate");
  assert.deepEqual(estimate?.pages.map((page) => page.label), ["New estimate", "Material", "T&C editor"]);
  assert.equal(rows.find((row) => row.moduleId === "crok")?.label, "CROKPIT");
  assert.equal(rows.find((row) => row.moduleId === "material")?.label, "Purchasing");
  assert.equal(rows.find((row) => row.moduleId === "job")?.pages[0] && `${rows.find((row) => row.moduleId === "job")!.pages[0].to}?tab=jobs`, "/field?tab=jobs");
});

test("a module the Classic sidebar hides for this person is hidden in the Mint menu", () => {
  // headerModules() already drops modules the person may not see; both menus read that list.
  const without = APP_MODULES.filter((mod) => mod.id !== "recruit" && mod.id !== "crm");
  const rows = mintSidebarRows({ modules: header(without), pins: APP_MODULES.map((m) => m.id), activeId: null, pagesByModule: PAGES });
  assert.equal(rows.some((row) => row.moduleId === "recruit" || row.moduleId === "crm"), false);
});

test("Search pages finds modules and their sub-pages", () => {
  const rows = mintSidebarRows({ modules: header(APP_MODULES), pins: APP_MODULES.map((m) => m.id), activeId: null, pagesByModule: PAGES });
  const found = mintSidebarSearch(rows, "material");
  assert.deepEqual(found.map((row) => row.searchLabel), ["Estimate > Material"]);
  assert.equal(mintSidebarSearch(rows, "zzzz").length, 0);
});

test("no Mint menu group lists the same route twice, or the same label twice under one parent", () => {
  const modules = APP_MODULES.filter((mod) => mod.to).map((mod) => ({
    id: mod.id,
    label: moduleTitle(mod),
    path: mod.to as string,
    open: true,
    locked: false,
  }));
  const menu = mintCatalog({ modules, groups: MINT_MENU_GROUPS, query: "", windowsShown: true });
  for (const category of menu.categories) {
    const items = menu.items.filter((item) => item.categoryId === category.id);
    const routes = items.map((item) => normalizeMenuPath(item.path));
    assert.equal(new Set(routes).size, routes.length, `duplicate route in ${category.label}: ${routes.join(", ")}`);
    // Two "Settings" under different modules (Estimate, Job) are different pages; under one parent a repeated label is a duplicate.
    const labels = items.map((item) => `${item.parentId ?? item.moduleId}|${item.label.trim().toLowerCase()}`);
    assert.equal(new Set(labels).size, labels.length, `duplicate label in ${category.label}: ${labels.join(", ")}`);
  }
  assert.equal(menu.items.filter((item) => item.label === "Material").length, 1);
  assert.equal(menu.items.some((item) => normalizeMenuPath(item.path) === "/assemblies"), false);
});

test("the Mint sidebar list never repeats a module", () => {
  const mods = APP_MODULES.map((mod) => ({ ...mod, open: true, locked: false }));
  const rows = mintSidebarRows({ modules: mods, pins: mods.map((m) => m.id), activeId: "job", pagesByModule: PAGES });
  const ids = rows.map((row) => row.moduleId);
  assert.equal(new Set(ids).size, ids.length);
});

test("the pop-out opens to the right of the start menu, level with its parent row", () => {
  const box = mintFlyoutBox({
    menuLeft: 8,
    menuRight: 328,
    rowTop: 300,
    panelWidth: 224,
    panelHeight: 200,
    viewportWidth: 1366,
    viewportHeight: 768,
    bottomInset: 40,
  });
  assert.equal(box.side, "right");
  assert.equal(box.left, 332);
  assert.equal(box.top, 300);
});

test("the pop-out flips to the left when there is no room on the right", () => {
  const box = mintFlyoutBox({
    menuLeft: 600,
    menuRight: 920,
    rowTop: 300,
    panelWidth: 224,
    panelHeight: 200,
    viewportWidth: 1000,
    viewportHeight: 768,
  });
  assert.equal(box.side, "left");
  assert.equal(box.left, 600 - 4 - 224);
});

test("the pop-out stays inside the viewport vertically, above the taskbar", () => {
  const box = mintFlyoutBox({
    menuLeft: 8,
    menuRight: 328,
    rowTop: 700,
    panelWidth: 224,
    panelHeight: 260,
    viewportWidth: 1366,
    viewportHeight: 768,
    bottomInset: 40,
  });
  assert.ok(box.top >= 8);
  assert.ok(box.top + 260 <= 768 - 40 - 8);
  const tall = mintFlyoutBox({
    menuLeft: 8,
    menuRight: 328,
    rowTop: 100,
    panelWidth: 224,
    panelHeight: 2000,
    viewportWidth: 1366,
    viewportHeight: 768,
    bottomInset: 40,
  });
  assert.ok(tall.maxHeight <= 768 - 40 - 16);
});

test("on desktop the Mint list never shows children inline; phones keep inline expansion", () => {
  const mods = APP_MODULES.map((mod) => ({ ...mod, open: true, locked: false }));
  const base = mintSidebarRows({ modules: mods, pins: mods.map((m) => m.id), activeId: null, pagesByModule: PAGES });
  const desktop = mintSidebarVisibleRows(base, "", new Set<string>());
  assert.equal(desktop.some((row) => row.kind === "page"), false);
  const phone = mintSidebarVisibleRows(base, "", new Set(["estimate"]));
  assert.ok(phone.some((row) => row.kind === "page" && row.moduleId === "estimate"));
  const search = mintSidebarVisibleRows(base, "material", new Set(["estimate"]));
  assert.deepEqual(search.map((row) => row.searchLabel), ["Estimate > Material"]);
});
