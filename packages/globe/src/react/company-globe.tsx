import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { Map as MlMap, Marker as MlMarker, StyleSpecification } from "maplibre-gl";
import type { BasemapConfig } from "../types.ts";
import {
  COMPANY_MAP_FLY_ZOOM,
  MAP_BUILDING,
  MAP_EDGE,
  MAP_LABEL,
  MAP_LABEL_HALO,
  MAP_LAND,
  MAP_PARK,
  MAP_WATER,
  MAP_WATERWAY,
  companyMapFlyZoomLevel,
} from "../view.ts";
import { plottedDevices } from "../traccar.ts";
import { DeviceMarkerBody, LandmarkMarkerBody, PlaceShape, placeKey, type GlobeProps } from "./markers.tsx";
import "maplibre-gl/dist/maplibre-gl.css";
// MapLibre 6 loads its tile worker from a separate file. Vite emits it as a same-origin asset.
import mapWorkerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?url";
import "./company-map.css";

export type { GlobeHandle, GlobeProps } from "./markers.tsx";
export { DeviceMarkerBody, DeviceShape, LandmarkMarkerBody, PlaceIcon, PlaceShape, placeKey } from "./markers.tsx";

const OUTLINE_STYLE = (countries: GeoJSON.FeatureCollection): StyleSpecification => ({
  version: 8,
  projection: { type: "globe" },
  sources: { countries: { type: "geojson", data: countries } },
  layers: [
    { id: "ocean", type: "background", paint: { "background-color": MAP_WATER } },
    { id: "land", type: "fill", source: "countries", paint: { "fill-color": MAP_LAND } },
    { id: "borders", type: "line", source: "countries", paint: { "line-color": MAP_EDGE, "line-width": 0.6 } },
  ],
});

/** Protomaps basemap layers (v4 schema). Ocean, lakes, and river polygons share one blue. Labels only with self-hosted glyphs. */
function pmtilesStyle(url: string, cfg: Extract<BasemapConfig, { mode: "pmtiles" }>): StyleSpecification {
  const labels: StyleSpecification["layers"] = cfg.glyphs
    ? [
        {
          id: "road-names",
          type: "symbol",
          source: "base",
          "source-layer": "roads",
          minzoom: 12,
          layout: { "symbol-placement": "line", "text-field": ["get", "name"], "text-font": ["Noto Sans Regular"], "text-size": 11 },
          paint: { "text-color": MAP_LABEL, "text-halo-color": MAP_LABEL_HALO, "text-halo-width": 1.5 },
        },
        {
          id: "place-names",
          type: "symbol",
          source: "base",
          "source-layer": "places",
          layout: { "text-field": ["get", "name"], "text-font": ["Noto Sans Regular"], "text-size": 12 },
          paint: { "text-color": MAP_LABEL, "text-halo-color": MAP_LABEL_HALO, "text-halo-width": 1.5 },
        },
      ]
    : [];
  return {
    version: 8,
    projection: { type: "globe" },
    ...(cfg.glyphs ? { glyphs: cfg.glyphsUrl ?? `${window.location.origin}/api/company-map-tiles?glyph={fontstack}&range={range}` } : {}),
    sources: { base: { type: "vector", url, attribution: "© OpenStreetMap contributors" } },
    layers: [
      { id: "bg", type: "background", paint: { "background-color": MAP_WATER } },
      { id: "earth", type: "fill", source: "base", "source-layer": "earth", paint: { "fill-color": MAP_LAND } },
      { id: "park", type: "fill", source: "base", "source-layer": "landuse", filter: ["in", ["get", "kind"], ["literal", ["park", "forest", "wood", "nature_reserve"]]], paint: { "fill-color": MAP_PARK } },
      { id: "water", type: "fill", source: "base", "source-layer": "water", filter: ["==", ["geometry-type"], "Polygon"], paint: { "fill-color": MAP_WATER } },
      { id: "waterway", type: "line", source: "base", "source-layer": "water", filter: ["==", ["geometry-type"], "LineString"], paint: { "line-color": MAP_WATERWAY, "line-width": ["interpolate", ["linear"], ["zoom"], 8, 0.5, 14, 2] } },
      { id: "buildings", type: "fill", source: "base", "source-layer": "buildings", minzoom: 14, paint: { "fill-color": MAP_BUILDING } },
      { id: "minor-roads", type: "line", source: "base", "source-layer": "roads", minzoom: 11, filter: ["in", ["get", "kind"], ["literal", ["minor_road", "path", "other"]]], paint: { "line-color": "#6b737d", "line-width": 1 } },
      { id: "major-roads", type: "line", source: "base", "source-layer": "roads", filter: ["in", ["get", "kind"], ["literal", ["major_road", "highway"]]], paint: { "line-color": MAP_EDGE, "line-width": ["interpolate", ["linear"], ["zoom"], 5, 0.5, 14, 3] } },
      { id: "boundaries", type: "line", source: "base", "source-layer": "boundaries", paint: { "line-color": MAP_EDGE, "line-width": 0.8, "line-dasharray": [3, 2] } },
      ...labels,
    ],
  };
}

