import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import assert from "node:assert/strict";
import test from "node:test";
import { HOME_LAYOUT_WRITE_SQL } from "./gamepad/store.ts";
import { deskPopouts, registerDeskPopout } from "./desktop-popouts.ts";
import {
  CHORD_IDLE,
  DESKTOP_COMPANY_DEFAULT,
  DESKTOP_COMPANY_MODULE_ID,
  DESKTOP_COMPANY_WRITE_SQL,
  DESKTOP_PREFS_WRITE_SQL,
  FAVORITE_MAX,
  LAUNCHER_MAX,
  WORKSPACE_MAX,
  addLauncher,
  addWorkspace,
  buildDeskWindows,
  captureWorkspaceLayout,
  companyDesktopVolume,
  cycleWindowId,
  desktopKeyStep,
  desktopStyleForAccount,
  mintCatalog,
  moveLauncher,
  parseCompanyDesktopVolume,
  parseDesktopPrefs,
  parseLaunchers,
  removeLauncher,
  removeWorkspace,
  renameLauncher,
  renameWorkspace,
  resolveDesktopStyle,
  stepWorkspaceId,
  toggleFavorite,
  visibleLaunchers,
  windowMenuEntries,
  windowPointerAction,
  workspaceHref,
  type KeySnapshot,
} from "./desktop-style.ts";

const GROUPS = [
  { id: "you", label: "You", ids: ["me"] },
  { id: "work", label: "Work", ids: ["estimate", "job"] },
  { id: "tools", label: "Tools", ids: ["apps"] },
];

const MODULES = [
  { id: "me", label: "Me", path: "/me", open: true },
  { id: "estimate", label: "Estimate", path: "/estimates", open: true },
  { id: "job", label: "Job", path: "/field", open: false },
  { id: "apps", label: "Apps", path: "/apps", open: true, locked: true },
  { id: "chat", label: "Chat", path: "/chat", open: true },
];

function key(partial: Partial<KeySnapshot>): KeySnapshot {
  return {
    key: "",
    code: "",
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    repeat: false,
    typing: false,
    ...partial,
  };
}

test("desktop style defaults to classic and keeps a saved choice", () => {
  assert.equal(DESKTOP_COMPANY_DEFAULT, null);
  assert.equal(resolveDesktopStyle(null, null), "classic");
  assert.equal(resolveDesktopStyle({}, null), "classic");
  assert.equal(resolveDesktopStyle({ style: "mint" }, null), "mint");
  assert.equal(resolveDesktopStyle({ style: "classic" }, "mint"), "classic");
  assert.equal(resolveDesktopStyle({}, "mint"), "mint");
  assert.equal(resolveDesktopStyle({ style: "nope" }, "mint"), "mint");
  assert.equal(parseDesktopPrefs(null).style, "classic");
  assert.equal(parseDesktopPrefs({ style: "mint" }).style, "mint");
});

test("favorites stay on the same JSON and empty desks become two workspaces", () => {
  const parsed = parseDesktopPrefs({
    style: "mint",
    favorites: ["estimate", "estimate", "no spaces", "job", "me"],
    workspaces: [],
    launchers: [{ id: "estimate" }],
  });
  assert.deepEqual(parsed.favorites, ["estimate", "job", "me"]);
  assert.equal(parsed.workspaces.length, 2);
  assert.equal(parsed.active, "1");
  assert.equal(parsed.launchers.length, 0);
  const full = toggleFavorite(parsed.favorites, "chat");
  assert.deepEqual(full, ["estimate", "job", "me", "chat"]);
  assert.deepEqual(toggleFavorite(full, "estimate"), ["job", "me", "chat"]);
  const capped = Array.from({ length: FAVORITE_MAX }, (_, index) => `m${index}`);
  assert.equal(toggleFavorite(capped, "extra").length, FAVORITE_MAX);
  assert.deepEqual(toggleFavorite(["estimate"], "Same page"), ["estimate"]);
});

