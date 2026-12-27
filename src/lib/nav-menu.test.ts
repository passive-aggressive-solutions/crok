import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import test from "node:test";
import { APP_MODULES, moduleTitle } from "./modules.ts";
import {
  MINT_MENU_GROUPS,
  categoryAccentVar,
  collectMenuPageSeeds,
  menuItemSearchLabel,
  menuRouteExclusion,
  mintCatalog,
  normalizeMenuPath,
} from "./nav-menu.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");

function fileRoutesByTo(src: string): string[] {
  const block = src.match(/export interface FileRoutesByTo \{([\s\S]*?)\n\}/);
  assert.ok(block, "FileRoutesByTo is missing from the generated route tree");
  return [...block[1].matchAll(/'([^']+)'/g)].map((match) => match[1]);
}

const ALL_OPEN = APP_MODULES.filter((mod) => mod.to).map((mod) => ({
  id: mod.id,
  label: moduleTitle(mod),
  path: mod.to as string,
  open: true,
  locked: false,
  status: mod.status,
  summary: mod.summary,
  blurb: mod.blurb,
}));

test("Me is the first You item, named clearly, with a short description", () => {
  const menu = mintCatalog({ modules: ALL_OPEN, groups: MINT_MENU_GROUPS, query: "", windowsShown: true });
  const you = menu.items.filter((item) => item.categoryId === "you");
  assert.equal(you[0]?.id, "me");
  assert.equal(you[0]?.label, "Me");
  assert.equal(you[0]?.featured, true);
  assert.ok((you[0]?.blurb || "").toLowerCase().includes("home"));
  assert.ok(you.some((item) => item.parentId === "me" && item.path === "/me/settings"));
  assert.ok(you.some((item) => item.parentId === "me" && item.path === "/me/inbox"));
  assert.ok(you.some((item) => item.parentId === "me" && item.path === "/feedback"));
});

test("search finds leaf pages as well as parents", () => {
  const menu = mintCatalog({ modules: ALL_OPEN, groups: MINT_MENU_GROUPS, query: "tab lists", windowsShown: true });
  assert.ok(menu.items.some((item) => item.path === "/lists"));
  const allJobs = mintCatalog({ modules: ALL_OPEN, groups: MINT_MENU_GROUPS, query: "all jobs", windowsShown: true });
  assert.ok(allJobs.items.some((item) => item.path === "/field?tab=jobs"));
  const settings = mintCatalog({ modules: ALL_OPEN, groups: MINT_MENU_GROUPS, query: "time settings", windowsShown: true });
  assert.ok(settings.items.some((item) => item.path === "/time/settings"));
});

test("a screen grant can hide a leaf without hiding its parent", () => {
  const menu = mintCatalog({
    modules: ALL_OPEN,
    groups: MINT_MENU_GROUPS,
    query: "",
    windowsShown: true,
    allowPage: (page) => page.path !== "/time/settings",
  });
  assert.ok(menu.items.some((item) => item.id === "time" && !item.parentId));
  assert.equal(menu.items.some((item) => item.path === "/time/settings"), false);
});

test("closed and locked modules do not list their pages", () => {
  const modules = ALL_OPEN.map((mod) =>
    mod.id === "job" ? { ...mod, open: false } : mod.id === "apps" ? { ...mod, locked: true } : mod,
  );
  const menu = mintCatalog({ modules, groups: MINT_MENU_GROUPS, query: "", windowsShown: true });
  assert.equal(menu.items.some((item) => item.moduleId === "job"), false);
  assert.equal(menu.items.some((item) => item.moduleId === "apps"), false);
  assert.ok(menu.items.some((item) => item.id === "me"));
});

test("breadcrumb labels name the parent and the leaf", () => {
  assert.equal(menuItemSearchLabel({ id: "lists", label: "Tab lists", path: "/lists", categoryId: "work", moduleId: "estimate", parentId: "estimate", blurb: "" }, "Estimate"), "Estimate > Tab lists");
  assert.equal(menuItemSearchLabel({ id: "me", label: "Me", path: "/me", categoryId: "you", moduleId: "me", parentId: null, blurb: "" }), "Me");
});

test("each category has a distinct accent token", () => {
  const vars = ["you", "work", "money", "talk", "tools", "more"].map(categoryAccentVar);
  assert.deepEqual(new Set(vars).size, 6);
  for (const value of vars) assert.match(value, /^var\(--mint-cat-/);
});

test("every registered app route appears in the menu, except documented exclusions", () => {
  const src = readFileSync(join(ROOT, "src/routeTree.gen.ts"), "utf8");
  const routes = fileRoutesByTo(src);
  assert.ok(routes.length > 40, "route tree looks too small");

  const excluded: { path: string; reason: string }[] = [];
  const required: string[] = [];
  for (const path of routes) {
    const reason = menuRouteExclusion(path);
    if (reason) {
      excluded.push({ path, reason });
      continue;
    }
    required.push(normalizeMenuPath(path));
  }

  const menu = mintCatalog({ modules: ALL_OPEN, groups: MINT_MENU_GROUPS, query: "", windowsShown: true });
  const listed = new Set(menu.items.map((item) => normalizeMenuPath(item.path)));
  const missing = required.filter((path) => !listed.has(path));
  assert.deepEqual(missing, [], `unlisted routes: ${missing.join(", ")}`);

  const reasons = new Set(excluded.map((row) => row.reason));
  assert.ok(reasons.has("API endpoint"));
  assert.ok(reasons.has("authentication / sign-in page"));
  assert.ok(reasons.has("public unauthenticated page"));
  assert.ok([...excluded].some((row) => row.path.startsWith("/api/")));
  assert.ok(excluded.some((row) => row.path === "/login"));
  assert.ok(excluded.some((row) => row.path === "/hardware"));
  assert.ok(excluded.some((row) => row.path === "/jobs/$ref"));
});

test("the page registry covers tools, query tabs, and shop desk settings", () => {
  const seeds = collectMenuPageSeeds({ windowsShown: true, crokpitShut: false });
  const paths = new Set(seeds.map((seed) => seed.path));
  assert.ok(paths.has("/field?tab=jobs"));
  assert.ok(paths.has("/field/settings"));
  assert.ok(paths.has("/desk?pane=roles"));
  assert.ok(paths.has("/settings"));
  assert.ok(paths.has("/apps/windows"));
  const hiddenWindows = collectMenuPageSeeds({ windowsShown: false, crokpitShut: false });
  assert.equal(hiddenWindows.some((seed) => seed.path === "/apps/windows"), false);
});
