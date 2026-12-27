import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { copyAcceptedEstimate } from "./accepted-estimate-lock.ts";
import { proposalFromSnapshot, type RevisionSnapshot } from "./revision-proposal-core.ts";
import { computeTotals, resolvedProfitMargins } from "./totals.ts";
import type { Job, JobTotals } from "./types.ts";
import { adjustedHours } from "./hour-types-core.ts";
import {
  hourRateFamily,
  hourRatesFromRows,
  linePartsLabor,
  missingRateNote,
  partsLaborOf,
  type HourAdjustments,
  type HourRates,
} from "./parts-labor.ts";
import type { LineItem } from "./types.ts";

const RATES: HourRates = { eng: 100, shop: 80, field: 60 };
const ADJUST: HourAdjustments = { eng: 0.1, shop: 0.25, field: 0 };

function line(partial: Partial<LineItem> & Pick<LineItem, "section" | "qty" | "unitCost">): LineItem {
  return {
    id: partial.id ?? 1,
    projectId: 1,
    partNumber: partial.partNumber ?? "PN-1",
    description: partial.description ?? "Panel",
    unit: partial.unit ?? "ea",
    sortOrder: partial.sortOrder ?? 1,
    engHours: partial.engHours ?? 0,
    shopHours: partial.shopHours ?? 0,
    suDbHours: partial.suDbHours ?? 0,
    section: partial.section,
    qty: partial.qty,
    unitCost: partial.unitCost,
  };
}

describe("parts and labor", () => {
  it("adds subtotal and adjusted hours times the shop rates", () => {
    const qty = 2;
    const eng = adjustedHours(1.5, qty, 0.1);
    const shop = adjustedHours(1, qty, 0.25);
    const field = adjustedHours(0.5, qty, 0);
    assert.equal(eng, 2.7);
    assert.equal(shop, 1.5);
    assert.equal(field, 1);
    const priced = linePartsLabor(
      { qty, unitCost: 40, engHours: 1.5, shopHours: 1, suDbHours: 0.5 },
      RATES,
      ADJUST,
    );
    assert.equal(priced.subtotal, 80);
    assert.equal(priced.engDollars, 270);
    assert.equal(priced.shopDollars, 120);
    assert.equal(priced.fieldDollars, 60);
    assert.equal(priced.laborDollars, 450);
    assert.equal(priced.total, 530);
    assert.deepEqual(priced.missing, []);
  });

  it("prices one line as the material subtotal plus every hour type", () => {
    const priced = linePartsLabor(
      { qty: 2, unitCost: 295.15, engHours: 5.68, shopHours: 0.85, suDbHours: 5.17 },
      { eng: 100, shop: 80, field: 60 },
    );
    assert.equal(priced.subtotal, 590.3);
    assert.equal(priced.engDollars, 1136);
    assert.equal(priced.shopDollars, 136);
    assert.equal(priced.fieldDollars, 620.4);
    assert.equal(priced.laborDollars, 1892.4);
    assert.equal(priced.total, 2482.7);
    const withWire = linePartsLabor(
      { qty: 2, unitCost: 295.15, engHours: 5.68, shopHours: 0.85, suDbHours: 5.17, shopWireHours: 1 },
      { eng: 100, shop: 80, field: 60, wire: 10 },
    );
    assert.equal(withWire.total, 2502.7);
  });

  it("uses stored line hours and does not invent hours when they are blank", () => {
    const priced = linePartsLabor({ qty: 3, unitCost: 10, engHours: 0, shopHours: 0, suDbHours: 0 }, RATES, ADJUST);
    assert.equal(priced.subtotal, 30);
    assert.equal(priced.laborDollars, 0);
    assert.equal(priced.total, 30);
    assert.deepEqual(priced.missing, []);
  });

  it("treats a missing rate as zero and names it", () => {
    const priced = partsLaborOf(
      [
        { qty: 2, unitCost: 25, engHours: 1, shopHours: 0, suDbHours: 4 },
        { qty: 1, unitCost: 10, engHours: 0, shopHours: 2, suDbHours: 0 },
      ],
      { eng: 0, shop: 50, field: 0 },
      { eng: 0, shop: 0, field: 0 },
    );
    assert.equal(priced.subtotal, 60);
    assert.equal(priced.engDollars, 0);
    assert.equal(priced.shopDollars, 100);
    assert.equal(priced.fieldDollars, 0);
    assert.equal(priced.total, 160);
    assert.deepEqual(priced.missing, ["Engineering", "Field"]);
    assert.equal(missingRateNote(priced.missing), "No Engineering or Field rate on file. That labor is $0.");
    assert.equal(missingRateNote(["Shop"]), "No Shop rate on file. That labor is $0.");
  });

  it("rolls a section and the estimate up from the same lines", () => {
    const panel = [
      line({ id: 1, section: "Material", qty: 2, unitCost: 40, engHours: 1.5, shopHours: 1, suDbHours: 0.5 }),
      line({ id: 2, section: "Material", qty: 1, unitCost: 10, engHours: 0, shopHours: 2, suDbHours: 0 }),
    ];
    const labor = [line({ id: 3, section: "Labor", qty: 4, unitCost: 5, engHours: 0, shopHours: 0, suDbHours: 1 })];
    const section = partsLaborOf(panel, RATES, ADJUST);
    const other = partsLaborOf(labor, RATES, ADJUST);
    const estimate = partsLaborOf([...panel, ...labor], RATES, ADJUST);
    assert.equal(section.total + other.total, estimate.total);
    assert.equal(estimate.subtotal, 80 + 10 + 20);
    assert.equal(estimate.total, section.total + other.total);
  });
});

