/**
 * How the company map is drawn: a WebGL2 globe when the browser can, and a
 * flat 2D outline when it cannot (LibreWolf and other locked-down profiles).
 *
 * Pure view rules and Web Mercator math live here so tests can run them
 * without a window or a WebGL context.
 */
import type { LatLng } from "./types.ts";

/** Web Mercator world size at zoom 0, in CSS pixels. */
export const MAP_TILE = 256;
export const MAP_MAX_LAT = 85.05112878;
export const MAP_LABEL_ZOOM = 3.5;
export const MAP_DEFAULT_CENTER: LatLng = { lat: 30, lng: -40 };
export const MAP_DEFAULT_ZOOM = 1.4;

/**
 * MapLibre zoom for a fly-to. One constant owns the four stops.
 * Region is a wide area, City a town, Neighborhood a few blocks, Street one block.
 */
export const COMPANY_MAP_FLY_ZOOM = {
  region: { zoom: 6, label: "Region" },
  city: { zoom: 11, label: "City" },
  neighborhood: { zoom: 14, label: "Neighborhood" },
  street: { zoom: 17, label: "Street" },
} as const;

export type CompanyMapFlyZoomStop = keyof typeof COMPANY_MAP_FLY_ZOOM;

/** Menu order. Same keys as COMPANY_MAP_FLY_ZOOM. */
export const COMPANY_MAP_FLY_ZOOM_STOPS = Object.keys(COMPANY_MAP_FLY_ZOOM) as CompanyMapFlyZoomStop[];

export const COMPANY_MAP_FLY_ZOOM_DEFAULT: CompanyMapFlyZoomStop = "neighborhood";

/** Flat outline can frame a pin at the closest stop. The first fit-all view does not use this. */
export const MAP_FLAT_MAX_ZOOM = COMPANY_MAP_FLY_ZOOM.street.zoom;
export const MAP_FLAT_MIN_ZOOM = 0.5;
/** World outline paths are baked at this size and scaled to the current zoom. */
export const FLAT_PATH_SIZE = 1024;

export const COMPANY_MAP_FLAT_NOTICE = "2D view (WebGL unavailable)";

/**
 * Basemap fills. Water is a medium-dark blue. Land and parks are light, so
 * the split stays visible when hue does not. Land against this blue is about
 * 4.9:1. Parks against it are about 3.6:1, and still a step darker than land.
 */
export const MAP_WATER = "#1f5fbf";
/** River, stream, and canal strokes. One step darker than the water fill. */
export const MAP_WATERWAY = "#1a4a96";
export const MAP_LAND = "#e4e7eb";
export const MAP_PARK = "#c0ccb4";
/** Coastlines, borders, and major roads. Dark enough to read on the light land. */
export const MAP_EDGE = "#545c66";
/** Building footprints. A light gray, clear of the water in lightness. */
export const MAP_BUILDING = "#d0d3d7";
/** Place and road names. Dark ink with a light halo, so they read on the light land. */
export const MAP_LABEL = "#1a1e24";
export const MAP_LABEL_HALO = "#f4f6f8";

export type CompanyMapView = "globe" | "flat";
export type CompanyMapViewPref = "auto" | "globe" | "flat";

/**
 * Pick the map renderer.
 * Missing WebGL2 always forces the flat map, even if the person asked for the globe.
 */
export function companyMapView(webgl2: boolean, pref: CompanyMapViewPref = "auto"): CompanyMapView {
  if (!webgl2) return "flat";
  return pref === "flat" ? "flat" : "globe";
}

/** Camera zoom for a fly-to stop. An unknown stop uses Neighborhood. */
export function companyMapFlyZoomLevel(stop: CompanyMapFlyZoomStop = COMPANY_MAP_FLY_ZOOM_DEFAULT): number {
  return COMPANY_MAP_FLY_ZOOM[stop].zoom;
}

/** A stored value that is not one of the four stops becomes the default. */
export function parseCompanyMapFlyZoom(raw: string | null | undefined): CompanyMapFlyZoomStop {
  if (raw != null && Object.prototype.hasOwnProperty.call(COMPANY_MAP_FLY_ZOOM, raw)) return raw as CompanyMapFlyZoomStop;
  return COMPANY_MAP_FLY_ZOOM_DEFAULT;
}

/** localStorage key for one person's fly-to zoom. The id is the signed-in user id. */
export function companyMapFlyZoomStorageKey(userId: string): string {
  const safe = userId
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]/g, "")
    .slice(0, 80);
  return `crok.company-map.fly-zoom.${safe || "user"}`;
}

export function readCompanyMapFlyZoom(
  store: { getItem(key: string): string | null },
  userId: string,
): CompanyMapFlyZoomStop {
  try {
    return parseCompanyMapFlyZoom(store.getItem(companyMapFlyZoomStorageKey(userId)));
  } catch {
    return COMPANY_MAP_FLY_ZOOM_DEFAULT;
  }
}

export function writeCompanyMapFlyZoom(
  store: { setItem(key: string, value: string): void },
  userId: string,
  stop: CompanyMapFlyZoomStop,
): void {
  try {
    store.setItem(companyMapFlyZoomStorageKey(userId), stop);
  } catch {
    /* private mode or a full disk: the choice still applies for this visit */
  }
}

