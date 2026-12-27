import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { relinkKitMembers } from "./gvoss-assembly.ts";
import { mergePlainDuplicate } from "./part-duplicate-merge.ts";
import { choosePartMatch, duplicateGroups, partMatchExpr, partMatchKey, type PartCandidate } from "./part-match.ts";

const priced = (id: number, partNumber: string, unitCost: number, manufacturer = "Allen-Bradley"): PartCandidate => ({
  id,
  partNumber,
  manufacturer,
  unitCost,
  listPrice: unitCost,
  isAssembly: false,
  active: true,
});

describe("part number match key", () => {
  it("strips whitespace and dashes only, and still matches 1756-EN2T", () => {
    assert.equal(partMatchKey("1756-EN2T"), "1756EN2T");
    assert.equal(partMatchKey("1756EN2T"), "1756EN2T");
    assert.equal(partMatchKey(" 1756 en2t "), "1756EN2T");
    assert.equal(partMatchKey("1756\u00a0EN2T"), "1756EN2T");
    assert.equal(partMatchKey("1756\u2013EN2T"), "1756EN2T");
    assert.equal(partMatchKey("1756\u2014EN2T"), "1756EN2T");
    assert.equal(partMatchKey("1756-L82ES"), partMatchKey("1756L82ES"));
    assert.equal(partMatchKey("2711PT7C22D9P-K"), partMatchKey("2711PT7C22D9PK"));
    assert.notEqual(partMatchKey("1756.EN2T"), partMatchKey("1756EN2T"));
    assert.notEqual(partMatchKey("1756/EN2T"), partMatchKey("1756EN2T"));
    assert.notEqual(partMatchKey("1756\\EN2T"), partMatchKey("1756EN2T"));
    assert.notEqual(partMatchKey("2711PT7C22D9P-K"), partMatchKey("2711PT7C22D9P.K"));
    assert.notEqual(partMatchKey("2711PT7C22D9P-K"), partMatchKey("2711PT7C22D9P/K"));
  });

  it("does not collapse a half-amp fuse into a 12 amp fuse", () => {
    const pairs = [
      ["ABC-1/2-R", "ABC-12-R"],
      ["AGC-1/2-R", "AGC-12-R"],
      ["AGC-1/4-R", "AGC-14-R"],
      ["FNQ-R-1/2", "FNQ-R-12"],
      ["LP-CC-1/2", "LP-CC-12"],
      ["ATDR-1/2", "ATDR-12"],
    ];
    for (const [half, whole] of pairs) {
      assert.notEqual(partMatchKey(half), partMatchKey(whole), half);
    }
    const catalog = [priced(1, "ABC-1/2-R", 4), priced(2, "ABC-12-R", 5)];
    const hit = choosePartMatch(catalog, { partNumber: "ABC-1/2-R" });
    assert.equal(hit.status, "one");
    if (hit.status === "one") assert.equal(hit.part.id, 1);
  });

  it("does not collapse a 1.5 m cord into a 15 m cord", () => {
    const pairs = [
      ["RKC-1.5M", "RKC-15M"],
      ["RKE-1.5M", "RKE-15M"],
      ["RSM-1.5M", "RSM-15M"],
      ["RSSD-1.5M", "RSSD-15M"],
    ];
    for (const [short, long] of pairs) {
      assert.notEqual(partMatchKey(short), partMatchKey(long), short);
    }
    const groups = duplicateGroups([
      priced(1, "RKC-1.5M", 10),
      priced(2, "RKC-15M", 20),
      priced(3, "1756-EN2T", 1),
      priced(4, "1756EN2T", 2),
    ]);
    assert.equal(groups.length, 1);
    assert.equal(groups[0]?.key, "1756EN2T");
  });

  it("uses the same expression in Postgres", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    const samples = [
      "1756-EN2T",
      "1756EN2T",
      "1756 EN2T",
      "1756\u00a0EN2T",
      "1756\u2013EN2T",
      "1756\u2014EN2T",
      "1756.EN2T",
      "1756/EN2T",
      "ABC-1/2-R",
      "ABC-12-R",
      "RKC-1.5M",
      "RKC-15M",
      "2711PT7C22D9P-K",
    ];
    for (const sample of samples) {
      const row = (
        await db.query<{ key: string }>(`select ${partMatchExpr("$1")} as key`, [sample])
      ).rows[0];
      assert.equal(row?.key, partMatchKey(sample), sample);
    }
    const different = await db.query<{ same: boolean }>(
      `select ${partMatchExpr("$1")} = ${partMatchExpr("$2")} as same`,
      ["ABC-1/2-R", "ABC-12-R"],
    );
    assert.equal(different.rows[0]?.same, false);
    const cord = await db.query<{ same: boolean }>(
      `select ${partMatchExpr("$1")} = ${partMatchExpr("$2")} as same`,
      ["RKC-1.5M", "RKC-15M"],
    );
    assert.equal(cord.rows[0]?.same, false);
    const dashed = await db.query<{ same: boolean }>(
      `select ${partMatchExpr("$1")} = ${partMatchExpr("$2")} as same`,
      ["1756-EN2T", "1756EN2T"],
    );
    assert.equal(dashed.rows[0]?.same, true);
    await db.close();
  });
});

