import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { readFileSync } from "node:fs";
import {
  COMPANY_MAP_FLAT_NOTICE,
  COMPANY_MAP_FLY_ZOOM,
  COMPANY_MAP_FLY_ZOOM_DEFAULT,
  COMPANY_MAP_FLY_ZOOM_STOPS,
  MAP_BUILDING,
  MAP_EDGE,
  MAP_FLAT_MAX_ZOOM,
  MAP_LAND,
  MAP_PARK,
  MAP_WATER,
  MAP_WATERWAY,
  companyMapFlyZoomLevel,
  companyMapFlyZoomStorageKey,
  companyMapView,
  fitView,
  geoToPath,
  parseCompanyMapFlyZoom,
  readCompanyMapFlyZoom,
  ringToPath,
  latLngToScreen,
  project,
  screenToLatLng,
  unproject,
  wrapLng,
  writeCompanyMapFlyZoom,
  zoomAround,
} from "./company-map-view.ts";

function channel(hex: string, index: number): number {
  const n = parseInt(hex.slice(1 + index * 2, 3 + index * 2), 16) / 255;
  return n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4;
}

function luminance(hex: string): number {
  return 0.2126 * channel(hex, 0) + 0.7152 * channel(hex, 1) + 0.0722 * channel(hex, 2);
}

function contrast(a: string, b: string): number {
  const hi = Math.max(luminance(a), luminance(b));
  const lo = Math.min(luminance(a), luminance(b));
  return (hi + 0.05) / (lo + 0.05);
}

describe("company map renderer choice", () => {
  it("uses the flat map when WebGL2 is missing, even if the globe was requested", () => {
    assert.equal(companyMapView(false), "flat");
    assert.equal(companyMapView(false, "auto"), "flat");
    assert.equal(companyMapView(false, "globe"), "flat");
    assert.equal(companyMapView(false, "flat"), "flat");
  });

  it("uses the globe when WebGL2 is present, unless the person asked for the flat map", () => {
    assert.equal(companyMapView(true), "globe");
    assert.equal(companyMapView(true, "auto"), "globe");
    assert.equal(companyMapView(true, "globe"), "globe");
    assert.equal(companyMapView(true, "flat"), "flat");
  });

  it("names the fallback in words, not only by style", () => {
    assert.equal(COMPANY_MAP_FLAT_NOTICE, "2D view (WebGL unavailable)");
  });
});

describe("company map water color", () => {
  it("uses one water fill, darker than the land and the parks in lightness", () => {
    assert.equal(MAP_WATER, "#1f5fbf");
    assert.ok(luminance(MAP_WATERWAY) < luminance(MAP_WATER), "waterway lines are a step darker than the fill");
    assert.ok(contrast(MAP_WATER, MAP_LAND) >= 4.5, `land contrast ${contrast(MAP_WATER, MAP_LAND)}`);
    assert.ok(contrast(MAP_WATER, MAP_PARK) >= 3, `park contrast ${contrast(MAP_WATER, MAP_PARK)}`);
    assert.ok(contrast(MAP_PARK, MAP_LAND) >= 1.3, `park should stay a step off the land ${contrast(MAP_PARK, MAP_LAND)}`);
    assert.ok(contrast(MAP_WATER, MAP_BUILDING) >= 3, `building contrast ${contrast(MAP_WATER, MAP_BUILDING)}`);
    assert.ok(contrast(MAP_EDGE, MAP_LAND) >= 3, `edge contrast ${contrast(MAP_EDGE, MAP_LAND)}`);

    const globe = readFileSync(new URL("../../packages/globe/src/react/company-globe.tsx", import.meta.url), "utf8");
    const flat = readFileSync(new URL("../../packages/globe/src/react/company-flat.tsx", import.meta.url), "utf8");
    assert.match(globe, /"background-color": MAP_WATER/);
    assert.match(globe, /"fill-color": MAP_WATER/);
    assert.match(globe, /"line-color": MAP_WATERWAY/);
    assert.match(flat, /background: MAP_WATER/);
    assert.match(flat, /fill=\{MAP_WATER\}/);
    assert.match(flat, /fill=\{MAP_LAND\}/);
    assert.equal(globe.includes("#1d2833"), false);
    assert.equal(flat.includes("#1d2833"), false);
  });
});

