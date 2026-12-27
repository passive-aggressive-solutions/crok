/**
 * Per-person desktop style. Classic is today's desk and the default.
 * Mint changes how CROK launches and switches pages. Module behavior stays.
 * Illustrated keeps the Classic desk and swaps the look: bright surfaces,
 * slate blue, teal and coral accents, soft cards (html[data-look="illustrated"]).
 *
 * Stored on the existing user_home_prefs.layout JSON under "desktop".
 * No new column. The homepage save copies this key back (HOME_LAYOUT_WRITE_SQL).
 *
 * The company default for people who join later is one row on company_module
 * (module_id desktop-default, volume JSON). That table already holds shop-wide
 * flags. No new column. People who already have a style keep it.
 */
import {
  PAGE_SPLIT_EMBED_CAP,
  SPLIT_SAME_ID,
  hrefWithSplit,
  pagePath,
  sanitizeSplitList,
  sanitizeSplitPath,
} from "./page-split-core.ts";

export const DESKTOP_STYLES = ["classic", "mint", "illustrated"] as const;
export type DesktopStyle = (typeof DESKTOP_STYLES)[number];

export const DESKTOP_LAYOUT_KEY = "desktop";
export const FAVORITE_MAX = 8;
export const WORKSPACE_MAX = 4;
export const WORKSPACE_NAME_MAX = 24;
export const LAUNCHER_COLS = 6;
export const LAUNCHER_ROWS = 4;
export const LAUNCHER_MAX = 24;
export const LAUNCHER_NAME_MAX = 40;

/**
 * Shop-wide default for people who join after it is saved.
 * company_module.volume holds `{ style, since }`. Status stays null so the
 * modules screen does not list this row.
 */
export const DESKTOP_COMPANY_MODULE_ID = "desktop-default";

/** Passed only when a caller already resolved a company default. Classic otherwise. */
export const DESKTOP_COMPANY_DEFAULT: DesktopStyle | null = null;

const FAVORITE_ID = /^[a-z0-9-]{1,40}$/;

/** One saved desk: the main page plus the extra panes beside it. */
export type DeskWorkspace = {
  id: string;
  name: string;
  /** Page path with no split chrome. Empty until this desk has been used. */
  main: string;
  panes: string[];
  /** Pane index, or null when the main page has focus. */
  focus: number | null;
  /** True when this desk is showing the desktop. */
  desktop: boolean;
};

/** An icon on the Mint desktop. `name` empty uses the module title. */
export type DeskLauncher = {
  id: string;
  moduleId: string;
  name: string;
  col: number;
  row: number;
};

export type DesktopPrefs = {
  style: DesktopStyle;
  favorites: string[];
  workspaces: DeskWorkspace[];
  /** Id of the workspace this person is on. */
  active: string;
  launchers: DeskLauncher[];
};

export function defaultWorkspaces(): DeskWorkspace[] {
  return [blankWorkspace("1", false), blankWorkspace("2", true)];
}

function blankWorkspace(id: string, desktop: boolean): DeskWorkspace {
  return { id, name: id, main: "", panes: [], focus: null, desktop };
}

export const DEFAULT_DESKTOP_PREFS: DesktopPrefs = {
  style: "classic",
  favorites: [],
  workspaces: defaultWorkspaces(),
  active: "1",
  launchers: [],
};

function recordOf(raw: unknown): Record<string, unknown> | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  return raw as Record<string, unknown>;
}

export function isDesktopStyle(value: unknown): value is DesktopStyle {
  return value === "classic" || value === "mint" || value === "illustrated";
}

/**
 * A saved style wins. A missing style uses the company default when one is
 * passed. Anything else is Classic.
 */
export function resolveDesktopStyle(stored: unknown, companyDefault: DesktopStyle | null): DesktopStyle {
  const record = recordOf(stored);
  if (record && isDesktopStyle(record.style)) return record.style;
  if (companyDefault === "mint") return "mint";
  return "classic";
}

export function sanitizeFavoriteId(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const id = raw.trim();
  if (!FAVORITE_ID.test(id) || id === SPLIT_SAME_ID) return null;
  return id;
}

