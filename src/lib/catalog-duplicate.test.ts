import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { STEP_UP_GRANT, commitMajorStep, type Q } from "./auth/mfa-methods-core.ts";
import { previewCatalogReprice } from "./catalog-price-check.ts";
import { resolveAddedCatalogLine } from "./estimate-line-price.ts";
import {
  CATALOG_ADMIN_ONLY,
  CATALOG_MISSING,
  CATALOG_NAME_EMPTY,
  CATALOG_NAME_LONG,
  CATALOG_NAME_TAKEN,
  CATALOG_PURGED,
  DUPLICATE_MEMBER_SQL,
  DUPLICATE_PRICE_SQL,
  applyPartPriceEdit,
  canManageCatalogs,
  catalogNameError,
  duplicateCatalogNoCost,
  duplicateCatalogScope,
  type CatalogQuery,
} from "./shop-catalog-core.ts";

const root = join(import.meta.dirname, "../..");
const LOCAL = { CROK_AUTH_MODE: "local" };

const NAMES_SQL = `
create or replace function crok_catalog_names(raw text)
returns text[] language sql immutable as $$
  select case
    when raw is null or btrim(raw) = '' or left(btrim(raw), 1) <> '[' then array[]::text[]
    else coalesce((
      select array_agg(v) from (select jsonb_array_elements_text(raw::jsonb) as v) s where btrim(v) <> ''
    ), array[]::text[])
  end
$$;
`;

/** True when a SELECT list names a cost column. The insert column list is not a select list. */
function selectListsCost(sql: string): boolean {
  const lower = sql.toLowerCase();
  let from = 0;
  while (from < lower.length) {
    const at = lower.indexOf("select", from);
    if (at < 0) return false;
    const rest = sql.slice(at + "select".length);
    const stop = rest.toLowerCase().search(/\bfrom\b|\bwhere\b|\breturning\b/);
    const list = stop < 0 ? rest : rest.slice(0, stop);
    if (/\bunit_cost\b|\blist_price\b/i.test(list)) return true;
    from = at + 6;
  }
  return false;
}

