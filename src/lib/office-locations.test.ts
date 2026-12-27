/**
 * Office locations: shop isolation, one main office, archive while referenced,
 * backfill that fills blanks only, and owner/admin edits.
 */
import { before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Query } from "./accounting-core.ts";
import { JOB_NOT_IN_SHOP_MESSAGE, JOB_VIEW_ONLY_MESSAGE } from "./job-guard-core.ts";
import { scopeFrom, type ShopActor } from "./job-shop-actions.ts";
import {
  OFFICE_ARCHIVE_MAIN,
  OFFICE_EDIT_DENIED,
  OFFICE_MAIN_RETRY,
  OFFICE_NOT_IN_SHOP,
  archiveOfficeFor,
  assignDefaultHomeOffice,
  assignDefaultJobOffice,
  canEditOffices,
  createOfficeFor,
  ensureMainOffice,
  isRealShop,
  listOfficesFor,
  listPeopleHomeFor,
  normalizeOfficeInput,
  officeArchiveReferencedMessage,
  reorderOfficesFor,
  setHomeOfficeFor,
  setJobOfficeFor,
  setMainOfficeFor,
  writeJobOfficeFor,
  updateOfficeFor,
  myOfficeTimeZoneFor,
} from "./office-locations-core.ts";

const migration = readFileSync(join(import.meta.dirname, "..", "..", "migrations", "0103_office_locations.sql"), "utf8");
const zoneMigration = readFileSync(join(import.meta.dirname, "..", "..", "migrations", "0113_office_time_zone.sql"), "utf8");
const showMigration = readFileSync(join(import.meta.dirname, "..", "..", "migrations", "0177_office_show_on_estimate.sql"), "utf8");
const cleanup = readFileSync(join(import.meta.dirname, "..", "..", "migrations", "0105_office_locations_real_shops.sql"), "utf8");
const server = readFileSync(join(import.meta.dirname, "office-locations.ts"), "utf8");

async function rejected(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
  throw new Error("expected a refusal");
}

const owner = (): ShopActor => ({ role: "owner", isOwner: true, isDeveloper: false });
const admin = (): ShopActor => ({ role: "admin", isOwner: false, isDeveloper: false, access: { job: "edit" } });
const viewer = (): ShopActor => ({ role: "viewer", isOwner: false, isDeveloper: false });
const developer = (): ShopActor => ({ role: "developer", isOwner: false, isDeveloper: true, platformDeveloper: true });

describe("office input and who may edit", () => {
  it("requires a name and a short code of letters, digits, or dashes", () => {
    assert.equal(normalizeOfficeInput({ name: "  Lexington  ", code: " lex-1 " }).code, "lex-1");
    assert.equal(normalizeOfficeInput({ name: "Lexington", code: "" }).code, null);
    assert.throws(() => normalizeOfficeInput({ name: "   " }), /name/);
    assert.throws(() => normalizeOfficeInput({ name: "Lexington", code: "no spaces" }), /short code/);
    assert.throws(() => normalizeOfficeInput({ name: "Lexington", code: "12345678901" }), /short code/);
    assert.throws(() => normalizeOfficeInput({ name: "Lexington", email: "not-an-email" }), /email/);
    assert.equal(normalizeOfficeInput({ name: "Lexington" }).timeZone, "America/New_York");
    assert.equal(normalizeOfficeInput({ name: "Lexington", timeZone: " America/Chicago " }).timeZone, "America/Chicago");
    assert.throws(() => normalizeOfficeInput({ name: "Lexington", timeZone: "Not/AZone" }), /time zone/);
  });

  it("lets the owner and the admin edit, and nobody else", () => {
    assert.equal(canEditOffices(owner()), true);
    assert.equal(canEditOffices(admin()), true);
    assert.equal(canEditOffices({ role: "owner", isOwner: false }), true);
    assert.equal(canEditOffices(viewer()), false);
    assert.equal(canEditOffices(developer()), false);
    assert.equal(canEditOffices({ role: "it_admin", isOwner: false }), false);
    assert.equal(canEditOffices({ role: "estimator", isOwner: false }), false);
  });

  it("every office server function is signed in and shop-scoped", () => {
    assert.match(server, /shopAccessFor/);
    assert.match(server, /shopUsersFor/);
    assert.match(server, /scopeFrom/);
    assert.doesNotMatch(server, /BOSS/);
    const fns = [...server.matchAll(/export const (\w+) = createServerFn/g)].map((m) => m[1]);
    assert.ok(fns.length >= 8, fns.join(","));
    for (const fn of fns) {
      const start = server.indexOf(`export const ${fn} = createServerFn`);
      const next = server.indexOf("export const ", start + 10);
      const body = server.slice(start, next < 0 ? undefined : next);
      assert.match(body, /\.middleware\(\[authMiddleware\]\)/, fn);
    }
    const setMain = server.slice(server.indexOf("export const setMainOfficeLocation"));
    assert.match(setMain, /withTransaction/);
  });
});

