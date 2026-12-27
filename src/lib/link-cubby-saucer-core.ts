/**
 * The saucer's brain, kept pure so it can be tested without a browser:
 * per-user prefs (use counters, pins, sound, which UI), frecency ordering,
 * module-aware bay order, search over saved items, and screen-set restore.
 *
 * Everything here lives in link_cubbies.prefs (jsonb object) and
 * link_cubbies.drawers (jsonb array). No migration is needed.
 */

import { itemKind, type StoredDrawer, type StoredItem } from "./link-cubby-core.ts";
import { hrefWithSplit, parsePageSplitLayout } from "./page-split-core.ts";

export const SAUCER_BAYS_PER_PAGE = 6;
export const SAUCER_USE_MAX = 400;
export const SAUCER_HALF_LIFE_DAYS = 14;
const DAY = 86_400_000;

export type SaucerUi = "saucer" | "cabinet";
export type SaucerUse = { n: number; at: number };
export type SaucerPrefs = {
  ui: SaucerUi;
  muted: boolean;
  use: Record<string, SaucerUse>;
  pins: string[];
};

export const DEFAULT_SAUCER_PREFS: SaucerPrefs = { ui: "saucer", muted: false, use: {}, pins: [] };
const ID_RE = /^[A-Za-z0-9_-]{1,40}$/;

/** Read prefs leniently: anything odd falls back to the default, never an error. */
export function parseSaucerPrefs(raw: unknown): SaucerPrefs {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ...DEFAULT_SAUCER_PREFS, use: {}, pins: [] };
  const r = raw as Record<string, unknown>;
  const use: Record<string, SaucerUse> = {};
  if (r.use && typeof r.use === "object" && !Array.isArray(r.use)) {
    for (const [id, v] of Object.entries(r.use as Record<string, unknown>)) {
      if (!ID_RE.test(id) || !v || typeof v !== "object") continue;
      const n = Number((v as Record<string, unknown>).n);
      const at = Number((v as Record<string, unknown>).at);
      if (Number.isFinite(n) && n > 0 && Number.isFinite(at) && at > 0) use[id] = { n: Math.floor(n), at };
    }
  }
  const pins = Array.isArray(r.pins) ? r.pins.filter((p): p is string => typeof p === "string" && ID_RE.test(p)) : [];
  return {
    ui: r.ui === "cabinet" ? "cabinet" : "saucer",
    muted: r.muted === true,
    use: trimUse(use),
    pins: [...new Set(pins)].slice(0, 480),
  };
}

function trimUse(use: Record<string, SaucerUse>): Record<string, SaucerUse> {
  const entries = Object.entries(use);
  if (entries.length <= SAUCER_USE_MAX) return use;
  entries.sort((a, b) => b[1].at - a[1].at);
  return Object.fromEntries(entries.slice(0, SAUCER_USE_MAX));
}

/** Count one open of an item. Returns new prefs; the old object is untouched. */
export function recordUse(prefs: SaucerPrefs, itemId: string, now: number): SaucerPrefs {
  const prev = prefs.use[itemId];
  return { ...prefs, use: trimUse({ ...prefs.use, [itemId]: { n: (prev?.n ?? 0) + 1, at: now } }) };
}

export function togglePin(prefs: SaucerPrefs, itemId: string): SaucerPrefs {
  const has = prefs.pins.includes(itemId);
  return { ...prefs, pins: has ? prefs.pins.filter((p) => p !== itemId) : [...prefs.pins, itemId] };
}

/** Uses weighted by age: each use halves in value every SAUCER_HALF_LIFE_DAYS since the last one. */
export function frecencyScore(use: SaucerUse | undefined, now: number): number {
  if (!use) return 0;
  const ageDays = Math.max(0, now - use.at) / DAY;
  return use.n * Math.pow(0.5, ageDays / SAUCER_HALF_LIFE_DAYS);
}

/**
 * Bay order: pinned items keep their saved order at the front, then the rest
 * by frecency, ties in saved order. Locked items sink to the end.
 */
export function orderBayItems(items: readonly StoredItem[], prefs: SaucerPrefs, now: number): StoredItem[] {
  const pinned = new Set(prefs.pins);
  const rank = (i: StoredItem) => (i.access && i.access !== "open" ? 2 : pinned.has(i.id) ? 0 : 1);
  return items
    .map((item, index) => ({ item, index, score: frecencyScore(prefs.use[item.id], now) }))
    .sort((a, b) => {
      const ra = rank(a.item);
      const rb = rank(b.item);
      if (ra !== rb) return ra - rb;
      if (ra === 1 && a.score !== b.score) return b.score - a.score;
      return a.index - b.index;
    })
    .map((x) => x.item);
}

