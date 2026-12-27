/**
 * Wide-screen split view. Pure helpers: no DOM, no env, so node:test can load them.
 * The left page is the normal route. Each extra page is a same-origin path only.
 */

export const PAGE_SPLIT_PARAM = "split";
export const PAGE_EMBED_PARAM = "embed";
export const PAGE_SPLIT_VIEWPORT_MIN = 1600;
export const PAGE_SPLIT_PANE_MIN = 520;
export const PAGE_SPLIT_DIVIDER_PX = 12;
export const PAGE_SPLIT_DEFAULT_PERCENT = 50;
export const PAGE_SPLIT_MESSAGE = "crok-split";
export const PAGE_SPLIT_SESSION_KEY = "crok-session-end";
export const PAGE_SPLIT_PATH_EVENT = "crok-split-path";
export const PAGE_SPLIT_STORAGE_PREFIX = "crok-page-split";
/** Total panes, including the main route. 2 below 2400px, 3 from 2400, 4 from 3200. */
export const PAGE_SPLIT_MAX_PANES = 4;
export const PAGE_SPLIT_AT_3 = 2400;
export const PAGE_SPLIT_AT_4 = 3200;
/** Extra pages stored in the URL. The main route is not one of them. */
export const PAGE_SPLIT_EMBED_CAP = PAGE_SPLIT_MAX_PANES - 1;
/** Raw split payload, in characters, before a further value is ignored. */
export const PAGE_SPLIT_QUERY_MAX = 6000;
/** How often this person opens each module in a split page. Browser cache only. */
export const SPLIT_PICKS_STORAGE_PREFIX = "crok-split-picks";
/** "Same page as main" in the picker. Not a module id. */
export const SPLIT_SAME_ID = "same";
/** Key on user_home_prefs.layout. The homepage save copies this key back. */
export const SPLIT_PICKS_LAYOUT_KEY = "splitPicks";
/** Where this person last opened a module in its own window. Same JSON row, no new column. */
export const SPLIT_WINDOWS_LAYOUT_KEY = "splitWindows";
export const SPLIT_WINDOWS_STORAGE_PREFIX = "crok-split-windows";
/** Named windows so a second open focuses the same module instead of stacking popups. */
export const SPLIT_WINDOW_NAME_PREFIX = "crok-split-";
const SPLIT_PICK_ID = /^[a-z0-9-]{1,40}$/;
const SPLIT_PICK_CAP = 1_000_000;
const SPLIT_PICK_IDS = 40;

const BASE = "https://crok.invalid";
const MAX_LEN = 2000;

/**
 * TanStack Router JSON-encodes search values, so a flag can come back as
 * `"1"` (quotes included) after the address is canonicalized. A path can too.
 */
function unquoteSearchValue(value: string): string {
  const trimmed = value.trim();
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    try {
      const parsed = JSON.parse(trimmed);
      if (typeof parsed === "string") return parsed;
    } catch {
      return trimmed.slice(1, -1);
    }
  }
  return trimmed;
}

function isEmbedValue(value: unknown): boolean {
  if (value === true || value === 1) return true;
  if (typeof value !== "string") return false;
  const bare = unquoteSearchValue(value);
  return bare === "1" || bare === "true";
}

/** Sign-in and public doors. A split pane must not frame these. */
const BLOCKED_PATHS = new Set([
  "/",
  "/login",
  "/mfa",
  "/setup",
  "/reset-password",
  "/set-password",
  "/verify-email",
]);

export type RootSplitSearch = { split?: string | string[]; embed?: "1" };

export type PageSplitLayout = {
  on: boolean;
  /** One flag per slot, main first. A pinned slot cannot be dragged or displaced. */
  pins: boolean[];
  /** First extra page, for the old one-pane reader. */
  path: string | null;
  /** Left-pane percent, for the old one-pane reader. */
  percent: number;
  paths: string[];
  widths: number[];
};

export type PageSplitMemory = {
  on: boolean;
  percent: number;
  path: string | null;
};

export type SplitPointer = {
  type: string;
  button: number;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
};

/** Wider than 1600px. 1600 itself stays a single page. */
export function splitViewAvailable(viewportWidth: number): boolean {
  return Number.isFinite(viewportWidth) && viewportWidth > PAGE_SPLIT_VIEWPORT_MIN;
}

/** True when `panes` columns of 520px plus the dividers between them fit. */
export function splitPanesFitCount(containerWidth: number, panes: number): boolean {
  if (!Number.isFinite(containerWidth) || containerWidth <= 0 || !Number.isInteger(panes) || panes < 1) return false;
  if (panes === 1) return true;
  return containerWidth >= panes * PAGE_SPLIT_PANE_MIN + (panes - 1) * PAGE_SPLIT_DIVIDER_PX;
}

/** Two panes plus the divider, each pane at least 520px. */
export function splitPanesFit(containerWidth: number): boolean {
  return splitPanesFitCount(containerWidth, 2);
}

/** 2 panes below 2400px, 3 from 2400, 4 from 3200. Not a substitute for the 1600px gate. */
export function splitPaneLimit(viewportWidth: number): number {
  if (!Number.isFinite(viewportWidth)) return 2;
  if (viewportWidth >= PAGE_SPLIT_AT_4) return PAGE_SPLIT_MAX_PANES;
  if (viewportWidth >= PAGE_SPLIT_AT_3) return 3;
  return 2;
}

/** How many 520px panes the column can hold, from 1 up to the hard maximum. 0 when the width is unknown. */
export function splitPanesThatFit(containerWidth: number): number {
  if (!Number.isFinite(containerWidth) || containerWidth <= 0) return 0;
  let count = 1;
  while (count < PAGE_SPLIT_MAX_PANES && splitPanesFitCount(containerWidth, count + 1)) count += 1;
  return count;
}

/**
 * Panes actually drawn. A container width of 0 means it has not been measured yet,
 * so only the viewport cap applies. Narrower than 1600px stays a single page.
 */
export function splitVisibleCount(input: { viewportWidth: number; containerWidth: number; embedded: number }): number {
  if (!splitViewAvailable(input.viewportWidth)) return 1;
  const embedded = Number.isFinite(input.embedded) ? Math.max(0, Math.floor(input.embedded)) : 0;
  const cap = Math.min(PAGE_SPLIT_MAX_PANES, 1 + embedded, splitPaneLimit(input.viewportWidth));
  if (input.containerWidth === 0) return cap;
  let count = cap;
  while (count > 1 && !splitPanesFitCount(input.containerWidth, count)) count -= 1;
  return count;
}

/** Another pane would fit the viewport cap and still leave every pane at least 520px. */
export function splitAddAvailable(input: { viewportWidth: number; containerWidth: number; panes: number }): boolean {
  if (!splitViewAvailable(input.viewportWidth)) return false;
  const panes = Number.isFinite(input.panes) ? Math.floor(input.panes) : 1;
  if (panes < 1 || panes >= PAGE_SPLIT_MAX_PANES || panes >= splitPaneLimit(input.viewportWidth)) return false;
  if (input.containerWidth === 0) return true;
  return splitPanesFitCount(input.containerWidth, panes + 1);
}

/**
 * A scrollbar is not a window the person can drag wider.
 * Gaps smaller than this stay "the window is already as wide as the screen".
 */
const SPLIT_SCREEN_SLACK_PX = 48;

export type SplitLimitNotice =
  | { kind: "widen"; screenPanes: number; text: string }
  | { kind: "zoom"; room: number; text: string }
  | { kind: "max"; text: string };

