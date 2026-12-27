import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { laborCostOf, materialCostOf } from "./management-core.ts";
import { snapshotBaselineDrift } from "./math-invariants.ts";
import { formatPct, money } from "./money.ts";
import { partsLaborOf } from "./parts-labor.ts";
import { proposalFromSnapshot, revisionSnapshotOf } from "./revision-proposal-core.ts";
import { computeTotals, costCardBases, costFigureLabel, effectivePct, legacySectionMultiplier, lineMarkups, sectionMarkups } from "./totals.ts";
import type { Job } from "./types.ts";
import { markupRollupLine } from "./markup-copy.ts";
import type { LineItem } from "./types.ts";

function line(section: string, qty: number, unitCost: number, id: number): LineItem {
  return {
    id,
    projectId: 1,
    section,
    estimateSectionId: id,
    partNumber: "",
    description: section,
    qty,
    unit: "ea",
    unitCost,
    sortOrder: id,
  };
}

describe("markup rollup line", () => {
  it("names the saved rates, a fixed dollar amount, and tax exempt", () => {
    assert.equal(
      markupRollupLine({
        overheadMode: "rate",
        overheadPct: 0.1,
        profitMode: "rate",
        profitPct: 0.15,
        businessMode: "rate",
        taxPct: 0.0825,
        taxExempt: false,
      }),
      "Overhead 0.1 · Profit 0.15 · Business Multiplier per section · Tax 0.0825",
    );
    assert.equal(
      markupRollupLine({
        overheadMode: "fixed",
        overheadPct: 0.1,
        overheadAmount: 250,
        profitMode: "fixed",
        profitPct: 0.15,
        profitAmount: 0,
        businessMode: "fixed",
        businessAmount: 40,
        taxPct: 0.0825,
        taxExempt: true,
      }),
      "Overhead $250.00 · Profit $0.00 · Business Multiplier $40.00 · Tax exempt",
    );
  });
});

describe("cost card labels follow the dollars", () => {
  it("uses the dollars over the base, and the fixed amount when that mode is on", () => {
    assert.equal(formatPct(effectivePct(49, 1000)), "4.9%");
    assert.equal(effectivePct(51_851.34, 0), 0);
    assert.equal(costFigureLabel("Business Multiplier", "rate", 49, 1000), "Business Multiplier (4.9%)");
    assert.equal(costFigureLabel("Business Multiplier", "fixed", 51_851.34, 1_000_000), "Business Multiplier ($51,851.34)");
    assert.equal(costFigureLabel("Overhead", "rate", 100, 1000), "Overhead (10%)");
    assert.equal(costFigureLabel("Profit", "fixed", 250, 1000), "Profit ($250.00)");
    const bases = costCardBases({ direct: 1000, business: 0, overhead: 0, tax: 82.5, baseline: 1082.5 });
    assert.equal(bases.business, 1000);
    assert.equal(bases.overhead, 1000);
    assert.equal(bases.profit, 1000);
    assert.equal(bases.tax, 1000);
    assert.equal(formatPct(effectivePct(82.5, bases.tax)), "8.25%");
  });
});

