import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { shopAccessFor, shopIdFor } from "@/lib/access";
import { logNameFor } from "@/lib/changelog";
import {
  FAVORITE_CATEGORIES,
  COMMENT_MAX,
  RATING_COMMENT_MAX,
  addressKey,
  basemapConfig,
  canChangeComment,

  canManageFavorite,
  canSeeFavorite,
  canComment,
  canPin,
  cleanComment,
  cleanFavorite,
  cleanStars,
  clearGeo,

  commentFavoriteAccess,
  favoriteAccess,
  keepShopShares,
  normalizeSharedWith,
  readShareUsers,
  type ShareUser,
  deleteComment,
  deleteFavorite,
  deleteRating,
  GEOCODE_PAUSE_MS,
  applyOfficeGeocode,
  geocodeOne,
  geocodeQueue,
  geocoderConfig,
  officeAddress,
  officeLocateQueue,
  insertComment,
  insertFavorite,
  mapCaps,
  moveFavorite,
  readFavorites,
  readGeo,
  readJobs,
  readOffices,
  readProspects,
  setThumb,
  updateComment,
  updateFavorite,
  upsertRating,
  validPoint,
  writeGeo,
  type BasemapConfig,
  type GeocodeOutcome,
  type MapCaps,
  type MapKind,
  type MapPlace,
  type MapQuery,
  type Thumb,
} from "@/lib/company-map-core";
import { companyMapDataMiddleware } from "@/lib/module-access";
import { canOpenScreen, screenByNo } from "@/lib/screens";
import { withShopScope } from "@/lib/shop-scope";

type Who = { userId: string; shopId: string; caps: MapCaps; softwareOwner: boolean };

function queryOf(sql: { query: <T>(text: string, params?: unknown[]) => Promise<T[]> }): MapQuery {
  return { query: (text, params) => sql.query(text, params) };
}

/** The caller's shop, and what they may do on the map. Same screen rule as the shell. */
async function whoAmI(userId: string): Promise<Who> {
  const [me, shopId] = await Promise.all([shopAccessFor(userId), shopIdFor(userId)]);
  const opts = {
    isOwner: me.isOwner,
    isDeveloper: me.isDeveloper,
    role: me.role,
    access: me.access,
    grants: me.grants,
    installOps: me.installOps,
  };
  const open = (no: number) => {
    const screen = screenByNo(no);
    return Boolean(screen && canOpenScreen(opts, screen));
  };
  const caps = mapCaps(
    { userId, role: me.role, isOwner: me.isOwner, isDeveloper: me.isDeveloper, isManager: me.isManager, access: me.access },
    { open: open(785), jobsOpen: open(410), crmOpen: open(450) },
  );
  if (!caps.view) throw new Error("The company map is not open for your role.");
  // Software owner seat: shopAccessFor sets isOwner from isOwnerEmail of this user's email.
  return { userId, shopId, caps, softwareOwner: me.isOwner === true };
}

function geocoder() {
  return geocoderConfig(process.env);
}

/** Server-side lookup against the configured self-hosted geocoder. Five seconds, then manual. */
async function lookUp(address: string): Promise<GeocodeOutcome> {
  return geocodeOne(geocoder(), address, async (url) => {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 5000);
    try {
      const res = await fetch(url, {
        signal: ctl.signal,
        headers: { accept: "application/json", "user-agent": "CROK company map (self-hosted)" },
        redirect: "error",
      });
      return { ok: res.ok, status: res.status, json: () => res.json() };
    } finally {
      clearTimeout(timer);
    }
  });
}

export type CompanyMapData = {
  me: string;
  caps: MapCaps & {
    /** Software owner only. Turns on the live tracked devices layer and its polling. */
    canViewTrackedDevices: boolean;
  };
  basemap: BasemapConfig;
  geocoder: "on" | "off" | "bad_url" | "public_host";
  places: MapPlace[];
};