describe("estimating rate names", () => {
  it("reads Engineering, Shop, and Field and skips other labels", () => {
    assert.equal(hourRateFamily("Engineering"), "eng");
    assert.equal(hourRateFamily("Shop"), "shop");
    assert.equal(hourRateFamily("Field hours"), "field");
    assert.equal(hourRateFamily("SU/DB"), "field");
    assert.equal(hourRateFamily("SU-DB rate"), "field");
    assert.equal(hourRateFamily("PM field"), null);
    assert.equal(hourRateFamily("Start-up"), null);
    assert.equal(hourRateFamily("Overtime"), null);
    assert.equal(hourRateFamily("Shop OT"), null);
    const rates = hourRatesFromRows([
      { label: "Shop", kind: "rate", value: 85, effectiveDate: "2026-01-01", sortOrder: 2 },
      { label: "Engineering", kind: "rate", value: 120, effectiveDate: "2026-01-01", sortOrder: 3 },
      { label: "Field", kind: "rate", value: 40, effectiveDate: "2026-01-01", sortOrder: 4 },
      { label: "Engineering", kind: "rate", value: 130, effectiveDate: "2026-06-01", sortOrder: 3 },
      { label: "Shop", kind: "percent", value: 0.1, effectiveDate: "2026-06-01", sortOrder: 2 },
      { label: "Misc percent", kind: "percent", value: 0.08, effectiveDate: "2026-06-01", sortOrder: 7 },
      { label: "PM field", kind: "rate", value: 140, effectiveDate: "2026-06-01", sortOrder: 6 },
    ]);
    assert.deepEqual(rates, { eng: 130, shop: 85, field: 40 });
  });

  it("keeps the earlier row when two rates share a date", () => {
    const rates = hourRatesFromRows([
      { label: "Shop", kind: "rate", value: 70, effectiveDate: "2026-03-01", sortOrder: 9 },
      { label: "Shop hours", kind: "rate", value: 90, effectiveDate: "2026-03-01", sortOrder: 2 },
    ]);
    assert.equal(rates.shop, 90);
    assert.equal(rates.eng, 0);
    assert.equal(rates.field, 0);
  });
});

const base = {
  overheadPct: 0.1,
  profitPct: 0.15,
  taxPct: 0.0825,
  taxExempt: false,
  businessPct: 0,
  businessTabs: [] as string[],
  overheadMode: "rate" as const,
  profitMode: "rate" as const,
};

