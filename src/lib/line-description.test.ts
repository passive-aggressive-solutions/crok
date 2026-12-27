import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { lineForDescription, lineUpdateParams, shownLineDescription } from "./line-description.ts";
import { emptyMaterialDraft, reduceMaterialDraft } from "./material-draft.ts";

const root = join(import.meta.dirname, "../..");
const CATALOG = "CAD Sesign Service";
const CORRECTED = "CAD Design Service";

function updateSql(): string {
  const jobs = readFileSync(join(root, "src/lib/jobs.ts"), "utf8");
  const update = jobs.slice(jobs.indexOf("export const updateLine"), jobs.indexOf("export const deleteLine"));
  const start = update.indexOf("update line_items set");
  const end = update.indexOf("and purchased = false", start);
  assert.ok(start > 0 && end > start);
  return update.slice(start, end + "and purchased = false".length);
}

describe("a corrected line description survives hours", () => {
  const line = {
    id: 4,
    section: "Labor",
    partNumber: "CAD-1",
    description: CATALOG,
    estimateSectionId: 11,
  };

  it("shows the saved correction instead of the catalog text, and keeps a draft", () => {
    assert.equal(shownLineDescription({ catalog: CATALOG, saved: CORRECTED, draft: "", touched: false }), CORRECTED);
    assert.equal(shownLineDescription({ catalog: CATALOG, saved: null, draft: "", touched: false }), CATALOG);
    assert.equal(
      shownLineDescription({ catalog: CATALOG, saved: CORRECTED, draft: "CAD Design Services", touched: true }),
      "CAD Design Services",
    );
  });

  it("finds the one line in the section, including after the text no longer matches the catalog", () => {
    const found = lineForDescription({
      items: [line, { id: 5, section: "Material", partNumber: "CAD-1", description: CATALOG, estimateSectionId: 11 }],
      sectionId: 11,
      tab: "Labor",
      partNumber: "CAD-1",
      catalogDescription: CATALOG,
      draft: CORRECTED,
    });
    assert.equal(found?.id, 4);
    const byText = lineForDescription({
      items: [{ ...line, partNumber: "OTHER" }],
      sectionId: 11,
      tab: "Labor",
      partNumber: "CAD-1",
      catalogDescription: CATALOG,
      draft: CORRECTED,
    });
    assert.equal(byText?.id, 4);
    const two = lineForDescription({
      items: [line, { ...line, id: 9 }],
      sectionId: 11,
      tab: "Labor",
      partNumber: "CAD-1",
      catalogDescription: CATALOG,
      draft: CORRECTED,
    });
    assert.equal(two, null);
  });

  it("an hour patch does not carry the catalog description", () => {
    const cleared = lineUpdateParams({ suDbHours: 0 }, 4, "shop", 1);
    const restored = lineUpdateParams({ suDbHours: 4 }, 4, "shop", 1);
    assert.equal(cleared.includes(CATALOG), false);
    assert.equal(cleared.includes(CORRECTED), false);
    assert.equal(restored[20], true);
    assert.equal(restored[21], 4);
    assert.equal(cleared[4], false);
    const saved = lineUpdateParams({ description: CORRECTED }, 4, "shop", 1);
    assert.equal(saved[4], true);
    assert.equal(saved[5], CORRECTED);
    assert.equal(saved[20], false);
  });

  it("deleting and re-adding hours leaves the corrected description after a reload", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    await db.exec(`
      create table line_items (
        id serial primary key,
        user_id text not null,
        project_id int not null,
        section text not null default 'Labor',
        part_number text not null default '',
        description text not null default '',
        qty double precision not null default 1,
        unit text not null default 'ea',
        unit_cost double precision not null default 0,
        estimate_section_id int,
        eng_hours double precision not null default 0,
        eng_ot_hours double precision not null default 0,
        shop_hours double precision not null default 0,
        su_db_hours double precision not null default 0,
        su_db_ot_hours double precision not null default 0,
        sb_hours double precision not null default 0,
        sb_ot_hours double precision not null default 0,
        shop_wire_hours double precision not null default 0,
        misc_applies boolean not null default false,
        purchased boolean not null default false
      );
    `);
    await db.query(
      `insert into line_items (user_id, project_id, section, part_number, description, qty, unit, unit_cost, estimate_section_id, su_db_hours, eng_hours)
       values ('shop', 1, 'Labor', 'CAD-1', $1, 1, 'ea', 95, 11, 4, 1.5)`,
      [CATALOG],
    );
    const sql = updateSql();
    const q = (params: unknown[]) => db.query(sql, params);
    await q(lineUpdateParams({ description: CORRECTED }, 1, "shop", 1));
    await q(lineUpdateParams({ suDbHours: 0, engHours: 0 }, 1, "shop", 1));
    await q(lineUpdateParams({ suDbHours: 4, engHours: 1.5 }, 1, "shop", 1));
    const reloaded = await db.query<{ description: string; su_db_hours: number; eng_hours: number }>(
      `select description, su_db_hours, eng_hours from line_items where id = 1`,
    );
    const row = reloaded.rows[0];
    assert.equal(row?.description, CORRECTED);
    assert.equal(Number(row?.su_db_hours), 4);
    assert.equal(Number(row?.eng_hours), 1.5);
    await db.close();
  });

  it("the screen saves that description on its own and hour edits do not send one", () => {
    const lines = readFileSync(join(root, "src/components/line-items.tsx"), "utf8");
    assert.match(lines, /lineForDescription/);
    assert.match(lines, /shownLineDescription/);
    assert.match(lines, /description: description\.trim\(\)/);
    assert.match(lines, /onBlur=\{descriptionSave\.onBlur\}/);
    assert.match(lines, /force: false/);
    const detail = readFileSync(join(root, "src/components/estimate-detail.tsx"), "utf8");
    const hour = detail.slice(detail.indexOf("function HourCell"), detail.indexOf("function SectionLine"));
    assert.match(hour, /\[hourKey\]: next/);
    assert.doesNotMatch(hour, /description:/);
    const blurb = detail.slice(detail.indexOf("function SectionBlurb"), detail.indexOf("function HourCell"));
    assert.match(blurb, /saveSectionDescription/);
    assert.match(blurb, /onBlur=\{descriptionSave\.onBlur\}/);
    assert.doesNotMatch(blurb, /\[sectionId, savedText\]/);
    const jobs = readFileSync(join(root, "src/lib/jobs.ts"), "utf8");
    const update = jobs.slice(jobs.indexOf("export const updateLine"), jobs.indexOf("export const deleteLine"));
    assert.doesNotMatch(update, /data\.description \?\?/);
    assert.match(update, /else description end/);
    assert.doesNotMatch(update, /price_list|update parts|price_lists/);
    const editor = detail.slice(detail.indexOf("function LineHourEditor"));
    assert.match(editor, /<HourCell/);
    assert.doesNotMatch(editor, /updateLine|priceList|price_list/);
  });

  it("an hour edit writes the estimate line and leaves the price list and the part alone", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    await db.exec(`
      create table parts (
        id serial primary key,
        user_id text not null,
        part_number text not null,
        labor_hours double precision not null default 0,
        description text not null default ''
      );
      create table price_lists (
        id serial primary key,
        user_id text not null,
        name text not null,
        part_number text not null,
        unit_cost double precision not null default 0
      );
      create table line_items (
        id serial primary key,
        user_id text not null,
        project_id int not null,
        section text not null default 'Labor',
        part_number text not null default '',
        description text not null default '',
        qty double precision not null default 1,
        unit text not null default 'ea',
        unit_cost double precision not null default 0,
        estimate_section_id int,
        price_list text,
        eng_hours double precision not null default 0,
        eng_ot_hours double precision not null default 0,
        shop_hours double precision not null default 0,
        su_db_hours double precision not null default 0,
        su_db_ot_hours double precision not null default 0,
        sb_hours double precision not null default 0,
        sb_ot_hours double precision not null default 0,
        shop_wire_hours double precision not null default 0,
        misc_applies boolean not null default false,
        purchased boolean not null default false
      );
    `);
    await db.query(
      `insert into parts (user_id, part_number, labor_hours, description) values ('shop', 'CAD-1', 2, 'Catalog part')`,
    );
    await db.query(
      `insert into price_lists (user_id, name, part_number, unit_cost) values ('shop', 'Vendor book', 'CAD-1', 95)`,
    );
    await db.query(
      `insert into line_items (user_id, project_id, section, part_number, description, qty, unit, unit_cost, price_list, su_db_hours)
       values ('shop', 1, 'Labor', 'CAD-1', $1, 1, 'ea', 95, 'Vendor book', 4)`,
      [CATALOG],
    );
    const sql = updateSql();
    assert.doesNotMatch(sql, /price_list|\bparts\b|price_lists/);
    await db.query(sql, lineUpdateParams({ suDbHours: 1.25 }, 1, "shop", 1));
    const line = await db.query<{ price_list: string; su_db_hours: number; description: string; unit_cost: number }>(
      `select price_list, su_db_hours, description, unit_cost from line_items where id = 1`,
    );
    assert.equal(line.rows[0]?.price_list, "Vendor book");
    assert.equal(line.rows[0]?.description, CATALOG);
    assert.equal(Number(line.rows[0]?.unit_cost), 95);
    assert.equal(Number(line.rows[0]?.su_db_hours), 1.25);
    const part = await db.query<{ labor_hours: number; description: string }>(
      `select labor_hours, description from parts`,
    );
    assert.equal(Number(part.rows[0]?.labor_hours), 2);
    assert.equal(part.rows[0]?.description, "Catalog part");
    const list = await db.query<{ name: string; unit_cost: number }>(`select name, unit_cost from price_lists`);
    assert.equal(list.rows[0]?.name, "Vendor book");
    assert.equal(Number(list.rows[0]?.unit_cost), 95);
    await db.close();
  });

  it("reapplying the catalog row after hours keeps the held correction", () => {
    const item = {
      id: 7,
      code: "CAD-1",
      name: "CAD Design Service",
      description: CATALOG,
      uom: "ea",
      unitCost: 95,
    };
    let draft = reduceMaterialDraft(emptyMaterialDraft(), { type: "applyTabItem", item, force: true });
    draft = reduceMaterialDraft(draft, { type: "holdSavedDescription", desc: CORRECTED });
    draft = reduceMaterialDraft(draft, { type: "editEng", eng: "" });
    draft = reduceMaterialDraft(draft, { type: "editEng", eng: "4" });
    draft = reduceMaterialDraft(draft, { type: "applyTabItem", item, force: true });
    assert.equal(draft.desc, CORRECTED);
    assert.equal(draft.eng, "4");
  });
});
