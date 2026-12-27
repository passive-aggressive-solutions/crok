import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import {
  CATALOG_MARKS,
  INDUSTRIAL_PART_TYPES,
  PARTS_COLUMNS,
  canDeletePartTypes,
  canEditPartTypes,
  marksForCatalogs,
  partTypeNameError,
} from "./part-types-core.ts";

const root = join(import.meta.dirname, "../..");

describe("who can change part types", () => {
  const owner = { role: "owner", isOwner: true, isDeveloper: false, access: { material: "admin", estimate: "admin" } };
  const admin = { role: "admin", isOwner: false, isDeveloper: false, access: { material: "edit", estimate: "edit" } };
  const editor = { role: "estimator", isOwner: false, isDeveloper: false, access: { material: "view", estimate: "edit" } };
  const chief = { role: "chief_estimator", isOwner: false, isDeveloper: false, access: { material: "admin", estimate: "admin" } };
  const viewer = { role: "viewer", isOwner: false, isDeveloper: false, access: { material: "none", estimate: "view" } };

  it("lets an editor create and rename, and only owner or admin delete", () => {
    for (const me of [owner, admin, editor, chief]) assert.equal(canEditPartTypes(me), true);
    assert.equal(canEditPartTypes(viewer), false);
    assert.equal(canDeletePartTypes(owner), true);
    assert.equal(canDeletePartTypes(admin), true);
    assert.equal(canDeletePartTypes({ role: "Admin", isOwner: false, isDeveloper: false }), true);
    assert.equal(canDeletePartTypes(editor), false);
    assert.equal(canDeletePartTypes(chief), false);
    assert.equal(canDeletePartTypes(viewer), false);
    assert.equal(partTypeNameError("PLC"), null);
    assert.equal(partTypeNameError("Assembly") !== null, true);
    assert.equal(partTypeNameError("Untyped") !== null, true);
  });
});

describe("catalog marks stay readable without color", () => {
  it("names PARTLIST, SpecialPricing, and GVOSS on the row", () => {
    const marks = marksForCatalogs(["PARTLIST", "SpecialPricing", "GVOSS All Templates"]);
    assert.deepEqual(marks.marks.map((mark) => mark.chip), ["PARTLIST", "Special", "GVOSS"]);
    assert.deepEqual(marks.marks.map((mark) => mark.name), ["PARTLIST", "SpecialPricing", "GVOSS All Templates"]);
    assert.equal(marks.stripeClass, "border-l-fg");
    const one = marksForCatalogs(["PARTLIST"]);
    assert.equal(one.stripeClass, CATALOG_MARKS[0]?.stripeClass);
    assert.equal(marksForCatalogs([]).stripeClass, "border-l-transparent");
  });
});

