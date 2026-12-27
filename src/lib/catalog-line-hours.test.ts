import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import {
  backfillStoredHours,
  composeCatalogHours,
  emptyLineHours,
  isDisplayRoundedCatalog,
  lineHourMoney,
  pickerHourText,
  resolveAddedLineHours,
  type LineHours,
} from "./catalog-line-hours.ts";
import { applyLineHourPlans, formatBackfillPreview, planLineHourBackfill } from "./catalog-line-hours-load.ts";
import { linePartsLabor } from "./parts-labor.ts";
import { parseBackfillArgs } from "../../scripts/backfill-line-hours.mjs";

const root = join(import.meta.dirname, "../..");

const catalog: LineHours = {
  ...emptyLineHours(),
  engHours: 1.355,
  shopHours: 0.7,
  suDbHours: 1.71,
};

describe("backfill command", () => {
  it("previews unless --apply is passed", () => {
    assert.equal(parseBackfillArgs(["node", "backfill-line-hours.mjs"]).apply, false);
    assert.equal(parseBackfillArgs(["node", "backfill-line-hours.mjs", "--apply"]).apply, true);
    assert.match(parseBackfillArgs(["node", "backfill-line-hours.mjs", "--replace"]).error, /Nothing was written/);
    const pack = readFileSync(join(root, "packaging/build-deb.sh"), "utf8");
    assert.match(pack, /backfill-line-hours\.mjs/);
    assert.match(pack, /catalog-line-hours-load\.ts/);
  });
});

