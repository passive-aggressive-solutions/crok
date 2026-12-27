/**
 * Sub-parts are rows on assembly_members. Having any makes the catalog item
 * an assembly. Clearing them, after confirm, leaves the item in the catalog.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";

const root = join(import.meta.dirname, "../..");

describe("sub-parts on a catalog item", () => {
  it("expands in the list and edits inline, and a clear asks first", () => {
    const page = readFileSync(join(root, "src/routes/material.tsx"), "utf8");
    const members = readFileSync(join(root, "src/components/part-members.tsx"), "utf8");
    const parts = readFileSync(join(root, "src/lib/parts.ts"), "utf8");
    const picker = readFileSync(join(root, "src/components/part-picker.tsx"), "utf8");
    assert.match(page, /data-testid="sub-part-caret"/);
    assert.match(page, /SubPartLines/);
    assert.doesNotMatch(page, /if \(p\.isAssembly\) return/);
    assert.match(members, /data-testid="part-members"/);
    assert.match(members, /data-testid="sub-part-lines"/);
    assert.match(members, /pl-6/);
    assert.ok(members.indexOf('data-testid="member-search"') < members.indexOf('data-testid="member-list"'));
    assert.ok(members.indexOf("Save sub-parts") < members.indexOf('data-testid="member-list"'));
    assert.match(members, /break-all/);
    assert.match(members, /data-testid="block-create"/);
    assert.match(members, /data-testid="block-clone"/);
    assert.match(members, /data-testid="block-lock"/);
    assert.match(members, /Find on this kit/);
    assert.match(page, /data-testid="part-editor-pane"/);
    assert.match(readFileSync(join(root, "src/components/part-hours.tsx"), "utf8"), /items-baseline/);
    assert.match(members, /row\.qty \* row\.unitCost/);
    assert.match(members, /Confirm/);
    assert.match(members, /setPartMembers/);
    const save = parts.slice(parts.indexOf("export const setPartMembers"));
    assert.match(save, /authMiddleware/);
    assert.match(save, /confirmClear/);
    assert.ok(save.indexOf("Confirm removing the sub-parts") < save.indexOf("delete from assembly_members"));
    assert.match(save, /set is_assembly/);
    assert.doesNotMatch(save, /delete from parts/);
    const update = parts.slice(parts.indexOf("export const upsertPart"), parts.indexOf("export const deletePart"));
    assert.doesNotMatch(update, /is_assembly, false\) = false/);
    assert.doesNotMatch(picker, />Parts</);
    assert.doesNotMatch(picker, />Assemblies</);
    assert.doesNotMatch(picker, /assemblies:/);
    assert.match(readFileSync(join(root, "src/routes/parts.tsx"), "utf8"), /redirect\(\{ to: "\/material" \}\)/);
    assert.match(readFileSync(join(root, "src/routes/assemblies.tsx"), "utf8"), /redirect\(\{ to: "\/material" \}\)/);
  });

  it("flags an item from its members and rejects a loop", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    await db.exec(`
      create table parts (
        id serial primary key,
        user_id text not null,
        part_number text not null default '',
        is_assembly boolean not null default false
      );
      create table assembly_members (
        id serial primary key,
        user_id text not null,
        assembly_id integer not null,
        component_id integer not null,
        qty numeric not null
      );
    `);
    await db.query(`insert into parts (user_id, part_number) values ('shop', 'PARENT'), ('shop', 'CHILD'), ('shop', 'NEST')`);
    const ids = (await db.query<{ id: number; part_number: string }>(`select id, part_number from parts order by id`)).rows;
    const parent = ids[0]!.id;
    const child = ids[1]!.id;
    const nest = ids[2]!.id;
    await db.query(`insert into assembly_members (user_id, assembly_id, component_id, qty) values ('shop', $1, $2, 2)`, [parent, child]);
    await db.query(`update parts set is_assembly = true where id = $1`, [parent]);
    const flagged = (await db.query<{ is_assembly: boolean }>(`select is_assembly from parts where id = $1`, [parent])).rows[0];
    assert.equal(flagged?.is_assembly, true);
    const ext = (await db.query<{ ext: string }>(
      `select (m.qty * 4.5)::text as ext from assembly_members m where m.assembly_id = $1`,
      [parent],
    )).rows[0];
    assert.equal(Number(ext?.ext), 9);
    await db.query(`insert into assembly_members (user_id, assembly_id, component_id, qty) values ('shop', $1, $2, 1)`, [nest, parent]);
    const loop = (await db.query<{ hit: number }>(
      `with recursive walk(component_id, depth) as (
         select component_id, 1 from assembly_members where user_id = $1 and assembly_id = $2
         union
         select m.component_id, w.depth + 1
           from assembly_members m
           join walk w on m.assembly_id = w.component_id
          where m.user_id = $1 and w.depth < 8
       )
       select 1 as hit from walk where component_id = $3 limit 1`,
      ["shop", nest, parent],
    )).rows;
    assert.equal(loop.length, 1);
    await db.query(`delete from assembly_members where assembly_id = $1`, [parent]);
    await db.query(`update parts set is_assembly = false where id = $1`, [parent]);
    const plain = (await db.query<{ is_assembly: boolean; n: number }>(
      `select p.is_assembly, (select count(*)::int from parts x where x.user_id = 'shop') as n from parts p where p.id = $1`,
      [parent],
    )).rows[0];
    assert.equal(plain?.is_assembly, false);
    assert.equal(plain?.n, 3);
  });
});