describe("shops stay apart, one main, archive, owner and admin", () => {
  let q: Query;
  let mainA: number;
  let branch: number;
  let mainB: number;
  let ada: number;
  let jobA: number;
  let jobB: number;

  const scopeA = () => scopeFrom(owner(), "shop-a", ["ada"]);
  const scopeB = () => scopeFrom(owner(), "shop-b", ["bea"]);

  before(async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    q = async <T>(text: string, params: unknown[] = []) => (await db.query<T>(text, params)).rows;
    await db.exec(`
      create table employees (
        id serial primary key,
        shop_id text not null,
        user_id text,
        name text not null,
        role text not null default 'estimator',
        active boolean not null default true
      );
      create table field_jobs (
        id serial primary key,
        user_id text not null,
        shop_id text,
        number text not null,
        name text not null default ''
      );
    `);
    await db.exec(migration);
    await db.exec(zoneMigration);
    await db.exec(showMigration);
    await db.exec(`alter table office_locations add column if not exists tax_pct double precision not null default 0.0825`);
    ada = (await q<{ id: number }>(
      `insert into employees (shop_id, user_id, name, role) values ('shop-a', 'ada', 'Ada', 'admin') returning id`,
    ))[0].id;
    await q(`insert into employees (shop_id, user_id, name, role) values ('shop-b', 'bea', 'Bea', 'owner')`);
    jobA = (await q<{ id: number }>(
      `insert into field_jobs (user_id, shop_id, number, name) values ('ada', 'shop-a', '2026-000001', 'Mill') returning id`,
    ))[0].id;
    jobB = (await q<{ id: number }>(
      `insert into field_jobs (user_id, shop_id, number, name) values ('bea', 'shop-b', '2026-000001', 'Other') returning id`,
    ))[0].id;
    // Shops were created after the migration, so give each one a main office the way a new shop does.
    const a = await createOfficeFor(q, owner(), scopeA(), "ada", { name: "Main office", city: "Lexington" });
    const b = await createOfficeFor(q, owner(), scopeB(), "bea", { name: "Main office", city: "Louisville" });
    mainA = a.id;
    mainB = b.id;
    await assignDefaultHomeOffice(q, ada, "shop-a", "ada");
    await assignDefaultJobOffice(q, jobA, "shop-a", "ada");
  });

  it("another shop cannot read or write an office", async () => {
    const mine = await listOfficesFor(q, scopeA());
    assert.ok(mine.every((o) => o.shopId === "shop-a"));
    assert.equal(mine.some((o) => o.id === mainB), false);
    await assert.rejects(updateOfficeFor(q, owner(), scopeA(), "ada", mainB, { name: "Stolen" }), new RegExp(OFFICE_NOT_IN_SHOP));
    await assert.rejects(archiveOfficeFor(q, owner(), scopeA(), "ada", mainB), new RegExp(OFFICE_NOT_IN_SHOP));
    await assert.rejects(setMainOfficeFor(q, owner(), scopeA(), "ada", mainB), new RegExp(OFFICE_NOT_IN_SHOP));
    await assert.rejects(reorderOfficesFor(q, owner(), scopeA(), "ada", [mainB]), new RegExp(OFFICE_NOT_IN_SHOP));
    await assert.rejects(setHomeOfficeFor(q, owner(), scopeB(), "bea", ada, mainB), /not on this shop/);
    await assert.rejects(
      setJobOfficeFor(q, owner(), scopeA(), "ada", jobB, mainA),
      new RegExp(JOB_NOT_IN_SHOP_MESSAGE),
    );
    const still = await q<{ city: string }>(`select city from office_locations where id = $1`, [mainB]);
    assert.equal(still[0].city, "Louisville");
    await q(`update field_jobs set office_id = $2 where id = $1`, [jobB, mainB]);
    const missing = await rejected(writeJobOfficeFor(q, scopeA(), 999999, null));
    const foreign = await rejected(writeJobOfficeFor(q, scopeA(), jobB, null));
    assert.equal(missing, JOB_NOT_IN_SHOP_MESSAGE);
    assert.equal(foreign, missing);
    const kept = await q<{ office_id: number | null }>(`select office_id from field_jobs where id = $1`, [jobB]);
    assert.equal(Number(kept[0].office_id), mainB);
    await writeJobOfficeFor(q, scopeB(), jobB, null);
    const cleared = await q<{ office_id: number | null }>(`select office_id from field_jobs where id = $1`, [jobB]);
    assert.equal(cleared[0].office_id, null);
  });

  it("keeps exactly one main office and switches it", async () => {
    branch = (await createOfficeFor(q, admin(), scopeA(), "ada", { name: "Branch", code: "BR-1" })).id;
    const rows = await listOfficesFor(q, scopeA());
    assert.equal(rows.filter((o) => o.isMain).length, 1);
    assert.equal(rows.find((o) => o.id === branch)?.isMain, false);
    await setMainOfficeFor(q, admin(), scopeA(), "ada", branch);
    const after = await listOfficesFor(q, scopeA());
    assert.deepEqual(
      after.filter((o) => o.isMain).map((o) => o.id),
      [branch],
    );
    await assert.rejects(
      q(`update office_locations set is_main = true where shop_id = 'shop-a'`),
      /office_locations_one_main_uq|unique|duplicate/i,
    );
    await setMainOfficeFor(q, owner(), scopeA(), "ada", mainA);
    const spare = (await createOfficeFor(q, admin(), scopeA(), "ada", { name: "Spare" })).id;
    await setMainOfficeFor(q, admin(), scopeA(), "ada", spare);
    const raced = await Promise.allSettled([
      setMainOfficeFor(q, admin(), scopeA(), "ada", branch),
      setMainOfficeFor(q, owner(), scopeA(), "ada", mainA),
    ]);
    for (const result of raced) {
      if (result.status === "rejected") {
        const message = result.reason instanceof Error ? result.reason.message : String(result.reason);
        assert.equal(message, OFFICE_MAIN_RETRY);
      }
    }
    const now = await listOfficesFor(q, scopeA());
    assert.equal(now.filter((o) => o.isMain).length, 1);
    await setMainOfficeFor(q, owner(), scopeA(), "ada", mainA);
    const restored = await listOfficesFor(q, scopeA());
    assert.deepEqual(
      restored.filter((o) => o.isMain).map((o) => o.id),
      [mainA],
    );
  });

  it("a main-office unique conflict asks the person to try again", async () => {
    const conflict = Object.assign(
      new Error('duplicate key value violates unique constraint "office_locations_one_main_uq"'),
      { code: "23505", constraint: "office_locations_one_main_uq" },
    );
    const throwing: Query = async (text, params) => {
      if (/for update/i.test(text)) throw conflict;
      return q(text, params);
    };
    await assert.rejects(setMainOfficeFor(throwing, admin(), scopeA(), "ada", branch), new RegExp(OFFICE_MAIN_RETRY));
  });

  it("lists home offices for this shop only", async () => {
    const people = await listPeopleHomeFor(q, scopeA());
    assert.ok(people.some((p) => p.id === ada));
    assert.equal(people.some((p) => p.name === "Bea"), false);
  });

  it("names how many people and jobs still use an office", () => {
    assert.equal(officeArchiveReferencedMessage(4, 3), "Used by 4 people and 3 jobs.");
    assert.equal(officeArchiveReferencedMessage(1, 0), "Used by 1 person.");
  });

  it("refuses a second office with the same name or code, ignoring case", async () => {
    await assert.rejects(createOfficeFor(q, owner(), scopeA(), "ada", { name: "branch" }), /name/);
    await assert.rejects(createOfficeFor(q, owner(), scopeA(), "ada", { name: "Yard", code: "br-1" }), /code/);
  });

  it("blocks archive while a person or a job points at the office, and keeps the row", async () => {
    await setHomeOfficeFor(q, admin(), scopeA(), "ada", ada, branch);
    await assert.rejects(archiveOfficeFor(q, admin(), scopeA(), "ada", branch), /Used by 1 person\./);
    await setHomeOfficeFor(q, admin(), scopeA(), "ada", ada, mainA);
    await setJobOfficeFor(q, admin(), scopeA(), "ada", jobA, branch);
    await assert.rejects(archiveOfficeFor(q, owner(), scopeA(), "ada", branch), /Used by 1 job\./);
    await setJobOfficeFor(q, owner(), scopeA(), "ada", jobA, mainA);
    await assert.rejects(archiveOfficeFor(q, owner(), scopeA(), "ada", mainA), new RegExp(OFFICE_ARCHIVE_MAIN));
    const archived = await archiveOfficeFor(q, admin(), scopeA(), "ada", branch);
    assert.equal(archived.active, false);
    const listed = await listOfficesFor(q, scopeA());
    assert.equal(listed.some((o) => o.id === branch && o.active === false), true);
    const home = await q<{ home_office_id: number }>(`select home_office_id from employees where id = $1`, [ada]);
    assert.equal(Number(home[0].home_office_id), mainA);
  });

  it("a viewer and a developer cannot edit; an owner and an admin can", async () => {
    await assert.rejects(createOfficeFor(q, viewer(), scopeA(), "vie", { name: "Nope" }), new RegExp(OFFICE_EDIT_DENIED));
    await assert.rejects(
      updateOfficeFor(q, developer(), scopeA(), "dev", mainA, { name: "Main office" }),
      new RegExp(OFFICE_EDIT_DENIED),
    );
    await assert.rejects(setJobOfficeFor(q, viewer(), scopeA(), "vie", jobA, mainA), new RegExp(JOB_VIEW_ONLY_MESSAGE));
    const renamed = await updateOfficeFor(q, admin(), scopeA(), "ada", mainA, { name: "Main office", city: "Lexington" });
    assert.equal(renamed.city, "Lexington");
    const added = await createOfficeFor(q, owner(), scopeA(), "ada", { name: "Yard" });
    assert.equal(added.isMain, false);
    assert.equal(added.shopId, "shop-a");
    assert.equal(added.showOnEstimate, false);
  });

  it("keeps show on estimate off until an owner or admin saves it on", async () => {
    assert.match(showMigration, /show_on_estimate boolean not null default false/);
    assert.doesNotMatch(showMigration, /0156_/);
    const made = await createOfficeFor(q, owner(), scopeA(), "ada", { name: "Show office" });
    assert.equal(made.showOnEstimate, false);
    const on = await updateOfficeFor(q, admin(), scopeA(), "ada", made.id, {
      name: "Show office",
      showOnEstimate: true,
    });
    assert.equal(on.showOnEstimate, true);
    const kept = await updateOfficeFor(q, admin(), scopeA(), "ada", made.id, { name: "Show office renamed" });
    assert.equal(kept.name, "Show office renamed");
    assert.equal(kept.showOnEstimate, true);
    const off = await updateOfficeFor(q, owner(), scopeA(), "ada", made.id, {
      name: "Show office renamed",
      showOnEstimate: false,
    });
    assert.equal(off.showOnEstimate, false);
    await assert.rejects(
      updateOfficeFor(q, viewer(), scopeA(), "vie", made.id, { name: "Show office renamed", showOnEstimate: true }),
      new RegExp(OFFICE_EDIT_DENIED),
    );
    await assert.rejects(
      updateOfficeFor(q, developer(), scopeA(), "dev", made.id, { name: "Show office renamed", showOnEstimate: true }),
      new RegExp(OFFICE_EDIT_DENIED),
    );
    const still = await listOfficesFor(q, scopeA());
    assert.equal(still.find((o) => o.id === made.id)?.showOnEstimate, false);
    assert.match(server, /showOnEstimate: z\.boolean\(\)\.optional\(\)/);
  });

  it("a new person or job with a blank office gets the main office, and a filled one stays", async () => {
    const kept = (await q<{ id: number }>(
      `insert into employees (shop_id, user_id, name, home_office_id) values ('shop-a', 'cam', 'Cam', $1) returning id`,
      [mainA],
    ))[0].id;
    const blank = (await q<{ id: number }>(
      `insert into employees (shop_id, user_id, name) values ('shop-a', 'dee', 'Dee') returning id`,
    ))[0].id;
    await assignDefaultHomeOffice(q, kept, "shop-a", "ada");
    await assignDefaultHomeOffice(q, blank, "shop-a", "ada");
    const homes = await q<{ id: number; home_office_id: number }>(
      `select id, home_office_id from employees where id = any($1::int[]) order by id`,
      [[kept, blank]],
    );
    assert.equal(Number(homes.find((r) => r.id === kept)?.home_office_id), mainA);
    const mainNow = (await listOfficesFor(q, scopeA())).find((o) => o.isMain);
    assert.equal(Number(homes.find((r) => r.id === blank)?.home_office_id), mainNow?.id);
  });
});