function pageNoun(count: number): string {
  return count === 1 ? "page" : "pages";
}

/**
 * What the Split list should say when another page will not open.
 * Null while this window still has room, so the list stays as it is.
 *
 * `screenAvailWidth` is `screen.availWidth` in CSS pixels. The same 2400 / 3200
 * thresholds decide how many panes the monitor could hold. A narrower window
 * keeps the module list and asks the person to widen it. When the screen itself
 * cannot hold more, the note tells them to zoom out. Four pages is the maximum.
 */
export function splitLimitNotice(input: {
  viewportWidth: number;
  containerWidth: number;
  screenAvailWidth: number;
  panes: number;
}): SplitLimitNotice | null {
  const panes = Number.isFinite(input.panes) ? Math.max(0, Math.floor(input.panes)) : 1;
  if (!splitViewAvailable(input.viewportWidth)) return null;
  if (splitAddAvailable({ viewportWidth: input.viewportWidth, containerWidth: input.containerWidth, panes })) {
    return null;
  }

  const windowCap = splitPaneLimit(input.viewportWidth);
  const screenAvail =
    Number.isFinite(input.screenAvailWidth) && input.screenAvailWidth > 0 ? input.screenAvailWidth : input.viewportWidth;
  const screenCap = splitPaneLimit(screenAvail);
  const fitted = input.containerWidth === 0 ? windowCap : Math.min(windowCap, splitPanesThatFit(input.containerWidth));
  const room = Math.max(1, Math.min(PAGE_SPLIT_MAX_PANES, fitted));

  if (panes >= PAGE_SPLIT_MAX_PANES) {
    return { kind: "max", text: `Maximum of ${PAGE_SPLIT_MAX_PANES} pages open.` };
  }

  const screenHasMore = screenCap > panes && screenCap > room;
  const crossedThreshold = screenCap > windowCap;
  const meaningfullyNarrower = screenAvail >= input.viewportWidth + SPLIT_SCREEN_SLACK_PX;
  if (screenHasMore && (crossedThreshold || meaningfullyNarrower)) {
    const noun = pageNoun(screenCap);
    const them = screenCap === 1 ? "it" : "them";
    return {
      kind: "widen",
      screenPanes: screenCap,
      text: `Your screen fits ${screenCap} ${noun} - widen this window to use ${them}.`,
    };
  }

  if (room >= PAGE_SPLIT_MAX_PANES) {
    return { kind: "max", text: `Maximum of ${PAGE_SPLIT_MAX_PANES} pages open.` };
  }

  return {
    kind: "zoom",
    room,
    text: `Room for ${room} ${pageNoun(room)} at this window width. Widen the window or zoom out (Ctrl+minus) for more.`,
  };
}

/**
 * The right pane is on screen only when the person asked for it, the window
 * is wide enough, and the column can hold two panes without scrolling sideways.
 */
export function splitShown(input: {
  enabled: boolean;
  viewportWidth: number;
  containerWidth: number;
}): boolean {
  return input.enabled && splitViewAvailable(input.viewportWidth) && splitPanesFit(input.containerWidth);
}

/** The header control is offered on a wide window. Before the column is measured, width 0 does not hide it. */
export function splitToggleAvailable(viewportWidth: number, containerWidth: number): boolean {
  if (!splitViewAvailable(viewportWidth)) return false;
  if (containerWidth === 0) return true;
  return splitPanesFit(containerWidth);
}

export function clampSplitPercent(percent: number, containerWidth: number): number {
  const fallback = PAGE_SPLIT_DEFAULT_PERCENT;
  const value = Number.isFinite(percent) ? percent : fallback;
  if (!splitPanesFit(containerWidth)) {
    return Math.round(Math.min(100, Math.max(0, value)) * 10) / 10;
  }
  const usable = containerWidth - PAGE_SPLIT_DIVIDER_PX;
  const minPct = (PAGE_SPLIT_PANE_MIN / usable) * 100;
  const maxPct = 100 - minPct;
  const clamped = Math.min(maxPct, Math.max(minPct, value));
  return Math.round(clamped * 10) / 10;
}

/** Left-pane percent from a pointer inside the split row. */
export function percentFromPointer(clientX: number, rowLeft: number, rowWidth: number): number {
  if (!Number.isFinite(clientX) || !Number.isFinite(rowLeft) || !splitPanesFit(rowWidth)) {
    return PAGE_SPLIT_DEFAULT_PERCENT;
  }
  const usable = rowWidth - PAGE_SPLIT_DIVIDER_PX;
  return clampSplitPercent(((clientX - rowLeft) / usable) * 100, rowWidth);
}

export function splitPercentStep(
  key: string,
  shift: boolean,
  percent: number,
  containerWidth: number,
): number | null {
  const step = shift ? 8 : 2;
  switch (key) {
    case "ArrowLeft":
      return clampSplitPercent(percent - step, containerWidth);
    case "ArrowRight":
      return clampSplitPercent(percent + step, containerWidth);
    case "Home":
      return clampSplitPercent(0, containerWidth);
    case "End":
      return clampSplitPercent(100, containerWidth);
    case "Enter":
      return clampSplitPercent(PAGE_SPLIT_DEFAULT_PERCENT, containerWidth);
    default:
      return null;
  }
}

function roundSplitWidths(widths: readonly number[]): number[] {
  if (widths.length === 0) return [];
  const rounded = widths.map((width) => Math.round(width * 10) / 10);
  const sum = Math.round(rounded.reduce((total, width) => total + width, 0) * 10) / 10;
  const drift = Math.round((100 - sum) * 10) / 10;
  const last = rounded.length - 1;
  rounded[last] = Math.round(((rounded[last] ?? 0) + drift) * 10) / 10;
  return rounded;
}

/** Equal shares that sum to 100, rounded to a tenth of a percent. */
export function equalSplitWidths(panes: number): number[] {
  if (!Number.isInteger(panes) || panes <= 0) return [];
  if (panes === 1) return [100];
  const base = Math.round((100 / panes) * 10) / 10;
  return roundSplitWidths(Array.from({ length: panes }, () => base));
}

/**
 * Percent widths for every pane, summing to 100. When the column can hold them,
 * each pane stays at least 520px. The divider pixels are not part of the percent.
 */
export function clampSplitWidths(widths: readonly number[], containerWidth: number): number[] {
  const count = widths.length;
  if (count === 0) return [];
  if (count === 1) return [100];
  const fallback = equalSplitWidths(count);
  let values = widths.map((width, index) =>
    typeof width === "number" && Number.isFinite(width) && width > 0 ? width : fallback[index]!,
  );
  const sum = values.reduce((total, width) => total + width, 0);
  values = sum > 0 ? values.map((width) => (width / sum) * 100) : fallback.slice();
  if (!splitPanesFitCount(containerWidth, count)) return roundSplitWidths(values);

  const usable = containerWidth - (count - 1) * PAGE_SPLIT_DIVIDER_PX;
  const minPct = (PAGE_SPLIT_PANE_MIN / usable) * 100;
  const locked = Array.from({ length: count }, () => false);
  for (let pass = 0; pass < count; pass += 1) {
    let raised = 0;
    let free = 0;
    for (let index = 0; index < count; index += 1) {
      if (values[index]! < minPct) {
        raised += minPct - values[index]!;
        values[index] = minPct;
        locked[index] = true;
      } else if (!locked[index]) free += values[index]!;
    }
    if (raised <= 0.0001 || free <= 0) break;
    for (let index = 0; index < count; index += 1) {
      if (!locked[index]) values[index] = values[index]! - raised * (values[index]! / free);
    }
  }
  return roundSplitWidths(values);
}

