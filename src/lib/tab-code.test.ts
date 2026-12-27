import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { repairDuplicateTabCodes, resolveTabCode, tabItemById } from "./tab-code.ts";

describe("tab list codes", () => {
  const journeyman = { id: 1, code: "LAB-001", name: "Journeyman", unitCost: 85 };
  const apprentice = { id: 2, code: "LAB-001", name: "Apprentice", unitCost: 97.25 };

  it("looks up the picked row by id, so a shared code cannot fill the wrong rate", () => {
    const items = [journeyman, apprentice];
    assert.equal(tabItemById(items, 2)?.unitCost, 97.25);
    assert.equal(tabItemById(items, 1)?.unitCost, 85);
    assert.equal(tabItemById(items, null), null);
    const ui = readFileSync(join(import.meta.dirname, "../components/line-items.tsx"), "utf8");
    assert.match(ui, /tabItemById/);
    assert.doesNotMatch(ui, /row\.code === e\.target\.value/);
  });

  it("fills a blank code with the next free one and refuses a duplicate", () => {
    const taken = [
      { id: 1, code: "LAB-001" },
      { id: 4, code: "lab-002" },
    ];
    assert.deepEqual(resolveTabCode({ section: "Labor", code: "", taken }), { code: "LAB-003" });
    assert.deepEqual(resolveTabCode({ section: "Labor", code: "  ", taken }), { code: "LAB-003" });
    assert.deepEqual(resolveTabCode({ section: "Labor", code: "LAB-010", taken }), { code: "LAB-010" });
    const clash = resolveTabCode({ section: "Labor", code: "lab-001", taken });
    assert.ok("error" in clash);
    if ("error" in clash) assert.match(clash.error, /Labor already has code lab-001/);
    assert.deepEqual(resolveTabCode({ section: "Labor", code: "LAB-001", taken, selfId: 1 }), { code: "LAB-001" });
    assert.deepEqual(resolveTabCode({ section: "Equipment", code: "", taken: [] }), { code: "EQU-001" });
    const src = readFileSync(join(import.meta.dirname, "tab-items.ts"), "utf8");
    assert.match(src, /resolveTabCode/);
    assert.doesNotMatch(src, /codePrefix\(data\.section\)\}-001/);
  });

  it("gives later duplicates a new code and leaves the first row", () => {
    const changes = repairDuplicateTabCodes([
      { id: 1, userId: "shop", section: "Labor", code: "LAB-001" },
      { id: 2, userId: "shop", section: "Labor", code: "LAB-001" },
      { id: 3, userId: "shop", section: "Labor", code: "lab-001" },
      { id: 4, userId: "other", section: "Labor", code: "LAB-001" },
      { id: 5, userId: "shop", section: "Equipment", code: "LAB-001" },
      { id: 6, userId: "shop", section: "Labor", code: "" },
    ]);
    assert.deepEqual(changes, [
      { id: 2, code: "LAB-002" },
      { id: 3, code: "LAB-003" },
    ]);
  });

  it("repairs stored duplicates the same way and then refuses another LAB-001", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    await db.exec(`
      create table tab_items (
        id serial primary key,
        user_id text not null,
        section text not null,
        code text not null default '',
        name text not null,
        unit_cost double precision not null default 85
      );
    `);
    await db.exec(`
      insert into tab_items (user_id, section, code, name, unit_cost) values
        ('shop', 'Labor', 'LAB-001', 'Journeyman', 85),
        ('shop', 'Labor', 'LAB-001', 'Apprentice', 97.25),
        ('shop', 'Labor', 'lab-001', 'Helper', 40),
        ('other', 'Labor', 'LAB-001', 'Theirs', 10),
        ('shop', 'Labor', '', 'Blank', 1);
    `);
    const sql = readFileSync(join(import.meta.dirname, "../../migrations/0100_tab_item_codes.sql"), "utf8");
    await db.exec(sql);
    const rows = (
      await db.query<{ id: number; code: string; name: string }>(
        `select id, code, name from tab_items where user_id = 'shop' order by id`,
      )
    ).rows;
    assert.equal(rows.find((r) => r.name === "Journeyman")?.code, "LAB-001");
    assert.equal(rows.find((r) => r.name === "Apprentice")?.code, "LAB-002");
    assert.equal(rows.find((r) => r.name === "Helper")?.code, "LAB-003");
    assert.equal(rows.find((r) => r.name === "Blank")?.code, "");
    const other = (await db.query<{ code: string }>(`select code from tab_items where user_id = 'other'`)).rows;
    assert.equal(other[0].code, "LAB-001");
    await assert.rejects(
      db.query(
        `insert into tab_items (user_id, section, code, name) values ('shop', 'Labor', 'lab-001', 'Again')`,
      ),
      /duplicate key/i,
    );
  });
});
