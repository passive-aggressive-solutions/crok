/**
 * @crok/globe/element — framework-free Web Component (<crok-globe>).
 *
 * Designed for static and Astro sites with zero React dependency.
 * Supports mode="landmark-viewers", plotting anonymous public landmarks with
 * one common indicator and never collecting or displaying visitor metadata.
 */
import {
  filterViewerLandmarks,
  formatLandmarkLabel,
  type ViewerLandmarkPin,
  type ViewerRegionInput,
} from "./landmarks.ts";
import type { LatLng } from "./types.ts";
import {
  FLAT_PATH_SIZE,
  MAP_DEFAULT_CENTER,
  MAP_DEFAULT_ZOOM,
  MAP_EDGE,
  MAP_FLAT_MAX_ZOOM,
  MAP_FLAT_MIN_ZOOM,
  MAP_LAND,
  MAP_WATER,
  geoToPath,
  latLngToScreen,
  screenToLatLng,
  worldSize,
  zoomAround,
} from "./view.ts";

export const CROK_GLOBE_TAG = "crok-globe";

export type CrokGlobeElementMode = "landmark-viewers";

/** Parse an endpoint JSON payload into anonymous region inputs (ignores unknown fields). */
export function parseViewerRegionsPayload(payload: unknown): ViewerRegionInput[] {
  const list = Array.isArray(payload)
    ? payload
    : payload && typeof payload === "object" && Array.isArray((payload as { regions?: unknown }).regions)
      ? (payload as { regions: unknown[] }).regions
      : [];
  const out: ViewerRegionInput[] = [];
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    out.push({
      country: typeof rec.country === "string" ? rec.country : null,
      region: typeof rec.region === "string" ? rec.region : null,
      count: typeof rec.count === "number" ? rec.count : undefined,
    });
  }
  return out;
}

const ELEMENT_STYLES = `
:host {
  display: block;
  position: relative;
  width: 100%;
  min-height: 320px;
  overflow: hidden;
  border-radius: 6px;
  background: ${MAP_WATER};
  font-family: "IBM Plex Sans", system-ui, sans-serif;
  user-select: none;
}
.surface {
  position: relative;
  width: 100%;
  height: 100%;
  min-height: inherit;
  overflow: hidden;
  touch-action: none;
  cursor: grab;
}
.surface.panning { cursor: grabbing; }
svg.world {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  display: block;
  background: ${MAP_WATER};
}
.pins {
  position: absolute;
  inset: 0;
  pointer-events: none;
}
.pin {
  position: absolute;
  transform: translate(-50%, -50%);
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 2px;
  pointer-events: auto;
}
.pin-dot {
  display: block;
  width: 12px;
  height: 12px;
  border-radius: 999px;
  background: #ececea;
  border: 2px solid #0c0e11;
  box-shadow: 0 0 0 2px rgba(236, 236, 234, 0.7);
}
.pin-label {
  display: none;
  max-width: 160px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font: 500 11px/1.2 "IBM Plex Sans", system-ui, sans-serif;
  color: #ececea;
  background: rgba(12, 14, 17, 0.88);
  border: 1px solid #3a424c;
  border-radius: 3px;
  padding: 1px 4px;
}
.pin:hover .pin-label,
.pin:focus-visible .pin-label { display: block; }
.controls {
  position: absolute;
  right: 12px;
  bottom: 32px;
  z-index: 2;
  display: flex;
  flex-direction: column;
  border: 1px solid #3a424c;
  border-radius: 4px;
  overflow: hidden;
  background: #ececea;
}
.controls button {
  width: 28px;
  height: 28px;
  padding: 0;
  border: 0;
  border-bottom: 1px solid #c5c7c4;
  background: #ececea;
  color: #0c0e11;
  font: 600 18px/1 "IBM Plex Sans", system-ui, sans-serif;
  cursor: pointer;
}
.controls button:last-child { border-bottom: 0; }
.controls button:hover { background: #fff; }
.attrib {
  position: absolute;
  right: 12px;
  bottom: 8px;
  z-index: 2;
  margin: 0;
  padding: 1px 6px;
  font: 400 10px/1.3 "IBM Plex Sans", system-ui, sans-serif;
  color: #0c0e11;
  background: #ececea;
  border-radius: 10px;
}
`;

const BaseElement: typeof HTMLElement =
  typeof HTMLElement !== "undefined" ? HTMLElement : (class {} as unknown as typeof HTMLElement);

export class CrokGlobeElement extends BaseElement {
  static get observedAttributes(): string[] {
    return ["mode", "endpoint"];
  }

