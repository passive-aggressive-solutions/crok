import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import {
  catalogPriceDiffers,
  catalogRepriceChanges,
  catalogSelectWidth,
  DEFAULT_PRICE_DRIFT_THRESHOLD,
  priceDriftOver,
  displayHours,
  memberExtendedCost,
  memberRollupLabel,
  moneyFieldText,
  nonNegativeHours,
  partNotesBox,
} from "./catalog-editor.ts";
import { MEMBER_COST_SELECT, MEMBER_COUNT_SELECT } from "./member-cost.ts";
import { formatMoney } from "./money.ts";

const root = join(import.meta.dirname, "../..");

describe("catalog editor display", () => {
  it("shows currency to the cent and keeps the stored digits while editing", () => {
    assert.equal(moneyFieldText("133.2449", false), formatMoney(133.2449));
    assert.equal(formatMoney(133.2449), "$133.24");
    assert.equal(moneyFieldText("133.2449", true), "133.2449");
    assert.equal(moneyFieldText("", false), "");
    assert.equal(moneyFieldText("  ", true), "  ");
  });

  it("rolls sub-parts up as qty times cost and leaves the catalog price beside it", () => {
    assert.equal(memberExtendedCost([{ qty: 1, unitCost: 450.91 }]), 450.91);
    assert.equal(memberExtendedCost([{ qty: 2, unitCost: 10 }, { qty: 0.5, unitCost: 4 }]), 22);
    assert.equal(memberExtendedCost([]), 0);
    assert.equal(catalogPriceDiffers(133.2449, 450.91), true);
    assert.equal(catalogPriceDiffers(133.2449, 133.24), false);
    assert.equal(priceDriftOver(10000, 5500, DEFAULT_PRICE_DRIFT_THRESHOLD), true);
    assert.equal(priceDriftOver(100, 100.4, 1), false);
    assert.equal(priceDriftOver(100, 100, 0), false);
    assert.deepEqual(
      catalogRepriceChanges([
        { lineId: 1, partNumber: " KIT-1 ", description: " Panel kit ", unitCost: 5500, catalogCost: 10000 },
        { lineId: 2, partNumber: "KIT-1", description: "Panel kit", unitCost: 10000, catalogCost: 10000 },
      ]),
      [{ lineId: 1, partNumber: "KIT-1", description: "Panel kit", unitCost: 5500, catalogCost: 10000 }],
    );
    assert.equal(memberRollupLabel(450.91), "Sub-parts $450.91");
  });

  it("shows hours to two decimals and keeps four on a save", () => {
    assert.equal(displayHours(4.4199999999999), "4.42");
    assert.equal(displayHours(20.400000000000006), "20.40");
    assert.equal(displayHours(0), "0.00");
    assert.equal(nonNegativeHours(1.234567, "Shop hours"), 1.2346);
    assert.equal(nonNegativeHours(4.42, "Eng hours"), 4.42);
    const page = readFileSync(join(root, "src/routes/material.tsx"), "utf8");
    const picker = readFileSync(join(root, "src/components/part-picker.tsx"), "utf8");
    const hours = readFileSync(join(root, "src/components/part-hours.tsx"), "utf8");
    assert.match(page, /data-testid="price-vs-subparts"/);
    assert.match(page, /Price vs sub-parts/);
    assert.match(page, /Eng \{displayHours/);
    assert.match(page, /Shop \{displayHours/);
    assert.match(page, /parts-id-hours/);
    assert.doesNotMatch(page, /Stored /);
    assert.doesNotMatch(page, /differs from stored/);
    assert.match(picker, /data-testid="picker-hour-pair"/);
    assert.match(picker, /parts-id-hours/);
    assert.doesNotMatch(picker, /text-\[10px\]/);
    assert.match(hours, /All hour types/);
    assert.match(hours, /data-testid="all-hour-types"/);
  });

  it("sizes notes to the text, then wraps at the row", () => {
    const line = 28;
    const min = 128;
    assert.deepEqual(partNotesBox({ textWidth: 40, available: 400, min, line, contentHeight: 28 }), {
      width: min,
      height: line,
    });
    assert.deepEqual(partNotesBox({ textWidth: 240, available: 400, min, line, contentHeight: 29 }), {
      width: 240,
      height: line,
    });
    assert.deepEqual(partNotesBox({ textWidth: 240, available: 400, min, line, contentHeight: 32 }), {
      width: 240,
      height: 32,
    });
    assert.deepEqual(partNotesBox({ textWidth: 900, available: 400, min, line, contentHeight: 84 }), {
      width: 400,
      height: 84,
    });
    assert.deepEqual(partNotesBox({ textWidth: 200, available: 80, min, line, contentHeight: 56 }), {
      width: 80,
      height: 56,
    });
    assert.deepEqual(partNotesBox({ textWidth: 160, available: 400, min, line, contentHeight: 70 }), {
      width: 160,
      height: 70,
    });
  });

  it("puts MISC in the part card header and lets notes size themselves", () => {
    const page = readFileSync(join(root, "src/routes/material.tsx"), "utf8");
    const css = readFileSync(join(root, "src/styles.css"), "utf8");
    assert.match(page, /data-testid="part-misc-header"/);
    assert.match(page, /partNotesBox/);
    assert.match(page, /data-testid="part-notes"/);
    assert.match(page, /type="checkbox"/);
    const cost = page.slice(page.indexOf('area="parts-cost"'), page.indexOf('area="parts-list"'));
    assert.doesNotMatch(cost, /type="checkbox"/);
    assert.doesNotMatch(cost, /part-misc-applies/);
    const notes = page.slice(page.indexOf('area="parts-notes"'), page.indexOf("parts-action"));
    assert.doesNotMatch(notes, /Expand/);
    assert.doesNotMatch(notes, /Collapse/);
    assert.match(page, /Expand notes/);
    assert.match(css, /\.part-notes-input/);
    assert.match(css, /\.parts-columns-form \{[^}]*align-items:\s*start/);
  });

  it("fits the catalog menu between a short label and a long one", () => {
    assert.equal(catalogSelectWidth("PARTLIST"), "clamp(8rem, 14ch, 18rem)");
    assert.equal(catalogSelectWidth("All"), "clamp(8rem, 9ch, 18rem)");
    assert.equal(catalogSelectWidth("GVOSS All Templates"), "clamp(8rem, 25ch, 18rem)");
    assert.equal(catalogSelectWidth("  "), "clamp(8rem, 9ch, 18rem)");
  });

  it("does not replace the price an estimate copies", () => {
    const page = readFileSync(join(root, "src/routes/material.tsx"), "utf8");
    const draft = readFileSync(join(root, "src/lib/material-draft.ts"), "utf8");
    const parts = readFileSync(join(root, "src/lib/parts.ts"), "utf8");
    const update = parts.slice(parts.indexOf("export const upsertPart"), parts.indexOf("export const deletePart"));
    assert.match(page, /unitCost: moneyInput\(p\.unitCost\)/);
    assert.doesNotMatch(page, /unitCost: String\([^)]*member/);
    assert.doesNotMatch(page, /moneyInput\([^)]*member/);
    assert.match(draft, /estimateCost \?\? event\.item\.unitCost/);
    assert.match(update, /applyPartPriceEdit/);
    assert.doesNotMatch(update, /MEMBER_COST_SELECT/);
    const core = readFileSync(join(root, "src/lib/shop-catalog-core.ts"), "utf8");
    const priceFn = core.slice(core.indexOf("export async function applyPartPriceEdit"), core.indexOf("export const DUPLICATE_PRICE_SQL"));
    assert.match(priceFn, /update parts set unit_cost = \$1, list_price = \$2/);
    assert.match(priceFn, /attachPartCatalog/);
    const catalogBranch = priceFn.slice(0, priceFn.indexOf("update parts set unit_cost"));
    assert.match(catalogBranch, /attachPartCatalog/);
    assert.doesNotMatch(catalogBranch, /unit_cost/);
    const members = parts.slice(parts.indexOf("export const setPartMembers"));
    assert.doesNotMatch(members, /unit_cost =/);
  });
});

describe("sub-parts total query", () => {
  it("sums qty times cost and does not change the catalog price", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    await db.exec(`
      create table parts (
        id serial primary key,
        user_id text not null,
        unit_cost double precision not null default 0,
        list_price double precision not null default 0
      );
      create table assembly_members (
        id serial primary key,
        user_id text not null,
        assembly_id int not null,
        component_id int not null,
        qty double precision not null,
        customer_supplied boolean not null default false
      );
    `);
    const parent = (
      await db.query<{ id: number }>(
        `insert into parts (user_id, unit_cost, list_price) values ('shop', 133.2449, 133.2449) returning id`,
      )
    ).rows[0]!.id;
    const child = (
      await db.query<{ id: number }>(
        `insert into parts (user_id, unit_cost, list_price) values ('shop', 450.91, 450.91) returning id`,
      )
    ).rows[0]!.id;
    await db.query(
      `insert into assembly_members (user_id, assembly_id, component_id, qty) values ('shop', $1, $2, 1)`,
      [parent, child],
    );
    const row = (
      await db.query<{ unit_cost: number; member_cost: number; member_count: number }>(
        `select unit_cost, ${MEMBER_COST_SELECT} as member_cost, ${MEMBER_COUNT_SELECT} as member_count
         from parts where id = $1`,
        [parent],
      )
    ).rows[0];
    assert.equal(Number(row?.unit_cost), 133.2449);
    assert.ok(Math.abs(Number(row?.member_cost) - 450.91) < 0.0001);
    assert.equal(Number(row?.member_count), 1);
    const plain = (
      await db.query<{ member_cost: number; member_count: number }>(
        `select ${MEMBER_COST_SELECT} as member_cost, ${MEMBER_COUNT_SELECT} as member_count
         from parts where id = $1`,
        [child],
      )
    ).rows[0];
    assert.equal(Number(plain?.member_cost), 0);
    assert.equal(Number(plain?.member_count), 0);
    await db.close();
  });
});
