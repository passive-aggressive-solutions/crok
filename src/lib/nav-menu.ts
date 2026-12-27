/**
 * Mint start menu catalog: the same modules the rail shows, plus every
 * navigable leaf page (sub-pages, tabs with routes, desk panes).
 * Visibility still follows header module access and screen grants.
 */
import { APP_MODULES, moduleForPath, moduleTitle, toolsForModule, type ModuleStatus } from "./modules.ts";
import { NAV_RAIL_GROUPS, modulePages, type NavPage } from "./nav-rail.ts";
import { splitModuleChoices, SPLIT_SAME_ID, type SplitModuleInput } from "./page-split-core.ts";
import { SCREENS } from "./screens.ts";

export type MintCategory = { id: string; label: string; ids: readonly string[] };

export type MintMenuItem = {
  id: string;
  label: string;
  path: string;
  categoryId: string;
  /** Module this row belongs to (for icons, status, and pinning). */
  moduleId: string;
  /** Null on a top-level module row. */
  parentId: string | null;
  blurb: string;
  featured?: boolean;
  status?: ModuleStatus;
};

export const MINT_MENU_GROUPS: readonly MintCategory[] = [
  { id: "you", label: "You", ids: ["me"] },
  ...NAV_RAIL_GROUPS.map((group) =>
    group.id === "tools" ? { id: group.id, label: group.label, ids: [...group.ids, "home"] } : { id: group.id, label: group.label, ids: group.ids },
  ),
];

/** CSS variable for a category accent. Tokens live in styles.css so light/dark palettes apply. */
export function categoryAccentVar(categoryId: string): string {
  if (categoryId === "you" || categoryId === "work" || categoryId === "money" || categoryId === "talk" || categoryId === "tools" || categoryId === "more") {
    return `var(--mint-cat-${categoryId})`;
  }
  return "var(--mint-cat-more)";
}

export function normalizeMenuPath(path: string, query?: string): string {
  const raw = path.trim() || "/";
  const cut = raw.indexOf("?");
  let pathname = (cut < 0 ? raw : raw.slice(0, cut)).replace(/\/+$/, "") || "/";
  if (!pathname.startsWith("/")) pathname = `/${pathname}`;
  const search = new URLSearchParams(cut < 0 ? query ?? "" : raw.slice(cut + 1));
  if (query && cut < 0) {
    for (const [key, value] of new URLSearchParams(query)) search.set(key, value);
  }
  const qs = search.toString();
  return qs ? `${pathname}?${qs}` : pathname;
}

const AUTH_PATHS = new Set(["/login", "/mfa", "/reset-password", "/set-password", "/verify-email"]);
const PUBLIC_PATHS = new Set(["/", "/hardware"]);
const REDIRECT_PATHS = new Set([
  "/cubby",
  "/manage",
  "/parts",
  "/apps/excel",
  "/apps/word",
  "/me/diagnostics",
  "/me/diagnostics/deploys",
  // Old assemblies address. It redirects to /material, so listing it showed "Material" twice.
  "/assemblies",
]);

/**
 * Why this registered route is left out of the signed-in start menu.
 * Null means it belongs in the menu (for someone who may open it).
 */
export function menuRouteExclusion(path: string): string | null {
  const normalized = normalizeMenuPath(path);
  const pathname = normalized.split("?")[0] || normalized;
  if (pathname === "/api" || pathname.startsWith("/api/")) return "API endpoint";
  if (AUTH_PATHS.has(pathname)) return "authentication / sign-in page";
  if (PUBLIC_PATHS.has(pathname)) return "public unauthenticated page";
  if (pathname === "/setup") return "install setup link (requires a one-time token)";
  if (REDIRECT_PATHS.has(pathname)) return "redirect alias; the destination is listed instead";
  if (pathname.includes("$")) return "dynamic record page that needs an id in the URL";
  if (pathname === "/lab" || pathname.startsWith("/lab/")) return "hidden owner-only demo page, deliberately in no menu";
  if (pathname === "/print") return "proposal printout is opened from an estimate, not as a standalone page";
  return null;
}