describe("parts screen", () => {
  it("lines the list up with the editor and keeps description whole", () => {
    const page = readFileSync(join(root, "src/routes/material.tsx"), "utf8");
    assert.ok(page.split("PARTS_COLUMNS").length >= 3);
    assert.match(page, /data-testid="part-description"/);
    assert.match(page, /break-words/);
    assert.doesNotMatch(page, /truncate/);
    assert.doesNotMatch(page, /line-clamp/);
    assert.doesNotMatch(page, /ellipsis/);
    assert.match(page, /data-testid="parts-type-filter"/);
    assert.match(page, /Untyped/);
    assert.match(page, /Expand notes/);
    assert.match(page, /data-testid="catalog-legend"/);
    assert.match(page, /data-testid="catalog-chip"/);
    assert.match(page, /aria-label=\{`Catalog/);
    assert.doesNotMatch(page, /PART_TYPES/);
    assert.doesNotMatch(page, /Fasteners/);
    const parts = readFileSync(join(root, "src/lib/parts.ts"), "utf8");
    const list = parts.slice(parts.indexOf("export const listParts"), parts.indexOf("export const catalogStats"));
    assert.match(list, /assemblies/);
    assert.match(list, /crok_catalog_names\(catalogs\)/);
    assert.match(list, /untyped/);
    assert.match(list, /authMiddleware/);
    const create = parts.slice(parts.indexOf("export const createPartType"), parts.indexOf("export const renamePartType"));
    assert.match(create, /authMiddleware/);
    assert.ok(create.indexOf("assertPartTypeEditor") < create.indexOf("insert into part_types"));
    const rename = parts.slice(parts.indexOf("export const renamePartType"), parts.indexOf("export const deletePartType"));
    assert.match(rename, /authMiddleware/);
    assert.ok(rename.indexOf("assertPartTypeEditor") < rename.indexOf("update part_types"));
    const remove = parts.slice(parts.indexOf("export const deletePartType"));
    assert.match(remove, /authMiddleware/);
    assert.ok(remove.indexOf("canDeletePartTypes") < remove.indexOf("delete from part_types"));
    assert.match(remove, /part_type = ''/);
    assert.doesNotMatch(remove, /delete from parts/);
    const members = parts.slice(parts.indexOf("export const setPartMembers"));
    assert.match(members, /authMiddleware/);
    assert.match(members, /confirmClear/);
    assert.ok(members.indexOf("Confirm removing the sub-parts") < members.indexOf("delete from assembly_members"));
    assert.match(members, /set is_assembly/);
    assert.doesNotMatch(members, /delete from parts/);
    assert.match(page, /data-testid="sub-part-caret"/);
    assert.match(page, /data-testid="part-members"|PartMembers/);
    assert.match(page, /parts-desc/);
    assert.match(page, /parts-uom/);
    assert.match(page, /min-w-\[6\.25rem\]/);
    assert.match(page, /data-testid="part-save-hint"/);
    assert.match(page, /Change a field to update/);
    assert.match(page, /variant=\{canSave \? "primary" : "secondary"\}/);
    const css = readFileSync(join(root, "src/styles.css"), "utf8");
    assert.match(css, /minmax\(14rem, 2\.8fr\)/);
    assert.match(css, /6\.25rem/);
    assert.match(css, /grid-template-areas/);
  });
});

describe("part type migration", () => {
  // The migration is one set-based UPDATE, so the pass is linear in rows (about 9 ms a row in PGLite).
  // 2000 rows covers every pattern, the Labor fold and the untouched-row checks in about 20 s.
  // The old 30000-row pass took 279 s of a CI shard. Set CROK_PART_PASS_ROWS=30000 for the full-scale run.
  const BULK_ROWS = Math.max(100, Number(process.env.CROK_PART_PASS_ROWS) || 2000);

  const sql = readFileSync(join(root, "migrations/0188_part_types_labor_section.sql"), "utf8");

  it("is one indexed pass with timeouts and does not delete parts", () => {
    assert.match(sql, /set local lock_timeout = '5s'/);
    assert.match(sql, /set local statement_timeout = '10min'/);
    assert.match(sql, /crok_guess_part_type/);
    assert.match(sql, /create index if not exists parts_user_part_type_idx/);
    assert.doesNotMatch(sql, /delete\s+from\s+parts/i);
    assert.match(sql, /name = 'Labor'/);
    for (const name of INDUSTRIAL_PART_TYPES) assert.ok(sql.includes(name), name);
    assert.doesNotMatch(sql, /'Fasteners'/);
  });

  it("classifies Allen-Bradley patterns, folds Labor aliases, and finishes a bulk part pass", { timeout: 180_000 }, async (t) => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    await db.exec(`
      create table parts (
        id serial primary key,
        user_id text not null,
        part_number text not null default '',
        description text not null default '',
        section text not null default '',
        manufacturer text not null default '',
        mfg_part text not null default '',
        part_type text,
        is_assembly boolean not null default false,
        catalogs text not null default '[]'
      );
      create table part_types (
        id serial primary key,
        user_id text not null,
        name text not null,
        sort_order int not null default 0
      );
      create table projects (id serial primary key);
      create table estimate_sections (
        id serial primary key,
        user_id text not null default '',
        project_id int not null,
        name text not null,
        sort_order int not null default 0,
        is_default boolean not null default false
      );
      create table line_items (
        id serial primary key,
        project_id int not null,
        section text not null default '',
        description text not null default '',
        estimate_section_id int
      );
      create table schedule_items (
        id serial primary key,
        project_id int not null,
        name text not null default '',
        estimate_section_id int
      );
      create table job_materials (
        id serial primary key,
        section text not null default ''
      );
    `);
    const examples: [string, string, string, string, string][] = [
      ["1492ACABLE001UD", "A-B 1492-ACABLE001UD PRE WIRED CBL 1756-IF16/IF8H", "ALLEN-BRADLEY", "", "Wire/Cable"],
      ["1492CM1771LA001", "A-B 1492-CM1771-LA001 1771-TO-1756", "ALLEN-BRADLEY", "", "Wire/Cable"],
      ["1492-J4", "Terminal block, 4 pole", "Allen-Bradley", "1492-J4", "Terminal Block"],
      ["CTL-8001", "ControlLogix 5580 processor 1756-L83E", "Allen-Bradley", "1756-L83E", "PLC"],
      ["CTL-8002", "ControlLogix EtherNet/IP 1756-EN2TR", "Allen-Bradley", "1756-EN2TR", "Network/Comms"],
      ["CTL-8003", "ControlLogix 16-pt 24VDC input 1756-IB16", "Allen-Bradley", "1756-IB16", "I/O Module"],
      ["CTL-8004", "ControlLogix 16-pt 24VDC output 1756-OB16E", "Allen-Bradley", "1756-OB16E", "I/O Module"],
      ["CTL-8006", "PanelView Plus 7 10-in 2711P-T10C22D8S", "Allen-Bradley", "2711P-T10C22D8S", "HMI"],
      ["CTL-8007", "PowerFlex 525 480V 10HP 25B-D6P0N104", "Allen-Bradley", "25B-D6P0N104", "Drive/VFD"],
      ["CTL-8009", "GuardLogix safety CPU 1756-L81ES", "Allen-Bradley", "1756-L81ES", "PLC"],
      ["1606-XLP50E", "Power supply 24 V", "Allen-Bradley", "1606-XLP50E", "Power Supply"],
      ["800F", "Pushbutton black", "Allen-Bradley", "", "Pushbutton/Pilot Light"],
      ["FAB-1", "Fabricated LVL beam, 4ft", "Ironclad", "", ""],
      ["PN-1", "Widgathion", "Bigtron", "", ""],
      ["ASM-1", "Panel kit", "Assembly", "", "Assembly"],
    ];
    for (const [partNumber, description, manufacturer, mfgPart, partType] of examples) {
      const assembly = partType === "Assembly";
      await db.query(
        `insert into parts (user_id, part_number, description, manufacturer, mfg_part, part_type, section, is_assembly, catalogs)
         values ('shop', $1, $2, $3, $4, $5, $5, $6, '["PARTLIST"]')`,
        [partNumber, description, manufacturer, mfgPart, assembly ? "Assembly" : "Material", assembly],
      );
    }
    await db.exec(`
      insert into parts (user_id, part_number, description, manufacturer, part_type, section, is_assembly)
      select 'shop', 'BULK-' || i, 'Fabricated clevis pin ' || i, 'Shop', 'Fasteners', 'Fasteners', false
      from generate_series(1, ${BULK_ROWS}) i;
      insert into part_types (user_id, name, sort_order) values ('shop', 'Fasteners', 1), ('shop', 'Lumber', 2), ('shop', 'Assembly', 99);
      insert into projects (id) values (1), (2);
      insert into estimate_sections (user_id, project_id, name, sort_order, is_default) values
        ('shop', 1, 'Labor', 0, false),
        ('shop', 1, 'Labor (default)', 1, true),
        ('shop', 1, 'Default labor', 2, false),
        ('shop', 1, 'Control panel', 3, false),
        ('shop', 2, 'Labor (default)', 0, true);
      insert into line_items (project_id, section, description, estimate_section_id)
      select 1, 'Labor (default)', 'Pull wire', id from estimate_sections where name = 'Labor (default)' and project_id = 1;
      insert into line_items (project_id, section, description, estimate_section_id)
      select 1, 'Default labor', 'Terminations', id from estimate_sections where name = 'Default labor';
      insert into line_items (project_id, section, description, estimate_section_id)
      select 2, 'Labor', 'Startup', id from estimate_sections where project_id = 2;
      insert into schedule_items (project_id, name, estimate_section_id)
      select 1, 'Pull', id from estimate_sections where name = 'Default labor';
      insert into job_materials (section) values ('Default labor'), ('Control panel');
    `);
    const beforeParts = Number((await db.query<{ n: number }>("select count(*)::int as n from parts")).rows[0].n);
    const started = Date.now();
    await db.exec(sql);
    const elapsed = Date.now() - started;
    t.diagnostic(`0188 pass ${elapsed}ms`);

    const typed = await db.query<{ part_number: string; part_type: string; catalogs: string }>(
      `select part_number, part_type, catalogs from parts where part_number not like 'BULK-%' order by part_number`,
    );
    const byNumber = new Map(typed.rows.map((row) => [row.part_number, row]));
    for (const [partNumber, , , , expected] of examples) {
      assert.equal(byNumber.get(partNumber)?.part_type, expected, partNumber);
      assert.equal(byNumber.get(partNumber)?.catalogs, '["PARTLIST"]', partNumber);
    }
    const afterParts = Number((await db.query<{ n: number }>("select count(*)::int as n from parts")).rows[0].n);
    assert.equal(afterParts, beforeParts);
    const bulkUntyped = Number((await db.query<{ n: number }>("select count(*)::int as n from parts where part_number like 'BULK-%' and part_type = ''")).rows[0].n);
    assert.ok(bulkUntyped > BULK_ROWS - Math.ceil(BULK_ROWS / 30), `untyped bulk rows ${bulkUntyped} of ${BULK_ROWS}`);
    const plain = await db.query<{ part_type: string }>("select part_type from parts where part_number = 'BULK-1'");
    assert.equal(plain.rows[0]?.part_type, "");
    const typeNames = (await db.query<{ name: string }>("select name from part_types where user_id = 'shop' and name <> 'Assembly' order by sort_order")).rows.map((row) => row.name);
    assert.deepEqual(typeNames, [...INDUSTRIAL_PART_TYPES]);

    const sections = await db.query<{ project_id: number; name: string; is_default: boolean }>(
      "select project_id, name, is_default from estimate_sections order by project_id, name",
    );
    assert.deepEqual(
      sections.rows.map((row) => [row.project_id, row.name, row.is_default]),
      [
        [1, "Control panel", false],
        [1, "Labor", true],
        [2, "Labor", true],
      ],
    );
    const lines = await db.query<{ n: number; section: string }>(
      `select count(*)::int as n, s.name as section
         from line_items li join estimate_sections s on s.id = li.estimate_section_id
        group by s.name order by s.name`,
    );
    assert.deepEqual(lines.rows.map((row) => [row.section, row.n]), [["Labor", 3]]);
    const scheduled = await db.query<{ name: string }>(
      `select s.name from schedule_items si join estimate_sections s on s.id = si.estimate_section_id`,
    );
    assert.deepEqual(scheduled.rows.map((row) => row.name), ["Labor"]);
    const materials = await db.query<{ section: string }>("select section from job_materials order by section");
    assert.deepEqual(materials.rows.map((row) => row.section), ["Control panel", "Labor"]);
    const lineCount = Number((await db.query<{ n: number }>("select count(*)::int as n from line_items")).rows[0].n);
    assert.equal(lineCount, 3);
    // 12 ms a row is the old ceiling (360 s for 30000 rows). The floor keeps a small run from failing on a slow runner.
    assert.ok(elapsed < Math.max(60_000, BULK_ROWS * 12), `classification of ${BULK_ROWS} rows took ${elapsed}ms`);
    await db.close();
  });
});