export const getCompanyMap = createServerFn({ method: "GET" })
  .middleware([companyMapDataMiddleware])
  .handler(async ({ context }): Promise<CompanyMapData> => {
    const who = await whoAmI(context.userId);
    const places = await withShopScope(who.shopId, who.userId, async (tx) => {
      const q = queryOf(tx);
      const geo = await readGeo(q, who.shopId);
      const [offices, jobs, prospects, favorites] = await Promise.all([
        readOffices(q, who.shopId, geo),
        who.caps.seeJobs ? readJobs(q, who.shopId, geo) : Promise.resolve([]),
        who.caps.seeProspects ? readProspects(q, who.shopId, geo) : Promise.resolve([]),
        readFavorites(q, who.shopId, who.userId, who.caps),
      ]);
      return [...offices, ...jobs, ...prospects, ...favorites];
    });
    const g = geocoder();
    return {
      me: who.userId,
      caps: { ...who.caps, canViewTrackedDevices: who.softwareOwner },
      basemap: basemapConfig(process.env),
      geocoder: g.ok ? "on" : g.reason === "off" ? "off" : g.reason,
      places,
    };
  });

/**
 * Look up a few records that have an address and no cached point. The
 * addresses go only to the geocoder this install names. Coordinates are
 * cached on the record so the next load does not ask again.
 */
export const locateCompanyMapPlaces = createServerFn({ method: "POST" })
  .middleware([companyMapDataMiddleware])
  .handler(async ({ context }): Promise<{ looked: number; found: number; manual: boolean }> => {
    const who = await whoAmI(context.userId);
    if (!geocoder().ok) return { looked: 0, found: 0, manual: true };
    const queue = await withShopScope(who.shopId, who.userId, async (tx) => {
      const q = queryOf(tx);
      const geo = await readGeo(q, who.shopId);
      const [offices, jobs, prospects] = await Promise.all([
        readOffices(q, who.shopId, geo),
        who.caps.seeJobs ? readJobs(q, who.shopId, geo) : Promise.resolve([]),
        who.caps.seeProspects ? readProspects(q, who.shopId, geo) : Promise.resolve([]),
      ]);
      return geocodeQueue([...offices, ...jobs, ...prospects]);
    });
    let found = 0;
    let manual = false;
    for (const place of queue) {
      const answer = await lookUp(place.address);
      if (answer.status === "manual") {
        manual = true;
        break;
      }
      if (answer.status === "found") found += 1;
      await withShopScope(who.shopId, who.userId, (tx) =>
        writeGeo(queryOf(tx), who.shopId, who.userId, {
          kind: place.layer as MapKind,
          ref: place.ref,
          address: place.address,
          source: "geocoder",
          point: answer.status === "found" ? answer.point : null,
        }),
      );
    }
    return { looked: queue.length, found, manual };
  });

