import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  activeCatalogNames,
  canManageCatalogs,
  catalogApplyGate,
  isKeptShopCatalog,
  KEPT_SHOP_CATALOGS,
  listShopCatalogRows,
  purgeCatalog,
  purgeUnusedCatalogs,
  retireCatalog,
  syncShopCatalogs,
  tombstoneNames,
  unretireCatalog,
  unusedCatalogNames,
  type CatalogQuery,
} from "./shop-catalog-core.ts";

const root = join(import.meta.dirname, "../..");

describe("who can retire or purge a catalog", () => {
  it("allows owner, admin, and the platform developer", () => {
    assert.equal(canManageCatalogs({ role: "owner", isOwner: true, isDeveloper: false }), true);
    assert.equal(canManageCatalogs({ role: "admin", isOwner: false, isDeveloper: false }), true);
    assert.equal(canManageCatalogs({ role: "Admin", isOwner: false, isDeveloper: false }), true);
    assert.equal(canManageCatalogs({ role: "estimator", isOwner: false, isDeveloper: true }), true);
    assert.equal(canManageCatalogs({ role: "estimator", isOwner: false, isDeveloper: false }), false);
    assert.equal(canManageCatalogs({ role: "chief_estimator", isOwner: false, isDeveloper: false }), false);
  });
});

describe("parts list layout", () => {
  it("fits the catalog menu to its label and groups rename with import", () => {
    const page = readFileSync(join(root, "src/routes/material.tsx"), "utf8");
    assert.match(page, /catalogSelectWidth/);
    assert.match(page, /data-testid="catalog-actions"/);
    assert.doesNotMatch(page, /sm:grid-cols-\[20rem_20rem_auto\]/);
    const actionsAt = page.indexOf('data-testid="catalog-actions"');
    const actions = page.slice(actionsAt, page.indexOf("<PurgeUnusedCatalogs", actionsAt));
    assert.match(actions, /data-testid="rename-catalog"/);
    assert.match(actions, /<PriceImport/);
    assert.match(page, /data-testid="parts-catalog"/);
    assert.match(page, /htmlFor="parts-catalog">Price catalog</);
    assert.doesNotMatch(page, /htmlFor="parts-catalog">Catalog</);
    assert.match(page, /PurgeUnusedCatalogs/);
    assert.match(page, /All price catalogs/);
    assert.match(page, /data-testid="parts-search"/);
    assert.match(page, /data-testid="part-description"/);
    assert.match(page, /break-words/);
    assert.doesNotMatch(page, /truncate/);
    assert.doesNotMatch(page, /line-clamp/);
    assert.doesNotMatch(page, /ellipsis/);
    const picker = readFileSync(join(root, "src/components/part-picker.tsx"), "utf8");
    assert.match(picker, /max-w-\[20rem\]/);
    assert.match(picker, /data-testid="picker-catalog"/);
    assert.match(picker, />\s*Catalog\s*</);
    const assemblies = readFileSync(join(root, "src/routes/assemblies.tsx"), "utf8");
    assert.match(assemblies, /redirect\(\{ to: "\/material" \}\)/);
    const life = readFileSync(join(root, "src/components/catalog-lifecycle.tsx"), "utf8");
    assert.match(life, /Purge unused/);
    assert.match(life, /purgeUnusedShopCatalogs/);
    assert.match(life, /data-testid="purge-unused-names"/);
    assert.match(life, /Account password/);
    assert.match(life, /MajorStepUp/);
    assert.match(life, /action="catalog.purge-unused"/);
    assert.match(life, /default sign-in method/);
    assert.doesNotMatch(life, /Authenticator code/);
    assert.match(life, /I am sure\. Purge these unused catalogs\./);
    const help = readFileSync(join(root, "src/lib/help/screen-help.ts"), "utf8");
    assert.match(help, /Pick a price catalog that is in use/);
    assert.match(help, /Purge unused removes every price catalog except PARTLIST, SpecialPricing, and GVOSS All Templates/);
    assert.match(picker, /activeOnly: catalog === "" \|\| catalog === PART_PRICE_LIST/);
    assert.doesNotMatch(picker, /assemblies: list === "assemblies"/);
    assert.match(page, /data-testid="sub-part-caret"/);
  });
});

