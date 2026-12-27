/**
 * Icon rail + app grid. Visibility lives in `canSeeModule` / `headerTabOpen`:
 * company status, the person's role access, and owner-only tiles.
 * The owner sees every module. Me stays for every signed-in person.
 * The Apps module is drawn as one "Applications" row whose flyout lists its apps
 * (Spreadsheet, Document, Presentation, PDF, Windows, Software, Company Map,
 * Local AI), like Estimate, Job and the other flyouts. Windows still shows only
 * when allowed; Applications is hidden when none of the apps is allowed.
 * Demo mode does not grow a second list.
 */
import {
  APP_MODULES,
  ME_MODULE_ID,
  ORG_CHART_TOOL,
  canSeeModule,
  crokpitLocked,
  headerTabOpen,
  moduleForPath,
  moduleTitle,
  normalizeModuleId,
  toolsForModule,
  withStatus,
  type AppModule,
  type ChromeModule,
  type ModuleStatus,
  type ModuleStatusOverrides,
  type ToolLink,
} from "./modules.ts";
import { SCREENS, canOpenScreen, screenByNo, type RoleGrants } from "./screens.ts";

export type NavViewer = {
  isOwner: boolean;
  isDeveloper: boolean;
  access: Record<string, string>;
  moduleStatus?: ModuleStatusOverrides | null;
  canEnterCrokpit?: boolean;
  role?: string;
  /** Install owner, or Owner/Admin of that owner's shop. */
  installOps?: boolean;
  /** Module ids this company turned off. Words in the menu stay On or Off, not color alone. */
  disabledModules?: ReadonlySet<string>;
  /** Explicit screen grants. One turned-on screen shows that module. */
  grants?: RoleGrants;
};

export type HeaderModule = AppModule & {
  /** Real link. Same rule as the old header (`headerTabOpen`). */
  open: boolean;
  /** CROKPIT is listed only for someone the page allows in. */
  locked: boolean;
  /** Set on a top-level app row (from `expandAppsModule`): the Apps page it opens. */
  page?: NavPage;
};

/** Module ids that have at least one screen explicitly turned on. */
export function grantedModuleIds(grants: RoleGrants | undefined): ReadonlySet<string> {
  const ids = new Set<string>();
  if (!grants) return ids;
  for (const screen of SCREENS) {
    if (grants.screens[screen.no] === true) ids.add(screen.module);
  }
  return ids;
}

/** Modules the old header drew, in that same order. */
export function headerModules(viewer: NavViewer, mods: readonly AppModule[] = APP_MODULES): HeaderModule[] {
  const grantedModules = grantedModuleIds(viewer.grants);
  return withStatus([...mods], viewer.moduleStatus)
    .filter((mod) =>
      canSeeModule(mod, {
        isOwner: viewer.isOwner,
        isDeveloper: viewer.isDeveloper,
        access: viewer.access,
        moduleStatus: viewer.moduleStatus,
        canEnterCrokpit: viewer.canEnterCrokpit === true,
        role: viewer.role,
        installOps: viewer.installOps === true,
        disabledModules: viewer.disabledModules,
        grantedModules,
      }),
    )
    .map((mod) => ({
      ...mod,
      open: headerTabOpen(mod),
      locked: crokpitLocked(mod, viewer),
    }));
}

export type NavGroupId = "work" | "money" | "talk" | "apps" | "tools" | "more";

/**
 * The apps under Applications, in the owner's order. The ids are the Apps page ids
 * (`APP_TOOLS`).
 */
export const APP_ITEM_IDS = [
  "apps-spreadsheet",
  "apps-document",
  "apps-slides",
  "apps-pdf",
  "apps-windows",
  "apps-software",
  "apps-company-map",
  "apps-local-ai",
] as const;

/**
 * What a click on an app row asks for. Spreadsheet, Document and Presentation
 * open a blank file straight away (`new=1`); PDF has no blank, so it opens the
 * file picker (`open=1`). The page drops the flag once it has acted on it.
 */
