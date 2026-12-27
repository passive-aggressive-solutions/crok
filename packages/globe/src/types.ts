/**
 * Shared portable globe types.
 * Zero server or framework imports so Node, React, and static hosts share one definition.
 */

export type LatLng = { lat: number; lng: number };

export const MAP_KINDS = ["office", "job", "prospect"] as const;
export type MapKind = (typeof MAP_KINDS)[number];
export type MapLayer = MapKind | "favorite";
export const MAP_LAYERS: readonly MapLayer[] = ["office", "job", "prospect", "favorite"];

export const FAVORITE_CATEGORIES = ["restaurant", "hotel", "coffee", "fuel", "supplier", "parking", "other"] as const;
export type FavoriteCategory = (typeof FAVORITE_CATEGORIES)[number];

export const FAVORITE_VISIBILITIES = ["company", "personal"] as const;
export type FavoriteVisibility = (typeof FAVORITE_VISIBILITIES)[number];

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

export type BasemapConfig =
  | { mode: "outline"; workerUrl?: string }
  | { mode: "pmtiles"; maxZoom: number; glyphs: boolean; source?: "file" | "url" | "accel"; tilesUrl?: string; glyphsUrl?: string; workerUrl?: string };

export type RatingRow = { userId: string; userName: string; stars: number; comment: string; updatedAt: string };
export type RatingSummary = { average: number | null; count: number; mine: number | null };

export type FavoriteAccess = {
  createdBy: string;
  visibility: FavoriteVisibility;
  sharedWith: string[];
};

export type Thumb = -1 | 0 | 1;

export type CommentRow = {
  id: string;
  userId: string;
  userName: string;
  body: string;
  createdAt: string;
  updatedAt: string;
  up: number;
  down: number;
  mine: Thumb;
  canManage?: boolean;
};

export type MapPlace = {
  layer: MapLayer;
  /** Record id for office, job, prospect; favorite uuid for favorite. */
  ref: string;
  name: string;
  sub: string;
  address: string;
  lat: number | null;
  lng: number | null;
  /** Why there is no point: "no_address", "not_found", "pending". */
  missing: "" | "no_address" | "not_found" | "pending";
  pinSource: "" | "geocoder" | "manual";
  isMain?: boolean;
  category?: FavoriteCategory;
  notes?: string;
  createdBy?: string;
  createdByName?: string;
  visibility?: FavoriteVisibility;
  /** Share list. Sent only to the person who added the favorite. */
  sharedWith?: string[];
  /** True when this person added it. */
  mine?: boolean;
  /** True when the person may edit, move, delete, and change sharing. */
  canManage?: boolean;
  rating?: RatingSummary;
  ratings?: RatingRow[];
  comments?: CommentRow[];
};
