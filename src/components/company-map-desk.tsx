import { useQuery, useQueryClient } from "@tanstack/react-query";
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { LocateFixed, MapPin, Navigation, Plus } from "lucide-react";
import { CommentsSection } from "@/components/company-map-comments";
import { CompanyMapFlat } from "@/components/company-map-flat";
import { DeviceShape, PlaceShape, placeKey, type GlobeHandle } from "@/components/company-map-markers";
import {
  trackedDeviceDetail,
  trackedDeviceStale,
  type TrackedDevice,
  type TrackedDevicesResult,
} from "@/lib/company-map-traccar";
import { Button } from "@/components/ui/button";
import { ContextMenu, type ContextMenuItem, type MenuPoint } from "@/components/ui/context-menu";
import { Dialog } from "@/components/ui/dialog";
import { Input, Label, Select, Textarea } from "@/components/ui/input";
import { Tree } from "@/components/ui/tree";
import { cn } from "@/lib/cn";
import {
  CATEGORY_LABEL,
  FAVORITE_CATEGORIES,
  LAYER_LABEL,
  MAP_LAYERS,
  RATING_COMMENT_MAX,
  FAVORITE_VISIBILITIES,
  VISIBILITY_LABEL,
  canChangeFavorite,
  canPin,
  directionsHref,
  distanceKm,
  distanceText,
  ratingText,
  type FavoriteCategory,
  type FavoriteVisibility,
  type LatLng,
  type MapCaps,
  type MapLayer,
  type MapPlace,
} from "@/lib/company-map-core";
import {
  clearCompanyMapPin,
  findCompanyMapAddress,
  getCompanyMap,
  getCompanyMapTrackedDevices,
  getCompanyMapShareUsers,
  locateAllCompanyOffices,
  locateCompanyMapPlaces,
  moveCompanyMapFavorite,
  rateCompanyMapFavorite,
  removeCompanyMapFavorite,
  saveCompanyMapFavorite,
  setCompanyMapJobAddress,
  setCompanyMapPin,
  type CompanyMapData,
} from "@/lib/company-map";
import type { Branch } from "@/lib/ui/tree";
import { PHONE_TAPS } from "@/lib/tap";
import {
  COMPANY_MAP_FLY_ZOOM,
  COMPANY_MAP_FLY_ZOOM_DEFAULT,
  COMPANY_MAP_FLY_ZOOM_STOPS,
  companyMapView,
  parseCompanyMapFlyZoom,
  readCompanyMapFlyZoom,
  writeCompanyMapFlyZoom,
  type CompanyMapFlyZoomStop,
  type CompanyMapViewPref,
} from "@/lib/company-map-view";
import { webgl2Available } from "@/lib/engineering/webgl-support";

const CompanyGlobe = lazy(() => import("@/components/company-map-globe").then((m) => ({ default: m.CompanyGlobe })));

const MISSING_TEXT: Record<MapPlace["missing"], string> = {
  "": "",
  no_address: "No address · not on map",
  not_found: "Address not found · not on map",
  pending: "Looking up…",
};

function errText(err: unknown): string {
  return err instanceof Error && err.message.trim() ? err.message : "That did not work.";
}

type DialogState =
  | { kind: "favorite"; place: MapPlace | null; at: LatLng }
  | { kind: "rate"; place: MapPlace }
  | { kind: "job-address"; place: MapPlace }
  | null;

/**
 * May this person edit, move, delete, and change sharing on a favorite? The
 * server decides (canManage). Without that answer, the older company rule.
 */
function mayManageFavorite(d: Pick<CompanyMapData, "caps" | "me">, p: MapPlace): boolean {
  if (p.layer !== "favorite") return false;
  if (typeof p.canManage === "boolean") return p.canManage;
  if (p.visibility === "personal") return Boolean(d.me) && p.createdBy === d.me && d.caps.addFavorite;
  return canChangeFavorite(d.caps, d.me, p.createdBy ?? "");
}

/** Small word tag for a personal favorite: "Personal" for the one who added it, "Shared with you" for others. */
function personalTag(p: MapPlace): string {
  if (p.layer !== "favorite" || p.visibility !== "personal") return "";
  return p.mine ? "Personal" : "Shared with you";
}

/** Filled and outline stars plus the number, so the rating never depends on color. */
function Stars({ value, onPick, size = "md" }: { value: number | null; onPick?: (n: number) => void; size?: "sm" | "md" }) {
  return (
    <span className="inline-flex items-center gap-0.5" role={onPick ? "radiogroup" : undefined} aria-label={onPick ? "Your rating" : undefined}>
      {[1, 2, 3, 4, 5].map((n) =>
        onPick ? (
          <button
            key={n}
            type="button"
            role="radio"
            aria-checked={value === n}
            aria-label={`${n} star${n === 1 ? "" : "s"}`}
            data-testid={`cmap-star-${n}`}
            className={cn("h-9 w-8 rounded-sm text-xl leading-none hover:bg-raised", value != null && n <= value ? "text-fg" : "text-muted")}
            onClick={() => onPick(n)}
          >
            {value != null && n <= value ? "★" : "☆"}
          </button>
        ) : (
          <span key={n} aria-hidden className={cn(size === "sm" ? "text-xs" : "text-base", "leading-none")}>
            {value != null && n <= Math.round(value) ? "★" : "☆"}
          </span>
        ),
      )}
      {onPick ? <span className="ml-1 text-xs text-muted">{value ? `${value} of 5` : "Not rated"}</span> : null}
    </span>
  );
}

