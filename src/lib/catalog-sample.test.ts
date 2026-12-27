import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  CLEAR_SAMPLE_DENIED,
  bundledMaterialMatch,
  canClearSampleCatalog,
  catalogSeedPlan,
  deleteSampleCatalog,
  isSampleOrDemoShop,
  readSampleState,
  sampleCatalogShopIds,
  sampleClearConfirm,
  sampleClearVisible,
} from "./catalog-sample.ts";

describe("sample catalog is only for sample and demo shops", () => {
  it("recognizes the sample shops and the demo shop", () => {
    assert.equal(isSampleOrDemoShop("sample-owner"), true);
    assert.equal(isSampleOrDemoShop("sample-lexington"), true);
    assert.equal(isSampleOrDemoShop("demo-shop-owner"), true);
    assert.equal(isSampleOrDemoShop("shop-real"), false);
  });

  it("loads the file once into an empty sample shop and never into a real shop", () => {
    assert.equal(catalogSeedPlan("shop-real", 0, null), "skip");
    assert.equal(catalogSeedPlan("shop-real", 0, "cleared"), "skip");
    assert.equal(catalogSeedPlan("sample-owner", 0, null), "load");
    assert.equal(catalogSeedPlan("sample-lexington", 0, null), "load");
    assert.equal(catalogSeedPlan("demo-shop-owner", 0, null), "load");
    assert.equal(catalogSeedPlan("sample-owner", 1, null), "skip");
    assert.equal(catalogSeedPlan("sample-owner", 0, "loaded"), "skip");
    assert.equal(catalogSeedPlan("sample-owner", 0, "cleared"), "skip");
    assert.equal(readSampleState("loaded"), "loaded");
    assert.equal(readSampleState("nope"), null);
  });

  it("only the owner can clear it", () => {
    assert.equal(canClearSampleCatalog({ isOwner: true }), true);
    assert.equal(canClearSampleCatalog({ isOwner: false }), false);
    assert.match(CLEAR_SAMPLE_DENIED, /owner/i);
    assert.doesNotMatch(CLEAR_SAMPLE_DENIED, /BOSS/i);
  });
});

describe("the importer never deletes a catalog", () => {
  it("does not delete parts or assemblies, and marks sample rows", () => {
    const src = readFileSync(join(import.meta.dirname, "import-catalog.ts"), "utf8");
    assert.doesNotMatch(src, /delete\s+from\s+(parts|assembly_members)/i);
    assert.match(src, /isSampleOrDemoShop/);
    assert.match(src, /from_sample:\s*true/);
    assert.match(readFileSync(join(import.meta.dirname, "parts.ts"), "utf8"), /isSampleOrDemoShop/);
    assert.match(readFileSync(join(import.meta.dirname, "assembly-boms.ts"), "utf8"), /isSampleOrDemoShop/);
    const button = readFileSync(join(import.meta.dirname, "../components/clear-sample-catalog.tsx"), "utf8");
    assert.match(button, /Clear sample catalog/);
    assert.match(button, /window\.confirm/);
    assert.match(button, /sampleClearConfirm/);
    assert.match(readFileSync(join(import.meta.dirname, "parts.ts"), "utf8"), /canClearSampleCatalog/);
  });
});

describe("clear sample catalog", () => {
  it("names shop assemblies that use sample parts, and says those parts stay", () => {
    assert.equal(
      sampleClearConfirm([]),
      "Remove the sample parts and assemblies? Parts and assemblies your shop added stay.",
    );
    const one = sampleClearConfirm(["Our skid"]);
    assert.match(one, /1 of your assemblies \(Our skid\) uses sample parts/);
    assert.match(one, /no longer marked as sample/);
    const two = sampleClearConfirm(["Pump skid", "Valve rack"]);
    assert.match(two, /2 of your assemblies \(Pump skid, Valve rack\) use sample parts/);
    assert.match(two, /no longer marked as sample/);
  });

  it("removes only sample rows and the links that use them", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    const sql = {
      query: async <T>(text: string, params?: unknown[]) => (await db.query<T>(text, params)).rows,
    };
    await db.exec(`
      create table parts (
        id serial primary key,
        user_id text not null,
        description text not null,
        is_assembly boolean not null default false,
        from_sample boolean not null default false
      );
      create table assembly_members (
        id serial primary key,
        user_id text not null,
        assembly_id int not null references parts(id) on delete cascade,
        component_id int not null references parts(id) on delete restrict,
        qty double precision not null default 1
      );
      create table catalog_sample_state (
        shop_id text primary key,
        state text not null,
        at timestamptz not null default now()
      );
    `);
    const id = async (description: string, sample: boolean, assembly: boolean) =>
      (
        await sql.query<{ id: number }>(
          `insert into parts (user_id, description, is_assembly, from_sample) values ('shop', $1, $2, $3) returning id`,
          [description, assembly, sample],
        )
      )[0].id;
    const samplePart = await id("Sample valve", true, false);
    const realPart = await id("Our valve", false, false);
    const sampleAsm = await id("Sample skid", true, true);
    const realAsm = await id("Our skid", false, true);
    const link = (assemblyId: number, componentId: number) =>
      sql.query(
        `insert into assembly_members (user_id, assembly_id, component_id) values ('shop', $1, $2)`,
        [assemblyId, componentId],
      );
    await link(sampleAsm, samplePart);
    await link(realAsm, samplePart);
    await link(realAsm, realPart);

    const removed = await deleteSampleCatalog(sql, "shop");
    assert.deepEqual(removed, { parts: 0, assemblies: 1, keptParts: 1, affected: ["Our skid"] });

    const left = await sql.query<{ description: string; from_sample: boolean }>(
      `select description, from_sample from parts order by description`,
    );
    assert.deepEqual(left, [
      { description: "Our skid", from_sample: false },
      { description: "Our valve", from_sample: false },
      { description: "Sample valve", from_sample: false },
    ]);
    const members = await sql.query<{ assembly_id: number; component_id: number }>(
      `select assembly_id, component_id from assembly_members order by component_id`,
    );
    assert.deepEqual(
      members,
      [
        { assembly_id: realAsm, component_id: samplePart },
        { assembly_id: realAsm, component_id: realPart },
      ].sort((a, b) => a.component_id - b.component_id),
    );
    const state = await sql.query<{ state: string }>(`select state from catalog_sample_state where shop_id = 'shop'`);
    assert.equal(state[0]?.state, "cleared");
    assert.equal(catalogSeedPlan("shop", 0, "cleared"), "skip");
    assert.equal(catalogSeedPlan("sample-owner", 0, "cleared"), "skip");
  });
});

