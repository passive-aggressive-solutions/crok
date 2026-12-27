/**
 * Cloning a section copies its lines as they are.
 * Another shop is refused. The source rows are not updated.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { copySectionName, copySectionOnto, listCopySources, type CloneQuery } from "./section-clone-core.ts";

const root = join(import.meta.dirname, "../..");

describe("copy section name", () => {
  it("defaults to Copy of the section name and stops at 80 characters", () => {
    assert.equal(copySectionName("Marks section"), "Copy of Marks section");
    assert.equal(copySectionName("  Labor  "), "Copy of Labor");
    const long = copySectionName("M".repeat(90));
    assert.equal(long.length, 80);
    assert.equal(long.startsWith("Copy of "), true);
  });
});

describe("section clone writes", () => {
  it("copies a section on this draft and leaves the source and the catalog alone", async () => {
    const { db, q, finger } = await openDb();
    await seed(q);
    const before = await finger("line_items");
    const sectionsBefore = await finger("estimate_sections");
    const catalogBefore = await catalog(q);

    const copied = await copySectionOnto(q, {
      userId: "shop",
      targetProjectId: 1,
      sourceProjectId: 1,
      sourceSectionId: 1,
      name: copySectionName("Marks section"),
    });
    assert.equal(copied.name, "Copy of Marks section");

    const section = await q<{
      name: string;
      locked: boolean;
      business_pct: number;
      business_material: boolean;
      business_labor: boolean;
      business_rest: boolean;
      description: string;
      inhouse_hours: number;
      field_hours: number;
      is_default: boolean;
    }>(`select name, locked, business_pct, business_material, business_labor, business_rest, description, inhouse_hours, field_hours, is_default from estimate_sections where id = $1`, [copied.sectionId]);
    const row = section[0]!;
    assert.equal(row.name, "Copy of Marks section");
    assert.equal(row.locked, false);
    assert.equal(row.is_default, false);
    assert.equal(Number(row.business_pct), 0.2);
    assert.equal(row.business_material, true);
    assert.equal(row.business_labor, true);
    assert.equal(row.business_rest, false);
    assert.equal(row.description, "Panel notes");
    assert.equal(Number(row.inhouse_hours), 3);
    assert.equal(Number(row.field_hours), 4);

    const lines = await q<{
      unit_cost: number;
      eng_hours: number;
      shop_hours: number;
      price_list: string;
      part_list_id: number | null;
      purchased: boolean;
      description: string;
    }>(
      `select unit_cost, eng_hours, shop_hours, price_list, part_list_id, purchased, description
         from line_items where estimate_section_id = $1 order by sort_order`,
      [copied.sectionId],
    );
    assert.equal(lines.length, 1);
    assert.equal(Number(lines[0]!.unit_cost), 12.5);
    assert.equal(Number(lines[0]!.eng_hours), 1.5);
    assert.equal(Number(lines[0]!.shop_hours), 2);
    assert.equal(lines[0]!.price_list, "Vendor book");
    assert.equal(Number(lines[0]!.part_list_id), 7);
    assert.equal(lines[0]!.purchased, false);
    assert.equal(lines[0]!.description, "Sample plate");

    const sourceLines = (await finger("line_items")).filter((row) => row.id === 1);
    assert.equal(sourceLines[0]?.fp, before.find((row) => row.id === 1)?.fp);
    const sourceSection = (await finger("estimate_sections")).find((row) => row.id === 1);
    assert.equal(sourceSection?.fp, sectionsBefore.find((row) => row.id === 1)?.fp);
    assert.deepEqual(await catalog(q), catalogBefore);

    await assert.rejects(
      () => copySectionOnto(q, {
        userId: "shop",
        targetProjectId: 1,
        sourceProjectId: 1,
        sourceSectionId: 1,
        name: "Copy of Marks section",
      }),
      /That section is already on this estimate/,
    );
    await db.close();
  });

  it("copies from another proposal on this shop, refuses another shop, and does not change the source", async () => {
    const { db, q, finger } = await openDb();
    await seed(q);
    const before = await finger("line_items");
    const sectionsBefore = await finger("estimate_sections");

    const copied = await copySectionOnto(q, {
      userId: "shop",
      targetProjectId: 1,
      sourceProjectId: 2,
      sourceSectionId: 2,
      name: "Copy of Field",
    });
    const lines = await q<{
      unit_cost: number;
      su_db_hours: number;
      price_list: string;
      part_list_id: number | null;
      part_number: string;
    }>(
      `select unit_cost, su_db_hours, price_list, part_list_id, part_number
         from line_items where estimate_section_id = $1`,
      [copied.sectionId],
    );
    assert.equal(lines.length, 1);
    assert.equal(Number(lines[0]!.unit_cost), 40);
    assert.equal(Number(lines[0]!.su_db_hours), 6);
    assert.equal(lines[0]!.price_list, "Old book");
    assert.equal(lines[0]!.part_list_id, null);
    assert.equal(lines[0]!.part_number, "PN-9");
    assert.equal((await catalog(q)).parts[0]?.unit_cost, 99);

    const sourceLine = (await finger("line_items")).find((row) => row.id === 2);
    assert.equal(sourceLine?.fp, before.find((row) => row.id === 2)?.fp);
    const sourceSection = (await finger("estimate_sections")).find((row) => row.id === 2);
    assert.equal(sourceSection?.fp, sectionsBefore.find((row) => row.id === 2)?.fp);

    const listed = await listCopySources(q, "shop", 1);
    assert.deepEqual(listed.map((row) => row.number), ["E-3", "E-2"]);
    assert.deepEqual(listed.find((row) => row.number === "E-2")?.sections.map((section) => section.name), ["Field"]);
    assert.equal(listed.some((row) => row.number === "E-9"), false);
    const otherShop = await listCopySources(q, "other-shop", 9);
    assert.deepEqual(otherShop.map((row) => row.number), []);

    await assert.rejects(
      () => copySectionOnto(q, {
        userId: "shop",
        targetProjectId: 1,
        sourceProjectId: 9,
        sourceSectionId: 9,
        name: "Copy of Secret",
      }),
      /Section not found/,
    );
    const foreign = (await finger("line_items")).find((row) => row.id === 9);
    assert.equal(foreign?.fp, before.find((row) => row.id === 9)?.fp);
    const foreignSection = (await finger("estimate_sections")).find((row) => row.id === 9);
    assert.equal(foreignSection?.fp, sectionsBefore.find((row) => row.id === 9)?.fp);

    await assert.rejects(
      () => copySectionOnto(q, {
        userId: "shop",
        targetProjectId: 3,
        sourceProjectId: 1,
        sourceSectionId: 1,
        name: "Copy of Marks section",
      }),
      /This revision was submitted/,
    );
    await assert.rejects(
      () => copySectionOnto(q, {
        userId: "shop",
        targetProjectId: 4,
        sourceProjectId: 1,
        sourceSectionId: 1,
        name: "Copy of Marks section",
      }),
      /This estimate was won and is locked/,
    );
    const publishedLines = (await finger("line_items")).filter((row) => row.id === 3);
    assert.equal(publishedLines[0]?.fp, before.find((row) => row.id === 3)?.fp);
    await db.close();
  });

  it("a published source can be read, and the screen asks for a name", async () => {
    const { db, q, finger } = await openDb();
    await seed(q);
    const before = await finger("line_items");
    const copied = await copySectionOnto(q, {
      userId: "shop",
      targetProjectId: 1,
      sourceProjectId: 3,
      sourceSectionId: 3,
      name: "Copy of Held",
    });
    const lines = await q<{ unit_cost: number }>(
      `select unit_cost from line_items where estimate_section_id = $1`,
      [copied.sectionId],
    );
    assert.equal(Number(lines[0]?.unit_cost), 8);
    const source = (await finger("line_items")).find((row) => row.id === 3);
    assert.equal(source?.fp, before.find((row) => row.id === 3)?.fp);

    const detail = readFileSync(join(root, "src/components/estimate-detail.tsx"), "utf8");
    const ui = readFileSync(join(root, "src/components/section-clone.tsx"), "utf8");
    const server = readFileSync(join(root, "src/lib/section-clone.ts"), "utf8");
    const core = readFileSync(join(root, "src/lib/section-clone-core.ts"), "utf8");
    assert.match(detail, /<SectionCloneButton/);
    assert.match(detail, /<CopySectionFromProposal/);
    assert.match(ui, /data-testid="section-clone"/);
    assert.match(ui, /data-testid="section-clone-name"/);
    assert.match(ui, /copySectionName/);
    assert.match(ui, /data-testid="copy-section-from-proposal"/);
    assert.match(ui, /data-testid="copy-section-proposal"/);
    assert.match(ui, /data-testid="copy-section-source"/);
    assert.match(server, /jobEditMiddleware/);
    assert.match(server, /loadJobForUser\(context\.userId, data\.sourceRef\)/);
    assert.match(server, /source\.id === job\.id/);
    assert.doesNotMatch(core, /price_lists|update parts|insert into parts|from parts/);
    assert.match(core, /from line_items/);
    assert.match(core, /unit_cost/);
    assert.doesNotMatch(core, /update line_items|update estimate_sections|update projects/);
    await db.close();
  });
});

type Finger = { id: number; fp: string };

async function openDb() {
  const { PGlite } = await import("@electric-sql/pglite");
  const db = new PGlite();
  await db.exec(`
    create table projects (
      id int primary key,
      user_id text not null,
      number text not null,
      name text not null default '',
      status text not null,
      bid_state text
    );
    create table estimate_sections (
      id serial primary key,
      user_id text not null,
      project_id int not null,
      name text not null,
      sort_order int not null default 0,
      is_default boolean not null default false,
      locked boolean not null default false,
      business_pct double precision not null default 0,
      business_material boolean not null default false,
      business_labor boolean not null default false,
      business_rest boolean not null default false,
      description text not null default '',
      inhouse_hours double precision not null default 0,
      field_hours double precision not null default 0
    );
    create unique index estimate_sections_project_name_idx
      on estimate_sections (project_id, lower(btrim(name)));
    create table line_items (
      id serial primary key,
      user_id text not null,
      project_id int not null,
      section text not null default 'Material',
      part_number text not null default '',
      description text not null default '',
      qty double precision not null default 1,
      unit text not null default 'ea',
      unit_cost double precision not null default 0,
      sort_order int not null default 0,
      part_list_id int,
      line_notes text not null default '',
      purchased boolean not null default false,
      source_format text,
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
      misc_applies boolean not null default false
    );
    create table parts (
      id int primary key,
      user_id text not null,
      part_number text not null,
      unit_cost double precision not null
    );
  `);
  const q: CloneQuery = async <T>(text: string, params?: unknown[]) =>
    (await db.query<T>(text, params)).rows;
  async function finger(table: "line_items" | "estimate_sections"): Promise<Finger[]> {
    const rows = await q<{ id: number; fp: unknown }>(
      `select id, to_jsonb(${table}) as fp from ${table} order by id`,
    );
    return rows.map((row) => ({ id: Number(row.id), fp: JSON.stringify(row.fp) }));
  }
  return { db, q, finger };
}

async function seed(q: CloneQuery) {
  await q(
    `insert into projects (id, user_id, number, name, status, bid_state) values
      (1, 'shop', 'E-1', 'Panel rebuild', 'estimate', 'draft'),
      (2, 'shop', 'E-2', 'Other proposal', 'estimate', 'draft'),
      (3, 'shop', 'E-3', 'Submitted', 'estimate', 'published'),
      (4, 'shop', 'E-4', 'Won copy', 'won', 'accepted'),
      (9, 'other-shop', 'E-9', 'Other shop', 'estimate', 'draft')`,
  );
  await q(
    `insert into estimate_sections (
       id, user_id, project_id, name, sort_order, is_default, locked,
       business_pct, business_material, business_labor, business_rest,
       description, inhouse_hours, field_hours
     ) values
      (1, 'shop', 1, 'Marks section', 0, true, false, 0.2, true, true, false, 'Panel notes', 3, 4),
      (2, 'shop', 2, 'Field', 0, true, false, 0.1, true, false, false, 'From the other proposal', 1, 2),
      (3, 'shop', 3, 'Held', 0, true, false, 0, false, false, false, '', 0, 0),
      (9, 'other-shop', 9, 'Secret', 0, true, false, 0, false, false, false, '', 0, 0)`,
  );
  await q(
    `insert into line_items (
       id, user_id, project_id, part_number, description, qty, unit, unit_cost, sort_order,
       part_list_id, line_notes, purchased, price_list, estimate_section_id,
       eng_hours, shop_hours, su_db_hours
     ) values
      (1, 'shop', 1, 'PN-1', 'Sample plate', 2, 'ea', 12.5, 0, 7, 'keep', false, 'Vendor book', 1, 1.5, 2, 0),
      (2, 'shop', 2, 'PN-9', 'Field plate', 1, 'ea', 40, 0, 8, '', false, 'Old book', 2, 0, 0, 6),
      (3, 'shop', 3, 'PN-3', 'Held plate', 1, 'ea', 8, 0, null, '', false, 'Vendor book', 3, 0, 0, 0),
      (9, 'other-shop', 9, 'PN-9', 'Secret plate', 1, 'ea', 77, 0, null, '', false, 'Secret book', 9, 0, 0, 0)`,
  );
  await q(`insert into parts (id, user_id, part_number, unit_cost) values (1, 'shop', 'PN-1', 99), (2, 'shop', 'PN-9', 99)`);
  await q(`select setval('estimate_sections_id_seq', (select max(id) from estimate_sections))`);
  await q(`select setval('line_items_id_seq', (select max(id) from line_items))`);
}

async function catalog(q: CloneQuery) {
  const parts = await q<{ part_number: string; unit_cost: number }>(
    `select part_number, unit_cost from parts order by id`,
  );
  return { parts: parts.map((row) => ({ part_number: row.part_number, unit_cost: Number(row.unit_cost) })) };
}
