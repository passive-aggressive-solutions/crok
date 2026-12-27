import { BedDouble, Briefcase, Building2, Coffee, Fuel, Handshake, MapPin, Radio, SquareParking, Store, Utensils } from "lucide-react";
import type { MutableRefObject } from "react";
import { LAYER_SHAPE, type BasemapConfig, type LatLng, type MapPlace } from "../types.ts";
import type { CompanyMapFlyZoomStop } from "../view.ts";
import { trackedDeviceDetail, trackedDeviceStale, type TrackedDevice } from "../traccar.ts";
import { formatLandmarkLabel, type ViewerLandmarkPin } from "../landmarks.ts";

export type GlobeHandle = { flyTo: (p: LatLng) => void; center: () => LatLng };

export type GlobeProps = {
  basemap: BasemapConfig;
  places: MapPlace[];
  /** How close a fly-to lands. Fit-all framing does not use this. */
  flyStop: CompanyMapFlyZoomStop;
  selected: string | null;
  draggable: (p: MapPlace) => boolean;
  you: LatLng | null;
  placing: boolean;
  handleRef: MutableRefObject<GlobeHandle | null>;
  onSelect: (key: string) => void;
  onMenu: (point: { clientX: number; clientY: number }, at: LatLng) => void;
  onPick: (at: LatLng) => void;
  onDragEnd: (p: MapPlace, at: LatLng) => void;
  /** Called when the WebGL globe cannot start, so the desk can switch to the flat map. */
  onWebglFail?: (message: string) => void;
  /** Live tracked devices. Only ever filled for the software owner; empty or absent otherwise. */
  devices?: TrackedDevice[];
  selectedDevice?: number | null;
  onSelectDevice?: (id: number) => void;
  /** Optional anonymous public landmark pins, rendered with one common indicator. */
  landmarks?: readonly ViewerLandmarkPin[];
};

export function placeKey(p: Pick<MapPlace, "layer" | "ref">): string {
  return `${p.layer}:${p.ref}`;
}

/** The icon inside a marker shape and on a list row. */
export function PlaceIcon({ place, size = 14 }: { place: Pick<MapPlace, "layer" | "category">; size?: number }) {
  const props = { size, strokeWidth: 2.25, "aria-hidden": true } as const;
  if (place.layer === "office") return <Building2 {...props} />;
  if (place.layer === "job") return <Briefcase {...props} />;
  if (place.layer === "prospect") return <Handshake {...props} />;
  switch (place.category) {
    case "restaurant":
      return <Utensils {...props} />;
    case "hotel":
      return <BedDouble {...props} />;
    case "coffee":
      return <Coffee {...props} />;
    case "fuel":
      return <Fuel {...props} />;
    case "supplier":
      return <Store {...props} />;
    case "parking":
      return <SquareParking {...props} />;
    default:
      return <MapPin {...props} />;
  }
}

/** Marker shape with its icon, for the map, the legend, and the list. */
export function PlaceShape({ place, size = 14 }: { place: Pick<MapPlace, "layer" | "category">; size?: number }) {
  const shape = LAYER_SHAPE[place.layer];
  return (
    <span className={`cmap-shape cmap-${shape}${size < 14 ? " cmap-sm" : ""}`} aria-hidden>
      <PlaceIcon place={place} size={size} />
    </span>
  );
}

/** Hexagon with a beacon icon: the tracked device marker, distinct by shape, not by color. */
export function DeviceShape({ size = 14 }: { size?: number }) {
  return (
    <span className={`cmap-shape cmap-hex${size < 14 ? " cmap-sm" : ""}`} aria-hidden>
      <Radio size={size} strokeWidth={2.25} aria-hidden />
    </span>
  );
}

/** Marker body for one tracked device, shared by the globe and the flat map. */
export function DeviceMarkerBody({
  device,
  selected,
  onSelect,
}: {
  device: TrackedDevice;
  selected: boolean;
  onSelect?: (id: number) => void;
}) {
  const stale = trackedDeviceStale(device);
  const detail = trackedDeviceDetail(device);
  return (
    <div
      className={`cmap-marker cmap-device${stale ? " cmap-device-stale" : ""}${selected ? " cmap-selected" : ""}`}
      role="button"
      aria-label={`${device.name}, ${detail}`}
      title={`${device.name} · ${detail}`}
      onClick={(ev) => {
        ev.stopPropagation();
        onSelect?.(device.id);
      }}
    >
      <DeviceShape />
      <span className="cmap-label cmap-device-label">{device.name}</span>
    </div>
  );
}

/** Marker body for an anonymous public landmark, using one common indicator. */
export function LandmarkMarkerBody({ landmark }: { landmark: ViewerLandmarkPin }) {
  const label = formatLandmarkLabel(landmark);
  return (
    <div
      className="cmap-marker cmap-landmark"
      role="img"
      data-indicator={landmark.indicator}
      aria-label={label}
      title={label}
    >
      <span className="cmap-landmark-dot" aria-hidden />
      <span className="cmap-label">{label}</span>
    </div>
  );
}