/** A style this person saved. Missing means they have not chosen. */
export function explicitDesktopStyle(raw: unknown): DesktopStyle | null {
  const record = recordOf(raw);
  if (record && isDesktopStyle(record.style)) return record.style;
  return null;
}

const WORKSPACE_ID = /^[a-z0-9]{1,8}$/;
const LAUNCHER_ID = /^[a-z0-9-]{1,24}$/;

function cleanName(raw: unknown, max: number): string {
  if (typeof raw !== "string") return "";
  return raw.trim().replace(/\s+/g, " ").slice(0, max);
}

function parseWorkspace(raw: unknown): DeskWorkspace | null {
  const record = recordOf(raw);
  if (!record || typeof record.id !== "string" || !WORKSPACE_ID.test(record.id)) return null;
  const name = cleanName(record.name, WORKSPACE_NAME_MAX) || record.id;
  const main = typeof record.main === "string" ? sanitizeSplitPath(record.main) ?? "" : "";
  const panes = Array.isArray(record.panes)
    ? sanitizeSplitList(record.panes.filter((item): item is string => typeof item === "string")).slice(0, PAGE_SPLIT_EMBED_CAP)
    : [];
  const focus =
    typeof record.focus === "number" && Number.isInteger(record.focus) && record.focus >= 0 && record.focus < panes.length
      ? record.focus
      : null;
  return { id: record.id, name, main, panes, focus, desktop: record.desktop === true };
}

export function parseWorkspaces(raw: unknown): DeskWorkspace[] {
  if (!Array.isArray(raw) || raw.length === 0) return defaultWorkspaces();
  const out: DeskWorkspace[] = [];
  for (const item of raw) {
    const workspace = parseWorkspace(item);
    if (!workspace || out.some((row) => row.id === workspace.id)) continue;
    out.push(workspace);
    if (out.length >= WORKSPACE_MAX) break;
  }
  return out.length > 0 ? out : defaultWorkspaces();
}

export function parseActiveWorkspace(raw: unknown, workspaces: readonly DeskWorkspace[]): string {
  if (typeof raw === "string" && workspaces.some((workspace) => workspace.id === raw)) return raw;
  return workspaces[0]?.id ?? "1";
}

function cellTaken(list: readonly DeskLauncher[], col: number, row: number, skip: number): boolean {
  return list.some((item, index) => index !== skip && item.col === col && item.row === row);
}

function firstFreeCell(list: readonly DeskLauncher[], skip = -1): { col: number; row: number } | null {
  for (let row = 0; row < LAUNCHER_ROWS; row += 1) {
    for (let col = 0; col < LAUNCHER_COLS; col += 1) {
      if (!cellTaken(list, col, row, skip)) return { col, row };
    }
  }
  return null;
}

function parseLauncher(raw: unknown): DeskLauncher | null {
  const record = recordOf(raw);
  if (!record || typeof record.id !== "string" || !LAUNCHER_ID.test(record.id)) return null;
  const moduleId = sanitizeFavoriteId(record.moduleId);
  if (!moduleId) return null;
  const col = typeof record.col === "number" && Number.isInteger(record.col) ? record.col : 0;
  const row = typeof record.row === "number" && Number.isInteger(record.row) ? record.row : 0;
  return {
    id: record.id,
    moduleId,
    name: cleanName(record.name, LAUNCHER_NAME_MAX),
    col: Math.min(LAUNCHER_COLS - 1, Math.max(0, col)),
    row: Math.min(LAUNCHER_ROWS - 1, Math.max(0, row)),
  };
}

/** Drop unknown rows, then move a later icon off a cell that is already taken. */
export function parseLaunchers(raw: unknown): DeskLauncher[] {
  if (!Array.isArray(raw)) return [];
  const out: DeskLauncher[] = [];
  for (const item of raw) {
    const launcher = parseLauncher(item);
    if (!launcher || out.some((row) => row.id === launcher.id || row.moduleId === launcher.moduleId)) continue;
    if (cellTaken(out, launcher.col, launcher.row, -1)) {
      const spot = firstFreeCell(out);
      if (!spot) break;
      launcher.col = spot.col;
      launcher.row = spot.row;
    }
    out.push(launcher);
    if (out.length >= LAUNCHER_MAX) break;
  }
  return out;
}

