/**
 * Company map: the private globe of a company's offices, job worksites,
 * prospects, and the places its people recommend.
 *
 * Pure rules live here so tests can run them without a server: who may do
 * what, how ratings average, how a geocoder answer is read, how far away a
 * place is, and the SQL that reads and writes the three company_map_* tables.
 *
 * Every query in this file runs inside withShopScope (see company-map.ts), so
 * forced row security already limits rows to one shop. The shop id is also in
 * each WHERE clause, so a missing setting finds nothing instead of everything.
 */

import {
  cleanStars,
  cleanVisibility,
  canSeeFavorite,
  normalizeSharedWith,
  summarizeRatings,
  FAVORITE_VISIBILITIES,
  SHARED_WITH_MAX,
  type FavoriteAccess,
  type FavoriteVisibility,
  type RatingRow,
  type RatingSummary,
  type CommentRow,
  type MapPlace,
  type Thumb,
} from "../../packages/globe/src/index.ts";

export {
  cleanStars,
  cleanVisibility,
  canSeeFavorite,
  normalizeSharedWith,
  summarizeRatings,
  FAVORITE_VISIBILITIES,
  SHARED_WITH_MAX,
  type FavoriteAccess,
  type FavoriteVisibility,
  type RatingRow,
  type RatingSummary,
  type CommentRow,
  type MapPlace,
  type Thumb,
};

export const COMPANY_MAP_SCREEN = 785;
export const COMPANY_MAP_PATH = "/apps/company-map";
export const COMPANY_MAP_MODULE = "company-map";

export const MAP_KINDS = ["office", "job", "prospect"] as const;
export type MapKind = (typeof MAP_KINDS)[number];
export type MapLayer = MapKind | "favorite";
export const MAP_LAYERS: readonly MapLayer[] = ["office", "job", "prospect", "favorite"];

export const FAVORITE_CATEGORIES = ["restaurant", "hotel", "coffee", "fuel", "supplier", "parking", "other"] as const;
export type FavoriteCategory = (typeof FAVORITE_CATEGORIES)[number];

export const FAVORITE_NAME_MAX = 120;
export const FAVORITE_ADDRESS_MAX = 300;
export const FAVORITE_NOTES_MAX = 2000;
export const RATING_COMMENT_MAX = 500;
export const COMMENT_MAX = 1000;
export const GEO_ADDRESS_MAX = 600;
/** Records the map looks up on its own per request. Keeps a self-hosted geocoder unhurried. */
export const GEOCODE_BATCH = 8;
/** Pause between lookups when an owner asks to locate every missing office. */
export const GEOCODE_PAUSE_MS = 250;
/** Cap for one Locate all pass, so a bad address list cannot run all day. */
export const LOCATE_ALL_MAX = 200;

export const LAYER_LABEL: Record<MapLayer, string> = {
  office: "Offices",
  job: "Worksites",
  prospect: "Prospects",
  favorite: "Favorites",
};

/** The shape each layer draws. Shapes and words carry the meaning, never color alone. */
export const LAYER_SHAPE: Record<MapLayer, "square" | "triangle" | "diamond" | "circle"> = {
  office: "square",
  job: "triangle",
  prospect: "diamond",
  favorite: "circle",
};

export const CATEGORY_LABEL: Record<FavoriteCategory, string> = {
  restaurant: "Restaurant",
  hotel: "Hotel",
  coffee: "Coffee",
  fuel: "Fuel",
  supplier: "Supplier counter",
  parking: "Parking",
  other: "Other",
};

// ---------------------------------------------------------------- permissions

export type AccessLevel = "none" | "view" | "edit" | "admin";

export type MapActor = {
  userId: string;
  role: string;
  isOwner: boolean;
  isDeveloper: boolean;
  isManager?: boolean;
  access: Record<string, AccessLevel | string | undefined>;
};

export type MapCaps = {
  view: boolean;
  seeOffices: boolean;
  seeJobs: boolean;
  seeProspects: boolean;
  addFavorite: boolean;
  rate: boolean;
  moderate: boolean;
  pinOffices: boolean;
  pinJobs: boolean;
  pinProspects: boolean;
  /** Owner or admin. Fills every missing office pin in one pass. */
  locateAll: boolean;
};

const NO_CAPS: MapCaps = {
  view: false,
  seeOffices: false,
  seeJobs: false,
  seeProspects: false,
  addFavorite: false,
  rate: false,
  moderate: false,
  pinOffices: false,
  pinJobs: false,
  pinProspects: false,
  locateAll: false,
};

function roleSlug(role: string): string {
  return String(role ?? "").trim().toLowerCase().replace(/[\s-]+/g, "_");
}

function levelAtLeast(level: unknown, min: AccessLevel): boolean {
  const order: AccessLevel[] = ["none", "view", "edit", "admin"];
  const have = order.indexOf((typeof level === "string" ? level : "none") as AccessLevel);
  return have >= order.indexOf(min);
}

/**
 * What one person may do on the company map.
 *
 * `open` is the screen rule (canOpenScreen for the map). `jobsOpen` and
 * `crmOpen` are the same rule for the Jobs and CRM screens, so a person sees
 * worksites and prospects only when they could already open those records.
 *
 * - Viewer role: looks only.
 * - Everyone else who can open the map: adds favorites and rates them.
 * - A person edits or deletes their own favorite. Owner, Admin, a manager,
 *   and a developer moderate every favorite.
 * - Pins: offices by Owner, Admin, or CROKPIT edit; worksites by Job edit;
 *   prospects by CRM edit.
 */
