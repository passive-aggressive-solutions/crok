/**
 * ME homepage (S-12) widget layout: which widgets are on, their order, and each
 * widget's settings. Pure (no imports) so the server, the browser and the
 * node tests share one validator. Stored per user in user_home_prefs.layout.
 *
 * Adding a widget: add its id to WIDGET_IDS, its settings type + default to
 * WidgetSettings / DEFAULT_SETTINGS, a sanitizer to SANITIZE, and a definition
 * in src/components/me-widgets.tsx (title, render, optional settings editor).
 */

export const WIDGET_IDS = ["weather", "clock", "links", "feedback", "notes", "settings"] as const;
export type WidgetId = (typeof WIDGET_IDS)[number];

export type GeoPlace = { name: string; lat: number; lon: number; tz?: string };
export type TempUnits = "F" | "C";

export type WidgetSettings = {
  weather: { location: GeoPlace | null; units: TempUnits };
  clock: { tz2: string; label2: string; hour24: boolean };
  links: { links: QuickLink[] };
  feedback: Record<string, never>;
  notes: { text: string };
  settings: Record<string, never>;
};
export type QuickLink = { name: string; url: string };

export type HomeWidget = { id: WidgetId; on: boolean };
export type HomeLayout = { v: number; widgets: HomeWidget[]; settings: WidgetSettings };

export const NOTE_MAX = 5000;
export const LINKS_MAX = 20;
export const LINK_NAME_MAX = 60;
export const LINK_URL_MAX = 2000;
/** Whole layout JSON cap (notes are the only big field). */
export const LAYOUT_JSON_MAX = 32_000;

/** New users: Weather, Quick links, Feedback, Settings. (My Files and Office
 * documents widgets were removed; the My Files tab covers them. Saved layouts
 * that still list "files" or "office" lose them in validateLayout.) */
export const DEFAULT_ON: readonly WidgetId[] = ["weather", "links", "feedback", "settings"];

/** Saved layouts carry the version they were written at. */
export const LAYOUT_VERSION = 2;

/**
 * Widgets added after v1 that should start ON for people who already saved a
 * layout: a saved layout older than `v` that does not list the widget gets it
 * switched on, placed after `after`. Anything else new is appended off.
 */
const ADDED_ON: Partial<Record<WidgetId, { v: number; after: WidgetId }>> = {
  feedback: { v: 2, after: "links" },
};

export const DEFAULT_SETTINGS: WidgetSettings = {
  weather: { location: null, units: "F" },
  clock: { tz2: "", label2: "", hour24: false },
  links: { links: [] },
  feedback: {},
  notes: { text: "" },
  settings: {},
};

export function isWidgetId(v: unknown): v is WidgetId {
  return typeof v === "string" && (WIDGET_IDS as readonly string[]).includes(v);
}

export function defaultLayout(): HomeLayout {
  const off = WIDGET_IDS.filter((id) => !DEFAULT_ON.includes(id));
  return {
    v: LAYOUT_VERSION,
    widgets: [...DEFAULT_ON.map((id) => ({ id, on: true })), ...off.map((id) => ({ id, on: false }))],
    settings: structuredCloneJson(DEFAULT_SETTINGS),
  };
}

function structuredCloneJson<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T;
}