/** First path segment, e.g. "/estimates/12?tab=a" -> "estimates". */
export function moduleOfPath(path: string): string {
  const seg = path.split(/[?#]/)[0]!.split("/").filter(Boolean)[0] ?? "";
  return seg.toLowerCase();
}

/**
 * Bays in display order: the bay whose items mostly belong to the current
 * module leads; the rest keep the user's order. Ties keep the user's order.
 */
export function orderBays(drawers: readonly StoredDrawer[], currentPath: string): StoredDrawer[] {
  const mod = moduleOfPath(currentPath);
  if (!mod) return [...drawers];
  let best = -1;
  let bestHits = 0;
  drawers.forEach((d, i) => {
    const hits = d.items.filter((it) => it.url.startsWith("/") && moduleOfPath(it.url) === mod).length;
    if (hits > bestHits) {
      best = i;
      bestHits = hits;
    }
  });
  if (best <= 0) return [...drawers];
  return [drawers[best]!, ...drawers.filter((_, i) => i !== best)];
}

export function bayPage<T>(bays: readonly T[], page: number): { bays: T[]; page: number; pages: number } {
  const pages = Math.max(1, Math.ceil(bays.length / SAUCER_BAYS_PER_PAGE));
  const p = ((page % pages) + pages) % pages;
  return { bays: bays.slice(p * SAUCER_BAYS_PER_PAGE, (p + 1) * SAUCER_BAYS_PER_PAGE), page: p, pages };
}

export type SaucerHit = { item: StoredItem; drawerId: string; score: number };

/** Type-to-search over saved items: title prefix beats word prefix beats substring; frecency breaks ties. */
export function searchSaved(drawers: readonly StoredDrawer[], query: string, prefs: SaucerPrefs, now: number): SaucerHit[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const hits: SaucerHit[] = [];
  for (const d of drawers) {
    for (const item of d.items) {
      if (item.access && item.access !== "open") continue;
      const t = item.title.toLowerCase();
      let base = 0;
      if (t.startsWith(q)) base = 3;
      else if (t.split(/[\s/._-]+/).some((w) => w.startsWith(q))) base = 2;
      else if (t.includes(q) || item.url.toLowerCase().includes(q)) base = 1;
      if (!base) continue;
      hits.push({ item, drawerId: d.id, score: base + Math.min(0.99, frecencyScore(prefs.use[item.id], now) / 100) });
    }
  }
  return hits.sort((a, b) => b.score - a.score).slice(0, 30);
}

/** True for a split pane that runs a Windows desktop session. */
export function isWindowsPane(path: string): boolean {
  return moduleOfPath(path) === "windows";
}

export type ScreenSetPlan = {
  href: string;
  panes: string[];
  pins: boolean[];
  unavailable: string[];
};

/**
 * Turn a saved screen set into the address to open. Windows panes beyond the
 * user's available Windows logins are left out and listed as unavailable;
 * the rest of the set still opens.
 */
export function planScreenSet(item: StoredItem, windowsLogins: number): ScreenSetPlan | null {
  if (itemKind(item) !== "screenset" || !item.panes?.length) return null;
  let windows = isWindowsPane(item.url) ? 1 : 0;
  const panes: string[] = [];
  const pins: boolean[] = [];
  const unavailable: string[] = [];
  item.panes.forEach((pane, i) => {
    if (isWindowsPane(pane)) {
      if (windows >= windowsLogins) {
        unavailable.push(pane);
        return;
      }
      windows += 1;
    }
    panes.push(pane);
    pins.push(item.pins?.[i] === true);
  });
  const cut = item.url.search(/[?#]/);
  const pathname = cut < 0 ? item.url : item.url.slice(0, cut);
  const rest = cut < 0 ? "" : item.url.slice(cut);
  const hashAt = rest.indexOf("#");
  const search = hashAt < 0 ? rest : rest.slice(0, hashAt);
  const hash = hashAt < 0 ? "" : rest.slice(hashAt);
  return { href: hrefWithSplit(pathname, search, hash, panes), panes, pins, unavailable };
}

/** Capture the current split view as a screen-set item body. */
export function captureScreenSet(mainPath: string, panes: readonly string[], pins: readonly boolean[]): Pick<StoredItem, "url" | "kind" | "panes" | "pins"> {
  return { url: mainPath, kind: "screenset", panes: [...panes], pins: panes.map((_, i) => pins[i] === true) };
}

export const SAUCER_PREFS_MAX = 64_000;
type PrefsQuery = { query<T = Record<string, unknown>>(text: string, params?: unknown[]): Promise<T[]> };

/** This person's Knapsack prefs from link_cubbies.prefs. Missing row or table reads as defaults. */
export async function readSaucerPrefsRow(q: PrefsQuery, scope: { shopId: string; userId: string }): Promise<SaucerPrefs> {
  try {
    const rows = await q.query<{ prefs: unknown }>(
      `select prefs from link_cubbies where shop_id = $1 and user_id = $2`,
      [scope.shopId, scope.userId],
    );
    let raw: unknown = rows[0]?.prefs ?? null;
    if (typeof raw === "string") raw = JSON.parse(raw) as unknown;
    return parseSaucerPrefs(raw);
  } catch {
    return parseSaucerPrefs(null);
  }
}

/** Save prefs into the existing prefs column (no migration). Only the known keys are written. */
export async function writeSaucerPrefsRow(
  q: PrefsQuery,
  scope: { shopId: string; userId: string },
  input: unknown,
): Promise<{ ok: true; prefs: SaucerPrefs } | { ok: false; error: string }> {
  const prefs = parseSaucerPrefs(input);
  const json = JSON.stringify(prefs);
  if (json.length > SAUCER_PREFS_MAX) return { ok: false, error: "Knapsack settings are too large." };
  try {
    await q.query(
      `insert into link_cubbies (shop_id, user_id, revision, theme, menu_on, drawers, prefs, updated_at)
       values ($1, $2, 1, 'walnut', true, '[]'::jsonb, $3::jsonb, now())
       on conflict (shop_id, user_id) do update set prefs = link_cubbies.prefs || excluded.prefs`,
      [scope.shopId, scope.userId, json],
    );
  } catch {
    return { ok: false, error: "Knapsack settings were not saved." };
  }
  return { ok: true, prefs };
}

/**
 * Pins for the live split panes, read from the split-view memory entries
 * (`crok-page-split:<user>`). The entry whose paths match the open panes wins;
 * slot 0 of its pins is the main page, so pane pins start at slot 1.
 */
export function livePanePins(entries: readonly (string | null)[], panes: readonly string[]): boolean[] {
  for (const raw of entries) {
    const layout = parsePageSplitLayout(raw);
    if (layout.paths.length === panes.length && layout.paths.every((p, i) => p === panes[i])) {
      return layout.pins.slice(1, panes.length + 1).map((p) => p === true);
    }
  }
  return panes.map(() => false);
}

export type PlaceHit = { title: string; url: string; kind: "place"; group: "screen" | "job" };
export const PLACE_QUERY_MAX = 60;

/**
 * CROK-wide places for the tray: screens this person may open (the caller's
 * canOpen is the shell rule) whose label matches, then jobs/estimates by name.
 * Screens with a query or a ":param" path are skipped; they need context.
 */
export function rankPlaces(
  query: string,
  screens: readonly { label: string; path: string; query?: string }[],
  canOpen: (screen: { label: string; path: string }) => boolean,
  jobs: readonly { id: number | string; label: string }[],
  limit = 12,
): PlaceHit[] {
  const q = query.trim().toLowerCase().slice(0, PLACE_QUERY_MAX);
  if (q.length < 2) return [];
  const scored: { hit: PlaceHit; score: number }[] = [];
  for (const s of screens) {
    if (s.query || s.path.includes(":") || s.path.includes("$")) continue;
    const label = s.label.toLowerCase();
    const score = label.startsWith(q) ? 3 : label.split(/\s+/).some((w) => w.startsWith(q)) ? 2 : label.includes(q) ? 1 : 0;
    if (score && canOpen(s)) scored.push({ hit: { title: s.label, url: s.path, kind: "place", group: "screen" }, score: score + 0.5 });
  }
  for (const j of jobs) {
    const label = j.label.trim();
    if (!label) continue;
    scored.push({ hit: { title: label.slice(0, 110), url: `/jobs/${encodeURIComponent(String(j.id))}`, kind: "place", group: "job" }, score: label.toLowerCase().startsWith(q) ? 2 : 1 });
  }
  const seen = new Set<string>();
  return scored
    .sort((a, b) => b.score - a.score)
    .map((x) => x.hit)
    .filter((h) => (seen.has(h.url) ? false : (seen.add(h.url), true)))
    .slice(0, limit);
}

export type FileOpenPlan = { href: string; request: { kind: "cell" | "word" | "slide" | "pdf"; docId: string; name: string } | null };

const OFFICE_EXT: Record<string, NonNullable<FileOpenPlan["request"]>["kind"]> = {
  xlsx: "cell", xls: "cell", xlsm: "cell", ods: "cell", csv: "cell",
  docx: "word", doc: "word", odt: "word", rtf: "word",
  pptx: "slide", ppt: "slide", odp: "slide",
  pdf: "pdf",
};

/**
 * Where a saved file item opens. A file whose title (or address) has an
 * office extension and whose address names a saved doc opens in that office
 * app, through the My Files -> office desk hand-off. Anything else opens at
 * its own address.
 */
export function planFileOpen(item: { kind?: unknown; url: string; title: string }): FileOpenPlan | null {
  if (itemKind(item) !== "file") return null;
  const extOf = (s: string) => (/\.([a-z0-9]{2,5})(?:[?#]|$)/i.exec(s)?.[1] ?? "").toLowerCase();
  const kind = OFFICE_EXT[extOf(item.title)] ?? OFFICE_EXT[extOf(item.url)];
  const url = new URL(item.url, "https://crok.invalid");
  const docId =
    url.searchParams.get("file") ??
    url.searchParams.get("doc") ??
    /^\/files\/(?:open\/)?([A-Za-z0-9_-]{1,64})$/.exec(url.pathname)?.[1] ??
    /^\/apps\/(?:spreadsheet|document|slides|pdf)\/([A-Za-z0-9_-]{1,64})$/.exec(url.pathname)?.[1] ??
    null;
  if (!kind || !docId) return { href: item.url, request: null };
  const path = kind === "cell" ? "/apps/spreadsheet" : kind === "word" ? "/apps/document" : kind === "slide" ? "/apps/slides" : "/apps/pdf";
  return { href: path, request: { kind, docId, name: item.title } };
}