test("the menu lists only modules this person may open", () => {
  const menu = mintCatalog({ modules: MODULES, groups: GROUPS, query: "" });
  const parentIds = menu.items.filter((item) => !item.parentId && item.moduleId !== "home").map((item) => item.id);
  assert.deepEqual(parentIds, ["me", "estimate", "chat"]);
  assert.equal(menu.items.some((item) => item.id === "job" || item.moduleId === "job"), false);
  assert.equal(menu.items.some((item) => item.id === "apps" || item.moduleId === "apps"), false);
  assert.equal(menu.items.some((item) => item.id === "same"), false);
  assert.ok(menu.items.some((item) => item.parentId === "me"));
  assert.ok(menu.items.some((item) => item.parentId === "estimate"));
  assert.deepEqual(
    menu.categories.filter((category) => category.id === "you" || category.id === "work" || category.id === "more").map((category) => category.id),
    ["you", "work", "more"],
  );
  const found = mintCatalog({ modules: MODULES, groups: GROUPS, query: "est" });
  assert.ok(found.items.some((item) => item.id === "estimate"));
  assert.ok(found.items.every((item) => item.moduleId === "estimate" || item.label.toLowerCase().includes("est")));
  assert.ok(found.items.every((item) => item.moduleId !== "job" && item.moduleId !== "apps"));
  assert.ok(found.categories.some((category) => category.id === "work"));
  const none = mintCatalog({ modules: MODULES, groups: GROUPS, query: "zzzz" });
  assert.equal(none.items.length, 0);
  assert.equal(none.categories.length, 0);
});

test("window actions focus, close, pin, and move using the open pages", () => {
  const windows = buildDeskWindows({
    main: { title: "Estimate", moduleId: "estimate" },
    panes: [{ title: "Job", moduleId: "job" }],
    popouts: [{ id: "windows", title: "Windows" }],
  });
  assert.deepEqual(
    windows.map((win) => win.id),
    ["main", "pane-0", "pop-windows"],
  );
  assert.equal(windowPointerAction("page", 0), "focus");
  assert.equal(windowPointerAction("page", 1), "ignore");
  assert.equal(windowPointerAction("pane", 1), "close");
  assert.equal(windowPointerAction("popout", 2), "menu");

  const main = windowMenuEntries(windows[0]!, 1, []);
  assert.equal(main.find((item) => item.id === "pin")?.hidden, false);
  assert.equal(main.find((item) => item.id === "close")?.hidden, true);
  assert.equal(main.find((item) => item.id === "move-pane-0")?.moveTo, 0);

  const pane = windowMenuEntries(windows[1]!, 1, ["job"]);
  assert.equal(pane.find((item) => item.id === "unpin")?.label, "Unpin");
  assert.equal(pane.find((item) => item.id === "close")?.hidden, false);
  assert.equal(pane.find((item) => item.id === "move-main")?.moveTo, "main");

  const pop = windowMenuEntries(windows[2]!, 1, []);
  assert.equal(pop.find((item) => item.id === "pin")?.hidden, true);
  assert.equal(pop.find((item) => item.id === "close")?.hidden, false);
  assert.equal(pop.some((item) => item.moveTo != null), false);

  assert.equal(cycleWindowId(["main", "pane-0"], null, 1), "main");
  assert.equal(cycleWindowId(["main", "pane-0"], "main", 1), "pane-0");
  assert.equal(cycleWindowId(["main", "pane-0"], "main", -1), "pane-0");
  assert.equal(cycleWindowId(["main", "pane-0", "pop-windows"], "pop-windows", 1), "main");
});