export type MenuPageSeed = {
  id: string;
  label: string;
  path: string;
  moduleId: string;
  blurb: string;
  screenNo?: number;
};

function moduleIdForPath(path: string, fallback?: string): string {
  const pathname = (path.split("?")[0] || path).replace(/\/+$/, "") || "/";
  const chrome = moduleForPath(pathname);
  if (chrome !== "keep") return chrome;
  if (pathname === "/settings") return "home";
  if (fallback && fallback !== "home") {
    if (fallback === "software" || fallback === "company-map") return "apps";
    if (fallback === "estimate" && (pathname === "/diagnostics" || pathname.startsWith("/diagnostics/"))) {
      return "diagnostics";
    }
    return fallback;
  }
  if (fallback === "home") return "home";
  return "home";
}

function pageHref(page: Pick<NavPage, "to" | "search">): string {
  if (!page.search || !Object.keys(page.search).length) return normalizeMenuPath(page.to);
  const params = new URLSearchParams(page.search);
  return normalizeMenuPath(`${page.to}?${params.toString()}`);
}

/**
 * Every static app page the start menu can offer, before permission filters.
 * Built from screens, module tools, and parent module paths so a new screen
 * or tool is picked up automatically.
 */
export function collectMenuPageSeeds(opts: { windowsShown: boolean; crokpitShut: boolean }): MenuPageSeed[] {
  const byPath = new Map<string, MenuPageSeed>();
  function add(seed: MenuPageSeed) {
    const path = normalizeMenuPath(seed.path);
    if (menuRouteExclusion(path)) return;
    if (byPath.has(path)) return;
    byPath.set(path, { ...seed, path });
  }

  for (const screen of SCREENS) {
    if (normalizeMenuPath(screen.path, screen.query) === "/apps/windows" && !opts.windowsShown) continue;
    add({
      id: screen.id,
      label: screen.label,
      path: normalizeMenuPath(screen.path, screen.query),
      moduleId: moduleIdForPath(screen.path, screen.module),
      blurb: "",
      screenNo: screen.no,
    });
  }

  for (const mod of APP_MODULES) {
    if (!mod.to) continue;
    add({
      id: mod.id,
      label: moduleTitle(mod),
      path: mod.to,
      moduleId: mod.id,
      blurb: (mod.summary || mod.blurb || "").trim(),
    });
    for (const page of modulePages(mod.id, opts)) {
      add({
        id: page.id,
        label: page.label,
        path: pageHref(page),
        moduleId: mod.id,
        blurb: "",
        screenNo: page.screenNo,
      });
    }
    for (const tool of toolsForModule(mod.id as never)) {
      if (!tool.to || tool.action === "print" || tool.action === "noop") continue;
      if (tool.id === "apps-windows" && !opts.windowsShown) continue;
      add({
        id: tool.id,
        label: tool.label,
        path: tool.to,
        moduleId: mod.id,
        blurb: tool.blurb || "",
        screenNo: tool.screenNo,
      });
    }
  }

  return [...byPath.values()];
}

function groupOf(groups: readonly MintCategory[]): Map<string, string> {
  const map = new Map<string, string>();
  for (const group of groups) {
    for (const id of group.ids) if (!map.has(id)) map.set(id, group.id);
  }
  return map;
}

function matchesQuery(item: Pick<MintMenuItem, "label" | "path" | "blurb">, parentLabel: string | undefined, query: string): boolean {
  if (!query) return true;
  const hay = `${item.label} ${parentLabel ?? ""} ${item.blurb} ${item.path}`.toLowerCase();
  return hay.includes(query);
}