function pause(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Look up every office on this shop that has no pin. Owner or admin.
 * One address at a time, with a pause, for the self-hosted geocoder.
 * A not-found answer is tried again here. The lazy map load still skips it.
 */
export const locateAllCompanyOffices = createServerFn({ method: "POST" })
  .middleware([companyMapDataMiddleware])
  .handler(async ({ context }): Promise<{ looked: number; found: number; manual: boolean }> => {
    const who = await whoAmI(context.userId);
    if (!who.caps.locateAll) throw new Error("Only an owner or admin can locate every office.");
    if (!geocoder().ok) return { looked: 0, found: 0, manual: true };
    const queue = await withShopScope(who.shopId, who.userId, async (tx) => {
      const q = queryOf(tx);
      const geo = await readGeo(q, who.shopId);
      return officeLocateQueue(await readOffices(q, who.shopId, geo));
    });
    let found = 0;
    let manual = false;
    for (let i = 0; i < queue.length; i += 1) {
      const place = queue[i]!;
      if (i > 0) await pause(GEOCODE_PAUSE_MS);
      const answer = await lookUp(place.address);
      if (answer.status === "manual") {
        manual = true;
        break;
      }
      if (answer.status === "found") found += 1;
      await withShopScope(who.shopId, who.userId, (tx) =>
        writeGeo(queryOf(tx), who.shopId, who.userId, {
          kind: "office",
          ref: place.ref,
          address: place.address,
          source: "geocoder",
          point: answer.status === "found" ? answer.point : null,
        }),
      );
    }
    return { looked: queue.length, found, manual };
  });

/** Geocode one office after it is saved. A geocoder miss does not undo the save. */
export async function syncOfficePin(
  shopId: string,
  userId: string,
  officeId: number,
  previousAddress: string,
  nextAddress: string,
): Promise<void> {
  await withShopScope(shopId, userId, async (tx) => {
    const q = queryOf(tx);
    const geo = await readGeo(q, shopId);
    const cached = geo.get(`office:${officeId}`);
    await applyOfficeGeocode({
      previousAddress,
      nextAddress,
      cached: cached
        ? { lat: cached.lat, lng: cached.lng, address: cached.address, source: cached.source, status: cached.status }
        : null,
      lookup: (address) => lookUp(address),
      clear: () => clearGeo(q, shopId, "office", String(officeId)),
      write: (address, point) =>
        writeGeo(q, shopId, userId, { kind: "office", ref: String(officeId), address, source: "geocoder", point }),
    });
  });
}

export { officeAddress };

const kindSchema = z.enum(["office", "job", "prospect"]);
const refSchema = z.string().trim().min(1).max(80).regex(/^[A-Za-z0-9-]+$/);

/** Place or drag a pin by hand. A hand-placed pin is kept until someone clears it. */
export const setCompanyMapPin = createServerFn({ method: "POST" })
  .middleware([companyMapDataMiddleware])
  .validator((input: unknown) =>
    z.object({ kind: kindSchema, ref: refSchema, lat: z.number(), lng: z.number(), address: z.string().max(600).optional() }).parse(input),
  )
  .handler(async ({ context, data }): Promise<{ ok: true }> => {
    const who = await whoAmI(context.userId);
    if (!canPin(who.caps, data.kind)) throw new Error("Your role cannot move this pin.");
    const point = validPoint(data.lat, data.lng);
    if (!point) throw new Error("That point is off the map.");
    await withShopScope(who.shopId, who.userId, async (tx) => {
      const q = queryOf(tx);
      const geo = await readGeo(q, who.shopId);
      const prior = geo.get(`${data.kind}:${data.ref}`);
      const address = data.kind === "job" && data.address != null ? data.address.trim() : (prior?.address ?? "");
      await writeGeo(q, who.shopId, who.userId, { kind: data.kind, ref: data.ref, address, source: "manual", point });
    });
    return { ok: true };
  });

/** Clear a pin. The geocoder may look the address up again. */
export const clearCompanyMapPin = createServerFn({ method: "POST" })
  .middleware([companyMapDataMiddleware])
  .validator((input: unknown) => z.object({ kind: kindSchema, ref: refSchema }).parse(input))
  .handler(async ({ context, data }): Promise<{ ok: true }> => {
    const who = await whoAmI(context.userId);
    if (!canPin(who.caps, data.kind)) throw new Error("Your role cannot move this pin.");
    await withShopScope(who.shopId, who.userId, (tx) => clearGeo(queryOf(tx), who.shopId, data.kind, data.ref));
    return { ok: true };
  });

/**
 * A worksite address typed on the map, for a job whose customer record has
 * none. Looked up once; if the geocoder is off or finds nothing, the person
 * places the pin by hand.
 */
export const setCompanyMapJobAddress = createServerFn({ method: "POST" })
  .middleware([companyMapDataMiddleware])
  .validator((input: unknown) => z.object({ ref: refSchema, address: z.string().trim().min(3).max(600) }).parse(input))
  .handler(async ({ context, data }): Promise<{ ok: boolean; reason?: string }> => {
    const who = await whoAmI(context.userId);
    if (!canPin(who.caps, "job")) throw new Error("Your role cannot move this pin.");
    const answer = await lookUp(data.address);
    if (answer.status !== "found") return { ok: false, reason: answer.status === "not_found" ? "not_found" : "manual" };
    await withShopScope(who.shopId, who.userId, (tx) =>
      writeGeo(queryOf(tx), who.shopId, who.userId, {
        kind: "job",
        ref: data.ref,
        address: data.address,
        source: "manual",
        point: answer.point,
      }),
    );
    return { ok: true };
  });

/** "Find" in the favorite dialog. Returns a point; nothing is saved. */
export const findCompanyMapAddress = createServerFn({ method: "POST" })
  .middleware([companyMapDataMiddleware])
  .validator((input: unknown) => z.object({ address: z.string().trim().min(3).max(600) }).parse(input))
  .handler(async ({ context, data }): Promise<GeocodeOutcome> => {
    const who = await whoAmI(context.userId);
    if (!who.caps.addFavorite && !who.caps.moderate) throw new Error("Your role cannot add places.");
    if (!addressKey(data.address)) return { status: "manual", reason: "no_address" };
    return lookUp(data.address);
  });

const favoriteSchema = z.object({
  id: z.string().uuid().optional(),
  name: z.string().max(200),
  category: z.enum(FAVORITE_CATEGORIES),
  address: z.string().max(400).default(""),
  notes: z.string().max(2400).default(""),
  lat: z.number(),
  lng: z.number(),
  stars: z.number().int().min(1).max(5).nullable().optional(),
  comment: z.string().max(RATING_COMMENT_MAX).optional(),
  visibility: z.enum(["company", "personal"]).optional(),
  sharedWith: z.array(z.string().max(200)).max(200).optional(),
});

/** People in this shop with their own login, for the Share with picker. */
export const getCompanyMapShareUsers = createServerFn({ method: "GET" })
  .middleware([companyMapDataMiddleware])
  .handler(async ({ context }): Promise<ShareUser[]> => {
    const who = await whoAmI(context.userId);
    if (!who.caps.addFavorite) return [];
    return withShopScope(who.shopId, who.userId, (tx) => readShareUsers(queryOf(tx), who.shopId, who.userId));
  });

export const saveCompanyMapFavorite = createServerFn({ method: "POST" })
  .middleware([companyMapDataMiddleware])
  .validator((input: unknown) => favoriteSchema.parse(input))
  .handler(async ({ context, data }): Promise<{ ok: true; id: string } | { ok: false; error: string }> => {
    const who = await whoAmI(context.userId);
    const clean = cleanFavorite(data);
    if (!clean.ok) return clean;
    const userName = (await logNameFor(who.userId).catch(() => "")) || "";
    return withShopScope(who.shopId, who.userId, async (tx) => {
      const q = queryOf(tx);
      let id = data.id ?? "";
      const wantsSharing = data.visibility != null || data.sharedWith != null;
      // Only ids of people in this shop with their own login may go on a share list.
      const sharesFor = async (creator: string) => {
        const wanted = normalizeSharedWith(clean.value.sharedWith, creator);
        if (!wanted.length) return [];
        return keepShopShares(wanted, await readShareUsers(q, who.shopId, creator));
      };
      if (id) {
        const access = await favoriteAccess(q, who.shopId, id);
        // A favorite this person cannot see reads as gone, so an id cannot be probed.
        if (access == null || !canSeeFavorite(who.userId, access)) return { ok: false as const, error: "That place is gone." };
        if (!canManageFavorite(who.caps, who.userId, access)) {
          return {
            ok: false as const,
            error:
              access.visibility === "personal"
                ? "Only the person who added it can change it."
                : "Only the person who added it, or a moderator, can change it.",
          };
        }
        const creator = access.createdBy === who.userId;
        if (wantsSharing && !creator) return { ok: false as const, error: "Only the person who added it can change who sees it." };
        // A share list sent without a visibility keeps the favorite's current visibility.
        const nextVisibility = data.visibility ?? access.visibility;
        const sharing = creator && wantsSharing
          ? {
              visibility: nextVisibility,
              sharedWith: nextVisibility === "personal" ? await sharesFor(access.createdBy) : [],
            }
          : undefined;
        await updateFavorite(q, who.shopId, who.userId, id, clean.value, sharing);
      } else {
        if (!who.caps.addFavorite) return { ok: false as const, error: "Your role cannot add places." };
        const value = { ...clean.value, sharedWith: await sharesFor(who.userId) };
        id = await insertFavorite(q, who.shopId, { userId: who.userId, userName }, value);
      }
      const stars = cleanStars(data.stars);
      if (stars != null && who.caps.rate) {
        await upsertRating(q, who.shopId, { userId: who.userId, userName }, id, stars, data.comment ?? "");
      }
      return { ok: true as const, id };
    });
  });

export const moveCompanyMapFavorite = createServerFn({ method: "POST" })
  .middleware([companyMapDataMiddleware])
  .validator((input: unknown) => z.object({ id: z.string().uuid(), lat: z.number(), lng: z.number() }).parse(input))
  .handler(async ({ context, data }): Promise<{ ok: boolean }> => {
    const who = await whoAmI(context.userId);
    const point = validPoint(data.lat, data.lng);
    if (!point) throw new Error("That point is off the map.");
    return withShopScope(who.shopId, who.userId, async (tx) => {
      const q = queryOf(tx);
      const access = await favoriteAccess(q, who.shopId, data.id);
      if (access == null || !canManageFavorite(who.caps, who.userId, access)) return { ok: false };
      return { ok: await moveFavorite(q, who.shopId, who.userId, data.id, point) };
    });
  });

export const removeCompanyMapFavorite = createServerFn({ method: "POST" })
  .middleware([companyMapDataMiddleware])
  .validator((input: unknown) => z.object({ id: z.string().uuid() }).parse(input))
  .handler(async ({ context, data }): Promise<{ ok: boolean }> => {
    const who = await whoAmI(context.userId);
    return withShopScope(who.shopId, who.userId, async (tx) => {
      const q = queryOf(tx);
      const access = await favoriteAccess(q, who.shopId, data.id);
      if (access == null || !canManageFavorite(who.caps, who.userId, access)) return { ok: false };
      return { ok: await deleteFavorite(q, who.shopId, data.id) };
    });
  });

/** Your own rating on a favorite. Null stars removes it. */
export const rateCompanyMapFavorite = createServerFn({ method: "POST" })
  .middleware([companyMapDataMiddleware])
  .validator((input: unknown) =>
    z.object({
      id: z.string().uuid(),
      stars: z.number().int().min(1).max(5).nullable(),
      comment: z.string().max(RATING_COMMENT_MAX).default(""),
    }).parse(input),
  )
  .handler(async ({ context, data }): Promise<{ ok: boolean }> => {
    const who = await whoAmI(context.userId);
    if (!who.caps.rate) throw new Error("Your role cannot rate places.");
    const userName = (await logNameFor(who.userId).catch(() => "")) || "";
    const ok = await withShopScope(who.shopId, who.userId, async (tx) => {
      const q = queryOf(tx);
      const access = await favoriteAccess(q, who.shopId, data.id);
      if (access == null || !canSeeFavorite(who.userId, access)) return false;
      if (data.stars == null) await deleteRating(q, who.shopId, who.userId, data.id);
      else await upsertRating(q, who.shopId, { userId: who.userId, userName }, data.id, data.stars, data.comment);
      return true;
    });
    return { ok };
  });

/** A comment on a favorite. Anyone who may rate may comment. */
export const addCompanyMapComment = createServerFn({ method: "POST" })
  .middleware([companyMapDataMiddleware])
  .validator((input: unknown) => z.object({ favoriteId: z.string().uuid(), body: z.string().max(COMMENT_MAX * 2) }).parse(input))
  .handler(async ({ context, data }): Promise<{ ok: true; id: string } | { ok: false; error: string }> => {
    const who = await whoAmI(context.userId);
    if (!canComment(who.caps)) return { ok: false, error: "Your role cannot comment." };
    const body = cleanComment(data.body);
    if (!body) return { ok: false, error: `Write 1 to ${COMMENT_MAX} characters.` };
    const userName = (await logNameFor(who.userId).catch(() => "")) || "";
    return withShopScope(who.shopId, who.userId, async (tx) => {
      const q = queryOf(tx);
      const access = await favoriteAccess(q, who.shopId, data.favoriteId);
      if (access == null || !canSeeFavorite(who.userId, access)) return { ok: false as const, error: "That place is gone." };
      const id = await insertComment(q, who.shopId, { userId: who.userId, userName }, data.favoriteId, body);
      return id ? { ok: true as const, id } : { ok: false as const, error: "That place is gone." };
    });
  });

/** Change a comment's text: its author, or a moderator. */
export const editCompanyMapComment = createServerFn({ method: "POST" })
  .middleware([companyMapDataMiddleware])
  .validator((input: unknown) => z.object({ id: z.string().uuid(), body: z.string().max(COMMENT_MAX * 2) }).parse(input))
  .handler(async ({ context, data }): Promise<{ ok: true } | { ok: false; error: string }> => {
    const who = await whoAmI(context.userId);
    const body = cleanComment(data.body);
    if (!body) return { ok: false, error: `Write 1 to ${COMMENT_MAX} characters.` };
    return withShopScope(who.shopId, who.userId, async (tx) => {
      const q = queryOf(tx);
      const found = await commentFavoriteAccess(q, who.shopId, data.id);
      if (found == null || !canSeeFavorite(who.userId, found)) return { ok: false as const, error: "That comment is gone." };
      const author = found.author;
      if (!canChangeComment(who.caps, who.userId, author)) return { ok: false as const, error: "Only the author, or a moderator, can change it." };
      await updateComment(q, who.shopId, data.id, body);
      return { ok: true as const };
    });
  });

/** Remove a comment and its thumbs: its author, or a moderator. */
export const removeCompanyMapComment = createServerFn({ method: "POST" })
  .middleware([companyMapDataMiddleware])
  .validator((input: unknown) => z.object({ id: z.string().uuid() }).parse(input))
  .handler(async ({ context, data }): Promise<{ ok: boolean }> => {
    const who = await whoAmI(context.userId);
    return withShopScope(who.shopId, who.userId, async (tx) => {
      const q = queryOf(tx);
      const found = await commentFavoriteAccess(q, who.shopId, data.id);
      if (found == null || !canSeeFavorite(who.userId, found) || !canChangeComment(who.caps, who.userId, found.author)) return { ok: false };
      return { ok: await deleteComment(q, who.shopId, data.id) };
    });
  });

/** Your thumb on a comment: 1 up, -1 down, 0 clears it. */
export const thumbCompanyMapComment = createServerFn({ method: "POST" })
  .middleware([companyMapDataMiddleware])
  .validator((input: unknown) =>
    z.object({ id: z.string().uuid(), vote: z.union([z.literal(1), z.literal(-1), z.literal(0)]) }).parse(input),
  )
  .handler(async ({ context, data }): Promise<{ ok: boolean }> => {
    const who = await whoAmI(context.userId);
    if (!canComment(who.caps)) throw new Error("Your role cannot give a thumb.");
    return withShopScope(who.shopId, who.userId, async (tx) => {
      const q = queryOf(tx);
      const found = await commentFavoriteAccess(q, who.shopId, data.id);
      if (found == null || !canSeeFavorite(who.userId, found)) return { ok: false };
      return { ok: await setThumb(q, who.shopId, who.userId, data.id, data.vote as Thumb) };
    });
  });

/**
 * Live tracked devices from the tracking server. Software owner only: anyone else gets
 * { enabled: false, devices: [] } and the tracking server is never contacted.
 */
export const getCompanyMapTrackedDevices = createServerFn({ method: "GET" })
  .middleware([companyMapDataMiddleware])
  .handler(async ({ context }): Promise<import("@/lib/company-map-traccar").TrackedDevicesResult> => {
    const who = await whoAmI(context.userId);
    const { TRACKED_NOT_ALLOWED } = await import("@/lib/company-map-traccar");
    if (!who.softwareOwner) return { ...TRACKED_NOT_ALLOWED, devices: [] };
    const { loadTrackedDevices } = await import("@/lib/company-map-traccar.server");
    return loadTrackedDevices();
  });