describe("catalog retire and purge", () => {
  it("retires a list, keeps shared parts, and does not bring a purged name back", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    const q: CatalogQuery = async <T>(text: string, params?: unknown[]) => (await db.query<T>(text, params)).rows;
    await db.exec(`
      create or replace function crok_catalog_names(raw text)
      returns text[] language sql immutable as $$
        select case
          when raw is null or btrim(raw) = '' or left(btrim(raw), 1) <> '[' then array[]::text[]
          else coalesce((
            select array_agg(v) from (select jsonb_array_elements_text(raw::jsonb) as v) s where btrim(v) <> ''
          ), array[]::text[])
        end
      $$;
      create table parts (
        id serial primary key,
        user_id text not null,
        part_number text not null default '',
        description text not null default '',
        part_type text,
        catalogs text not null default '[]',
        is_assembly boolean not null default false,
        unit_cost double precision not null default 0,
        list_price double precision not null default 0
      );
      create table part_types (user_id text not null, name text not null, sort_order int not null default 0);
      create table price_lists (
        id serial primary key,
        shop_id text not null,
        catalog text not null
      );
      create table price_list_rows (id serial primary key, list_id int not null references price_lists(id) on delete cascade);
      create table assembly_members (
        id serial primary key,
        user_id text not null,
        assembly_id int not null,
        component_id int not null
      );
      create table job_materials (id serial primary key, part_id int);
      create table shop_catalogs (
        shop_id text not null,
        name text not null,
        retired_at timestamptz,
        retired_by text,
        created_at timestamptz not null default now(),
        primary key (shop_id, name)
      );
      create table shop_catalog_tombstones (
        shop_id text not null,
        name text not null,
        purged_at timestamptz not null default now(),
        purged_by text not null default '',
        primary key (shop_id, name)
      );
      create table catalog_prices (
        shop_id text not null,
        catalog_name text not null,
        part_id int not null references parts(id) on delete cascade,
        unit_cost double precision not null default 0,
        list_price double precision not null default 0,
        primary key (shop_id, catalog_name, part_id)
      );
    `);
    await q(
      `insert into parts (user_id, part_number, description, catalogs) values
        ('doug', 'PN-1', 'Shared widget', $1),
        ('doug', 'PN-2', 'Old only', '["Old book"]'),
        ('doug', 'ASM-1', 'Kit', '[]')`,
      [JSON.stringify(["PARTLIST", "Old book"])],
    );
    await q(`insert into part_types (user_id, name) values ('doug', 'Fasteners'), ('doug', 'Assembly')`);
    await q(`insert into price_lists (shop_id, catalog) values ('doug', 'Old book'), ('doug', 'PARTLIST')`);
    const oldList = await q<{ id: number }>(`select id from price_lists where catalog = 'Old book'`);
    await q(`insert into price_list_rows (list_id) values ($1)`, [oldList[0].id]);
    const shared = await q<{ id: number }>(`select id from parts where part_number = 'PN-1'`);
    const only = await q<{ id: number }>(`select id from parts where part_number = 'PN-2'`);
    await q(`insert into catalog_prices (shop_id, catalog_name, part_id, unit_cost, list_price) values ('doug', 'Old book', $1, 4, 4), ('doug', 'PARTLIST', $1, 40, 40), ('doug', 'Old book', $2, 1, 1)`, [
      shared[0].id,
      only[0].id,
    ]);
    await q(`insert into job_materials (part_id) values ($1)`, [shared[0].id]);

    await syncShopCatalogs(q, "doug");
    const names = activeCatalogNames(await listShopCatalogRows(q, "doug"));
    assert.ok(names.includes("PARTLIST"));
    assert.ok(names.includes("Old book"));
    assert.equal(names.includes("Fasteners"), false);
    assert.equal(names.includes("Assembly"), false);

    await retireCatalog(q, "doug", "ada", "Old book");
    assert.equal(activeCatalogNames(await listShopCatalogRows(q, "doug")).includes("Old book"), false);
    assert.equal((await listShopCatalogRows(q, "doug")).find((row) => row.name === "Old book")?.retiredAt == null, false);
    await unretireCatalog(q, "doug", "Old book");
    assert.ok(activeCatalogNames(await listShopCatalogRows(q, "doug")).includes("Old book"));
    await retireCatalog(q, "doug", "ada", "Old book");

    assert.equal(await catalogApplyGate(q, "doug", "Old book"), "skip");
    assert.equal(await catalogApplyGate(q, "doug", "PARTLIST"), "apply");

    const purged = await purgeCatalog(q, "doug", "ada", "Old book");
    assert.equal(purged.lists, 1);
    assert.equal(purged.parts, 1);
    const left = await q<{ part_number: string; catalogs: string }>(`select part_number, catalogs from parts order by part_number`);
    assert.deepEqual(
      left.map((row) => [row.part_number, JSON.parse(row.catalogs)]),
      [
        ["ASM-1", []],
        ["PN-1", ["PARTLIST"]],
      ],
    );
    const prices = await q<{ catalog_name: string }>(`select catalog_name from catalog_prices order by catalog_name`);
    assert.deepEqual(prices.map((row) => row.catalog_name), ["PARTLIST"]);
    assert.deepEqual([...(await tombstoneNames(q, "doug"))], ["Old book"]);
    await syncShopCatalogs(q, "doug");
    assert.equal(activeCatalogNames(await listShopCatalogRows(q, "doug")).includes("Old book"), false);
    assert.equal(await catalogApplyGate(q, "doug", "Old book"), "skip");
  });
});