describe("zero-cost catalog copy", () => {
  it("never selects a cost column in the copy statements", () => {
    assert.equal(selectListsCost(DUPLICATE_PRICE_SQL), false);
    assert.equal(selectListsCost(DUPLICATE_MEMBER_SQL), false);
    assert.match(DUPLICATE_PRICE_SQL, /select \$1, \$2, src\.part_id, 0, 0/);
    assert.doesNotMatch(DUPLICATE_PRICE_SQL, /limit\s+200/i);
    assert.doesNotMatch(DUPLICATE_MEMBER_SQL, /limit\s+\d+/i);
    assert.equal(catalogNameError("  "), CATALOG_NAME_EMPTY);
    assert.equal(catalogNameError(""), CATALOG_NAME_EMPTY);
    assert.equal(catalogNameError("x".repeat(121)), CATALOG_NAME_LONG);
    assert.equal(catalogNameError("Blank list"), null);
    assert.equal(duplicateCatalogScope("Source list", "Blank list"), "Source list -> Blank list");
  });

  it("creates one zero row per member and leaves source costs unchanged", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    const seen: string[] = [];
    const q: CatalogQuery = async <T>(text: string, params?: unknown[]) => {
      seen.push(text);
      return (await db.query<T>(text, params)).rows;
    };
    await db.exec(`
      ${NAMES_SQL}
      create table parts (
        id serial primary key,
        user_id text not null,
        part_number text not null default '',
        description text not null default '',
        catalogs text not null default '[]',
        is_assembly boolean not null default false,
        unit_cost double precision not null default 0,
        list_price double precision not null default 0
      );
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
      `insert into parts (user_id, part_number, description, catalogs, unit_cost, list_price)
       select 'shop', 'PN-' || i, 'Part ' || i, '["Source list"]', 1.25, 2.5
       from generate_series(1, 250) as i`,
    );
    await q(
      `insert into parts (user_id, part_number, description, catalogs, unit_cost, list_price)
       values ('shop', 'PN-BOTH', 'Two lists', '["Source list","Other list"]', 4, 8)`,
    );
    await q(
      `insert into parts (user_id, part_number, description, catalogs, is_assembly, unit_cost, list_price)
       values ('shop', 'KIT-1', 'Kit', '["Source list"]', true, 11, 11)`,
    );
    const priceOnly = await q<{ id: number }>(
      `insert into parts (user_id, part_number, description, catalogs, unit_cost, list_price)
       values ('shop', 'PN-PRICE', 'Price row only', '[]', 6, 7)
       returning id`,
    );
    await q(`insert into shop_catalogs (shop_id, name) values ('shop', 'Source list'), ('shop', 'Other list')`);
    await q(`insert into shop_catalogs (shop_id, name, retired_at) values ('shop', 'Old list', now())`);
    await q(`insert into shop_catalog_tombstones (shop_id, name) values ('shop', 'Gone list')`);
    const priced = await q<{ id: number }>(`select id from parts where part_number = 'PN-1'`);
    await q(
      `insert into catalog_prices (shop_id, catalog_name, part_id, unit_cost, list_price)
       values ('shop', 'Source list', $1, 9.5, 9.5), ('shop', 'Source list', $2, 6, 7)`,
      [priced[0]?.id, priceOnly[0]?.id],
    );

    const partsBefore = await q<{ part_number: string; unit_cost: string; list_price: string }>(
      `select part_number, unit_cost::text as unit_cost, list_price::text as list_price
         from parts order by part_number`,
    );
    const sourceBefore = await q<{ part_id: number; unit_cost: string; list_price: string }>(
      `select part_id, unit_cost::text as unit_cost, list_price::text as list_price
         from catalog_prices where catalog_name = 'Source list' order by part_id`,
    );
    const mark = seen.length;
    const created = await duplicateCatalogNoCost(q, "shop", "Source list", "Blank list");
    const used = seen.slice(mark);
    for (const sql of used) assert.equal(selectListsCost(sql), false, sql);
    assert.ok(used.some((sql) => sql.includes("select $1, $2, src.part_id, 0, 0")));
    assert.equal(created.parts, 253);

    const fresh = await q<{ n: number; zeros: number }>(
      `select count(*)::int as n,
              count(*) filter (where unit_cost = 0 and list_price = 0)::int as zeros
         from catalog_prices where catalog_name = 'Blank list'`,
    );
    assert.equal(fresh[0]?.n, 253);
    assert.equal(fresh[0]?.zeros, 253);
    const partsAfter = await q<{ part_number: string; unit_cost: string; list_price: string }>(
      `select part_number, unit_cost::text as unit_cost, list_price::text as list_price
         from parts order by part_number`,
    );
    const sourceAfter = await q<{ part_id: number; unit_cost: string; list_price: string }>(
      `select part_id, unit_cost::text as unit_cost, list_price::text as list_price
         from catalog_prices where catalog_name = 'Source list' order by part_id`,
    );
    assert.deepEqual(partsAfter, partsBefore);
    assert.deepEqual(sourceAfter, sourceBefore);
    const names = await q<{ part_number: string; names: string[] }>(
      `select part_number, crok_catalog_names(catalogs) as names
         from parts where part_number in ('PN-BOTH', 'PN-PRICE', 'KIT-1') order by part_number`,
    );
    const byNumber = new Map(names.map((row) => [row.part_number, row.names]));
    assert.ok(byNumber.get("PN-BOTH")?.includes("Blank list"));
    assert.ok(byNumber.get("PN-BOTH")?.includes("Source list"));
    assert.ok(byNumber.get("PN-BOTH")?.includes("Other list"));
    assert.ok(byNumber.get("PN-PRICE")?.includes("Blank list"));
    assert.ok(byNumber.get("KIT-1")?.includes("Source list"));
    assert.ok(byNumber.get("KIT-1")?.includes("Blank list"));

    await assert.rejects(duplicateCatalogNoCost(q, "shop", "Source list", "   "), new Error(CATALOG_NAME_EMPTY));
    await assert.rejects(duplicateCatalogNoCost(q, "shop", "Source list", "x".repeat(121)), new Error(CATALOG_NAME_LONG));
    await assert.rejects(duplicateCatalogNoCost(q, "shop", "Source list", "Source list"), new Error(CATALOG_NAME_TAKEN));
    await assert.rejects(duplicateCatalogNoCost(q, "shop", "Source list", "Blank list"), new Error(CATALOG_NAME_TAKEN));
    await assert.rejects(duplicateCatalogNoCost(q, "shop", "Source list", "Old list"), new Error(CATALOG_NAME_TAKEN));
    await assert.rejects(duplicateCatalogNoCost(q, "shop", "Source list", "Gone list"), new Error(CATALOG_NAME_TAKEN));
    await assert.rejects(duplicateCatalogNoCost(q, "shop", "Missing list", "Another list"), new Error(CATALOG_MISSING));
    await assert.rejects(duplicateCatalogNoCost(q, "shop", "Gone list", "Another list"), new Error(CATALOG_PURGED));
    const still = await q<{ n: number }>(`select count(*)::int as n from shop_catalogs where name = 'Another list'`);
    assert.equal(still[0]?.n, 0);
  });
});

describe("who can create a zero-cost catalog", () => {
  it("requires an owner or admin and a step-up grant", async () => {
    assert.equal(canManageCatalogs({ role: "owner", isOwner: true, isDeveloper: false }), true);
    assert.equal(canManageCatalogs({ role: "admin", isOwner: false, isDeveloper: false }), true);
    assert.equal(canManageCatalogs({ role: "estimator", isOwner: false, isDeveloper: false }), false);
    assert.equal(CATALOG_ADMIN_ONLY.includes("Owner or Admin"), true);
    const src = readFileSync(join(root, "src/lib/shop-catalogs.ts"), "utf8");
    const fn = src.slice(src.indexOf("export const duplicateShopCatalogNoCost"));
    assert.match(fn, /authMiddleware/);
    assert.match(fn, /"catalog.duplicate-nocost"/);
    assert.ok(fn.indexOf("assertManager") < fn.indexOf("commitMajorStep"), "role is checked before the grant is spent");
    assert.ok(fn.indexOf("commitMajorStep") < fn.indexOf("duplicateCatalogNoCost"));
    const page = readFileSync(join(root, "src/routes/material.tsx"), "utf8");
    const dialog = readFileSync(join(root, "src/components/catalog-duplicate.tsx"), "utf8");
    assert.match(page, /viewName && canManage/);
    assert.match(page, /<CatalogDuplicate/);
    assert.match(dialog, /New list from catalog \(no costs\)/);
    assert.match(dialog, /FitField/);
    assert.match(dialog, /action="catalog.duplicate-nocost"/);
    assert.match(dialog, /if \(event\.key !== "Escape"\) return/);
    assert.match(dialog, /createPortal/);
    assert.doesNotMatch(dialog, /overflow-/);
    assert.match(dialog, /if \(!canManage \|\| !source\) return null/);

    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    const q: Q = async <T>(text: string, params?: unknown[]) => (await db.query<T>(text, params)).rows;
    await db.exec(`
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
    let ran = false;
    await assert.rejects(
      commitMajorStep(q, "user-1", "catalog.duplicate-nocost", "", LOCAL, "Source list -> Blank list", async () => {
        ran = true;
      }),
      (err: unknown) => err instanceof Error && err.message === STEP_UP_GRANT,
    );
    assert.equal(ran, false);
  });
});