export function parseDesktopPrefs(raw: unknown, companyDefault: DesktopStyle | null = null): DesktopPrefs {
  const record = recordOf(raw);
  const favorites: string[] = [];
  if (record && Array.isArray(record.favorites)) {
    for (const item of record.favorites) {
      const id = sanitizeFavoriteId(item);
      if (!id || favorites.includes(id)) continue;
      favorites.push(id);
      if (favorites.length >= FAVORITE_MAX) break;
    }
  }
  const workspaces = parseWorkspaces(record?.workspaces);
  return {
    style: resolveDesktopStyle(record, companyDefault),
    favorites,
    workspaces,
    active: parseActiveWorkspace(record?.active, workspaces),
    launchers: parseLaunchers(record?.launchers),
  };
}

export type CompanyDesktopDefault = {
  style: DesktopStyle;
  /** ISO time. People created before this keep Classic unless they picked a style. */
  since: string | null;
};

export function companyDesktopVolume(style: DesktopStyle, since: string): string {
  return JSON.stringify({ style, since });
}

export function parseCompanyDesktopVolume(raw: unknown): CompanyDesktopDefault {
  if (typeof raw !== "string" || !raw.trim()) return { style: "classic", since: null };
  try {
    const value = JSON.parse(raw) as unknown;
    const record = recordOf(value);
    const style = record && isDesktopStyle(record.style) ? record.style : "classic";
    const since = record && typeof record.since === "string" && record.since.trim() ? record.since.trim() : null;
    return { style, since };
  } catch {
    return { style: "classic", since: null };
  }
}

function parseTime(value: string | null): number | null {
  if (!value) return null;
  let iso = value.trim();
  if (iso.includes(" ") && !iso.includes("T")) iso = iso.replace(" ", "T");
  iso = iso.replace(/([+-]\d{2})$/, "$1:00");
  const time = Date.parse(iso);
  return Number.isFinite(time) ? time : null;
}

/**
 * A saved style wins. A person created at or after the company default was
 * saved, who has not chosen, gets that default. Everyone else stays on Classic.
 */
export function desktopStyleForAccount(input: {
  storedStyle: DesktopStyle | null;
  createdAt: string | null;
  companyStyle: DesktopStyle;
  companySince: string | null;
}): DesktopStyle {
  if (input.storedStyle != null) return input.storedStyle;
  if (input.companyStyle !== "mint") return "classic";
  const since = parseTime(input.companySince);
  const created = parseTime(input.createdAt);
  if (since == null || created == null || created < since) return "classic";
  return "mint";
}

export const DESKTOP_COMPANY_READ_SQL =
  `select volume from company_module where module_id = $1 limit 1`;

/** $1 module id, $2 volume JSON. Status is left null so this row stays off the modules screen. */
export const DESKTOP_COMPANY_WRITE_SQL = `insert into company_module (module_id, volume, installed, ready)
values ($1, $2, true, false)
on conflict (module_id) do update set volume = excluded.volume, installed = true`;

export function sameWorkspaceLayouts(left: readonly DeskWorkspace[], right: readonly DeskWorkspace[]): boolean {
  if (left.length !== right.length) return false;
  return left.every((workspace, index) => {
    const other = right[index];
    if (!other) return false;
    return (
      workspace.id === other.id &&
      workspace.name === other.name &&
      workspace.main === other.main &&
      workspace.desktop === other.desktop &&
      workspace.focus === other.focus &&
      workspace.panes.join("\n") === other.panes.join("\n")
    );
  });
}

export function withWorkspaceLayout(
  list: readonly DeskWorkspace[],
  id: string,
  layout: Pick<DeskWorkspace, "main" | "panes" | "focus" | "desktop">,
): DeskWorkspace[] {
  return list.map((workspace) => (workspace.id === id ? { ...workspace, ...layout, id: workspace.id, name: workspace.name } : workspace));
}