test("keyboard fallbacks leave existing shortcuts alone", () => {
  const menu = desktopKeyStep(CHORD_IDLE, key({ key: "Escape", code: "Escape", ctrlKey: true }), "down");
  assert.equal(menu.action, "menu");

  const superDown = desktopKeyStep(CHORD_IDLE, key({ key: "Meta", code: "MetaLeft" }), "down");
  assert.equal(superDown.action, null);
  const superUp = desktopKeyStep(superDown.state, key({ key: "Meta", code: "MetaLeft" }), "up");
  assert.equal(superUp.action, "menu");
  assert.equal(superUp.state.meta, false);

  const chord = desktopKeyStep(superDown.state, key({ key: "k", code: "KeyK", metaKey: true }), "down");
  assert.equal(chord.action, null);
  assert.equal(chord.state.metaUsed, true);
  const chordUp = desktopKeyStep(chord.state, key({ key: "Meta", code: "MetaLeft" }), "up");
  assert.equal(chordUp.action, null);

  assert.equal(desktopKeyStep(CHORD_IDLE, key({ key: "`", code: "Backquote", altKey: true }), "down").action, "cycle-next");
  assert.equal(
    desktopKeyStep(CHORD_IDLE, key({ key: "`", code: "Backquote", altKey: true, shiftKey: true }), "down").action,
    "cycle-prev",
  );
  assert.equal(
    desktopKeyStep(CHORD_IDLE, key({ key: "`", code: "Backquote", altKey: true, typing: true }), "down").action,
    null,
  );
  assert.equal(
    desktopKeyStep(CHORD_IDLE, key({ key: "d", code: "KeyD", ctrlKey: true, altKey: true, typing: true }), "down").action,
    "show-desktop",
  );
  assert.equal(
    desktopKeyStep(CHORD_IDLE, key({ key: "ArrowLeft", code: "ArrowLeft", ctrlKey: true, altKey: true }), "down").action,
    "workspace-prev",
  );
  assert.equal(
    desktopKeyStep(CHORD_IDLE, key({ key: "ArrowRight", code: "ArrowRight", ctrlKey: true, altKey: true, typing: true }), "down").action,
    "workspace-next",
  );
  assert.equal(desktopKeyStep(CHORD_IDLE, key({ key: "ArrowLeft", code: "ArrowLeft", altKey: true }), "down").action, null);

  assert.equal(desktopKeyStep(CHORD_IDLE, key({ key: "Tab", code: "Tab", altKey: true }), "down").action, null);
  assert.equal(desktopKeyStep(CHORD_IDLE, key({ key: "s", code: "KeyS", ctrlKey: true }), "down").action, null);
  assert.equal(desktopKeyStep(CHORD_IDLE, key({ key: "k", code: "KeyK", metaKey: true }), "down").action, null);
  assert.equal(desktopKeyStep(CHORD_IDLE, key({ key: "p", code: "KeyP", ctrlKey: true }), "down").action, null);
  assert.equal(desktopKeyStep(CHORD_IDLE, key({ key: "g", code: "KeyG" }), "down").action, null);
  assert.equal(desktopKeyStep(CHORD_IDLE, key({ key: "Escape", code: "Escape" }), "down").action, null);
  assert.equal(
    desktopKeyStep(CHORD_IDLE, key({ key: "Escape", code: "Escape", ctrlKey: true, repeat: true }), "down").action,
    null,
  );
});

test("a pop-out can register and leave without a workspace or a launcher", () => {
  assert.equal(deskPopouts().length, 0);
  const stop = registerDeskPopout({ id: "extra", title: "Extra", focus() {}, close() {} });
  assert.equal(deskPopouts()[0]?.title, "Extra");
  stop();
  assert.equal(deskPopouts().length, 0);
});