describe("profit basis", () => {
  const items = [
    line({ id: 1, section: "Labor", qty: 1, unitCost: 100, engHours: 2, shopHours: 0, suDbHours: 0 }),
    line({ id: 2, section: "Material", qty: 1, unitCost: 300, engHours: 0, shopHours: 1, suDbHours: 0 }),
    line({ id: 3, section: "Equipment", qty: 1, unitCost: 50 }),
  ];

  it("keeps today's profit when both margins are the single Profit percentage", () => {
    const before = computeTotals(base, items, []);
    const after = computeTotals(
      { ...base, laborBasis: "percent", laborProfitPct: 0.15, materialProfitPct: 0.15 },
      items,
      [],
    );
    assert.equal(after.overhead, before.overhead);
    assert.equal(after.profit, before.profit);
    assert.equal(after.tax, before.tax);
    assert.equal(after.baseline, before.baseline);
    assert.equal(resolvedProfitMargins({ profitPct: 0.22, laborProfitPct: null, materialProfitPct: null }).labor, 0.22);
    assert.equal(resolvedProfitMargins({ profitPct: 0.22, laborProfitPct: null, materialProfitPct: null }).material, 0.22);
  });

  it("applies the labor margin to labor and the material margin to material", () => {
    const laborOnly = [line({ section: "Labor", qty: 1, unitCost: 200 })];
    const materialOnly = [line({ section: "Material", qty: 1, unitCost: 200 })];
    const laborHigh = computeTotals({ ...base, profitPct: 0.15, laborProfitPct: 0.2, materialProfitPct: 0.1 }, laborOnly, []);
    const laborLow = computeTotals({ ...base, profitPct: 0.15, laborProfitPct: 0.05, materialProfitPct: 0.1 }, laborOnly, []);
    const materialSame = computeTotals({ ...base, profitPct: 0.15, laborProfitPct: 0.2, materialProfitPct: 0.1 }, materialOnly, []);
    const materialOther = computeTotals({ ...base, profitPct: 0.15, laborProfitPct: 0.05, materialProfitPct: 0.1 }, materialOnly, []);
    assert.ok(laborHigh.profit > laborLow.profit);
    assert.equal(materialSame.profit, materialOther.profit);
    assert.equal(materialSame.overhead, laborHigh.overhead);
    const direct = 200;
    const afterOh = direct * 1.1;
    assert.equal(laborHigh.profit, Math.round((afterOh * 0.2 + 1e-9) * 100) / 100);
    assert.equal(materialSame.profit, Math.round((afterOh * 0.1 + 1e-9) * 100) / 100);
  });

  it("leaves equipment on the single Profit percentage when the two margins differ", () => {
    const equipment = [line({ section: "Equipment", qty: 1, unitCost: 200 })];
    const held = computeTotals({ ...base, laborProfitPct: 0.4, materialProfitPct: 0.05 }, equipment, []);
    const legacy = computeTotals(base, equipment, []);
    assert.equal(held.profit, legacy.profit);
    assert.equal(held.overhead, legacy.overhead);
    assert.equal(held.tax, legacy.tax);
  });

  it("prices labor from price-list hours and leaves overhead on the same direct dollars", () => {
    const hourRates = { eng: 100, shop: 50, field: 25 };
    const hourAdjustments = { eng: 0, shop: 0, field: 0 };
    const percent = computeTotals(
      { ...base, laborBasis: "percent", laborProfitPct: 0.15, materialProfitPct: 0.15, hourRates, hourAdjustments },
      items,
      [],
    );
    const hours = computeTotals(
      {
        ...base,
        laborBasis: "hours",
        laborProfitPct: 0.4,
        materialProfitPct: 0.4,
        hourRates,
        hourAdjustments,
      },
      items,
      [],
    );
    assert.equal(hours.overhead, percent.overhead);
    assert.equal(hours.direct, percent.direct);
    assert.equal(hours.business, percent.business);
    const laborDollars = 2 * 100 + 1 * 50;
    const materialCost = 300;
    assert.equal(hours.profit, laborDollars + laborDollars * 0.4 + materialCost * 0.4);
    assert.notEqual(hours.profit, laborDollars);
    assert.notEqual(hours.profit, percent.profit);
    assert.equal(hours.partsLabor, hours.direct + laborDollars);
    assert.equal(percent.partsLabor, percent.direct + laborDollars);
  });

  it("keeps a fixed profit amount on the percentage path", () => {
    const fixed = computeTotals(
      { ...base, profitMode: "fixed", profitAmount: 40, laborProfitPct: 0.5, materialProfitPct: 0.5 },
      items,
      [],
    );
    const legacy = computeTotals({ ...base, profitMode: "fixed", profitAmount: 40 }, items, []);
    assert.equal(fixed.profit, 40);
    assert.equal(fixed.baseline, legacy.baseline);
  });
});