describe("estimate markup keeps the old total", () => {
  it("a rate on every section matches the old entire-job multiplier", () => {
    const items = [line("Material", 2, 100, 1), line("Labor", 3, 40, 2), line("Equipment", 1, 25, 3)];
    const legacy = {
      overheadPct: 0.1,
      profitPct: 0.15,
      taxPct: 0.0825,
      taxExempt: false,
      businessPct: 0.05,
      businessTabs: [] as string[],
    };
    const before = computeTotals(legacy, items, []);
    const sections = ["Material", "Labor", "Equipment"].map((name, index) => ({
      id: index + 1,
      projectId: 1,
      name,
      sortOrder: index,
      isDefault: index === 0,
      ...legacySectionMultiplier(name, legacy.businessPct, legacy.businessTabs),
    }));
    const after = computeTotals(
      {
        ...legacy,
        businessFromSections: true,
        sections,
        overheadMode: "rate",
        profitMode: "rate",
        businessMode: "rate",
        taxScope: "subtotal",
      },
      items,
      [],
    );
    assert.equal(after.direct, before.direct);
    assert.equal(after.business, before.business);
    assert.equal(after.overhead, before.overhead);
    assert.equal(after.profit, before.profit);
    assert.equal(after.tax, before.tax);
    assert.equal(after.baseline, before.baseline);
    assert.equal(after.revised, before.revised);
  });

  it("unchecked material and labor add nothing, and a fixed overhead is dollars", () => {
    const items = [line("Material", 1, 200, 1)];
    const quiet = computeTotals(
      {
        overheadPct: 0.5,
        profitPct: 0.5,
        taxPct: 0.1,
        taxExempt: false,
        businessPct: 0.2,
        businessTabs: [],
        businessFromSections: true,
        overheadMode: "fixed",
        overheadAmount: 0,
        profitMode: "fixed",
        profitAmount: 0,
        taxScope: "lines",
        taxMaterial: false,
        taxLabor: false,
        sections: [{
          id: 1,
          projectId: 1,
          name: "Material",
          sortOrder: 0,
          isDefault: true,
          businessPct: 0.2,
          businessMaterial: false,
          businessLabor: false,
          businessRest: false,
        }],
      },
      items,
      [],
    );
    assert.equal(quiet.business, 0);
    assert.equal(quiet.overhead, 0);
    assert.equal(quiet.profit, 0);
    assert.equal(quiet.tax, 0);
    assert.equal(quiet.baseline, 200);
  });

  it("migration 0194 fills only zero eng hours and keeps an existing total", async () => {
    const sql = readFileSync(join(import.meta.dirname, "../../migrations/0194_workbook_hours_and_markup.sql"), "utf8");
    assert.match(sql, /set eng_hours = picked\.hours/);
    assert.doesNotMatch(sql, /delete\s+from/i);
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    const dir = join(import.meta.dirname, "../../migrations");
    const files = readdirSync(dir).filter((name) => name.endsWith(".sql") && name < "0194").sort();
    for (const name of files) await db.exec(readFileSync(join(dir, name), "utf8"));
    await db.exec(`
      insert into projects (user_id, year, seq, number, name, client, status, overhead_pct, profit_pct, tax_pct, business_pct, business_tabs)
      values ('shop', 2026, 1, '000001-2026', 'Panel', 'Acme', 'estimate', 0.1, 0.15, 0.0825, 0.05, '[]');
      insert into estimate_sections (user_id, project_id, name, sort_order, is_default)
      select 'shop', p.id, g.name, g.ord, g.ord = 0
      from projects p
      cross join (values ('Material', 0), ('Labor', 1), ('Equipment', 2)) as g(name, ord);
      insert into line_items (user_id, project_id, section, description, qty, unit, unit_cost, estimate_section_id, eng_hours)
      select 'shop', p.id, s.name, s.name, 1, 'ea', case s.name when 'Material' then 100 when 'Labor' then 40 else 25 end,
             s.id, case when s.name = 'Labor' then 1 else 0 end
      from projects p
      join estimate_sections s on s.project_id = p.id;
      insert into parts (user_id, part_number, description, is_assembly)
      values ('shop', 'PANEL', 'Panel', true);
      insert into hour_types (company_id, code, label, sort_order, source_column)
      values ('shop', 'eng', 'Eng Hours', 1, 'DA');
      insert into part_hours (company_id, part_id, hour_type_id, hours)
      select 'shop', p.id, ht.id, 4.5
      from parts p
      join hour_types ht on ht.company_id = 'shop' and ht.code = 'eng';
      update line_items set part_number = 'PANEL' where section = 'Material';
    `);
    await db.exec(sql);
    await db.exec(sql);
    const flags = await db.query<{ name: string; business_pct: number; business_material: boolean; business_labor: boolean; business_rest: boolean }>(
      `select name, business_pct, business_material, business_labor, business_rest
       from estimate_sections order by sort_order`,
    );
    const byName = Object.fromEntries(flags.rows.map((row) => [row.name, row]));
    assert.equal(Number(byName.Material?.business_pct), 0.05);
    assert.equal(byName.Material?.business_material, true);
    assert.equal(byName.Labor?.business_labor, true);
    assert.equal(byName.Equipment?.business_rest, true);
    const hours = await db.query<{ section: string; eng_hours: number }>(
      `select section, eng_hours from line_items order by section`,
    );
    const eng = Object.fromEntries(hours.rows.map((row) => [row.section, Number(row.eng_hours)]));
    assert.equal(eng.Material, 4.5);
    assert.equal(eng.Labor, 1);
    assert.equal(eng.Equipment, 0);
    const project = await db.query<{ business_from_sections: boolean; tax_scope: string; overhead_mode: string }>(
      `select business_from_sections, tax_scope, overhead_mode from projects`,
    );
    assert.equal(project.rows[0]?.business_from_sections, true);
    assert.equal(project.rows[0]?.tax_scope, "subtotal");
    assert.equal(project.rows[0]?.overhead_mode, "rate");
    const items = [line("Material", 1, 100, 1), line("Labor", 1, 40, 2), line("Equipment", 1, 25, 3)];
    const legacy = computeTotals({
      overheadPct: 0.1,
      profitPct: 0.15,
      taxPct: 0.0825,
      taxExempt: false,
      businessPct: 0.05,
      businessTabs: [],
    }, items, []);
    const migrated = computeTotals({
      overheadPct: 0.1,
      profitPct: 0.15,
      taxPct: 0.0825,
      taxExempt: false,
      businessPct: 0.05,
      businessTabs: [],
      businessFromSections: true,
      overheadMode: "rate",
      profitMode: "rate",
      taxScope: "subtotal",
      sections: flags.rows.map((row, index) => ({
        id: index + 1,
        projectId: 1,
        name: row.name,
        sortOrder: index,
        isDefault: index === 0,
        businessPct: Number(row.business_pct),
        businessMaterial: Boolean(row.business_material),
        businessLabor: Boolean(row.business_labor),
        businessRest: Boolean(row.business_rest),
      })),
    }, items, []);
    assert.equal(migrated.baseline, legacy.baseline);
    await db.close();
  });
});