export const APP_ITEM_SEARCH: Readonly<Record<string, Record<string, string>>> = {
  "apps-spreadsheet": { new: "1" },
  "apps-document": { new: "1" },
  "apps-slides": { new: "1" },
  "apps-pdf": { open: "1" },
};

const APP_ITEM_SET = new Set<string>(APP_ITEM_IDS);

export function isAppItemId(id: string): boolean {
  return APP_ITEM_SET.has(id);
}

/** Sidebar name of the Apps module row. */
export const APPLICATIONS_LABEL = "Applications";

/**
 * The Applications flyout: the allowed Apps pages in the owner's order, each with the
 * click flags its old sidebar row carried (`new=1` blank file, `open=1` picker).
 */
export function applicationPages(appPages: readonly NavPage[]): NavPage[] {
  const byId = new Map(appPages.map((page) => [page.id, page]));
  const out: NavPage[] = [];
  for (const id of APP_ITEM_IDS) {
    const page = byId.get(id);
    if (!page) continue;
    const extra = APP_ITEM_SEARCH[id];
    out.push(extra ? { ...page, search: { ...(page.search ?? {}), ...extra } } : page);
  }
  for (const page of appPages) if (!isAppItemId(page.id)) out.push(page);
  return out;
}

/**
 * Replace the Apps module with one row per Apps page this person may open.
 * `appPages` is the already-allowed list (screen grants, Windows access), so
 * the per-app permission checks stay exactly where they were.
 */
export function expandAppsModule(modules: readonly HeaderModule[], appPages: readonly NavPage[]): HeaderModule[] {
  const apps = modules.find((m) => m.id === "apps");
  if (!apps) return [...modules];
  const byId = new Map(appPages.map((page) => [page.id, page]));
  const rows: HeaderModule[] = [];
  for (const id of APP_ITEM_IDS) {
    const page = byId.get(id);
    if (!page) continue;
    rows.push({
      ...apps,
      id,
      label: page.label,
      title: page.label,
      to: page.to,
      search: APP_ITEM_SEARCH[id],
      blurb: "",
      summary: page.label,
      page,
    });
  }
  const out: HeaderModule[] = [];
  for (const mod of modules) {
    if (mod.id === "apps") out.push(...rows);
    else out.push(mod);
  }
  return out;
}

/** A pinned Apps module pins every app row. */
export function expandAppPins(pins: readonly string[], appIds: readonly string[]): string[] {
  if (!pins.includes("apps")) return [...pins];
  const out: string[] = [];
  for (const id of pins) {
    if (id === "apps") out.push(...appIds);
    else out.push(id);
  }
  return out;
}

/** On an Apps page, the app row it belongs to (else the module id unchanged). */
export function appItemActiveId(activeId: string | null, pathname: string, appPages: readonly NavPage[]): string | null {
  if (activeId !== "apps") return activeId;
  const path = pathname.replace(/\/+$/, "") || "/";
  for (const page of appPages) {
    if (isAppItemId(page.id) && (path === page.to || path.startsWith(`${page.to}/`))) return page.id;
  }
  return activeId;
}

/** Rail groups. Named modules stay in the order the owner approved; the rest follow so nothing the header showed disappears. */
export const NAV_RAIL_GROUPS: readonly { id: NavGroupId; label: string; ids: readonly string[] }[] = [
  { id: "work", label: "Work", ids: ["estimate", "job", "engineering", "time", "labor", "recruit", "manufacture", "receiving", "shipping"] },
  { id: "money", label: "Money", ids: ["account", "expense", "material", "report"] },
  { id: "talk", label: "Talk", ids: ["chat", "mail", "crm"] },
  { id: "tools", label: "Tools", ids: ["apps", "storage", "diagnostics", "crok"] },
];

/** Corner dot for beta / not-yet-live. It is absolute, so it never widens the rail. */
export function showsStatusDot(status: ModuleStatus): boolean {
  return status === "beta" || status === "planned" || status === "in_progress";
}

export function showsBetaBadge(status: ModuleStatus): boolean {
  return status === "beta";
}

