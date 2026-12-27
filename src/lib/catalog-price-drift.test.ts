import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { applyCatalogReprice, loadCatalogPriceDrift, previewCatalogReprice } from "./catalog-price-check.ts";

const root = join(import.meta.dirname, "../..");

describe("catalog price versus sub-parts", () => {
  it("lists a gap over the threshold and does not change the catalog price", async () => {
    const check = readFileSync(join(root, "src/lib/catalog-price-check.ts"), "utf8");
    assert.doesNotMatch(check, /update\s+parts/i);
    assert.match(check, /update line_items set unit_cost/);
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    const q = async <T>(text: string, params: unknown[] = []) => (await db.query<T>(text, params)).rows;
    const dir = join(root, "migrations");
    try {
      for (const name of readdirSync(dir).filter((file) => file.endsWith(".sql")).sort()) {
        await db.exec(readFileSync(join(dir, name), "utf8"));
      }
      await db.exec(`
        insert into parts (user_id, part_number, description, section, unit, unit_cost, list_price, is_assembly) values
          ('shop', 'LEAF-1', 'Leaf part', 'Material', 'ea', 1000, 1000, false),
          ('shop', 'LEAF-2', 'Second leaf', 'Material', 'ea', 100, 100, false),
          ('shop', 'KIT-1', 'Panel kit', 'Material', 'ea', 5500, 5500, true),
          ('shop', 'VFD-1', 'Drive kit', 'Material', 'ea', 60000, 60000, true),
          ('shop', 'CLOSE-1', 'Matched kit', 'Material', 'ea', 100, 100, true);
      `);
      const ids = await q<{ id: number; part_number: string }>(`select id, part_number from parts where user_id = 'shop'`);
      const idOf = (part: string) => Number(ids.find((row) => row.part_number === part)?.id);
      await q(`insert into assembly_members (user_id, assembly_id, component_id, qty) values ('shop', $1, $2, 1)`, [idOf("KIT-1"), idOf("LEAF-1")]);
      await q(`insert into assembly_members (user_id, assembly_id, component_id, qty) values ('shop', $1, $2, 1)`, [idOf("VFD-1"), idOf("LEAF-1")]);
      await q(`insert into assembly_members (user_id, assembly_id, component_id, qty) values ('shop', $1, $2, 1)`, [idOf("CLOSE-1"), idOf("LEAF-2")]);
      const listed = await loadCatalogPriceDrift(q, "shop", { threshold: 1 });
      assert.deepEqual(
        listed.map((row) => row.partNumber),
        ["KIT-1", "VFD-1"],
      );
      assert.equal(listed.find((row) => row.partNumber === "KIT-1")?.gap, 4500);
      assert.equal(listed.find((row) => row.partNumber === "VFD-1")?.gap, 59000);
      const quiet = await loadCatalogPriceDrift(q, "shop", { threshold: 1, q: "CLOSE" });
      assert.deepEqual(quiet, []);
      const wide = await loadCatalogPriceDrift(q, "shop", { threshold: 50000 });
      assert.deepEqual(wide.map((row) => row.partNumber), ["VFD-1"]);
      const costs = await q<{ part_number: string; unit_cost: number }>(
        `select part_number, unit_cost from parts where user_id = 'shop' order by part_number`,
      );
      assert.equal(Number(costs.find((row) => row.part_number === "KIT-1")?.unit_cost), 5500);
      assert.equal(Number(costs.find((row) => row.part_number === "VFD-1")?.unit_cost), 60000);

      const draft = await q<{ id: number }>(
        `insert into projects (
           user_id, year, seq, number, name, client, description, status,
           overhead_pct, profit_pct, tax_pct, tax_exempt, misc_pct, bid_state
         ) values ('shop', 2026, 1, 'E-DRIFT', 'Kit', 'Sample', 'Scope', 'estimate', 0, 0.1, 0, true, 0.045, 'draft')
         returning id`,
      );
      const held = await q<{ id: number }>(
        `insert into projects (
           user_id, year, seq, number, name, client, description, status,
           overhead_pct, profit_pct, tax_pct, tax_exempt, misc_pct, bid_state
         ) values ('shop', 2026, 2, 'E-HELD', 'Kit', 'Sample', 'Scope', 'estimate', 0, 0.1, 0, true, 0.045, 'published')
         returning id`,
      );
      const draftId = Number(draft[0]?.id);
      await q(
        `insert into line_items (user_id, project_id, section, part_number, description, qty, unit, unit_cost)
         values
           ('shop', $1, 'Material', 'KIT-1', 'Panel kit', 1, 'ea', 1000),
           ('shop', $1, 'Material', 'CLOSE-1', 'Matched kit', 1, 'ea', 100)`,
        [draftId],
      );
      const preview = await previewCatalogReprice(q, "shop", draftId);
      assert.equal(preview.length, 1);
      assert.equal(preview[0]?.partNumber, "KIT-1");
      assert.equal(preview[0]?.unitCost, 1000);
      assert.equal(preview[0]?.catalogCost, 5500);
      const skipped = await applyCatalogReprice(q, "shop", draftId, []);
      assert.equal(skipped.updated, 0);
      const lineBefore = await q<{ unit_cost: number }>(`select unit_cost from line_items where part_number = 'KIT-1'`);
      assert.equal(Number(lineBefore[0]?.unit_cost), 1000);
      const applied = await applyCatalogReprice(q, "shop", draftId, preview.map((row) => row.lineId));
      assert.equal(applied.updated, 1);
      const lineAfter = await q<{ part_number: string; unit_cost: number }>(
        `select part_number, unit_cost from line_items where project_id = $1 order by part_number`,
        [draftId],
      );
      assert.equal(Number(lineAfter.find((row) => row.part_number === "KIT-1")?.unit_cost), 5500);
      assert.equal(Number(lineAfter.find((row) => row.part_number === "CLOSE-1")?.unit_cost), 100);
      const still = await q<{ unit_cost: number }>(`select unit_cost from parts where part_number = 'KIT-1'`);
      assert.equal(Number(still[0]?.unit_cost), 5500);
      await assert.rejects(() => previewCatalogReprice(q, "shop", Number(held[0]?.id)), /draft estimate/);
    } finally {
      await db.close();
    }
  });
});