export function mintCatalog(input: {
  modules: readonly (SplitModuleInput & { status?: ModuleStatus; blurb?: string; summary?: string })[];
  groups?: readonly MintCategory[];
  query: string;
  windowsShown?: boolean;
  crokpitShut?: boolean;
  allowPage?: (page: { id: string; path: string; screenNo?: number; moduleId: string }) => boolean;
  /** Test hook: replace the shared page registry. */
  pages?: readonly MenuPageSeed[];
}): { categories: { id: string; label: string }[]; items: MintMenuItem[] } {
  const groups = input.groups ?? MINT_MENU_GROUPS;
  const choices = splitModuleChoices(input.modules, null).filter((choice) => choice.id !== SPLIT_SAME_ID);
  const visible = new Map(choices.map((choice) => [choice.id, choice]));
  const moduleMeta = new Map(input.modules.map((mod) => [mod.id, mod]));
  const grouped = groupOf(groups);
  const seeds = input.pages ?? collectMenuPageSeeds({
    windowsShown: input.windowsShown !== false,
    crokpitShut: input.crokpitShut === true,
  });
  const query = input.query.trim().toLowerCase();

  const items: MintMenuItem[] = [];
  const seenPath = new Set<string>();
  const seenId = new Set<string>();

  function push(item: MintMenuItem) {
    if (seenPath.has(item.path) || seenId.has(item.id)) return;
    seenPath.add(item.path);
    seenId.add(item.id);
    items.push(item);
  }

  function addParent(modId: string) {
    const choice = visible.get(modId);
    if (!choice) return;
    const meta = moduleMeta.get(modId);
    const categoryId = grouped.get(modId) ?? "more";
    const blurb = (meta?.summary || meta?.blurb || "").trim();
    const featured = modId === "me";
    const parent: MintMenuItem = {
      id: choice.id,
      label: featured ? "Me" : choice.label,
      path: choice.path,
      categoryId,
      moduleId: modId,
      parentId: null,
      blurb: blurb || (featured ? "Your home, inbox, files and settings." : ""),
      featured,
      status: meta?.status,
    };
    if (matchesQuery(parent, undefined, query)) push(parent);
    const children = seeds
      .filter((seed) => seed.moduleId === modId)
      .filter((seed) => normalizeMenuPath(seed.path) !== normalizeMenuPath(choice.path))
      .filter((seed) => (input.allowPage ? input.allowPage(seed) : true));
    for (const seed of children) {
      const childId = visible.has(seed.id) || seenId.has(seed.id) ? `${modId}:${seed.id}` : seed.id;
      const child: MintMenuItem = {
        id: childId,
        label: seed.label,
        path: seed.path,
        categoryId,
        moduleId: modId,
        parentId: modId,
        blurb: seed.blurb,
        status: meta?.status,
      };
      if (matchesQuery(child, parent.label, query)) push(child);
    }
  }

  const used = new Set<string>();
  for (const group of groups) {
    for (const id of group.ids) {
      if (visible.has(id)) {
        addParent(id);
        used.add(id);
      }
    }
  }
  for (const choice of choices) {
    if (!used.has(choice.id)) addParent(choice.id);
  }

  // Shop desk settings lives under Tools when no "home" module is in the header list.
  if (!visible.has("home")) {
    const homePages = seeds.filter((seed) => seed.moduleId === "home" && (input.allowPage ? input.allowPage(seed) : true));
    for (const seed of homePages) {
      const item: MintMenuItem = {
        id: seed.id,
        label: seed.label,
        path: seed.path,
        categoryId: grouped.get("home") ?? "tools",
        moduleId: "home",
        parentId: null,
        blurb: seed.blurb,
      };
      if (matchesQuery(item, undefined, query)) push(item);
    }
  }

  const categories = groups
    .filter((group) => items.some((item) => item.categoryId === group.id))
    .map((group) => ({ id: group.id, label: group.label }));
  if (items.some((item) => item.categoryId === "more") && !categories.some((group) => group.id === "more")) {
    categories.push({ id: "more", label: "More" });
  }
  return { categories, items };
}

export function menuItemSearchLabel(item: MintMenuItem, parentLabel?: string): string {
  if (item.parentId && parentLabel) return `${parentLabel} > ${item.label}`;
  return item.label;
}