export function mapCaps(actor: MapActor, rule: { open: boolean; jobsOpen: boolean; crmOpen: boolean }): MapCaps {
  if (!rule.open) return { ...NO_CAPS };
  const role = roleSlug(actor.role);
  const boss = actor.isOwner || actor.isDeveloper || role === "owner";
  const admin = boss || role === "admin";
  const viewerOnly = !boss && role === "viewer";
  return {
    view: true,
    seeOffices: true,
    seeJobs: rule.jobsOpen,
    seeProspects: rule.crmOpen,
    addFavorite: !viewerOnly,
    rate: !viewerOnly,
    moderate: admin || actor.isManager === true,
    pinOffices: admin || levelAtLeast(actor.access.crok, "edit"),
    pinJobs: rule.jobsOpen && (boss || levelAtLeast(actor.access.job, "edit")),
    pinProspects: rule.crmOpen && (boss || levelAtLeast(actor.access.crm, "edit")),
    locateAll: admin,
  };
}

/** Edit or delete one favorite: the person who added it, or a moderator. */
export function canChangeFavorite(caps: MapCaps, userId: string, createdBy: string): boolean {
  if (!caps.view) return false;
  if (caps.moderate) return true;
  return caps.addFavorite && Boolean(userId) && userId === createdBy;
}

// ---------------------------------------------------------------- personal favorites

export const VISIBILITY_LABEL: Record<FavoriteVisibility, string> = {
  company: "Company",
  personal: "Personal",
};

/**
 * Edit, move, delete, and change visibility or sharing.
 * - company: the person who added it, or a moderator (as before).
 * - personal: only the person who added it.
 * Whoever cannot see it cannot change it.
 */
export function canManageFavorite(caps: MapCaps, userId: string, fav: FavoriteAccess): boolean {
  if (!canSeeFavorite(userId, fav)) return false;
  if (fav.visibility === "personal") return caps.view && caps.addFavorite && Boolean(userId) && userId === fav.createdBy;
  return canChangeFavorite(caps, userId, fav.createdBy);
}

export function canPin(caps: MapCaps, kind: MapKind): boolean {
  if (kind === "office") return caps.pinOffices;
  if (kind === "job") return caps.pinJobs;
  return caps.pinProspects;
}

// ---------------------------------------------------------------- ratings

/** "4.3 of 5 from 3 people", for screen readers and the list. */
export function ratingText(summary: RatingSummary): string {
  if (summary.average == null) return "No ratings yet";
  const who = summary.count === 1 ? "1 person" : `${summary.count} people`;
  return `${summary.average.toFixed(1)} of 5 from ${who}`;
}

// ---------------------------------------------------------------- comments and thumbs


/** A comment's text: trimmed, 1 to COMMENT_MAX characters, or null. */
export function cleanComment(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const text = value.trim();
  if (!text || text.length > COMMENT_MAX) return null;
  return text;
}

/** Comment and give a thumb: the same people who may rate. */
export function canComment(caps: MapCaps): boolean {
  return caps.view && caps.rate;
}

/** Edit or delete one comment: its author, or a moderator. */
export function canChangeComment(caps: MapCaps, userId: string, authorId: string): boolean {
  if (!caps.view) return false;
  if (caps.moderate) return true;
  return caps.rate && Boolean(userId) && userId === authorId;
}

/** Tapping the thumb you already gave clears it. Tapping the other one switches to it. */
export function nextThumb(current: Thumb, tapped: 1 | -1): Thumb {
  return current === tapped ? 0 : tapped;
}

/** "3 up, 1 down" for screen readers. */
export function thumbText(row: Pick<CommentRow, "up" | "down">): string {
  return `${row.up} up, ${row.down} down`;
}

/** True once the text was changed after it was posted. */
export function commentEdited(row: Pick<CommentRow, "createdAt" | "updatedAt">): boolean {
  const a = Date.parse(row.createdAt);
  const b = Date.parse(row.updatedAt);
  return Number.isFinite(a) && Number.isFinite(b) && b - a > 1000;
}

// ---------------------------------------------------------------- geometry

export type LatLng = { lat: number; lng: number };

export function validPoint(lat: unknown, lng: unknown): LatLng | null {
  const a = typeof lat === "number" ? lat : Number(lat);
  const b = typeof lng === "number" ? lng : Number(lng);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  if (a < -90 || a > 90 || b < -180 || b > 180) return null;
  return { lat: Math.round(a * 1e6) / 1e6, lng: Math.round(b * 1e6) / 1e6 };
}

