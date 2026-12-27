/**
 * Shared module host contract.
 *
 * Defines the minimal, framework-agnostic interfaces a host application
 * supplies so portable UI modules (such as the globe) can run inside
 * multi-tenant company apps or personal single-owner sites with zero
 * copy-paste.
 */

export type ModuleScope = "company" | "personal";

export type ModuleCapabilities = {
  /** May open and view the module. */
  view: boolean;
  /** May create and edit personal or shared favorites. */
  addFavorite: boolean;
  /** May submit star ratings and comments. */
  rate: boolean;
  /** May moderate company-scoped favorites and comments (never private personal favorites). */
  moderate: boolean;
  /** May view live tracked devices from the configured tracking adapter. */
  viewTracking: boolean;
  /** Company-scoped layer permissions. */
  seeOffices: boolean;
  seeJobs: boolean;
  seeProspects: boolean;
  pinOffices: boolean;
  pinJobs: boolean;
  pinProspects: boolean;
  locateAll: boolean;
};

export type ModuleIdentity = {
  userId: string;
  displayName: string;
  capabilities: ModuleCapabilities;
};

export type GlobeLatLng = {
  lat: number;
  lng: number;
};

export type GlobeFavoriteVisibility = "company" | "personal";

export type GlobeFavoriteCategory =
  | "restaurant"
  | "hotel"
  | "coffee"
  | "fuel"
  | "supplier"
  | "parking"
  | "other";

export type GlobeFavoriteInput = {
  id?: string;
  name: string;
  category: GlobeFavoriteCategory;
  address: string;
  notes: string;
  lat: number;
  lng: number;
  visibility?: GlobeFavoriteVisibility;
  sharedWith?: string[];
};

export type GlobeFavoriteRecord = {
  id: string;
  name: string;
  category: GlobeFavoriteCategory;
  address: string;
  notes: string;
  lat: number;
  lng: number;
  createdBy: string;
  createdByName: string;
  visibility: GlobeFavoriteVisibility;
  sharedWith?: string[];
  mine: boolean;
  canManage: boolean;
  ratingAverage?: number | null;
  ratingCount?: number;
  myRating?: number | null;
  commentCount?: number;
};

export type GlobeRatingInput = {
  favoriteId: string;
  stars: number;
  comment?: string;
};

export type GlobeCommentInput = {
  favoriteId: string;
  body: string;
  commentId?: string;
};

export type GlobeCommentRecord = {
  id: string;
  favoriteId: string;
  userId: string;
  userName: string;
  body: string;
  createdAt: string;
  updatedAt: string;
  edited: boolean;
  upCount: number;
  downCount: number;
  myVote: 1 | -1 | 0;
  canManage: boolean;
};

/**
 * Persistence adapter for favorites.
 * Company hosts back this with shop-scoped Postgres tables; personal hosts
 * back it with owner-scoped storage.
 */
export interface GlobeFavoritesAdapter {
  list(): Promise<GlobeFavoriteRecord[]>;
  save(input: GlobeFavoriteInput): Promise<{ id: string }>;
  move(favoriteId: string, point: GlobeLatLng): Promise<void>;
  delete(favoriteId: string): Promise<void>;
  rate?(input: GlobeRatingInput): Promise<void>;
  listComments?(favoriteId: string): Promise<GlobeCommentRecord[]>;
  comment?(input: GlobeCommentInput): Promise<{ id: string }>;
  voteComment?(commentId: string, vote: 1 | -1 | 0): Promise<void>;
  deleteComment?(commentId: string): Promise<void>;
}

export type GlobeTrackedDevice = {
  id: number;
  name: string;
  status: string;
  lastUpdate: string | null;
  lat: number | null;
  lng: number | null;
  fixTime: string | null;
  accuracy: number | null;
  speed: number | null;
  course: number | null;
  batteryLevel: number | null;
};

export type GlobeTrackedDevicesResult =
  | { enabled: false; devices: [] }
  | { enabled: true; configured: false; devices: [] }
  | { enabled: true; configured: true; devices: GlobeTrackedDevice[]; error?: string };

/**
 * Optional server-backed live device tracking adapter (e.g. Traccar).
 * Implementations must enforce owner/capability checks on the server.
 */
export interface GlobeTrackingAdapter {
  listDevices(): Promise<GlobeTrackedDevicesResult>;
}

/**
 * Basemap and worker configuration supplied by the host.
 * Strict-CSP hosts pass a same-origin `workerUrl` for the MapLibre tile worker.
 */
export type GlobeBasemapConfig =
  | {
      mode: "outline";
      workerUrl?: string;
    }
  | {
      mode: "pmtiles";
      /** Same-origin or proxied PMTiles endpoint URL (e.g. "/api/company-map-tiles"). */
      tilesUrl: string;
      /** Optional glyph URL template when labels are self-hosted. */
      glyphsUrl?: string;
      glyphs: boolean;
      maxZoom: number;
      workerUrl?: string;
    };

export interface GlobeGeocoderAdapter {
  geocode(address: string): Promise<GlobeLatLng | null>;
}

export type ModuleAuditEvent = {
  action: string;
  resource: string;
  detail?: Record<string, unknown>;
};

export interface ModuleAuditLogger {
  log(event: ModuleAuditEvent): void | Promise<void>;
}

export type ModuleThemeTokens = {
  water?: string;
  waterway?: string;
  land?: string;
  park?: string;
  edge?: string;
  building?: string;
  label?: string;
  labelHalo?: string;
  accent?: string;
  surface?: string;
  text?: string;
};

export type GlobeModuleHost = {
  scope: ModuleScope;
  identity: ModuleIdentity;
  basemap: GlobeBasemapConfig;
  favorites: GlobeFavoritesAdapter;
  tracking?: GlobeTrackingAdapter;
  geocoder?: GlobeGeocoderAdapter;
  audit?: ModuleAuditLogger;
  theme?: ModuleThemeTokens;
};

const EMPTY_CAPABILITIES: ModuleCapabilities = {
  view: false,
  addFavorite: false,
  rate: false,
  moderate: false,
  viewTracking: false,
  seeOffices: false,
  seeJobs: false,
  seeProspects: false,
  pinOffices: false,
  pinJobs: false,
  pinProspects: false,
  locateAll: false,
};

/** Build a complete capability set with safe false defaults. */
export function createModuleCapabilities(partial?: Partial<ModuleCapabilities>): ModuleCapabilities {
  return { ...EMPTY_CAPABILITIES, ...partial };
}

/** Standard capability set for a single-owner personal globe host (favorites + private tracking, no work layers). */
export function createPersonalOwnerCapabilities(opts?: { tracking?: boolean }): ModuleCapabilities {
  return createModuleCapabilities({
    view: true,
    addFavorite: true,
    rate: true,
    moderate: false,
    viewTracking: opts?.tracking ?? true,
  });
}

/** Check whether a host identity is permitted to read live tracking data. */
export function canViewModuleTracking(identity: ModuleIdentity | null | undefined): boolean {
  return Boolean(identity?.userId && identity.capabilities.view && identity.capabilities.viewTracking);
}
