/**
 * Company map: who may do what, rating math, the geocoder fallback, the
 * basemap settings, and forced row security on the three new tables.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import {
  addressKey,
  basemapConfig,
  canChangeComment,
  canChangeFavorite,
  canComment,
  canPin,
  cleanComment,
  cleanFavorite,
  cleanStars,
  COMMENT_MAX,
  commentAuthor,
  commentEdited,
  deleteComment,
  deleteFavorite,
  deleteRating,
  directionsHref,
  distanceKm,
  GEOCODE_PAUSE_MS,
  applyOfficeGeocode,
  geocodeOne,
  geocodeQueue,
  geocoderConfig,
  officeLocateQueue,
  glyphFile,
  insertComment,
  insertFavorite,
  mapCaps,
  nextThumb,
  needsGeocode,
  parseGeocodeAnswer,
  parseRange,
  ratingText,
  readFavorites,
  readGeo,
  readJobs,
  readOffices,
  readProspects,
  setThumb,
  summarizeRatings,
  thumbText,
  updateComment,
  upsertRating,
  writeGeo,
  type MapActor,
  type MapQuery,
} from "./company-map-core.ts";
import { canOpenScreen, screenByNo } from "./screens.ts";
import { moduleForApiPath, moduleIdForHold } from "./dependencies/gate.ts";

const root = new URL("../..", import.meta.url);
const read = (rel: string) => readFileSync(new URL(rel, root), "utf8");

const open = { open: true, jobsOpen: true, crmOpen: true };
function actor(over: Partial<MapActor> = {}): MapActor {
  return { userId: "u1", role: "estimator", isOwner: false, isDeveloper: false, isManager: false, access: {}, ...over };
}

describe("company map permissions", () => {
  it("closed screen means nothing at all", () => {
    const caps = mapCaps(actor({ isOwner: true }), { open: false, jobsOpen: true, crmOpen: true });
    assert.equal(caps.view, false);
    assert.equal(caps.addFavorite, false);
    assert.equal(caps.seeJobs, false);
  });

  it("viewer looks only", () => {
    const caps = mapCaps(actor({ role: "viewer", access: { job: "view" } }), open);
    assert.equal(caps.view, true);
    assert.equal(caps.addFavorite, false);
    assert.equal(caps.rate, false);
    assert.equal(caps.moderate, false);
    assert.equal(caps.pinJobs, false);
  });

  it("staff add and rate; edit only their own", () => {
    const caps = mapCaps(actor(), open);
    assert.equal(caps.addFavorite, true);
    assert.equal(caps.rate, true);
    assert.equal(caps.moderate, false);
    assert.equal(canChangeFavorite(caps, "u1", "u1"), true);
    assert.equal(canChangeFavorite(caps, "u1", "u2"), false);
    assert.equal(canChangeFavorite(caps, "", ""), false);
  });

  it("owner, admin, manager, developer moderate", () => {
    for (const a of [actor({ isOwner: true }), actor({ role: "Admin" }), actor({ isManager: true }), actor({ isDeveloper: true })]) {
      const caps = mapCaps(a, open);
      assert.equal(caps.moderate, true, a.role);
      assert.equal(canChangeFavorite(caps, "u1", "someone-else"), true);
    }
  });

  it("worksites and prospects follow the Jobs and CRM screens", () => {
    const caps = mapCaps(actor({ access: { job: "admin", crm: "admin" } }), { open: true, jobsOpen: false, crmOpen: false });
    assert.equal(caps.seeJobs, false);
    assert.equal(caps.seeProspects, false);
    assert.equal(caps.pinJobs, false);
    assert.equal(caps.pinProspects, false);
  });

  it("pins need edit on the owning module", () => {
    const view = mapCaps(actor({ access: { job: "view", crm: "view" } }), open);
    assert.equal(canPin(view, "job"), false);
    assert.equal(canPin(view, "prospect"), false);
    assert.equal(canPin(view, "office"), false);
    const edit = mapCaps(actor({ access: { job: "edit", crm: "edit", crok: "edit" } }), open);
    assert.equal(canPin(edit, "job"), true);
    assert.equal(canPin(edit, "prospect"), true);
    assert.equal(canPin(edit, "office"), true);
    assert.equal(canPin(mapCaps(actor({ role: "admin" }), open), "office"), true);
    assert.equal(mapCaps(actor({ role: "admin" }), open).locateAll, true);
    assert.equal(mapCaps(actor({ isOwner: true }), open).locateAll, true);
    assert.equal(edit.locateAll, false);
  });

  it("the screen opens for the shop unless a role grant turns it off", () => {
    const screen = screenByNo(785);
    assert.ok(screen);
    assert.equal(screen.path, "/apps/company-map");
    const base = { isOwner: false, isDeveloper: false, access: {}, grants: { screens: {}, objects: {} } };
    assert.equal(canOpenScreen(base as never, screen), true);
    assert.equal(canOpenScreen({ ...base, grants: { screens: { 785: false }, objects: {} } } as never, screen), false);
  });

  it("is its own route and module, separate from any network page", () => {
    assert.equal(moduleIdForHold("/apps/company-map"), "company-map");
    assert.equal(moduleForApiPath("/api/company-map-tiles"), "company-map");
    assert.equal(read("src/routes/apps.company-map.tsx").includes("/network-map"), false);
  });
});

describe("ratings math", () => {
  const r = (userId: string, stars: number, updatedAt = "2026-01-01") => ({ userId, userName: userId, stars, comment: "", updatedAt });

  it("averages to one decimal and counts people", () => {
    const s = summarizeRatings([r("a", 5), r("b", 4), r("c", 4)], "b");
    assert.equal(s.average, 4.3);
    assert.equal(s.count, 3);
    assert.equal(s.mine, 4);
    assert.equal(ratingText(s), "4.3 of 5 from 3 people");
  });

  it("one person counts once, the later rating wins", () => {
    const s = summarizeRatings([r("a", 1, "2026-01-01"), r("a", 5, "2026-02-01"), r("b", 3)]);
    assert.equal(s.count, 2);
    assert.equal(s.average, 4);
  });

  it("ignores bad stars and reports none", () => {
    assert.deepEqual(summarizeRatings([]), { average: null, count: 0, mine: null });
    assert.equal(summarizeRatings([r("a", 0), r("b", 6), r("c", 2.5)]).count, 0);
    assert.equal(ratingText(summarizeRatings([])), "No ratings yet");
    assert.equal(ratingText(summarizeRatings([r("a", 2)])), "2.0 of 5 from 1 person");
    assert.equal(cleanStars(3), 3);
    assert.equal(cleanStars("4"), 4);
    assert.equal(cleanStars(0), null);
    assert.equal(cleanStars(3.5), null);
  });

  it("rounds halves the usual way", () => {
    assert.equal(summarizeRatings([r("a", 4), r("b", 5)]).average, 4.5);
    assert.equal(summarizeRatings([r("a", 1), r("b", 2), r("c", 2)]).average, 1.7);
  });
});

describe("geocoding", () => {
  it("is off without a setting and refuses public services by default", () => {
    assert.deepEqual(geocoderConfig({}), { ok: false, reason: "off" });
    assert.deepEqual(geocoderConfig({ CROK_GEOCODER_URL: "ftp://x" }), { ok: false, reason: "bad_url" });
    assert.deepEqual(geocoderConfig({ CROK_GEOCODER_URL: "https://user:pw@geo.lan" }), { ok: false, reason: "bad_url" });
    assert.deepEqual(geocoderConfig({ CROK_GEOCODER_URL: "https://nominatim.openstreetmap.org" }), { ok: false, reason: "public_host" });
    assert.deepEqual(geocoderConfig({ CROK_GEOCODER_URL: "https://maps.googleapis.com" }), { ok: false, reason: "public_host" });
    assert.equal(geocoderConfig({ CROK_GEOCODER_URL: "https://photon.komoot.io", CROK_GEOCODER_ALLOW_PUBLIC: "1" }).ok, true);
    assert.deepEqual(geocoderConfig({ CROK_GEOCODER_URL: "http://geo.lan:2322/", CROK_GEOCODER_KIND: "photon" }), {
      ok: true,
      url: "http://geo.lan:2322",
      kind: "photon",
    });
  });

  it("reads Nominatim and Photon answers", () => {
    assert.deepEqual(parseGeocodeAnswer([{ lat: "38.2527", lon: "-85.7585" }]), { lat: 38.2527, lng: -85.7585 });
    assert.deepEqual(parseGeocodeAnswer({ features: [{ geometry: { coordinates: [-85.7585, 38.2527] } }] }), { lat: 38.2527, lng: -85.7585 });
    assert.equal(parseGeocodeAnswer([]), null);
    assert.equal(parseGeocodeAnswer([{ lat: "999", lon: "0" }]), null);
    assert.equal(parseGeocodeAnswer("nope"), null);
  });

  it("falls back to manual placement when off, down, or unreadable", async () => {
    const never = async () => {
      throw new Error("must not be called");
    };
    assert.deepEqual(await geocodeOne({ ok: false, reason: "off" }, "1 Main St", never), { status: "manual", reason: "off" });
    const cfg = geocoderConfig({ CROK_GEOCODER_URL: "http://geo.lan", CROK_GEOCODER_KIND: "nominatim" });
    assert.deepEqual(await geocodeOne(cfg, "   ", never), { status: "manual", reason: "no_address" });
    const down = async () => {
      throw new Error("ECONNREFUSED");
    };
    assert.equal((await geocodeOne(cfg, "1 Main St", down)).status, "manual");
    const http500 = async () => ({ ok: false, status: 500, json: async () => ({}) });
    assert.deepEqual(await geocodeOne(cfg, "1 Main St", http500), { status: "manual", reason: "http_500" });
    const junk = async () => ({ ok: true, status: 200, json: async () => ({ hello: 1 }) });
    assert.deepEqual(await geocodeOne(cfg, "1 Main St", junk), { status: "manual", reason: "unreadable" });
  });

  it("caches a clean no-match, and auto tries Photon after Nominatim", async () => {
    const cfg = geocoderConfig({ CROK_GEOCODER_URL: "http://geo.lan" });
    const empty = async () => ({ ok: true, status: 200, json: async () => [] });
    assert.deepEqual(await geocodeOne(cfg, "Nowhere", empty), { status: "not_found" });
    const seen: string[] = [];
    const photonOnly = async (url: string) => {
      seen.push(url);
      if (url.includes("/search?")) return { ok: false, status: 404, json: async () => ({}) };
      return { ok: true, status: 200, json: async () => ({ features: [{ geometry: { coordinates: [10, 20] } }] }) };
    };
    assert.deepEqual(await geocodeOne(cfg, "1 Main St", photonOnly), { status: "found", point: { lat: 20, lng: 10 } });
    assert.equal(seen.length, 2);
    assert.ok(seen[0]!.startsWith("http://geo.lan/search?format=jsonv2&limit=1&q=1%20Main%20St"));
    assert.ok(seen[1]!.startsWith("http://geo.lan/api?q=1%20Main%20St"));
  });

  it("a hand-placed pin is kept; a changed address is looked up again", () => {
    assert.equal(needsGeocode("1 Main St", null), true);
    assert.equal(needsGeocode("", null), false);
    const cached = { lat: 1, lng: 2, address: "1 Main St.", source: "geocoder" as const, status: "found" as const };
    assert.equal(needsGeocode("1 main st", cached), false);
    assert.equal(needsGeocode("2 Main St", cached), true);
    assert.equal(needsGeocode("2 Main St", { ...cached, source: "manual" }), false);
    const missed = { lat: null, lng: null, address: "1 Main St", source: "geocoder" as const, status: "not_found" as const };
    assert.equal(needsGeocode("1 Main St", missed), false);
    assert.equal(needsGeocode("9 New St", missed), true);
    assert.equal(addressKey(" 1, Main  St. "), "1 main st");
  });

  it("looks an office up on save and clears a not-found cache when the address changes", async () => {
    const missed = { lat: null, lng: null, address: "1 Main St", source: "geocoder" as const, status: "not_found" as const };
    const calls: string[] = [];
    const saved = await applyOfficeGeocode({
      previousAddress: "1 Main St",
      nextAddress: "9 New St, Louisville KY",
      cached: missed,
      lookup: async (address) => {
        calls.push(address);
        return { status: "found", point: { lat: 38.25, lng: -85.76 } };
      },
      clear: async () => {
        calls.push("clear");
      },
      write: async (address, point) => {
        calls.push(`write ${address} ${point?.lat}`);
      },
    });
    assert.equal(saved, "found");
    assert.deepEqual(calls, ["clear", "9 New St, Louisville KY", "write 9 New St, Louisville KY 38.25"]);
    const same = await applyOfficeGeocode({
      previousAddress: "1 Main St",
      nextAddress: "1 Main St",
      cached: missed,
      lookup: async () => {
        throw new Error("must not look up the same not-found address");
      },
      clear: async () => {
        throw new Error("must not clear");
      },
      write: async () => {
        throw new Error("must not write");
      },
    });
    assert.equal(same, "kept");
  });

  it("locate all queues offices that are pending or not found, and pauses between lookups", () => {
    const office = (ref: string, missing: "pending" | "not_found" | "" | "no_address") => ({
      layer: "office" as const,
      ref,
      name: ref,
      sub: "",
      address: missing === "no_address" ? "" : "1 Main",
      lat: missing === "" ? 1 : null,
      lng: missing === "" ? 2 : null,
      missing,
      pinSource: "" as const,
    });
    const queued = officeLocateQueue([
      office("1", "pending"),
      office("2", "not_found"),
      office("3", ""),
      office("4", "no_address"),
      { ...office("5", "pending"), layer: "job" },
    ]);
    assert.deepEqual(queued.map((row) => row.ref), ["1", "2"]);
    assert.equal(GEOCODE_PAUSE_MS >= 200, true);
    const map = read("src/lib/company-map.ts");
    const offices = read("src/lib/office-locations.ts");
    assert.match(map, /GEOCODE_PAUSE_MS/);
    assert.match(map, /locateAllCompanyOffices/);
    assert.match(map, /syncOfficePin/);
    assert.match(offices, /syncOfficePin/);
    assert.match(read("src/components/company-map-desk.tsx"), /cmap-locate-all/);
    assert.match(read("scripts/locate-offices.mjs"), /GEOCODE_PAUSE_MS/);
  });
});

describe("travel help and tiles", () => {
  it("measures distance", () => {
    const km = distanceKm({ lat: 38.2527, lng: -85.7585 }, { lat: 39.1031, lng: -84.512 });
    assert.ok(km > 135 && km < 145, String(km));
    assert.equal(distanceKm({ lat: 0, lng: 0 }, { lat: 0, lng: 0 }), 0);
  });

  it("opens the device maps app, not a web service", () => {
    const p = { lat: 38.25, lng: -85.75 };
    assert.match(directionsHref(p, "Hotel (East)", "Mozilla/5.0 (iPhone)"), /^maps:\/\/\?daddr=38\.25,-85\.75/);
    const android = directionsHref(p, "Hotel", "Mozilla/5.0 (Linux; Android 14)");
    assert.match(android, /^geo:38\.25,-85\.75\?q=38\.25,-85\.75\(Hotel\)$/);
    assert.equal(/google|apple\.com|bing/.test(android), false);
  });

  it("picks the basemap from settings, outline by default", () => {
    assert.deepEqual(basemapConfig({}), { mode: "outline" });
    assert.deepEqual(basemapConfig({ CROK_MAP_PMTILES_PATH: "relative.pmtiles" }), { mode: "outline" });
    assert.deepEqual(basemapConfig({ CROK_MAP_PMTILES_PATH: "/srv/map/region.pmtiles" }), { mode: "pmtiles", source: "file", glyphs: false, maxZoom: 15 });
    assert.equal((basemapConfig({ CROK_MAP_PMTILES_PATH: "/srv/a.pmtiles", CROK_MAP_PMTILES_ACCEL: "/_crok_tiles" }) as { source: string }).source, "accel");
    assert.equal((basemapConfig({ CROK_MAP_PMTILES_URL: "http://tiles.lan/planet.pmtiles", CROK_MAP_GLYPHS_DIR: "/srv/fonts" }) as { glyphs: boolean }).glyphs, true);
  });

  it("parses Range headers safely", () => {
    assert.equal(parseRange(null, 100), null);
    assert.deepEqual(parseRange("bytes=0-9", 100), { start: 0, end: 9 });
    assert.deepEqual(parseRange("bytes=90-", 100), { start: 90, end: 99 });
    assert.deepEqual(parseRange("bytes=-10", 100), { start: 90, end: 99 });
    assert.deepEqual(parseRange("bytes=50-500", 100), { start: 50, end: 99 });
    assert.equal(parseRange("bytes=100-120", 100), "invalid");
    assert.equal(parseRange("bytes=5-1", 100), "invalid");
    assert.equal(parseRange("bytes=0-1,4-5", 100), "invalid");
    assert.equal(parseRange("items=0-1", 100), "invalid");
  });

  it("refuses glyph paths that climb out", () => {
    assert.deepEqual(glyphFile("Noto Sans Regular,Arial Unicode MS Regular", "0-255"), { font: "Noto Sans Regular", range: "0-255" });
    assert.equal(glyphFile("../etc", "0-255"), null);
    assert.equal(glyphFile("Noto/../../x", "0-255"), null);
    assert.equal(glyphFile("Noto Sans", "0-255.pbf"), null);
  });

  it("checks a favorite before it is stored", () => {
    assert.equal(cleanFavorite({ name: " ", category: "hotel", lat: 1, lng: 1 }).ok, false);
    assert.equal(cleanFavorite({ name: "Inn", category: "spa", lat: 1, lng: 1 }).ok, false);
    assert.equal(cleanFavorite({ name: "Inn", category: "hotel", lat: 91, lng: 1 }).ok, false);
    const ok = cleanFavorite({ name: "  Corner   Inn ", category: "hotel", lat: 38.1234567, lng: -85.1 });
    assert.equal(ok.ok, true);
    if (ok.ok) {
      assert.equal(ok.value.name, "Corner Inn");
      assert.equal(ok.value.lat, 38.123457);
    }
  });
});

describe("company map wiring", () => {
  it("migration forces row security and the down file drops the tables", () => {
    const up = read("migrations/0262_company_map.sql");
    const down = read("migrations/down/0262_company_map.sql");
    for (const t of ["company_map_geo", "company_map_favorites", "company_map_ratings"]) {
      assert.match(up, new RegExp(`create table if not exists ${t}`));
      assert.match(up, new RegExp(`alter table ${t} enable row level security`));
      assert.match(up, new RegExp(`alter table ${t} force row level security`));
      assert.match(down, new RegExp(`drop table if exists ${t}`));
      assert.match(read("src/lib/company-archive-registry.ts"), new RegExp(`"${t}"`));
    }
  });

  it("every server function and the tile route need sign-in", () => {
    const fns = read("src/lib/company-map.ts");
    const count = (fns.match(/createServerFn\(/g) ?? []).length;
    const gated = (fns.match(/\.middleware\(\[companyMapDataMiddleware\]\)/g) ?? []).length;
    assert.ok(count >= 8);
    assert.equal(gated, count);
    assert.match(read("src/lib/module-access.ts"), /companyMapDataMiddleware = gate\(785\)/);
    const route = read("src/routes/api/company-map-tiles.ts");
    assert.match(route, /authorizeRoute\(/);
    assert.match(route, /assertScreen\(gate\.userId, 785\)/);
    assert.equal(fns.includes("withShopScope"), true);
  });

  it("does not send locations or addresses to outside map services", () => {
    for (const f of ["src/components/company-map-globe.tsx", "src/components/company-map-desk.tsx", "src/lib/company-map.ts"]) {
      const s = read(f);
      assert.equal(/googleapis|maps\.google|api\.mapbox|tile\.openstreetmap|protomaps\.com|demotiles/.test(s), false, f);
    }
    // The browser location is used in the page only.
    const desk = read("src/components/company-map-desk.tsx");
    assert.equal(/getCurrentPosition[\s\S]{0,400}(saveCompanyMap|setCompanyMapPin|fetch\()/.test(desk), false);
    assert.equal(desk.includes("watchPosition"), false);
  });
});

describe("company map store under forced row security", () => {
  it("isolates shops, and a person writes only their own rating", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    // The minimum of the existing tables the map reads. Their real shape lives in earlier migrations.
    await db.exec(`
      create table office_locations (id serial primary key, shop_id text, name text, address_line1 text default '', address_line2 text default '',
        city text default '', region text default '', postal_code text default '', country text default '', is_main boolean default false,
        active boolean default true, sort_order int default 0);
      create table crm_accounts (id uuid primary key default gen_random_uuid(), shop_id text, name text, kind text default 'prospect',
        industry text default '', address text default '', is_test boolean default false);
      create table crm_opportunities (id uuid primary key default gen_random_uuid(), shop_id text, account_id uuid, stage text, updated_at timestamptz default now());
      create table projects (id serial primary key, crm_account_id uuid);
      create table field_jobs (id serial primary key, shop_id text, number text, name text, client text, source_project_id int,
        is_test boolean default false, closed_at timestamptz);
    `);
    const up = read("migrations/0262_company_map.sql");
    await db.exec(up);
    await db.exec(up);
    await db.exec(read("migrations/0271_company_map_comments.sql"));
    await db.exec(read("migrations/0286_company_map_personal_favorites.sql"));
    await db.exec(`
      do $$ begin
        if not exists (select 1 from pg_roles where rolname = 'company_map_rls') then
          create role company_map_rls nologin nosuperuser nobypassrls;
        end if;
      end $$;
      grant usage on schema public to company_map_rls;
      grant select, insert, update, delete on company_map_geo, company_map_favorites, company_map_ratings,
        company_map_favorite_comments, company_map_comment_votes,
        office_locations, crm_accounts, crm_opportunities, projects, field_jobs to company_map_rls;
      grant usage on all sequences in schema public to company_map_rls;
    `);
    await db.exec(`
      insert into office_locations (shop_id, name, city, region, is_main) values ('shop-a', 'Head office', 'Louisville', 'KY', true),
        ('shop-b', 'Other office', 'Dayton', 'OH', true);
      insert into crm_accounts (id, shop_id, name, kind, address) values
        ('00000000-0000-0000-0000-00000000000a', 'shop-a', 'Prospect A', 'prospect', '1 Main St, Louisville'),
        ('00000000-0000-0000-0000-00000000000b', 'shop-a', 'Customer with quote', 'customer', '2 Main St'),
        ('00000000-0000-0000-0000-00000000000c', 'shop-a', 'Plain customer', 'customer', '3 Main St'),
        ('00000000-0000-0000-0000-00000000000d', 'shop-b', 'Prospect B', 'prospect', '9 Elm');
      insert into crm_opportunities (shop_id, account_id, stage) values ('shop-a', '00000000-0000-0000-0000-00000000000b', 'quoted'),
        ('shop-a', '00000000-0000-0000-0000-00000000000c', 'won');
      insert into projects (id, crm_account_id) values (1, '00000000-0000-0000-0000-00000000000a');
      insert into field_jobs (shop_id, number, name, client, source_project_id) values ('shop-a', '000001-2026', 'Panel retrofit', 'Prospect A', 1),
        ('shop-a', '000002-2026', 'No address job', 'Walk-in', null), ('shop-b', '000009-2026', 'Other shop job', 'X', null);
      insert into field_jobs (shop_id, number, name, client, closed_at) values ('shop-a', '000003-2026', 'Closed job', 'Y', now());
    `);

    const q: MapQuery["query"] = async (text, params) => (await db.query(text, params)).rows as never;
    const as = async <T>(shopId: string, userId: string, fn: (query: MapQuery) => Promise<T>): Promise<T> => {
      await db.exec("begin");
      try {
        await db.exec("set local role company_map_rls");
        await db.query(`select set_config('crok.shop_id', $1, true), set_config('crok.user_id', $2, true)`, [shopId, userId]);
        const result = await fn({ query: q });
        await db.exec("commit");
        return result;
      } catch (err) {
        try {
          await db.exec("rollback");
        } catch {
          /* already closed */
        }
        throw err;
      }
    };

    // Readers map the existing records.
    const a = await as("shop-a", "ada", async (query) => {
      const geo = await readGeo(query, "shop-a");
      return {
        offices: await readOffices(query, "shop-a", geo),
        jobs: await readJobs(query, "shop-a", geo),
        prospects: await readProspects(query, "shop-a", geo),
      };
    });
    assert.deepEqual(a.offices.map((o) => [o.name, o.isMain, o.missing]), [["Head office", true, "pending"]]);
    assert.deepEqual(a.jobs.map((j) => [j.name, j.address, j.missing]).sort(), [
      ["000001-2026 · Panel retrofit", "1 Main St, Louisville", "pending"],
      ["000002-2026 · No address job", "", "no_address"],
    ].sort());
    assert.deepEqual(a.prospects.map((p) => p.name).sort(), ["Customer with quote", "Prospect A"]);
    assert.equal(geocodeQueue([...a.offices, ...a.jobs, ...a.prospects]).length, 4);

    // A cached point lands on the record. A no-match is remembered for that address.
    const job1 = a.jobs.find((j) => j.address)!;
    await as("shop-a", "ada", (query) =>
      writeGeo(query, "shop-a", "ada", { kind: "job", ref: job1.ref, address: job1.address, source: "geocoder", point: { lat: 38.25, lng: -85.75 } }),
    );
    await as("shop-a", "ada", (query) =>
      writeGeo(query, "shop-a", "ada", { kind: "office", ref: a.offices[0]!.ref, address: "Louisville, KY", source: "geocoder", point: null }),
    );
    const again = await as("shop-a", "ada", async (query) => {
      const geo = await readGeo(query, "shop-a");
      return { jobs: await readJobs(query, "shop-a", geo), offices: await readOffices(query, "shop-a", geo) };
    });
    const pinned = again.jobs.find((j) => j.ref === job1.ref)!;
    assert.equal(pinned.lat, 38.25);
    assert.equal(pinned.missing, "");
    assert.equal(again.offices[0]!.missing, "not_found");

    // Shop B sees none of shop A's pins.
    const bGeo = await as("shop-b", "bob", (query) => readGeo(query, "shop-a"));
    assert.equal(bGeo.size, 0);

    // Favorites and ratings.
    const fav = await as("shop-a", "ada", (query) =>
      insertFavorite(query, "shop-a", { userId: "ada", userName: "Ada" }, { name: "Corner diner", category: "restaurant", address: "", notes: "Fast lunch", lat: 38.2, lng: -85.7 }),
    );
    await as("shop-a", "ada", (query) => upsertRating(query, "shop-a", { userId: "ada", userName: "Ada" }, fav, 5, "Great"));
    await as("shop-a", "cy", (query) => upsertRating(query, "shop-a", { userId: "cy", userName: "Cy" }, fav, 4, ""));
    await as("shop-a", "cy", (query) => upsertRating(query, "shop-a", { userId: "cy", userName: "Cy" }, fav, 3, "Changed my mind"));
    const favs = await as("shop-a", "cy", (query) => readFavorites(query, "shop-a", "cy"));
    assert.equal(favs.length, 1);
    assert.deepEqual(favs[0]!.rating, { average: 4, count: 2, mine: 3 });
    assert.equal(favs[0]!.createdByName, "Ada");

    // Cy cannot write a rating as Ada, even with Ada's id in the query.
    await assert.rejects(
      as("shop-a", "cy", (query) => upsertRating(query, "shop-a", { userId: "ada", userName: "Ada" }, fav, 1, "forged")),
    );
    // Cy cannot remove Ada's rating: the delete matches no row.
    await as("shop-a", "cy", (query) => deleteRating(query, "shop-a", "ada", fav));
    const still = await as("shop-a", "ada", (query) => readFavorites(query, "shop-a", "ada"));
    assert.equal(still[0]!.rating?.count, 2);
    assert.equal(still[0]!.rating?.mine, 5);

    // Shop B cannot read, rate, or delete shop A's favorite, even naming shop A.
    assert.equal((await as("shop-b", "bob", (query) => readFavorites(query, "shop-a", "bob"))).length, 0);
    await as("shop-b", "bob", (query) => upsertRating(query, "shop-b", { userId: "bob", userName: "Bob" }, fav, 1, ""));
    assert.equal(await as("shop-b", "bob", (query) => deleteFavorite(query, "shop-a", fav)), false);
    await assert.rejects(
      as("shop-b", "bob", (query) =>
        insertFavorite(query, "shop-a", { userId: "bob", userName: "Bob" }, { name: "Planted", category: "other", address: "", notes: "", lat: 0, lng: 0 }),
      ),
    );
    const afterB = await as("shop-a", "ada", (query) => readFavorites(query, "shop-a", "ada"));
    assert.equal(afterB.length, 1);
    assert.equal(afterB[0]!.rating?.count, 2);

    // No shop setting: no rows at all.
    const hidden = await as("shop-a", "ada", async (query) => {
      await db.query(`select set_config('crok.shop_id', '', true)`);
      return query.query<{ n: number }>(
        `select (select count(*) from company_map_geo) + (select count(*) from company_map_favorites) + (select count(*) from company_map_ratings) as n`,
      );
    });
    assert.equal(Number(hidden[0]?.n), 0);

    // Deleting a favorite removes every rating on it, including other people's.
    assert.equal(await as("shop-a", "ada", (query) => deleteFavorite(query, "shop-a", fav)), true);
    const left = await db.query<{ n: number }>(`select count(*)::int as n from company_map_ratings`);
    assert.equal(left.rows[0]?.n, 0);

    // Down paths run newest first: 0271 holds a foreign key to the 0262 favorites table.
    await db.exec(read("migrations/down/0271_company_map_comments.sql"));
    await db.exec(read("migrations/down/0262_company_map.sql"));
    const gone = await db.query<{ t: string | null }>(`select to_regclass('public.company_map_favorites')::text as t`);
    assert.equal(gone.rows[0]?.t, null);
    await db.close();
  });
});