describe("migration 0200", () => {
  it("seeds both margins from Profit and keeps the percentage path", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    await db.exec(`
      create table projects (
        id serial primary key,
        profit_pct double precision not null,
        overhead_pct double precision not null default 0.1,
        tax_pct double precision not null default 0.0825,
        tax_exempt boolean not null default false
      );
      create table print_prefs (
        user_id text primary key,
        profit_pct double precision not null,
        overhead_pct double precision not null default 0.1
      );
      insert into projects (profit_pct, overhead_pct, tax_pct) values (0.22, 0.1, 0.0825);
      insert into print_prefs (user_id, profit_pct) values ('shop', 0.33);
    `);
    const sql = readFileSync(join(import.meta.dirname, "../../migrations/0200_profit_basis.sql"), "utf8");
    assert.match(sql, /labor_basis in \('percent', 'hours'\)/);
    assert.doesNotMatch(sql, /delete\s+from/i);
    await db.exec(sql);
    await db.exec(sql);
    const project = (
      await db.query<{ labor_basis: string; labor_profit_pct: number; material_profit_pct: number; profit_pct: number }>(
        `select labor_basis, labor_profit_pct, material_profit_pct, profit_pct from projects`,
      )
    ).rows[0];
    assert.equal(project?.labor_basis, "percent");
    assert.equal(Number(project?.labor_profit_pct), 0.22);
    assert.equal(Number(project?.material_profit_pct), 0.22);
    assert.equal(Number(project?.profit_pct), 0.22);
    const prefs = (
      await db.query<{ labor_basis: string; labor_profit_pct: number; material_profit_pct: number }>(
        `select labor_basis, labor_profit_pct, material_profit_pct from print_prefs`,
      )
    ).rows[0];
    assert.equal(prefs?.labor_basis, "percent");
    assert.equal(Number(prefs?.labor_profit_pct), 0.33);
    assert.equal(Number(prefs?.material_profit_pct), 0.33);
    const items = [line({ section: "Material", qty: 2, unitCost: 80 }), line({ section: "Labor", qty: 3, unitCost: 40 })];
    const before = computeTotals(
      { overheadPct: 0.1, profitPct: 0.22, taxPct: 0.0825, taxExempt: false, businessPct: 0, businessTabs: [] },
      items,
      [],
    );
    const after = computeTotals(
      {
        overheadPct: 0.1,
        profitPct: Number(project?.profit_pct),
        taxPct: 0.0825,
        taxExempt: false,
        businessPct: 0,
        businessTabs: [],
        laborBasis: "percent",
        laborProfitPct: Number(project?.labor_profit_pct),
        materialProfitPct: Number(project?.material_profit_pct),
      },
      items,
      [],
    );
    assert.equal(after.profit, before.profit);
    assert.equal(after.overhead, before.overhead);
    assert.equal(after.tax, before.tax);
    assert.equal(after.baseline, before.baseline);
    await db.query(`update projects set labor_profit_pct = 0.4 where id = 1`);
    await db.exec(sql);
    const kept = (await db.query<{ labor_profit_pct: number }>(`select labor_profit_pct from projects`)).rows[0];
    assert.equal(Number(kept?.labor_profit_pct), 0.4);
    await db.close();
  });

  it("is the next file after 0199 and does not use a reserved number", () => {
    const names = readdirSync(join(import.meta.dirname, "../../migrations")).filter((name) => name.endsWith(".sql"));
    assert.equal(names.includes("0200_profit_basis.sql"), true);
    assert.equal(names.includes("0156_anything.sql"), false);
    assert.equal(names.filter((name) => name.startsWith("0178")).length, 0);
    assert.ok(names.some((name) => name.startsWith("0199_")));
  });

  it("applies on a 0199 database that already has published and accepted estimates", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    const dir = join(import.meta.dirname, "../../migrations");
    const names = readdirSync(dir).filter((name) => name.endsWith(".sql")).sort();
    const prior = names.filter((name) => name < "0200");
    const profitBasis = names.find((name) => name.startsWith("0200_"));
    assert.ok(profitBasis);
    assert.ok(prior.some((name) => name.startsWith("0199_")));
    assert.equal(prior.some((name) => name.startsWith("0200")), false);
    try {
      for (const name of prior) await db.exec(readFileSync(join(dir, name), "utf8"));

      const shop = "profit-basis-mig";
      const inserted = async (number: string, profit: number, status: string) => {
        const row = (
          await db.query<{ id: number }>(
            `insert into projects (
               user_id, year, seq, number, name, client, description, status, overhead_pct, profit_pct, tax_pct
             ) values ($1, 2026, 1, $2, $3, 'Sample Co', 'Scope', $4, 0.1, $5, 0.0825)
             returning id`,
            [shop, number, number, status, profit],
          )
        ).rows[0];
        assert.ok(row);
        await db.query(
          `insert into line_items (user_id, project_id, section, description, qty, unit, unit_cost)
           values ($1, $2, 'Material', 'Gear', 2, 'ea', 80), ($1, $2, 'Labor', 'Crew', 3, 'hr', 40)`,
          [shop, row.id],
        );
        return row.id;
      };

      const draftId = await inserted("E-DRAFT", 0.22, "estimate");
      const publishedId = await inserted("E-PUB", 0.18, "estimate");
      const acceptedId = await inserted("E-ACC", 0.31, "estimate");
      const wonId = await inserted("000009-2026", 0.12, "won");
      await db.query(`update projects set bid_state = 'published' where id = $1`, [publishedId]);
      await db.query(`update projects set bid_state = 'accepted' where id = $1`, [acceptedId]);
      await db.query(
        `insert into print_prefs (user_id, overhead_pct, profit_pct, tax_pct) values ($1, 0.1, 0.27, 0.0825)`,
        [shop],
      );

      const before = (
        await db.query<{ id: number; profit_pct: number; overhead_pct: number; tax_pct: number; bid_state: string }>(
          `select id, profit_pct, overhead_pct, tax_pct, bid_state from projects where user_id = $1 order by id`,
          [shop],
        )
      ).rows;
      assert.equal(before.length, 4);
      const frozenBefore = before.filter((row) => row.bid_state === "published" || row.bid_state === "accepted");
      assert.equal(frozenBefore.length, 2);

      await db.exec(readFileSync(join(dir, profitBasis), "utf8"));

      type MarginRow = {
        id: number;
        number: string;
        status: string;
        bid_state: string;
        labor_basis: string;
        labor_profit_pct: number | null;
        material_profit_pct: number | null;
        profit_pct: number;
        overhead_pct: number;
        tax_pct: number;
      };
      const after = (
        await db.query<MarginRow>(
          `select id, number, status, bid_state, labor_basis, labor_profit_pct, material_profit_pct,
                  profit_pct, overhead_pct, tax_pct
             from projects where user_id = $1 order by id`,
          [shop],
        )
      ).rows;
      const byId = new Map(after.map((row) => [Number(row.id), row]));
      for (const row of before) {
        const now = byId.get(Number(row.id));
        assert.ok(now);
        assert.equal(Number(now.profit_pct), Number(row.profit_pct));
        assert.equal(Number(now.overhead_pct), Number(row.overhead_pct));
        assert.equal(Number(now.tax_pct), Number(row.tax_pct));
        assert.equal(now.labor_basis, "percent");
      }

      const seeded = [byId.get(draftId), byId.get(wonId)];
      for (const row of seeded) {
        assert.ok(row);
        assert.equal(row.bid_state, "draft");
        assert.equal(Number(row.labor_profit_pct), Number(row.profit_pct));
        assert.equal(Number(row.material_profit_pct), Number(row.profit_pct));
      }
      for (const id of [publishedId, acceptedId]) {
        const row = byId.get(id);
        assert.ok(row);
        assert.equal(row.labor_profit_pct, null);
        assert.equal(row.material_profit_pct, null);
      }

      const frozenLeft = (
        await db.query<{ n: number }>(
          `select count(*)::int as n from projects
            where bid_state in ('published', 'accepted')
              and (labor_basis is distinct from 'percent'
                   or labor_profit_pct is not null
                   or material_profit_pct is not null)`,
        )
      ).rows[0];
      assert.equal(Number(frozenLeft?.n), 0);
      const unfrozenGap = (
        await db.query<{ n: number }>(
          `select count(*)::int as n from projects
            where bid_state is distinct from 'published'
              and bid_state is distinct from 'accepted'
              and (labor_basis is distinct from 'percent'
                   or labor_profit_pct is distinct from profit_pct
                   or material_profit_pct is distinct from profit_pct)`,
        )
      ).rows[0];
      assert.equal(Number(unfrozenGap?.n), 0);

      const prefs = (
        await db.query<{ labor_basis: string; labor_profit_pct: number; material_profit_pct: number; profit_pct: number }>(
          `select labor_basis, labor_profit_pct, material_profit_pct, profit_pct from print_prefs where user_id = $1`,
          [shop],
        )
      ).rows[0];
      assert.equal(prefs?.labor_basis, "percent");
      assert.equal(Number(prefs?.labor_profit_pct), 0.27);
      assert.equal(Number(prefs?.material_profit_pct), 0.27);
      const prefsGap = (
        await db.query<{ n: number }>(
          `select count(*)::int as n from print_prefs
            where labor_basis is distinct from 'percent'
               or labor_profit_pct is distinct from profit_pct
               or material_profit_pct is distinct from profit_pct`,
        )
      ).rows[0];
      assert.equal(Number(prefsGap?.n), 0);

      const items = [line({ section: "Material", qty: 2, unitCost: 80 }), line({ section: "Labor", qty: 3, unitCost: 40 })];
      const priced = (profitPct: number, labor: number | null, material: number | null) =>
        computeTotals(
          {
            overheadPct: 0.1,
            profitPct,
            taxPct: 0.0825,
            taxExempt: false,
            businessPct: 0,
            businessTabs: [],
            laborBasis: "percent",
            laborProfitPct: labor,
            materialProfitPct: material,
          },
          items,
          [],
        );
      for (const row of after) {
        const legacy = priced(Number(row.profit_pct), null, null);
        const live = priced(Number(row.profit_pct), row.labor_profit_pct, row.material_profit_pct);
        assert.equal(live.profit, legacy.profit, row.number);
        assert.equal(live.overhead, legacy.overhead, row.number);
        assert.equal(live.tax, legacy.tax, row.number);
        assert.equal(live.baseline, legacy.baseline, row.number);
      }

      const published = byId.get(publishedId);
      assert.ok(published);
      const olderRate = 0.11;
      const older = proposalFromSnapshot(
        printJob(Number(published.profit_pct), published.labor_profit_pct, published.material_profit_pct),
        olderSnapshot(olderRate),
      );
      const olderLegacy = priced(olderRate, null, null);
      assert.equal(older.totals.profit, olderLegacy.profit);
      assert.equal(older.totals.overhead, olderLegacy.overhead);
      assert.equal(older.totals.tax, olderLegacy.tax);
      assert.equal(older.totals.baseline, olderLegacy.baseline);
      assert.equal(older.profitPct, olderRate);

      const jobId = (
        await db.query<{ id: number }>(
          `insert into projects (
             user_id, year, seq, number, name, client, status, bid_state,
             overhead_pct, profit_pct, tax_pct
           ) values ($1, 2026, 8, '000008-2026', 'Won copy', 'Sample Co', 'won', 'draft', 0.1, $2, 0.0825)
           returning id`,
          [shop, olderRate],
        )
      ).rows[0];
      assert.ok(jobId);
      await db.query(
        `update projects job
            set labor_basis = src.labor_basis,
                labor_profit_pct = src.labor_profit_pct,
                material_profit_pct = src.material_profit_pct
           from projects src
          where job.id = $1 and src.id = $2`,
        [jobId.id, acceptedId],
      );
      const acceptedJob = (
        await db.query<MarginRow>(
          `select id, number, status, bid_state, labor_basis, labor_profit_pct, material_profit_pct,
                  profit_pct, overhead_pct, tax_pct
             from projects where id = $1`,
          [jobId.id],
        )
      ).rows[0];
      assert.ok(acceptedJob);
      assert.equal(acceptedJob.labor_profit_pct, null);
      assert.equal(acceptedJob.material_profit_pct, null);
      assert.equal(Number(acceptedJob.profit_pct), olderRate);
      const acceptedTotals = priced(Number(acceptedJob.profit_pct), acceptedJob.labor_profit_pct, acceptedJob.material_profit_pct);
      const snapshotTotals = priced(olderRate, null, null);
      assert.equal(acceptedTotals.profit, snapshotTotals.profit);
      assert.equal(acceptedTotals.baseline, snapshotTotals.baseline);

      const q = async <T>(text: string, params: unknown[] = []) => (await db.query<T>(text, params)).rows;
      const copied = await copyAcceptedEstimate(q, {
        sourceId: acceptedId,
        year: 2026,
        seq: 3,
        number: "E-REV",
        actorUserId: "shop-staff",
      });
      assert.ok(copied);
      const revision = (
        await db.query<MarginRow>(
          `select id, number, status, bid_state, labor_basis, labor_profit_pct, material_profit_pct,
                  profit_pct, overhead_pct, tax_pct
             from projects where id = $1`,
          [copied.id],
        )
      ).rows[0];
      const source = byId.get(acceptedId);
      assert.ok(revision && source);
      assert.equal(revision.status, "estimate");
      assert.equal(revision.bid_state, "draft");
      assert.equal(Number(revision.profit_pct), Number(source.profit_pct));
      assert.equal(revision.labor_basis, "percent");
      assert.equal(revision.labor_profit_pct, null);
      assert.equal(revision.material_profit_pct, null);
      const revisionTotals = priced(Number(revision.profit_pct), revision.labor_profit_pct, revision.material_profit_pct);
      const sourceTotals = priced(Number(source.profit_pct), null, null);
      assert.equal(revisionTotals.profit, sourceTotals.profit);
      assert.equal(revisionTotals.baseline, sourceTotals.baseline);
      const sourceStill = (
        await db.query<{ name: string; profit_pct: number; labor_profit_pct: number | null }>(
          `select name, profit_pct, labor_profit_pct from projects where id = $1`,
          [acceptedId],
        )
      ).rows[0];
      assert.equal(sourceStill?.name, "E-ACC");
      assert.equal(Number(sourceStill?.profit_pct), 0.31);
      assert.equal(sourceStill?.labor_profit_pct, null);

      const enabled = (
        await db.query<{ tgenabled: string }>(
          `select tgenabled from pg_trigger where tgname = 'projects_accepted_estimate_frozen'`,
        )
      ).rows[0];
      assert.equal(enabled?.tgenabled, "O");
      await assert.rejects(
        db.query(`update projects set labor_profit_pct = profit_pct where id = $1`, [publishedId]),
        /This revision was submitted/,
      );
      await assert.rejects(
        db.query(`update projects set material_profit_pct = profit_pct where id = $1`, [acceptedId]),
        /This estimate was accepted/,
      );
      await db.query(`update projects set name = 'Draft renamed' where id = $1`, [draftId]);

      await db.query(`update projects set labor_profit_pct = 0.4 where id = $1`, [draftId]);
      await db.exec(readFileSync(join(dir, profitBasis), "utf8"));
      const kept = (
        await db.query<{ labor_profit_pct: number }>(`select labor_profit_pct from projects where id = $1`, [draftId])
      ).rows[0];
      assert.equal(Number(kept?.labor_profit_pct), 0.4);
      const stillFrozen = (
        await db.query<{ n: number }>(
          `select count(*)::int as n from projects
            where id in ($1, $2) and labor_profit_pct is null and material_profit_pct is null`,
          [publishedId, acceptedId],
        )
      ).rows[0];
      assert.equal(Number(stillFrozen?.n), 2);
    } finally {
      await db.close();
    }
  });
});