export function captureWorkspaceLayout(input: {
  pathname: string;
  search: string;
  hash?: string;
  panes: readonly string[];
  focus: number | null;
  desktop: boolean;
}): Pick<DeskWorkspace, "main" | "panes" | "focus" | "desktop"> {
  const main = sanitizeSplitPath(pagePath(input.pathname, input.search, input.hash ?? "")) ?? "";
  const panes = sanitizeSplitList(input.panes).slice(0, PAGE_SPLIT_EMBED_CAP);
  const focus = input.focus != null && input.focus >= 0 && input.focus < panes.length ? input.focus : null;
  return { main, panes, focus, desktop: input.desktop === true };
}

/** Address for a workspace. An unused desk opens Me, and the caller shows the desktop. */
export function workspaceHref(workspace: Pick<DeskWorkspace, "main" | "panes">): string {
  const main = workspace.main ? sanitizeSplitPath(workspace.main) : null;
  const base = main ?? "/me";
  const url = new URL(base, "https://crok.invalid");
  return hrefWithSplit(url.pathname, url.search, url.hash, workspace.panes);
}

/** Next workspace. Stays put at either end. */
export function stepWorkspaceId(ids: readonly string[], active: string, direction: 1 | -1): string | null {
  const at = ids.indexOf(active);
  if (at < 0) return ids[0] ?? null;
  const next = at + direction;
  if (next < 0 || next >= ids.length) return null;
  return ids[next] ?? null;
}

export function addWorkspace(list: readonly DeskWorkspace[]): DeskWorkspace[] {
  if (list.length >= WORKSPACE_MAX) return list.slice();
  const id = ["1", "2", "3", "4"].find((candidate) => !list.some((workspace) => workspace.id === candidate));
  if (!id) return list.slice();
  return [...list, blankWorkspace(id, true)];
}

export function removeWorkspace(
  list: readonly DeskWorkspace[],
  id: string,
  active: string,
): { workspaces: DeskWorkspace[]; active: string } {
  if (list.length <= 1 || !list.some((workspace) => workspace.id === id)) return { workspaces: list.slice(), active };
  const index = list.findIndex((workspace) => workspace.id === id);
  const workspaces = list.filter((workspace) => workspace.id !== id);
  if (active !== id && workspaces.some((workspace) => workspace.id === active)) return { workspaces, active };
  const neighbor = workspaces[Math.max(0, index - 1)] ?? workspaces[0];
  return { workspaces, active: neighbor?.id ?? active };
}

export function renameWorkspace(list: readonly DeskWorkspace[], id: string, name: string): DeskWorkspace[] {
  const clean = cleanName(name, WORKSPACE_NAME_MAX);
  if (!clean) return list.slice();
  const current = list.find((workspace) => workspace.id === id);
  if (!current || current.name === clean) return list.slice();
  return list.map((workspace) => (workspace.id === id ? { ...workspace, name: clean } : workspace));
}

function nextLauncherId(list: readonly DeskLauncher[]): string {
  for (let n = 1; n < 1000; n += 1) {
    const id = `l${n}`;
    if (!list.some((item) => item.id === id)) return id;
  }
  return `l${list.length + 1}`;
}

export function addLauncher(list: readonly DeskLauncher[], moduleId: string): DeskLauncher[] {
  const id = sanitizeFavoriteId(moduleId);
  if (!id || list.some((item) => item.moduleId === id) || list.length >= LAUNCHER_MAX) return list.slice();
  const spot = firstFreeCell(list);
  if (!spot) return list.slice();
  return [...list, { id: nextLauncherId(list), moduleId: id, name: "", col: spot.col, row: spot.row }];
}

export function removeLauncher(list: readonly DeskLauncher[], id: string): DeskLauncher[] {
  if (!list.some((item) => item.id === id)) return list.slice();
  return list.filter((item) => item.id !== id);
}

export function renameLauncher(list: readonly DeskLauncher[], id: string, name: string): DeskLauncher[] {
  const clean = cleanName(name, LAUNCHER_NAME_MAX);
  const current = list.find((item) => item.id === id);
  if (!current || current.name === clean) return list.slice();
  return list.map((item) => (item.id === id ? { ...item, name: clean } : item));
}