function markedLine(partial: Partial<LineItem> & Pick<LineItem, "section" | "qty" | "unitCost">): LineItem {
  return {
    id: partial.id ?? 1,
    projectId: 1,
    partNumber: "PN-1",
    description: "Gear",
    unit: "ea",
    sortOrder: partial.id ?? 1,
    estimateSectionId: 1,
    ...partial,
  };
}

function markedSection(flags: { pct?: number; material?: boolean; labor?: boolean; rest?: boolean }) {
  return {
    id: 1,
    projectId: 1,
    name: "Gear",
    sortOrder: 0,
    isDefault: true,
    businessPct: flags.pct ?? 0,
    businessMaterial: flags.material === true,
    businessLabor: flags.labor === true,
    businessRest: flags.rest === true,
  };
}

describe("estimate line MU and BM", () => {
  const rates = { eng: 50, shop: 0, field: 0 };
  const item = markedLine({ section: "Material", qty: 1, unitCost: 1000, engHours: 10 });
  const base = {
    overheadPct: 0,
    profitPct: 0,
    taxPct: 0,
    taxExempt: true,
    businessPct: 0,
    businessTabs: [] as string[],
    laborBasis: "hours" as const,
    laborProfitPct: 0.15,
    materialProfitPct: 0.1,
    hourRates: rates,
    hourAdjustments: { eng: 0, shop: 0, field: 0 },
    businessFromSections: true,
    overheadMode: "rate" as const,
    profitMode: "rate" as const,
    businessMode: "rate" as const,
    sections: [markedSection({ pct: 0, material: false, labor: false })],
  };

  it("prices MU from the material and labor margins and keeps parts and labor at cost", () => {
    const marked = lineMarkups(base, item);
    const cost = partsLaborOf([item], rates);
    assert.equal(cost.subtotal, 1000);
    assert.equal(cost.laborDollars, 500);
    assert.equal(cost.total, 1500);
    assert.equal(marked.subtotal, 1000);
    assert.equal(marked.labor, 500);
    assert.equal(marked.partsLabor, 1500);
    assert.equal(marked.mu, money(1000 * 0.1 + 500 * 0.15));
    assert.equal(marked.bm, 0);
    assert.equal(marked.total, money(1500 + marked.mu));
    const totals = computeTotals(base, [item], []);
    assert.equal(totals.partsLabor, 1500);
    assert.equal(totals.direct, 1000);
    assert.equal(sectionMarkups(base, [item]).mu, marked.mu);
    assert.equal(totals.profit, money(500 + marked.mu));
    assert.equal(totals.business, 0);
  });

  it("applies the labor box to hour dollars on a material line, and a zero rate stays $0", () => {
    const laborOn = {
      ...base,
      sections: [markedSection({ pct: 0.2, material: false, labor: true })],
    };
    const marked = lineMarkups(laborOn, item);
    assert.equal(marked.bm, money(500 * 0.2));
    assert.equal(marked.mu, money(1000 * 0.1 + 500 * 0.15));
    assert.equal(marked.total, money(marked.partsLabor + marked.mu + marked.bm));
    const totals = computeTotals(laborOn, [item], []);
    assert.equal(totals.business, marked.bm);
    assert.equal(totals.partsLabor, 1500);
    assert.equal(sectionMarkups(laborOn, [item]).bm, totals.business);

    const zero = {
      ...base,
      sections: [markedSection({ pct: 0, material: true, labor: true })],
    };
    assert.equal(lineMarkups(zero, item).bm, 0);
    assert.equal(computeTotals(zero, [item], []).business, 0);
  });

  it("applies material to material cost and labor to hour dollars on the same line", () => {
    const both = {
      ...base,
      sections: [markedSection({ pct: 0.2, material: true, labor: true })],
    };
    const marked = lineMarkups(both, item);
    assert.equal(marked.bm, money((1000 + 500) * 0.2));
    assert.equal(computeTotals(both, [item], []).business, marked.bm);

    const materialOnly = {
      ...base,
      sections: [markedSection({ pct: 0.2, material: true, labor: false })],
    };
    assert.equal(lineMarkups(materialOnly, item).bm, money(1000 * 0.2));
    assert.equal(computeTotals(materialOnly, [item], []).business, 200);
  });

  it("keeps a labor line's cost in the multiplier and adds its hour dollars", () => {
    const labor = markedLine({ section: "Labor", qty: 1, unitCost: 200, engHours: 10 });
    const on = {
      ...base,
      sections: [markedSection({ pct: 0.1, material: false, labor: true })],
    };
    assert.equal(lineMarkups(on, labor).bm, money((200 + 500) * 0.1));
    const quiet = markedLine({ section: "Labor", qty: 1, unitCost: 200 });
    assert.equal(lineMarkups(on, quiet).bm, money(200 * 0.1));
    assert.equal(lineMarkups(on, quiet).mu, 0);
  });

  it("leaves the job-level rate on extended cost and does not grow a fixed multiplier", () => {
    const jobRate = computeTotals(
      { ...base, businessFromSections: false, businessPct: 0.1, sections: [] },
      [item],
      [],
    );
    assert.equal(jobRate.business, money(1000 * 0.1));
    const fixed = computeTotals(
      {
        ...base,
        businessMode: "fixed",
        businessAmount: 40,
        sections: [markedSection({ pct: 0.5, material: true, labor: true })],
      },
      [item],
      [],
    );
    assert.equal(fixed.business, 40);
    assert.equal(lineMarkups(
      {
        ...base,
        businessMode: "fixed",
        businessAmount: 40,
        sections: [markedSection({ pct: 0.5, material: true, labor: true })],
      },
      item,
    ).bm, 0);
  });

  it("keeps overhead on direct plus the line multiplier, and keeps management out of MU", () => {
    const priced = computeTotals(
      {
        ...base,
        overheadPct: 0.1,
        taxExempt: false,
        taxPct: 0.0825,
        sections: [markedSection({ pct: 0.1, material: false, labor: true, rest: false })],
        inhouseMethod: "material",
        inhousePct: 0.1,
        fieldMethod: "hour",
        managementRates: { inhouse: 0, field: 0 },
      },
      [item],
      [],
    );
    const mu = money(1000 * 0.1 + 500 * 0.15);
    const lineBusiness = money(500 * 0.1);
    const management = money(1000 * 0.1);
    const managementBusiness = money(management * 0.1);
    assert.equal(lineMarkups(
      {
        ...base,
        sections: [markedSection({ pct: 0.1, labor: true })],
      },
      item,
    ).mu, mu);
    assert.equal(priced.profit, money(500 + mu));
    assert.equal(priced.management, management);
    assert.equal(priced.business, money(lineBusiness + managementBusiness));
    assert.equal(priced.overhead, money((1000 + lineBusiness) * 0.1));
    assert.notEqual(priced.overhead, money((1000 + lineBusiness + management) * 0.1));
    const subtotal = money(1000 + lineBusiness + priced.overhead + priced.profit + management + managementBusiness);
    // Tax is on raw plus MISC. This line has no allowance, so the base is the material price.
    assert.equal(priced.tax, money(1000 * 0.0825));
    assert.equal(priced.baseline, money(subtotal + priced.tax));
    assert.equal(materialCostOf([item]), 1000);
    assert.equal(laborCostOf("hours", [item], rates, { eng: 0, shop: 0, field: 0 }), 500);
  });

  it("uses the material margin only when price-list hours is off, and skips MU for a fixed profit", () => {
    const percent = {
      ...base,
      laborBasis: "percent" as const,
      overheadPct: 0.1,
      profitPct: 0.15,
      laborProfitPct: 0.4,
      materialProfitPct: 0.1,
    };
    const marked = lineMarkups(percent, item);
    assert.equal(marked.mu, money(1000 * 0.1));
    assert.equal(computeTotals(percent, [item], []).profit, money(1100 * 0.1));
    assert.notEqual(marked.mu, computeTotals(percent, [item], []).profit);
    const fixed = lineMarkups({ ...percent, profitMode: "fixed", profitAmount: 25 }, item);
    assert.equal(fixed.mu, 0);
    assert.equal(computeTotals({ ...percent, profitMode: "fixed", profitAmount: 25 }, [item], []).profit, 25);
  });

  it("prices a published snapshot with the labor box, and an older snapshot stays on its stored total", () => {
    const project = {
      ...base,
      sections: [markedSection({ pct: 0.1, material: false, labor: true })],
    };
    const totals = computeTotals(project, [item], []);
    assert.equal(totals.business, 50);
    const snap = {
      items: [{ section: "Material", qty: 1, unitCost: 1000, engHours: 10, estimateSectionId: 1 }],
      sections: [{
        id: 1,
        name: "Gear",
        businessStored: true,
        businessPct: 0.1,
        businessMaterial: false,
        businessLabor: true,
        businessRest: false,
      }],
      overheadPct: 0,
      profitPct: 0,
      taxPct: 0,
      taxExempt: true,
      businessPct: 0,
      businessTabs: [] as string[],
      laborBasis: "hours" as const,
      laborProfitPct: 0.15,
      materialProfitPct: 0.1,
      hourRates: rates,
      businessFromSections: true,
      businessMode: "rate" as const,
    };
    assert.equal(snapshotBaselineDrift(snap, totals.baseline), null);
    assert.notEqual(snapshotBaselineDrift(snap, 1000 + 500 + money(1000 * 0.1 + 500 * 0.15)), null);

    const older = {
      items: [{ section: "Material", qty: 1, unitCost: 80 }],
      overheadPct: 0,
      profitPct: 0,
      taxPct: 0,
      taxExempt: true,
      businessPct: 0,
      businessTabs: [] as string[],
    };
    assert.equal(snapshotBaselineDrift(older, 80), null);
  });
});

