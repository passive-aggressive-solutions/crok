/**
 * Multi-shop switch. An owner moves between company shops and sees only that
 * shop's offices and map pins. A person who is not an owner or admin cannot
 * switch or add. No preference keeps the seat shop.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { readGeo, readOffices } from "./company-map-core.ts";
import { listOfficesFor } from "./office-locations-core.ts";
import { chooseShopSeat } from "./shop-seat.ts";
import { addCompanyShopFor } from "./shop-switch-add.ts";
import {
  ADD_SHOP_DENIED,
  MAIN_COMPANY_SHOP_ID,
  RENAME_SHOP_DENIED,
  SHOP_ID_FORMAT,
  SHOP_ID_TAKEN,
  SHOP_NAME_REQUIRED,
  SHOP_NOT_LISTED,
  SWITCH_DENIED,
  allowedShopIds,
  companyShopIds,
  mayAddShop,
  maySwitchShop,
  readPreferredShopId,
  renameCompanyShopFor,
  resolvedShopId,
  setActiveShopFor,
  switchChoices,
  type Q,
  type ShopSwitchActor,
} from "./shop-switch-core.ts";

const root = new URL("../..", import.meta.url);
const read = (rel: string) => readFileSync(new URL(rel, root), "utf8");
const DEMO = { CROK_DEMO_MODE: "1", CROK_AUTH_MODE: "local" };
const LOCAL = { CROK_AUTH_MODE: "local" };

const owner: ShopSwitchActor = { userId: "owner", softwareOwner: false, seats: [{ shopId: "10000", role: "owner" }] };
const admin: ShopSwitchActor = { userId: "admin", softwareOwner: false, seats: [{ shopId: "10000", role: "admin" }] };
const estimator: ShopSwitchActor = { userId: "est", softwareOwner: false, seats: [{ shopId: "10000", role: "estimator" }] };
const softwareOwner: ShopSwitchActor = { userId: "soft", softwareOwner: true, seats: [{ shopId: "10000", role: "viewer" }] };

describe("shop switch rule", () => {
  it("keeps the seat shop when no preference is set", () => {
    assert.equal(
      chooseShopSeat([
        { shopId: "empty", employeeId: 2, hasData: false },
        { shopId: "busy", employeeId: 1, hasData: true },
      ])?.shopId,
      "busy",
    );
    assert.equal(
      resolvedShopId({
        preferred: "",
        softwareOwner: true,
        seats: [{ shopId: "only-shop", role: "owner" }],
        chosenShopId: "only-shop",
        userId: "u",
        companyShopIds: ["other-shop"],
      }),
      "only-shop",
    );
    assert.equal(
      resolvedShopId({
        preferred: "   ",
        softwareOwner: false,
        seats: [{ shopId: "only-shop", role: "estimator" }],
        chosenShopId: "only-shop",
        userId: "u",
        companyShopIds: ["10001"],
      }),
      "only-shop",
    );
    assert.equal(
      chooseShopSeat([
        { shopId: "sample-owner", employeeId: 9, hasData: true },
        { shopId: "10001", employeeId: 2, hasData: false },
      ])?.shopId,
      "10001",
    );
    assert.equal(chooseShopSeat([{ shopId: "sample-lexington", employeeId: 1, hasData: true }]), null);
    assert.equal(
      resolvedShopId({
        preferred: "",
        softwareOwner: true,
        seats: [{ shopId: "sample-owner", role: "owner" }],
        chosenShopId: null,
        userId: "doug",
        companyShopIds: [MAIN_COMPANY_SHOP_ID, "10001"],
      }),
      MAIN_COMPANY_SHOP_ID,
    );
    assert.equal(
      resolvedShopId({
        preferred: "sample-owner",
        softwareOwner: false,
        seats: [{ shopId: "10001", role: "estimator" }],
        chosenShopId: "10001",
        userId: "est",
        companyShopIds: ["10000", "10001", "sample-owner"],
      }),
      "10001",
    );
    assert.deepEqual(allowedShopIds(["sample-owner", "10000"], ["dindustri-lab", "10001"]), ["10000", "10001"]);
  });

  it("honors a preference only for an owner, an admin, or the software owner", () => {
    assert.equal(maySwitchShop(owner), true);
    assert.equal(mayAddShop(owner), true);
    assert.equal(maySwitchShop(admin), true);
    assert.equal(mayAddShop(admin), false);
    assert.equal(maySwitchShop(estimator), false);
    assert.equal(mayAddShop(estimator), false);
    assert.equal(maySwitchShop(softwareOwner), true);
    assert.equal(mayAddShop(softwareOwner), true);
    const base = {
      seats: [{ shopId: "10000", role: "estimator" }],
      chosenShopId: "10000",
      userId: "est",
      companyShopIds: ["10000", "10001"],
    };
    assert.equal(resolvedShopId({ ...base, preferred: "10001", softwareOwner: false }), "10000");
    assert.equal(resolvedShopId({ ...base, preferred: "10001", softwareOwner: true }), "10001");
    assert.equal(
      resolvedShopId({
        preferred: "10001",
        softwareOwner: false,
        seats: [{ shopId: "10000", role: "admin" }],
        chosenShopId: "10000",
        userId: "admin",
        companyShopIds: ["10000", "10001"],
      }),
      "10001",
    );
    assert.equal(
      resolvedShopId({
        preferred: "missing",
        softwareOwner: false,
        seats: [{ shopId: "10000", role: "owner" }],
        chosenShopId: "10000",
        userId: "owner",
        companyShopIds: ["10000", "10001"],
      }),
      "10000",
    );
  });

  it("lists company shops and seats, with the company name on the shared id", () => {
    assert.deepEqual(allowedShopIds(["10001", "10000", ""], ["10000", "seat-only"]), ["10001", "10000", "seat-only"]);
    const shops = switchChoices({
      companies: [
        { name: "North Co", shopId: "10000" },
        { name: "South Co", shopId: "10001" },
      ],
      seats: [{ shopId: "10000" }, { shopId: "seat-only" }],
      current: "10001",
    });
    const byId = new Map(shops.map((shop) => [shop.shopId, shop]));
    assert.equal(shops.length, 3);
    assert.equal(byId.get("10000")?.name, "North Co");
    assert.equal(byId.get("10000")?.current, false);
    assert.equal(byId.get("10001")?.name, "South Co");
    assert.equal(byId.get("10001")?.current, true);
    assert.equal(byId.get("seat-only")?.name, "");
  });
});

type Pg = {
  exec: (sql: string) => Promise<unknown>;
  query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  transaction: <T>(fn: (tx: Pg) => Promise<T>) => Promise<T>;
};

function queryOf(run: Pg["query"]): Q {
  return async function query<T>(text: string, params?: unknown[]): Promise<T[]> {
    const res = await run<T>(text, params);
    return res.rows;
  };
}

async function openDb(): Promise<{ db: Pg; q: Q }> {
  const { PGlite } = await import("@electric-sql/pglite");
  const db = new PGlite() as unknown as Pg;
  await db.exec(`
    create table company (
      id int primary key,
      name text not null default '',
      shop_id text not null default ''
    );
    create table user_prefs (
      user_id text primary key,
      temp_unit text not null default 'F'
    );
    create table office_locations (
      id serial primary key,
      shop_id text not null,
      name text not null,
      code text,
      address_line1 text not null default '',
      address_line2 text not null default '',
      city text not null default '',
      region text not null default '',
      postal_code text not null default '',
      country text not null default '',
      phone text not null default '',
      email text,
      time_zone text,
      is_main boolean not null default false,
      active boolean not null default true,
      sort_order int not null default 0,
      show_on_estimate boolean not null default false,
      tax_pct double precision not null default 0.0825,
      created_by text not null default '',
      created_at timestamptz not null default now(),
      updated_by text not null default '',
      updated_at timestamptz not null default now()
    );
    create table shop_mfa_step (
      id text primary key,
      user_id text not null,
      action text not null,
      scope text not null default '',
      method text not null,
      challenge_id text not null default '',
      expires_at timestamptz not null,
      used_at timestamptz,
      created_at timestamptz not null default now()
    );
    create table shop_mfa_hold (
      user_id text not null,
      action text not null,
      scope text not null default '',
      expires_at timestamptz not null,
      primary key (user_id, action, scope)
    );
  `);
  const up = read("migrations/0264_active_shop.sql");
  await db.exec(up);
  await db.exec(up);
  await db.exec(read("migrations/0262_company_map.sql"));
  await db.exec(`
    do $$ begin
      if not exists (select 1 from pg_roles where rolname = 'company_map_rls') then
        create role company_map_rls nologin nosuperuser nobypassrls;
      end if;
    end $$;
    grant usage on schema public to company_map_rls;
    grant select on office_locations, company_map_geo to company_map_rls;
  `);
  return { db, q: queryOf(db.query.bind(db)) };
}

async function see(db: Pg, shopId: string, userId: string) {
  await db.exec("begin");
  try {
    await db.exec("set local role company_map_rls");
    await db.query(`select set_config('crok.shop_id', $1, true), set_config('crok.user_id', $2, true)`, [shopId, userId]);
    const query = queryOf(db.query.bind(db));
    const mapQuery = { query };
    const officeRows = await listOfficesFor(query, { shopId, users: [userId] });
    const geo = await readGeo(mapQuery, shopId);
    const otherId = shopId === "10000" ? "10001" : "10000";
    const other = await readGeo(mapQuery, otherId);
    const places = await readOffices(mapQuery, shopId, geo);
    await db.exec("commit");
    return {
      offices: officeRows.map((office) => office.name),
      places: places.map((place) => ({ name: place.name, lat: place.lat })),
      pins: [...geo.keys()].sort(),
      otherPins: other.size,
    };
  } catch (err) {
    try {
      await db.exec("rollback");
    } catch {
      /* already closed */
    }
    throw err;
  }
}