/** Widths after dragging the divider between pane `dividerIndex` and the next one. */
export function widthsFromDivider(
  widths: readonly number[],
  dividerIndex: number,
  clientX: number,
  rowLeft: number,
  rowWidth: number,
): number[] {
  const count = widths.length;
  if (count < 2 || dividerIndex < 0 || dividerIndex >= count - 1) return clampSplitWidths(widths, rowWidth);
  if (!Number.isFinite(clientX) || !Number.isFinite(rowLeft) || !splitPanesFitCount(rowWidth, count)) {
    return clampSplitWidths(widths, rowWidth);
  }
  const usable = rowWidth - (count - 1) * PAGE_SPLIT_DIVIDER_PX;
  const leftPx = clientX - rowLeft - dividerIndex * PAGE_SPLIT_DIVIDER_PX;
  const leftPct = (leftPx / usable) * 100;
  const currentLeft = widths.slice(0, dividerIndex + 1).reduce((total, width) => total + width, 0);
  const delta = leftPct - currentLeft;
  const next = widths.slice();
  next[dividerIndex] = (next[dividerIndex] ?? 0) + delta;
  next[dividerIndex + 1] = (next[dividerIndex + 1] ?? 0) - delta;
  return clampSplitWidths(next, rowWidth);
}

/** Keyboard nudge for one divider. Enter resets every pane to an equal share. */
export function splitWidthStep(
  key: string,
  shift: boolean,
  widths: readonly number[],
  dividerIndex: number,
  containerWidth: number,
): number[] | null {
  const count = widths.length;
  if (dividerIndex < 0 || dividerIndex >= count - 1) return null;
  const step = shift ? 8 : 2;
  const next = widths.slice();
  switch (key) {
    case "ArrowLeft":
      next[dividerIndex] = (next[dividerIndex] ?? 0) - step;
      next[dividerIndex + 1] = (next[dividerIndex + 1] ?? 0) + step;
      break;
    case "ArrowRight":
      next[dividerIndex] = (next[dividerIndex] ?? 0) + step;
      next[dividerIndex + 1] = (next[dividerIndex + 1] ?? 0) - step;
      break;
    case "Home":
      next[dividerIndex] = 0;
      next[dividerIndex + 1] = 100;
      break;
    case "End":
      next[dividerIndex] = 100;
      next[dividerIndex + 1] = 0;
      break;
    case "Enter":
      return clampSplitWidths(equalSplitWidths(count), containerWidth);
    default:
      return null;
  }
  return clampSplitWidths(next, containerWidth);
}

/**
 * A same-origin app path, or null. Rejects absolute URLs, protocol-relative
 * URLs, javascript:, data:, credentials, API routes, and sign-in doors.
 * `split` and `embed` are stripped so a pane cannot nest another pane.
 */
export function sanitizeSplitPath(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  let value = raw.trim();
  if (!value || value.length > MAX_LEN) return null;
  if (value.includes("%")) {
    try {
      value = decodeURIComponent(value);
    } catch {
      return null;
    }
  }
  value = value.trim();
  if (!value || value.length > MAX_LEN) return null;
  if (!value.startsWith("/") || value.startsWith("//") || value.includes("\\")) return null;
  if (/[\u0000-\u001f\u007f]/.test(value)) return null;
  const lower = value.toLowerCase();
  if (lower.includes("javascript:") || lower.includes("data:") || lower.includes("vbscript:")) return null;

  let url: URL;
  try {
    url = new URL(value, BASE);
  } catch {
    return null;
  }
  if (url.origin !== BASE || url.username || url.password) return null;
  const pathname = url.pathname.length > 1 ? url.pathname.replace(/\/+$/, "") : url.pathname;
  if (!pathname.startsWith("/") || pathname.startsWith("//")) return null;
  if (pathname === "/api" || pathname.startsWith("/api/")) return null;
  if (BLOCKED_PATHS.has(pathname)) return null;

  url.searchParams.delete(PAGE_SPLIT_PARAM);
  url.searchParams.delete(PAGE_EMBED_PARAM);
  const search = url.searchParams.toString();
  if (url.hash && /[\u0000-\u001f\u007f]/.test(url.hash)) return null;
  return `${pathname}${search ? `?${search}` : ""}${url.hash}`;
}

/**
 * One query value may be a path, a JSON list (what the router writes for an array),
 * or a `|` list when every piece is a safe path. A `|` inside a real path stays put.
 */
function explodeSplitValue(value: string): string[] {
  const trimmed = value.trim();
  if (!trimmed) return [];
  if (trimmed.startsWith("[")) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (Array.isArray(parsed) && parsed.every((item) => typeof item === "string")) {
        return parsed.flatMap((item) => explodeSplitValue(item));
      }
    } catch {
      /* one path */
    }
  }
  if (trimmed.includes("|")) {
    const parts = trimmed.split("|").map((part) => part.trim()).filter(Boolean);
    // A real path may contain "|". Split only when every piece is itself a path,
    // then let the sanitizer drop the blocked ones.
    if (parts.length > 1 && parts.every((part) => part.startsWith("/"))) return parts;
  }
  return [trimmed];
}

function collectSplitValues(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap((item) => collectSplitValues(item));
  if (typeof value !== "string") return [];
  return explodeSplitValue(unquoteSearchValue(value));
}

/**
 * Safe extra-page paths. Invalid and blocked paths are dropped. The list stops
 * at three pages or at PAGE_SPLIT_QUERY_MAX characters of raw input, whichever
 * comes first.
 */
export function sanitizeSplitList(values: readonly unknown[]): string[] {
  const out: string[] = [];
  let seen = 0;
  for (const value of values) {
    if (out.length >= PAGE_SPLIT_EMBED_CAP) break;
    if (typeof value !== "string") continue;
    seen += value.length;
    if (seen > PAGE_SPLIT_QUERY_MAX) break;
    const clean = sanitizeSplitPath(value);
    if (clean) out.push(clean);
  }
  return out;
}

/** Root search slice. An embedded frame never keeps a nested split path. One path stays a string. */
export function rootSplitSearch(search: Record<string, unknown>): RootSplitSearch {
  const out: RootSplitSearch = {};
  if (isEmbedValue(search.embed)) out.embed = "1";
  if (out.embed === "1") return out;
  const paths = sanitizeSplitList(collectSplitValues(search.split));
  if (paths.length === 1) out.split = paths[0];
  else if (paths.length > 1) out.split = paths;
  return out;
}

export function isEmbedSearch(search: string): boolean {
  const params = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  return isEmbedValue(params.get(PAGE_EMBED_PARAM));
}

/** Every extra page in the query. Accepts one path, repeated `split` keys, a JSON list, or a `|` list. */
export function readSplitParams(search: string): string[] {
  if (isEmbedSearch(search)) return [];
  const params = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  const raw = params.getAll(PAGE_SPLIT_PARAM).flatMap((value) => explodeSplitValue(unquoteSearchValue(value)));
  return sanitizeSplitList(raw);
}

export function readSplitParam(search: string): string | null {
  return readSplitParams(search)[0] ?? null;
}

/** Current page path without the split chrome params. */
export function pagePath(pathname: string, search = "", hash = ""): string {
  const params = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  params.delete(PAGE_SPLIT_PARAM);
  params.delete(PAGE_EMBED_PARAM);
  const q = params.toString();
  const h = hash ? (hash.startsWith("#") ? hash : `#${hash}`) : "";
  return `${pathname}${q ? `?${q}` : ""}${h}`;
}

