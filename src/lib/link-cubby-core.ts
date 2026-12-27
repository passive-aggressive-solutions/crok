/**
 * Link Cubby is a cabinet of pointers. A saved item is a title, an address,
 * and a kind. Saving it grants nothing. Opening it goes through the page
 * that already checks permission.
 *
 * Addresses are http(s), mailto, or an app path that starts with one slash.
 */

import { pagePath } from "./page-split-core.ts";
import { restoreRedacted } from "./link-cubby-targets-core.ts";

export const LINK_CUBBY_MAX_DRAWERS = 12;
export const LINK_CUBBY_MAX_ITEMS = 40;
export const LINK_CUBBY_TITLE_MAX = 120;
export const LINK_CUBBY_NAME_MAX = 28;
export const LINK_CUBBY_URL_MAX = 2000;
export const LINK_CUBBY_JSON_MAX = 480_000;
export const LINK_CUBBY_SHORTCUT = "Alt+C";

export const LINK_CUBBY_ITEM_TYPES = [
  "link",
  "page",
  "estimate",
  "project",
  "doc",
  "report",
  "file",
  "image",
  "video",
  "person",
] as const;

export type LinkCubbyItemType = (typeof LINK_CUBBY_ITEM_TYPES)[number];

/** What a saucer bay item does when opened. Old rows have no kind and read as link or place. */
export const LINK_CUBBY_KINDS = ["link", "place", "file", "screenset"] as const;
export type LinkCubbyKind = (typeof LINK_CUBBY_KINDS)[number];
const KIND_SET = new Set<string>(LINK_CUBBY_KINDS);
/** A screen set keeps the main page plus up to this many split panes. */
export const LINK_CUBBY_SET_PANES = 4;

/** Kind for a stored item: the saved kind, else an app path is a place and anything else a link. */
export function itemKind(item: { kind?: unknown; url: string }): LinkCubbyKind {
  if (typeof item.kind === "string" && KIND_SET.has(item.kind)) return item.kind as LinkCubbyKind;
  return item.url.startsWith("/") && !item.url.startsWith("//") ? "place" : "link";
}
export type LinkCubbyTheme = "walnut" | "carbon";
export type LinkCubbyGlass = "full" | "lite" | "off";

const ITEM_TYPE_SET = new Set<string>(LINK_CUBBY_ITEM_TYPES);
const ID_RE = /^[A-Za-z0-9_-]{1,40}$/;

export type LinkCubbyQuery = {
  query<T = Record<string, unknown>>(text: string, params?: unknown[]): Promise<T[]>;
};

export type LinkCubbyScope = { shopId: string; userId: string };

export type StoredItem = {
  id: string;
  title: string;
  url: string;
  type: LinkCubbyItemType;
  addedAt: number;
  /** Saucer kind. Absent on rows saved before the saucer. */
  kind?: LinkCubbyKind;
  /** Screen sets only: split pane paths in order, and which of them are pinned. */
  panes?: string[];
  pins?: boolean[];
  /**
   * Set by the server on load, never stored. "no_access" and "gone" rows carry
   * a word instead of a title and no address (see link-cubby-targets-core.ts).
   */
  access?: "open" | "no_access" | "gone";
  redacted?: boolean;
};

export type StoredDrawer = {
  id: string;
  name: string;
  hue: number;
  items: StoredItem[];
};

export type LinkCubbyRow = {
  found: boolean;
  revision: number;
  theme: LinkCubbyTheme;
  menuOn: boolean;
  drawers: StoredDrawer[];
  updatedAt: string | null;
};

export type LinkCubbyWrite =
  | { ok: true; revision: number; stale: boolean; theme: LinkCubbyTheme; menuOn: boolean }
  | { ok: false; error: string };

export function acceptLinkUrl(input: string): string | null {
  const v = input.trim();
  if (!v || v.length > LINK_CUBBY_URL_MAX) return null;
  if (/[\u0000-\u001F\u007F]/.test(v) || v.includes("\\")) return null;
  if (v.startsWith("//")) return null;
  if (v.startsWith("/")) return v;
  let url: URL;
  try {
    url = new URL(v);
  } catch {
    return null;
  }
  const protocol = url.protocol.toLowerCase();
  if (protocol === "http:" || protocol === "https:") {
    if (!url.hostname) return null;
    return url.toString();
  }
  if (protocol === "mailto:") {
    const addr = url.pathname;
    if (!addr.includes("@") || addr.startsWith("@") || addr.endsWith("@")) return null;
    return url.toString();
  }
  return null;
}

/**
 * An app path without the split-pane flags (embed, split). A page saved from a
 * split pane carries ?embed, and opening that shows the bare pane layout.
 * Web and mail addresses pass through unchanged.
 */