const EMPTY_TOTALS: JobTotals = {
  direct: 0,
  business: 0,
  overhead: 0,
  profit: 0,
  tax: 0,
  baseline: 0,
  changes: 0,
  revised: 0,
  byGroup: {},
  partsLabor: 0,
};

function printJob(profitPct: number, laborProfitPct: number | null, materialProfitPct: number | null): Job {
  return {
    id: 1,
    isTest: true,
    year: 2026,
    seq: 1,
    number: "E-PUB",
    name: "E-PUB",
    client: "Sample Co",
    description: "Scope",
    overheadPct: 0.1,
    profitPct,
    taxPct: 0.0825,
    taxExempt: false,
    businessPct: 0,
    businessTabs: [],
    laborBasis: "percent",
    laborProfitPct,
    materialProfitPct,
    printShowParts: true,
    printShowNotes: true,
    printShowSigs: true,
    printValidDays: 30,
    termsId: null,
    printLogoId: null,
    createdAt: "2026-03-01T12:00:00.000Z",
    status: "estimate",
    bidState: "published",
    jobStart: null,
    jobFinish: null,
    pmOwner: "",
    pmNotes: "",
    items: [],
    changes: [],
    schedule: [],
    attachments: [],
    totals: EMPTY_TOTALS,
  };
}