describe("migration 0103 backfill", () => {
  it("creates one main office from company address and fills only blank people and jobs", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    const q: Query = async <T>(text: string, params: unknown[] = []) => (await db.query<T>(text, params)).rows;
    await db.exec(`
      create table employees (
        id serial primary key,
        shop_id text not null,
        user_id text,
        name text not null
      );
      create table field_jobs (
        id serial primary key,
        user_id text not null,
        shop_id text,
        number text not null,
        name text not null default ''
      );
      create table company (
        id int primary key,
        name text,
        shop_id text,
        address text,
        city text,
        state text,
        postal_code text,
        country text,
        phone text,
        email text
      );
      insert into company (id, name, shop_id, address, city, state, postal_code, country, phone, email)
      values (1, 'Acme', 'shop-a', '1 Mill Road', 'Lexington', 'KY', '40507', 'US', '555-0100', 'hi@acme.test');
      insert into employees (shop_id, user_id, name) values
        ('shop-a', 'ada', 'Ada'),
        ('shop-a', 'cam', 'Cam'),
        ('shop-b', 'bea', 'Bea');
      insert into field_jobs (user_id, shop_id, number, name) values
        ('ada', 'shop-a', '2026-000010', 'Mill'),
        ('bea', 'shop-b', '2026-000099', 'Other'),
        ('ada', null, '2026-000011', 'No shop id');
    `);
    await db.exec(migration);
    await db.exec(zoneMigration);

    const mains = await q<{ shop_id: string; n: number; name: string; address_line1: string; city: string; region: string; phone: string; email: string }>(
      `select shop_id, count(*) filter (where is_main)::int as n, max(name) filter (where is_main) as name,
              max(address_line1) filter (where is_main) as address_line1,
              max(city) filter (where is_main) as city,
              max(region) filter (where is_main) as region,
              max(phone) filter (where is_main) as phone,
              max(email) filter (where is_main) as email
         from office_locations
        group by shop_id
        order by shop_id`,
    );
    assert.equal(mains.length, 2);
    assert.ok(mains.every((r) => Number(r.n) === 1 && r.name === "Main office"));
    const acme = mains.find((r) => r.shop_id === "shop-a");
    assert.equal(acme?.address_line1, "1 Mill Road");
    assert.equal(acme?.city, "Lexington");
    assert.equal(acme?.region, "KY");
    assert.equal(acme?.phone, "555-0100");
    assert.equal(acme?.email, "hi@acme.test");
    assert.equal(mains.find((r) => r.shop_id === "shop-b")?.address_line1, "");

    const people = await q<{ name: string; shop_id: string; office_shop: string }>(
      `select e.name, e.shop_id, o.shop_id as office_shop
         from employees e join office_locations o on o.id = e.home_office_id
        order by e.name`,
    );
    assert.equal(people.length, 3);
    assert.ok(people.every((p) => p.office_shop === p.shop_id));

    const loose = await q<{ office_shop: string }>(
      `select o.shop_id as office_shop from field_jobs j join office_locations o on o.id = j.office_id where j.number = '2026-000011'`,
    );
    assert.equal(loose[0]?.office_shop, "shop-a");

    const branch = (await q<{ id: number }>(
      `insert into office_locations (shop_id, name, is_main, active, sort_order, created_by, updated_by)
       values ('shop-a', 'Branch', false, true, 2, 'ada', 'ada') returning id`,
    ))[0].id;
    await q(`update employees set home_office_id = $1 where name = 'Cam'`, [branch]);
    await q(`update employees set home_office_id = null where name = 'Ada'`);
    await q(`update field_jobs set office_id = $1 where number = '2026-000010'`, [branch]);
    await q(`update field_jobs set office_id = null where number = '2026-000011'`);
    await q(`update office_locations set address_line1 = 'Edited', city = 'Lexington' where shop_id = 'shop-a' and is_main`);

    const beforePeople = await q<{ name: string; home_office_id: number | null }>(
      `select name, home_office_id from employees order by name`,
    );
    await db.exec(migration);
    await db.exec(zoneMigration);
    const afterPeople = await q<{ name: string; home_office_id: number | null }>(
      `select name, home_office_id from employees order by name`,
    );
    const cam = afterPeople.find((p) => p.name === "Cam");
    assert.equal(Number(cam?.home_office_id), branch);
    const ada = afterPeople.find((p) => p.name === "Ada");
    const mainId = (await q<{ id: number }>(
      `select id from office_locations where shop_id = 'shop-a' and is_main`,
    ))[0].id;
    assert.equal(Number(ada?.home_office_id), Number(mainId));
    assert.equal(beforePeople.find((p) => p.name === "Cam")?.home_office_id, cam?.home_office_id);

    const jobs = await q<{ number: string; office_id: number }>(
      `select number, office_id from field_jobs where shop_id = 'shop-a' or number = '2026-000011' order by number`,
    );
    assert.equal(Number(jobs.find((j) => j.number === "2026-000010")?.office_id), branch);
    assert.equal(Number(jobs.find((j) => j.number === "2026-000011")?.office_id), Number(mainId));

    const addr = await q<{ address_line1: string; n: number }>(
      `select address_line1, (select count(*)::int from office_locations where shop_id = 'shop-a' and is_main) as n
         from office_locations where shop_id = 'shop-a' and is_main`,
    );
    assert.equal(addr[0].address_line1, "Edited");
    assert.equal(Number(addr[0].n), 1);
    const names = await q<{ n: number }>(
      `select count(*)::int as n from office_locations where shop_id = 'shop-a' and lower(name) = 'main office'`,
    );
    assert.equal(Number(names[0].n), 1);
  });

  it("is a no-op on a database that has no shops", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    await db.exec(migration);
    await db.exec(zoneMigration);
    await db.exec(migration);
    await db.exec(zoneMigration);
    const n = (await db.query<{ n: number }>(`select count(*)::int as n from office_locations`)).rows[0].n;
    assert.equal(Number(n), 0);
  });

  it("does not create an office for a device shop id", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    const q: Query = async <T>(text: string, params: unknown[] = []) => (await db.query<T>(text, params)).rows;
    await db.exec(`
      create table employees (
        id serial primary key,
        shop_id text not null,
        user_id text,
        name text not null
      );
      create table ups_readings (
        id serial primary key,
        shop_id text not null default 'shop'
      );
      create table company (id int primary key, shop_id text);
      insert into employees (shop_id, name) values ('shop-a', 'Ada');
      insert into company (id, shop_id) values (1, '*'), (2, '  ');
      insert into ups_readings (shop_id) values ('shop');
    `);
    await db.exec(migration);
    await db.exec(zoneMigration);
    const shops = await q<{ shop_id: string }>(`select shop_id from office_locations order by shop_id`);
    assert.deepEqual(shops.map((r) => r.shop_id), ["shop-a"]);
    assert.equal(await isRealShop(q, "shop"), false);
    assert.equal(await isRealShop(q, "shop-a"), true);
    assert.equal(await isRealShop(q, "*"), false);
    assert.equal(await ensureMainOffice(q, "shop", "ups"), null);
    const after = await q<{ n: number }>(`select count(*)::int as n from office_locations where shop_id = 'shop'`);
    assert.equal(Number(after[0].n), 0);
  });
});