export function moduleBlurb(mod: Pick<AppModule, "blurb" | "summary">): string {
  const blurb = (mod.blurb || "").trim();
  return blurb || (mod.summary || "").trim();
}

/** Me sits at the bottom of the rail, not in a pin group. */
export function railCandidates(mods: readonly HeaderModule[]): HeaderModule[] {
  return mods.filter((m) => m.id !== ME_MODULE_ID && m.rail !== false);
}

const PINNABLE = new Set(APP_MODULES.map((m) => m.id).filter((id) => id !== ME_MODULE_ID));

export function knownPinId(id: string): boolean {
  return PINNABLE.has(normalizeModuleId(id));
}

/**
 * null means "never chosen" — pin every module this person can see.
 * An array is an explicit set (empty means they unpinned everything).
 * Order follows `visibleIds` (the header order), not whatever was stored.
 */
export function resolvePins(stored: readonly string[] | null | undefined, visibleIds: readonly string[]): string[] {
  const visible = new Set(visibleIds);
  if (stored == null) return visibleIds.filter((id) => id !== ME_MODULE_ID);
  const chosen = new Set<string>();
  for (const raw of stored) {
    const id = normalizeModuleId(String(raw));
    if (!visible.has(id) || id === ME_MODULE_ID) continue;
    chosen.add(id);
  }
  return visibleIds.filter((id) => chosen.has(id));
}

export function pinsEqual(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((id, i) => id === b[i]);
}

export function togglePin(pins: readonly string[], id: string, visibleIds: readonly string[]): string[] {
  const nid = normalizeModuleId(id);
  const current = resolvePins(pins, visibleIds);
  if (!visibleIds.includes(nid) || nid === ME_MODULE_ID) return current;
  if (current.includes(nid)) return current.filter((x) => x !== nid);
  return resolvePins([...current, nid], visibleIds);
}

export type RailEntry = { id: string; temporary: boolean };

/** Pinned modules, plus the open module when it is not pinned (it leaves when you navigate away). */
export function railEntries(
  pins: readonly string[],
  visibleIds: readonly string[],
  activeId: string | null,
): RailEntry[] {
  const visible = new Set(visibleIds);
  const pinned = new Set(pins.filter((id) => visible.has(id)));
  const entries: RailEntry[] = visibleIds.filter((id) => pinned.has(id)).map((id) => ({ id, temporary: false }));
  if (activeId && activeId !== ME_MODULE_ID && visible.has(activeId) && !pinned.has(activeId)) {
    const order = new Map(visibleIds.map((id, i) => [id, i]));
    return [...entries, { id: activeId, temporary: true }].sort(
      (a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0),
    );
  }
  return entries;
}

export function groupRail<T extends { id: string }>(
  items: readonly T[],
): { id: NavGroupId; label: string; items: T[] }[] {
  const byId = new Map(items.map((item) => [item.id, item]));
  const used = new Set<string>();
  const groups: { id: NavGroupId; label: string; items: T[] }[] = [];
  for (const group of NAV_RAIL_GROUPS) {
    if (group.id === "tools") {
      // Applications (the Apps module) is its own block, just above Tools.
      const apps = byId.get("apps");
      if (apps) {
        used.add("apps");
        groups.push({ id: "apps", label: "Apps", items: [apps] });
      }
    }
    // Applications already went into its own Apps block above.
    const list = group.ids.filter((id) => !(group.id === "tools" && id === "apps")).map((id) => byId.get(id)).filter((item): item is T => Boolean(item));
    for (const item of list) used.add(item.id);
    if (list.length) groups.push({ id: group.id, label: group.label, items: list });
  }
  const more = items.filter((item) => !used.has(item.id));
  if (more.length) groups.push({ id: "more", label: "More", items: more });
  return groups;
}

/**
 * The sidebar's module list, grouped with a divider between groups. The Classic
 * rail, the phone drawer, and the Mint start menu all render this, so the
 * three can never list different modules or a different order.
 * `me` is the Me button Classic puts under the list (null when Me is hidden).
 */
export type SidebarMenuGroup = { id: NavGroupId; label: string; items: RailEntry[] };

