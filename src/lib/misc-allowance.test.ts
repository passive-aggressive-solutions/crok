import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { miscAppliesForCatalogLine } from "./misc-allowance.ts";

describe("miscellaneous allowance on a new line", () => {
  it("applies to a purchased catalog part and not to an assembly or another category", () => {
    assert.equal(miscAppliesForCatalogLine({ section: "Material", matches: [{ isAssembly: false }] }), true);
    assert.equal(miscAppliesForCatalogLine({ section: "Material Panel", matches: [{ isAssembly: false }] }), true);
    assert.equal(miscAppliesForCatalogLine({ section: "Material", matches: [{ isAssembly: true }] }), false);
    assert.equal(
      miscAppliesForCatalogLine({
        section: "Material",
        matches: [{ isAssembly: false }, { isAssembly: true }],
      }),
      false,
    );
    assert.equal(miscAppliesForCatalogLine({ section: "Material", matches: [] }), false);
    assert.equal(miscAppliesForCatalogLine({ section: "Labor", matches: [{ isAssembly: false }] }), false);
  });
});

describe("migration 0209", () => {
  it("backfills purchased material lines and leaves an unreliable match off", async () => {
    const sql = readFileSync(join(import.meta.dirname, "../../migrations/0209_misc_allowance.sql"), "utf8");
    assert.match(sql, /misc_pct double precision not null default 0/);
    assert.match(sql, /misc_applies boolean not null default false/);
    assert.doesNotMatch(sql, /delete\s+from/i);
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    const dir = join(import.meta.dirname, "../../migrations");
    const files = readdirSync(dir).filter((name) => name.endsWith(".sql") && name < "0209").sort();
    for (const name of files) await db.exec(readFileSync(join(dir, name), "utf8"));
    await db.exec(`
      insert into projects (user_id, year, seq, number, name, client, status, bid_state)
      values ('shop', 2026, 1, 'E-1', 'Panel', 'Sample', 'estimate', 'draft');
      insert into parts (user_id, part_number, description, is_assembly) values
        ('shop', 'CAT-1', 'Catalog breaker', false),
        ('shop', 'ASM-1', 'In-house panel', true),
        ('shop', 'BOTH-1', 'Catalog row', false),
        ('shop', 'BOTH-1', 'Assembly row', true);
      insert into line_items (user_id, project_id, section, part_number, description, qty, unit, unit_cost)
      select 'shop', p.id, v.section, v.part_number, v.description, 1, 'ea', 10
        from projects p
        cross join (values
          ('Material', 'CAT-1', 'Purchased breaker'),
          ('Material', 'ASM-1', 'Shop assembly'),
          ('Material', 'BOTH-1', 'Ambiguous part'),
          ('Material', '', 'Typed material'),
          ('Labor', 'CAT-1', 'Labor line')
        ) as v(section, part_number, description);
    `);
    await db.exec(sql);
    await db.exec(sql);
    const rows = await db.query<{ part_number: string; section: string; misc_applies: boolean }>(
      `select part_number, section, misc_applies from line_items order by id`,
    );
    const flag = (part: string, section: string) =>
      rows.rows.find((row) => row.part_number === part && row.section === section)?.misc_applies;
    assert.equal(flag("CAT-1", "Material"), true);
    assert.equal(flag("ASM-1", "Material"), false);
    assert.equal(flag("BOTH-1", "Material"), false);
    assert.equal(flag("", "Material"), false);
    assert.equal(flag("CAT-1", "Labor"), false);
    const rate = await db.query<{ misc_pct: number }>(`select misc_pct from projects`);
    assert.equal(Number(rate.rows[0]?.misc_pct), 0);
    const prefs = await db.query<{ misc_pct: number }>(
      `insert into print_prefs (user_id, overhead_pct, profit_pct, tax_pct)
       values ('shop', 0.1, 0.15, 0.0825)
       returning misc_pct`,
    );
    assert.equal(Number(prefs.rows[0]?.misc_pct), 0);
    await db.close();
  });
});