async function looking(db: Pg, q: Q, actor: ShopSwitchActor, chosenShopId: string) {
  const preferred = await readPreferredShopId(q, actor.userId);
  const companies = await companyShopIds(q);
  const shopId = resolvedShopId({
    preferred,
    softwareOwner: actor.softwareOwner,
    seats: actor.seats,
    chosenShopId,
    userId: actor.userId,
    companyShopIds: companies,
  });
  return { shopId, ...(await see(db, shopId, actor.userId)) };
}

describe("owner switches shops", () => {
  it("shows only the active shop's offices and map pins", async () => {
    const { db, q } = await openDb();
    await q(
      `insert into company (id, name, shop_id) values (1, 'North Co', '10000'), (2, 'South Co', '10001')`,
    );
    const offices = await q<{ id: number; shop_id: string }>(
      `insert into office_locations (shop_id, name, is_main, city) values
         ('10000', 'North yard', true, 'Louisville'),
         ('10001', 'South yard', true, 'Lexington'),
         ('stray', 'Stray yard', true, 'Other')
       returning id, shop_id`,
    );
    for (const office of offices) {
      const lat = office.shop_id === "10000" ? 38.2 : office.shop_id === "10001" ? 38.1 : 38.0;
      await q(
        `insert into company_map_geo (shop_id, kind, ref, lat, lng, address, source, status, updated_by)
         values ($1, 'office', $2, $3, -85.7, $4, 'manual', 'found', 'owner')`,
        [office.shop_id, String(office.id), lat, office.shop_id],
      );
    }

    const first = await looking(db, q, owner, "10000");
    assert.equal(first.shopId, "10000");
    assert.deepEqual(first.offices, ["North yard"]);
    assert.equal(first.places[0]?.name, "North yard");
    assert.ok(Math.abs((first.places[0]?.lat ?? 0) - 38.2) < 0.001);
    assert.equal(first.pins.length, 1);
    assert.equal(first.otherPins, 0);
    assert.equal(first.offices.includes("South yard"), false);
    assert.equal(first.offices.includes("Stray yard"), false);

    await setActiveShopFor(q, owner, "10001");
    const south = await looking(db, q, owner, "10000");
    assert.equal(south.shopId, "10001");
    assert.deepEqual(south.offices, ["South yard"]);
    assert.equal(south.places[0]?.name, "South yard");
    assert.ok(Math.abs((south.places[0]?.lat ?? 0) - 38.1) < 0.001);
    assert.equal(south.pins.length, 1);
    assert.equal(south.otherPins, 0);

    await setActiveShopFor(q, owner, "10000");
    const north = await looking(db, q, owner, "10000");
    assert.equal(north.shopId, "10000");
    assert.deepEqual(north.offices, ["North yard"]);
    assert.equal(north.places[0]?.lat, 38.2);
  });

  it("refuses a switch or an add from someone who is not an owner or admin", async () => {
    const { q } = await openDb();
    await q(`insert into company (id, name, shop_id) values (1, 'North Co', '10000'), (2, 'South Co', '10001')`);
    await q(`insert into user_prefs (user_id, temp_unit, active_shop_id) values ('est', 'F', '10001')`);
    assert.equal(
      resolvedShopId({
        preferred: await readPreferredShopId(q, "est"),
        softwareOwner: false,
        seats: estimator.seats,
        chosenShopId: "10000",
        userId: "est",
        companyShopIds: await companyShopIds(q),
      }),
      "10000",
    );
    await assert.rejects(setActiveShopFor(q, estimator, "10001"), new Error(SWITCH_DENIED));
    const still = await q<{ active_shop_id: string }>(`select active_shop_id from user_prefs where user_id = 'est'`);
    assert.equal(still[0]?.active_shop_id, "10001");
    await assert.rejects(
      addCompanyShopFor(q, estimator, { name: "Nope", shopId: "10002" }, DEMO, ""),
      new Error(ADD_SHOP_DENIED),
    );
    const names = await q<{ name: string }>(`select name from company order by id`);
    assert.deepEqual(names.map((row) => row.name), ["North Co", "South Co"]);
  });

  it("lets an admin switch and stops them from adding", async () => {
    const { db, q } = await openDb();
    await q(`insert into company (id, name, shop_id) values (1, 'North Co', '10000'), (2, 'South Co', '10001')`);
    await q(
      `insert into office_locations (shop_id, name, is_main) values ('10000', 'North yard', true), ('10001', 'South yard', true)`,
    );
    await setActiveShopFor(q, admin, "10001");
    const seen = await looking(db, q, admin, "10000");
    assert.equal(seen.shopId, "10001");
    assert.deepEqual(seen.offices, ["South yard"]);
    await assert.rejects(addCompanyShopFor(q, admin, { name: "West", shopId: "10002" }, DEMO, ""), new Error(ADD_SHOP_DENIED));
  });

  it("rejects a duplicate shop id and leaves company row 1 alone", async () => {
    const { db, q } = await openDb();
    await q(`insert into company (id, name, shop_id) values (1, 'North Co', '10000')`);
    await assert.rejects(addCompanyShopFor(q, owner, { name: "Copy", shopId: "10000" }, DEMO, ""), new Error(SHOP_ID_TAKEN));
    await assert.rejects(addCompanyShopFor(q, owner, { name: "Copy", shopId: " 10000 " }, DEMO, ""), new Error(SHOP_ID_TAKEN));
    await assert.rejects(addCompanyShopFor(q, owner, { name: "Copy", shopId: "bad id" }, DEMO, ""), new Error(SHOP_ID_FORMAT));
    const added = await addCompanyShopFor(q, softwareOwner, { name: "West Co", shopId: "West-1" }, DEMO, "");
    assert.equal(added.shopId, "West-1");
    assert.notEqual(added.id, 1);
    await assert.rejects(addCompanyShopFor(q, owner, { name: "Again", shopId: "west-1" }, DEMO, ""), new Error(SHOP_ID_TAKEN));
    const row1 = await q<{ name: string; shop_id: string }>(`select name, shop_id from company where id = 1`);
    assert.equal(row1[0]?.name, "North Co");
    assert.equal(row1[0]?.shop_id, "10000");
    const west = await looking(db, q, { ...owner, softwareOwner: false }, "10000");
    assert.equal(west.shopId, "10000");
    await setActiveShopFor(q, owner, "West-1");
    const moved = await looking(db, q, owner, "10000");
    assert.equal(moved.shopId, "West-1");
    assert.deepEqual(moved.offices, []);
    assert.deepEqual(moved.places, []);

    await q(
      `insert into shop_mfa_step (id, user_id, action, scope, method, expires_at)
       values ('grant-dup', 'owner', 'company.add-shop', '10000', 'passkey', now() + interval '10 minutes')`,
    );
    await assert.rejects(() =>
      db.transaction(async (tx) => {
        const tq = queryOf(tx.query.bind(tx));
        await addCompanyShopFor(tq, owner, { name: "Dup", shopId: "10000" }, LOCAL, "grant-dup");
      }),
    );
    const spent = await q<{ used_at: string | null }>(`select used_at from shop_mfa_step where id = 'grant-dup'`);
    assert.equal(spent[0]?.used_at ?? null, null);
    const count = await q<{ n: number }>(`select count(*)::int as n from company`);
    assert.equal(Number(count[0]?.n), 2);
  });

  it("lets an owner rename a shop without changing its shop id", async () => {
    const { q } = await openDb();
    await q(`insert into company (id, name, shop_id) values (1, 'North Co,.', '10000'), (2, 'SECOND', '10001')`);
    await assert.rejects(
      renameCompanyShopFor(q, estimator, { id: 1, name: "Nope" }),
      new Error(RENAME_SHOP_DENIED),
    );
    await assert.rejects(
      renameCompanyShopFor(q, admin, { id: 2, name: "Nope" }),
      new Error(RENAME_SHOP_DENIED),
    );
    await assert.rejects(renameCompanyShopFor(q, owner, { id: 1, name: "  " }), new Error(SHOP_NAME_REQUIRED));
    await assert.rejects(renameCompanyShopFor(q, owner, { id: 99, name: "Missing" }), new Error(SHOP_NOT_LISTED));
    const first = await renameCompanyShopFor(q, owner, { id: 1, name: "Northstar Controls Inc." });
    assert.equal(first.id, 1);
    assert.equal(first.name, "Northstar Controls Inc.");
    assert.equal(first.shopId, "10000");
    const second = await renameCompanyShopFor(q, softwareOwner, { id: 2, name: "Second Company" });
    assert.equal(second.name, "Second Company");
    assert.equal(second.shopId, "10001");
    const rows = await q<{ id: number; name: string; shop_id: string }>(`select id, name, shop_id from company order by id`);
    assert.deepEqual(
      rows.map((row) => [Number(row.id), row.name, row.shop_id]),
      [
        [1, "Northstar Controls Inc.", "10000"],
        [2, "Second Company", "10001"],
      ],
    );
  });

  it("keeps a one-shop install on that shop when nobody has picked one", async () => {
    const { db, q } = await openDb();
    await q(`insert into company (id, name, shop_id) values (1, 'Only Co', 'only-shop')`);
    const offices = await q<{ id: number; shop_id: string }>(
      `insert into office_locations (shop_id, name, is_main) values
         ('only-shop', 'Main', true),
         ('stray', 'Other', true)
       returning id, shop_id`,
    );
    for (const office of offices) {
      await q(
        `insert into company_map_geo (shop_id, kind, ref, lat, lng, address, source, status, updated_by)
         values ($1, 'office', $2, 38.2, -85.7, $1, 'manual', 'found', 'owner')`,
        [office.shop_id, String(office.id)],
      );
    }
    const seen = await looking(
      db,
      q,
      { userId: "owner", softwareOwner: false, seats: [{ shopId: "only-shop", role: "owner" }] },
      "only-shop",
    );
    assert.equal(seen.shopId, "only-shop");
    assert.deepEqual(seen.offices, ["Main"]);
    assert.equal(seen.places[0]?.name, "Main");
    assert.equal(seen.pins.length, 1);
    const stray = await see(db, "only-shop", "owner");
    assert.equal(stray.offices.includes("Other"), false);
    const hidden = await see(db, "stray", "owner");
    assert.deepEqual(hidden.offices, ["Other"]);
    assert.equal(hidden.places[0]?.name, "Other");
  });
});