describe("migration 0105 drops offices that are not shops", () => {
  it("deletes only an unreferenced auto Main office, and a second run deletes nothing", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    const q: Query = async <T>(text: string, params: unknown[] = []) => (await db.query<T>(text, params)).rows;
    await db.exec(`
      create table employees (
        id serial primary key,
        shop_id text not null,
        user_id text,
        name text not null
      );
      create table field_jobs (
        id serial primary key,
        user_id text not null,
        shop_id text,
        number text not null,
        name text not null default ''
      );
      insert into employees (shop_id, name) values ('shop-a', 'Ada');
      insert into field_jobs (user_id, shop_id, number) values ('ada', 'shop-a', '2026-000010');
    `);
    await db.exec(migration);
    await db.exec(zoneMigration);

    const real = (await q<{ id: number }>(
      `select id from office_locations where shop_id = 'shop-a' and is_main`,
    ))[0].id;

    const loose = (await q<{ id: number }>(
      `insert into office_locations (shop_id, name, is_main, active, sort_order, created_by, updated_by)
       values ('shop', 'Main office', true, true, 0, 'migration 0103', 'migration 0103')
       returning id`,
    ))[0].id;

    const heldByPerson = (await q<{ id: number }>(
      `insert into office_locations (shop_id, name, is_main, active, sort_order, created_by, updated_by)
       values ('meter', 'Main office', true, true, 0, 'migration 0103', 'migration 0103')
       returning id`,
    ))[0].id;
    await q(`update employees set home_office_id = $1 where name = 'Ada'`, [heldByPerson]);

    const heldByJob = (await q<{ id: number }>(
      `insert into office_locations (shop_id, name, is_main, active, sort_order, created_by, updated_by)
       values ('probe', 'Main office', true, true, 0, 'migration 0103', 'migration 0103')
       returning id`,
    ))[0].id;
    await q(`update field_jobs set office_id = $1 where number = '2026-000010'`, [heldByJob]);

    const handmade = (await q<{ id: number }>(
      `insert into office_locations (shop_id, name, is_main, active, sort_order, created_by, updated_by)
       values ('ghost', 'Main office', true, true, 0, 'ada', 'ada')
       returning id`,
    ))[0].id;

    const keptWithSibling = (await q<{ id: number }>(
      `insert into office_locations (shop_id, name, is_main, active, sort_order, created_by, updated_by)
       values ('ups', 'Main office', true, true, 0, 'migration 0103', 'migration 0103')
       returning id`,
    ))[0].id;
    await q(
      `insert into office_locations (shop_id, name, is_main, active, sort_order, created_by, updated_by)
       values ('ups', 'Yard', false, true, 1, 'ada', 'ada')`,
    );

    await db.exec(cleanup);
    const ids = await q<{ id: number; shop_id: string }>(
      `select id, shop_id from office_locations order by shop_id`,
    );
    const left = new Set(ids.map((r) => Number(r.id)));
    assert.equal(left.has(Number(loose)), false);
    assert.equal(left.has(Number(real)), true);
    assert.equal(left.has(Number(heldByPerson)), true);
    assert.equal(left.has(Number(heldByJob)), true);
    assert.equal(left.has(Number(handmade)), true);
    assert.equal(left.has(Number(keptWithSibling)), true);
    assert.ok(ids.some((r) => r.shop_id === "ups" && Number(r.id) !== Number(keptWithSibling)));

    const before = ids.length;
    await db.exec(cleanup);
    const after = await q<{ n: number }>(`select count(*)::int as n from office_locations`);
    assert.equal(Number(after[0].n), before);
  });
});