export function moveLauncher(list: readonly DeskLauncher[], id: string, col: number, row: number): DeskLauncher[] {
  if (!Number.isInteger(col) || !Number.isInteger(row)) return list.slice();
  if (col < 0 || row < 0 || col >= LAUNCHER_COLS || row >= LAUNCHER_ROWS) return list.slice();
  const index = list.findIndex((item) => item.id === id);
  if (index < 0) return list.slice();
  const current = list[index]!;
  if (current.col === col && current.row === row) return list.slice();
  const other = list.findIndex((item, itemIndex) => itemIndex !== index && item.col === col && item.row === row);
  const next = list.map((item) => ({ ...item }));
  next[index] = { ...current, col, row };
  if (other >= 0) next[other] = { ...list[other]!, col: current.col, row: current.row };
  return next;
}

/** Icons for modules this person may open. Others stay stored and stay hidden. */
export function visibleLaunchers(launchers: readonly DeskLauncher[], allowed: ReadonlySet<string>): DeskLauncher[] {
  return launchers.filter((item) => allowed.has(item.moduleId));
}

export function toggleFavorite(favorites: readonly string[], id: string): string[] {
  const clean = sanitizeFavoriteId(id);
  const keep = favorites.filter((item) => sanitizeFavoriteId(item) === item);
  if (!clean) return keep;
  if (keep.includes(clean)) return keep.filter((item) => item !== clean);
  if (keep.length >= FAVORITE_MAX) return keep;
  return [...keep, clean];
}

export const DESKTOP_PREFS_READ_SQL =
  `select (layout -> '${DESKTOP_LAYOUT_KEY}')::text as desktop from user_home_prefs where user_id = $1 limit 1`;

/** $1 user, $2 layout jsonb used only when the row is new, $3 prefs jsonb. */
export const DESKTOP_PREFS_WRITE_SQL = `insert into user_home_prefs (user_id, layout, updated_at)
values ($1, jsonb_set($2::jsonb, '{${DESKTOP_LAYOUT_KEY}}', $3::jsonb, true), now())
on conflict (user_id) do update set
  layout = jsonb_set(user_home_prefs.layout, '{${DESKTOP_LAYOUT_KEY}}', $3::jsonb, true),
  updated_at = now()
returning (layout -> '${DESKTOP_LAYOUT_KEY}')::text as desktop`;

export type { MintCategory, MintMenuItem } from "./nav-menu.ts";
export { mintCatalog } from "./nav-menu.ts";

export type DeskWindowKind = "page" | "pane" | "popout";

export type DeskWindow = {
  id: string;
  kind: DeskWindowKind;
  title: string;
  moduleId: string | null;
  paneIndex: number | null;
};

export function buildDeskWindows(input: {
  main: { title: string; moduleId: string | null };
  panes: readonly { title: string; moduleId: string | null }[];
  popouts: readonly { id: string; title: string }[];
}): DeskWindow[] {
  const windows: DeskWindow[] = [
    {
      id: "main",
      kind: "page",
      title: input.main.title.trim() || "This page",
      moduleId: input.main.moduleId,
      paneIndex: null,
    },
  ];
  input.panes.forEach((pane, index) => {
    windows.push({
      id: `pane-${index}`,
      kind: "pane",
      title: pane.title.trim() || `Page ${index + 2}`,
      moduleId: pane.moduleId,
      paneIndex: index,
    });
  });
  for (const pop of input.popouts) {
    const id = pop.id.trim();
    if (!id) continue;
    windows.push({
      id: `pop-${id}`,
      kind: "popout",
      title: pop.title.trim() || "Window",
      moduleId: null,
      paneIndex: null,
    });
  }
  return windows;
}

export type WindowMenuEntry = {
  id: string;
  label: string;
  hidden: boolean;
  /** Where this window moves. Omitted for pin and close. */
  moveTo?: "main" | number;
};

/** Items the person can use. Hidden rows are left out of the menu. */
export function windowMenuEntries(
  win: DeskWindow,
  paneCount: number,
  favorites: readonly string[],
): WindowMenuEntry[] {
  const pinned = win.moduleId != null && favorites.includes(win.moduleId);
  const entries: WindowMenuEntry[] = [
    { id: pinned ? "unpin" : "pin", label: pinned ? "Unpin" : "Pin", hidden: win.moduleId == null },
    { id: "close", label: "Close", hidden: win.kind === "page" },
  ];
  if (win.kind === "popout") return entries;
  if (win.kind === "pane" && win.paneIndex != null) {
    entries.push({ id: "move-main", label: "Move to main page", hidden: false, moveTo: "main" });
    for (let index = 0; index < paneCount; index += 1) {
      if (index === win.paneIndex) continue;
      entries.push({
        id: `move-pane-${index}`,
        label: `Move to pane ${index + 2}`,
        hidden: false,
        moveTo: index,
      });
    }
    return entries;
  }
  for (let index = 0; index < paneCount; index += 1) {
    entries.push({
      id: `move-pane-${index}`,
      label: `Move to pane ${index + 2}`,
      hidden: false,
      moveTo: index,
    });
  }
  return entries;
}