export function sidebarMenuGroups(
  modules: readonly HeaderModule[],
  pins: readonly string[],
  activeId: string | null,
  /** The Apps sub-pages this person may open. They fill the Applications flyout. */
  appPages: readonly NavPage[] = [],
): { groups: SidebarMenuGroup[]; me: HeaderModule | null; lookup: Map<string, HeaderModule> } {
  const apps = applicationPages(appPages);
  const shown = modules
    .filter((m) => m.id !== "apps" || apps.length > 0)
    .map((m) => (m.id === "apps" ? { ...m, label: APPLICATIONS_LABEL, title: APPLICATIONS_LABEL } : m));
  // A pin saved for one app row (before Applications) keeps Applications pinned.
  const appPinned = pins.some((id) => isAppItemId(normalizeModuleId(String(id))));
  const pinList = appPinned && !pins.includes("apps") ? [...pins, "apps"] : pins;
  const visible = railCandidates(shown).map((m) => m.id);
  const groups = groupRail(railEntries(pinList, visible, activeId)).map((group) => ({
    id: group.id,
    label: group.label,
    items: group.items.map((entry) => ({ id: entry.id, temporary: entry.temporary })),
  }));
  return {
    groups,
    me: modules.find((m) => m.id === ME_MODULE_ID) ?? null,
    lookup: new Map(shown.map((m) => [m.id, m])),
  };
}

/** Label the sidebar shows for a module (CROKPIT keeps its full name). */
export function sidebarModuleLabel(mod: Pick<AppModule, "id" | "label" | "title">): string {
  return displayModuleName(mod);
}

/** A sub-page's link, query included. */
export function navPageHref(page: Pick<NavPage, "to" | "search">): string {
  if (!page.search || !Object.keys(page.search).length) return page.to;
  return `${page.to}?${new URLSearchParams(page.search).toString()}`;
}

const PIN_ID = /^[a-z0-9-]{1,40}$/;

/** null = default (all pinned). Throws when the payload is not a list. */
export function parsePinList(input: unknown): string[] | null {
  if (input == null) return null;
  if (!Array.isArray(input)) throw new Error("Pins must be a list.");
  if (input.length > 40) throw new Error("Too many pins.");
  const out: string[] = [];
  for (const item of input) {
    if (typeof item !== "string" || !PIN_ID.test(item)) throw new Error("Unknown pin.");
    out.push(normalizeModuleId(item));
  }
  return out;
}

