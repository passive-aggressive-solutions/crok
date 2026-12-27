import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { plottedDevices } from "../traccar.ts";
import { DeviceMarkerBody, LandmarkMarkerBody, PlaceShape, placeKey, type GlobeProps } from "./markers.tsx";
import {
  COMPANY_MAP_FLAT_NOTICE,
  FLAT_PATH_SIZE,
  MAP_DEFAULT_CENTER,
  MAP_DEFAULT_ZOOM,
  MAP_EDGE,
  MAP_FLAT_MAX_ZOOM,
  MAP_FLAT_MIN_ZOOM,
  MAP_LABEL_ZOOM,
  MAP_LAND,
  MAP_WATER,
  companyMapFlyZoomLevel,
  fitView,
  geoToPath,
  latLngToScreen,
  screenToLatLng,
  worldSize,
  zoomAround,
} from "../view.ts";
import type { LatLng } from "../types.ts";
import "./company-map.css";

type DragMode = { kind: "pan"; x: number; y: number; clat: number; clng: number } | { kind: "pin"; key: string } | null;

/**
 * Flat Web Mercator map that uses the same bundled world outline as the globe.
 * No WebGL, no tile service, no API key.
 */
export function CompanyMapFlat({ webglMissing = true, ...props }: GlobeProps & { webglMissing?: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  const live = useRef(props);
  live.current = props;
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [center, setCenter] = useState<LatLng>(MAP_DEFAULT_CENTER);
  const [zoom, setZoom] = useState(MAP_DEFAULT_ZOOM);
  const [land, setLand] = useState("");
  const [borders, setBorders] = useState("");
  const [failed, setFailed] = useState("");
  const fitted = useRef(false);
  const drag = useRef<DragMode>(null);
  const skipFly = useRef(false);
  const pinOrigin = useRef<{ x: number; y: number } | null>(null);
  const [dragAt, setDragAt] = useState<LatLng | null>(null);

  const placed = useMemo(() => props.places.filter((p) => p.lat != null && p.lng != null), [props.places]);

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const apply = () => {
      const r = el.getBoundingClientRect();
      setSize({ width: Math.round(r.width), height: Math.round(r.height) });
    };
    apply();
    const ro = new ResizeObserver(apply);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [{ feature }, topo] = await Promise.all([import("topojson-client"), import("world-atlas/countries-110m.json")]);
        const raw = (topo as { default?: unknown }).default ?? topo;
        const fc = feature(raw as any, (raw as any).objects.countries) as unknown as GeoJSON.FeatureCollection;
        if (cancelled) return;
        const landParts: string[] = [];
        const borderParts: string[] = [];
        for (const f of fc.features) {
          if (!f.geometry || f.geometry.type === "GeometryCollection") continue;
          const d = geoToPath(f.geometry, FLAT_PATH_SIZE);
          if (d) {
            landParts.push(d);
            borderParts.push(d);
          }
        }
        setLand(landParts.join(""));
        setBorders(borderParts.join(""));
      } catch (err) {
        if (!cancelled) setFailed(err instanceof Error ? err.message : "The map could not start.");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // Once the pane has a size, frame the visible pins. Later loads keep the person's view.
  useEffect(() => {
    if (fitted.current || !size.width || !placed.length) return;
    const pts = placed.map((p) => ({ lat: p.lat!, lng: p.lng! }));
    const next = fitView(pts, size.width, size.height);
    setCenter(next.center);
    setZoom(next.zoom);
    fitted.current = true;
  }, [placed, size]);

  useEffect(() => {
    const handle: GlobeProps["handleRef"]["current"] = {
      flyTo: (p) => {
        setCenter({ lat: p.lat, lng: p.lng });
        const level = companyMapFlyZoomLevel(live.current.flyStop);
        setZoom(Math.max(MAP_FLAT_MIN_ZOOM, Math.min(MAP_FLAT_MAX_ZOOM, level)));
      },
      center: () => center,
    };
    props.handleRef.current = handle;
    return () => {
      if (props.handleRef.current === handle) props.handleRef.current = null;
    };
  }, [center, props.handleRef]);

  function eventAt(ev: { clientX: number; clientY: number }): LatLng | null {
    const el = box.current;
    if (!el || !size.width) return null;
    const r = el.getBoundingClientRect();
    return screenToLatLng(ev.clientX, ev.clientY, r, center, zoom);
  }

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const onWheel = (ev: WheelEvent) => {
      ev.preventDefault();
      const r = el.getBoundingClientRect();
      const delta = ev.deltaY > 0 ? -0.35 : 0.35;
      const next = zoomAround({ x: ev.clientX - r.left, y: ev.clientY - r.top }, { width: r.width, height: r.height }, center, zoom, zoom + delta);
      setCenter(next.center);
      setZoom(next.zoom);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [center, zoom]);

  function onPointerDown(ev: ReactPointerEvent<HTMLDivElement>) {
    if (ev.button !== 0) return;
    if (live.current.placing) {
      const at = eventAt(ev);
      if (at) live.current.onPick(at);
      return;
    }
    (ev.currentTarget as HTMLDivElement).setPointerCapture(ev.pointerId);
    drag.current = { kind: "pan", x: ev.clientX, y: ev.clientY, clat: center.lat, clng: center.lng };
  }

  function onPointerMove(ev: ReactPointerEvent<HTMLDivElement>) {
    const mode = drag.current;
    if (!mode) return;
    if (mode.kind === "pan") {
      const origin = { lat: mode.clat, lng: mode.clng };
      const mid = { x: size.width / 2, y: size.height / 2 };
      setCenter(
        screenToLatLng(mid.x - (ev.clientX - mode.x), mid.y - (ev.clientY - mode.y), { left: 0, top: 0, ...size }, origin, zoom),
      );
      return;
    }
    const at = eventAt(ev);
    if (at) setDragAt(at);
  }

  function endDrag(ev: ReactPointerEvent<HTMLDivElement>) {
    const mode = drag.current;
    drag.current = null;
    if (!mode) return;
    if (mode.kind === "pin") {
      const origin = pinOrigin.current;
      if (origin && Math.hypot(ev.clientX - origin.x, ev.clientY - origin.y) > 4) skipFly.current = true;
      const at = dragAt ?? eventAt(ev);
      const place = live.current.places.find((p) => placeKey(p) === mode.key);
      if (place && at) live.current.onDragEnd(place, at);
      setDragAt(null);
    }
  }

  function zoomBy(delta: number) {
    const next = Math.max(MAP_FLAT_MIN_ZOOM, Math.min(MAP_FLAT_MAX_ZOOM, zoom + delta));
    setZoom(next);
  }

  const labels = zoom >= MAP_LABEL_ZOOM;
  const scale = worldSize(zoom) / FLAT_PATH_SIZE;
  // Paths are baked in a 1024-wide world whose (0, 0) is lon -180, lat 85.05112878.
  const pathOrigin = size.width ? latLngToScreen({ lat: 85.05112878, lng: -180 }, size, center, zoom) : { x: 0, y: 0 };

  const notice = webglMissing ? COMPANY_MAP_FLAT_NOTICE : "2D view";

  return (
    <div
      ref={box}
      className={`cmap-flat-surface relative h-full w-full overflow-hidden${labels ? " cmap-labels" : ""}${props.placing ? " cmap-placing" : ""}`}
      data-testid="company-map-flat"
      style={{ touchAction: "none", cursor: props.placing ? "crosshair" : drag.current?.kind === "pan" ? "grabbing" : "grab" }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onContextMenu={(ev) => {
        ev.preventDefault();
        const at = eventAt(ev);
        if (at) live.current.onMenu({ clientX: ev.clientX, clientY: ev.clientY }, at);
      }}
    >
      {size.width > 0 ? (
        <svg
          width={size.width}
          height={size.height}
          className="absolute inset-0 block"
          aria-hidden
          style={{ background: MAP_WATER }}
        >
          <g transform={`translate(${pathOrigin.x} ${pathOrigin.y}) scale(${scale})`}>
            <rect x="0" y="0" width={FLAT_PATH_SIZE} height={FLAT_PATH_SIZE} fill={MAP_WATER} />
            {land ? <path d={land} fill={MAP_LAND} /> : null}
            {borders ? <path d={borders} fill="none" stroke={MAP_EDGE} strokeWidth={0.6 / scale} vectorEffect="non-scaling-stroke" /> : null}
          </g>
        </svg>
      ) : null}
      {placed.map((place) => {
        const at = drag.current?.kind === "pin" && drag.current.key === placeKey(place) && dragAt
          ? dragAt
          : { lat: place.lat!, lng: place.lng! };
        const pos = size.width ? latLngToScreen(at, size, center, zoom) : { x: -999, y: -999 };
        const selected = props.selected === placeKey(place);
        const canDrag = selected && props.draggable(place);
        return (
          <div
            key={placeKey(place)}
            className={`cmap-marker cmap-flat-marker ${place.layer === "job" ? "cmap-triangle-wrap" : ""} ${place.isMain ? "cmap-main" : ""} ${selected ? "cmap-selected" : ""}`}
            role="button"
            tabIndex={0}
            data-testid={`cmap-marker-${place.layer}`}
            aria-label={`${place.name}${place.isMain ? ", main office" : ""}`}
            title={place.layer === "favorite" && place.visibility === "personal" ? `${place.name} (${place.mine ? "Personal" : "Shared with you"})` : place.name}
            style={{ left: pos.x, top: pos.y }}
            onPointerDown={(ev) => {
              ev.stopPropagation();
              ev.currentTarget.setPointerCapture(ev.pointerId);
              pinOrigin.current = { x: ev.clientX, y: ev.clientY };
              skipFly.current = false;
              live.current.onSelect(placeKey(place));
              if (canDrag && ev.button === 0) {
                drag.current = { kind: "pin", key: placeKey(place) };
                setDragAt({ lat: place.lat!, lng: place.lng! });
              }
            }}
            onClick={(ev) => {
              ev.stopPropagation();
              if (skipFly.current) {
                skipFly.current = false;
                return;
              }
              live.current.handleRef.current?.flyTo({ lat: place.lat!, lng: place.lng! });
            }}
            onPointerMove={onPointerMove}
            onPointerUp={endDrag}
            onPointerCancel={endDrag}
            onKeyDown={(ev) => {
              if (ev.key === "Enter" || ev.key === " ") {
                ev.preventDefault();
                live.current.onSelect(placeKey(place));
                live.current.handleRef.current?.flyTo({ lat: place.lat!, lng: place.lng! });
              }
            }}
          >
            <PlaceShape place={place} />
            {place.isMain ? <span className="cmap-badge">MAIN</span> : null}
            <span className="cmap-label">{place.name}</span>
          </div>
        );
      })}
      {size.width
        ? plottedDevices(props.devices).map((device) => {
            const pos = latLngToScreen({ lat: device.lat!, lng: device.lng! }, size, center, zoom);
            return (
              <div
                key={`device:${device.id}`}
                className="cmap-flat-marker cmap-flat-device"
                data-testid="cmap-marker-device"
                style={{ left: pos.x, top: pos.y }}
                onPointerDown={(ev) => ev.stopPropagation()}
              >
                <DeviceMarkerBody
                  device={device}
                  selected={props.selectedDevice === device.id}
                  onSelect={(id) => {
                    props.onSelectDevice?.(id);
                    live.current.handleRef.current?.flyTo({ lat: device.lat!, lng: device.lng! });
                  }}
                />
              </div>
            );
          })
        : null}
      {size.width && props.landmarks?.length
        ? props.landmarks.map((landmark) => {
            const pos = latLngToScreen({ lat: landmark.lat, lng: landmark.lng }, size, center, zoom);
            return (
              <div
                key={`landmark:${landmark.code}`}
                className="cmap-flat-marker"
                data-testid="cmap-marker-landmark"
                style={{ left: pos.x, top: pos.y }}
                onPointerDown={(ev) => ev.stopPropagation()}
              >
                <LandmarkMarkerBody landmark={landmark} />
              </div>
            );
          })
        : null}
      {props.you && size.width ? (
        <div
          className="cmap-you cmap-flat-you"
          title="You (not saved)"
          aria-label="Your location, not saved"
          style={(() => {
            const pos = latLngToScreen(props.you, size, center, zoom);
            return { left: pos.x, top: pos.y };
          })()}
        />
      ) : null}
      <p className="cmap-flat-notice" data-testid="cmap-flat-notice" role="status">
        {notice}
      </p>
      {failed ? <p className="absolute left-3 top-12 rounded-sm bg-surface px-2 py-1 text-sm text-danger">{failed}</p> : null}
      <div className="cmap-zoom" role="group" aria-label="Zoom">
        <button type="button" className="cmap-zoom-btn" data-testid="cmap-zoom-in" aria-label="Zoom in" onClick={() => zoomBy(0.8)}>
          +
        </button>
        <button type="button" className="cmap-zoom-btn" data-testid="cmap-zoom-out" aria-label="Zoom out" onClick={() => zoomBy(-0.8)}>
          −
        </button>
      </div>
      <p className="cmap-attrib">Natural Earth, OpenStreetMap</p>
    </div>
  );
}