/**
 * Address-bar href for the main page. One extra path stays `?split=/path`.
 * More than one is a JSON list, which is the form the router writes for an array.
 * Repeated `split` keys and a `|` list still parse.
 */
export function hrefWithSplit(
  pathname: string,
  search: string,
  hash: string,
  split: string | readonly string[] | null,
): string {
  const params = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  params.delete(PAGE_EMBED_PARAM);
  const list = sanitizeSplitList(split == null ? [] : typeof split === "string" ? [split] : split);
  if (list.length === 1) params.set(PAGE_SPLIT_PARAM, list[0]!);
  else if (list.length > 1) params.set(PAGE_SPLIT_PARAM, JSON.stringify(list));
  else params.delete(PAGE_SPLIT_PARAM);
  const q = params.toString();
  const h = hash ? (hash.startsWith("#") ? hash : `#${hash}`) : "";
  return `${pathname}${q ? `?${q}` : ""}${h}`;
}

/** Iframe address: same path, chromeless, never another split. */
export function embedHref(path: string): string | null {
  const clean = sanitizeSplitPath(path);
  if (!clean) return null;
  const url = new URL(clean, BASE);
  url.searchParams.delete(PAGE_SPLIT_PARAM);
  url.searchParams.set(PAGE_EMBED_PARAM, "1");
  const href = `${url.pathname}${url.search}${url.hash}`;
  if (!href.startsWith("/") || href.startsWith("//")) return null;
  return href;
}

/**
 * Modifier click on a menu link. Middle-button mousedown is swallowed so the
 * browser does not open a tab; the auxclick opens the right pane.
 * Shift and alt keep the browser's own behavior.
 */
export function splitPointerAction(event: SplitPointer): "open" | "prevent" | "ignore" {
  if (event.altKey || event.shiftKey) return "ignore";
  if (event.button === 1 && event.type === "mousedown") return "prevent";
  if (event.button === 1 && event.type === "auxclick") return "open";
  if (event.type === "click" && event.button === 0 && (event.metaKey || event.ctrlKey)) return "open";
  return "ignore";
}

/** Href from a menu anchor, only when it stays on this origin. */
export function splitTargetFromHref(href: string, origin: string): string | null {
  if (!href || href.length > MAX_LEN) return null;
  let url: URL;
  try {
    url = new URL(href, origin);
  } catch {
    return null;
  }
  if (url.origin !== origin) return null;
  return sanitizeSplitPath(`${url.pathname}${url.search}${url.hash}`);
}

export function pageSplitStorageKey(userId: string | null | undefined): string {
  const id = userId && userId.trim() ? userId.trim() : "anon";
  return `${PAGE_SPLIT_STORAGE_PREFIX}:${id}`;
}

export function parsePageSplitMemory(raw: string | null | undefined): PageSplitMemory {
  const empty: PageSplitMemory = { on: false, percent: PAGE_SPLIT_DEFAULT_PERCENT, path: null };
  if (!raw) return empty;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return empty;
  }
  if (!value || typeof value !== "object") return empty;
  const row = value as Record<string, unknown>;
  const percent =
    typeof row.percent === "number" && Number.isFinite(row.percent)
      ? Math.min(100, Math.max(0, row.percent))
      : PAGE_SPLIT_DEFAULT_PERCENT;
  const path = typeof row.path === "string" ? sanitizeSplitPath(row.path) : null;
  return { on: row.on === true && path != null, percent, path };
}

/** Widths for the main page plus `paths`. A matching list is kept. One old percent becomes the two-pane split. */
export function alignSplitWidths(paths: readonly string[], widths: readonly number[] | null, percent: number): number[] {
  const panes = paths.length + 1;
  if (widths && widths.length === panes && widths.every((width) => typeof width === "number" && Number.isFinite(width))) {
    return widths.map((width) => Math.min(100, Math.max(0, width)));
  }
  const safe = Number.isFinite(percent) ? Math.min(100, Math.max(0, percent)) : PAGE_SPLIT_DEFAULT_PERCENT;
  if (panes === 2) return [safe, Math.round((100 - safe) * 10) / 10];
  if (panes === 1) return [safe];
  return equalSplitWidths(panes);
}

/**
 * Old `{on, percent, path}` memory, plus a paths list and widths when they are present.
 * A bad path is dropped. `on` stays false until at least one extra page is safe.
 */
export function parsePageSplitLayout(raw: string | null | undefined): PageSplitLayout {
  const legacy = parsePageSplitMemory(raw);
  let paths = legacy.path ? [legacy.path] : [];
  let widths: number[] | null = null;
  let on = legacy.on;
  if (raw) {
    try {
      const value = JSON.parse(raw) as unknown;
      if (value && typeof value === "object") {
        const row = value as Record<string, unknown>;
        if (Array.isArray(row.paths)) {
          paths = sanitizeSplitList(row.paths.filter((item): item is string => typeof item === "string"));
          on = row.on === true && paths.length > 0;
        }
        if (Array.isArray(row.widths) && row.widths.every((item) => typeof item === "number" && Number.isFinite(item))) {
          widths = row.widths as number[];
        }
      }
    } catch {
      /* the legacy fields already applied */
    }
  }
  const aligned = alignSplitWidths(paths, widths, legacy.percent);
  return { on, path: paths[0] ?? null, percent: legacy.percent, paths, widths: aligned, pins: readSplitPins(raw, paths.length + 1) };
}

/** Pins saved with the split memory, fitted to `panes` slots. Anything unreadable means no pins. */
export function readSplitPins(raw: string | null | undefined, panes: number): boolean[] {
  let list: unknown = null;
  if (raw) {
    try {
      const value = JSON.parse(raw) as unknown;
      if (value && typeof value === "object") list = (value as Record<string, unknown>).pins;
    } catch {
      list = null;
    }
  }
  return fitSplitPins(Array.isArray(list) ? list.map((item) => item === true) : [], panes);
}

/** Pad with false or cut so there is one flag per slot. */
export function fitSplitPins(pins: readonly boolean[], panes: number): boolean[] {
  return Array.from({ length: Math.max(0, panes) }, (_, index) => pins[index] === true);
}

/**
 * Exchange two slots (0 is the main page). Pane identity travels with the item.
 * Refused (null) when either end is pinned, the slots match, or an index is out of range.
 */
export function exchangeSplitSlots<T>(
  items: readonly T[],
  pins: readonly boolean[],
  from: number,
  to: number,
): { items: T[]; pins: boolean[] } | null {
  const size = items.length;
  if (!Number.isInteger(from) || !Number.isInteger(to) || from === to) return null;
  if (from < 0 || to < 0 || from >= size || to >= size) return null;
  const flags = fitSplitPins(pins, size);
  if (flags[from] || flags[to]) return null;
  const nextItems = items.slice();
  nextItems[from] = items[to] as T;
  nextItems[to] = items[from] as T;
  const nextPins = flags.slice();
  nextPins[from] = flags[to] as boolean;
  nextPins[to] = flags[from] as boolean;
  return { items: nextItems, pins: nextPins };
}

/**
 * Where "Move left" or "Move right" sends a slot: the nearest unpinned slot that way.
 * Null at the edge, when the slot is pinned, or when only pinned slots lie that way.
 */
export function splitStepTarget(pins: readonly boolean[], panes: number, from: number, step: -1 | 1): number | null {
  const flags = fitSplitPins(pins, panes);
  if (from < 0 || from >= panes || flags[from]) return null;
  for (let at = from + step; at >= 0 && at < panes; at += step) {
    if (!flags[at]) return at;
  }
  return null;
}

