#!/usr/bin/env node
/**
 * Fill missing office pins for one shop.
 *
 *   node --experimental-strip-types scripts/locate-offices.mjs --shop 10000
 *
 * Uses the geocoder named by CROK_GEOCODER_URL. One address at a time, with
 * the same pause as Locate all on the company map. A not-found answer is
 * tried again. A hand-placed pin is left alone.
 */
import pg from "pg";
import { databaseUrlForClient, pgClientOptions } from "./db-ca.mjs";
import {
  GEOCODE_PAUSE_MS,
  applyOfficeGeocode,
  geocoderConfig,
  geocodeOne,
  joinAddress,
  officeLocateQueue,
} from "../src/lib/company-map-core.ts";

function argShop(argv) {
  const i = argv.indexOf("--shop");
  const shop = i >= 0 ? String(argv[i + 1] ?? "").trim() : "";
  if (!shop || shop.startsWith("--")) return "";
  return shop;
}

function pause(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const shopId = argShop(process.argv);
if (!shopId) {
  console.error("[locate-offices] Pass --shop <shop id>.");
  process.exit(2);
}
const databaseUrl = databaseUrlForClient(process.env);
if (!databaseUrl || !/^(postgres|postgresql):\/\//i.test(databaseUrl)) {
  console.error("[locate-offices] DATABASE_URL is not set.");
  process.exit(1);
}
const cfg = geocoderConfig(process.env);
if (!cfg.ok) {
  console.error(`[locate-offices] Address lookup is ${cfg.reason}. Nothing was looked up.`);
  process.exit(1);
}

const client = new pg.Client(pgClientOptions(databaseUrl));
await client.connect();
const q = async (text, params = []) => (await client.query(text, params)).rows;
try {
  await client.query("begin");
  await client.query(`select set_config('crok.shop_id', $1, true)`, [shopId]);
  const rows = await q(
    `select id, address_line1, address_line2, city, region, postal_code, country
       from office_locations
      where shop_id = $1 and active
      order by is_main desc, sort_order, name`,
    [shopId],
  );
  const geoRows = await q(
    `select ref, lat, lng, address, source, status from company_map_geo where shop_id = $1 and kind = 'office'`,
    [shopId],
  );
  const geo = new Map(geoRows.map((row) => [String(row.ref), row]));
  const places = rows.map((row) => {
    const address = joinAddress([row.address_line1, row.address_line2, row.city, row.region, row.postal_code, row.country]);
    const cached = geo.get(String(row.id));
    const fresh = cached && (cached.source === "manual" || address.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim() === String(cached.address).toLowerCase().replace(/[^a-z0-9]+/g, " ").trim());
    const found = fresh && cached.status === "found" && cached.lat != null;
    const missing = found ? "" : !address ? "no_address" : fresh && cached?.status === "not_found" ? "not_found" : "pending";
    return { layer: "office", ref: String(row.id), name: String(row.id), sub: "", address, lat: null, lng: null, missing, pinSource: "" };
  });
  const queue = officeLocateQueue(places);
  let found = 0;
  for (let i = 0; i < queue.length; i += 1) {
    const place = queue[i];
    if (i > 0) await pause(GEOCODE_PAUSE_MS);
    const cached = geo.get(place.ref);
    const result = await applyOfficeGeocode({
      previousAddress: cached?.address ?? "",
      nextAddress: place.address,
      cached: cached
        ? { lat: cached.lat, lng: cached.lng, address: cached.address, source: cached.source, status: cached.status }
        : null,
      lookup: (address) =>
        geocodeOne(cfg, address, async (url) => {
          const res = await fetch(url, { headers: { accept: "application/json" } });
          return { ok: res.ok, status: res.status, json: () => res.json() };
        }),
      clear: async () => {
        await q(`delete from company_map_geo where shop_id = $1 and kind = 'office' and ref = $2`, [shopId, place.ref]);
      },
      write: async (address, point) => {
        await q(
          `insert into company_map_geo (shop_id, kind, ref, lat, lng, address, source, status, updated_by, updated_at)
           values ($1, 'office', $2, $3, $4, $5, 'geocoder', $6, 'locate-offices', now())
           on conflict (shop_id, kind, ref) do update
              set lat = excluded.lat, lng = excluded.lng, address = excluded.address,
                  source = excluded.source, status = excluded.status, updated_by = excluded.updated_by, updated_at = now()`,
          [shopId, place.ref, point?.lat ?? null, point?.lng ?? null, address, point ? "found" : "not_found"],
        );
      },
    });
    if (result === "found") found += 1;
    if (result === "manual") {
      console.error("[locate-offices] The geocoder stopped answering. Remaining offices were left for a later pass.");
      break;
    }
  }
  await client.query("commit");
  console.log(`[locate-offices] Located ${found} of ${queue.length} offices on ${shopId}.`);
} catch (err) {
  await client.query("rollback").catch(() => undefined);
  console.error("[locate-offices] failed:", err?.message || err);
  process.exitCode = 1;
} finally {
  await client.end();
}