/** Great-circle distance in kilometres. */
export function distanceKm(a: LatLng, b: LatLng): number {
  const r = 6371.0088;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * r * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function distanceText(km: number, unit: "mi" | "km" = "mi"): string {
  const v = unit === "mi" ? km * 0.621371 : km;
  if (v < 10) return `${v.toFixed(1)} ${unit}`;
  return `${Math.round(v).toLocaleString("en-US")} ${unit}`;
}

/**
 * Link that opens the device's own maps app with directions. iPhone, iPad,
 * and Mac use the maps: scheme. Everything else uses geo:, which Android and
 * most desktop map apps answer. Nothing is sent to a web service.
 */
export function directionsHref(point: LatLng, label: string, userAgent: string): string {
  const at = `${point.lat},${point.lng}`;
  const name = encodeURIComponent(label.replace(/[()]/g, " ").trim().slice(0, 80));
  if (/iPhone|iPad|iPod|Macintosh/i.test(userAgent)) return `maps://?daddr=${at}&q=${name}`;
  return `geo:${at}?q=${at}(${name})`;
}

// ---------------------------------------------------------------- addresses and geocoding

/** One line from address parts. Blank parts drop out. */
export function joinAddress(parts: readonly (string | null | undefined)[]): string {
  return parts
    .map((p) => String(p ?? "").replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .join(", ")
    .slice(0, GEO_ADDRESS_MAX);
}

/** Compare addresses without case, spacing, or punctuation noise. */
export function addressKey(address: string): string {
  return address.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

export type CachedGeo = {
  lat: number | null;
  lng: number | null;
  address: string;
  source: "geocoder" | "manual";
  status: "found" | "not_found";
};

/**
 * Does this record need a geocoder lookup now?
 * - A hand-placed pin is kept, even when the address changes.
 * - A blank address cannot be looked up (place the pin by hand).
 * - A cached found or not-found answer is reused only while the address is the same.
 * - A not-found answer is looked up again after the address changes.
 */
export function needsGeocode(address: string, cached: CachedGeo | null | undefined): boolean {
  if (cached?.source === "manual") return false;
  if (!addressKey(address)) return false;
  if (!cached) return true;
  if (addressKey(cached.address) !== addressKey(address)) return true;
  return false;
}

export type OfficeGeoStep = "keep" | "clear" | "lookup";

/**
 * What to do with an office pin when the office is saved.
 * A hand-placed pin stays. A blank address drops a geocoder cache.
 * A changed address, including one that was not found, is looked up again.
 */
export function officeGeoStep(previousAddress: string, nextAddress: string, cached: CachedGeo | null | undefined): OfficeGeoStep {
  if (cached?.source === "manual") return "keep";
  if (!addressKey(nextAddress)) return cached ? "clear" : "keep";
  if (needsGeocode(nextAddress, cached)) return "lookup";
  if (addressKey(previousAddress) !== addressKey(nextAddress)) return "lookup";
  return "keep";
}

/** One line the geocoder and the map both use for an office. */
export function officeAddress(parts: {
  address1?: string | null;
  address2?: string | null;
  city?: string | null;
  region?: string | null;
  postalCode?: string | null;
  country?: string | null;
}): string {
  return joinAddress([parts.address1, parts.address2, parts.city, parts.region, parts.postalCode, parts.country]);
}

export type OfficeGeoResult = "kept" | "cleared" | "found" | "not_found" | "manual";

/**
 * Clear a stale geocoder cache when the address changed, then look the new
 * address up. A manual result is not cached, so the pin can be placed by hand.
 */
export async function applyOfficeGeocode(input: {
  previousAddress: string;
  nextAddress: string;
  cached: CachedGeo | null | undefined;
  lookup: (address: string) => Promise<GeocodeOutcome>;
  clear: () => Promise<void>;
  write: (address: string, point: LatLng | null) => Promise<void>;
}): Promise<OfficeGeoResult> {
  const step = officeGeoStep(input.previousAddress, input.nextAddress, input.cached);
  if (step === "keep") return "kept";
  const addressChanged = addressKey(input.previousAddress) !== addressKey(input.nextAddress);
  if (step === "clear" || (input.cached && input.cached.source !== "manual" && addressChanged)) {
    await input.clear();
  }
  if (step === "clear") return "cleared";
  const answer = await input.lookup(input.nextAddress);
  if (answer.status === "manual") return "manual";
  await input.write(input.nextAddress, answer.status === "found" ? answer.point : null);
  return answer.status;
}

export type GeocoderConfig =
  | { ok: true; url: string; kind: "nominatim" | "photon" | "auto" }
  | { ok: false; reason: "off" | "bad_url" | "public_host" };

/** Public geocoders. Using one sends company addresses to someone else, so it needs an explicit opt-in. */
const PUBLIC_GEOCODERS = [
  /(^|\.)nominatim\.openstreetmap\.org$/i,
  /(^|\.)photon\.komoot\.io$/i,
  /(^|\.)google(apis)?\.com$/i,
  /(^|\.)mapbox\.com$/i,
  /(^|\.)here\.com$/i,
  /(^|\.)arcgis\.com$/i,
  /(^|\.)locationiq\.com$/i,
  /(^|\.)opencagedata\.com$/i,
  /(^|\.)geocode\.maps\.co$/i,
];

export function geocoderConfig(env: Record<string, string | undefined>): GeocoderConfig {
  const raw = String(env.CROK_GEOCODER_URL ?? "").trim();
  if (!raw) return { ok: false, reason: "off" };
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, reason: "bad_url" };
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return { ok: false, reason: "bad_url" };
  if (url.username || url.password) return { ok: false, reason: "bad_url" };
  const allowPublic = String(env.CROK_GEOCODER_ALLOW_PUBLIC ?? "").trim() === "1";
  if (!allowPublic && PUBLIC_GEOCODERS.some((re) => re.test(url.hostname))) return { ok: false, reason: "public_host" };
  const k = String(env.CROK_GEOCODER_KIND ?? "").trim().toLowerCase();
  const kind = k === "nominatim" || k === "photon" ? k : "auto";
  return { ok: true, url: url.toString().replace(/\/+$/, ""), kind };
}

/** The request for one address. Nominatim: /search. Photon: /api. */
export function geocodeRequestUrl(cfg: { url: string; kind: "nominatim" | "photon" | "auto" }, address: string): string {
  const q = encodeURIComponent(address.slice(0, GEO_ADDRESS_MAX));
  if (cfg.kind === "photon") return `${cfg.url}/api?q=${q}&limit=1`;
  return `${cfg.url}/search?format=jsonv2&limit=1&q=${q}`;
}

/** Read the first point from a Nominatim (array of {lat, lon}) or Photon (GeoJSON) answer. */
export function parseGeocodeAnswer(body: unknown): LatLng | null {
  if (Array.isArray(body)) {
    const first = body[0] as { lat?: unknown; lon?: unknown } | undefined;
    return first ? validPoint(first.lat, first.lon) : null;
  }
  if (body && typeof body === "object") {
    const features = (body as { features?: unknown }).features;
    if (Array.isArray(features) && features.length) {
      const coords = (features[0] as { geometry?: { coordinates?: unknown } })?.geometry?.coordinates;
      if (Array.isArray(coords) && coords.length >= 2) return validPoint(coords[1], coords[0]);
    }
  }
  return null;
}

export type GeocodeOutcome =
  | { status: "found"; point: LatLng }
  | { status: "not_found" }
  /** The geocoder is off, refused, or did not answer. Nothing is cached; people place the pin by hand. */
  | { status: "manual"; reason: string };

/**
 * Look up one address with a fetch the caller supplies. Any failure falls
 * back to manual placement. Only a clean "no match" is cached as not found.
 */
export async function geocodeOne(
  cfg: GeocoderConfig,
  address: string,
  fetcher: (url: string) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>,
): Promise<GeocodeOutcome> {
  if (!cfg.ok) return { status: "manual", reason: cfg.reason };
  if (!addressKey(address)) return { status: "manual", reason: "no_address" };
  const tries: ("nominatim" | "photon")[] = cfg.kind === "auto" ? ["nominatim", "photon"] : [cfg.kind];
  let lastReason = "no_answer";
  for (const kind of tries) {
    try {
      const res = await fetcher(geocodeRequestUrl({ url: cfg.url, kind }, address));
      if (!res.ok) {
        lastReason = `http_${res.status}`;
        continue;
      }
      const body = await res.json();
      const point = parseGeocodeAnswer(body);
      if (point) return { status: "found", point };
      const empty = (Array.isArray(body) && body.length === 0) ||
        (body && typeof body === "object" && Array.isArray((body as { features?: unknown[] }).features) &&
          (body as { features: unknown[] }).features.length === 0);
      if (empty) return { status: "not_found" };
      lastReason = "unreadable";
    } catch {
      lastReason = "no_answer";
    }
  }
  return { status: "manual", reason: lastReason };
}

// ---------------------------------------------------------------- basemap

export type BasemapConfig =
  | { mode: "outline" }
  | { mode: "pmtiles"; source: "file" | "url" | "accel"; glyphs: boolean; maxZoom: number };

/**
 * Which basemap this install shows.
 * - Nothing set: the bundled world outline (Natural Earth, public domain). Works offline.
 * - CROK_MAP_PMTILES_PATH: a Protomaps .pmtiles file on the app host, served by CROK behind sign-in.
 * - CROK_MAP_PMTILES_ACCEL: an nginx internal location; CROK checks sign-in, nginx sends the bytes.
 * - CROK_MAP_PMTILES_URL: a LAN-only tile host that CROK fetches on the server side.
 * - CROK_MAP_GLYPHS_DIR: font glyphs for street and place names. Without it the map has no tile labels.
 */
export function basemapConfig(env: Record<string, string | undefined>): BasemapConfig {
  const path = String(env.CROK_MAP_PMTILES_PATH ?? "").trim();
  const accel = String(env.CROK_MAP_PMTILES_ACCEL ?? "").trim();
  const url = String(env.CROK_MAP_PMTILES_URL ?? "").trim();
  const glyphs = Boolean(String(env.CROK_MAP_GLYPHS_DIR ?? "").trim());
  const z = Number(env.CROK_MAP_MAX_ZOOM ?? "");
  const maxZoom = Number.isFinite(z) && z >= 2 && z <= 22 ? Math.floor(z) : 15;
  if (accel && accel.startsWith("/") && path) return { mode: "pmtiles", source: "accel", glyphs, maxZoom };
  if (path && path.startsWith("/") && path.endsWith(".pmtiles")) return { mode: "pmtiles", source: "file", glyphs, maxZoom };
  if (url && /^https?:\/\//i.test(url) && /\.pmtiles(\?|$)/i.test(url)) return { mode: "pmtiles", source: "url", glyphs, maxZoom };
  return { mode: "outline" };
}

/** Parse one HTTP Range header against a file size. Null means send the whole file. */
export function parseRange(header: string | null, size: number): { start: number; end: number } | "invalid" | null {
  if (!header) return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m) return "invalid";
  const [, a, b] = m;
  if (!a && !b) return "invalid";
  let start: number;
  let end: number;
  if (!a) {
    const tail = Number(b);
    if (tail <= 0) return "invalid";
    start = Math.max(0, size - tail);
    end = size - 1;
  } else {
    start = Number(a);
    end = b ? Math.min(Number(b), size - 1) : size - 1;
  }
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end || start >= size) return "invalid";
  return { start, end };
}

/** Font stack and range from the glyph URL, or null when either looks wrong. */
export function glyphFile(fontstack: string | null, range: string | null): { font: string; range: string } | null {
  const font = String(fontstack ?? "").split(",")[0]!.trim();
  const r = String(range ?? "").trim();
  if (!/^[A-Za-z0-9 _-]{1,64}$/.test(font) || font.includes("..")) return null;
  if (!/^\d{1,5}-\d{1,5}$/.test(r)) return null;
  return { font, range: r };
}

// ---------------------------------------------------------------- input checks

export type FavoriteInput = {
  name: string;
  category: FavoriteCategory;
  address: string;
  notes: string;
  lat: number;
  lng: number;
  /** Missing means company, the default. */
  visibility?: FavoriteVisibility;
  /** Normalized later against the creator. Empty for a company favorite. */
  sharedWith?: string[];
};

export function cleanFavorite(raw: {
  name?: unknown;
  category?: unknown;
  address?: unknown;
  notes?: unknown;
  lat?: unknown;
  lng?: unknown;
  visibility?: unknown;
  sharedWith?: unknown;
}): { ok: true; value: FavoriteInput } | { ok: false; error: string } {
  const name = String(raw.name ?? "").replace(/\s+/g, " ").trim();
  if (!name) return { ok: false, error: "Give the place a name." };
  if (name.length > FAVORITE_NAME_MAX) return { ok: false, error: `Name is longer than ${FAVORITE_NAME_MAX} characters.` };
  const category = String(raw.category ?? "other") as FavoriteCategory;
  if (!(FAVORITE_CATEGORIES as readonly string[]).includes(category)) return { ok: false, error: "Pick a category." };
  const address = String(raw.address ?? "").replace(/\s+/g, " ").trim();
  if (address.length > FAVORITE_ADDRESS_MAX) return { ok: false, error: "Address is too long." };
  const notes = String(raw.notes ?? "").trim();
  if (notes.length > FAVORITE_NOTES_MAX) return { ok: false, error: "Notes are too long." };
  const point = validPoint(raw.lat, raw.lng);
  if (!point) return { ok: false, error: "Place the pin on the map." };
  if (raw.visibility != null && !(FAVORITE_VISIBILITIES as readonly unknown[]).includes(raw.visibility)) {
    return { ok: false, error: "Pick Company or Personal." };
  }
  const visibility = cleanVisibility(raw.visibility);
  // Kept even when visibility is missing, so an edit that sends only a share list keeps it.
  const sharedWith = raw.visibility === "company" ? [] : normalizeSharedWith(raw.sharedWith ?? [], "");
  return { ok: true, value: { name, category, address, notes, lat: point.lat, lng: point.lng, visibility, sharedWith } };
}

// ---------------------------------------------------------------- store

export type MapQuery = {
  query<T = Record<string, unknown>>(text: string, params?: unknown[]): Promise<T[]>;
};


type GeoRow = {
  kind: MapKind;
  ref: string;
  lat: number | null;
  lng: number | null;
  address: string;
  source: "geocoder" | "manual";
  status: "found" | "not_found";
};

export async function readGeo(q: MapQuery, shopId: string): Promise<Map<string, GeoRow>> {
  const rows = await q.query<GeoRow>(
    `select kind, ref, lat, lng, address, source, status from company_map_geo where shop_id = $1`,
    [shopId],
  );
  return new Map(rows.map((r) => [`${r.kind}:${r.ref}`, r]));
}

function placeFrom(layer: MapKind, ref: string, name: string, sub: string, address: string, geo: GeoRow | undefined): MapPlace {
  const manual = geo?.source === "manual";
  const fresh = geo && (manual || addressKey(geo.address) === addressKey(address));
  const found = fresh && geo.status === "found" && geo.lat != null && geo.lng != null;
  let missing: MapPlace["missing"] = "";
  if (!found) missing = !addressKey(address) ? "no_address" : fresh && geo?.status === "not_found" ? "not_found" : "pending";
  return {
    layer,
    ref,
    name,
    sub,
    address,
    lat: found ? Number(geo.lat) : null,
    lng: found ? Number(geo.lng) : null,
    missing,
    pinSource: found ? geo.source : "",
  };
}

export async function readOffices(q: MapQuery, shopId: string, geo: Map<string, GeoRow>): Promise<MapPlace[]> {
  const rows = await q.query<{
    id: number; name: string; address_line1: string; address_line2: string; city: string;
    region: string; postal_code: string; country: string; is_main: boolean;
  }>(
    `select id, name, address_line1, address_line2, city, region, postal_code, country, is_main
       from office_locations
      where shop_id = $1 and active
      order by is_main desc, sort_order, name`,
    [shopId],
  );
  return rows.map((r) => {
    const address = joinAddress([r.address_line1, r.address_line2, r.city, r.region, r.postal_code, r.country]);
    const sub = joinAddress([r.city, r.region]) || (r.is_main ? "Main office" : "Office");
    const ref = String(r.id);
    return { ...placeFrom("office", ref, r.name, sub, address, geo.get(`office:${ref}`)), isMain: Boolean(r.is_main) };
  });
}

/**
 * Open jobs. The job has no site address column yet, so the worksite address
 * is, in order: one typed on the map for this job, then the address on the
 * job's CRM account.
 */
export async function readJobs(q: MapQuery, shopId: string, geo: Map<string, GeoRow>): Promise<MapPlace[]> {
  const rows = await q.query<{ id: number; number: string; name: string; client: string; account_address: string | null }>(
    `select j.id, coalesce(j.number, '') as number, coalesce(j.name, '') as name, coalesce(j.client, '') as client,
            a.address as account_address
       from field_jobs j
       left join projects p on p.id = j.source_project_id
       left join crm_accounts a on a.id = p.crm_account_id and a.shop_id = j.shop_id
      where j.shop_id = $1 and j.closed_at is null and coalesce(j.is_test, false) = false
      order by j.number desc
      limit 2000`,
    [shopId],
  );
  return rows.map((r) => {
    const ref = String(r.id);
    const g = geo.get(`job:${ref}`);
    const typed = g?.source === "manual" ? g.address : "";
    const address = joinAddress([typed || r.account_address || ""]);
    const name = [r.number, r.name].filter(Boolean).join(" · ") || `Job ${ref}`;
    return placeFrom("job", ref, name, r.client, address, g);
  });
}

/** CRM accounts marked prospect, and any account with an open lead or quote. */
export async function readProspects(q: MapQuery, shopId: string, geo: Map<string, GeoRow>): Promise<MapPlace[]> {
  const rows = await q.query<{ id: string; name: string; address: string; industry: string; open_stage: string | null }>(
    `select a.id::text as id, a.name, a.address, a.industry,
            (select o.stage from crm_opportunities o
              where o.account_id = a.id and o.shop_id = a.shop_id and o.stage in ('lead', 'quoted')
              order by o.updated_at desc limit 1) as open_stage
       from crm_accounts a
      where a.shop_id = $1
        and coalesce(a.is_test, false) = false
        and (a.kind = 'prospect' or exists (
          select 1 from crm_opportunities o
           where o.account_id = a.id and o.shop_id = a.shop_id and o.stage in ('lead', 'quoted')))
      order by a.name
      limit 2000`,
    [shopId],
  );
  return rows.map((r) => {
    const sub = [r.industry, r.open_stage === "quoted" ? "Quoted" : r.open_stage === "lead" ? "Lead" : "Prospect"]
      .filter(Boolean)
      .join(" · ");
    return placeFrom("prospect", r.id, r.name, sub, joinAddress([r.address]), geo.get(`prospect:${r.id}`));
  });
}

/**
 * SQL for "this person may see this favorite", on alias f. $2 is the person.
 * The same rule as canSeeFavorite.
 */
const FAVORITE_VISIBLE_SQL = `(f.visibility <> 'personal' or f.created_by = $2 or $2 = any(f.shared_with))`;

export async function readFavorites(q: MapQuery, shopId: string, me: string, caps?: MapCaps): Promise<MapPlace[]> {
  const favs = await q.query<{
    id: string; name: string; category: FavoriteCategory; address: string; notes: string;
    lat: number; lng: number; created_by: string; created_by_name: string;
    visibility: string; shared_with: unknown;
  }>(
    `select f.id::text as id, f.name, f.category, f.address, f.notes, f.lat, f.lng, f.created_by, f.created_by_name,
            f.visibility, f.shared_with
       from company_map_favorites f
      where f.shop_id = $1 and ${FAVORITE_VISIBLE_SQL}
      order by f.name`,
    [shopId, me],
  );
  const ratings = await q.query<{ favorite_id: string; user_id: string; user_name: string; stars: number; comment: string; updated_at: string }>(
    `select favorite_id::text as favorite_id, user_id, user_name, stars, comment, updated_at::text as updated_at
       from company_map_ratings where shop_id = $1 order by updated_at desc`,
    [shopId],
  );
  const byFav = new Map<string, RatingRow[]>();
  for (const r of ratings) {
    const list = byFav.get(r.favorite_id) ?? [];
    list.push({ userId: r.user_id, userName: r.user_name, stars: Number(r.stars), comment: r.comment, updatedAt: r.updated_at });
    byFav.set(r.favorite_id, list);
  }
  const comments = await q.query<{
    id: string; favorite_id: string; user_id: string; user_name: string; body: string;
    created_at: string; updated_at: string; up: number; down: number; mine: number;
  }>(
    `select c.id::text as id, c.favorite_id::text as favorite_id, c.user_id, c.user_name, c.body,
            c.created_at::text as created_at, c.updated_at::text as updated_at,
            (count(v.user_id) filter (where v.vote = 1))::int as up,
            (count(v.user_id) filter (where v.vote = -1))::int as down,
            coalesce(max(v.vote) filter (where v.user_id = $2), 0)::int as mine
       from company_map_favorite_comments c
       left join company_map_comment_votes v on v.comment_id = c.id and v.shop_id = c.shop_id
      where c.shop_id = $1
      group by c.id
      order by c.created_at, c.id`,
    [shopId, me],
  );
  const commentsByFav = new Map<string, CommentRow[]>();
  for (const c of comments) {
    const list = commentsByFav.get(c.favorite_id) ?? [];
    list.push({
      id: c.id,
      userId: c.user_id,
      userName: c.user_name,
      body: c.body,
      createdAt: c.created_at,
      updatedAt: c.updated_at,
      up: Number(c.up),
      down: Number(c.down),
      mine: Number(c.mine) === 1 ? 1 : Number(c.mine) === -1 ? -1 : 0,
    });
    commentsByFav.set(c.favorite_id, list);
  }
  return favs.map((f) => {
    const list = byFav.get(f.id) ?? [];
    const visibility = cleanVisibility(f.visibility);
    const sharedWith = normalizeSharedWith(f.shared_with, f.created_by);
    const access: FavoriteAccess = { createdBy: f.created_by, visibility, sharedWith };
    const mine = Boolean(me) && f.created_by === me;
    return {
      layer: "favorite" as const,
      visibility,
      sharedWith: mine ? sharedWith : undefined,
      mine,
      canManage: caps ? canManageFavorite(caps, me, access) : undefined,
      ref: f.id,
      name: f.name,
      sub: CATEGORY_LABEL[f.category] ?? "Other",
      address: f.address,
      lat: Number(f.lat),
      lng: Number(f.lng),
      missing: "" as const,
      pinSource: "manual" as const,
      category: f.category,
      notes: f.notes,
      createdBy: f.created_by,
      createdByName: f.created_by_name,
      rating: summarizeRatings(list, me),
      ratings: list,
      comments: commentsByFav.get(f.id) ?? [],
    };
  });
}

export async function writeGeo(
  q: MapQuery,
  shopId: string,
  userId: string,
  row: { kind: MapKind; ref: string; address: string; source: "geocoder" | "manual"; point: LatLng | null },
): Promise<void> {
  await q.query(
    `insert into company_map_geo (shop_id, kind, ref, lat, lng, address, source, status, updated_by, updated_at)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, now())
     on conflict (shop_id, kind, ref) do update
        set lat = excluded.lat, lng = excluded.lng, address = excluded.address, source = excluded.source,
            status = excluded.status, updated_by = excluded.updated_by, updated_at = now()`,
    [
      shopId,
      row.kind,
      row.ref.slice(0, 80),
      row.point?.lat ?? null,
      row.point?.lng ?? null,
      row.address.slice(0, GEO_ADDRESS_MAX),
      row.source,
      row.point ? "found" : "not_found",
      userId,
    ],
  );
}

/** Forget a pin so the geocoder may try again. */
export async function clearGeo(q: MapQuery, shopId: string, kind: MapKind, ref: string): Promise<void> {
  await q.query(`delete from company_map_geo where shop_id = $1 and kind = $2 and ref = $3`, [shopId, kind, ref]);
}

export async function insertFavorite(
  q: MapQuery,
  shopId: string,
  who: { userId: string; userName: string },
  fav: FavoriteInput,
): Promise<string> {
  const visibility = cleanVisibility(fav.visibility);
  const shared = visibility === "personal" ? normalizeSharedWith(fav.sharedWith, who.userId) : [];
  const rows = await q.query<{ id: string }>(
    `insert into company_map_favorites (shop_id, name, category, address, notes, lat, lng, created_by, created_by_name, updated_by,
                                        visibility, shared_with)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $8, $10, $11::text[])
     returning id::text as id`,
    [shopId, fav.name, fav.category, fav.address, fav.notes, fav.lat, fav.lng, who.userId, who.userName.slice(0, 120), visibility, shared],
  );
  return rows[0]!.id;
}

export async function favoriteOwner(q: MapQuery, shopId: string, id: string): Promise<string | null> {
  const rows = await q.query<{ created_by: string }>(
    `select created_by from company_map_favorites where shop_id = $1 and id = $2::uuid`,
    [shopId, id],
  );
  return rows[0]?.created_by ?? null;
}

/** Who added a favorite, its visibility, and its share list. Null when it is not in the shop. */
export async function favoriteAccess(q: MapQuery, shopId: string, id: string): Promise<FavoriteAccess | null> {
  const rows = await q.query<{ created_by: string; visibility: string; shared_with: unknown }>(
    `select created_by, visibility, shared_with from company_map_favorites where shop_id = $1 and id = $2::uuid`,
    [shopId, id],
  );
  const row = rows[0];
  if (!row) return null;
  return {
    createdBy: row.created_by,
    visibility: cleanVisibility(row.visibility),
    sharedWith: normalizeSharedWith(row.shared_with, row.created_by),
  };
}

/** The favorite a comment belongs to, with its access. Null when the comment is not in the shop. */
export async function commentFavoriteAccess(
  q: MapQuery,
  shopId: string,
  commentId: string,
): Promise<(FavoriteAccess & { author: string }) | null> {
  const rows = await q.query<{ user_id: string; created_by: string; visibility: string; shared_with: unknown }>(
    `select c.user_id, f.created_by, f.visibility, f.shared_with
       from company_map_favorite_comments c
       join company_map_favorites f on f.id = c.favorite_id and f.shop_id = c.shop_id
      where c.shop_id = $1 and c.id = $2::uuid`,
    [shopId, commentId],
  );
  const row = rows[0];
  if (!row) return null;
  return {
    author: row.user_id,
    createdBy: row.created_by,
    visibility: cleanVisibility(row.visibility),
    sharedWith: normalizeSharedWith(row.shared_with, row.created_by),
  };
}

/**
 * Save a favorite's details. `sharing` is passed only when the person who added
 * it saves, so a moderator editing a company favorite never changes who sees it.
 */
export async function updateFavorite(
  q: MapQuery,
  shopId: string,
  userId: string,
  id: string,
  fav: FavoriteInput,
  sharing?: { visibility: FavoriteVisibility; sharedWith: string[] },
): Promise<boolean> {
  const visibility = sharing ? cleanVisibility(sharing.visibility) : null;
  const shared = sharing && visibility === "personal" ? normalizeSharedWith(sharing.sharedWith, userId) : [];
  const rows = await q.query<{ id: string }>(
    `update company_map_favorites
        set name = $3, category = $4, address = $5, notes = $6, lat = $7, lng = $8, updated_by = $9, updated_at = now(),
            visibility = coalesce($10, visibility),
            shared_with = case when $10::text is null then shared_with else $11::text[] end
      where shop_id = $1 and id = $2::uuid
      returning id::text as id`,
    [shopId, id, fav.name, fav.category, fav.address, fav.notes, fav.lat, fav.lng, userId, visibility, shared],
  );
  return rows.length === 1;
}

export type ShareUser = { id: string; name: string; email: string };

/**
 * People in this shop with their own login, other than the caller, who a
 * personal favorite can be shared with. Active employees only, linked to
 * their login by user id or by email. Ids and names only go to the browser.
 */
export async function readShareUsers(q: MapQuery, shopId: string, me: string): Promise<ShareUser[]> {
  const rows = await q.query<{ id: string; name: string; email: string }>(
    `select distinct on (uid) uid as id, name, email from (
       select e.user_id as uid, coalesce(nullif(btrim(e.name), ''), e.email) as name, e.email
         from employees e
        where e.shop_id = $1 and e.active = true and e.user_id is not null and btrim(e.user_id) <> ''
          and coalesce(e.is_test, false) = false
       union all
       select u.id as uid, coalesce(nullif(btrim(e.name), ''), nullif(btrim(u.name), ''), u.email) as name, u.email
         from employees e
         join "user" u on lower(u.email) = lower(btrim(e.email))
        where e.shop_id = $1 and e.active = true and btrim(e.email) <> ''
          and coalesce(e.is_test, false) = false
     ) s
     where uid <> $2
     order by uid, name`,
    [shopId, me],
  );
  return rows
    .map((r) => ({ id: String(r.id), name: String(r.name ?? "").slice(0, 120), email: String(r.email ?? "").slice(0, 200) }))
    .sort((a, b) => a.name.localeCompare(b.name) || a.email.localeCompare(b.email));
}

/** Keep only share ids that belong to a person in this shop with a login. */
export function keepShopShares(shared: readonly string[], users: readonly ShareUser[]): string[] {
  const allowed = new Set(users.map((u) => u.id));
  return shared.filter((id) => allowed.has(id));
}

export async function moveFavorite(q: MapQuery, shopId: string, userId: string, id: string, point: LatLng): Promise<boolean> {
  const rows = await q.query<{ id: string }>(
    `update company_map_favorites set lat = $3, lng = $4, updated_by = $5, updated_at = now()
      where shop_id = $1 and id = $2::uuid returning id::text as id`,
    [shopId, id, point.lat, point.lng, userId],
  );
  return rows.length === 1;
}

export async function deleteFavorite(q: MapQuery, shopId: string, id: string): Promise<boolean> {
  const rows = await q.query<{ id: string }>(
    `delete from company_map_favorites where shop_id = $1 and id = $2::uuid returning id::text as id`,
    [shopId, id],
  );
  return rows.length === 1;
}

export async function upsertRating(
  q: MapQuery,
  shopId: string,
  who: { userId: string; userName: string },
  favoriteId: string,
  stars: number,
  comment: string,
): Promise<void> {
  await q.query(
    `insert into company_map_ratings (shop_id, favorite_id, user_id, user_name, stars, comment, updated_at)
     select $1, f.id, $3, $4, $5, $6, now() from company_map_favorites f where f.shop_id = $1 and f.id = $2::uuid
     on conflict (favorite_id, user_id) do update
        set stars = excluded.stars, comment = excluded.comment, user_name = excluded.user_name, updated_at = now()`,
    [shopId, favoriteId, who.userId, who.userName.slice(0, 120), stars, comment.slice(0, RATING_COMMENT_MAX)],
  );
}

export async function deleteRating(q: MapQuery, shopId: string, userId: string, favoriteId: string): Promise<void> {
  await q.query(
    `delete from company_map_ratings where shop_id = $1 and favorite_id = $2::uuid and user_id = $3`,
    [shopId, favoriteId, userId],
  );
}

/** Add a comment as this person. Returns the new id, or null when the favorite is not in the shop. */
export async function insertComment(
  q: MapQuery,
  shopId: string,
  who: { userId: string; userName: string },
  favoriteId: string,
  body: string,
): Promise<string | null> {
  const rows = await q.query<{ id: string }>(
    `insert into company_map_favorite_comments (shop_id, favorite_id, user_id, user_name, body)
     select $1, f.id, $3, $4, $5 from company_map_favorites f where f.shop_id = $1 and f.id = $2::uuid
     returning id::text as id`,
    [shopId, favoriteId, who.userId, who.userName.slice(0, 120), body.slice(0, COMMENT_MAX)],
  );
  return rows[0]?.id ?? null;
}

export async function commentAuthor(q: MapQuery, shopId: string, id: string): Promise<string | null> {
  const rows = await q.query<{ user_id: string }>(
    `select user_id from company_map_favorite_comments where shop_id = $1 and id = $2::uuid`,
    [shopId, id],
  );
  return rows[0]?.user_id ?? null;
}

export async function updateComment(q: MapQuery, shopId: string, id: string, body: string): Promise<boolean> {
  const rows = await q.query<{ id: string }>(
    `update company_map_favorite_comments set body = $3, updated_at = now()
      where shop_id = $1 and id = $2::uuid returning id::text as id`,
    [shopId, id, body.slice(0, COMMENT_MAX)],
  );
  return rows.length === 1;
}

export async function deleteComment(q: MapQuery, shopId: string, id: string): Promise<boolean> {
  const rows = await q.query<{ id: string }>(
    `delete from company_map_favorite_comments where shop_id = $1 and id = $2::uuid returning id::text as id`,
    [shopId, id],
  );
  return rows.length === 1;
}

/** Set this person's thumb on a comment. 0 clears it. Returns false when the comment is not in the shop. */
export async function setThumb(q: MapQuery, shopId: string, userId: string, commentId: string, vote: Thumb): Promise<boolean> {
  if (vote === 0) {
    await q.query(`delete from company_map_comment_votes where shop_id = $1 and comment_id = $2::uuid and user_id = $3`, [
      shopId,
      commentId,
      userId,
    ]);
    return true;
  }
  const rows = await q.query<{ comment_id: string }>(
    `insert into company_map_comment_votes (shop_id, comment_id, user_id, vote, updated_at)
     select $1, c.id, $3, $4, now() from company_map_favorite_comments c where c.shop_id = $1 and c.id = $2::uuid
     on conflict (comment_id, user_id) do update set vote = excluded.vote, updated_at = now()
     returning comment_id::text as comment_id`,
    [shopId, commentId, userId, vote],
  );
  return rows.length === 1;
}

/** Records that have an address and no fresh cached answer, oldest first, capped at GEOCODE_BATCH. */
export function geocodeQueue(places: readonly MapPlace[], limit = GEOCODE_BATCH): MapPlace[] {
  return places.filter((p) => p.layer !== "favorite" && p.missing === "pending").slice(0, limit);
}

/**
 * Offices with no pin: never looked up, or a not-found answer. A hand-placed
 * pin and a found pin are left alone. Locate all walks this list with a pause.
 */
export function officeLocateQueue(places: readonly MapPlace[], limit = LOCATE_ALL_MAX): MapPlace[] {
  return places
    .filter((p) => p.layer === "office" && (p.missing === "pending" || p.missing === "not_found"))
    .slice(0, limit);
}