/** Slot under a pointer, from the left edges and widths of the slots. Null when outside them all. */
export function splitSlotAtX(boxes: readonly { left: number; width: number }[], x: number): number | null {
  for (let index = 0; index < boxes.length; index += 1) {
    const box = boxes[index]!;
    if (x >= box.left && x < box.left + box.width) return index;
  }
  return null;
}

export function serializePageSplitMemory(
  memory: PageSplitMemory & { paths?: readonly string[]; widths?: readonly number[]; pins?: readonly boolean[] },
): string {
  const legacyPath = memory.path ? sanitizeSplitPath(memory.path) : null;
  const listed = memory.paths ? sanitizeSplitList(memory.paths.filter((item) => typeof item === "string")) : [];
  const paths = listed.length > 0 ? listed : legacyPath ? [legacyPath] : [];
  const percent = Number.isFinite(memory.percent) ? memory.percent : PAGE_SPLIT_DEFAULT_PERCENT;
  const clamped = Number.isFinite(memory.percent) ? Math.min(100, Math.max(0, memory.percent)) : PAGE_SPLIT_DEFAULT_PERCENT;
  const widths = alignSplitWidths(paths, memory.widths ?? null, clamped);
  const path = paths[0] ?? null;
  return JSON.stringify({
    on: memory.on === true && path != null,
    percent,
    path,
    paths,
    widths,
    pins: fitSplitPins(memory.pins ?? [], paths.length + 1),
  });
}

export function splitSignInPath(pathname: string): boolean {
  return pathname === "/login" || pathname === "/reset-password" || pathname === "/set-password" || pathname === "/verify-email";
}

export type SplitFrameMessage = { type: "signed-out" } | { type: "path"; path: string };

/** Same-origin frame message. Anything else is ignored. */
export function readSplitMessage(data: unknown, origin: string, expectedOrigin: string): SplitFrameMessage | null {
  if (!expectedOrigin || origin !== expectedOrigin) return null;
  if (!data || typeof data !== "object") return null;
  const row = data as Record<string, unknown>;
  if (row.source !== PAGE_SPLIT_MESSAGE) return null;
  if (row.type === "signed-out") return { type: "signed-out" };
  if (row.type === "path" && typeof row.path === "string") {
    const path = sanitizeSplitPath(row.path);
    if (path) return { type: "path", path };
  }
  return null;
}

/** Tell the other pane the session is over. Safe to call more than once. */
export function markSessionEnded(): void {
  if (typeof window === "undefined") return;
  const payload = { source: PAGE_SPLIT_MESSAGE, type: "signed-out" as const };
  try {
    localStorage.setItem(PAGE_SPLIT_SESSION_KEY, String(Date.now()));
  } catch {
    /* private mode */
  }
  try {
    if (window.parent !== window) window.parent.postMessage(payload, window.location.origin);
  } catch {
    /* not framed */
  }
  try {
    for (const frame of document.querySelectorAll("iframe[data-page-split]")) {
      if (frame instanceof HTMLIFrameElement) frame.contentWindow?.postMessage(payload, window.location.origin);
    }
  } catch {
    /* frame already gone */
  }
}

export type SplitUsageEntry = { count: number; at: number };
export type SplitUsage = Record<string, SplitUsageEntry>;

export type SplitModuleInput = {
  id: string;
  label: string;
  path: string | null;
  /** False when the module is closed. Closed modules are never offered. */
  open: boolean;
  locked?: boolean;
};

export type SplitChoice = {
  id: string;
  label: string;
  path: string;
  /** Position in the default nav order. Lower comes first when usage is tied. */
  order: number;
};

export type SplitPickerItem =
  | { kind: "open"; id: string; label: string; path: string }
  | { kind: "locked"; id: string; label: string; path: string }
  | { kind: "close"; id: "close"; label: string };

/** $1 user, $2 default layout jsonb (insert only), $3 module id, $4 chosen-at. */
export const SPLIT_PICKS_READ_SQL =
  `select (layout -> '${SPLIT_PICKS_LAYOUT_KEY}')::text as picks from user_home_prefs where user_id = $1 limit 1`;

export const SPLIT_PICKS_BUMP_SQL = `insert into user_home_prefs (user_id, layout, updated_at)
values (
  $1,
  jsonb_set(
    $2::jsonb,
    '{${SPLIT_PICKS_LAYOUT_KEY}}',
    jsonb_build_object($3::text, jsonb_build_object('count', 1, 'at', $4::bigint)),
    true
  ),
  now()
)
on conflict (user_id) do update set
  layout = jsonb_set(
    user_home_prefs.layout,
    '{${SPLIT_PICKS_LAYOUT_KEY}}',
    (
      case
        when jsonb_typeof(user_home_prefs.layout -> '${SPLIT_PICKS_LAYOUT_KEY}') = 'object'
        then user_home_prefs.layout -> '${SPLIT_PICKS_LAYOUT_KEY}'
        else '{}'::jsonb
      end
    ) || jsonb_build_object(
      $3::text,
      jsonb_build_object(
        'count',
        least(
          ${SPLIT_PICK_CAP},
          case
            when coalesce(user_home_prefs.layout -> '${SPLIT_PICKS_LAYOUT_KEY}' -> $3 ->> 'count', '') ~ '^[0-9]+$'
            then (user_home_prefs.layout -> '${SPLIT_PICKS_LAYOUT_KEY}' -> $3 ->> 'count')::int + 1
            else 1
          end
        ),
        'at',
        $4::bigint
      )
    ),
    true
  ),
  updated_at = now()
returning (layout -> '${SPLIT_PICKS_LAYOUT_KEY}')::text as picks`;

export const SPLIT_WINDOWS_READ_SQL =
  `select (layout -> '${SPLIT_WINDOWS_LAYOUT_KEY}')::text as places from user_home_prefs where user_id = $1 limit 1`;

/** $1 user, $2 layout jsonb used only when the row is new, $3 places jsonb. */
export const SPLIT_WINDOWS_WRITE_SQL = `insert into user_home_prefs (user_id, layout, updated_at)
values ($1, jsonb_set($2::jsonb, '{${SPLIT_WINDOWS_LAYOUT_KEY}}', $3::jsonb, true), now())
on conflict (user_id) do update set
  layout = jsonb_set(user_home_prefs.layout, '{${SPLIT_WINDOWS_LAYOUT_KEY}}', $3::jsonb, true),
  updated_at = now()`;

export function splitPicksStorageKey(userId: string | null | undefined): string {
  const id = userId && userId.trim() ? userId.trim() : "anon";
  return `${SPLIT_PICKS_STORAGE_PREFIX}:${id}`;
}

function splitUsageKey(raw: string): string | null {
  const id = raw.trim() === "boss" ? "crok" : raw.trim();
  if (!SPLIT_PICK_ID.test(id)) return null;
  return id;
}

/** A module id the registry knows, or "same". Anything else is refused. */
export function assertSplitPickId(raw: unknown, known: ReadonlySet<string>): string {
  const id = typeof raw === "string" ? splitUsageKey(raw) : null;
  if (!id || (id !== SPLIT_SAME_ID && !known.has(id))) throw new Error("Unknown module.");
  return id;
}