describe("company map mercator math", () => {
  it("round-trips a point through project and unproject", () => {
    const size = 1024;
    for (const p of [
      { lng: 0, lat: 0 },
      { lng: -85.76, lat: 38.25 },
      { lng: 139.69, lat: 35.68 },
      { lng: 179.9, lat: -45 },
    ]) {
      const xy = project(p.lng, p.lat, size);
      const back = unproject(xy.x, xy.y, size);
      assert.ok(Math.abs(back.lng - p.lng) < 1e-6, `lng ${p.lng}`);
      assert.ok(Math.abs(back.lat - p.lat) < 1e-6, `lat ${p.lat}`);
    }
  });

  it("places the equator at mid-height and the prime meridian at mid-width", () => {
    const origin = project(0, 0, 1000);
    assert.ok(Math.abs(origin.x - 500) < 1e-9);
    assert.ok(Math.abs(origin.y - 500) < 1e-9);
    assert.ok(Math.abs(project(-180, 0, 1000).x) < 1e-9);
    assert.ok(Math.abs(project(180, 0, 1000).x - 1000) < 1e-9);
  });

  it("wraps longitudes onto the map", () => {
    assert.equal(wrapLng(180), 180);
    assert.equal(wrapLng(-180), -180);
    assert.ok(Math.abs(wrapLng(190) - -170) < 1e-9);
    assert.ok(Math.abs(wrapLng(-190) - 170) < 1e-9);
  });

  it("converts a screen click back to the same latitude and longitude", () => {
    const center = { lat: 38.25, lng: -85.76 };
    const rect = { left: 10, top: 20, width: 800, height: 600 };
    const zoom = 4.5;
    const at = { lat: 36.16, lng: -86.78 };
    const screen = latLngToScreen(at, { width: rect.width, height: rect.height }, center, zoom);
    const back = screenToLatLng(rect.left + screen.x, rect.top + screen.y, rect, center, zoom);
    assert.ok(Math.abs(back.lat - at.lat) < 1e-6);
    assert.ok(Math.abs(back.lng - at.lng) < 1e-6);
  });

  it("keeps the point under the cursor still when zooming", () => {
    const center = { lat: 30, lng: -40 };
    const sizePx = { width: 800, height: 600 };
    const cursor = { x: 200, y: 150 };
    const before = screenToLatLng(cursor.x, cursor.y, { left: 0, top: 0, ...sizePx }, center, 2);
    const next = zoomAround(cursor, sizePx, center, 2, 3);
    const after = screenToLatLng(cursor.x, cursor.y, { left: 0, top: 0, ...sizePx }, next.center, next.zoom);
    assert.equal(next.zoom, 3);
    assert.ok(Math.abs(after.lat - before.lat) < 1e-6);
    assert.ok(Math.abs(after.lng - before.lng) < 1e-6);
  });

  it("fits a tight cluster of points inside the viewport", () => {
    const points = [
      { lat: 38.25, lng: -85.76 },
      { lat: 39.77, lng: -86.16 },
      { lat: 36.16, lng: -86.78 },
    ];
    const view = fitView(points, 800, 600, 80, 6, 1);
    assert.ok(view.zoom > 1);
    for (const p of points) {
      const s = latLngToScreen(p, { width: 800, height: 600 }, view.center, view.zoom);
      assert.ok(s.x >= 80 && s.x <= 720, `x ${s.x}`);
      assert.ok(s.y >= 80 && s.y <= 520, `y ${s.y}`);
    }
  });

  it("breaks a ring that crosses the antimeridian, so it does not draw a line across the world", () => {
    const path = ringToPath(
      [
        [170, 10],
        [179, 10],
        [-179, 10],
        [-170, 10],
        [-170, 20],
        [-179, 20],
        [179, 20],
        [170, 20],
        [170, 10],
      ],
      360,
    );
    const jumps: number[] = [];
    let prev: number | null = null;
    for (const token of path.matchAll(/([ML])([0-9.-]+) ([0-9.-]+)/g)) {
      const x = Number(token[2]);
      if (token[1] === "M" || prev == null) {
        prev = x;
        continue;
      }
      jumps.push(Math.abs(x - prev));
      prev = x;
    }
    assert.ok(jumps.every((j) => j <= 180), String(jumps));
    assert.match(path, /M.*M/s);
  });

  it("draws a square of land as a closed SVG path", () => {
    const path = geoToPath({
      type: "Polygon",
      coordinates: [
        [
          [0, 0],
          [10, 0],
          [10, 10],
          [0, 10],
          [0, 0],
        ],
      ],
    }, 360);
    assert.match(path, /^M/);
    assert.match(path, /Z$/);
    assert.ok(path.includes("L"));
  });
});