describe("kept price catalogs", () => {
  it("keeps the three workbook names and nothing that only looks like them", () => {
    assert.deepEqual([...KEPT_SHOP_CATALOGS], ["PARTLIST", "SpecialPricing", "GVOSS All Templates"]);
    const workbook = readFileSync(join(root, "src/lib/estimating-workbook-core.ts"), "utf8");
    assert.match(
      workbook,
      /export const NAMED_CATALOGS = \["PARTLIST", "SpecialPricing", "GVOSS All Templates"\] as const/,
    );
    assert.equal(isKeptShopCatalog("PARTLIST"), true);
    assert.equal(isKeptShopCatalog("SpecialPricing"), true);
    assert.equal(isKeptShopCatalog("GVOSS All Templates"), true);
    assert.equal(isKeptShopCatalog("partlist"), false);
    assert.equal(isKeptShopCatalog("PARTLIST "), false);
    assert.equal(isKeptShopCatalog("Enclosures"), false);
    assert.deepEqual(
      unusedCatalogNames([
        { name: "PARTLIST" },
        { name: "SpecialPricing" },
        { name: "GVOSS All Templates" },
        { name: "Enclosures" },
        { name: "partlist" },
      ]),
      ["Enclosures", "partlist"],
    );
  });

  it("does not purge catalogs from a migration", () => {
    for (const name of readdirSync(join(root, "migrations"))) {
      if (!name.endsWith(".sql")) continue;
      const sql = readFileSync(join(root, "migrations", name), "utf8");
      assert.doesNotMatch(sql, /purgeUnused/i, name);
      assert.doesNotMatch(sql, /delete from shop_catalogs/i, name);
    }
  });
});