function obj(v: unknown): Record<string, unknown> {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

function str(v: unknown, max: number): string {
  return typeof v === "string" ? v.trim().slice(0, max) : "";
}

/** Accepts "example.com" (adds https://); null unless the result is http(s). */
export function normalizeUrl(input: unknown): string | null {
  const raw = typeof input === "string" ? input.trim() : "";
  if (!raw || raw.length > LINK_URL_MAX) return null;
  const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(raw) ? raw : `https://${raw}`;
  let u: URL;
  try {
    u = new URL(withScheme);
  } catch {
    return null;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return null;
  if (!u.hostname || u.username || u.password) return null;
  const out = u.toString();
  return out.length > LINK_URL_MAX ? null : out;
}

export function isTimeZone(tz: unknown): tz is string {
  if (typeof tz !== "string" || !tz || tz.length > 64) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export function sanitizePlace(v: unknown): GeoPlace | null {
  const o = obj(v);
  const lat = typeof o.lat === "number" ? o.lat : Number.NaN;
  const lon = typeof o.lon === "number" ? o.lon : Number.NaN;
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  if (lat < -90 || lat > 90 || lon < -180 || lon > 180) return null;
  const name = str(o.name, 120) || "My location";
  const place: GeoPlace = { name, lat: Math.round(lat * 1e4) / 1e4, lon: Math.round(lon * 1e4) / 1e4 };
  if (isTimeZone(o.tz)) place.tz = o.tz;
  return place;
}

const SANITIZE: { [K in WidgetId]: (v: unknown) => WidgetSettings[K] } = {
  weather: (v) => {
    const o = obj(v);
    return { location: sanitizePlace(o.location), units: o.units === "C" ? "C" : "F" };
  },
  clock: (v) => {
    const o = obj(v);
    const tz2 = isTimeZone(o.tz2) ? (o.tz2 as string) : "";
    return { tz2, label2: tz2 ? str(o.label2, 40) : "", hour24: o.hour24 === true };
  },
  links: (v) => {
    const list = Array.isArray(obj(v).links) ? (obj(v).links as unknown[]) : [];
    const links: QuickLink[] = [];
    for (const item of list) {
      if (links.length >= LINKS_MAX) break;
      const o = obj(item);
      const url = normalizeUrl(o.url);
      if (!url) continue;
      links.push({ name: str(o.name, LINK_NAME_MAX) || new URL(url).hostname, url });
    }
    return { links };
  },
  feedback: () => ({}),
  notes: (v) => {
    const t = obj(v).text;
    return { text: typeof t === "string" ? t.slice(0, NOTE_MAX) : "" };
  },
  settings: () => ({}),
};

export function sanitizeSettings<K extends WidgetId>(id: K, v: unknown): WidgetSettings[K] {
  return SANITIZE[id](v);
}

/**
 * Anything -> a valid layout. Unknown widgets and keys are dropped, duplicates
 * keep their first position, widgets the saved layout does not know yet (added
 * in a later release) are appended switched off (or switched on once, see
 * ADDED_ON), and every settings block is sanitized. null/garbage gives the
 * default layout.
 */
export function validateLayout(raw: unknown): HomeLayout {
  const o = obj(raw);
  if (!Array.isArray(o.widgets)) return defaultLayout();
  const seen = new Set<WidgetId>();
  const widgets: HomeWidget[] = [];
  for (const w of o.widgets as unknown[]) {
    const wo = obj(w);
    if (!isWidgetId(wo.id) || seen.has(wo.id)) continue;
    seen.add(wo.id);
    widgets.push({ id: wo.id, on: wo.on === true });
  }
  const savedV = typeof o.v === "number" && Number.isFinite(o.v) ? o.v : 1;
  for (const id of WIDGET_IDS) {
    if (seen.has(id)) continue;
    const added = ADDED_ON[id];
    if (added && savedV < added.v) {
      const at = widgets.findIndex((w) => w.id === added.after);
      widgets.splice(at < 0 ? widgets.length : at + 1, 0, { id, on: true });
    } else {
      widgets.push({ id, on: false });
    }
  }
  const s = obj(o.settings);
  const settings = {} as WidgetSettings;
  for (const id of WIDGET_IDS) {
    (settings as Record<WidgetId, unknown>)[id] = SANITIZE[id](s[id] ?? DEFAULT_SETTINGS[id]);
  }
  return { v: LAYOUT_VERSION, widgets, settings };
}

/** Move the widget at index `from` to index `to` (drag or up/down). */
export function moveWidget(layout: HomeLayout, from: number, to: number): HomeLayout {
  const n = layout.widgets.length;
  if (from === to || from < 0 || to < 0 || from >= n || to >= n) return layout;
  const widgets = [...layout.widgets];
  const [w] = widgets.splice(from, 1);
  widgets.splice(to, 0, w);
  return { ...layout, widgets };
}

export function setWidgetOn(layout: HomeLayout, id: WidgetId, on: boolean): HomeLayout {
  return { ...layout, widgets: layout.widgets.map((w) => (w.id === id ? { ...w, on } : w)) };
}

export function setWidgetSettings<K extends WidgetId>(
  layout: HomeLayout,
  id: K,
  next: WidgetSettings[K],
): HomeLayout {
  return { ...layout, settings: { ...layout.settings, [id]: sanitizeSettings(id, next) } };
}