test("desktop prefs require sign-in and survive a homepage save", async () => {
  const src = readFileSync(join(import.meta.dirname, "desktop-prefs.ts"), "utf8");
  const fns = [...src.matchAll(/export const (\w+) = createServerFn/g)].map((match) => match[1]);
  assert.deepEqual(fns, ["getDesktopPrefs", "setDesktopPrefs"]);
  for (const fn of fns) {
    const start = src.indexOf(`export const ${fn} = createServerFn`);
    const next = src.indexOf("export const ", start + 10);
    const body = src.slice(start, next < 0 ? undefined : next);
    assert.match(body, /\.middleware\(\[authMiddleware\]\)/, `${fn} needs authMiddleware`);
  }
  assert.match(src, /DESKTOP_COMPANY_DEFAULT/);
  assert.doesNotMatch(src, /create table|alter table/i);

  const { PGlite } = await import("@electric-sql/pglite");
  const db = new PGlite();
  await db.exec(`create table user_home_prefs (
    user_id text primary key,
    layout jsonb not null default '{}'::jsonb,
    updated_at timestamptz not null default now()
  )`);
  const layout = JSON.stringify({ v: 2, widgets: [{ id: "weather", on: true }], settings: {} });
  const prefs = JSON.stringify({
    style: "mint",
    favorites: ["estimate"],
    workspaces: [
      { id: "1", name: "Shop", main: "/estimates", panes: ["/field"], focus: 0, desktop: false },
      { id: "2", name: "2", main: "", panes: [], focus: null, desktop: true },
    ],
    active: "2",
    launchers: [{ id: "l1", moduleId: "estimate", name: "Bids", col: 0, row: 0 }],
  });
  await db.query(DESKTOP_PREFS_WRITE_SQL, ["ada", layout, prefs]);
  const stored = JSON.parse(
    (await db.query<{ layout: string }>(`select layout::text as layout from user_home_prefs`)).rows[0]!.layout,
  );
  assert.equal(stored.widgets[0].id, "weather");
  assert.equal(stored.desktop.style, "mint");
  const next = JSON.stringify({ v: 2, widgets: [{ id: "clock", on: false }], settings: {} });
  await db.query(HOME_LAYOUT_WRITE_SQL, ["ada", next]);
  const again = JSON.parse(
    (await db.query<{ layout: string }>(`select layout::text as layout from user_home_prefs`)).rows[0]!.layout,
  );
  assert.equal(again.widgets[0].id, "clock");
  assert.equal(again.desktop.style, "mint");
  assert.deepEqual(again.desktop.favorites, ["estimate"]);
  assert.equal(again.desktop.active, "2");
  assert.equal(again.desktop.workspaces[0].name, "Shop");
  assert.equal(again.desktop.launchers[0].name, "Bids");
  await db.close();
});