describe("comments and thumbs rules", () => {
  const caps = (over: Partial<MapActor> = {}) => mapCaps(actor(over), open);

  it("trims a comment and keeps it between 1 and the cap", () => {
    assert.equal(cleanComment("  Great sours  "), "Great sours");
    assert.equal(cleanComment("   "), null);
    assert.equal(cleanComment(""), null);
    assert.equal(cleanComment(42), null);
    assert.equal(cleanComment("x".repeat(COMMENT_MAX)), "x".repeat(COMMENT_MAX));
    assert.equal(cleanComment("x".repeat(COMMENT_MAX + 1)), null);
  });

  it("tapping the same thumb clears it, the other one switches", () => {
    assert.equal(nextThumb(0, 1), 1);
    assert.equal(nextThumb(1, 1), 0);
    assert.equal(nextThumb(1, -1), -1);
    assert.equal(nextThumb(-1, -1), 0);
    assert.equal(nextThumb(-1, 1), 1);
    assert.equal(nextThumb(0, -1), -1);
    assert.equal(thumbText({ up: 3, down: 1 }), "3 up, 1 down");
  });

  it("the Viewer role reads, everyone else writes", () => {
    assert.equal(canComment(caps()), true);
    assert.equal(canComment(caps({ role: "viewer" })), false);
    assert.equal(canComment(mapCaps(actor(), { open: false, jobsOpen: true, crmOpen: true })), false);
    assert.equal(canComment(caps({ role: "viewer", isOwner: true })), true);
  });

  it("the author changes their own comment, a moderator changes any, nobody else", () => {
    assert.equal(canChangeComment(caps(), "u1", "u1"), true);
    assert.equal(canChangeComment(caps(), "u1", "u2"), false);
    assert.equal(canChangeComment(caps({ isManager: true }), "u1", "u2"), true);
    assert.equal(canChangeComment(caps({ role: "admin" }), "u1", "u2"), true);
    assert.equal(canChangeComment(caps({ isDeveloper: true }), "u1", "u2"), true);
    assert.equal(canChangeComment(caps({ role: "viewer" }), "u1", "u1"), false);
    assert.equal(canChangeComment(caps(), "", ""), false);
    assert.equal(canChangeComment(mapCaps(actor(), { open: false, jobsOpen: true, crmOpen: true }), "u1", "u1"), false);
  });

  it("says edited only after a real change", () => {
    assert.equal(commentEdited({ createdAt: "2026-12-08T10:00:00Z", updatedAt: "2026-12-08T10:00:00.4Z" }), false);
    assert.equal(commentEdited({ createdAt: "2026-12-08T10:00:00Z", updatedAt: "2026-12-08T10:05:00Z" }), true);
    assert.equal(commentEdited({ createdAt: "bad", updatedAt: "worse" }), false);
  });
});