describe("choose a catalog part", () => {
  const catalog = [
    priced(112534, "1756EN2T", 3631.41),
    priced(184004, "1756-EN2T", 0),
    priced(112640, "1756L82ES", 9168.93),
    priced(184005, "1756-L82ES", 0),
  ];

  it("prefers the priced row and does not need a new part", () => {
    const hit = choosePartMatch(catalog, { partNumber: "1756-EN2T", manufacturer: "Allen-Bradley" });
    assert.equal(hit.status, "one");
    if (hit.status === "one") assert.equal(hit.part.id, 112534);
  });

  it("prefers the same manufacturer before the price", () => {
    const rows = [
      priced(1, "1756-EN2T", 10, "Other"),
      priced(2, "1756EN2T", 1, "Allen-Bradley"),
    ];
    const hit = choosePartMatch(rows, { partNumber: "1756-EN2T", manufacturer: "Allen-Bradley" });
    assert.equal(hit.status, "one");
    if (hit.status === "one") assert.equal(hit.part.id, 2);
  });

  it("reports an ambiguous match when two priced rows remain", () => {
    const rows = [priced(1, "1756-EN2T", 10), priced(2, "1756EN2T", 12)];
    const hit = choosePartMatch(rows, { partNumber: "1756-EN2T", manufacturer: "Allen-Bradley" });
    assert.equal(hit.status, "ambiguous");
    if (hit.status === "ambiguous") assert.equal(hit.parts.length, 2);
  });

  it("ignores a retired zero twin once the priced part is active", () => {
    const rows = [
      priced(112534, "1756EN2T", 3631.41),
      { ...priced(184004, "1756-EN2T", 0), active: false },
    ];
    const hit = choosePartMatch(rows, { partNumber: "1756-EN2T" });
    assert.equal(hit.status, "one");
    if (hit.status === "one") assert.equal(hit.part.id, 112534);
  });

  it("groups normalized duplicates and lists the priced part first", () => {
    const groups = duplicateGroups([
      { ...priced(184004, "1756-EN2T", 0), description: "zero" },
      { ...priced(112534, "1756EN2T", 3631.41), description: "list" },
      priced(9, "OTHER", 5),
    ]);
    assert.equal(groups.length, 1);
    assert.equal(groups[0]?.key, "1756EN2T");
    assert.deepEqual(groups[0]?.parts.map((part) => part.id), [112534, 184004]);
  });
});

describe("relink and merge", () => {
  it("keeps the index expression identical to the migration", () => {
    const sql = readFileSync(join(import.meta.dirname, "../../migrations/0191_part_match_key_v2.sql"), "utf8");
    assert.match(sql, /drop index if exists parts_user_part_match_idx/);
    assert.match(sql, /create index if not exists parts_user_part_match_idx/);
    assert.match(sql, /lock_timeout = '5s'/);
    assert.ok(sql.includes(partMatchExpr("part_number")));
    assert.match(sql, /where coalesce\(is_assembly, false\) = false and part_number <> ''/);
    assert.doesNotMatch(sql, /update parts set/i);
  });

  it("relinks a dashed zero member to the priced part and does not create another", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    const q = async <T>(text: string, params?: unknown[]) => (await db.query<T>(text, params)).rows;
    await db.exec(`
      create table parts (
        id int primary key,
        user_id text not null,
        part_number text not null,
        description text not null default '',
        manufacturer text not null default '',
        unit_cost double precision not null default 0,
        list_price double precision not null default 0,
        is_assembly boolean not null default false,
        active boolean not null default true,
        notes text not null default ''
      );
      create table assembly_members (
        id serial primary key,
        user_id text not null,
        assembly_id int not null,
        component_id int not null,
        qty double precision not null default 1
      );
      create table catalog_prices (
        shop_id text not null,
        catalog_name text not null,
        part_id int not null,
        unit_cost double precision not null default 0,
        list_price double precision not null default 0,
        primary key (shop_id, catalog_name, part_id)
      );
      create table part_hours (
        company_id text not null,
        part_id int not null,
        hour_type_id int not null,
        hours double precision not null default 0,
        primary key (company_id, part_id, hour_type_id)
      );
      create table customer_part_prices (shop_id text, part_id int);
      create table job_materials (part_id int, source_member_part_id int);
    `);
    await db.exec(`
      insert into parts (id, user_id, part_number, unit_cost, list_price) values
        (112534, 'shop', '1756EN2T', 3631.41, 3631.41),
        (184004, 'shop', '1756-EN2T', 0, 0),
        (127619, 'shop', '1756-EN2T', 0, 0);
      update parts set is_assembly = true where id = 127619;
      insert into assembly_members (user_id, assembly_id, component_id, qty) values ('shop', 127619, 184004, 1);
    `);
    await relinkKitMembers(q, "shop", 127619, 112534, "1756-EN2T");
    const linked = (await db.query<{ component_id: number }>(`select component_id from assembly_members where assembly_id = 127619`)).rows;
    assert.deepEqual(linked.map((row) => Number(row.component_id)), [112534]);
    const stillThere = (await db.query<{ id: number }>(`select id from parts where id = 184004`)).rows;
    assert.equal(stillThere.length, 1);
    await mergePlainDuplicate(q, "shop", 112534, 184004);
    const retired = (await db.query<{ active: boolean; notes: string }>(`select active, notes from parts where id = 184004`)).rows[0];
    assert.equal(retired?.active, false);
    assert.match(retired?.notes ?? "", /1756EN2T/);
    const kept = (await db.query<{ unit_cost: number }>(`select unit_cost from parts where id = 112534`)).rows[0];
    assert.equal(Number(kept?.unit_cost), 3631.41);
    await db.close();
  });
});