export function windowPointerAction(kind: DeskWindowKind, button: number): "focus" | "close" | "menu" | "ignore" {
  if (button === 2) return "menu";
  if (button === 1) return kind === "page" ? "ignore" : "close";
  if (button === 0) return "focus";
  return "ignore";
}

export function cycleWindowId(ids: readonly string[], focusedId: string | null, direction: 1 | -1): string | null {
  if (ids.length === 0) return null;
  const at = focusedId ? ids.indexOf(focusedId) : -1;
  const start = at >= 0 ? at : direction > 0 ? -1 : 0;
  const next = (start + direction + ids.length) % ids.length;
  return ids[next] ?? null;
}

export type DesktopKeyAction =
  | "menu"
  | "cycle-next"
  | "cycle-prev"
  | "show-desktop"
  | "workspace-prev"
  | "workspace-next";

export type KeySnapshot = {
  key: string;
  code: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  repeat: boolean;
  typing: boolean;
};

export type ChordState = { meta: boolean; metaUsed: boolean };

export const CHORD_IDLE: ChordState = { meta: false, metaUsed: false };

function isSuperKey(event: KeySnapshot): boolean {
  return event.key === "Meta" || event.key === "OS" || event.code === "MetaLeft" || event.code === "MetaRight";
}

/**
 * Mint keys. Super (a tap, not Super used as a modifier) opens the menu when
 * the browser delivers it. Ctrl+Esc is the fallback. Alt+` cycles pages
 * because Alt+Tab stays with the browser. Ctrl+Alt+D shows the desktop.
 * Ctrl+Alt+Left and Ctrl+Alt+Right switch workspaces and do not wrap.
 * Existing chords (Ctrl+S, Ctrl+K, Ctrl+P, the G key, Alt+Tab, Alt+Left) are not taken.
 * A character shortcut stays quiet while typing. The chords do not.
 */
export function desktopKeyStep(
  state: ChordState,
  event: KeySnapshot,
  phase: "down" | "up",
): { state: ChordState; action: DesktopKeyAction | null } {
  if (event.repeat) return { state, action: null };
  if (phase === "down" && isSuperKey(event) && !event.ctrlKey && !event.altKey && !event.shiftKey) {
    return { state: { meta: true, metaUsed: false }, action: null };
  }
  if (phase === "down" && state.meta && !isSuperKey(event)) {
    return { state: { meta: true, metaUsed: true }, action: null };
  }
  if (phase === "up" && isSuperKey(event)) {
    const action = state.meta && !state.metaUsed ? "menu" : null;
    return { state: CHORD_IDLE, action };
  }
  if (phase !== "down") return { state, action: null };
  if (event.key === "Escape" && event.ctrlKey && !event.altKey && !event.metaKey && !event.shiftKey) {
    return { state, action: "menu" };
  }
  const backquote = event.key === "`" || event.key === "Backquote" || event.code === "Backquote";
  if (event.altKey && !event.ctrlKey && !event.metaKey && backquote) {
    if (event.typing) return { state, action: null };
    return { state, action: event.shiftKey ? "cycle-prev" : "cycle-next" };
  }
  if (event.ctrlKey && event.altKey && !event.metaKey && !event.shiftKey) {
    const left = event.key === "ArrowLeft" || event.code === "ArrowLeft";
    const right = event.key === "ArrowRight" || event.code === "ArrowRight";
    if (left) return { state, action: "workspace-prev" };
    if (right) return { state, action: "workspace-next" };
    if (event.key.toLowerCase() === "d") return { state, action: "show-desktop" };
  }
  return { state, action: null };
}