describe("company map comments wiring", () => {
  it("the migration forces row security, the down file drops it, the archive owns it", () => {
    const up = read("migrations/0271_company_map_comments.sql");
    const down = read("migrations/down/0271_company_map_comments.sql");
    for (const t of ["company_map_favorite_comments", "company_map_comment_votes"]) {
      assert.match(up, new RegExp(`create table if not exists ${t}`));
      assert.match(up, new RegExp(`alter table ${t} enable row level security`));
      assert.match(up, new RegExp(`alter table ${t} force row level security`));
      assert.match(down, new RegExp(`drop table if exists ${t}`));
      assert.match(read("src/lib/company-archive-registry.ts"), new RegExp(`"${t}", "company-map"`));
    }
    assert.match(up, /vote in \(-1, 1\)/);
    assert.equal(/alter table \w+ (add|drop|alter) /i.test(up), false, "additive only: no change to an existing table");
    assert.match(read("docs/company-map.md"), /0271_company_map_comments/);
  });

  it("every comment server function needs sign-in and a shop scope", () => {
    const fns = read("src/lib/company-map.ts");
    for (const name of ["addCompanyMapComment", "editCompanyMapComment", "removeCompanyMapComment", "thumbCompanyMapComment"]) {
      assert.match(fns, new RegExp(`export const ${name} = createServerFn`));
    }
    const count = (fns.match(/createServerFn\(/g) ?? []).length;
    const gated = (fns.match(/\.middleware\(\[companyMapDataMiddleware\]\)/g) ?? []).length;
    assert.equal(gated, count);
    assert.match(fns, /canChangeComment\(who\.caps, who\.userId, author\)/);
    assert.match(fns, /canComment\(who\.caps\)/);
  });

  it("the rate dialog carries a comments tab with thumbs and keeps the stars", () => {
    const desk = read("src/components/company-map-desk.tsx");
    assert.match(desk, /Rate & comments…/);
    assert.match(desk, /cmap-rate-tab-/);
    assert.match(desk, /cmap-rate-save/);
    assert.match(desk, /CommentsSection/);
    const ui = read("src/components/company-map-comments.tsx");
    assert.match(ui, /ThumbsUp/);
    assert.match(ui, /ThumbsDown/);
    assert.match(ui, /nextThumb\(row\.mine, 1\)/);
    assert.match(ui, /nextThumb\(row\.mine, -1\)/);
    assert.match(ui, /cmap-comment-post/);
    // One font and no underline: no monospace, no underline, no font-display in the comments.
    assert.equal(/font-mono|\bmono\b|underline|font-display|font-serif/.test(ui), false);
    // No scroll of its own inside the dialog.
    assert.equal(/overflow-(y-)?(auto|scroll)|max-h-/.test(ui), false);
  });
});

describe("company map comments under forced row security", () => {
  it("shops are isolated, a person writes only as themselves, and thumbs follow the rules", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    const upFavorites = read("migrations/0262_company_map.sql");
    const up = read("migrations/0271_company_map_comments.sql");
    await db.exec(upFavorites);
    await db.exec(up);
    await db.exec(read("migrations/0286_company_map_personal_favorites.sql"));
    await db.exec(up);
    await db.exec(`
      do $$ begin
        if not exists (select 1 from pg_roles where rolname = 'company_map_rls') then
          create role company_map_rls nologin nosuperuser nobypassrls;
        end if;
      end $$;
      grant usage on schema public to company_map_rls;
      grant select, insert, update, delete on company_map_geo, company_map_favorites, company_map_ratings,
        company_map_favorite_comments, company_map_comment_votes to company_map_rls;
    `);
    const q: MapQuery["query"] = async (text, params) => (await db.query(text, params)).rows as never;
    const as = async <T>(shopId: string, userId: string, fn: (query: MapQuery) => Promise<T>): Promise<T> => {
      await db.exec("begin");
      try {
        await db.exec("set local role company_map_rls");
        await db.query(`select set_config('crok.shop_id', $1, true), set_config('crok.user_id', $2, true)`, [shopId, userId]);
        const result = await fn({ query: q });
        await db.exec("commit");
        return result;
      } catch (err) {
        try {
          await db.exec("rollback");
        } catch {
          /* already closed */
        }
        throw err;
      }
    };
    const ada = { userId: "ada", userName: "Ada" };
    const cy = { userId: "cy", userName: "Cy" };
    const read1 = async (shop: string, me: string) => (await as(shop, me, (query) => readFavorites(query, shop, me)))[0]!;

    const fav = await as("shop-a", "ada", (query) =>
      insertFavorite(query, "shop-a", ada, { name: "Corner diner", category: "restaurant", address: "", notes: "", lat: 38.2, lng: -85.7 }),
    );
    await as("shop-a", "ada", (query) => upsertRating(query, "shop-a", ada, fav, 5, "Great"));

    // Comments: several per person, oldest first, with the author kept. Stars are untouched.
    const c1 = await as("shop-a", "ada", (query) => insertComment(query, "shop-a", ada, fav, "Get the lunch special"));
    const c2 = await as("shop-a", "cy", (query) => insertComment(query, "shop-a", cy, fav, "Closed Mondays"));
    const c3 = await as("shop-a", "cy", (query) => insertComment(query, "shop-a", cy, fav, "Cash only after 9"));
    assert.ok(c1 && c2 && c3);
    let seen = await read1("shop-a", "cy");
    assert.deepEqual(seen.comments!.map((c) => [c.userName, c.body]), [
      ["Ada", "Get the lunch special"],
      ["Cy", "Closed Mondays"],
      ["Cy", "Cash only after 9"],
    ]);
    assert.deepEqual(seen.rating, { average: 5, count: 1, mine: null });

    // Thumbs: up, switch to down, clear. Counts and my own thumb follow.
    assert.equal(await as("shop-a", "cy", (query) => setThumb(query, "shop-a", "cy", c1!, 1)), true);
    await as("shop-a", "ada", (query) => setThumb(query, "shop-a", "ada", c1!, 1));
    seen = await read1("shop-a", "cy");
    assert.deepEqual([seen.comments![0]!.up, seen.comments![0]!.down, seen.comments![0]!.mine], [2, 0, 1]);
    await as("shop-a", "cy", (query) => setThumb(query, "shop-a", "cy", c1!, -1));
    seen = await read1("shop-a", "cy");
    assert.deepEqual([seen.comments![0]!.up, seen.comments![0]!.down, seen.comments![0]!.mine], [1, 1, -1]);
    assert.equal((await read1("shop-a", "ada")).comments![0]!.mine, 1);
    await as("shop-a", "cy", (query) => setThumb(query, "shop-a", "cy", c1!, 0));
    seen = await read1("shop-a", "cy");
    assert.deepEqual([seen.comments![0]!.up, seen.comments![0]!.down, seen.comments![0]!.mine], [1, 0, 0]);
    const rows = await db.query<{ n: number }>(`select count(*)::int as n from company_map_comment_votes where comment_id = $1::uuid`, [c1]);
    assert.equal(rows.rows[0]?.n, 1);

    // A person cannot write as someone else, or vote for someone else.
    await assert.rejects(
      as("shop-a", "cy", (query) =>
        query.query(`insert into company_map_favorite_comments (shop_id, favorite_id, user_id, body) values ('shop-a', $1::uuid, 'ada', 'forged')`, [fav]),
      ),
    );
    await assert.rejects(
      as("shop-a", "cy", (query) =>
        query.query(`insert into company_map_comment_votes (shop_id, comment_id, user_id, vote) values ('shop-a', $1::uuid, 'ada', -1)`, [c1]),
      ),
    );
    await as("shop-a", "cy", (query) => query.query(`delete from company_map_comment_votes where comment_id = $1::uuid and user_id = 'ada'`, [c1]));
    assert.equal((await read1("shop-a", "ada")).comments![0]!.mine, 1);
    await assert.rejects(db.query(`insert into company_map_comment_votes (shop_id, comment_id, user_id, vote) values ('shop-a', $1::uuid, 'zed', 0)`, [c1]));

    // Shop B sees nothing of shop A, cannot comment on or vote for it, and cannot change it.
    assert.equal((await as("shop-b", "bob", (query) => readFavorites(query, "shop-a", "bob"))).length, 0);
    assert.equal(await as("shop-b", "bob", (query) => insertComment(query, "shop-a", { userId: "bob", userName: "Bob" }, fav, "Planted")), null);
    assert.equal(await as("shop-b", "bob", (query) => setThumb(query, "shop-a", "bob", c1!, 1)), false);
    assert.equal(await as("shop-b", "bob", (query) => commentAuthor(query, "shop-a", c1!)), null);
    assert.equal(await as("shop-b", "bob", (query) => updateComment(query, "shop-a", c1!, "Hijacked")), false);
    assert.equal(await as("shop-b", "bob", (query) => deleteComment(query, "shop-a", c1!)), false);
    assert.equal((await read1("shop-a", "ada")).comments!.length, 3);
    const hidden = await as("shop-a", "ada", async (query) => {
      await db.query(`select set_config('crok.shop_id', '', true)`);
      return query.query<{ n: number }>(`select (select count(*) from company_map_favorite_comments) + (select count(*) from company_map_comment_votes) as n`);
    });
    assert.equal(Number(hidden[0]?.n), 0);

    // Author lookup, edit, and delete. A missing comment or favorite reports false or null.
    assert.equal(await as("shop-a", "ada", (query) => commentAuthor(query, "shop-a", c2!)), "cy");
    assert.equal(await as("shop-a", "cy", (query) => updateComment(query, "shop-a", c2!, "Closed Mondays and Tuesdays")), true);
    assert.equal((await read1("shop-a", "ada")).comments![1]!.body, "Closed Mondays and Tuesdays");
    assert.equal(await as("shop-a", "ada", (query) => insertComment(query, "shop-a", ada, "00000000-0000-0000-0000-000000000000", "Nowhere")), null);
    assert.equal(await as("shop-a", "ada", (query) => setThumb(query, "shop-a", "ada", "00000000-0000-0000-0000-000000000000", 1)), false);
    assert.equal(await as("shop-a", "ada", (query) => deleteComment(query, "shop-a", c1!)), true);
    seen = await read1("shop-a", "ada");
    assert.deepEqual(seen.comments!.map((c) => c.body), ["Closed Mondays and Tuesdays", "Cash only after 9"]);
    const votes = await db.query<{ n: number }>(`select count(*)::int as n from company_map_comment_votes`);
    assert.equal(votes.rows[0]?.n, 0, "deleting a comment removes its thumbs");

    // Deleting a favorite removes its comments, thumbs, and ratings.
    await as("shop-a", "ada", (query) => setThumb(query, "shop-a", "ada", c2!, 1));
    assert.equal(await as("shop-a", "ada", (query) => deleteFavorite(query, "shop-a", fav)), true);
    for (const t of ["company_map_favorite_comments", "company_map_comment_votes", "company_map_ratings"]) {
      const left = await db.query<{ n: number }>(`select count(*)::int as n from ${t}`);
      assert.equal(left.rows[0]?.n, 0, t);
    }

    await db.exec(read("migrations/down/0271_company_map_comments.sql"));
    const gone = await db.query<{ a: string | null; b: string | null; c: string | null }>(
      `select to_regclass('public.company_map_favorite_comments')::text as a, to_regclass('public.company_map_comment_votes')::text as b,
              to_regclass('public.company_map_favorites')::text as c`,
    );
    assert.equal(gone.rows[0]?.a, null);
    assert.equal(gone.rows[0]?.b, null);
    assert.equal(gone.rows[0]?.c, "company_map_favorites", "favorites stay");
    await db.exec(read("migrations/down/0271_company_map_comments.sql"));
    await db.close();
  });
});