export function cleanPagePath(url: string): string {
  if (!url.startsWith("/") || url.startsWith("//")) return url;
  const cut = url.search(/[?#]/);
  if (cut < 0) return url;
  const hashAt = url.indexOf("#");
  const hash = hashAt < 0 ? "" : url.slice(hashAt);
  const search = url.slice(cut, hashAt < 0 ? undefined : Math.max(hashAt, cut));
  return pagePath(url.slice(0, cut), search, hash);
}

/** Prefix a bare host so the add-link field can take "example.com". The server still rechecks. */
export function sanitizeUrl(input: string): string | null {
  const v = input.trim();
  if (!v) return null;
  if (v.startsWith("/") || /^[a-z][a-z0-9+.-]*:/i.test(v)) return acceptLinkUrl(v);
  return acceptLinkUrl(`https://${v}`);
}

export function parseDrawers(input: unknown): { ok: true; drawers: StoredDrawer[] } | { ok: false; error: string } {
  if (!Array.isArray(input)) return { ok: false, error: "Knapsack needs a list of drawers." };
  if (input.length > LINK_CUBBY_MAX_DRAWERS) {
    return { ok: false, error: `Knapsack holds up to ${LINK_CUBBY_MAX_DRAWERS} drawers.` };
  }
  const drawers: StoredDrawer[] = [];
  const drawerIds = new Set<string>();
  for (const raw of input) {
    if (!raw || typeof raw !== "object") return { ok: false, error: "A drawer is missing." };
    const row = raw as Record<string, unknown>;
    const id = typeof row.id === "string" ? row.id : "";
    if (!ID_RE.test(id) || drawerIds.has(id)) return { ok: false, error: "A drawer id is not valid." };
    drawerIds.add(id);
    const name = typeof row.name === "string" ? row.name.trim() : "";
    if (!name || name.length > LINK_CUBBY_NAME_MAX) return { ok: false, error: "Give the drawer a name." };
    const hue = typeof row.hue === "number" && Number.isInteger(row.hue) ? row.hue : NaN;
    if (hue < 0 || hue > 360) return { ok: false, error: "A drawer color is not valid." };
    if (!Array.isArray(row.items)) return { ok: false, error: "A drawer needs a list of links." };
    if (row.items.length > LINK_CUBBY_MAX_ITEMS) {
      return { ok: false, error: `A drawer holds up to ${LINK_CUBBY_MAX_ITEMS} links.` };
    }
    const items: StoredItem[] = [];
    const itemIds = new Set<string>();
    for (const itemRaw of row.items) {
      if (!itemRaw || typeof itemRaw !== "object") return { ok: false, error: "A link is missing." };
      const item = itemRaw as Record<string, unknown>;
      const itemId = typeof item.id === "string" ? item.id : "";
      if (!ID_RE.test(itemId) || itemIds.has(itemId)) return { ok: false, error: "A link id is not valid." };
      itemIds.add(itemId);
      const title = typeof item.title === "string" ? item.title.trim() : "";
      if (!title || title.length > LINK_CUBBY_TITLE_MAX) return { ok: false, error: "Give the link a title." };
      const url = typeof item.url === "string" ? acceptLinkUrl(item.url) : null;
      if (!url) return { ok: false, error: "That address can't be saved." };
      const type = typeof item.type === "string" ? item.type : "";
      if (!ITEM_TYPE_SET.has(type)) return { ok: false, error: "That link kind can't be saved." };
      const addedAt = typeof item.addedAt === "number" && Number.isFinite(item.addedAt) ? item.addedAt : NaN;
      if (!Number.isFinite(addedAt)) return { ok: false, error: "A link is missing its date." };
      const next: StoredItem = { id: itemId, title, url, type: type as LinkCubbyItemType, addedAt };
      if (item.kind !== undefined) {
        if (typeof item.kind !== "string" || !KIND_SET.has(item.kind)) {
          return { ok: false, error: "That item kind can't be saved." };
        }
        next.kind = item.kind as LinkCubbyKind;
      }
      if (next.kind === "place" || next.kind === "file" || next.kind === "screenset") {
        if (!url.startsWith("/")) return { ok: false, error: "That item needs a CROK address." };
        next.url = cleanPagePath(url);
      }
      if (next.kind === "screenset") {
        const panes = Array.isArray(item.panes) ? item.panes : [];
        if (panes.length < 1 || panes.length > LINK_CUBBY_SET_PANES) {
          return { ok: false, error: `A screen set holds 1 to ${LINK_CUBBY_SET_PANES} extra panes.` };
        }
        const clean: string[] = [];
        for (const pane of panes) {
          const ok = typeof pane === "string" ? acceptLinkUrl(pane) : null;
          if (!ok || !ok.startsWith("/")) return { ok: false, error: "A screen set pane can't be saved." };
          clean.push(cleanPagePath(ok));
        }
        next.panes = clean;
        next.pins = clean.map((_, i) => Array.isArray(item.pins) && item.pins[i] === true);
      } else if (item.panes !== undefined) {
        return { ok: false, error: "Only a screen set has panes." };
      }
      items.push(next);
    }
    drawers.push({ id, name, hue, items });
  }
  const bytes = new TextEncoder().encode(JSON.stringify(drawers)).length;
  if (bytes > LINK_CUBBY_JSON_MAX) return { ok: false, error: "Knapsack is too large." };
  return { ok: true, drawers };
}

export function linkCubbyGlass(support: {
  preserve3d: boolean;
  backdrop: boolean;
  hasSelector: boolean;
  reducedTransparency: boolean;
  software: boolean;
}): LinkCubbyGlass {
  if (!support.preserve3d || !support.hasSelector || !support.backdrop || support.reducedTransparency) return "off";
  if (support.software) return "lite";
  return "full";
}

function themeOf(value: unknown): LinkCubbyTheme {
  return value === "carbon" ? "carbon" : "walnut";
}

function boolOf(value: unknown, fallback: boolean): boolean {
  if (value === true || value === "t" || value === "true") return true;
  if (value === false || value === "f" || value === "false") return false;
  return fallback;
}

function revisionOf(value: unknown): number {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0;
}

export function rowFrom(raw: Record<string, unknown> | undefined): LinkCubbyRow {
  if (!raw) {
    return { found: false, revision: 0, theme: "walnut", menuOn: true, drawers: [], updatedAt: null };
  }
  let drawers: unknown = raw.drawers ?? [];
  if (typeof drawers === "string") {
    try {
      drawers = JSON.parse(drawers) as unknown;
    } catch {
      drawers = [];
    }
  }
  const parsed = parseDrawers(drawers);
  return {
    found: true,
    revision: revisionOf(raw.revision),
    theme: themeOf(raw.theme),
    menuOn: boolOf(raw.menu_on, true),
    drawers: parsed.ok ? parsed.drawers : [],
    updatedAt: raw.updated_at == null ? null : String(raw.updated_at),
  };
}

export async function readLinkCubby(q: LinkCubbyQuery, scope: LinkCubbyScope): Promise<LinkCubbyRow> {
  const rows = await q.query<Record<string, unknown>>(
    `select revision, theme, menu_on, drawers, updated_at
       from link_cubbies
      where shop_id = $1 and user_id = $2`,
    [scope.shopId, scope.userId],
  );
  return rowFrom(rows[0]);
}

async function ready(q: LinkCubbyQuery): Promise<boolean> {
  const rows = await q.query<{ t: string | null }>(`select to_regclass('public.link_cubbies')::text as t`);
  return Boolean(rows[0]?.t);
}

export async function saveLinkCubbyDrawers(
  q: LinkCubbyQuery,
  scope: LinkCubbyScope,
  input: { revision: number; drawers: unknown },
): Promise<LinkCubbyWrite> {
  if (!(await ready(q))) return { ok: false, error: "Knapsack is not set up." };
  const before = await readLinkCubby(q, scope);
  const parsed = parseDrawers(restoreRedacted(input.drawers, before.drawers));
  if (!parsed.ok) return parsed;
  const current = before;
  const stale = current.found && current.revision !== input.revision;
  let rows: { revision: number | string }[];
  try {
    rows = await q.query<{ revision: number | string }>(
      `insert into link_cubbies (shop_id, user_id, revision, theme, menu_on, drawers, updated_at)
       values ($1, $2, 1, 'walnut', true, $3::jsonb, now())
       on conflict (shop_id, user_id) do update set
         revision = link_cubbies.revision + 1,
         drawers = excluded.drawers,
         updated_at = now()
       returning revision`,
      [scope.shopId, scope.userId, JSON.stringify(parsed.drawers)],
    );
  } catch {
    return { ok: false, error: "Knapsack was not saved." };
  }
  const revision = revisionOf(rows[0]?.revision);
  if (!rows[0] || revision < 1) return { ok: false, error: "Knapsack was not saved." };
  const after = await readLinkCubby(q, scope);
  return { ok: true, revision, stale: stale || (!current.found && input.revision !== 0), theme: after.theme, menuOn: after.menuOn };
}

export async function saveLinkCubbyPrefs(
  q: LinkCubbyQuery,
  scope: LinkCubbyScope,
  input: { revision: number; theme?: LinkCubbyTheme; menuOn?: boolean },
): Promise<LinkCubbyWrite> {
  if (!(await ready(q))) return { ok: false, error: "Knapsack is not set up." };
  if (input.theme == null && input.menuOn == null) return { ok: false, error: "Nothing to save." };
  // Finishes are retired (the Knapsack has light and dark only). Any old value is kept as stored.
  const current = await readLinkCubby(q, scope);
  const theme = current.theme;
  const menuOn = input.menuOn ?? current.menuOn;
  const stale = current.found && current.revision !== input.revision;
  let rows: { revision: number | string }[];
  try {
    rows = await q.query<{ revision: number | string }>(
      `insert into link_cubbies (shop_id, user_id, revision, theme, menu_on, drawers, updated_at)
       values ($1, $2, 1, $3, $4, '[]'::jsonb, now())
       on conflict (shop_id, user_id) do update set
         revision = link_cubbies.revision + 1,
         theme = excluded.theme,
         menu_on = excluded.menu_on,
         updated_at = now()
       returning revision`,
      [scope.shopId, scope.userId, theme, menuOn],
    );
  } catch {
    return { ok: false, error: "Knapsack was not saved." };
  }
  const revision = revisionOf(rows[0]?.revision);
  if (!rows[0] || revision < 1) return { ok: false, error: "Knapsack was not saved." };
  return { ok: true, revision, stale: stale || (!current.found && input.revision !== 0), theme, menuOn };
}