/** MapLibre globe. Loaded in the browser only. */
export function CompanyGlobe(props: GlobeProps) {
  const box = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MlMap | null>(null);
  const libRef = useRef<typeof import("maplibre-gl") | null>(null);
  const markers = useRef(new Map<string, { el: HTMLDivElement; marker: MlMarker | null }>());
  const youMarker = useRef<MlMarker | null>(null);
  const deviceMarkers = useRef(new Map<number, { el: HTMLDivElement; marker: MlMarker | null }>());
  const landmarkMarkers = useRef(new Map<string, { el: HTMLDivElement; marker: MlMarker | null }>());
  const live = useRef(props);
  live.current = props;
  const [ready, setReady] = useState(false);
  const [labels, setLabels] = useState(false);
  const [failed, setFailed] = useState("");

  useEffect(() => {
    let cancelled = false;
    let map: MlMap | null = null;
    const slots = markers.current;
    const deviceSlots = deviceMarkers.current;
    const landmarkSlots = landmarkMarkers.current;
    (async () => {
      try {
        const lib = await import("maplibre-gl");
        lib.setWorkerUrl(props.basemap.workerUrl ?? mapWorkerUrl);
        let style: StyleSpecification;
        if (props.basemap.mode === "pmtiles") {
          const { PMTiles, Protocol } = await import("pmtiles");
          const protocol = new Protocol();
          lib.addProtocol("pmtiles", protocol.tile);
          const tilesUrl = props.basemap.tilesUrl ?? `${window.location.origin}/api/company-map-tiles`;
          const archive = new PMTiles(tilesUrl.startsWith("http") ? tilesUrl : `${window.location.origin}${tilesUrl}`);
          protocol.add(archive);
          style = pmtilesStyle(`pmtiles://${archive.source.getKey()}`, props.basemap);
        } else {
          const [{ feature }, topo] = await Promise.all([import("topojson-client"), import("world-atlas/countries-50m.json")]);
          const t = (topo as { default?: unknown }).default ?? topo;
          const fc = feature(t as any, (t as any).objects.countries) as unknown as GeoJSON.FeatureCollection;
          style = OUTLINE_STYLE(fc);
        }
        if (cancelled || !box.current) return;
        libRef.current = lib;
        map = new lib.Map({
          container: box.current,
          style,
          center: [-40, 30],
          zoom: 1.4,
          maxZoom: Math.max(
            props.basemap.mode === "pmtiles" ? props.basemap.maxZoom : 0,
            COMPANY_MAP_FLY_ZOOM.street.zoom,
          ),
          attributionControl: { compact: true, customAttribution: "Natural Earth, OpenStreetMap" },
          dragRotate: false,
        });
        map.addControl(new lib.NavigationControl({ showCompass: false }), "bottom-right");
        map.on("style.load", () => {
          try {
            map?.setProjection({ type: "globe" });
          } catch {
            /* older engines stay flat */
          }
        });
        map.on("load", () => {
          if (!cancelled) setReady(true);
        });
        map.on("zoom", () => setLabels((map?.getZoom() ?? 0) >= 3.5));
        map.on("contextmenu", (e) => {
          e.preventDefault();
          const ev = e.originalEvent as MouseEvent;
          live.current.onMenu({ clientX: ev.clientX, clientY: ev.clientY }, { lat: e.lngLat.lat, lng: e.lngLat.lng });
        });
        map.on("click", (e) => {
          if (live.current.placing) live.current.onPick({ lat: e.lngLat.lat, lng: e.lngLat.lng });
        });
        map.on("error", (ev) => {
          const message = ev?.error?.message || ev?.error?.toString?.() || "The map could not start.";
          if (/webgl/i.test(String(message))) {
            setFailed(String(message));
            live.current.onWebglFail?.(String(message));
          }
        });
        mapRef.current = map;
        props.handleRef.current = {
          flyTo: (p) => map?.flyTo({ center: [p.lng, p.lat], zoom: companyMapFlyZoomLevel(live.current.flyStop), essential: true }),
          center: () => {
            const c = map?.getCenter();
            return { lat: c?.lat ?? 0, lng: c?.lng ?? 0 };
          },
        };
      } catch (err) {
        const message = err instanceof Error ? err.message : "The map could not start.";
        if (!cancelled) {
          setFailed(message);
          if (/webgl/i.test(message)) props.onWebglFail?.(message);
        }
      }
    })();
    return () => {
      cancelled = true;
      for (const m of slots.values()) {
        m.marker?.remove();
        m.marker = null;
      }
      for (const m of deviceSlots.values()) m.marker?.remove();
      deviceSlots.clear();
      for (const m of landmarkSlots.values()) m.marker?.remove();
      landmarkSlots.clear();
      map?.remove();
      mapRef.current = null;
    };
    // The basemap is fixed for the life of the page.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const placed = useMemo(() => props.places.filter((p) => p.lat != null && p.lng != null), [props.places]);

  // One DOM element per place; React fills it through a portal.
  const elements = useMemo(() => {
    const map = markers.current;
    const keep = new Set(placed.map(placeKey));
    for (const [k, m] of map) {
      if (!keep.has(k)) {
        m.marker?.remove();
        map.delete(k);
      }
    }
    for (const p of placed) {
      const k = placeKey(p);
      if (!map.has(k)) {
        const el = document.createElement("div");
        el.dataset.testid = `cmap-marker-${p.layer}`;
        map.set(k, { el, marker: null });
      }
    }
    return placed.map((p) => ({ place: p, el: map.get(placeKey(p))!.el }));
  }, [placed]);

  useEffect(() => {
    const map = mapRef.current;
    const lib = libRef.current;
    if (!ready || !map || !lib) return;
    for (const { place, el } of elements) {
      const k = placeKey(place);
      let slot = markers.current.get(k);
      if (!slot) {
        slot = { el, marker: null };
        markers.current.set(k, slot);
      }
      const canDrag = props.selected === k && props.draggable(place);
      if (!slot.marker) {
        const marker = new lib.Marker({ element: el, anchor: place.layer === "job" ? "bottom" : "center" })
          .setLngLat([place.lng!, place.lat!])
          .addTo(map);
        let dragOrigin: { lng: number; lat: number } | null = null;
        marker.on("dragstart", () => {
          const at = marker.getLngLat();
          dragOrigin = { lng: at.lng, lat: at.lat };
        });
        marker.on("dragend", () => {
          const at = marker.getLngLat();
          const now = live.current.places.find((p) => placeKey(p) === k);
          if (now) live.current.onDragEnd(now, { lat: at.lat, lng: at.lng });
        });
        el.addEventListener("click", (ev) => {
          ev.stopPropagation();
          live.current.onSelect(k);
          const at = marker.getLngLat();
          const moved =
            dragOrigin != null && (Math.abs(at.lng - dragOrigin.lng) > 1e-6 || Math.abs(at.lat - dragOrigin.lat) > 1e-6);
          dragOrigin = null;
          if (moved) return;
          const place = live.current.places.find((p) => placeKey(p) === k);
          if (place?.lat != null && place.lng != null) live.current.handleRef.current?.flyTo({ lat: place.lat, lng: place.lng });
        });
        slot.marker = marker;
      } else {
        slot.marker.setLngLat([place.lng!, place.lat!]);
      }
      slot.marker.setDraggable(canDrag);
    }
  }, [elements, ready, props.selected, props]);

  const devices = useMemo(() => plottedDevices(props.devices), [props.devices]);

  // Live tracked devices: their own markers, never draggable, moved in place on each poll.
  const deviceElements = useMemo(() => {
    const map = deviceMarkers.current;
    const keep = new Set(devices.map((d) => d.id));
    for (const [id, m] of map) {
      if (!keep.has(id)) {
        m.marker?.remove();
        map.delete(id);
      }
    }
    return devices.map((d) => {
      let slot = map.get(d.id);
      if (!slot) {
        const el = document.createElement("div");
        el.dataset.testid = "cmap-marker-device";
        slot = { el, marker: null };
        map.set(d.id, slot);
      }
      return { device: d, el: slot.el };
    });
  }, [devices]);

  useEffect(() => {
    const map = mapRef.current;
    const lib = libRef.current;
    if (!ready || !map || !lib) return;
    for (const { device } of deviceElements) {
      const slot = deviceMarkers.current.get(device.id);
      if (!slot) continue;
      if (!slot.marker) {
        slot.marker = new lib.Marker({ element: slot.el, anchor: "center" }).setLngLat([device.lng!, device.lat!]).addTo(map);
      } else {
        slot.marker.setLngLat([device.lng!, device.lat!]);
      }
    }
  }, [deviceElements, ready]);

  const landmarks = useMemo(() => props.landmarks ?? [], [props.landmarks]);

  const landmarkElements = useMemo(() => {
    const map = landmarkMarkers.current;
    const keep = new Set(landmarks.map((l) => l.code));
    for (const [code, m] of map) {
      if (!keep.has(code)) {
        m.marker?.remove();
        map.delete(code);
      }
    }
    return landmarks.map((landmark) => {
      let slot = map.get(landmark.code);
      if (!slot) {
        const el = document.createElement("div");
        el.dataset.testid = "cmap-marker-landmark";
        slot = { el, marker: null };
        map.set(landmark.code, slot);
      }
      return { landmark, el: slot.el };
    });
  }, [landmarks]);

  useEffect(() => {
    const map = mapRef.current;
    const lib = libRef.current;
    if (!ready || !map || !lib) return;
    for (const { landmark } of landmarkElements) {
      const slot = landmarkMarkers.current.get(landmark.code);
      if (!slot) continue;
      if (!slot.marker) {
        slot.marker = new lib.Marker({ element: slot.el, anchor: "center" }).setLngLat([landmark.lng, landmark.lat]).addTo(map);
      } else {
        slot.marker.setLngLat([landmark.lng, landmark.lat]);
      }
    }
  }, [landmarkElements, ready]);

  useEffect(() => {
    const map = mapRef.current;
    const lib = libRef.current;
    if (!ready || !map || !lib) return;
    youMarker.current?.remove();
    youMarker.current = null;
    if (props.you) {
      const el = document.createElement("div");
      el.className = "cmap-you";
      el.title = "You (not saved)";
      el.setAttribute("aria-label", "Your location, not saved");
      youMarker.current = new lib.Marker({ element: el }).setLngLat([props.you.lng, props.you.lat]).addTo(map);
    }
  }, [props.you, ready]);

  return (
    <div className={`relative h-full w-full ${labels ? "cmap-labels" : ""} ${props.placing ? "cmap-placing" : ""}`} data-testid="company-globe">
      {/* Inline position: maplibre-gl.css sets .maplibregl-map to relative, which would beat a class. */}
      <div ref={box} style={{ position: "absolute", inset: 0 }} />
      {failed ? <p className="absolute left-3 top-3 rounded-sm bg-surface px-2 py-1 text-sm text-danger">{failed}</p> : null}
      {elements.map(({ place, el }) =>
        createPortal(
          <div
            className={`cmap-marker ${place.layer === "job" ? "cmap-triangle-wrap" : ""} ${place.isMain ? "cmap-main" : ""} ${props.selected === placeKey(place) ? "cmap-selected" : ""}`}
            role="button"
            aria-label={`${place.name}${place.isMain ? ", main office" : ""}`}
            title={place.layer === "favorite" && place.visibility === "personal" ? `${place.name} (${place.mine ? "Personal" : "Shared with you"})` : place.name}
          >
            <PlaceShape place={place} />
            {place.isMain ? <span className="cmap-badge">MAIN</span> : null}
            <span className="cmap-label">{place.name}</span>
          </div>,
          el,
          placeKey(place),
        ),
      )}
      {deviceElements.map(({ device, el }) =>
        createPortal(
          <DeviceMarkerBody
            device={device}
            selected={props.selectedDevice === device.id}
            onSelect={(id) => {
              live.current.onSelectDevice?.(id);
              if (device.lat != null && device.lng != null) live.current.handleRef.current?.flyTo({ lat: device.lat, lng: device.lng });
            }}
          />,
          el,
          `device:${device.id}`,
        ),
      )}
      {landmarkElements.map(({ landmark, el }) =>
        createPortal(<LandmarkMarkerBody landmark={landmark} />, el, `landmark:${landmark.code}`),
      )}
    </div>
  );
}