export function parseSplitUsage(raw: unknown): SplitUsage {
  const root = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const nested = root[SPLIT_PICKS_LAYOUT_KEY];
  const source =
    nested && typeof nested === "object" && !Array.isArray(nested)
      ? (nested as Record<string, unknown>)
      : root.picks && typeof root.picks === "object" && !Array.isArray(root.picks)
        ? (root.picks as Record<string, unknown>)
        : root;
  const out: SplitUsage = {};
  for (const [key, value] of Object.entries(source)) {
    if (Object.keys(out).length >= SPLIT_PICK_IDS) break;
    const id = splitUsageKey(key);
    if (!id) continue;
    const row = value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
    const countRaw = typeof row.count === "number" ? row.count : Number.NaN;
    const atRaw = typeof row.at === "number" ? row.at : 0;
    if (!Number.isFinite(countRaw) || countRaw < 1) continue;
    const count = Math.min(SPLIT_PICK_CAP, Math.floor(countRaw));
    const at = Number.isFinite(atRaw) && atRaw > 0 ? Math.min(atRaw, 9e15) : 0;
    const prev = out[id];
    if (!prev || count > prev.count || (count === prev.count && at > prev.at)) out[id] = { count, at };
  }
  return out;
}

export function bumpSplitUsage(usage: SplitUsage, id: string, at: number): SplitUsage {
  const key = splitUsageKey(id);
  if (!key) return usage;
  const prev = usage[key];
  const count = Math.min(SPLIT_PICK_CAP, (prev?.count ?? 0) + 1);
  const when = Number.isFinite(at) && at > 0 ? at : prev?.at ?? 0;
  return { ...usage, [key]: { count, at: Math.max(prev?.at ?? 0, when) } };
}

/** The higher count wins. The same count keeps the later time. */
export function mergeSplitUsage(left: SplitUsage, right: SplitUsage): SplitUsage {
  const combined: Record<string, unknown> = {};
  for (const id of new Set([...Object.keys(left), ...Object.keys(right)])) {
    const a = left[id];
    const b = right[id];
    const pick = !a ? b : !b ? a : b.count > a.count ? b : a.count > b.count ? a : b.at >= a.at ? b : a;
    if (pick) combined[id] = pick;
  }
  return parseSplitUsage(combined);
}

/** Path a module opens to. Search on the module is kept. split and embed are not. */
export function moduleSplitPath(mod: { to?: string; search?: Record<string, string> }): string | null {
  if (!mod.to) return null;
  const params = new URLSearchParams();
  if (mod.search) {
    for (const [key, value] of Object.entries(mod.search)) {
      if (key === PAGE_SPLIT_PARAM || key === PAGE_EMBED_PARAM) continue;
      params.set(key, value);
    }
  }
  const query = params.toString();
  return sanitizeSplitPath(`${mod.to}${query ? `?${query}` : ""}`);
}

/**
 * Modules this person may open, in nav order, plus "Same page as main" when
 * the main page is a safe path. Closed, locked, and unsafe paths are left out.
 */
export function splitModuleChoices(modules: readonly SplitModuleInput[], mainPath: string | null): SplitChoice[] {
  const out: SplitChoice[] = [];
  let order = 0;
  const same = mainPath ? sanitizeSplitPath(mainPath) : null;
  if (same) out.push({ id: SPLIT_SAME_ID, label: "Same page as main", path: same, order: order++ });
  const seen = new Set<string>();
  for (const mod of modules) {
    if (!mod.open || mod.locked || seen.has(mod.id)) continue;
    const path = mod.path ? sanitizeSplitPath(mod.path) : null;
    if (!path) continue;
    const id = splitUsageKey(mod.id);
    if (!id || id === SPLIT_SAME_ID) continue;
    seen.add(mod.id);
    const label = mod.label.trim();
    if (!label) continue;
    out.push({ id, label, path, order: order++ });
  }
  return out;
}

/** Count descending, then most recent, then the default nav order. */
export function sortSplitChoices<T extends { id: string; order: number }>(choices: readonly T[], usage: SplitUsage): T[] {
  return choices.slice().sort((a, b) => {
    const left = usage[a.id];
    const right = usage[b.id];
    const countDelta = (right?.count ?? 0) - (left?.count ?? 0);
    if (countDelta !== 0) return countDelta;
    const atDelta = (right?.at ?? 0) - (left?.at ?? 0);
    if (atDelta !== 0) return atDelta;
    return a.order - b.order;
  });
}

/**
 * Filtered module rows, then Close extra pages when extra pages are open.
 * The close row stays while a filter is typed so it cannot disappear.
 * `lockChoices` keeps those modules on screen but not clickable, for a window
 * that is narrower than the screen. It does nothing while another page can still open.
 */
export function splitPickerItems(input: {
  choices: readonly SplitChoice[];
  query: string;
  canAdd: boolean;
  extrasOpen: boolean;
  lockChoices?: boolean;
}): SplitPickerItem[] {
  const query = input.query.trim().toLowerCase();
  const items: SplitPickerItem[] = [];
  if (input.canAdd || input.lockChoices) {
    const locked = !input.canAdd && input.lockChoices === true;
    for (const choice of input.choices) {
      if (query && !choice.label.toLowerCase().includes(query)) continue;
      if (locked) items.push({ kind: "locked", id: choice.id, label: choice.label, path: choice.path });
      else items.push({ kind: "open", id: choice.id, label: choice.label, path: choice.path });
    }
  }
  if (input.extrasOpen) items.push({ kind: "close", id: "close", label: "Close extra pages" });
  return items;
}

/** First row arrow keys may land on. Locked rows are visible and skipped. */
export function splitPickerStart(items: readonly { kind: string }[]): number {
  const index = items.findIndex((item) => item.kind !== "locked");
  return index < 0 ? 0 : index;
}

/** Arrow keys walk the rows that can be used. A locked row is never the landing spot. */
export function splitPickerCursor(
  items: readonly { kind: string }[],
  index: number,
  key: "ArrowDown" | "ArrowUp",
): number {
  const actionable: number[] = [];
  for (let i = 0; i < items.length; i++) {
    if (items[i]?.kind !== "locked") actionable.push(i);
  }
  if (actionable.length === 0) return 0;
  const pos = actionable.indexOf(index);
  if (pos < 0) return key === "ArrowDown" ? actionable[0]! : actionable[actionable.length - 1]!;
  const next = key === "ArrowDown" ? (pos + 1) % actionable.length : (pos - 1 + actionable.length) % actionable.length;
  return actionable[next] ?? 0;
}

export function splitPickerAction(
  item: SplitPickerItem | undefined,
): { type: "cancel" } | { type: "close" } | { type: "open"; id: string; path: string } {
  if (!item || item.kind === "locked") return { type: "cancel" };
  if (item.kind === "close") return { type: "close" };
  return { type: "open", id: item.id, path: item.path };
}

/**
 * Add the picked path, or leave the list alone. A cancel, a bad path, or a
 * full row adds nothing. `room` is how many extra pages the viewport allows.
 */
export function applySplitPick(input: {
  paths: readonly string[];
  pick: string | null;
  room: number;
}): { paths: string[]; added: boolean } {
  const result = applySplitPickAt({ ...input, after: input.paths.length });
  return { paths: result.paths, added: result.added };
}

/**
 * Insert the picked path to the right of pane `after`. Pane 0 is the main page,
 * so `after` 0 puts the new page first among the extras. A cancel, a bad path,
 * or a full row adds nothing. `index` is where the new path sits in `paths`.
 */