describe("catalog hours on a new line", () => {
  it("shows every non-zero bucket and keeps four decimals off the display", () => {
    const text = pickerHourText({ ...catalog, engOtHours: 0.25, shopWireHours: 1 });
    assert.equal(text, "Eng 1.36 · Shop 0.70 · EN OT 0.25 · SU/DB 1.71 · WIRE 1.00");
    assert.equal(pickerHourText({ engHours: 0, laborHours: 0.7 }), "Eng 0.00 · Shop 0.70");
    const picker = readFileSync(join(root, "src/components/part-picker.tsx"), "utf8");
    assert.match(picker, /pickerHourText\(p\)/);
    assert.doesNotMatch(picker, /Shop \{displayHours\(p\.laborHours/);
  });

  it("fills omitted buckets and does not treat a rounded display as an edit", () => {
    assert.equal(isDisplayRoundedCatalog(1.36, 1.355), true);
    assert.equal(isDisplayRoundedCatalog(1.355, 1.355), false);
    assert.equal(isDisplayRoundedCatalog(1.36, 1.36), false);
    const oldClient = resolveAddedLineHours({ engHours: 1.36, shopHours: 0.7 }, catalog, []);
    assert.equal(oldClient.engHours, 1.355);
    assert.equal(oldClient.shopHours, 0.7);
    assert.equal(oldClient.suDbHours, 1.71);
    assert.equal(oldClient.engOtHours, 0);
    const typed = resolveAddedLineHours({ engHours: 1.36, shopHours: 0.7 }, catalog, ["engHours"]);
    assert.equal(typed.engHours, 1.36);
    assert.equal(typed.suDbHours, 1.71);
    const precise = resolveAddedLineHours(catalog, catalog, []);
    assert.equal(precise.engHours, 1.355);
    assert.equal(precise.suDbHours, 1.71);
    const jobs = readFileSync(join(root, "src/lib/jobs.ts"), "utf8");
    const add = jobs.slice(jobs.indexOf("export const addLine"), jobs.indexOf("export const updateLine"));
    const priced = readFileSync(join(root, "src/lib/estimate-line-price.ts"), "utf8");
    assert.match(add, /resolveAddedCatalogLine/);
    assert.match(priced, /resolveAddedLineHours/);
    assert.doesNotMatch(add, /data\.suDbHours \?\? 0/);
    assert.doesNotMatch(add, /engHours > 0/);
  });

  it("uses a named list's row hours, and does not read a dollar labor_hours column as shop when that row is missing", () => {
    const partRows = [
      { code: "eng", sourceColumn: "DA", hours: 1.355 },
      { code: "shop", sourceColumn: "DC", hours: 0.7 },
      { code: "su_db", sourceColumn: "DD", hours: 1.71 },
    ];
    const fromPart = composeCatalogHours({
      partRows,
      laborHours: 250,
      engSelect: 1.355,
      listRows: null,
      shopFromLabor: true,
    });
    assert.equal(fromPart.shopHours, 0.7);
    assert.equal(fromPart.suDbHours, 1.71);
    const listed = composeCatalogHours({
      partRows,
      laborHours: 250,
      engSelect: 1.355,
      listRows: [
        { code: "eng", sourceColumn: "DA", hours: 2.5 },
        { code: "su_db", sourceColumn: "DD", hours: 4 },
      ],
      shopFromLabor: true,
    });
    assert.equal(listed.engHours, 2.5);
    assert.equal(listed.suDbHours, 4);
    assert.equal(listed.shopHours, 0);
    const dollars = composeCatalogHours({
      partRows: [],
      laborHours: 250,
      engSelect: 0,
      listRows: null,
      shopFromLabor: false,
    });
    assert.equal(dollars.shopHours, 0);
    assert.equal(dollars.engHours, 0);
    const addPath = composeCatalogHours({
      partRows: [],
      laborHours: 250,
      engSelect: 0,
      listRows: null,
      shopFromLabor: true,
    });
    assert.equal(addPath.shopHours, 250);
  });
});

describe("backfill of short estimate lines", () => {
  it("restores rounded engineering and zero buckets, and leaves a matching line alone", () => {
    const stored: LineHours = { ...emptyLineHours(), engHours: 1.36, shopHours: 0.7 };
    const next = backfillStoredHours(stored, catalog);
    assert.ok(next);
    assert.equal(next.engHours, 1.355);
    assert.equal(next.shopHours, 0.7);
    assert.equal(next.suDbHours, 1.71);
    assert.equal(backfillStoredHours(catalog, catalog), null);
    const edited: LineHours = { ...stored, engHours: 2 };
    const kept = backfillStoredHours(edited, catalog);
    assert.ok(kept);
    assert.equal(kept.engHours, 2);
    assert.equal(kept.suDbHours, 1.71);
    assert.equal(kept.shopHours, 0.7);
    const untouched: LineHours = { ...catalog, engHours: 2, suDbHours: 4 };
    assert.equal(backfillStoredHours(untouched, catalog), null);
    const rates = { eng: 100, shop: 80, field: 99.04 };
    const before = lineHourMoney(1, 400, stored, rates);
    const after = lineHourMoney(1, 400, next, rates);
    assert.equal(linePartsLabor({ qty: 1, suDbHours: 1.71 }, rates).fieldDollars, 169.36);
    assert.equal(after, before + 169.36 - 0.5);
    const preview = formatBackfillPreview(
      [{
        id: 9,
        projectId: 3,
        project: "000009-2026",
        partNumber: "ASM-1",
        before: stored,
        after: next,
        totalBefore: before,
        totalAfter: after,
      }],
      false,
    );
    assert.match(preview, /line 9  project 000009-2026  part ASM-1/);
    assert.match(preview, /EN 1.36 -> 1.355/);
    assert.match(preview, /SU\/DB 0 -> 1.71/);
    assert.match(preview, /total .* -> /);
    assert.match(preview, /Dry run/);
    assert.doesNotMatch(preview, /Updated /);
  });

  it("selects only draft estimate lines and leaves snapshots, purchases, and held revisions", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    const q = async <T>(text: string, params: unknown[] = []) => (await db.query<T>(text, params)).rows;
    await db.exec(`
      create table projects (
        id serial primary key,
        user_id text not null,
        number text not null,
        status text not null,
        bid_state text
      );
      create table line_items (
        id serial primary key,
        user_id text not null,
        project_id int not null,
        part_number text,
        price_list text,
        qty double precision not null default 1,
        unit_cost double precision not null default 0,
        purchased boolean not null default false,
        eng_hours double precision not null default 0,
        eng_ot_hours double precision not null default 0,
        shop_hours double precision not null default 0,
        su_db_hours double precision not null default 0,
        su_db_ot_hours double precision not null default 0,
        sb_hours double precision not null default 0,
        sb_ot_hours double precision not null default 0,
        shop_wire_hours double precision not null default 0
      );
      create table parts (
        id serial primary key,
        user_id text not null,
        part_number text not null,
        labor_hours double precision not null default 0,
        is_assembly boolean not null default false
      );
      create table assembly_members (
        id serial primary key,
        user_id text not null,
        assembly_id int not null,
        component_id int not null,
        qty double precision not null default 1
      );
      create table hour_types (
        id serial primary key,
        company_id text not null,
        code text not null,
        source_column text not null default ''
      );
      create table part_hours (
        id serial primary key,
        company_id text not null,
        part_id int not null,
        hour_type_id int not null,
        hours double precision not null default 0
      );
      create table price_lists (
        id serial primary key,
        shop_id text not null,
        catalog text not null,
        status text not null,
        applied_at timestamptz
      );
      create table price_list_rows (
        id serial primary key,
        list_id int not null,
        part_number text not null,
        labor_hours double precision
      );
      create table price_list_row_hours (
        id serial primary key,
        row_id int not null,
        hour_type_id int not null,
        hours double precision
      );
      create table estimate_revisions (
        id serial primary key,
        project_id int not null,
        snapshot text not null
      );
    `);
    const types = ["eng", "eng_ot", "shop", "su_db", "su_db_ot", "sb", "sb_ot", "shop_wire"];
    const columns = ["DA", "DB", "DC", "DD", "DE", "DF", "DG", "DH"];
    for (let i = 0; i < types.length; i += 1) {
      await q(`insert into hour_types (company_id, code, source_column) values ('shop', $1, $2)`, [types[i], columns[i]]);
    }
    const typeId = async (code: string) => {
      const rows = await q<{ id: number }>(`select id from hour_types where code = $1`, [code]);
      return Number(rows[0]?.id);
    };
    const eng = await typeId("eng");
    const shopType = await typeId("shop");
    const field = await typeId("su_db");
    const wire = await typeId("shop_wire");
    const part = await q<{ id: number }>(
      `insert into parts (user_id, part_number, labor_hours, is_assembly) values ('shop', 'ASM-1', 0.7, true) returning id`,
    );
    const partId = Number(part[0]?.id);
    await q(`insert into part_hours (company_id, part_id, hour_type_id, hours) values ('shop', $1, $2, 1.355), ('shop', $1, $3, 0.7), ('shop', $1, $4, 1.71)`, [
      partId,
      eng,
      shopType,
      field,
    ]);
    const dollars = await q<{ id: number }>(
      `insert into parts (user_id, part_number, labor_hours) values ('shop', 'VENDOR-1', 250) returning id`,
    );
    const child = await q<{ id: number }>(
      `insert into parts (user_id, part_number, labor_hours) values ('shop', 'CHILD', 0) returning id`,
    );
    await q(`insert into part_hours (company_id, part_id, hour_type_id, hours) values ('shop', $1, $2, 1.5)`, [Number(child[0]?.id), eng]);
    const kit = await q<{ id: number }>(
      `insert into parts (user_id, part_number, labor_hours, is_assembly) values ('shop', 'KIT', 0, true) returning id`,
    );
    await q(`insert into assembly_members (user_id, assembly_id, component_id, qty) values ('shop', $1, $2, 2)`, [
      Number(kit[0]?.id),
      Number(child[0]?.id),
    ]);
    const list = await q<{ id: number }>(
      `insert into price_lists (shop_id, catalog, status, applied_at) values ('shop', 'PARTLIST', 'applied', '2026-01-02T00:00:00Z') returning id`,
    );
    const older = await q<{ id: number }>(
      `insert into price_lists (shop_id, catalog, status, applied_at) values ('shop', 'PARTLIST', 'applied', '2026-01-01T00:00:00Z') returning id`,
    );
    const newRow = await q<{ id: number }>(
      `insert into price_list_rows (list_id, part_number, labor_hours) values ($1, 'ASM-1', 99) returning id`,
      [Number(list[0]?.id)],
    );
    const oldRow = await q<{ id: number }>(
      `insert into price_list_rows (list_id, part_number, labor_hours) values ($1, 'ASM-1', 99) returning id`,
      [Number(older[0]?.id)],
    );
    await q(`insert into price_list_row_hours (row_id, hour_type_id, hours) values ($1, $2, 3.25), ($1, $3, 0.5)`, [
      Number(newRow[0]?.id),
      field,
      wire,
    ]);
    await q(`insert into price_list_row_hours (row_id, hour_type_id, hours) values ($1, $2, 9)`, [Number(oldRow[0]?.id), field]);

    const project = async (number: string, status: string, bid: string | null) => {
      const rows = await q<{ id: number }>(
        `insert into projects (user_id, number, status, bid_state) values ('shop', $1, $2, $3) returning id`,
        [number, status, bid],
      );
      return Number(rows[0]?.id);
    };
    const line = async (projectId: number, partNumber: string, hours: Partial<LineHours>, extra: { purchased?: boolean; priceList?: string | null } = {}) => {
      const rows = await q<{ id: number }>(
        `insert into line_items (
           user_id, project_id, part_number, price_list, qty, unit_cost, purchased,
           eng_hours, shop_hours, su_db_hours, shop_wire_hours
         ) values ('shop', $1, $2, $3, 1, 400, $4, $5, $6, $7, $8) returning id`,
        [
          projectId,
          partNumber,
          extra.priceList ?? null,
          extra.purchased === true,
          hours.engHours ?? 0,
          hours.shopHours ?? 0,
          hours.suDbHours ?? 0,
          hours.shopWireHours ?? 0,
        ],
      );
      return Number(rows[0]?.id);
    };

    const draftId = await project("000001-2026", "estimate", "draft");
    const badId = await line(draftId, "ASM-1", { engHours: 1.36, shopHours: 0.7 });
    const sameId = await line(draftId, "ASM-1", catalog);
    const editedId = await line(draftId, "ASM-1", { engHours: 2, shopHours: 0.7, suDbHours: 0 });
    const namedId = await line(draftId, "ASM-1", { engHours: 0, shopHours: 0 }, { priceList: "PARTLIST" });
    const dollarId = await line(draftId, "VENDOR-1", {});
    const kitId = await line(draftId, "KIT", {});
    const purchasedId = await line(draftId, "ASM-1", { engHours: 1.36, shopHours: 0.7 }, { purchased: true });
    const publishedId = await project("000002-2026", "estimate", "published");
    const publishedLine = await line(publishedId, "ASM-1", { engHours: 1.36, shopHours: 0.7 });
    const acceptedId = await project("000003-2026", "estimate", "accepted");
    await line(acceptedId, "ASM-1", { engHours: 1.36 });
    const jobId = await project("000004-2026", "active", "draft");
    await line(jobId, "ASM-1", { engHours: 1.36 });
    const wonId = await project("000005-2026", "won", null);
    await line(wonId, "ASM-1", { engHours: 1.36 });
    const snap = JSON.stringify({ items: [{ partNumber: "ASM-1", engHours: 1.36, suDbHours: 0 }] });
    await q(`insert into estimate_revisions (project_id, snapshot) values ($1, $2)`, [publishedId, snap]);

    const rates = { eng: 100, shop: 80, field: 99.04 };
    const plans = await planLineHourBackfill(q, async () => ({ rates, adjustments: { eng: 0, shop: 0, field: 0 } }));
    const ids = plans.map((plan) => plan.id).sort((a, b) => a - b);
    assert.deepEqual(ids, [badId, editedId, namedId, kitId].sort((a, b) => a - b));
    assert.ok(!ids.includes(sameId));
    assert.ok(!ids.includes(dollarId));
    assert.ok(!ids.includes(purchasedId));
    assert.ok(!ids.includes(publishedLine));

    const bad = plans.find((plan) => plan.id === badId);
    assert.ok(bad);
    assert.equal(bad.project, "000001-2026");
    assert.equal(bad.partNumber, "ASM-1");
    assert.equal(bad.before.engHours, 1.36);
    assert.equal(bad.after.engHours, 1.355);
    assert.equal(bad.after.shopHours, 0.7);
    assert.equal(bad.after.suDbHours, 1.71);
    assert.equal(bad.totalBefore, lineHourMoney(1, 400, bad.before, rates));
    assert.equal(bad.totalAfter, lineHourMoney(1, 400, bad.after, rates));
    assert.ok(bad.totalAfter > bad.totalBefore);

    const edited = plans.find((plan) => plan.id === editedId);
    assert.equal(edited?.after.engHours, 2);
    assert.equal(edited?.after.suDbHours, 1.71);
    assert.equal(edited?.after.shopHours, 0.7);

    const named = plans.find((plan) => plan.id === namedId);
    assert.equal(named?.after.suDbHours, 3.25);
    assert.equal(named?.after.shopWireHours, 0.5);
    assert.equal(named?.after.engHours, 0);
    assert.equal(named?.after.shopHours, 0);

    const rolled = plans.find((plan) => plan.id === kitId);
    assert.equal(rolled?.after.engHours, 3);

    const preview = formatBackfillPreview(plans, false);
    assert.match(preview, /Dry run/);
    assert.match(preview, new RegExp(`line ${badId}`));

    const held = await q<{ eng_hours: number }>(`select eng_hours from line_items where id = $1`, [publishedLine]);
    const written = await applyLineHourPlans(q, plans);
    assert.equal(written, plans.length);
    const fixed = await q<{ eng_hours: number; su_db_hours: number; shop_hours: number }>(
      `select eng_hours, su_db_hours, shop_hours from line_items where id = $1`,
      [badId],
    );
    assert.equal(Number(fixed[0]?.eng_hours), 1.355);
    assert.equal(Number(fixed[0]?.su_db_hours), 1.71);
    assert.equal(Number(fixed[0]?.shop_hours), 0.7);
    assert.equal(Number(held[0]?.eng_hours), 1.36);
    const stillHeld = await q<{ eng_hours: number }>(`select eng_hours from line_items where id = $1`, [publishedLine]);
    assert.equal(Number(stillHeld[0]?.eng_hours), 1.36);
    const bought = await q<{ eng_hours: number }>(`select eng_hours from line_items where id = $1`, [purchasedId]);
    assert.equal(Number(bought[0]?.eng_hours), 1.36);
    const vendor = await q<{ shop_hours: number }>(`select shop_hours from line_items where id = $1`, [dollarId]);
    assert.equal(Number(vendor[0]?.shop_hours), 0);
    const storedSnap = await q<{ snapshot: string }>(`select snapshot from estimate_revisions`);
    assert.equal(storedSnap[0]?.snapshot, snap);
    const again = await planLineHourBackfill(q, async () => ({ rates, adjustments: { eng: 0, shop: 0, field: 0 } }));
    assert.equal(again.length, 0);

    await q(`update projects set bid_state = 'published' where id = $1`, [draftId]);
    const blocked = await applyLineHourPlans(q, plans);
    assert.equal(blocked, 0);
    await db.close();
  });
});