  private landmarks: ViewerLandmarkPin[] = [];
  private center: LatLng = { ...MAP_DEFAULT_CENTER };
  private zoom = MAP_DEFAULT_ZOOM;
  private landPath = "";
  private width = 0;
  private height = 0;
  private drag: { x: number; y: number; clat: number; clng: number } | null = null;
  private ro: ResizeObserver | null = null;
  private abort: AbortController | null = null;
  private surfaceEl: HTMLDivElement | null = null;
  private worldGroupEl: SVGGElement | null = null;
  private landPathEl: SVGPathElement | null = null;
  private borderPathEl: SVGPathElement | null = null;
  private pinsEl: HTMLDivElement | null = null;

  get mode(): CrokGlobeElementMode {
    return "landmark-viewers";
  }

  set mode(_value: CrokGlobeElementMode) {
    this.setAttribute("mode", "landmark-viewers");
  }

  getLandmarks(): readonly ViewerLandmarkPin[] {
    return this.landmarks;
  }

  /** Replace active landmarks from anonymous country/state region observations. */
  setRegions(regions: readonly ViewerRegionInput[]): void {
    this.landmarks = filterViewerLandmarks(regions);
    this.renderPins();
  }

  /** Replace active landmarks directly with pre-filtered public landmark pins. */
  setLandmarks(pins: readonly ViewerLandmarkPin[]): void {
    this.landmarks = pins.map((p) => ({
      code: p.code,
      label: formatLandmarkLabel(p),
      lat: p.lat,
      lng: p.lng,
      indicator: "common",
      count: p.count,
    }));
    this.renderPins();
  }

  connectedCallback(): void {
    if (!this.shadowRoot) {
      const root = this.attachShadow({ mode: "open" });
      root.innerHTML = `
        <style>${ELEMENT_STYLES}</style>
        <div class="surface" part="surface" role="region" aria-label="Viewer landmarks map">
          <svg class="world" aria-hidden="true">
            <g class="world-group">
              <rect x="0" y="0" width="${FLAT_PATH_SIZE}" height="${FLAT_PATH_SIZE}" fill="${MAP_WATER}"></rect>
              <path class="land" fill="${MAP_LAND}"></path>
              <path class="borders" fill="none" stroke="${MAP_EDGE}" vector-effect="non-scaling-stroke"></path>
            </g>
          </svg>
          <div class="pins" part="pins"></div>
          <div class="controls" role="group" aria-label="Zoom">
            <button type="button" class="zoom-in" aria-label="Zoom in">+</button>
            <button type="button" class="zoom-out" aria-label="Zoom out">&minus;</button>
          </div>
          <p class="attrib">Natural Earth</p>
        </div>
      `;
      this.surfaceEl = root.querySelector(".surface");
      this.worldGroupEl = root.querySelector(".world-group");
      this.landPathEl = root.querySelector("path.land");
      this.borderPathEl = root.querySelector("path.borders");
      this.pinsEl = root.querySelector(".pins");

      root.querySelector(".zoom-in")?.addEventListener("click", () => this.zoomBy(0.8));
      root.querySelector(".zoom-out")?.addEventListener("click", () => this.zoomBy(-0.8));
      this.wireInteractions();
    }

    if (typeof ResizeObserver !== "undefined" && this.surfaceEl) {
      this.ro?.disconnect();
      this.ro = new ResizeObserver(() => {
        if (!this.surfaceEl) return;
        const r = this.surfaceEl.getBoundingClientRect();
        this.width = Math.round(r.width);
        this.height = Math.round(r.height);
        this.renderView();
      });
      this.ro.observe(this.surfaceEl);
    }

    void this.loadWorld();
    const endpoint = this.getAttribute("endpoint");
    if (endpoint) void this.loadEndpoint(endpoint);
  }

  disconnectedCallback(): void {
    this.ro?.disconnect();
    this.ro = null;
    this.abort?.abort();
    this.abort = null;
  }

  attributeChangedCallback(name: string, oldValue: string | null, newValue: string | null): void {
    if (name === "endpoint" && oldValue !== newValue && newValue && this.isConnected) {
      void this.loadEndpoint(newValue);
    }
  }

  private async loadWorld(): Promise<void> {
    if (this.landPath) {
      this.renderView();
      return;
    }
    try {
      const [{ feature }, topo] = await Promise.all([
        import("topojson-client"),
        import("world-atlas/countries-110m.json"),
      ]);
      const raw = (topo as { default?: unknown }).default ?? topo;
      const fc = feature(raw as any, (raw as any).objects.countries) as unknown as GeoJSON.FeatureCollection;
      const parts: string[] = [];
      for (const f of fc.features) {
        if (!f.geometry || f.geometry.type === "GeometryCollection") continue;
        const d = geoToPath(f.geometry, FLAT_PATH_SIZE);
        if (d) parts.push(d);
      }
      this.landPath = parts.join("");
      if (this.landPathEl) this.landPathEl.setAttribute("d", this.landPath);
      if (this.borderPathEl) this.borderPathEl.setAttribute("d", this.landPath);
      this.renderView();
    } catch {
      /* Offline or missing topojson leaves the ocean background cleanly visible. */
    }
  }