/** Drop ids that are not pinnable modules. Keeps the first of any duplicate. */
export function sanitizePins(ids: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of ids) {
    const id = normalizeModuleId(raw);
    if (!knownPinId(id) || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

export function parsePinPayload(input: unknown): string[] {
  const body = input && typeof input === "object" ? (input as { ids?: unknown }).ids : input;
  const list = parsePinList(body);
  if (!list) throw new Error("Pins must be a list.");
  return sanitizePins(list);
}

export const NAV_PINS_STORAGE_KEY = "crok.nav-pins.v1";

/**
 * Desktop icon rail.
 * Collapsed was 64px (w-16); 52px is 18.75% narrower.
 * With labels it was 220px; 184px is about 16% narrower.
 * Phone layout does not use these.
 */
export const NAV_RAIL_COLLAPSED_PX = 52;
export const NAV_RAIL_EXPANDED_PX = 184;

/** Desktop rail starts at Tailwind's `md` breakpoint. Below that the offset is 0. */
export const NAV_RAIL_DESKTOP_MQ = "(min-width: 768px)";

/**
 * Width the shell reserves for the menu. Phone is 0. Hover and focus do not
 * change it: the panel may overlay, but the column stays put.
 */
export function navRailOffsetPx(desktop: boolean, pinned: boolean): number {
  if (!desktop) return 0;
  return pinned ? NAV_RAIL_EXPANDED_PX : NAV_RAIL_COLLAPSED_PX;
}

/** This browser's copy of "keep the left menu open". "1" open, "0" closed. */
export const NAV_MENU_PIN_STORAGE_KEY = "crok.nav-menu-pin.v1";

export function readMenuPinJson(raw: string | null): boolean | null {
  if (raw == null) return null;
  const v = raw.trim().toLowerCase();
  if (v === "1" || v === "true") return true;
  if (v === "0" || v === "false") return false;
  return null;
}

/** A saved server row wins. Until then, this browser's copy. null means closed. */
export function chooseMenuPinSource(
  server: { pinned: boolean | null; saved: boolean } | null | undefined,
  local: boolean | null,
): boolean | null {
  if (server?.saved && typeof server.pinned === "boolean") return server.pinned;
  return local;
}

export function resolveMenuPin(stored: boolean | null | undefined): boolean {
  return stored === true;
}

export function parseMenuPinPayload(input: unknown): boolean {
  const pinned = input && typeof input === "object" ? (input as { pinned?: unknown }).pinned : input;
  if (typeof pinned !== "boolean") throw new Error("Menu pin must be true or false.");
  return pinned;
}

export function readPinJson(raw: string | null): string[] | null {
  if (raw == null || raw.trim() === "") return null;
  try {
    return parsePinList(JSON.parse(raw));
  } catch {
    return null;
  }
}

/** A saved server row wins. Until then, this browser's copy. null means the default. */
export function choosePinSource(
  server: { ids: string[] | null; saved: boolean } | null | undefined,
  local: string[] | null,
): string[] | null {
  if (server?.saved) return server.ids;
  return local;
}

export function initialsFromName(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return "";
  if (parts.length === 1) return parts[0].slice(0, 1).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

/** Rail and grid name. CROKPIT keeps the word people already know; other caps labels use title case. */
export function displayModuleName(mod: Pick<AppModule, "id" | "label" | "title">): string {
  if (mod.id === "crok") return "CROKPIT";
  return moduleTitle(mod);
}

/** Tile color for the app grid. Fixed so a palette change does not wash the tiles out. */
export const MODULE_TILE: Record<string, string> = {
  me: "#c46a3a",
  estimate: "#c46a3a",
  job: "#b4532a",
  engineering: "#4d6270",
  time: "#c4893a",
  labor: "#3e6a7a",
  recruit: "#a85a4a",
  manufacture: "#8a6a4a",
  receiving: "#4a6a62",
  shipping: "#5a5368",
  account: "#3d6b4f",
  expense: "#6b5a3d",
  material: "#8a5a2a",
  report: "#3d5c56",
  chat: "#3d5c6b",
  mail: "#6b3d4a",
  crm: "#5a4a6b",
  surveys: "#3e5a6e",
  banners: "#7a3d45",
  apps: "#3d4a6b",
  storage: "#5c5346",
  diagnostics: "#3a4650",
  crok: "#3a322b",
};

export function tileColor(id: string): string {
  return MODULE_TILE[id] ?? "#5c5346";
}

/**
 * Which module the rail should mark current.
 * Mail opens the inbox, which `moduleForPath` files under Me.
 * The rail follows the module you opened.
 */
export function activeModuleId(
  pathname: string,
  searchStr: string,
  mods: readonly Pick<AppModule, "id" | "to" | "search">[],
): string | null {
  if (pathname === "/" || pathname === "/settings") return null;
  const visible = new Set(mods.map((m) => m.id));
  // Diagnostics is its own rail item, between Sandbox and CROKPIT.
  if (pathname.startsWith("/diagnostics")) return visible.has("diagnostics") ? "diagnostics" : null;
  if (visible.has("mail") && (pathname === "/me/inbox" || pathname.startsWith("/me/inbox/"))) return "mail";
  const chrome = moduleForPath(pathname);
  if (chrome === "keep") return null;
  return visible.has(chrome) ? chrome : null;
}

/** Sub-pages that used to be the top text tabs. Windows stays off unless this company and this person may open it. */
export function shellTools(
  mod: ChromeModule,
  opts: { windowsShown: boolean; crokpitShut: boolean },
): ToolLink[] {
  if (mod === "crok" && opts.crokpitShut) return [ORG_CHART_TOOL];
  return toolsForModule(mod).filter((tool) => tool.id !== "apps-windows" || opts.windowsShown);
}

/** A screen that used to be a text tab. The rail and the grid are where it lives now. */
export type NavPage = {
  id: string;
  label: string;
  /** Path without a query string. */
  to: string;
  search?: Record<string, string>;
  screenNo?: number;
};

const PAGE_MODULES = new Set<string>([
  "me",
  "estimate",
  "expense",
  "crok",
  "storage",
  "apps",
  "diagnostics",
  "chat",
  "job",
  "time",
  "labor",
  "report",
  "account",
  "crm",
  "recruit",
]);

function searchFromTo(to: string): { path: string; search?: Record<string, string> } {
  const q = to.indexOf("?");
  if (q < 0) return { path: to };
  const search: Record<string, string> = {};
  for (const [key, value] of new URLSearchParams(to.slice(q + 1))) search[key] = value;
  return { path: to.slice(0, q), search: Object.keys(search).length ? search : undefined };
}

/** Every old text tab for this module, in the same order. Empty when the module has no sub-pages. */
export function modulePages(
  moduleId: string,
  opts: { windowsShown: boolean; crokpitShut: boolean },
): NavPage[] {
  if (!PAGE_MODULES.has(moduleId)) return [];
  const pages: NavPage[] = [];
  for (const tool of shellTools(moduleId as ChromeModule, opts)) {
    if (!tool.to || tool.action === "print" || tool.action === "noop") continue;
    const { path, search } = searchFromTo(tool.to);
    pages.push({ id: tool.id, label: tool.label, to: path, search, screenNo: tool.screenNo });
  }
  return pages;
}

/** Whether this sub-page is the one on screen. Home links do not swallow their children. */
export function pageIsCurrent(page: Pick<NavPage, "id" | "to" | "search">, pathname: string, searchStr: string): boolean {
  const params = new URLSearchParams(searchStr.startsWith("?") ? searchStr.slice(1) : searchStr);
  if (page.to === "/desk") {
    if (pathname !== "/desk") return false;
    if ((params.get("pane") ?? "") !== (page.search?.pane ?? "")) return false;
    const section = params.get("section") ?? "";
    const want = page.search?.section ?? "";
    if (want) return section === want;
    return section !== "org";
  }
  if (page.to === "/me") return pathname === "/me" || pathname === "/me/";
  if (page.to === "/apps") return pathname === "/apps" || pathname === "/apps/";
  if (page.to === "/diagnostics") return pathname === "/diagnostics" || pathname === "/diagnostics/";
  if (page.search) {
    for (const [key, value] of Object.entries(page.search)) {
      if (params.get(key) !== value) return false;
    }
  }
  return pathname === page.to || pathname.startsWith(`${page.to}/`);
}

/** The module's own list, not a sub-page. Purchasing also checks its query. */
export function moduleSelfCurrent(
  mod: Pick<AppModule, "to" | "search">,
  pathname: string,
  searchStr: string,
): boolean {
  if (!mod.to || pathname !== mod.to) return false;
  if (!mod.search) return true;
  const params = new URLSearchParams(searchStr.startsWith("?") ? searchStr.slice(1) : searchStr);
  return Object.entries(mod.search).every(([key, value]) => params.get(key) === String(value));
}

/** Same screen gate the shell used when it drew sub-pages inline. */
export function pageAllowedFor(
  page: NavPage,
  viewer: {
    isOwner: boolean;
    isDeveloper: boolean;
    role?: string;
    access: Record<string, string>;
    grants: RoleGrants;
    installOps?: boolean;
  },
): boolean {
  if (!page.screenNo) return true;
  const screen = screenByNo(page.screenNo);
  if (!screen) return viewer.isDeveloper;
  return canOpenScreen(viewer, screen);
}

export function typingTarget(target: EventTarget | null): boolean {
  if (!target || !(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  if (target.isContentEditable) return true;
  return Boolean(target.closest("[contenteditable='true']"));
}