describe("miscellaneous allowance", () => {
  const cost = 16041.25;
  const labor = 0.5 * 60;
  const muPct = 0.1;
  const miscPct = 0.045;
  const rates = { eng: 0, shop: 60, field: 0 };
  const project = {
    overheadPct: 0,
    profitPct: 0,
    taxPct: 0,
    taxExempt: true,
    businessPct: 0,
    businessTabs: [] as string[],
    laborBasis: "hours" as const,
    laborProfitPct: 0,
    materialProfitPct: muPct,
    miscPct,
    hourRates: rates,
    hourAdjustments: { eng: 0, shop: 0, field: 0 },
    businessFromSections: true,
    overheadMode: "rate" as const,
    profitMode: "rate" as const,
    businessMode: "rate" as const,
    sections: [markedSection({ pct: 0 })],
  };

  function gear(miscApplies: boolean): LineItem {
    return markedLine({
      section: "Material",
      qty: 1,
      unitCost: cost,
      shopHours: 0.5,
      miscApplies,
    });
  }

  it("adds 4.5% MISC on material cost beside a 10% MU, and skips a line that does not apply it", () => {
    const on = lineMarkups(project, gear(true));
    const off = lineMarkups(project, gear(false));
    assert.equal(on.labor, labor);
    assert.equal(on.misc, money(cost * miscPct));
    assert.equal(on.mu, money((cost + on.misc) * muPct));
    assert.equal(on.total, money(on.partsLabor + on.mu + on.misc));
    assert.equal(off.misc, 0);
    assert.equal(off.mu, money(cost * muPct));
    assert.equal(off.total, money(off.partsLabor + off.mu));
    assert.ok(on.mu > off.mu);
    assert.equal(sectionMarkups(project, [gear(true)]).misc, on.misc);
    assert.equal(sectionMarkups(project, [gear(true)]).mu, on.mu);
    assert.equal(sectionMarkups(project, [gear(false)]).misc, 0);

    const priced = computeTotals(project, [gear(true)], []);
    const quiet = computeTotals(project, [gear(false)], []);
    // Markup is on raw plus the cent MISC. The allowance is still its own adder.
    const uplift = money(on.mu - off.mu);
    assert.equal(priced.profit, money(quiet.profit + uplift));
    assert.equal(priced.misc, money(cost * miscPct));
    assert.equal(priced.baseline, money(quiet.baseline + (priced.misc ?? 0) + uplift));
    assert.equal(quiet.baseline, money(cost * (1 + muPct) + labor));
    assert.equal(priced.partsLabor, quiet.partsLabor);
    const grid = money(on.partsLabor + on.mu + on.misc + on.bm);
    assert.equal(priced.baseline, grid);
  });

  it("includes MISC once in percent and fixed-profit modes, within a cent of the section grid", () => {
    const lines = [
      markedLine({ id: 1, section: "Material", qty: 1, unitCost: 16041.25, miscApplies: true, shopHours: 0 }),
      markedLine({ id: 2, section: "Material", qty: 3, unitCost: 19.99, miscApplies: true, shopHours: 0 }),
      markedLine({ id: 3, section: "Material", qty: 2, unitCost: 8.33, miscApplies: false, shopHours: 0 }),
    ];
    const quietLines = lines.map((item) => ({ ...item, miscApplies: false }));
    const shared = {
      overheadPct: 0,
      taxPct: 0,
      taxExempt: true,
      businessPct: 0,
      businessTabs: [] as string[],
      laborBasis: "percent" as const,
      profitPct: 0.1,
      laborProfitPct: 0.1,
      materialProfitPct: 0.1,
      miscPct,
      hourRates: rates,
      businessFromSections: false,
      overheadMode: "rate" as const,
      businessMode: "rate" as const,
      sections: [] as ReturnType<typeof markedSection>[],
    };
    const grid = (proj: typeof shared, rows: LineItem[]) => {
      const marked = sectionMarkups(proj, rows);
      const parts = partsLaborOf(rows, rates).total;
      return money(parts + marked.mu + marked.misc + marked.bm);
    };

    const percent = { ...shared, profitMode: "rate" as const };
    const percentOn = computeTotals(percent, lines, []);
    const percentOff = computeTotals({ ...percent, miscPct: 0 }, quietLines, []);
    const percentUplift = money(sectionMarkups(percent, lines).mu - sectionMarkups({ ...percent, miscPct: 0 }, quietLines).mu);
    assert.equal(percentOn.profit, money(percentOff.profit + percentUplift));
    assert.ok((percentOn.misc ?? 0) > 0);
    assert.equal(percentOff.misc ?? 0, 0);
    assert.ok(Math.abs(percentOn.baseline - grid(percent, lines)) <= 0.01);
    assert.equal(percentOn.baseline, money(percentOff.baseline + (percentOn.misc ?? 0) + percentUplift));

    const fixed = { ...shared, profitMode: "fixed" as const, profitAmount: 0 };
    const fixedOn = computeTotals(fixed, lines, []);
    const fixedOff = computeTotals({ ...fixed, miscPct: 0 }, quietLines, []);
    assert.equal(fixedOn.profit, 0);
    assert.equal(fixedOn.profit, fixedOff.profit);
    assert.ok(Math.abs(fixedOn.baseline - grid(fixed, lines)) <= 0.01);
    assert.equal(fixedOn.baseline, money(fixedOff.baseline + (fixedOn.misc ?? 0)));

    const fixedDollars = { ...fixed, profitAmount: 25 };
    const fixedPriced = computeTotals(fixedDollars, lines, []);
    assert.equal(fixedPriced.profit, 25);
    assert.ok(Math.abs(fixedPriced.baseline - money(grid(fixedDollars, lines) + 25)) <= 0.01);
  });

  it("taxes the allowance with material cost, and a published proposal keeps that total", () => {
    const lineOn = markedLine({ section: "Material", qty: 1, unitCost: cost, miscApplies: true, shopHours: 0 });
    const base = {
      overheadPct: 0,
      profitPct: 0.1,
      taxPct: 0.0825,
      taxExempt: false,
      businessPct: 0,
      businessTabs: [] as string[],
      laborBasis: "percent" as const,
      laborProfitPct: 0.1,
      materialProfitPct: 0.1,
      miscPct,
      hourRates: rates,
      overheadMode: "rate" as const,
      profitMode: "rate" as const,
      businessMode: "rate" as const,
      taxScope: "lines" as const,
      taxMaterial: true,
      taxLabor: false,
    };
    const taxed = computeTotals(base, [lineOn], []);
    const untaxedMaterial = computeTotals({ ...base, taxMaterial: false }, [lineOn], []);
    const noMisc = computeTotals({ ...base, miscPct: 0 }, [{ ...lineOn, miscApplies: false }], []);
    assert.ok(taxed.tax > noMisc.tax);
    assert.equal(untaxedMaterial.tax, 0);
    const whole = computeTotals({ ...base, taxScope: "subtotal" }, [lineOn], []);
    const wholeWithout = computeTotals({ ...base, taxScope: "subtotal", miscPct: 0 }, [{ ...lineOn, miscApplies: false }], []);
    assert.ok(whole.tax > wholeWithout.tax);

    const live = {
      id: 1,
      isTest: false,
      year: 2026,
      seq: 1,
      number: "E-1",
      name: "Panel",
      client: "Sample",
      description: "",
      ...base,
      businessFromSections: false,
      printShowParts: true,
      printShowNotes: true,
      printShowSigs: true,
      printValidDays: 30,
      termsId: null,
      printLogoId: null,
      createdAt: "2026-03-01T12:00:00.000Z",
      status: "estimate",
      jobStart: null,
      jobFinish: null,
      pmOwner: "",
      pmNotes: "",
      proposalShow: "itemized" as const,
      items: [lineOn],
      changes: [],
      schedule: [],
      attachments: [],
      sections: [],
      totals: taxed,
    } as Job;
    const snap = revisionSnapshotOf(live);
    const printed = proposalFromSnapshot(live, snap);
    assert.equal(printed.totals.baseline, taxed.baseline);
    assert.equal(printed.totals.misc, taxed.misc);
    assert.equal(printed.totals.tax, taxed.tax);
    const older = {
      ...snap,
      items: snap.items.map((item) => ({ ...item, miscApplies: undefined })),
    };
    delete older.miscPct;
    const without = proposalFromSnapshot(live, older);
    assert.equal(without.totals.misc ?? 0, 0);
    assert.ok(without.totals.baseline < printed.totals.baseline);
  });
});