describe("catalog price on an estimate line", () => {
  it("honors a catalog zero on a kit and keeps the shared rollup otherwise", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    const q = async <T>(text: string, params?: unknown[]) => (await db.query<T>(text, params)).rows;
    await db.exec(`
      create table parts (
        id serial primary key,
        user_id text not null,
        part_number text not null default '',
        description text not null default '',
        unit_cost double precision not null default 0,
        list_price double precision not null default 0,
        labor_hours double precision not null default 0,
        is_assembly boolean not null default false,
        misc_applies boolean not null default true
      );
      create table assembly_members (
        id serial primary key,
        user_id text not null,
        assembly_id int not null,
        component_id int not null,
        qty double precision not null default 1,
        customer_supplied boolean not null default false
      );
      create table hour_types (
        id serial primary key,
        company_id text not null,
        code text not null,
        source_column text not null default ''
      );
      create table part_hours (
        id serial primary key,
        part_id int not null,
        hour_type_id int not null,
        company_id text not null,
        hours double precision
      );
      create table price_lists (
        id serial primary key,
        shop_id text not null,
        catalog text not null default '',
        status text not null default '',
        applied_at timestamptz
      );
      create table price_list_rows (
        id serial primary key,
        list_id int not null,
        part_number text not null default ''
      );
      create table price_list_row_hours (
        id serial primary key,
        row_id int not null,
        hour_type_id int not null,
        hours double precision
      );
      create table catalog_prices (
        shop_id text not null,
        catalog_name text not null,
        part_id int not null,
        unit_cost double precision not null default 0,
        list_price double precision not null default 0,
        primary key (shop_id, catalog_name, part_id)
      );
      insert into parts (user_id, part_number, description, unit_cost, list_price, is_assembly)
        values ('shop', 'LEAF-1', 'Leaf', 4, 4, false),
               ('shop', 'KIT-1', 'Kit', 11, 11, true);
    `);
    const ids = await q<{ id: number; part_number: string }>(`select id, part_number from parts`);
    const idOf = (part: string) => Number(ids.find((row) => row.part_number === part)?.id);
    await q(`insert into assembly_members (user_id, assembly_id, component_id, qty) values ('shop', $1, $2, 2)`, [
      idOf("KIT-1"),
      idOf("LEAF-1"),
    ]);
    await q(
      `insert into catalog_prices (shop_id, catalog_name, part_id, unit_cost, list_price) values ('shop', 'Blank list', $1, 0, 0)`,
      [idOf("KIT-1")],
    );
    const fromCatalog = await resolveAddedCatalogLine(q, {
      shopId: "shop",
      section: "Material",
      partNumber: "KIT-1",
      description: "Kit",
      unitCost: 99,
      priceList: "Blank list",
      priceFrom: "sent",
    });
    assert.equal(fromCatalog.unitCost, 0);
    const shared = await resolveAddedCatalogLine(q, {
      shopId: "shop",
      section: "Material",
      partNumber: "KIT-1",
      description: "Kit",
      unitCost: 0,
      priceList: "Part price",
      priceFrom: "stored",
    });
    assert.equal(shared.unitCost, 11);
    const rolled = await resolveAddedCatalogLine(q, {
      shopId: "shop",
      section: "Material",
      partNumber: "KIT-1",
      description: "Kit",
      unitCost: 0,
      priceList: "Part price",
      priceFrom: "sent",
    });
    assert.equal(rolled.unitCost, 8);
    const noRow = await resolveAddedCatalogLine(q, {
      shopId: "shop",
      section: "Material",
      partNumber: "KIT-1",
      description: "Kit",
      unitCost: 0,
      priceList: "Open list",
      priceFrom: "sent",
    });
    assert.equal(noRow.unitCost, 8);
    const costs = await q<{ part_number: string; unit_cost: number }>(
      `select part_number, unit_cost from parts order by part_number`,
    );
    assert.equal(Number(costs.find((row) => row.part_number === "KIT-1")?.unit_cost), 11);
    assert.equal(Number(costs.find((row) => row.part_number === "LEAF-1")?.unit_cost), 4);
  });

  it("reprices a draft from the catalog row and leaves a published line alone", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    const q = async <T>(text: string, params?: unknown[]) => (await db.query<T>(text, params)).rows;
    await db.exec(`
      create table parts (
        id serial primary key,
        user_id text not null,
        part_number text not null default '',
        description text not null default '',
        unit_cost double precision not null default 0,
        list_price double precision not null default 0,
        is_assembly boolean not null default false
      );
      create table assembly_members (
        id serial primary key,
        user_id text not null,
        assembly_id int not null,
        component_id int not null,
        qty double precision not null default 1,
        customer_supplied boolean not null default false
      );
      create table catalog_prices (
        shop_id text not null,
        catalog_name text not null,
        part_id int not null,
        unit_cost double precision not null default 0,
        list_price double precision not null default 0
      );
      create table projects (
        id serial primary key,
        user_id text not null,
        status text not null,
        bid_state text
      );
      create table estimate_sections (
        id serial primary key,
        project_id int not null,
        locked boolean not null default false
      );
      create table line_items (
        id serial primary key,
        user_id text not null,
        project_id int not null,
        part_number text,
        description text,
        unit_cost double precision not null default 0,
        purchased boolean not null default false,
        estimate_section_id int,
        price_list text,
        sort_order int not null default 0
      );
      insert into parts (user_id, part_number, description, unit_cost, list_price, is_assembly) values
        ('shop', 'LEAF-1', 'Leaf', 4, 4, false),
        ('shop', 'KIT-ZERO', 'Zero kit', 11, 11, true),
        ('shop', 'KIT-OPEN', 'Open kit', 0, 0, true),
        ('shop', 'KIT-HELD', 'Held kit', 11, 11, true);
    `);
    const ids = await q<{ id: number; part_number: string }>(`select id, part_number from parts`);
    const idOf = (part: string) => Number(ids.find((row) => row.part_number === part)?.id);
    await q(
      `insert into assembly_members (user_id, assembly_id, component_id, qty) values
        ('shop', $1, $2, 2), ('shop', $3, $2, 2), ('shop', $4, $2, 2)`,
      [idOf("KIT-ZERO"), idOf("LEAF-1"), idOf("KIT-OPEN"), idOf("KIT-HELD")],
    );
    await q(
      `insert into catalog_prices (shop_id, catalog_name, part_id, unit_cost, list_price) values ('shop', 'Blank list', $1, 0, 0)`,
      [idOf("KIT-ZERO")],
    );
    const draft = await q<{ id: number }>(
      `insert into projects (user_id, status, bid_state) values ('shop', 'estimate', 'draft') returning id`,
    );
    const held = await q<{ id: number }>(
      `insert into projects (user_id, status, bid_state) values ('shop', 'estimate', 'published') returning id`,
    );
    const draftId = Number(draft[0]?.id);
    const heldId = Number(held[0]?.id);
    await q(
      `insert into line_items (user_id, project_id, part_number, description, unit_cost, price_list, sort_order) values
        ('shop', $1, 'KIT-ZERO', 'Zero kit', 50, 'Blank list', 1),
        ('shop', $1, 'KIT-OPEN', 'Open kit', 1, null, 2),
        ('shop', $1, 'KIT-HELD', 'Held kit', 3, null, 3),
        ('shop', $2, 'KIT-ZERO', 'Zero kit', 50, 'Blank list', 1)`,
      [draftId, heldId],
    );
    const preview = await previewCatalogReprice(q, "shop", draftId);
    const byPart = new Map(preview.map((row) => [row.partNumber, row.catalogCost]));
    assert.equal(byPart.get("KIT-ZERO"), 0);
    assert.equal(byPart.get("KIT-OPEN"), 8);
    assert.equal(byPart.get("KIT-HELD"), 11);
    await assert.rejects(() => previewCatalogReprice(q, "shop", heldId), /draft estimate/);
    const heldLine = await q<{ unit_cost: number }>(`select unit_cost from line_items where project_id = $1`, [heldId]);
    assert.equal(Number(heldLine[0]?.unit_cost), 50);
    const shared = await q<{ unit_cost: number }>(`select unit_cost from parts where part_number = 'KIT-ZERO'`);
    assert.equal(Number(shared[0]?.unit_cost), 11);
  });
});