export function clampLat(lat: number): number {
  return Math.max(-MAP_MAX_LAT, Math.min(MAP_MAX_LAT, lat));
}

export function wrapLng(lng: number): number {
  // Keep -180 and 180 distinct so the left and right edges of the world stay put.
  let x = lng;
  while (x > 180) x -= 360;
  while (x < -180) x += 360;
  return x;
}

export function worldSize(zoom: number, tile = MAP_TILE): number {
  return tile * 2 ** zoom;
}

export function project(lng: number, lat: number, size: number): { x: number; y: number } {
  const x = ((wrapLng(lng) + 180) / 360) * size;
  const s = Math.sin((clampLat(lat) * Math.PI) / 180);
  const y = (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * size;
  return { x, y };
}

export function unproject(x: number, y: number, size: number): LatLng {
  const lng = wrapLng((x / size) * 360 - 180);
  const n = Math.PI - (2 * Math.PI * y) / size;
  const lat = clampLat((180 / Math.PI) * Math.atan(Math.sinh(n)));
  return { lat, lng };
}

export type ViewRect = { left: number; top: number; width: number; height: number };

export function screenToLatLng(clientX: number, clientY: number, rect: ViewRect, center: LatLng, zoom: number): LatLng {
  const size = worldSize(zoom);
  const c = project(center.lng, center.lat, size);
  return unproject(c.x + (clientX - rect.left - rect.width / 2), c.y + (clientY - rect.top - rect.height / 2), size);
}

export function latLngToScreen(at: LatLng, sizePx: { width: number; height: number }, center: LatLng, zoom: number): { x: number; y: number } {
  const size = worldSize(zoom);
  const c = project(center.lng, center.lat, size);
  const p = project(at.lng, at.lat, size);
  return { x: sizePx.width / 2 + (p.x - c.x), y: sizePx.height / 2 + (p.y - c.y) };
}

/** Keep the point under the cursor still when the zoom changes. */
export function zoomAround(
  cursor: { x: number; y: number },
  sizePx: { width: number; height: number },
  center: LatLng,
  zoom: number,
  nextZoom: number,
): { center: LatLng; zoom: number } {
  const zoomClamped = Math.max(MAP_FLAT_MIN_ZOOM, Math.min(MAP_FLAT_MAX_ZOOM, nextZoom));
  const at = screenToLatLng(cursor.x, cursor.y, { left: 0, top: 0, width: sizePx.width, height: sizePx.height }, center, zoom);
  const size = worldSize(zoomClamped);
  const p = project(at.lng, at.lat, size);
  const next = unproject(p.x - (cursor.x - sizePx.width / 2), p.y - (cursor.y - sizePx.height / 2), size);
  return { center: next, zoom: zoomClamped };
}

/** Zoom so the points fit in the viewport, with padding. Empty list uses the default world view. */
export function fitView(
  points: LatLng[],
  width: number,
  height: number,
  padding = 72,
  maxZoom = 6,
  minZoom = 1,
): { center: LatLng; zoom: number } {
  if (!points.length || width <= 0 || height <= 0) {
    return { center: { ...MAP_DEFAULT_CENTER }, zoom: MAP_DEFAULT_ZOOM };
  }
  const midLat = points.reduce((s, p) => s + p.lat, 0) / points.length;
  const midLng = points.reduce((s, p) => s + p.lng, 0) / points.length;
  const center = { lat: midLat, lng: midLng };
  let zoom = maxZoom;
  for (let z = maxZoom; z >= minZoom; z -= 0.25) {
    const ok = points.every((p) => {
      const s = latLngToScreen(p, { width, height }, center, z);
      return s.x >= padding && s.x <= width - padding && s.y >= padding && s.y <= height - padding;
    });
    zoom = z;
    if (ok) break;
  }
  return { center, zoom };
}

type Ring = number[][];
type Poly = Ring[];

/** Project a ring, breaking any segment that would wrap the long way around the world. */
export function ringToPath(ring: Ring, size = FLAT_PATH_SIZE): string {
  if (!ring.length) return "";
  const parts: string[] = [];
  let chunk: string[] = [];
  let prev: { x: number; y: number } | null = null;
  const flush = () => {
    if (chunk.length >= 2) parts.push(chunk.join("") + "Z");
    else if (chunk.length === 1) parts.push(chunk[0] + "Z");
    chunk = [];
  };
  for (const c of ring) {
    const pt = project(Number(c[0]), Number(c[1]), size);
    if (prev && Math.abs(pt.x - prev.x) > size / 2) flush();
    chunk.push(`${chunk.length === 0 ? "M" : "L"}${pt.x.toFixed(2)} ${pt.y.toFixed(2)}`);
    prev = pt;
  }
  flush();
  return parts.join("");
}

/** Project a GeoJSON polygon or multipolygon to an SVG path in world pixels. */
export function geoToPath(
  geometry: { type: string; coordinates: unknown },
  size = FLAT_PATH_SIZE,
): string {
  const parts: string[] = [];
  const add = (rings: Poly) => {
    for (const ring of rings) {
      const d = ringToPath(ring, size);
      if (d) parts.push(d);
    }
  };
  if (geometry.type === "Polygon") add(geometry.coordinates as Poly);
  else if (geometry.type === "MultiPolygon") {
    for (const poly of geometry.coordinates as Poly[]) add(poly);
  }
  return parts.join("");
}