export function CompanyMapDesk() {
  const qc = useQueryClient();
  const desk = useQuery({ queryKey: ["company-map"], queryFn: () => getCompanyMap() });
  const [mounted, setMounted] = useState(false);
  const [webgl2, setWebgl2] = useState<boolean | null>(null);
  const [pref, setPref] = useState<CompanyMapViewPref>("auto");
  const [flyStop, setFlyStop] = useState<CompanyMapFlyZoomStop>(COMPANY_MAP_FLY_ZOOM_DEFAULT);
  const flyStopRef = useRef(flyStop);
  flyStopRef.current = flyStop;
  const zoomTouched = useRef(false);
  const userPickedZoom = useRef(false);
  const zoomLoaded = useRef(false);
  const selectedRef = useRef<string | null>(null);
  const [shown, setShown] = useState<Set<MapLayer>>(new Set(MAP_LAYERS));
  const [favShown, setFavShown] = useState<Record<FavoriteVisibility, boolean>>({ company: true, personal: true });
  const [q, setQ] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  const [you, setYou] = useState<LatLng | null>(null);
  const [placing, setPlacing] = useState<MapPlace | null>(null);
  const [menu, setMenu] = useState<{ point: MenuPoint; items: ContextMenuItem[] } | null>(null);
  const [dialog, setDialog] = useState<DialogState>(null);
  const [note, setNote] = useState("");
  const globe = useRef<GlobeHandle | null>(null);
  const locating = useRef(false);
  const [showDevices, setShowDevices] = useState(true);
  const [selectedDevice, setSelectedDevice] = useState<number | null>(null);

  useEffect(() => {
    setMounted(true);
    setWebgl2(webgl2Available());
  }, []);
  const view = webgl2 == null ? null : companyMapView(webgl2, pref);

  useEffect(() => {
    if (!placing) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setPlacing(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [placing]);

  const data = desk.data;
  // Live tracked devices: polled only when the server says this account is the software owner.
  const canViewDevices = data?.caps.canViewTrackedDevices === true;
  const tracked = useQuery({
    queryKey: ["company-map-tracked-devices"],
    queryFn: () => getCompanyMapTrackedDevices(),
    enabled: canViewDevices && showDevices,
    refetchInterval: 20_000,
    refetchIntervalInBackground: false,
  });
  const trackedData: TrackedDevicesResult | undefined = canViewDevices ? tracked.data : undefined;
  const devices: TrackedDevice[] = useMemo(
    () => (canViewDevices && showDevices && trackedData?.enabled ? trackedData.devices : []),
    [canViewDevices, showDevices, trackedData],
  );
  const devicesNote = !trackedData?.enabled
    ? ""
    : !trackedData.configured
      ? "Live devices are not set up on this server."
      : trackedData.error
        ? trackedData.error
        : "";

  function showDevice(d: TrackedDevice) {
    setSelectedDevice(d.id);
    if (d.lat != null && d.lng != null) globe.current?.flyTo({ lat: d.lat, lng: d.lng });
  }
  selectedRef.current = selected;
  const refresh = () => qc.invalidateQueries({ queryKey: ["company-map"] });

  // Remember the fly-to stop on this device for the signed-in person. Loading it does not move the map.
  useEffect(() => {
    const userId = data?.me;
    if (!userId || zoomLoaded.current) return;
    zoomLoaded.current = true;
    if (userPickedZoom.current) {
      writeCompanyMapFlyZoom(localStorage, userId, flyStopRef.current);
      return;
    }
    setFlyStop(readCompanyMapFlyZoom(localStorage, userId));
  }, [data?.me]);

  // A change of the Zoom menu frames the selected place. The first fit of every pin does not.
  useEffect(() => {
    if (!zoomTouched.current) return;
    zoomTouched.current = false;
    const place = data?.places.find((row) => placeKey(row) === selectedRef.current);
    if (place?.lat != null && place.lng != null) globe.current?.flyTo({ lat: place.lat, lng: place.lng });
  }, [flyStop, data]);

  // Look up a few addresses at a time with the self-hosted geocoder, then reload.
  useEffect(() => {
    if (!data || data.geocoder !== "on" || locating.current) return;
    if (!data.places.some((p) => p.missing === "pending")) return;
    locating.current = true;
    void locateCompanyMapPlaces()
      .then((r) => {
        locating.current = false;
        if (r.looked > 0 && !r.manual) void refresh();
      })
      .catch(() => {
        locating.current = false;
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data]);

  const visible = useMemo(
    () =>
      (data?.places ?? []).filter(
        (p) => shown.has(p.layer) && (p.layer !== "favorite" || favShown[p.visibility === "personal" ? "personal" : "company"]),
      ),
    [data, shown, favShown],
  );
  const counts = useMemo(() => {
    const c: Record<MapLayer, number> = { office: 0, job: 0, prospect: 0, favorite: 0 };
    for (const p of data?.places ?? []) c[p.layer] += 1;
    return c;
  }, [data]);

  const favCounts = useMemo(() => {
    const c: Record<FavoriteVisibility, number> = { company: 0, personal: 0 };
    for (const p of data?.places ?? []) if (p.layer === "favorite") c[p.visibility === "personal" ? "personal" : "company"] += 1;
    return c;
  }, [data]);

  const distanceOf = (p: MapPlace) => (you && p.lat != null && p.lng != null ? distanceKm(you, { lat: p.lat, lng: p.lng }) : null);

  const roots: Branch<MapPlace>[] = useMemo(() => {
    const byLayer = (layer: MapLayer) => {
      const list = visible.filter((p) => p.layer === layer);
      list.sort((a, b) => {
        if (you) {
          const da = distanceOf(a) ?? Number.POSITIVE_INFINITY;
          const db = distanceOf(b) ?? Number.POSITIVE_INFINITY;
          if (da !== db) return da - db;
        }
        if (a.isMain !== b.isMain) return a.isMain ? -1 : 1;
        return a.name.localeCompare(b.name);
      });
      return list;
    };
    return MAP_LAYERS.filter((l) => shown.has(l) && (l !== "job" || data?.caps.seeJobs) && (l !== "prospect" || data?.caps.seeProspects)).map((l) => ({
      id: l,
      name: `${LAYER_LABEL[l]} (${counts[l]})`,
      folders: [],
      leaves: byLayer(l),
    }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, you, shown, data, counts]);

  function show(p: MapPlace) {
    setSelected(placeKey(p));
    if (p.lat != null && p.lng != null) globe.current?.flyTo({ lat: p.lat, lng: p.lng });
  }

  function chooseZoom(raw: string) {
    const next = parseCompanyMapFlyZoom(raw);
    if (next === flyStopRef.current) return;
    userPickedZoom.current = true;
    zoomTouched.current = true;
    flyStopRef.current = next;
    setFlyStop(next);
    const userId = data?.me;
    if (userId) writeCompanyMapFlyZoom(localStorage, userId, next);
  }

  function nearMe() {
    setNote("");
    if (!("geolocation" in navigator)) {
      setNote("This browser cannot share a location.");
      return;
    }
    // Asked only on this tap. The point stays in this page and is never sent or saved.
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const at = { lat: pos.coords.latitude, lng: pos.coords.longitude };
        setYou(at);
        globe.current?.flyTo(at);
      },
      () => setNote("Location was not shared."),
      { enableHighAccuracy: false, timeout: 10000, maximumAge: 60000 },
    );
  }

  async function run(fn: () => Promise<unknown>) {
    setNote("");
    try {
      await fn();
      await refresh();
    } catch (err) {
      setNote(errText(err));
    }
  }

  function itemsFor(p: MapPlace, d: CompanyMapData): ContextMenuItem[] {
    const has = p.lat != null && p.lng != null;
    const fav = p.layer === "favorite";
    const mayChange = fav && mayManageFavorite(d, p);
    const mayPin = !fav && canPin(d.caps, p.layer as "office" | "job" | "prospect");
    return [
      { id: "show", label: "Show on map", hidden: !has, onSelect: () => show(p) },
      {
        id: "directions",
        label: "Directions",
        hidden: !has,
        onSelect: () => {
          window.location.href = directionsHref({ lat: p.lat!, lng: p.lng! }, p.name, navigator.userAgent);
        },
      },
      { id: "rate", label: d.caps.rate ? "Rate & comments…" : "Comments…", hidden: !fav, onSelect: () => setDialog({ kind: "rate", place: p }) },
      { id: "edit", label: "Edit…", hidden: !mayChange, onSelect: () => setDialog({ kind: "favorite", place: p, at: { lat: p.lat!, lng: p.lng! } }) },
      {
        id: "address",
        label: "Type worksite address…",
        hidden: !(p.layer === "job" && mayPin && d.geocoder === "on"),
        onSelect: () => setDialog({ kind: "job-address", place: p }),
      },
      {
        id: "place",
        label: has ? "Move pin (drag it)" : "Place pin on map",
        hidden: !(mayPin || mayChange),
        onSelect: () => {
          if (has) {
            show(p);
            setNote("Drag the selected pin to correct it.");
          } else {
            setPlacing(p);
            setNote(`Click the map where ${p.name} is.`);
          }
        },
      },
      {
        id: "clear",
        label: "Clear hand-placed pin",
        hidden: !(mayPin && p.pinSource === "manual"),
        onSelect: () => void run(() => clearCompanyMapPin({ data: { kind: p.layer as "office" | "job" | "prospect", ref: p.ref } })),
      },
      {
        id: "delete",
        label: "Delete…",
        hidden: !mayChange,
        onSelect: () => {
          if (!window.confirm(`Delete ${p.name} and its ratings?`)) return;
          void run(() => removeCompanyMapFavorite({ data: { id: p.ref } }));
        },
      },
    ];
  }

  function mapMenu(point: MenuPoint, at: LatLng) {
    if (!data) return;
    const sel = data.places.find((p) => placeKey(p) === selected);
    const items: ContextMenuItem[] = [
      {
        id: "add",
        label: "Add favorite here…",
        hidden: !data.caps.addFavorite,
        onSelect: () => setDialog({ kind: "favorite", place: null, at }),
      },
      {
        id: "move",
        label: sel ? `Put ${sel.name} here` : "Put pin here",
        hidden:
          !sel ||
          !(sel.layer === "favorite"
            ? mayManageFavorite(data, sel)
            : canPin(data.caps, sel.layer as "office" | "job" | "prospect")),
        onSelect: () => sel && void pinTo(sel, at),
      },
    ];
    if (items.every((i) => i.hidden)) return;
    setMenu({ point, items });
  }

  async function pinTo(p: MapPlace, at: LatLng) {
    setPlacing(null);
    if (p.layer === "favorite") await run(() => moveCompanyMapFavorite({ data: { id: p.ref, lat: at.lat, lng: at.lng } }));
    else await run(() => setCompanyMapPin({ data: { kind: p.layer as "office" | "job" | "prospect", ref: p.ref, lat: at.lat, lng: at.lng } }));
  }

  const geoNote =
    data?.geocoder === "public_host"
      ? "The address lookup points at a public service and is turned off. Place pins by hand."
      : data?.geocoder === "bad_url"
        ? "The address lookup setting is not a valid address. Place pins by hand."
        : data?.geocoder === "off"
          ? "Address lookup is not set up. Right-click the map or use a row menu to place pins."
          : "";

  return (
    <div data-testid="company-map-desk" className={cn("flex min-h-0 flex-1 flex-col overflow-hidden", PHONE_TAPS)}>
      <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2">
        <h1 className="font-display text-xl font-semibold tracking-tight sm:text-2xl">Company Map</h1>
        <div className="flex flex-wrap items-center gap-1" role="group" aria-label="Layers" data-help="company-map-layers">
          {MAP_LAYERS.filter((l) => (l !== "job" || data?.caps.seeJobs) && (l !== "prospect" || data?.caps.seeProspects)).map((l) => (
            <label
              key={l}
              className={cn(
                "flex h-9 cursor-pointer items-center gap-1.5 rounded-sm border px-2 text-sm",
                shown.has(l) ? "border-border-strong text-fg" : "border-border text-muted line-through",
              )}
              data-testid={`cmap-layer-${l}`}
            >
              <input
                type="checkbox"
                className="size-4"
                checked={shown.has(l)}
                onChange={(e) => {
                  const next = new Set(shown);
                  if (e.target.checked) next.add(l);
                  else next.delete(l);
                  setShown(next);
                }}
              />
              <PlaceShape place={{ layer: l, category: "other" }} size={11} />
              {LAYER_LABEL[l]} <span className="text-xs text-muted">{counts[l]}</span>
            </label>
          ))}
          {canViewDevices ? (
            <label
              className={cn(
                "flex h-9 cursor-pointer items-center gap-1.5 rounded-sm border px-2 text-sm",
                showDevices ? "border-border-strong text-fg" : "border-border text-muted line-through",
              )}
              data-testid="cmap-layer-devices"
            >
              <input type="checkbox" className="size-4" checked={showDevices} onChange={(e) => setShowDevices(e.target.checked)} />
              <DeviceShape size={11} />
              Live Devices <span className="text-xs text-muted">{devices.length}</span>
            </label>
          ) : null}
          {shown.has("favorite")
            ? FAVORITE_VISIBILITIES.map((v) => (
                <label
                  key={v}
                  className={cn(
                    "flex h-9 cursor-pointer items-center gap-1.5 rounded-sm border px-2 text-xs",
                    favShown[v] ? "border-border-strong text-fg" : "border-border text-muted line-through",
                  )}
                  title={v === "personal" ? "Favorites only you and the people they are shared with can see" : "Favorites everyone in the company can see"}
                  data-testid={`cmap-fav-${v}`}
                >
                  <input
                    type="checkbox"
                    className="size-4"
                    checked={favShown[v]}
                    onChange={(e) => setFavShown({ ...favShown, [v]: e.target.checked })}
                  />
                  {VISIBILITY_LABEL[v]} <span className="text-muted">{favCounts[v]}</span>
                </label>
              ))
            : null}
        </div>
        <div className="flex flex-wrap items-center gap-1">
          <Button type="button" size="sm" variant="secondary" onClick={nearMe} data-testid="cmap-near-me" title="Uses this device's location once. Not saved.">
            <LocateFixed size={16} aria-hidden /> Near me
          </Button>
          {data?.caps.locateAll ? (
            <Button
              type="button"
              size="sm"
              variant="secondary"
              data-testid="cmap-locate-all"
              title="Looks up every office on this shop that has no pin. One address at a time."
              onClick={() =>
                void run(async () => {
                  const result = await locateAllCompanyOffices();
                  setNote(
                    result.manual
                      ? "Address lookup is not available. Place the remaining pins by hand."
                      : `Located ${result.found} of ${result.looked} offices.`,
                  );
                  if (result.looked > 0 && !result.manual) refresh();
                })
              }
            >
              <MapPin size={16} aria-hidden /> Locate all
            </Button>
          ) : null}
          {data?.caps.addFavorite ? (
            <Button
              type="button"
              size="sm"
              variant="secondary"
              data-testid="cmap-add-favorite"
              onClick={() => setDialog({ kind: "favorite", place: null, at: globe.current?.center() ?? { lat: 0, lng: 0 } })}
            >
              <Plus size={16} aria-hidden /> Favorite
            </Button>
          ) : null}
          <label htmlFor="cmap-fly-zoom" className="flex h-9 w-fit items-center gap-1.5 text-sm text-fg">
            Zoom
            <Select
              id="cmap-fly-zoom"
              data-testid="cmap-fly-zoom"
              data-help="company-map-zoom"
              className="h-9 w-fit min-w-[10.5rem] px-2 text-sm"
              value={flyStop}
              onChange={(e) => chooseZoom(e.target.value)}
            >
              {COMPANY_MAP_FLY_ZOOM_STOPS.map((stop) => (
                <option key={stop} value={stop}>
                  {COMPANY_MAP_FLY_ZOOM[stop].label}
                </option>
              ))}
            </Select>
          </label>
          {webgl2 ? (
            <div className="flex items-center gap-1" role="group" aria-label="Map view">
              <Button
                type="button"
                size="sm"
                variant="secondary"
                aria-pressed={view === "globe"}
                data-testid="cmap-view-globe"
                className={view === "globe" ? "font-semibold underline" : undefined}
                onClick={() => setPref("auto")}
              >
                3D globe
              </Button>
              <Button
                type="button"
                size="sm"
                variant="secondary"
                aria-pressed={view === "flat"}
                data-testid="cmap-view-flat"
                className={view === "flat" ? "font-semibold underline" : undefined}
                onClick={() => setPref("flat")}
              >
                2D map
              </Button>
            </div>
          ) : null}
        </div>
      </div>
      {note || geoNote || placing ? (
        <p className="mt-1 shrink-0 text-xs text-muted" role="status">
          {note || (placing ? `Click the map where ${placing.name} is. Esc cancels.` : geoNote)}
          {placing ? (
            <button type="button" className="ml-2 underline" onClick={() => setPlacing(null)}>
              Cancel
            </button>
          ) : null}
        </p>
      ) : null}
      {desk.isLoading ? <p className="mt-3 text-sm text-muted">Loading the map…</p> : null}
      {desk.error ? <p className="mt-3 text-sm text-danger">{errText(desk.error)}</p> : null}
      {data ? (
        <div className="mt-2 flex min-h-0 flex-1 flex-col gap-2 md:flex-row">
          <aside className="order-2 flex min-h-0 flex-1 flex-col md:order-1 md:w-80 md:flex-none md:shrink-0" aria-label="Places">
            <Input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Filter by name, city, or note"
              aria-label="Filter places"
              className="mb-2 h-9 shrink-0"
            />
            <div className="min-h-0 flex-1 overflow-y-auto pr-1" data-testid="cmap-list" data-help="company-map-list">
              <Tree<MapPlace>
                label="Company places"
                roots={roots}
                loose={[]}
                query={q}
                leafId={placeKey}
                leafLabel={(p) => p.name}
                leafText={(p) => `${p.name} ${p.sub} ${p.address} ${p.notes ?? ""}`}
                onActivateLeaf={show}
                onLeafMenu={(point, p) => setMenu({ point, items: itemsFor(p, data) })}
                leafMoreTestId="cmap-row-more"
                empty="No places match."
                renderLeaf={(p) => {
                  const d = distanceOf(p);
                  return (
                    <button
                      type="button"
                      className={cn("flex min-w-0 flex-1 items-center gap-2 text-left", selected === placeKey(p) && "font-semibold underline")}
                      onClick={() => show(p)}
                      data-testid={`cmap-row-${p.layer}`}
                    >
                      <PlaceShape place={p} size={11} />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate">
                          {p.name}
                          {p.isMain ? <span className="ml-1 rounded-sm border border-border-strong px-1 text-[10px] uppercase">Main</span> : null}
                          {personalTag(p) ? (
                            <span className="ml-1 rounded-sm border border-border-strong px-1 text-[10px] uppercase" data-testid="cmap-personal-tag">
                              {personalTag(p)}
                            </span>
                          ) : null}
                        </span>
                        <span className="block truncate text-xs text-muted">
                          {p.layer === "favorite" && p.rating ? (
                            <>
                              <Stars value={p.rating.average} size="sm" /> <span>{ratingText(p.rating)}</span> · {p.sub}
                            </>
                          ) : (
                            p.sub
                          )}
                          {p.missing ? ` · ${MISSING_TEXT[p.missing]}` : ""}
                        </span>
                      </span>
                      {d != null ? <span className="shrink-0 text-xs text-muted">{distanceText(d)}</span> : null}
                      {p.lat != null && p.lng != null ? (
                        <a
                          className="shrink-0 rounded-sm p-1 text-muted hover:bg-raised hover:text-fg"
                          href={directionsHref({ lat: p.lat, lng: p.lng }, p.name, typeof navigator === "undefined" ? "" : navigator.userAgent)}
                          onClick={(e) => e.stopPropagation()}
                          aria-label={`Directions to ${p.name}`}
                          title="Directions in this device's maps app"
                        >
                          <Navigation size={14} aria-hidden />
                        </a>
                      ) : null}
                    </button>
                  );
                }}
              />
            </div>
            {canViewDevices && showDevices ? (
              <div className="mt-2 max-h-48 shrink-0 overflow-y-auto border-t border-border pt-2" data-testid="cmap-devices" aria-label="Live Devices">
                <p className="mb-1 flex items-center gap-2 text-sm font-semibold">
                  <DeviceShape size={11} /> Live Devices
                </p>
                {devicesNote ? <p className="text-xs text-muted" role="status">{devicesNote}</p> : null}
                {!devicesNote && tracked.isLoading ? <p className="text-xs text-muted">Loading live devices…</p> : null}
                {!devicesNote && !tracked.isLoading && devices.length === 0 ? <p className="text-xs text-muted">No live devices.</p> : null}
                <ul className="flex flex-col">
                  {devices.map((d) => (
                    <li key={d.id}>
                      <button
                        type="button"
                        className={cn(
                          "flex w-full min-w-0 items-center gap-2 rounded-sm px-1 py-1 text-left hover:bg-raised",
                          selectedDevice === d.id && "font-semibold underline",
                          trackedDeviceStale(d) && "opacity-60",
                        )}
                        onClick={() => showDevice(d)}
                        data-testid="cmap-device-row"
                        disabled={d.lat == null || d.lng == null}
                      >
                        <DeviceShape size={11} />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate">{d.name}</span>
                          <span className="block truncate text-xs text-muted">{trackedDeviceDetail(d)}</span>
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </aside>
          <section className="relative order-1 h-[42vh] shrink-0 overflow-hidden rounded-md border border-border md:order-2 md:h-auto md:min-h-0 md:flex-1 md:shrink" aria-label={view === "flat" ? "Map, 2D view" : "Globe"} data-help="company-map-globe">
            {mounted && view === "flat" ? (
              <CompanyMapFlat
                basemap={data.basemap}
                places={visible}
                flyStop={flyStop}
                selected={selected}
                you={you}
                placing={Boolean(placing)}
                handleRef={globe}
                devices={devices}
                selectedDevice={selectedDevice}
                onSelectDevice={setSelectedDevice}
                webglMissing={!webgl2}
                draggable={(p) =>
                  p.layer === "favorite"
                    ? mayManageFavorite(data, p)
                    : canPin(data.caps, p.layer as "office" | "job" | "prospect")
                }
                onSelect={setSelected}
                onMenu={mapMenu}
                onPick={(at) => placing && void pinTo(placing, at)}
                onDragEnd={(p, at) => void pinTo(p, at)}
              />
            ) : null}
            {mounted && view === "globe" ? (
              <Suspense fallback={<p className="p-3 text-sm text-muted">Loading the map…</p>}>
                <CompanyGlobe
                  basemap={data.basemap}
                  places={visible}
                  flyStop={flyStop}
                  selected={selected}
                  you={you}
                  placing={Boolean(placing)}
                  handleRef={globe}
                devices={devices}
                selectedDevice={selectedDevice}
                onSelectDevice={setSelectedDevice}
                  draggable={(p) =>
                    p.layer === "favorite"
                      ? mayManageFavorite(data, p)
                      : canPin(data.caps, p.layer as "office" | "job" | "prospect")
                  }
                  onSelect={setSelected}
                  onMenu={mapMenu}
                  onPick={(at) => placing && void pinTo(placing, at)}
                  onDragEnd={(p, at) => void pinTo(p, at)}
                  onWebglFail={() => setWebgl2(false)}
                />
              </Suspense>
            ) : null}
          </section>
        </div>
      ) : null}
      {menu ? <ContextMenu x={menu.point.clientX} y={menu.point.clientY} items={menu.items} onClose={() => setMenu(null)} testId="cmap-menu" /> : null}
      {dialog?.kind === "favorite" && data ? (
        <FavoriteDialog
          place={dialog.place}
          at={dialog.at}
          geocoderOn={data.geocoder === "on"}
          canRate={data.caps.rate}
          me={data.me}
          onClose={() => setDialog(null)}
          onSaved={() => {
            setDialog(null);
            void refresh();
          }}
        />
      ) : null}
      {dialog?.kind === "rate" && data ? (
        <RateDialog
          place={data.places.find((p) => placeKey(p) === placeKey(dialog.place)) ?? dialog.place}
          me={data.me}
          caps={data.caps}
          onClose={() => setDialog(null)}
          onSaved={() => {
            setDialog(null);
            void refresh();
          }}
          onChanged={() => void refresh()}
        />
      ) : null}
      {dialog?.kind === "job-address" ? (
        <JobAddressDialog
          place={dialog.place}
          onClose={() => setDialog(null)}
          onPlaceByHand={() => {
            setPlacing(dialog.place);
            setDialog(null);
          }}
          onSaved={() => {
            setDialog(null);
            void refresh();
          }}
        />
      ) : null}
    </div>
  );
}

function FavoriteDialog({
  place,
  at,
  geocoderOn,
  canRate,
  me,
  onClose,
  onSaved,
}: {
  place: MapPlace | null;
  at: LatLng;
  geocoderOn: boolean;
  canRate: boolean;
  me: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [name, setName] = useState(place?.name ?? "");
  const [category, setCategory] = useState<FavoriteCategory>(place?.category ?? "restaurant");
  const [address, setAddress] = useState(place?.address ?? "");
  const [notes, setNotes] = useState(place?.notes ?? "");
  const [point, setPoint] = useState<LatLng>(at);
  const [pointFrom, setPointFrom] = useState(place ? "Saved pin" : "Where you pointed on the map");
  const [stars, setStars] = useState<number | null>(place?.rating?.mine ?? null);
  const [comment, setComment] = useState(place?.ratings?.find((r) => r.stars === place?.rating?.mine)?.comment ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // Only the person who added a favorite chooses who sees it. A new favorite is theirs.
  const ownsSharing = !place || place.createdBy === me;
  const [visibility, setVisibility] = useState<FavoriteVisibility>(place?.visibility ?? "company");
  const [sharedWith, setSharedWith] = useState<string[]>(place?.sharedWith ?? []);
  const shareUsers = useQuery({
    queryKey: ["company-map-share-users"],
    queryFn: () => getCompanyMapShareUsers(),
    enabled: ownsSharing,
    staleTime: 60_000,
  });

  async function find() {
    setError("");
    setBusy(true);
    try {
      const r = await findCompanyMapAddress({ data: { address } });
      if (r.status === "found") {
        setPoint(r.point);
        setPointFrom("Found from the address");
      } else setError(r.status === "not_found" ? "No match. The pin stays where you pointed." : "Lookup is not available. The pin stays where you pointed.");
    } catch (err) {
      setError(errText(err));
    } finally {
      setBusy(false);
    }
  }

  async function save() {
    setError("");
    setBusy(true);
    try {
      const r = await saveCompanyMapFavorite({
        data: {
          id: place?.ref,
          name,
          category,
          address,
          notes,
          lat: point.lat,
          lng: point.lng,
          stars: canRate ? stars : null,
          comment,
          ...(ownsSharing ? { visibility, sharedWith: visibility === "personal" ? sharedWith : [] } : {}),
        },
      });
      if (r.ok) onSaved();
      else setError(r.error);
    } catch (err) {
      setError(errText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog label={place ? "Edit favorite" : "Add favorite"} onClose={onClose}>
      <div className="flex flex-col gap-3 p-4" data-testid="cmap-favorite-dialog">
        <h2 className="font-display text-lg font-semibold">{place ? "Edit favorite" : "Add favorite"}</h2>
        <div className="flex flex-wrap gap-3">
          <div>
            <Label htmlFor="cmap-fav-name">Name</Label>
            <Input id="cmap-fav-name" className="w-56" value={name} maxLength={120} onChange={(e) => setName(e.target.value)} autoFocus />
          </div>
          <div>
            <Label htmlFor="cmap-fav-cat">Category</Label>
            <Select id="cmap-fav-cat" className="w-fit" value={category} onChange={(e) => setCategory(e.target.value as FavoriteCategory)}>
              {FAVORITE_CATEGORIES.map((c) => (
                <option key={c} value={c}>
                  {CATEGORY_LABEL[c]}
                </option>
              ))}
            </Select>
          </div>
        </div>
        <div>
          <Label htmlFor="cmap-fav-addr">Address (optional)</Label>
          <div className="flex gap-2">
            <Input id="cmap-fav-addr" className="w-64" value={address} maxLength={300} onChange={(e) => setAddress(e.target.value)} />
            {geocoderOn ? (
              <Button type="button" size="sm" variant="secondary" disabled={busy || address.trim().length < 3} onClick={() => void find()}>
                Find
              </Button>
            ) : null}
          </div>
          <p className="mt-1 text-xs text-muted">
            Pin: {point.lat.toFixed(5)}, {point.lng.toFixed(5)} · {pointFrom}. Drag it on the map later to correct it.
          </p>
        </div>
        <div>
          <Label htmlFor="cmap-fav-notes">{visibility === "personal" ? "Notes" : "Notes for the company"}</Label>
          <Textarea id="cmap-fav-notes" rows={2} className="w-full" value={notes} maxLength={2000} onChange={(e) => setNotes(e.target.value)} />
        </div>
        {ownsSharing ? (
          <div className="flex flex-wrap items-start gap-3" data-testid="cmap-fav-visibility">
            <div>
              <Label htmlFor="cmap-fav-visibility">Visible to</Label>
              <Select
                id="cmap-fav-visibility"
                className="w-fit"
                value={visibility}
                onChange={(e) => setVisibility(e.target.value as FavoriteVisibility)}
              >
                <option value="company">Company (everyone)</option>
                <option value="personal">Personal (only me and people I share with)</option>
              </Select>
            </div>
            {visibility === "personal" ? (
              <fieldset className="min-w-0" data-testid="cmap-fav-share">
                <legend className="text-sm font-medium">Share with</legend>
                {shareUsers.isLoading ? <p className="text-xs text-muted">Loading people…</p> : null}
                {shareUsers.data && shareUsers.data.length === 0 ? (
                  <p className="text-xs text-muted">No one else in the company has a login yet.</p>
                ) : null}
                <div className="flex max-h-32 flex-col gap-0.5 overflow-y-auto pr-1">
                  {(shareUsers.data ?? []).map((u) => (
                    <label key={u.id} className="flex cursor-pointer items-center gap-1.5 text-sm">
                      <input
                        type="checkbox"
                        className="size-4"
                        checked={sharedWith.includes(u.id)}
                        onChange={(e) =>
                          setSharedWith(e.target.checked ? [...sharedWith, u.id] : sharedWith.filter((id) => id !== u.id))
                        }
                      />
                      <span className="truncate">{u.name || u.email}</span>
                      {u.name && u.email && u.name !== u.email ? <span className="truncate text-xs text-muted">{u.email}</span> : null}
                    </label>
                  ))}
                </div>
                <p className="mt-0.5 text-xs text-muted">Shared people can see, rate, and comment. Only you can change or delete it.</p>
              </fieldset>
            ) : null}
          </div>
        ) : null}
        {canRate ? (
          <div>
            <Label>Your rating</Label>
            <Stars value={stars} onPick={setStars} />
            <Input
              className="mt-1 w-full"
              placeholder="Short comment (optional)"
              value={comment}
              maxLength={RATING_COMMENT_MAX}
              onChange={(e) => setComment(e.target.value)}
              aria-label="Rating comment"
            />
          </div>
        ) : null}
        {error ? <p className="text-sm text-danger" role="alert">{error}</p> : null}
        <div className="flex justify-end gap-2">
          <Button type="button" size="sm" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="button" size="sm" disabled={busy || !name.trim()} onClick={() => void save()} data-testid="cmap-favorite-save">
            {place ? "Save" : "Add"}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}

function RateDialog({
  place,
  me,
  caps,
  onClose,
  onSaved,
  onChanged,
}: {
  place: MapPlace;
  me: string;
  caps: MapCaps;
  onClose: () => void;
  onSaved: () => void;
  onChanged: () => void;
}) {
  const mine = place.ratings?.find((r) => r.userId === me);
  const [tab, setTab] = useState<"ratings" | "comments">("ratings");
  const [stars, setStars] = useState<number | null>(mine?.stars ?? null);
  const [comment, setComment] = useState(mine?.comment ?? "");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const commentCount = place.comments?.length ?? 0;

  async function save(next: number | null) {
    setBusy(true);
    setError("");
    try {
      await rateCompanyMapFavorite({ data: { id: place.ref, stars: next, comment } });
      onSaved();
    } catch (err) {
      setError(errText(err));
    } finally {
      setBusy(false);
    }
  }

  const tabButton = (id: "ratings" | "comments", text: string) => (
    <button
      key={id}
      type="button"
      role="tab"
      id={`cmap-rate-tab-${id}`}
      aria-selected={tab === id}
      aria-controls={`cmap-rate-panel-${id}`}
      data-testid={`cmap-rate-tab-${id}`}
      onClick={() => setTab(id)}
      className={cn("h-10 rounded-sm px-3 text-sm font-medium sm:h-8", tab === id ? "bg-raised text-fg" : "text-muted hover:text-fg")}
    >
      {text}
    </button>
  );

  return (
    <Dialog label={`${caps.rate ? "Rate & comments" : "Comments"}: ${place.name}`} onClose={onClose}>
      <div className="flex flex-col gap-3 p-4" data-testid="cmap-rate-dialog">
        <div>
          <h2 className="font-display text-lg font-semibold">{place.name}</h2>
          <p className="text-xs text-muted">
            {place.sub}
            {place.createdByName ? ` · added by ${place.createdByName}` : ""}
            {personalTag(place) ? ` · ${personalTag(place)}` : ""}
          </p>
        </div>
        <p className="flex items-center gap-2 text-sm">
          <Stars value={place.rating?.average ?? null} /> {place.rating ? ratingText(place.rating) : "No ratings yet"}
        </p>
        {place.notes ? <p className="whitespace-pre-wrap text-sm">{place.notes}</p> : null}
        <div role="tablist" aria-label="Rate and comments" className="flex gap-1">
          {tabButton("ratings", "Ratings")}
          {tabButton("comments", `Comments (${commentCount})`)}
        </div>
        {tab === "comments" ? (
          <div role="tabpanel" id="cmap-rate-panel-comments" aria-labelledby="cmap-rate-tab-comments" className="flex flex-col gap-3">
            <CommentsSection place={place} me={me} caps={caps} onChanged={onChanged} />
            <div className="flex justify-end">
              <Button type="button" size="sm" variant="ghost" onClick={onClose}>
                Close
              </Button>
            </div>
          </div>
        ) : (
          <div role="tabpanel" id="cmap-rate-panel-ratings" aria-labelledby="cmap-rate-tab-ratings" className="flex flex-col gap-3">
            {place.ratings && place.ratings.length ? (
              <ul className="flex flex-col gap-1 text-sm" aria-label="Ratings from the company">
                {place.ratings.map((r) => (
                  <li key={r.userId} className="flex flex-wrap items-baseline gap-x-2">
                    <span className="font-medium">{r.userName || "Someone"}</span>
                    <span aria-label={`${r.stars} of 5`}>
                      <Stars value={r.stars} size="sm" /> {r.stars}/5
                    </span>
                    {r.comment ? <span className="text-muted">{r.comment}</span> : null}
                  </li>
                ))}
              </ul>
            ) : null}
            {caps.rate ? (
              <div>
                <Label>Your rating</Label>
                <Stars value={stars} onPick={setStars} />
                <Input
                  className="mt-1 w-full"
                  placeholder="Short comment (optional)"
                  value={comment}
                  maxLength={RATING_COMMENT_MAX}
                  onChange={(e) => setComment(e.target.value)}
                  aria-label="Rating comment"
                />
              </div>
            ) : null}
            {error ? <p className="text-sm text-danger" role="alert">{error}</p> : null}
            <div className="flex justify-end gap-2">
              {mine && caps.rate ? (
                <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => void save(null)}>
                  Remove my rating
                </Button>
              ) : null}
              <Button type="button" size="sm" variant="ghost" onClick={onClose}>
                {caps.rate ? "Cancel" : "Close"}
              </Button>
              {caps.rate ? (
                <Button type="button" size="sm" disabled={busy || stars == null} onClick={() => void save(stars)} data-testid="cmap-rate-save">
                  Save rating
                </Button>
              ) : null}
            </div>
          </div>
        )}
      </div>
    </Dialog>
  );
}

function JobAddressDialog({
  place,
  onClose,
  onPlaceByHand,
  onSaved,
}: {
  place: MapPlace;
  onClose: () => void;
  onPlaceByHand: () => void;
  onSaved: () => void;
}) {
  const [address, setAddress] = useState(place.address);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function save() {
    setBusy(true);
    setError("");
    try {
      const r = await setCompanyMapJobAddress({ data: { ref: place.ref, address } });
      if (r.ok) onSaved();
      else setError(r.reason === "not_found" ? "No match for that address." : "Lookup is not available.");
    } catch (err) {
      setError(errText(err));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog label="Worksite address" onClose={onClose}>
      <div className="flex flex-col gap-3 p-4">
        <h2 className="font-display text-lg font-semibold">Worksite for {place.name}</h2>
        <div>
          <Label htmlFor="cmap-job-addr">Address</Label>
          <Input id="cmap-job-addr" className="w-72" value={address} maxLength={600} onChange={(e) => setAddress(e.target.value)} autoFocus />
          <p className="mt-1 text-xs text-muted">Kept on the map only. The job record is not changed.</p>
        </div>
        {error ? <p className="text-sm text-danger" role="alert">{error}</p> : null}
        <div className="flex justify-end gap-2">
          <Button type="button" size="sm" variant="ghost" onClick={onPlaceByHand}>
            Place by hand
          </Button>
          <Button type="button" size="sm" disabled={busy || address.trim().length < 3} onClick={() => void save()}>
            Find and pin
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