function olderSnapshot(profitPct: number): RevisionSnapshot {
  return {
    items: [
      {
        section: "Material",
        partNumber: "PN",
        description: "Gear",
        qty: 2,
        unit: "ea",
        unitCost: 80,
        partListId: null,
        estimateSectionId: null,
        estimateSectionName: null,
      },
      {
        section: "Labor",
        partNumber: "LB",
        description: "Crew",
        qty: 3,
        unit: "hr",
        unitCost: 40,
        partListId: null,
        estimateSectionId: null,
        estimateSectionName: null,
      },
    ],
    sections: [],
    overheadPct: 0.1,
    profitPct,
    taxPct: 0.0825,
    taxExempt: false,
    businessPct: 0,
    businessTabs: [],
    printShowParts: true,
    printShowNotes: true,
    printShowSigs: true,
    printValidDays: 30,
    termsId: null,
  };
}

describe("screens", () => {
  it("shows one profit choice and the parts-and-labor total, and leaves the proposal print alone", () => {
    const settings = readFileSync(join(import.meta.dirname, "../routes/print-options.tsx"), "utf8");
    const markup = readFileSync(join(import.meta.dirname, "../components/estimate-markup.tsx"), "utf8");
    const fields = readFileSync(join(import.meta.dirname, "../components/profit-basis-fields.tsx"), "utf8");
    const detail = readFileSync(join(import.meta.dirname, "../components/estimate-detail.tsx"), "utf8");
    const totals = readFileSync(join(import.meta.dirname, "../components/totals-card.tsx"), "utf8");
    const proposal = readFileSync(join(import.meta.dirname, "../components/proposal-doc.tsx"), "utf8");
    assert.match(markup, /ProfitBasisFields/);
    assert.doesNotMatch(settings, /ProfitBasisFields|HourTypeSettings|data-help="po-markup"|Hour types/);
    assert.match(settings, /role="tablist"/);
    assert.doesNotMatch(settings, /overflow-y-auto|overflow-auto/);
    assert.match(fields, /Labor profit margin/);
    assert.match(fields, /Material profit margin/);
    assert.match(fields, /type="radio"/);
    assert.doesNotMatch(fields, /type="checkbox"/);
    assert.match(fields, /Price-list hours/);
    assert.match(detail, /data-testid="estimate-section-parts-labor"/);
    assert.match(detail, /data-testid="section-parts-labor-row"/);
    assert.match(detail, /data-testid="estimate-section-total-parts-labor"/);
    assert.match(totals, /data-testid="parts-labor-total"/);
    assert.match(totals, /data-testid="section-rollup-parts-labor"/);
    assert.doesNotMatch(proposal, /Parts & labor|partsLabor/);
    const line = detail.slice(detail.indexOf("function SectionLine"), detail.indexOf("function SectionTable"));
    const table = detail.slice(detail.indexOf("function SectionTable"));
    const head = table.slice(table.indexOf("<thead>"), table.indexOf("</thead>"));
    assert.match(line, /linePartsLabor/);
    assert.match(line, /data-testid="section-line-total"/);
    assert.doesNotMatch(line, /line-price-list|Price list/);
    assert.match(head, />Qty</);
    assert.match(head, />Unit</);
    assert.match(head, /label="Cost"/);
    assert.match(head, /label="UNIT TOTAL"/);
    assert.match(head, /title="Unit total and hours"/);
    assert.doesNotMatch(head, /MATL TOTAL|Material subtotal/);
    assert.doesNotMatch(head, /label="Price"|label="Matl"|>MATL</);
    assert.match(head, /label="Parts & labor"/);
    assert.match(head, /label="MU"/);
    assert.match(head, /label="Total"/);
    assert.doesNotMatch(head, /label="MISC"|label="BM"|>\s*Hrs\s*</);
    assert.match(head, /sr-only">Allowances/);
    assert.match(head, /\{col\.header\}/);
    assert.match(head, /min-w-\[16rem\]/);
    assert.doesNotMatch(head, /min-w-\[6rem\]/);
    const order = ["Qty", "Unit", "Cost", "UNIT TOTAL", "Parts & labor", "MU", "Allowances", "Total"].map((label) => {
      const at = head.indexOf(label);
      assert.ok(at > 0, label);
      return at;
    });
    for (let i = 1; i < order.length; i++) assert.ok(order[i] > order[i - 1]);
    assert.ok(head.indexOf("{col.header}") < head.indexOf("Parts & labor"));
    assert.ok(head.lastIndexOf("Total") > head.lastIndexOf("Allowances"));
    assert.doesNotMatch(head, /section-hours-toggle|Show all hours|Hide hours/);
    assert.doesNotMatch(head, />\s*Parts\s*</);
    assert.doesNotMatch(head, />\s*Labor\s*</);
    const toggleAt = table.indexOf('data-testid="section-hours-toggle"');
    const theadAt = table.indexOf("<thead>");
    assert.ok(toggleAt > 0 && toggleAt < theadAt);
    assert.match(table, /Show all hours \(\$\{hidden\} zero\)/);
    assert.match(table, /Hide hours/);
    assert.match(table, /showAll \? LINE_HOUR_COLUMNS : \[\]/);
    assert.match(table, /visibleLineHourColumns/);
    assert.match(detail, /\$999,999,999\.99/);
    assert.doesNotMatch(table, /minWidth/);
    assert.match(line, /lineMarkups/);
    assert.match(line, /data-testid="section-line-mu"/);
    assert.match(line, /data-testid="section-line-bm"/);
    assert.match(line, /truncate/);
    assert.doesNotMatch(line, /max-w-\[10rem\]/);
    assert.match(line, /Trash2/);
    assert.match(line, /aria-label="Delete line"/);
    assert.match(line, /data-testid="section-line-hours"/);
    assert.match(line, /<PopAnchor/);
    assert.match(detail, /const LINE_POP_BUTTON/);
    assert.doesNotMatch(line, /section-line-matl-button|>\s*MATL\s*</);
    assert.doesNotMatch(line, />\s*Hrs\s*</);
    const matlAt = line.indexOf('data-testid="section-line-matl"');
    const matlCell = line.slice(line.lastIndexOf("<td", matlAt), line.indexOf("</td>", matlAt));
    assert.match(matlCell, /LINE_MONEY_CELL/);
    assert.match(matlCell, /title="Unit total"/);
    assert.doesNotMatch(matlCell, /Material subtotal|MATL TOTAL/);
    assert.match(matlCell, /<RevealMoney screen=\{120\} amount=\{row\.qty \* row\.unitCost\} \/>/);
    assert.doesNotMatch(matlCell, /text-xs|text-center|align-top/);
    const hoursAt = line.indexOf('data-testid="section-line-hours"');
    assert.ok(hoursAt > line.indexOf('data-testid="section-line-matl"'));
    assert.match(line.slice(line.indexOf('data-testid="section-line-matl"'), hoursAt), /LINE_HOURS_UNDER/);
    assert.match(line.slice(hoursAt, line.indexOf('data-testid="section-line-parts-labor"')), /shownLineHours\(row\)/);
    const materialAt = line.indexOf('data-testid="section-line-material"');
    assert.match(line.slice(materialAt, materialAt + 240), />Unit total</);
    assert.doesNotMatch(line, />Material</);
    const editorAt = line.indexOf("<LineHourEditor");
    const allowAt = line.indexOf('testId="section-line-allowances"');
    const allowPop = line.indexOf('popTestId="section-line-allowances-pop"');
    assert.ok(materialAt > allowPop && editorAt > materialAt && editorAt < line.indexOf('data-testid="section-line-misc"'));
    assert.ok(allowAt > line.indexOf('data-testid="section-line-mu"'));
    assert.ok(allowPop > allowAt && allowPop < line.indexOf('data-testid="section-line-misc"'));
    assert.match(line, /disabled=\{locked \|\| miscSave\.isPending \|\| !canEditMisc \|\| row\.miscBase != null\}/);
    assert.match(table, /testId="section-allowances"/);
    assert.match(table, /shownSectionHours/);
    const lineIds = [
      "section-line-delete",
      "section-line-qty",
      "section-line-matl",
      "section-line-hours",
      "section-line-parts-labor",
      "section-line-mu",
      "section-line-misc",
      "section-line-bm",
      "section-line-total",
    ];
    let lineAt = 0;
    for (const id of lineIds) {
      const next = line.indexOf(id, lineAt);
      assert.ok(next > lineAt, id);
      lineAt = next;
    }
    assert.match(table, /data-testid="section-priced-total"/);
    assert.match(table, /data-testid="section-mu-total"/);
    assert.match(table, /data-testid="section-misc-total"/);
    assert.match(table, /data-testid="section-bm-total"/);
    assert.match(line, /data-testid="section-line-misc-applies"/);
    assert.match(line, /groupOf\(row\.section\) === "Material"/);
    assert.match(line, /materialLine \?/);
    assert.match(table, /data-testid="section-parts-labor-row"/);
    assert.match(table, /table-auto/);
    assert.match(table, /Parts & labor/);
    const editor = detail.slice(detail.indexOf("function LineHourEditor"));
    assert.match(editor, /<HourCell wide/);
    assert.match(editor, /grid-cols-\[5\.75rem_minmax\(6\.25rem,1fr\)\]/);
    assert.doesNotMatch(editor, /priceList|price_list|update parts/);
    const hour = detail.slice(detail.indexOf("function HourCell"), detail.indexOf("function SectionLine"));
    assert.match(hour, /w-\[6\.25rem\]/);
    assert.match(hour, /min-w-\[6\.25rem\]/);
    assert.doesNotMatch(hour, /\bw-16\b/);
    assert.match(line, /MISC_FLAG_CELL/);
    assert.match(table, /MISC_FLAG_CELL/);
    assert.doesNotMatch(head, /MISC_FLAG_CELL/);
    const flagAt = line.indexOf("MISC_FLAG_CELL");
    const miscAmountAt = line.indexOf('data-testid="section-line-misc"');
    assert.ok(flagAt > 0 && flagAt < miscAmountAt);
    assert.doesNotMatch(proposal, /section-line-total/);
    assert.doesNotMatch(`${settings}\n${fields}\n${detail}\n${totals}`, /BOSS/);
  });
});