  private async loadEndpoint(url: string): Promise<void> {
    this.abort?.abort();
    const controller = new AbortController();
    this.abort = controller;
    try {
      // credentials: "omit" ensures no cookies or auth headers leave the browser.
      const res = await fetch(url, { credentials: "omit", signal: controller.signal });
      if (!res.ok) return;
      const json: unknown = await res.json();
      if (controller.signal.aborted) return;
      this.setRegions(parseViewerRegionsPayload(json));
    } catch {
      /* Ignore aborted or unreachable endpoint cleanly. */
    }
  }

  private wireInteractions(): void {
    const el = this.surfaceEl;
    if (!el) return;

    el.addEventListener(
      "wheel",
      (ev) => {
        ev.preventDefault();
        const r = el.getBoundingClientRect();
        const delta = ev.deltaY > 0 ? -0.35 : 0.35;
        const next = zoomAround(
          { x: ev.clientX - r.left, y: ev.clientY - r.top },
          { width: r.width, height: r.height },
          this.center,
          this.zoom,
          this.zoom + delta,
        );
        this.center = next.center;
        this.zoom = next.zoom;
        this.renderView();
      },
      { passive: false },
    );

    el.addEventListener("pointerdown", (ev) => {
      if (ev.button !== 0) return;
      el.setPointerCapture(ev.pointerId);
      el.classList.add("panning");
      this.drag = { x: ev.clientX, y: ev.clientY, clat: this.center.lat, clng: this.center.lng };
    });

    el.addEventListener("pointermove", (ev) => {
      if (!this.drag || !this.width || !this.height) return;
      const origin = { lat: this.drag.clat, lng: this.drag.clng };
      const mid = { x: this.width / 2, y: this.height / 2 };
      this.center = screenToLatLng(
        mid.x - (ev.clientX - this.drag.x),
        mid.y - (ev.clientY - this.drag.y),
        { left: 0, top: 0, width: this.width, height: this.height },
        origin,
        this.zoom,
      );
      this.renderView();
    });

    const endPan = () => {
      this.drag = null;
      el.classList.remove("panning");
    };
    el.addEventListener("pointerup", endPan);
    el.addEventListener("pointercancel", endPan);
  }

  private zoomBy(delta: number): void {
    this.zoom = Math.max(MAP_FLAT_MIN_ZOOM, Math.min(MAP_FLAT_MAX_ZOOM, this.zoom + delta));
    this.renderView();
  }

  private renderView(): void {
    if (!this.width || !this.height) return;
    const scale = worldSize(this.zoom) / FLAT_PATH_SIZE;
    const origin = latLngToScreen({ lat: 85.05112878, lng: -180 }, { width: this.width, height: this.height }, this.center, this.zoom);
    this.worldGroupEl?.setAttribute("transform", `translate(${origin.x} ${origin.y}) scale(${scale})`);
    this.borderPathEl?.setAttribute("stroke-width", String(0.6 / scale));
    this.renderPins();
  }

  private renderPins(): void {
    const container = this.pinsEl;
    if (!container || !this.width || !this.height) return;
    container.replaceChildren();
    for (const pin of this.landmarks) {
      const pos = latLngToScreen({ lat: pin.lat, lng: pin.lng }, { width: this.width, height: this.height }, this.center, this.zoom);
      const wrap = document.createElement("div");
      wrap.className = "pin";
      wrap.tabIndex = 0;
      wrap.setAttribute("role", "img");
      wrap.dataset.indicator = pin.indicator;
      wrap.dataset.code = pin.code;
      const label = formatLandmarkLabel(pin);
      wrap.setAttribute("aria-label", label);
      wrap.title = label;
      wrap.style.left = `${pos.x}px`;
      wrap.style.top = `${pos.y}px`;

      const dot = document.createElement("span");
      dot.className = "pin-dot";
      dot.setAttribute("aria-hidden", "true");

      const text = document.createElement("span");
      text.className = "pin-label";
      text.textContent = label;

      wrap.append(dot, text);
      container.append(wrap);
    }
  }
}

/** Register <crok-globe> once in browser environments (safe no-op in SSR/Node). */
export function defineCrokGlobeElement(tagName: string = CROK_GLOBE_TAG): void {
  if (typeof customElements === "undefined") return;
  if (!customElements.get(tagName)) {
    customElements.define(tagName, CrokGlobeElement);
  }
}
