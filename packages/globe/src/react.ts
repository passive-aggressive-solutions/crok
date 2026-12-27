/**
 * @crok/globe/react — React 19 entry point.
 *
 * Exports the MapLibre GL JS 3D globe, the WebGL-free 2D flat fallback,
 * and shared marker primitives for React hosts (TanStack Start, Next.js).
 */

export { CompanyGlobe } from "./react/company-globe.tsx";
export { CompanyMapFlat } from "./react/company-flat.tsx";
export {
  DeviceMarkerBody,
  DeviceShape,
  LandmarkMarkerBody,
  PlaceIcon,
  PlaceShape,
  placeKey,
  type GlobeHandle,
  type GlobeProps,
} from "./react/markers.tsx";