describe("company map fly-to zoom", () => {
  it("maps the four stops and defaults to neighborhood", () => {
    assert.deepEqual(
      COMPANY_MAP_FLY_ZOOM_STOPS.map((stop) => [stop, COMPANY_MAP_FLY_ZOOM[stop].label, COMPANY_MAP_FLY_ZOOM[stop].zoom]),
      [
        ["region", "Region", 6],
        ["city", "City", 11],
        ["neighborhood", "Neighborhood", 14],
        ["street", "Street", 17],
      ],
    );
    assert.equal(COMPANY_MAP_FLY_ZOOM_DEFAULT, "neighborhood");
    assert.equal(companyMapFlyZoomLevel(), 14);
    assert.equal(companyMapFlyZoomLevel("neighborhood"), COMPANY_MAP_FLY_ZOOM.neighborhood.zoom);
    assert.equal(companyMapFlyZoomLevel("region"), 6);
    assert.equal(companyMapFlyZoomLevel("city"), 11);
    assert.equal(companyMapFlyZoomLevel("street"), 17);
    assert.equal(MAP_FLAT_MAX_ZOOM, COMPANY_MAP_FLY_ZOOM.street.zoom);
    assert.equal(parseCompanyMapFlyZoom(null), "neighborhood");
    assert.equal(parseCompanyMapFlyZoom(""), "neighborhood");
    assert.equal(parseCompanyMapFlyZoom("planet"), "neighborhood");
    assert.equal(parseCompanyMapFlyZoom("street"), "street");
  });

  it("remembers one stop per person and falls back to neighborhood", () => {
    const mem = new Map<string, string>();
    const store = {
      getItem: (key: string) => (mem.has(key) ? mem.get(key)! : null),
      setItem: (key: string, value: string) => {
        mem.set(key, value);
      },
    };
    assert.equal(companyMapFlyZoomStorageKey("user-ada"), "crok.company-map.fly-zoom.user-ada");
    assert.notEqual(companyMapFlyZoomStorageKey("user-ada"), companyMapFlyZoomStorageKey("user-bo"));
    assert.equal(readCompanyMapFlyZoom(store, "user-ada"), "neighborhood");
    writeCompanyMapFlyZoom(store, "user-ada", "street");
    writeCompanyMapFlyZoom(store, "user-bo", "region");
    assert.equal(readCompanyMapFlyZoom(store, "user-ada"), "street");
    assert.equal(readCompanyMapFlyZoom(store, "user-bo"), "region");
    assert.equal(mem.get(companyMapFlyZoomStorageKey("user-ada")), "street");
    mem.set(companyMapFlyZoomStorageKey("user-ada"), "closer");
    assert.equal(readCompanyMapFlyZoom(store, "user-ada"), "neighborhood");
    assert.equal(readCompanyMapFlyZoom(store, "user-bo"), "region");
    assert.equal(readCompanyMapFlyZoom({ getItem() { throw new Error("blocked"); } }, "user-ada"), "neighborhood");
    assert.doesNotThrow(() => writeCompanyMapFlyZoom({ setItem() { throw new Error("full"); } }, "user-ada", "city"));
  });

  it("keeps the first fit of every pin off the fly-to stops", () => {
    const points = [
      { lat: 38.25, lng: -85.76 },
      { lat: 38.27, lng: -85.74 },
    ];
    const view = fitView(points, 800, 600);
    assert.ok(view.zoom <= 6);
    assert.notEqual(view.zoom, COMPANY_MAP_FLY_ZOOM.neighborhood.zoom);
  });

  it("sends every jump to one place through the shared stop, and leaves fit-all alone", () => {
    const desk = readFileSync(new URL("../components/company-map-desk.tsx", import.meta.url), "utf8");
    const globe = readFileSync(new URL("../../packages/globe/src/react/company-globe.tsx", import.meta.url), "utf8");
    const flat = readFileSync(new URL("../../packages/globe/src/react/company-flat.tsx", import.meta.url), "utf8");
    assert.match(desk, /data-testid="cmap-fly-zoom"/);
    assert.match(desk, /data-help="company-map-zoom"/);
    assert.match(desk, /COMPANY_MAP_FLY_ZOOM_STOPS\.map/);
    assert.match(desk, /readCompanyMapFlyZoom\(localStorage, userId\)/);
    assert.match(desk, /writeCompanyMapFlyZoom\(localStorage, userId, next\)/);
    assert.equal((desk.match(/flyStop=\{flyStop\}/g) ?? []).length, 2);
    assert.equal(/flyTo\([^)]*,\s*6\)/.test(desk), false);
    assert.match(globe, /companyMapFlyZoomLevel\(live\.current\.flyStop\)/);
    assert.match(flat, /companyMapFlyZoomLevel\(live\.current\.flyStop\)/);
    assert.equal(globe.includes("Math.max(map.getZoom(), 6)"), false);
    assert.equal(flat.includes("Math.max(z, 6)"), false);
    assert.match(flat, /fitView\(pts, size\.width, size\.height\)/);
    assert.match(globe, /zoom: 1\.4/);
    assert.match(globe, /handleRef\.current\?\.flyTo\(/);
    assert.match(flat, /handleRef\.current\?\.flyTo\(/);
  });
});