describe("office time zone", () => {
  it("keeps a real shop's zone and sets only the sample shops", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const { ensureSampleOffices } = await import("../../scripts/sample-offices.mjs");
    const db = new PGlite();
    const q: Query = async <T>(text: string, params: unknown[] = []) => (await db.query<T>(text, params)).rows;
    await db.exec(`
      create table employees (
        id serial primary key,
        shop_id text not null,
        user_id text,
        name text not null
      );
      insert into employees (shop_id, user_id, name) values
        ('sample-owner', 'sample-owner', 'Avery'),
        ('acme-real', 'ada', 'Ada');
    `);
    await db.exec(migration);
    await db.exec(zoneMigration);
    await q(`update office_locations set time_zone = 'America/Chicago' where shop_id = 'acme-real'`);
    await db.exec(zoneMigration);
    const seeded = await q<{ shop_id: string; time_zone: string; created_by: string }>(
      `select shop_id, time_zone, created_by from office_locations order by shop_id`,
    );
    assert.equal(seeded.find((r) => r.shop_id === "sample-owner")?.time_zone, "America/New_York");
    assert.equal(seeded.find((r) => r.shop_id === "acme-real")?.time_zone, "America/Chicago");
    await ensureSampleOffices(q);
    const after = await q<{ shop_id: string; time_zone: string; created_by: string }>(
      `select shop_id, time_zone, created_by from office_locations order by shop_id`,
    );
    assert.equal(after.find((r) => r.shop_id === "acme-real")?.time_zone, "America/Chicago");
    assert.equal(after.find((r) => r.shop_id === "acme-real")?.created_by, "migration 0103");
    const lex = after.find((r) => r.shop_id === "sample-lexington");
    assert.equal(lex?.time_zone, "America/New_York");
    assert.equal(lex?.created_by, "sample-lex-owner");
    const seed = readFileSync(join(import.meta.dirname, "..", "..", "scripts", "seed-sample.mjs"), "utf8");
    const helper = readFileSync(join(import.meta.dirname, "..", "..", "scripts", "sample-offices.mjs"), "utf8");
    assert.match(seed, /ensureSampleOffices\(q\)/);
    assert.match(helper, /America\/New_York/);
    assert.match(helper, /sample-lexington/);
    assert.doesNotMatch(helper, /seatedOwner|runSampleReplace/);
  });

  it("saves the zone with the office form", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    const q: Query = async <T>(text: string, params: unknown[] = []) => (await db.query<T>(text, params)).rows;
    await db.exec(`
      create table employees (
        id serial primary key,
        shop_id text not null,
        user_id text,
        name text not null,
        role text not null default 'estimator',
        active boolean not null default true
      );
    `);
    await db.exec(migration);
    await db.exec(zoneMigration);
    await db.exec(showMigration);
    await db.exec(`alter table office_locations add column if not exists tax_pct double precision not null default 0.0825`);
    await q(`insert into employees (shop_id, user_id, name, role) values ('shop-a', 'ada', 'Ada', 'admin')`);
    const scope = scopeFrom(admin(), "shop-a", ["ada"]);
    const created = await createOfficeFor(q, admin(), scope, "ada", { name: "Harbor", timeZone: "America/Los_Angeles" });
    assert.equal(created.timeZone, "America/Los_Angeles");
    assert.equal(created.taxPct, 0.0825);
    const updated = await updateOfficeFor(q, admin(), scope, "ada", created.id, {
      name: "Harbor",
      timeZone: "America/Denver",
    });
    assert.equal(updated.timeZone, "America/Denver");
    const again = await listOfficesFor(q, scope);
    assert.equal(again[0]?.timeZone, "America/Denver");
  });
});