export function applySplitPickAt(input: {
  paths: readonly string[];
  pick: string | null;
  room: number;
  after: number;
}): { paths: string[]; added: boolean; index: number } {
  const keep = input.paths.slice();
  const miss = { paths: keep, added: false, index: -1 };
  if (input.pick == null) return miss;
  const clean = sanitizeSplitPath(input.pick);
  if (!clean) return miss;
  const room = Number.isFinite(input.room) ? Math.max(0, Math.min(PAGE_SPLIT_EMBED_CAP, Math.floor(input.room))) : 0;
  if (keep.length >= room) return miss;
  const after = Number.isInteger(input.after) ? input.after : keep.length;
  const index = Math.max(0, Math.min(keep.length, after));
  const paths = keep.slice();
  paths.splice(index, 0, clean);
  return { paths, added: true, index };
}

/**
 * Split on every pane while another pane still fits. At the limit only the
 * far-right pane keeps the control, so the note and a new window stay reachable.
 * A single page uses the header control, not a pane header.
 */
export function splitControlOnPane(panes: number, index: number, canAdd: boolean): boolean {
  if (!Number.isInteger(panes) || panes < 2) return false;
  if (!Number.isInteger(index) || index < 0 || index >= panes) return false;
  if (canAdd) return true;
  return index === panes - 1;
}

/**
 * Widths after a pane is inserted at index `at` (0 is the main page).
 * Existing panes keep their share of what remains. The result sums to 100.
 */
export function insertSplitWidths(widths: readonly number[], at: number, containerWidth: number): number[] {
  const count = widths.length;
  if (count < 1) return [100];
  const nextCount = count + 1;
  const share = 100 / nextCount;
  const scaled = widths.map((width) => (width * count) / nextCount);
  const index = Number.isInteger(at) ? Math.max(0, Math.min(count, at)) : count;
  const next = scaled.slice();
  next.splice(index, 0, share);
  return clampSplitWidths(next, containerWidth);
}

export type SplitPanePlan = { mainPath: string; extraPaths: string[] };

/**
 * Close the pane at `index`. Index 0 is the main page. Closing it promotes the
 * next extra page into the address. One pane, a bad index, or an unsafe main
 * path closes nothing.
 */
export function closeSplitPane(input: {
  mainPath: string;
  extraPaths: readonly string[];
  index: number;
}): SplitPanePlan | null {
  const main = sanitizeSplitPath(input.mainPath);
  if (!main) return null;
  const extras = sanitizeSplitList(input.extraPaths.filter((item): item is string => typeof item === "string"));
  const panes = [main, ...extras];
  if (panes.length < 2) return null;
  if (!Number.isInteger(input.index) || input.index < 0 || input.index >= panes.length) return null;
  const next = panes.filter((_, item) => item !== input.index);
  const mainPath = next[0];
  if (!mainPath) return null;
  return { mainPath, extraPaths: next.slice(1) };
}

/** Drop every extra page. The main path stays. Nothing to drop returns null. */
export function closeExtraPanes(input: { mainPath: string; extraPaths: readonly string[] }): SplitPanePlan | null {
  const main = sanitizeSplitPath(input.mainPath);
  if (!main) return null;
  const extras = sanitizeSplitList(input.extraPaths.filter((item): item is string => typeof item === "string"));
  if (extras.length === 0) return null;
  return { mainPath: main, extraPaths: [] };
}

/** Address for a main path plus extra pages. Unsafe main paths return null. */
export function hrefForSplitPanes(mainPath: string, extraPaths: readonly string[]): string | null {
  const main = sanitizeSplitPath(mainPath);
  if (!main) return null;
  const url = new URL(main, BASE);
  return hrefWithSplit(url.pathname, url.search, url.hash, extraPaths);
}

/**
 * Extra-page frames after a close. Index 0 closes the main page and returns
 * the first extra frame as `promoted` (the same object). Later indexes drop
 * that extra frame. The frames that stay are the same objects, so a pane that
 * remains can keep its document.
 */
export function reuseSplitFrames<T extends { id: string; path: string }>(
  frames: readonly T[],
  index: number,
): { frames: T[]; promoted: T | null } | null {
  if (frames.length < 1) return null;
  const total = frames.length + 1;
  if (!Number.isInteger(index) || index < 0 || index >= total) return null;
  if (index === 0) {
    const promoted = frames[0];
    if (!promoted) return null;
    return { frames: frames.slice(1), promoted };
  }
  const drop = index - 1;
  return { frames: frames.filter((_, item) => item !== drop), promoted: null };
}

const SPLIT_WINDOW_IDS = 40;
const SPLIT_WINDOW_LABEL = 64;

export type SplitWindowPlace = {
  mode: "window" | "screen";
  /** Screen name when mode is screen. Empty for a plain window. */
  label: string;
  left: number | null;
  top: number | null;
  width: number;
  height: number;
  at: number;
};

export type SplitScreenInput = {
  label: string;
  left: number;
  top: number;
  width: number;
  height: number;
  availLeft: number;
  availTop: number;
  availWidth: number;
  availHeight: number;
  isPrimary: boolean;
  isCurrent: boolean;
};

export type SplitScreenOffer = {
  id: string;
  /** Short name, without the "Open on" prefix. */
  name: string;
  label: string;
  left: number;
  top: number;
  width: number;
  height: number;
};

export type SplitPlaceChoice = {
  id: string;
  label: string;
  kind: "pane" | "window" | "screen" | "ask";
};

function finiteCoord(value: number, fallback: number): number {
  return Number.isFinite(value) ? Math.round(value) : fallback;
}

function clampWindowDim(value: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.round(Math.min(max, Math.max(min, value)));
}

/** Popup size for a module opened in its own window. Wide desk modules get a wider window. */
export function splitModuleWindowSize(moduleId: string): { width: number; height: number } {
  const id = moduleId.trim();
  if (id === "estimate" || id === "job" || id === "manufacture" || id === "account") return { width: 1440, height: 900 };
  if (id === "time" || id === "labor" || id === SPLIT_SAME_ID) return { width: 1280, height: 860 };
  return { width: 1100, height: 800 };
}

/**
 * window.open features. Left and top are omitted when unknown so the browser
 * picks a spot the person can drag. Numbers are clamped.
 */
export function splitWindowFeatureList(box: {
  left?: number | null;
  top?: number | null;
  width: number;
  height: number;
}): string {
  const width = clampWindowDim(box.width, 640, 7680, 1100);
  const height = clampWindowDim(box.height, 480, 4320, 800);
  const parts = ["popup", `width=${width}`, `height=${height}`];
  if (typeof box.left === "number" && Number.isFinite(box.left)) {
    parts.push(`left=${clampWindowDim(box.left, -16000, 32000, 0)}`);
  }
  if (typeof box.top === "number" && Number.isFinite(box.top)) {
    parts.push(`top=${clampWindowDim(box.top, -16000, 16000, 0)}`);
  }
  return parts.join(",");
}

/** Box for a plain window. A remembered size wins. Left and top are used only when both were stored. */
export function splitWindowBoxFor(
  remembered: SplitWindowPlace | null,
  fallback: { width: number; height: number },
): { left: number | null; top: number | null; width: number; height: number } {
  if (!remembered || remembered.mode !== "window") {
    return { left: null, top: null, width: fallback.width, height: fallback.height };
  }
  const left = remembered.left;
  const top = remembered.top;
  const placed = left != null && top != null;
  return {
    left: placed ? left : null,
    top: placed ? top : null,
    width: remembered.width,
    height: remembered.height,
  };
}

function screenName(screen: SplitScreenInput, number: number): string {
  const label = screen.label.trim().replace(/\s+/g, " ");
  if (label) return label.length > SPLIT_WINDOW_LABEL ? label.slice(0, SPLIT_WINDOW_LABEL) : label;
  if (screen.isPrimary) return "primary display";
  return `Screen ${number}`;
}