describe("shop switch wiring", () => {
  it("migration 0264 is additive and the down file drops only the preference", async () => {
    const up = read("migrations/0264_active_shop.sql");
    const down = read("migrations/down/0264_active_shop.sql");
    assert.match(up, /active_shop_id/);
    assert.match(up, /company_shop_id_lower_uidx/);
    assert.doesNotMatch(up, /insert into company/i);
    assert.doesNotMatch(up, /update company/i);
    assert.match(down, /drop column if exists active_shop_id/);
    assert.match(down, /drop index if exists company_shop_id_lower_uidx/);
    const { db, q } = await openDb();
    await q(`insert into company (id, name, shop_id) values (1, 'Kept', 'kept')`);
    await db.exec(down);
    const cols = await q<{ n: string | null }>(
      `select column_name as n from information_schema.columns
        where table_schema = 'public' and table_name = 'user_prefs' and column_name = 'active_shop_id'`,
    );
    assert.equal(cols[0]?.n ?? null, null);
    const row = await q<{ name: string; shop_id: string }>(`select name, shop_id from company where id = 1`);
    assert.equal(row[0]?.name, "Kept");
    assert.equal(row[0]?.shop_id, "kept");
  });

  it("wires the seat rule, the step-up, and the header text", () => {
    const access = read("src/lib/access.ts");
    const server = read("src/lib/shop-switch.ts");
    const add = read("src/lib/shop-switch-add.ts");
    const settings = read("src/components/company-settings.tsx");
    const shops = read("src/components/company-shops.tsx");
    const switcher = read("src/components/shop-switcher.tsx");
    const shell = read("src/components/app-shell.tsx");
    const mobile = read("src/components/nav-rail.tsx");
    const company = read("src/lib/company.ts");
    const map = read("src/lib/company-map.ts");
    const guard = read("src/lib/job-guard.ts");
    const testShop = read("src/lib/test-shop-core.ts");
    assert.match(access, /if \(!preferred \|\| !maySwitchShop/);
    assert.match(access, /return fallback/);
    assert.match(access, /resolvedShopId\(/);
    assert.match(access, /chooseShopSeat\(seats\)/);
    assert.match(company, /where id = 1/);
    assert.match(map, /shopIdFor\(userId\)/);
    assert.match(map, /withShopScope\(who\.shopId/);
    assert.match(guard, /shopIdFor\(userId\)/);
    assert.equal((server.match(/createServerFn\(/g) ?? []).length, 5);
    assert.equal((server.match(/\.middleware\(\[authMiddleware\]\)/g) ?? []).length, 5);
    assert.match(add, /commitMajorStep\(/);
    assert.match(add, /company\.add-shop/);
    assert.match(add, /mayAddShop\(actor\)/);
    assert.match(settings, /CompanyShops/);
    assert.match(settings, /canManage/);
    assert.match(shops, /Add shop/);
    assert.match(shops, /StepUpButton/);
    assert.match(shops, /action="company.add-shop"/);
    assert.match(shops, /Use this shop/);
    assert.match(shops, /label: "Edit"/);
    assert.match(shops, /renameCompanyShop/);
    assert.match(shops, /The shop id cannot be changed here/);
    assert.match(shops, /<Dialog/);
    assert.match(shops, /<ContextMenu/);
    assert.match(shell, /<ShopSwitcher \/>/);
    assert.match(mobile, /<ShopSwitcher compact \/>/);
    assert.match(switcher, /data-testid="shop-switcher-name"/);
    assert.match(switcher, />Current</);
    assert.match(testShop, /refused_production/);
    assert.match(testShop, /this CROK instance is production/);
  });

  it("keeps the Add shop dialog compact, with stacked labels and a visible disabled button", () => {
    const shops = read("src/components/company-shops.tsx");
    assert.match(shops, /add-shop-dialog/);
    assert.match(shops, /placeholder="Second Company"/);
    assert.match(shops, /placeholder="10001"/);
    assert.match(shops, /SHOP_ID_FORMAT/);
    assert.match(shops, />\s*Cancel\s*</);
    assert.match(shops, /disabled:opacity-100/);
    assert.match(shops, /border-dashed/);
    assert.match(shops, /Add shop \(needs name and id\)/);
    assert.match(shops, /onSubmit=/);
    const dialog = shops.slice(shops.indexOf("function AddShopDialog"));
    assert.equal(dialog.includes("overflow-auto"), false);
    assert.equal(dialog.includes("overflow-y-auto"), false);
  });

  it("aligns the Shops list in Name, Shop id, and actions columns", () => {
    const shops = read("src/components/company-shops.tsx");
    const list = shops.slice(0, shops.indexOf("function AddShopDialog"));
    assert.match(list, /data-testid="company-shops-table"/);
    assert.match(list, /<table/);
    assert.match(list, />\s*Name\s*</);
    assert.match(list, />\s*Shop id\s*</);
    assert.match(list, /font-mono text-xs tabular-nums/);
    assert.match(list, />Current</);
    assert.match(list, />\s*…\s*</);
    assert.match(list, /label: "Edit"/);
    assert.equal(list.includes("flex w-fit flex-col gap-1"), false);
  });
});