describe("part price write", () => {
  it("writes a selected catalog only, and the shared price when no catalog is selected", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    const q: CatalogQuery = async <T>(text: string, params?: unknown[]) => (await db.query<T>(text, params)).rows;
    await db.exec(`
      ${NAMES_SQL}
      create table parts (
        id serial primary key,
        user_id text not null,
        part_number text not null default '',
        catalogs text not null default '[]',
        unit_cost double precision not null default 0,
        list_price double precision not null default 0
      );
      create table catalog_prices (
        shop_id text not null,
        catalog_name text not null,
        part_id int not null,
        unit_cost double precision not null default 0,
        list_price double precision not null default 0,
        primary key (shop_id, catalog_name, part_id)
      );
    `);
    const inserted = await q<{ id: number }>(
      `insert into parts (user_id, part_number, unit_cost, list_price) values ('shop', 'PN-1', 6.25, 7.5) returning id`,
    );
    const id = Number(inserted[0]?.id);
    assert.equal(await applyPartPriceEdit(q, "shop", id, "Blank list", 3.25, 3.25), "catalog");
    const shared = await q<{ unit_cost: string; list_price: string }>(
      `select unit_cost::text as unit_cost, list_price::text as list_price from parts where id = $1`,
      [id],
    );
    assert.deepEqual(shared[0], { unit_cost: "6.25", list_price: "7.5" });
    const catalog = await q<{ unit_cost: number; list_price: number }>(
      `select unit_cost, list_price from catalog_prices where catalog_name = 'Blank list' and part_id = $1`,
      [id],
    );
    assert.equal(Number(catalog[0]?.unit_cost), 3.25);
    assert.equal(Number(catalog[0]?.list_price), 3.25);
    assert.equal(await applyPartPriceEdit(q, "shop", id, "", 8, 9), "shared");
    const sharedNext = await q<{ unit_cost: number; list_price: number }>(
      `select unit_cost, list_price from parts where id = $1`,
      [id],
    );
    assert.equal(Number(sharedNext[0]?.unit_cost), 8);
    assert.equal(Number(sharedNext[0]?.list_price), 9);
    const catalogNext = await q<{ unit_cost: number; list_price: number }>(
      `select unit_cost, list_price from catalog_prices where catalog_name = 'Blank list' and part_id = $1`,
      [id],
    );
    assert.equal(Number(catalogNext[0]?.unit_cost), 3.25);
    assert.equal(Number(catalogNext[0]?.list_price), 3.25);
    const page = readFileSync(join(root, "src/routes/material.tsx"), "utf8");
    assert.match(page, /catalog: picked \|\| undefined/);
    assert.match(page, /touchPrices: false/);
  });
});