/**
 * Other monitors this browser can place a window on. The current screen is
 * left out. An empty list means there is nowhere else to put it.
 */
export function splitScreenOffers(screens: readonly SplitScreenInput[]): SplitScreenOffer[] {
  const others = screens
    .map((screen, index) => ({ screen, index }))
    .filter((row) => row.screen.isCurrent !== true);
  others.sort(
    (a, b) => a.screen.availLeft - b.screen.availLeft || a.screen.availTop - b.screen.availTop || a.index - b.index,
  );
  return others.map((row, order) => {
    const name = screenName(row.screen, order + 2);
    const width = clampWindowDim(
      finiteCoord(row.screen.availWidth, row.screen.width),
      640,
      7680,
      1100,
    );
    const height = clampWindowDim(
      finiteCoord(row.screen.availHeight, row.screen.height),
      480,
      4320,
      800,
    );
    return {
      id: `screen-${order + 1}`,
      name,
      label: `Open on ${name}`,
      left: clampWindowDim(finiteCoord(row.screen.availLeft, row.screen.left), -16000, 32000, 0),
      top: clampWindowDim(finiteCoord(row.screen.availTop, row.screen.top), -16000, 16000, 0),
      width,
      height,
    };
  });
}

/**
 * Where the picked module can go. "Beside this page" only while another pane
 * fits. A browser that can list screens offers "Open on" each other screen.
 * "Open in new window" stays, so a browser without that API (LibreWolf) still
 * has a window the person can drag to a spare monitor.
 */
export function splitPlaceChoices(input: {
  canAdd: boolean;
  screenApi: boolean;
  screens: readonly { id: string; label: string }[] | null;
}): SplitPlaceChoice[] {
  const out: SplitPlaceChoice[] = [];
  if (input.canAdd) out.push({ id: "pane", label: "Beside this page", kind: "pane" });
  if (input.screens && input.screens.length > 0) {
    for (const screen of input.screens) {
      out.push({ id: screen.id, label: screen.label, kind: "screen" });
    }
  } else if (input.screenApi && input.screens == null) {
    out.push({ id: "ask", label: "Open on another screen", kind: "ask" });
  }
  out.push({ id: "window", label: "Open in new window", kind: "window" });
  return out;
}

/** Same-origin module path for a new window. Embed and nested split are already stripped. */
export function splitPopupHref(path: string): string | null {
  const clean = sanitizeSplitPath(path);
  if (!clean || !clean.startsWith("/") || clean.startsWith("//") || clean.includes("://")) return null;
  return clean;
}

export function splitWindowName(moduleId: string): string {
  const id = splitUsageKey(moduleId);
  if (!id) return `${SPLIT_WINDOW_NAME_PREFIX}page`;
  return `${SPLIT_WINDOW_NAME_PREFIX}${id}`;
}

export function splitModuleFromWindowName(name: string): string | null {
  if (!name.startsWith(SPLIT_WINDOW_NAME_PREFIX)) return null;
  return splitUsageKey(name.slice(SPLIT_WINDOW_NAME_PREFIX.length));
}

/**
 * Open a same-origin module window. `open` is window.open. A blocked popup,
 * or a path that is not an app path, does not leave a window behind.
 */
export function openSplitModuleWindow(input: {
  href: string;
  name: string;
  features: string;
  open: (href: string, name: string, features: string) => { opener: unknown } | null;
}): "opened" | "blocked" | "refused" {
  const href = splitPopupHref(input.href);
  if (!href || input.name.length > 80 || input.features.length > 200) return "refused";
  if (/[\s"'<>]/.test(input.name)) return "refused";
  const win = input.open(href, input.name, input.features);
  if (!win) return "blocked";
  try {
    win.opener = null;
  } catch {
    /* the browser already sealed it */
  }
  return "opened";
}

function placeNumber(value: unknown, min: number, max: number): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  if (value < min || value > max) return null;
  return Math.round(value);
}

function parseOnePlace(value: unknown): SplitWindowPlace | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  if (row.mode !== "window" && row.mode !== "screen") return null;
  const width = placeNumber(row.width, 640, 7680);
  const height = placeNumber(row.height, 480, 4320);
  if (width == null || height == null) return null;
  const label = typeof row.label === "string" ? row.label.trim().replace(/\s+/g, " ").slice(0, SPLIT_WINDOW_LABEL) : "";
  const atRaw = typeof row.at === "number" && Number.isFinite(row.at) ? row.at : 0;
  return {
    mode: row.mode,
    label,
    left: placeNumber(row.left, -16000, 32000),
    top: placeNumber(row.top, -16000, 16000),
    width,
    height,
    at: atRaw > 0 ? Math.min(atRaw, 9e15) : 0,
  };
}

/** Places stored on user_home_prefs.layout.splitWindows, or the object itself. */
export function parseSplitWindowPlaces(raw: unknown): Record<string, SplitWindowPlace> {
  const root = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const nested = root[SPLIT_WINDOWS_LAYOUT_KEY];
  const source =
    nested && typeof nested === "object" && !Array.isArray(nested) ? (nested as Record<string, unknown>) : root;
  const out: Record<string, SplitWindowPlace> = {};
  for (const [key, value] of Object.entries(source)) {
    if (Object.keys(out).length >= SPLIT_WINDOW_IDS) break;
    const id = splitUsageKey(key);
    if (!id) continue;
    const place = parseOnePlace(value);
    if (!place) continue;
    const prev = out[id];
    if (!prev || place.at >= prev.at) out[id] = place;
  }
  return out;
}

/** Keep the later `at`. Unknown ids are dropped by the caller. */
export function mergeSplitWindowPlaces(
  left: Record<string, SplitWindowPlace>,
  right: Record<string, SplitWindowPlace>,
): Record<string, SplitWindowPlace> {
  return parseSplitWindowPlaces({ ...left, ...right, ...mergePlaceRows(left, right) });
}

function mergePlaceRows(
  left: Record<string, SplitWindowPlace>,
  right: Record<string, SplitWindowPlace>,
): Record<string, SplitWindowPlace> {
  const out: Record<string, SplitWindowPlace> = {};
  for (const id of new Set([...Object.keys(left), ...Object.keys(right)])) {
    const a = left[id];
    const b = right[id];
    const pick = !a ? b : !b ? a : b.at >= a.at ? b : a;
    if (pick) out[id] = pick;
  }
  return out;
}

export function rememberSplitWindowPlace(
  places: Record<string, SplitWindowPlace>,
  moduleId: string,
  place: SplitWindowPlace,
): Record<string, SplitWindowPlace> {
  const id = splitUsageKey(moduleId);
  if (!id) return places;
  const next = parseOnePlace(place);
  if (!next) return places;
  return mergeSplitWindowPlaces(places, { [id]: next });
}

export function splitWindowsStorageKey(userId: string | null | undefined): string {
  const id = userId && userId.trim() ? userId.trim() : "anon";
  return `${SPLIT_WINDOWS_STORAGE_PREFIX}:${id}`;
}

/** A module id the registry knows, or "same". Junk places are dropped. */
export function assertSplitWindowPlaces(raw: unknown, known: ReadonlySet<string>): Record<string, SplitWindowPlace> {
  const parsed = parseSplitWindowPlaces(raw);
  const out: Record<string, SplitWindowPlace> = {};
  for (const [id, place] of Object.entries(parsed)) {
    if (id !== SPLIT_SAME_ID && !known.has(id)) continue;
    out[id] = place;
    if (Object.keys(out).length >= SPLIT_WINDOW_IDS) break;
  }
  return out;
}
