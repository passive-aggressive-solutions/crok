import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { sheetTemplateHours, type WorkSheet } from "./estimating-workbook-core.ts";
import {
  adjustedHours,
  canEditHourTypes,
  catalogEngHours,
  rollupHours,
  shopHoursFromTemplate,
  STANDARD_HOUR_TYPES,
} from "./hour-types-core.ts";

function sheet(cells: Record<string, { v?: number; f?: string }>): WorkSheet {
  const col = (letters: string) => letters.split("").reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0);
  const map = new Map<string, { v?: number; f?: string }>();
  for (const [addr, cell] of Object.entries(cells)) {
    const match = /^([A-Z]+)(\d+)$/.exec(addr);
    if (!match) throw new Error(addr);
    map.set(`${match[2]}:${col(match[1])}`, cell);
  }
  return {
    name: "ASM",
    maxRow: 3,
    maxCol: 120,
    hasTable: false,
    cell: (row, column) => map.get(`${row}:${column}`) ?? {},
  };
}

describe("template hour row", () => {
  it("reads cached I16 through I18 and leaves the other hour types at 0", () => {
    const hours = sheetTemplateHours(sheet({
      I16: { v: 2.4 },
      I17: { v: 3 },
      I18: { v: 0.6 },
      DA1: { f: '=IF(ISTEXT($C213),INDIRECT("\'"&$C213&"\'!da1"),0)', v: 9 },
    }));
    const byCode = Object.fromEntries(hours.map((row) => [row.code, row.hours]));
    assert.equal(byCode.eng, 2.4);
    assert.equal(byCode.eng_ot, 0);
    assert.equal(byCode.shop, 3);
    assert.equal(byCode.su_db, 0.6);
    assert.equal(byCode.su_db_ot, 0);
    assert.equal(byCode.sb, 0);
    assert.equal(byCode.sb_ot, 0);
    assert.equal(byCode.shop_wire, 0);
    assert.deepEqual(hours.map((row) => row.column), ["DA", "DB", "DC", "DD", "DE", "DF", "DG", "DH"]);
    assert.equal(shopHoursFromTemplate(hours), 3);
    assert.equal(catalogEngHours(1.25, [{ qty: 4, engHours: 2 }]), 1.25);
    assert.equal(catalogEngHours(0, [{ qty: 2, engHours: 1.5 }, { qty: 1, engHours: 0.25 }]), 3.25);
    assert.equal(catalogEngHours(0, []), 0);
  });
});

describe("hour rollup and adjustment", () => {
  it("multiplies qty and applies a per-type fraction without touching price", () => {
    const rolled = rollupHours([
      { qty: 2, hours: [{ code: "eng", hours: 2.4 }, { code: "shop", hours: 1 }] },
      { qty: 1, hours: [{ code: "eng", hours: 0.6 }] },
    ]);
    const close = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} vs ${expected}`);
    close(rolled.find((row) => row.code === "eng")?.hours ?? 0, 5.4);
    assert.equal(rolled.find((row) => row.code === "shop")?.hours, 2);
    close(adjustedHours(2.4, 3, 0), 7.2);
    close(adjustedHours(2.4, 3, 0.25), 5.4);
    assert.equal(adjustedHours(2.4, 3, 1), 0);
  });

  it("lets an owner or admin change types and leaves everyone else on view", () => {
    assert.equal(canEditHourTypes({ role: "owner", isOwner: true, isDeveloper: false }), true);
    assert.equal(canEditHourTypes({ role: "Admin", isOwner: false, isDeveloper: false }), true);
    assert.equal(canEditHourTypes({ role: "estimator", isOwner: false, isDeveloper: true }), true);
    assert.equal(canEditHourTypes({ role: "estimator", isOwner: false, isDeveloper: false }), false);
    assert.equal(canEditHourTypes({ role: "chief_estimator", isOwner: false, isDeveloper: false }), false);
    assert.equal(STANDARD_HOUR_TYPES.length, 8);
  });
});

describe("hour type migration", () => {
  it("is idempotent and does not copy part hours", async () => {
    const sql = readFileSync(join(import.meta.dirname, "../../migrations/0189_engineering_hours.sql"), "utf8");
    assert.match(sql, /create table if not exists hour_types/);
    assert.match(sql, /create table if not exists part_hours/);
    assert.match(sql, /create table if not exists price_list_row_hours/);
    assert.doesNotMatch(sql, /update\s+parts\s+set/i);
    assert.doesNotMatch(sql, /labor_hours\s*=/);
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    await db.exec(`
      create table parts (id serial primary key, user_id text not null, labor_hours double precision not null default 0);
      create table employees (id serial primary key, shop_id text not null);
      create table print_prefs (user_id text primary key);
      insert into parts (user_id, labor_hours) values ('shop-a', 4.5);
      insert into employees (shop_id) values ('shop-b');
    `);
    await db.exec(sql);
    await db.exec(sql);
    const types = await db.query<{ company_id: string; n: number }>(
      `select company_id, count(*)::int as n from hour_types group by company_id order by company_id`,
    );
    assert.deepEqual(types.rows.map((row) => [row.company_id, Number(row.n)]), [["shop-a", 8], ["shop-b", 8]]);
    const labor = await db.query<{ labor_hours: number }>(`select labor_hours from parts`);
    assert.equal(Number(labor.rows[0]?.labor_hours), 4.5);
    const copied = await db.query<{ n: number }>(`select count(*)::int as n from part_hours`);
    assert.equal(Number(copied.rows[0]?.n), 0);
    await db.close();
  });
});