describe("office screens stay inside the save standard", () => {
  it("asks before leaving a dirty Company settings tab, and opens offices outside CROKPIT", () => {
    const company = readFileSync(join(import.meta.dirname, "..", "components", "company-settings.tsx"), "utf8");
    const settings = readFileSync(join(import.meta.dirname, "..", "routes", "settings.tsx"), "utf8");
    const desk = readFileSync(join(import.meta.dirname, "..", "routes", "desk.tsx"), "utf8");
    const panel = readFileSync(join(import.meta.dirname, "..", "components", "office-locations.tsx"), "utf8");
    assert.match(company, /unsavedActive\(\)/);
    assert.match(company, /LEAVE_PROMPT/);
    assert.match(settings, /unsavedActive\(\)/);
    assert.match(settings, /OfficeLocations/);
    assert.match(settings, /HomeOffices/);
    assert.doesNotMatch(settings, /canEnterCrokpit/);
    assert.match(desk, /canEnterCrokpit/);
    assert.match(panel, /min-h-8/);
    assert.match(panel, /min-h-11/);
    assert.match(panel, /min-w-11/);
    assert.match(settings, /pointer:coarse/);
    assert.match(settings, /min-h-11/);
    const homes = readFileSync(join(import.meta.dirname, "..", "components", "home-offices.tsx"), "utf8");
    assert.match(homes, /min-h-11/);
    assert.match(homes, /break-words/);
    assert.match(homes, /contain-paint/);
    assert.match(panel, /office-action-error/);
    assert.match(panel, /TimeZoneSelect/);
    assert.match(panel, /StickySaveBar/);
    assert.match(panel, /OfficeClock/);
    assert.match(panel, /Show on estimate/);
    assert.match(panel, /id="office-show-on-estimate"[\s\S]*disabled=\{!canEdit\}/);
    assert.match(panel, /showOnEstimate: values\.showOnEstimate/);
    const picker = readFileSync(join(import.meta.dirname, "..", "components", "time-zone-select.tsx"), "utf8");
    const zones = readFileSync(join(import.meta.dirname, "time-zones.ts"), "utf8");
    assert.match(picker, /readSupportedTimeZones/);
    assert.match(zones, /supportedValuesOf/);
    assert.match(zones, /"timeZone"/);
    assert.match(zones, /America\/New_York/);
  });

  it("keeps the company tab compact so the modules note and Windows row do not stretch", () => {
    const company = readFileSync(join(import.meta.dirname, "..", "components", "company-settings.tsx"), "utf8");
    const record = company.slice(company.indexOf("function CompanyRecord"), company.indexOf("function WindowsModuleSetting"));
    const windows = company.slice(company.indexOf("function WindowsModuleSetting"));
    assert.match(record, /data-testid="company-record"/);
    assert.match(record, /StickySaveBar/);
    assert.match(record, /edge="inline"/);
    assert.match(record, /htmlFor="co-name"/);
    assert.match(record, /htmlFor="co-shop"/);
    assert.ok(record.indexOf("<StickySaveBar") < record.indexOf('htmlFor="co-name"'), "Save sits in the card header, above the fields");
    assert.ok(record.indexOf('htmlFor="co-shop"') < record.indexOf("Company Modules"), "the modules note sits under the fields");
    assert.match(record, /text-xs text-muted/);
    assert.match(record, /saveCompany/);
    assert.doesNotMatch(record, /flex-1|overflow-y-auto|h-screen|h-full|min-h-\[/);
    assert.match(windows, />Features</);
    assert.match(windows, /data-testid="windows-module"/);
    assert.match(windows, /w-fit max-w-full/);
    assert.match(windows, /Windows \(remote desktop\)/);
    assert.match(windows, /setWindowsEnabled/);
    assert.match(windows, /if \(!s\?\.canManage\) return null/);
    assert.match(windows, /toggle\.mutate\(e\.target\.checked\)/);
    assert.doesNotMatch(windows, /flex-1|overflow-y-auto|h-screen|h-full|min-h-\[/);
  });
});

describe("my office time zone for new blank file names", () => {
  let tq: Query;
  const scope = () => scopeFrom(owner(), "shop-tz", ["tz-user"]);

  before(async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    tq = async <T>(text: string, params: unknown[] = []) => (await db.query<T>(text, params)).rows;
    await db.exec(`
      create table employees (
        id serial primary key,
        shop_id text not null,
        user_id text,
        name text not null,
        role text not null default 'estimator',
        active boolean not null default true
      );
      create table field_jobs (
        id serial primary key,
        user_id text not null,
        shop_id text,
        number text not null,
        name text not null default ''
      );
    `);
    await db.exec(migration);
    await db.exec(zoneMigration);
    await db.exec(showMigration);
    await db.exec(`alter table office_locations add column if not exists tax_pct double precision not null default 0.0825`);
  });

  it("uses the home office zone, else the main office zone, and never another shop's", async () => {
    assert.equal(await myOfficeTimeZoneFor(tq, scope(), "tz-user"), "");
    const main = await createOfficeFor(tq, owner(), scope(), "tz-user", { name: "Main office" });
    await tq(`update office_locations set time_zone = 'America/New_York' where id = $1`, [main.id]);
    const west = await createOfficeFor(tq, owner(), scope(), "tz-user", { name: "West office" });
    await tq(`update office_locations set time_zone = 'America/Denver' where id = $1`, [west.id]);
    const emp = (
      await tq<{ id: number }>(
        `insert into employees (shop_id, user_id, name, role) values ('shop-tz', 'tz-user', 'Tz', 'admin') returning id`,
      )
    )[0].id;
    // No home office yet: the main office zone.
    assert.equal(await myOfficeTimeZoneFor(tq, scope(), "tz-user"), "America/New_York");
    await tq(`update employees set home_office_id = $2 where id = $1`, [emp, west.id]);
    assert.equal(await myOfficeTimeZoneFor(tq, scope(), "tz-user"), "America/Denver");
    // A user with no employee row falls back to the main office.
    assert.equal(await myOfficeTimeZoneFor(tq, scope(), "someone-else"), "America/New_York");
    // Another shop sees none of these offices.
    assert.equal(await myOfficeTimeZoneFor(tq, scopeFrom(owner(), "shop-other", []), "tz-user"), "");
  });
});