test("mint chrome keeps classic free of the panel and shows workspaces only on the mint desk", () => {
  const shell = readFileSync(join(import.meta.dirname, "../components/app-shell.tsx"), "utf8");
  const panel = readFileSync(join(import.meta.dirname, "../components/mint-desk.tsx"), "utf8");
  const settings = readFileSync(join(import.meta.dirname, "../routes/me.settings.tsx"), "utf8");
  const shop = readFileSync(join(import.meta.dirname, "../routes/settings.tsx"), "utf8");
  assert.match(shell, /data-desktop-style=\{mint \? "mint" : illustrated \? "illustrated" : "classic"\}/);
  assert.match(shell, /mint \? null : \(/);
  assert.match(shell, /mint \? \(/);
  assert.match(panel, /data-testid="mint-panel"/);
  assert.match(panel, /data-testid="mint-menu-search"/);
  assert.match(panel, /data-testid="mint-workspaces"/);
  assert.match(panel, /data-testid="mint-launcher-grid"/);
  assert.match(panel, /Add to desktop/);
  assert.match(panel, /data-testid="mint-show-desktop"/);
  assert.match(settings, /data-testid="desktop-style"/);
  assert.match(settings, /Classic/);
  assert.match(settings, /Mint/);
  assert.match(shop, /DesktopCompanyDefault/);
  assert.match(shop, /access\.data\?\.isOwner/);
});

test("workspaces switch, rename, and stop at four", () => {
  const start = parseDesktopPrefs(null).workspaces;
  assert.equal(start.length, 2);
  assert.equal(start[1]?.desktop, true);
  const three = addWorkspace(addWorkspace(start));
  assert.equal(three.length, WORKSPACE_MAX);
  assert.equal(addWorkspace(three).length, WORKSPACE_MAX);
  assert.equal(stepWorkspaceId(three.map((workspace) => workspace.id), "1", -1), null);
  assert.equal(stepWorkspaceId(three.map((workspace) => workspace.id), "1", 1), "2");
  assert.equal(stepWorkspaceId(three.map((workspace) => workspace.id), "4", 1), null);
  const named = renameWorkspace(three, "2", "  Floor   desk  ");
  assert.equal(named.find((workspace) => workspace.id === "2")?.name, "Floor desk");
  const removed = removeWorkspace(named, "2", "2");
  assert.equal(removed.active, "1");
  assert.equal(removed.workspaces.some((workspace) => workspace.id === "2"), false);
  const last = removeWorkspace([{ ...start[0]! }], "1", "1");
  assert.equal(last.workspaces.length, 1);
  const captured = captureWorkspaceLayout({
    pathname: "/estimates",
    search: "?split=%2Ffield",
    panes: ["/field", "https://example.test"],
    focus: 0,
    desktop: false,
  });
  assert.equal(captured.main, "/estimates");
  assert.deepEqual(captured.panes, ["/field"]);
  assert.equal(workspaceHref({ main: "/jobs", panes: ["/time"] }).includes("split="), true);
  assert.equal(workspaceHref({ main: "", panes: [] }), "/me");
});

test("desktop launchers stay on permitted pages and move on the grid", () => {
  const added = addLauncher([], "estimate");
  assert.equal(added.length, 1);
  assert.equal(added[0]?.col, 0);
  assert.equal(addLauncher(added, "estimate").length, 1);
  const second = addLauncher(added, "job");
  const moved = moveLauncher(second, second[1]!.id, 0, 0);
  assert.equal(moved.find((item) => item.moduleId === "job")?.col, 0);
  assert.equal(moved.find((item) => item.moduleId === "estimate")?.col, 1);
  const named = renameLauncher(moved, moved[0]!.id, "  Bids ");
  assert.equal(named.find((item) => item.id === moved[0]!.id)?.name, "Bids");
  assert.equal(removeLauncher(named, "missing").length, named.length);
  assert.equal(removeLauncher(named, named[0]!.id).length, 1);
  const packed = parseLaunchers([
    { id: "l1", moduleId: "estimate", name: "", col: 0, row: 0 },
    { id: "l2", moduleId: "estimate", name: "", col: 1, row: 0 },
    { id: "l3", moduleId: "job", name: "", col: 0, row: 0 },
  ]);
  assert.deepEqual(packed.map((item) => item.moduleId), ["estimate", "job"]);
  assert.equal(packed[1]?.col === 0 && packed[1]?.row === 0, false);
  const allowed = new Set(["estimate"]);
  assert.deepEqual(visibleLaunchers(packed, allowed).map((item) => item.moduleId), ["estimate"]);
  const full = Array.from({ length: LAUNCHER_MAX }, (_, index) => ({
    id: `l${index + 1}`,
    moduleId: `m${index}`,
    name: "",
    col: index % 6,
    row: Math.floor(index / 6),
  }));
  assert.equal(addLauncher(parseLaunchers(full), "extra").length, LAUNCHER_MAX);
});

test("a company desktop default applies only to people who join after it is saved", () => {
  assert.equal(DESKTOP_COMPANY_MODULE_ID, "desktop-default");
  const volume = companyDesktopVolume("mint", "2026-11-26T12:00:00.000Z");
  assert.equal(parseCompanyDesktopVolume(volume).style, "mint");
  assert.equal(parseCompanyDesktopVolume("").style, "classic");
  assert.equal(parseCompanyDesktopVolume("{").since, null);
  const since = "2026-11-26T12:00:00.000Z";
  assert.equal(
    desktopStyleForAccount({ storedStyle: "classic", createdAt: "2026-11-27T00:00:00.000Z", companyStyle: "mint", companySince: since }),
    "classic",
  );
  assert.equal(
    desktopStyleForAccount({ storedStyle: null, createdAt: "2026-11-27T00:00:00.000Z", companyStyle: "mint", companySince: since }),
    "mint",
  );
  assert.equal(
    desktopStyleForAccount({ storedStyle: null, createdAt: "2026-11-01T00:00:00.000Z", companyStyle: "mint", companySince: since }),
    "classic",
  );
  assert.equal(
    desktopStyleForAccount({ storedStyle: null, createdAt: "2026-11-27 00:00:00+00", companyStyle: "classic", companySince: since }),
    "classic",
  );
  assert.equal(
    desktopStyleForAccount({ storedStyle: null, createdAt: "2026-11-27 00:00:00+00", companyStyle: "mint", companySince: since }),
    "mint",
  );
  assert.equal(
    desktopStyleForAccount({ storedStyle: null, createdAt: null, companyStyle: "mint", companySince: since }),
    "classic",
  );
});

test("the company default uses the existing module row and requires sign-in", async () => {
  const src = readFileSync(join(import.meta.dirname, "desktop-company.ts"), "utf8");
  const fns = [...src.matchAll(/export const (\w+) = createServerFn/g)].map((match) => match[1]);
  assert.deepEqual(fns, ["getCompanyDesktopDefault", "setCompanyDesktopDefault"]);
  for (const fn of fns) {
    const start = src.indexOf(`export const ${fn} = createServerFn`);
    const next = src.indexOf("export const ", start + 10);
    const body = src.slice(start, next < 0 ? undefined : next);
    assert.match(body, /\.middleware\(\[authMiddleware\]\)/, `${fn} needs authMiddleware`);
  }
  assert.match(src, /me\.isOwner/);
  assert.doesNotMatch(src, /create table|alter table/i);

  const { PGlite } = await import("@electric-sql/pglite");
  const db = new PGlite();
  await db.exec(`create table company_module (
    module_id text primary key,
    installed boolean not null default false,
    size text not null default 'shop',
    volume text not null default '',
    ready boolean not null default false,
    status text
  )`);
  const volume = companyDesktopVolume("mint", "2026-11-26T12:00:00.000Z");
  await db.query(DESKTOP_COMPANY_WRITE_SQL, [DESKTOP_COMPANY_MODULE_ID, volume]);
  const row = (
    await db.query<{ volume: string; status: string | null }>(
      `select volume, status from company_module where module_id = $1`,
      [DESKTOP_COMPANY_MODULE_ID],
    )
  ).rows[0];
  assert.equal(parseCompanyDesktopVolume(row?.volume).style, "mint");
  assert.equal(row?.status ?? null, null);
  await db.close();
});

/** Class string on the element that carries `marker` (not a child). */
function classNear(src: string, marker: string): string {
  const at = src.indexOf(marker);
  assert.ok(at >= 0, marker);
  const slice = src.slice(at, at + 900);
  const quotedAt = slice.search(/className="/);
  const cnAt = slice.search(/className=\{cn\(/);
  assert.ok(quotedAt >= 0 || cnAt >= 0, `no className near ${marker}`);
  if (cnAt >= 0 && (quotedAt < 0 || cnAt < quotedAt)) {
    const cn = slice.slice(cnAt).match(/className=\{cn\(\s*"([^"]+)"/);
    if (cn?.[1]) return cn[1];
  }
  const quoted = slice.slice(Math.max(quotedAt, 0)).match(/className="([^"]+)"/);
  if (quoted?.[1]) return quoted[1];
  throw new Error(`no className near ${marker}`);
}

test("the status bar keeps the user and office whole when the desk is wide", () => {
  const panel = readFileSync(join(import.meta.dirname, "../components/mint-desk.tsx"), "utf8");
  const userAt = panel.indexOf('data-testid="mint-user"');
  const user = panel.slice(userAt, panel.indexOf('data-testid="mint-show-desktop"'));
  assert.match(user, /title=\{person\}/);
  assert.match(user, /aria-label=\{person\}/);
  assert.match(user, /min-w-0 truncate/);
  const userClass = classNear(panel, 'data-testid="mint-user"');
  assert.match(userClass, /\bmin-w-0\b/);
  assert.match(userClass, /\bshrink\b/);
  assert.doesNotMatch(userClass, /max-w-/);
  const tray = classNear(panel, 'data-testid="mint-tray"');
  assert.match(tray, /\bmin-w-0\b/);
  assert.doesNotMatch(tray, /shrink-0/);
  const windows = classNear(panel, 'data-testid="mint-window-list"');
  assert.match(windows, /\bmin-w-0\b/);
  assert.match(windows, /\bflex-1\b/);
  for (const id of ['data-testid="mint-bell"', 'data-testid="mint-clock"', 'data-testid="mint-show-desktop"']) {
    assert.match(classNear(panel, id), /\bshrink-0\b/);
  }
});

const LAYOUT_CSS: Record<string, string> = {
  flex: "display:flex",
  "inline-flex": "display:inline-flex",
  grid: "display:grid",
  "flex-1": "flex:1 1 0%",
  shrink: "flex-shrink:1",
  "shrink-0": "flex-shrink:0",
  "min-w-0": "min-width:0",
  "max-w-[11rem]": "max-width:11rem",
  "max-w-[12rem]": "max-width:12rem",
  "items-center": "align-items:center",
  "place-items-center": "place-items:center",
  "ml-auto": "margin-left:auto",
  "h-8": "height:2rem",
  "h-10": "height:2.5rem",
  "size-4": "width:1rem;height:1rem",
  "size-6": "width:1.5rem;height:1.5rem",
  "size-8": "width:2rem;height:2rem",
  "gap-0.5": "gap:0.125rem",
  "gap-1": "gap:0.25rem",
  "px-1": "padding-left:0.25rem;padding-right:0.25rem",
  "px-1.5": "padding-left:0.375rem;padding-right:0.375rem",
  "px-2": "padding-left:0.5rem;padding-right:0.5rem",
  "text-sm": "font-size:0.875rem;line-height:1.25rem",
  "text-xs": "font-size:0.75rem;line-height:1rem",
  truncate: "overflow:hidden;text-overflow:ellipsis;white-space:nowrap",
  "whitespace-nowrap": "white-space:nowrap",
  "text-left": "text-align:left",
};

function layoutCss(className: string): string {
  const rules: string[] = [];
  for (const token of className.split(/\s+/)) {
    if (!token || token.startsWith("hover:") || token.startsWith("md:")) continue;
    if (
      /^(rounded|border|bg-|text-fg|text-muted|font-|no-print|mint-panel|fixed|inset-|z-|relative)/.test(token)
    ) {
      continue;
    }
    const body = LAYOUT_CSS[token];
    assert.ok(body, `layout class ${token} is not measured`);
    rules.push(`.${token.includes("[") ? token.replace(/[^a-z0-9-]/g, "\\$&") : token}{${body}}`);
  }
  return rules.join("");
}

function chromePath(): string {
  const candidates = [process.env.CHROME_PATH, "/opt/google/chrome/chrome", "/usr/bin/google-chrome"].filter(
    (path): path is string => Boolean(path),
  );
  return candidates.find((path) => existsSync(path)) ?? "";
}

test("a desktop-width status bar shows the full user and office", async (t) => {
  const chrome = chromePath();
  if (!chrome) {
    t.skip("system Chrome is not installed");
    return;
  }
  const panel = readFileSync(join(import.meta.dirname, "../components/mint-desk.tsx"), "utf8");
  const person = "sampleowner · Main office";
  const barClass = classNear(panel, 'data-testid="mint-panel"');
  const windowList = classNear(panel, 'data-testid="mint-window-list"');
  const windowBtn = classNear(panel, 'data-testid="mint-window"');
  const workspaces = classNear(panel, 'data-testid="mint-workspaces"');
  const tray = classNear(panel, 'data-testid="mint-tray"');
  const bell = classNear(panel, 'data-testid="mint-bell"');
  const clock = classNear(panel, 'data-testid="mint-clock"');
  const user = classNear(panel, 'data-testid="mint-user"');
  const monitor = classNear(panel, 'data-testid="mint-show-desktop"');
  const font = readFileSync(
    join(import.meta.dirname, "../../node_modules/@fontsource/ibm-plex-sans/files/ibm-plex-sans-latin-400-normal.woff2"),
  ).toString("base64");
  const css = [barClass, windowList, windowBtn, "min-w-0 truncate", workspaces, "grid size-6 place-items-center text-xs", tray, bell, clock, "whitespace-nowrap text-sm", user, "size-4 shrink-0", monitor]
    .map(layoutCss)
    .join("");
  const html = `<!doctype html><meta charset="utf-8"><style>
    @font-face { font-family: "IBM Plex Sans"; src: url("data:font/woff2;base64,${font}") format("woff2"); font-weight: 400; }
    * { box-sizing: border-box; }
    body { margin: 0; font-family: "IBM Plex Sans", ui-sans-serif, system-ui, sans-serif; }
    .mint-panel { font-size: 13px; }
    ${css}
  </style>
  <div id="host"></div>
  <script>
    const person = ${JSON.stringify(person)};
    const widths = [1440, 480];
    document.getElementById("host").innerHTML = widths.map((width) => \`
      <div data-width="\${width}" class="${barClass}" style="width:\${width}px">
        <button type="button" class="inline-flex h-8 shrink-0 items-center gap-1 px-2 text-sm">Menu</button>
        <div class="${windowList}">
          <button type="button" class="${windowBtn}"><span class="min-w-0 truncate">Estimates</span></button>
          <button type="button" class="${windowBtn}"><span class="min-w-0 truncate">Field jobs</span></button>
        </div>
        <div class="${workspaces}">
          <span class="grid size-6 place-items-center text-xs">1</span>
          <span class="grid size-6 place-items-center text-xs">2</span>
          <span class="grid size-6 place-items-center text-xs">3</span>
          <span class="grid size-6 place-items-center text-xs">+</span>
        </div>
        <div class="${tray}">
          <button type="button" class="${bell}">2</button>
          <div class="${clock}"><time class="whitespace-nowrap text-sm">2:45 PM EST</time></div>
          <a data-user class="${user}" title="\${person}" aria-label="\${person}" href="#me">
            <span class="size-4 shrink-0"></span>
            <span class="min-w-0 truncate">\${person}</span>
          </a>
          <button type="button" class="${monitor}"></button>
        </div>
      </div>\`).join("");
  </script>`;
  const { chromium } = await import("playwright");
  const browser = await chromium.launch({
    executablePath: chrome,
    headless: true,
    args: ["--no-sandbox", "--disable-dev-shm-usage", "--allow-file-access-from-files"],
  });
  try {
    const page = await browser.newPage({ viewport: { width: 1600, height: 400 } });
    await page.setContent(html, { waitUntil: "networkidle" });
    await page.evaluate(() => document.fonts.ready);
    const rows = await page.evaluate(() => {
      return [...document.querySelectorAll("[data-width]")].map((bar) => {
        const link = bar.querySelector("[data-user]");
        const label = link?.querySelector(".truncate");
        const clock = bar.querySelector("time");
        const monitor = bar.querySelector('[class*="size-8"]');
        const windows = bar.querySelector('[class*="flex-1"]');
        if (!(link instanceof HTMLElement) || !(label instanceof HTMLElement)) throw new Error("user chip missing");
        if (!(clock instanceof HTMLElement) || !(monitor instanceof HTMLElement) || !(windows instanceof HTMLElement)) {
          throw new Error("status bar pieces missing");
        }
        return {
          width: Number((bar as HTMLElement).dataset.width),
          truncated: label.scrollWidth > label.clientWidth + 1,
          title: link.getAttribute("title"),
          labelName: link.getAttribute("aria-label"),
          text: label.textContent,
          clockCut: clock.scrollWidth > clock.clientWidth + 1,
          monitor: Math.round(monitor.getBoundingClientRect().width),
          windows: Math.round(windows.getBoundingClientRect().width),
        };
      });
    });
    const desktop = rows.find((row) => row.width === 1440);
    const narrow = rows.find((row) => row.width === 480);
    assert.ok(desktop && narrow);
    assert.equal(desktop.truncated, false, "desktop width still ellipsizes the user and office");
    assert.equal(desktop.text, person);
    assert.equal(desktop.title, person);
    assert.equal(desktop.labelName, person);
    assert.equal(desktop.clockCut, false);
    assert.equal(desktop.monitor, 32);
    assert.ok(desktop.windows > 200, "open windows lost their space");
    assert.equal(narrow.truncated, true, "a narrow bar should ellipsize the user and office");
    assert.equal(narrow.title, person);
    assert.equal(narrow.labelName, person);
    assert.equal(narrow.text, person);
    assert.equal(narrow.clockCut, false);
    assert.equal(narrow.monitor, 32);
  } finally {
    await browser.close();
  }
});