describe("sample parts stay marked until they are edited", () => {
  it("keeps the clear button while any sample rows remain", () => {
    assert.equal(sampleClearVisible({ canClear: true, parts: 10041, assemblies: 0 }), true);
    assert.equal(sampleClearVisible({ canClear: true, parts: 0, assemblies: 1 }), true);
    assert.equal(sampleClearVisible({ canClear: true, parts: 0, assemblies: 0 }), false);
    assert.equal(sampleClearVisible({ canClear: false, parts: 4, assemblies: 1 }), false);
    assert.equal(sampleClearVisible(null), false);
    const button = readFileSync(join(import.meta.dirname, "../components/clear-sample-catalog.tsx"), "utf8");
    assert.match(button, /sampleClearVisible/);
  });

  it("flags unedited sample parts and leaves added or edited parts", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const sqlFile = readFileSync(join(import.meta.dirname, "../../migrations/0099_sample_part_flag.sql"), "utf8");
    // The bundled materials list was removed from the repository, so 0099 carries no rows.
    assert.match(sqlFile, /bundled rows: 0/);
    assert.doesNotMatch(sqlFile, /^\('/m);
    for (const shop of sampleCatalogShopIds()) assert.match(sqlFile, new RegExp(`'${shop}'`));
    assert.doesNotMatch(sqlFile, /shop-real/);
    const bundled = bundledMaterialMatch({
      part_number: "SAMPLE-1",
      description: "Sample valve",
      unit_cost: "145",
      list_price: "1",
      notes: "",
    });
    assert.equal(bundled.partNumber, "SAMPLE-1");

    const db = new PGlite();
    await db.exec(`
      create table parts (
        id serial primary key,
        user_id text not null,
        part_number text not null default '',
        description text not null,
        unit_cost double precision not null default 0,
        list_price double precision not null default 0,
        notes text not null default '',
        is_assembly boolean not null default false,
        from_sample boolean not null default false
      );
      create table assembly_members (
        id serial primary key,
        user_id text not null,
        assembly_id int not null,
        component_id int not null
      );
      create table catalog_sample_state (
        shop_id text primary key,
        state text not null,
        at timestamptz not null default now()
      );
    `);
    const add = (user: string, part: string, description: string, cost: string, list: string, notes: string) =>
      db.query(
        `insert into parts (user_id, part_number, description, unit_cost, list_price, notes)
         values ($1, $2, $3, $4, $5, $6)`,
        [user, part, description, Number(cost), Number(list), notes],
      );
    await add("sample-owner", bundled.partNumber, bundled.description, bundled.unitCost, bundled.listPrice, bundled.notes);
    await add("sample-owner", bundled.partNumber, bundled.description, bundled.unitCost, bundled.listPrice, "we changed the notes");
    await add("sample-owner", "OUR-1", "Valve we added", "12.00", "15.00", "");
    await add("sample-owner", bundled.partNumber, bundled.description, "1.00", bundled.listPrice, bundled.notes);
    await add("shop-real", bundled.partNumber, bundled.description, bundled.unitCost, bundled.listPrice, bundled.notes);
    await db.exec(sqlFile);
    const rows = (
      await db.query<{ part_number: string; user_id: string; from_sample: boolean }>(
        `select user_id, part_number, from_sample from parts order by user_id, part_number`,
      )
    ).rows;
    const flagged = rows.filter((r) => r.from_sample);
    // 0099 no longer carries the bundled list, so re-running it flags nothing new.
    assert.deepEqual(flagged, []);
    // Rows an earlier run of 0099 flagged stay flagged, and Clear still removes them.
    await db.query(`update parts set from_sample = true where user_id = 'sample-owner' and notes = '' and unit_cost = 145`);
    assert.equal(rows.filter((r) => r.user_id === "sample-owner").length, 4);

    const removed = await deleteSampleCatalog(
      { query: async <T>(text: string, params?: unknown[]) => (await db.query<T>(text, params)).rows },
      "sample-owner",
    );
    assert.equal(removed.parts, 1);
    const left = (
      await db.query<{ part_number: string; notes: string; unit_cost: number }>(
        `select part_number, notes, unit_cost from parts where user_id = 'sample-owner' order by part_number, notes, unit_cost`,
      )
    ).rows;
    assert.equal(left.length, 3);
    assert.ok(left.some((r) => r.part_number === "OUR-1"));
    assert.ok(left.some((r) => r.notes === "we changed the notes"));
    assert.ok(left.some((r) => r.part_number === bundled.partNumber && Number(r.unit_cost) === 1));
  });
});