describe("purge unused catalogs", () => {
  it("drops every name except the three keepers and leaves tombstones", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    const q: CatalogQuery = async <T>(text: string, params?: unknown[]) => (await db.query<T>(text, params)).rows;
    await db.exec(`
      create or replace function crok_catalog_names(raw text)
      returns text[] language sql immutable as $$
        select case
          when raw is null or btrim(raw) = '' or left(btrim(raw), 1) <> '[' then array[]::text[]
          else coalesce((
            select array_agg(v) from (select jsonb_array_elements_text(raw::jsonb) as v) s where btrim(v) <> ''
          ), array[]::text[])
        end
      $$;
      create table parts (
        id serial primary key,
        user_id text not null,
        part_number text not null default '',
        description text not null default '',
        part_type text,
        catalogs text not null default '[]',
        is_assembly boolean not null default false,
        unit_cost double precision not null default 0,
        list_price double precision not null default 0
      );
      create table part_types (user_id text not null, name text not null, sort_order int not null default 0);
      create table price_lists (
        id serial primary key,
        shop_id text not null,
        catalog text not null
      );
      create table price_list_rows (id serial primary key, list_id int not null references price_lists(id) on delete cascade);
      create table assembly_members (
        id serial primary key,
        user_id text not null,
        assembly_id int not null,
        component_id int not null
      );
      create table job_materials (id serial primary key, part_id int);
      create table shop_catalogs (
        shop_id text not null,
        name text not null,
        retired_at timestamptz,
        retired_by text,
        created_at timestamptz not null default now(),
        primary key (shop_id, name)
      );
      create table shop_catalog_tombstones (
        shop_id text not null,
        name text not null,
        purged_at timestamptz not null default now(),
        purged_by text not null default '',
        primary key (shop_id, name)
      );
      create table catalog_prices (
        shop_id text not null,
        catalog_name text not null,
        part_id int not null references parts(id) on delete cascade,
        unit_cost double precision not null default 0,
        list_price double precision not null default 0,
        primary key (shop_id, catalog_name, part_id)
      );
    `);
    await q(
      `insert into parts (user_id, part_number, description, catalogs, is_assembly) values
        ('doug', 'PN-shared', 'Shared', '["PARTLIST","Enclosures"]', false),
        ('doug', 'PN-enc', 'Only enc', '["Enclosures"]', false),
        ('doug', 'PN-fast', 'Only fast', '["Fasteners"]', false),
        ('doug', 'PN-both', 'Both unused', '["Fasteners","Enclosures"]', false),
        ('doug', 'PN-keep', 'Special', '["SpecialPricing"]', false),
        ('doug', 'PN-gvoss', 'Template', '["GVOSS All Templates"]', false),
        ('doug', 'PN-lower', 'Near miss', '["partlist"]', false),
        ('doug', 'PN-old', 'Old only', '["Old book"]', false),
        ('doug', 'ASM-1', 'Kit', '["Enclosures"]', true),
        ('doug', 'PN-in-kit', 'Used in kit', '["Enclosures"]', false)`,
    );
    const shared = await q<{ id: number }>(`select id from parts where part_number = 'PN-shared'`);
    const enc = await q<{ id: number }>(`select id from parts where part_number = 'PN-enc'`);
    const kit = await q<{ id: number }>(`select id from parts where part_number = 'ASM-1'`);
    const inKit = await q<{ id: number }>(`select id from parts where part_number = 'PN-in-kit'`);
    await q(`insert into assembly_members (user_id, assembly_id, component_id) values ('doug', $1, $2)`, [
      kit[0].id,
      inKit[0].id,
    ]);
    await q(`insert into job_materials (part_id) values ($1)`, [shared[0].id]);
    await q(`insert into price_lists (shop_id, catalog) values ('doug', 'Enclosures'), ('doug', 'Old book'), ('doug', 'PARTLIST')`);
    await q(
      `insert into catalog_prices (shop_id, catalog_name, part_id, unit_cost, list_price) values
        ('doug', 'PARTLIST', $1, 40, 40),
        ('doug', 'Enclosures', $1, 4, 4),
        ('doug', 'Enclosures', $2, 1, 1)`,
      [shared[0].id, enc[0].id],
    );

    await syncShopCatalogs(q, "doug");
    await retireCatalog(q, "doug", "ada", "GVOSS All Templates");
    await q(`insert into shop_catalogs (shop_id, name) values ('doug', ' PARTLIST ')`);
    const before = await listShopCatalogRows(q, "doug");
    const unused = unusedCatalogNames(before);
    assert.equal(unused.includes("PARTLIST"), false);
    assert.equal(unused.includes("SpecialPricing"), false);
    assert.equal(unused.includes("GVOSS All Templates"), false);
    assert.ok(unused.includes("Enclosures"));
    assert.ok(unused.includes("Fasteners"));
    assert.ok(unused.includes("partlist"));
    assert.ok(unused.includes("Old book"));
    assert.ok(unused.includes(" PARTLIST "));
    assert.equal(before.find((row) => row.name === "GVOSS All Templates")?.retiredAt == null, false);

    const purged = await purgeUnusedCatalogs(q, "doug", "ada");
    assert.equal(purged.names.includes("PARTLIST"), false);
    assert.equal(purged.names.includes("SpecialPricing"), false);
    assert.equal(purged.names.includes("GVOSS All Templates"), false);
    assert.ok(purged.names.includes("Enclosures"));
    assert.ok(purged.names.includes(" PARTLIST "));
    assert.equal(purged.parts, 5);
    assert.equal(purged.lists, 2);

    const left = await q<{ part_number: string; catalogs: string }>(
      `select part_number, catalogs from parts order by part_number`,
    );
    assert.deepEqual(
      left.map((row) => [row.part_number, JSON.parse(row.catalogs)]),
      [
        ["ASM-1", []],
        ["PN-gvoss", ["GVOSS All Templates"]],
        ["PN-in-kit", []],
        ["PN-keep", ["SpecialPricing"]],
        ["PN-shared", ["PARTLIST"]],
      ],
    );
    const prices = await q<{ catalog_name: string }>(`select distinct catalog_name from catalog_prices order by catalog_name`);
    assert.deepEqual(prices.map((row) => row.catalog_name), ["PARTLIST"]);
    const tombs = await tombstoneNames(q, "doug");
    assert.equal(tombs.has("PARTLIST"), false);
    assert.equal(tombs.has("SpecialPricing"), false);
    assert.equal(tombs.has("GVOSS All Templates"), false);
    assert.equal(tombs.has("Enclosures"), true);
    assert.equal(tombs.has("partlist"), true);
    assert.equal(tombs.has(" PARTLIST "), true);
    assert.equal(tombs.has("Old book"), true);

    await syncShopCatalogs(q, "doug");
    const after = await listShopCatalogRows(q, "doug");
    assert.deepEqual(
      after.map((row) => row.name),
      ["GVOSS All Templates", "PARTLIST", "SpecialPricing"],
    );
    assert.equal(after.find((row) => row.name === "GVOSS All Templates")?.retiredAt == null, false);
    assert.deepEqual(activeCatalogNames(after), ["PARTLIST", "SpecialPricing"]);
    assert.equal(await catalogApplyGate(q, "doug", "Enclosures"), "skip");
    assert.equal(await catalogApplyGate(q, "doug", "PARTLIST"), "apply");
    assert.deepEqual(unusedCatalogNames(await listShopCatalogRows(q, "doug")), []);
  });
});
