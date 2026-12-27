/**
 * Project costs and Field costs.
 * The worked example uses neutral rate names. A published estimate keeps
 * the rate it was priced at. Existing management math is unchanged.
 */
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { copyCostBlocks, freezeEstimateCostRates, loadEstimateCostState, releaseEstimateCostRates, saveCostRow, sectionLaborHourTotals, writePmHourDefaults } from "./cost-blocks-db.ts";
import {
  HOUR_BASIS_GROUPS,
  autoHours,
  autoHoursAfterRate,
  autoHoursPrefill,
  autoHoursSentence,
  basisHoursOf,
  costEditorCanLeave,
  costHoursAreLive,
  costRowEditorCommand,
  defaultHourBasis,
  laborHourTotalsOf,
  sectionLinesLaborTotals,
  DEFAULT_PM_HOUR_DEFAULTS,
} from "./cost-hours-core.ts";
import {
  defaultHourChoiceKey,
  emptyCostBlocks,
  hoursRowCategory,
  materialReviewCostLines,
  placeCostBlocks,
  priceCostBlocks,
  priceCostRow,
  printedSectionAmount,
  resolveCostRate,
  sectionCostShare,
  spreadEqual,
  type CostBlockRecord,
  type CostBlockRow,
  type CostRateBook,
} from "./cost-blocks-core.ts";
import { materialSummaryCsv, buildMaterialSummary, defaultMaterialSummaryControls } from "./material-summary.ts";
import { ZERO_MANAGEMENT_RATES } from "./management-core.ts";
import { money } from "./money.ts";
import { blankHourRates } from "./hour-labor-core.ts";
import { ZERO_HOUR_ADJUSTMENTS } from "./parts-labor.ts";
import { parseRevisionSnapshot, proposalFromSnapshot, revisionSnapshotOf } from "./revision-proposal-core.ts";
import { computeTotals } from "./totals.ts";
import type { EstimateSection } from "./estimate-sections-core.ts";
import type { Job, LineItem } from "./types.ts";

const root = join(import.meta.dirname, "../..");
const shop = "sample-shop";
/** Fixture in-house management link. A Field PM row can still pick this rate. */
const INHOUSE_RATE = 87.12;
/** Fixture field management link. A new Field PM hours row starts here. */
const FIELD_MGMT_RATE = 107.64;
/** Fixture standby link. Not a live shop rate. */
const STANDBY_RATE = 64;

function hoursRow(partial: Partial<CostBlockRow> & Pick<CostBlockRow, "id" | "description" | "hours">): CostBlockRow {
  return {
    sortOrder: partial.id,
    rowKind: "hours",
    hourCode: null,
    tabItemId: null,
    category: null,
    amount: 0,
    multiplier: 1,
    bmPct: 0,
    frozenRate: null,
    frozenCategory: null,
    ...partial,
  };
}

function fixedRow(partial: Partial<CostBlockRow> & Pick<CostBlockRow, "id" | "description" | "amount" | "category">): CostBlockRow {
  return {
    sortOrder: partial.id,
    rowKind: "fixed",
    hourCode: null,
    tabItemId: null,
    hours: 0,
    multiplier: 1,
    bmPct: 0,
    frozenRate: null,
    frozenCategory: null,
    ...partial,
  };
}

function block(kind: "project" | "field", rows: CostBlockRow[], flags: { enabled?: boolean; spread?: boolean } = {}): CostBlockRecord {
  return { id: kind === "project" ? 1 : 2, kind, enabled: flags.enabled ?? true, spread: flags.spread ?? false, rows };
}

function book(partial: Partial<CostRateBook> = {}): CostRateBook {
  return {
    frozen: false,
    hourRates: { ...blankHourRates(), sb: STANDBY_RATE },
    management: { inhouse: INHOUSE_RATE, field: FIELD_MGMT_RATE },
    laborItems: [{ id: 8, name: "Field PM", section: "Labor", unitCost: INHOUSE_RATE, active: true }],
    links: [
      { code: "inhouse_mgmt", tabItemId: 4 },
      { code: "sb", tabItemId: 6 },
    ],
    ...partial,
  };
}

function exampleBlocks(flags: { enabled?: boolean; spread?: boolean } = {}) {
  const project = block("project", [
    hoursRow({ id: 1, description: "In-house PM", hours: 107.9, hourCode: "inhouse_mgmt" }),
    fixedRow({ id: 2, description: "Labor escalation", amount: 22000, category: "labor" }),
    fixedRow({ id: 3, description: "Material escalation", amount: 20000, category: "material" }),
    fixedRow({ id: 4, description: "Freight", amount: 2000, category: "material" }),
  ], flags);
  const field = block("field", [
    hoursRow({ id: 5, description: "Field PM", hours: 169.9, hourCode: "field_mgmt" }),
    hoursRow({ id: 6, description: "Standby", hours: 60, hourCode: "sb" }),
    hoursRow({ id: 7, description: "Standby", hours: 60, hourCode: "sb" }),
  ], flags);
  return priceCostBlocks({ project, field }, book());
}

const sections: EstimateSection[] = [1, 2, 3, 4].map((id) => ({
  id,
  projectId: 1,
  name: `Section ${id}`,
  sortOrder: id,
  isDefault: id === 1,
  description: "",
}));

function line(sectionId: number): LineItem {
  return {
    id: sectionId,
    projectId: 1,
    section: "Material",
    partNumber: "",
    description: `Section ${sectionId}`,
    qty: 1,
    unit: "ea",
    unitCost: 100,
    sortOrder: sectionId,
    estimateSectionId: sectionId,
  };
}

const quiet = {
  overheadPct: 0,
  profitPct: 0,
  taxPct: 0,
  taxExempt: true,
  businessPct: 0,
  businessTabs: [] as string[],
  overheadMode: "rate" as const,
  profitMode: "rate" as const,
  businessMode: "rate" as const,
  businessFromSections: false,
  laborBasis: "percent" as const,
  hourRates: blankHourRates(),
  hourAdjustments: ZERO_HOUR_ADJUSTMENTS,
  sections,
};

describe("project and field cost blocks", () => {
  it("prices the worked example and splits four sections with the remainder on the last", () => {
    const priced = exampleBlocks({ spread: true });
    assert.equal(priced.project.rows[0]?.total, money(107.9 * INHOUSE_RATE));
    assert.equal(priced.project.rows[0]?.pricedCategory, "labor");
    assert.equal(priced.project.engineering, 0);
    assert.equal(priced.project.material, 22000);
    assert.equal(priced.project.labor, money(money(107.9 * INHOUSE_RATE) + 22000));
    assert.equal(priced.project.total, money(priced.project.engineering + priced.project.material + priced.project.labor));
    assert.equal(priced.field.rows[0]?.hourCode, "field_mgmt");
    assert.equal(priced.field.rows[0]?.rate, FIELD_MGMT_RATE);
    assert.equal(priced.field.rows[0]?.total, money(169.9 * FIELD_MGMT_RATE));
    assert.equal(priced.field.rows[0]?.pricedCategory, "labor");
    assert.equal(priced.field.rows[1]?.hourCode, "sb");
    assert.equal(priced.field.rows[1]?.total, money(60 * STANDBY_RATE));
    assert.equal(priced.field.rows[2]?.total, money(60 * STANDBY_RATE));
    assert.equal(
      priced.field.total,
      money((priced.field.rows[0]?.total ?? 0) + (priced.field.rows[1]?.total ?? 0) + (priced.field.rows[2]?.total ?? 0)),
    );
    const placed = placeCostBlocks(priced, sections.map((section) => section.id));
    assert.equal(placed.projectSpread, true);
    assert.equal(placed.fieldSpread, true);
    assert.equal(placed.bySection.length, 4);
    const projectShares = spreadEqual(priced.project.total, 4);
    const fieldShares = spreadEqual(priced.field.total, 4);
    assert.equal(projectShares[3], money(priced.project.total - projectShares[0] * 3));
    assert.notEqual(projectShares[3], projectShares[0]);
    assert.equal(fieldShares[3], money(priced.field.total - fieldShares[0] * 3));
    let cents = 0;
    for (const share of placed.bySection) cents += Math.round(share.amount * 100);
    assert.equal(cents, Math.round((priced.project.total + priced.field.total) * 100));
    assert.equal(placed.bySection[3]?.amount, money(projectShares[3] + fieldShares[3]));
    const items = sections.map((section) => line(section.id));
    const without = computeTotals(quiet, items, []);
    const withBlocks = computeTotals({ ...quiet, costBlocks: priced }, items, []);
    assert.equal(withBlocks.management ?? 0, without.management ?? 0);
    assert.equal(withBlocks.profit, without.profit);
    assert.equal(withBlocks.baseline, money(without.baseline + priced.project.total + priced.field.total));
    assert.equal(withBlocks.projectCostsSpread, true);
    assert.equal(withBlocks.costSpreadBySection?.length, 4);
  });

  it("puts leftover cents on the last section", () => {
    const shares = spreadEqual(10.01, 4);
    assert.deepEqual(shares, [2.5, 2.5, 2.5, 2.51]);
    assert.equal(money(shares.reduce((sum, share) => sum + share, 0)), 10.01);
  });

  it("leaves a block out of the total when Use is off", () => {
    const priced = exampleBlocks({ enabled: false, spread: true });
    const placed = placeCostBlocks(priced, sections.map((section) => section.id));
    assert.equal(placed.project, 0);
    assert.equal(placed.field, 0);
    assert.equal(placed.projectUsed, false);
    assert.equal(placed.bySection.length, 0);
    const items = sections.map((section) => line(section.id));
    const off = computeTotals({ ...quiet, costBlocks: priced }, items, []);
    const absent = computeTotals(quiet, items, []);
    assert.equal(off.baseline, absent.baseline);
    assert.equal(off.projectCostsUsed, false);
  });

  it("keeps a stored BM percent and does not add it after the row", () => {
    const project = block("project", [
      fixedRow({ id: 1, description: "Freight", amount: 2000, category: "material", bmPct: 0.1 }),
    ]);
    const priced = priceCostBlocks({ project, field: block("field", []) }, book());
    assert.equal(priced.project.rows[0]?.bmPct, 0.1);
    assert.equal(priced.project.rows[0]?.base, 2000);
    assert.equal(priced.project.rows[0]?.bm, 0);
    assert.equal(priced.project.rows[0]?.total, 2000);
    assert.equal(priced.project.material, 2000);
    assert.equal(priced.project.total, 2000);
  });

  it("rolls PM and standby to labor, and an engineering rate to engineering", () => {
    const rates = book();
    const pm = hoursRow({ id: 1, description: "In-house PM", hours: 1, hourCode: "inhouse_mgmt" });
    const standby = hoursRow({ id: 2, description: "Standby", hours: 1, hourCode: "sb" });
    const engineering = hoursRow({ id: 3, description: "EN", hours: 2, hourCode: "eng" });
    assert.equal(hoursRowCategory(pm, rates), "labor");
    assert.equal(hoursRowCategory(standby, rates), "labor");
    assert.equal(hoursRowCategory(engineering, { ...rates, hourRates: { ...blankHourRates(), eng: 40 } }), "engineering");
    const linked = hoursRow({ id: 4, description: "Linked EN", hours: 1, tabItemId: 9 });
    const engBook = book({
      laborItems: [{ id: 9, name: "EN", section: "Labor", unitCost: 40, active: true }],
      links: [{ code: "eng", tabItemId: 9 }],
    });
    assert.equal(hoursRowCategory(linked, engBook), "engineering");
    assert.equal(resolveCostRate(linked, engBook), 40);
    assert.equal(defaultHourChoiceKey("field"), "hour:field_mgmt");
    assert.equal(defaultHourChoiceKey("project"), "hour:inhouse_mgmt");
    const fieldDefault = priceCostRow(
      hoursRow({ id: 8, description: "Field PM", hours: 169.9, hourCode: "field_mgmt" }),
      rates,
    );
    assert.equal(fieldDefault.rate, FIELD_MGMT_RATE);
    assert.equal(fieldDefault.total, money(169.9 * FIELD_MGMT_RATE));
    const fieldPickedInhouse = priceCostRow(
      hoursRow({ id: 9, description: "Field PM", hours: 169.9, hourCode: "inhouse_mgmt" }),
      rates,
    );
    assert.equal(fieldPickedInhouse.rate, INHOUSE_RATE);
    assert.equal(fieldPickedInhouse.total, money(169.9 * INHOUSE_RATE));
    const frozen = book({ frozen: true });
    const held = hoursRow({ id: 5, description: "Field PM", hours: 1, tabItemId: 8, frozenRate: INHOUSE_RATE, frozenCategory: "labor" });
    assert.equal(resolveCostRate(held, { ...frozen, laborItems: [{ id: 8, name: "Field PM", section: "Labor", unitCost: 12, active: true }] }), INHOUSE_RATE);
  });

  it("shows an unspread block as its own total and keeps management where it was", () => {
    const priced = exampleBlocks({ spread: false });
    const section = { ...sections[0]!, fieldHours: 4 };
    const before = computeTotals({
      ...quiet,
      sections: [section],
      laborBasis: "hours",
      laborProfitPct: 0.15,
      materialProfitPct: 0.1,
      hourRates: { ...blankHourRates(), eng: 50 },
      inhouseMethod: "hour",
      fieldMethod: "hour",
      managementRates: { inhouse: INHOUSE_RATE, field: 10 },
    }, [{ ...line(1), engHours: 2 }], []);
    const after = computeTotals({
      ...quiet,
      sections: [section],
      laborBasis: "hours",
      laborProfitPct: 0.15,
      materialProfitPct: 0.1,
      hourRates: { ...blankHourRates(), eng: 50 },
      inhouseMethod: "hour",
      fieldMethod: "hour",
      managementRates: { inhouse: INHOUSE_RATE, field: 10 },
      costBlocks: priced,
    }, [{ ...line(1), engHours: 2 }], []);
    assert.equal(before.management, money(4 * 10));
    assert.equal(after.management, before.management);
    assert.equal(after.profit, before.profit);
    assert.equal(after.projectCostsSpread, false);
    assert.equal(after.baseline, money(before.baseline + priced.project.total + priced.field.total));
  });

  it("adds material rows to the material review only while Use is on", () => {
    const on = exampleBlocks();
    const lines = materialReviewCostLines(on);
    assert.deepEqual(lines.map((line) => line.description), ["Material escalation", "Freight"]);
    const view = buildMaterialSummary(lines, defaultMaterialSummaryControls());
    const csv = materialSummaryCsv(view, true);
    assert.match(csv, /Material escalation/);
    assert.match(csv, /Freight/);
    assert.match(csv, /20000\.00/);
    assert.equal(materialReviewCostLines(exampleBlocks({ enabled: false })).length, 0);
  });

  it("counts MISC and each block once, in every profit mode, spread on and off", () => {
    const material: LineItem = {
      ...line(1),
      qty: 1,
      unitCost: 1000,
      section: "Material",
      miscApplies: true,
      engHours: 2,
    };
    function pricing(mode: "hours" | "percent" | "fixed") {
      return {
        ...quiet,
        miscPct: 0.1,
        taxExempt: true,
        taxPct: 0,
        profitPct: 0.1,
        laborProfitPct: 0.2,
        materialProfitPct: 0.1,
        profitMode: mode === "fixed" ? "fixed" as const : "rate" as const,
        profitAmount: mode === "fixed" ? 25 : 0,
        laborBasis: mode === "hours" ? "hours" as const : "percent" as const,
        hourRates: { ...blankHourRates(), eng: 40 },
      };
    }
    function sample(over: Partial<Job>): Job {
      return {
        id: 1,
        isTest: true,
        year: 2026,
        seq: 1,
        number: "E-COST-1",
        name: "Panel skid",
        client: "Sample Co",
        description: "Scope",
        overheadPct: 0,
        profitPct: 0.1,
        taxPct: 0,
        taxExempt: true,
        businessPct: 0,
        businessTabs: [],
        printShowParts: true,
        printShowNotes: false,
        printShowSigs: false,
        printValidDays: 30,
        termsId: null,
        printLogoId: null,
        createdAt: "2026-03-01T12:00:00.000Z",
        status: "estimate",
        jobStart: null,
        jobFinish: null,
        pmOwner: "",
        pmNotes: "",
        items: [material],
        changes: [],
        schedule: [],
        attachments: [],
        sections,
        totals: {
          direct: 0, business: 0, overhead: 0, profit: 0, tax: 0, baseline: 0, changes: 0, revised: 0, byGroup: {}, partsLabor: 0,
        },
        ...over,
      };
    }
    for (const mode of ["hours", "percent", "fixed"] as const) {
      for (const spread of [true, false]) {
        const priced = exampleBlocks({ spread, enabled: true });
        const rates = pricing(mode);
        const neither = computeTotals({ ...rates, miscPct: 0 }, [material], []);
        const both = computeTotals({ ...rates, costBlocks: priced }, [material], []);
        const miscOnce = money(1000 * 0.1);
        const blocksOnce = money(priced.project.total + priced.field.total);
        const uplift = mode === "fixed" ? 0 : money(miscOnce * 0.1);
        assert.equal(both.misc, miscOnce, `${mode} spread ${spread} misc`);
        assert.equal(both.projectCosts, priced.project.total, `${mode} project`);
        assert.equal(both.fieldCosts, priced.field.total, `${mode} field`);
        assert.equal(both.profit, money(neither.profit + uplift), `${mode} profit`);
        assert.equal(both.baseline, money(neither.baseline + miscOnce + blocksOnce + uplift), `${mode} spread ${spread}`);
        assert.notEqual(both.baseline, money(neither.baseline + miscOnce * 2 + blocksOnce * 2));
        const shareCents = (both.costSpreadBySection ?? []).reduce((sum, row) => sum + Math.round(row.amount * 100), 0);
        if (spread) {
          assert.equal(shareCents, Math.round(blocksOnce * 100), `${mode} shares`);
          assert.equal(both.projectCostsSpread, true);
          assert.equal(both.fieldCostsSpread, true);
        } else {
          assert.equal(shareCents, 0, `${mode} unspread`);
          assert.equal(both.projectCostsSpread, false);
        }
        let printedCents = 0;
        for (const section of sections) {
          const share = sectionCostShare(both.costSpreadBySection, section.id);
          const lineSubtotal = section.id === 1 ? 1000 : 0;
          const footer = money(lineSubtotal + share);
          assert.equal(printedSectionAmount(lineSubtotal, share), footer, `${mode} section ${section.id}`);
          printedCents += Math.round(printedSectionAmount(lineSubtotal, share) * 100);
        }
        assert.equal(printedCents, Math.round((1000 + (spread ? blocksOnce : 0)) * 100), `${mode} printed once`);
        const saved = sample({ ...rates, costBlocks: priced, items: [material], sections });
        saved.totals = computeTotals(saved, saved.items, []);
        const snap = parseRevisionSnapshot(JSON.stringify(revisionSnapshotOf(saved)));
        assert.ok(snap);
        const live = sample({
          ...rates,
          miscPct: 0.9,
          costBlocks: emptyCostBlocks(),
          items: [{ ...material, unitCost: 50, miscApplies: true }],
        });
        const view = proposalFromSnapshot(live, snap!);
        assert.equal(view.totals.misc, miscOnce, `${mode} snapshot misc`);
        assert.equal(view.totals.projectCosts, priced.project.total, `${mode} snapshot project`);
        assert.equal(view.totals.fieldCosts, priced.field.total, `${mode} snapshot field`);
        assert.equal(view.totals.profit, both.profit, `${mode} snapshot profit`);
        assert.equal(view.totals.baseline, both.baseline, `${mode} snapshot baseline`);
      }
    }
  });

  it("is migration 0210 and does not rewrite estimate rows", () => {
    const names = readdirSync(join(root, "migrations")).filter((name) => name.endsWith(".sql"));
    assert.equal(names.includes("0210_estimate_cost_blocks.sql"), true);
    assert.equal(names.filter((name) => name.startsWith("0156")).length, 0);
    assert.equal(names.filter((name) => name.startsWith("0178")).length, 0);
    const sql = readFileSync(join(root, "migrations/0210_estimate_cost_blocks.sql"), "utf8");
    const code = sql.replace(/--.*$/gm, "");
    assert.match(sql, /estimate_cost_blocks/);
    assert.match(sql, /estimate_cost_rows/);
    assert.doesNotMatch(code, /update\s+projects/i);
    assert.doesNotMatch(code, /update\s+estimate_sections/i);
    assert.doesNotMatch(code, /disable\s+trigger/i);
    const ui = readFileSync(join(root, "src/components/estimate-cost-blocks.tsx"), "utf8");
    const page = readFileSync(join(root, "src/routes/jobs.$ref.tsx"), "utf8");
    const server = readFileSync(join(root, "src/lib/cost-blocks.ts"), "utf8");
    const proposal = readFileSync(join(root, "src/components/proposal-doc.tsx"), "utf8");
    const detail = readFileSync(join(root, "src/components/estimate-detail.tsx"), "utf8");
    assert.match(ui, /data-testid=\{`\$\{kind\}-costs-use`\}/);
    assert.match(ui, /data-testid=\{`\$\{kind\}-costs-spread`\}/);
    assert.match(ui, /disabled=\{locked\}/);
    assert.match(ui, /StickySaveBar/);
    assert.match(ui, /home="local"/);
    assert.match(page, /<EstimateCostBlocks job=\{job\} locked=\{markupLocked\}/);
    assert.match(server, /jobEditMiddleware/);
    assert.match(server, /assertProposalEditable/);
    assert.match(server, /estimateCanEdit/);
    assert.match(proposal, /projectCosts/);
    assert.match(proposal, /fieldCosts/);
    assert.match(proposal, /printedSectionAmount/);
    assert.match(proposal, /misc/);
    assert.match(detail, /marked\.mu \+ marked\.misc \+ marked\.bm \+ share/);
    assert.match(ui, /defaultHourChoiceKey/);
    assert.match(ui, /minmax\(min\(100%,10\.5rem\),1fr\)/);
    assert.match(ui, /break-words/);
    assert.doesNotMatch(ui, /grid-cols-4/);
    assert.doesNotMatch(ui, /Save CSV|cost-blocks-csv|costBlocksCsv/);
    assert.doesNotMatch(`${sql}\n${ui}\n${server}`, /BOSS/);
  });
});

describe("frozen cost rates", () => {
  it("keeps a submitted estimate on the rate it stored, and a new draft follows the list", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    const names = readdirSync(join(root, "migrations")).filter((name) => name.endsWith(".sql")).sort();
    const q = async <T>(text: string, params: unknown[] = []) => (await db.query<T>(text, params)).rows;
    try {
      for (const name of names) await db.exec(readFileSync(join(root, "migrations", name), "utf8"));
      const pm = (await db.query<{ id: number }>(
        `insert into tab_items (user_id, section, code, name, description, uom, unit_cost)
         values ($1, 'Labor', 'L-PM', 'In-house PM', 'In-house PM', 'hr', $2) returning id`,
        [shop, INHOUSE_RATE],
      )).rows[0];
      // Labor-list pick at the in-house fixture, not the field_mgmt default.
      const field = (await db.query<{ id: number }>(
        `insert into tab_items (user_id, section, code, name, description, uom, unit_cost)
         values ($1, 'Labor', 'L-FP', 'Listed rate', 'Listed rate', 'hr', $2) returning id`,
        [shop, INHOUSE_RATE],
      )).rows[0];
      const standby = (await db.query<{ id: number }>(
        `insert into tab_items (user_id, section, code, name, description, uom, unit_cost)
         values ($1, 'Labor', 'L-SB', 'Standby', 'Standby', 'hr', $2) returning id`,
        [shop, STANDBY_RATE],
      )).rows[0];
      assert.ok(pm && field && standby);
      await db.query(
        `insert into hour_labor_links (shop_id, hour_code, tab_item_id) values ($1, 'inhouse_mgmt', $2), ($1, 'sb', $3)`,
        [shop, pm.id, standby.id],
      );
      const project = (await db.query<{ id: number }>(
        `insert into projects (
           user_id, year, seq, number, name, client, description, status,
           overhead_pct, profit_pct, tax_pct, tax_exempt, field_method, field_pct
         ) values (
           $1, 2026, 1, 'E-COST-1', 'Panel skid', 'Sample Co', 'Scope', 'estimate',
           0, 0, 0, true, 'hour', 0
         ) returning id`,
        [shop],
      )).rows[0];
      assert.ok(project);
      const projectId = Number(project.id);
      for (let i = 1; i <= 4; i += 1) {
        await db.query(
          `insert into estimate_sections (user_id, project_id, name, sort_order, is_default, field_hours)
           values ($1, $2, $3, $4, $5, 4)`,
          [shop, projectId, `Section ${i}`, i, i === 1],
        );
      }
      const blockId = (await db.query<{ id: number }>(
        `insert into estimate_cost_blocks (project_id, kind, enabled, spread) values ($1, 'field', true, true) returning id`,
        [projectId],
      )).rows[0];
      assert.ok(blockId);
      await db.query(
        `insert into estimate_cost_rows (block_id, sort_order, row_kind, description, tab_item_id, hours, multiplier)
         values ($1, 0, 'hours', 'Listed rate', $2, 169.9, 1)`,
        [blockId.id, field.id],
      );
      const live = await loadEstimateCostState(q, {
        projectId,
        shopId: shop,
        status: "estimate",
        bidState: "draft",
        hourRates: blankHourRates(),
        management: { ...ZERO_MANAGEMENT_RATES },
      });
      assert.equal(live.blocks.field.rows[0]?.total, 14801.69);
      assert.equal(live.blocks.field.enabled, true);
      await freezeEstimateCostRates(q, { projectId, shopId: shop, bidState: "draft" });
      await db.query(`update projects set bid_state = 'published' where id = $1`, [projectId]);
      await db.query(`update tab_items set unit_cost = 12 where id = $1`, [field.id]);
      const held = await loadEstimateCostState(q, {
        projectId,
        shopId: shop,
        status: "estimate",
        bidState: "published",
        hourRates: blankHourRates(),
        management: { ...ZERO_MANAGEMENT_RATES },
      });
      assert.equal(held.blocks.field.rows[0]?.total, 14801.69);
      const won = await loadEstimateCostState(q, {
        projectId,
        shopId: shop,
        status: "won",
        bidState: "draft",
        hourRates: blankHourRates(),
        management: { ...ZERO_MANAGEMENT_RATES },
      });
      assert.equal(won.blocks.field.rows[0]?.total, 14801.69);
      const copy = (await db.query<{ id: number }>(
        `insert into projects (
           user_id, year, seq, number, name, client, description, status, bid_state,
           overhead_pct, profit_pct, tax_pct, tax_exempt
         ) values (
           $1, 2026, 2, 'E-COST-2', 'Panel skid', 'Sample Co', 'Scope', 'estimate', 'draft',
           0, 0, 0, true
         ) returning id`,
        [shop],
      )).rows[0];
      assert.ok(copy);
      await copyCostBlocks(q, projectId, Number(copy.id), false);
      const draft = await loadEstimateCostState(q, {
        projectId: Number(copy.id),
        shopId: shop,
        status: "estimate",
        bidState: "draft",
        hourRates: blankHourRates(),
        management: { ...ZERO_MANAGEMENT_RATES },
      });
      assert.equal(draft.blocks.field.rows[0]?.total, money(169.9 * 12));
      await releaseEstimateCostRates(q, projectId);
      await db.query(`update projects set bid_state = 'draft' where id = $1`, [projectId]);
      const reopened = await loadEstimateCostState(q, {
        projectId,
        shopId: shop,
        status: "estimate",
        bidState: "draft",
        hourRates: blankHourRates(),
        management: { ...ZERO_MANAGEMENT_RATES },
      });
      assert.equal(reopened.blocks.field.rows[0]?.total, money(169.9 * 12));
      const quietJob = computeTotals({
        ...quiet,
        sections: [{ ...sections[0]!, fieldHours: 4 }],
        fieldMethod: "hour",
        managementRates: { inhouse: 0, field: 10 },
      }, [line(1)], []);
      assert.equal(quietJob.management, 40);
      assert.equal(quietJob.projectCosts ?? 0, 0);
    } finally {
      await db.close();
    }
  });
});

describe("auto percent hours", () => {
  const lines = [
    {
      qty: 3,
      engHours: 10.125,
      engOtHours: 2.5,
      shopHours: 80,
      suDbHours: 100.123456789,
      suDbOtHours: 20.2,
      sbHours: 9,
      sbOtHours: 1,
      shopWireHours: 4,
    },
    {
      qty: 2,
      engHours: 4,
      engOtHours: 1.25,
      shopHours: 0,
      suDbHours: 50.5,
      suDbOtHours: 0.25,
      sbHours: 0,
      sbOtHours: 0,
      shopWireHours: 0,
    },
  ];

  it("uses 15% of SU/DB family and 10% of ENG + ENG OT, and keeps full precision until the cent", () => {
    const eng = HOUR_BASIS_GROUPS.find((group) => group.id === "eng_family");
    const field = HOUR_BASIS_GROUPS.find((group) => group.id === "su_db_family");
    assert.deepEqual(eng?.keys, ["eng", "engOt"]);
    assert.deepEqual(field?.keys, ["suDb", "suDbOt"]);
    const totals = sectionLinesLaborTotals([
      { lines: [lines[0]!] },
      { lines: [lines[1]!] },
    ]);
    const su = 3 * 100.123456789 + 3 * 20.2 + 2 * 50.5 + 2 * 0.25;
    const engineering = 3 * 10.125 + 3 * 2.5 + 2 * 4 + 2 * 1.25;
    assert.equal(basisHoursOf(totals, "su_db_family"), su);
    assert.equal(basisHoursOf(totals, "eng_family"), engineering);
    assert.ok(basisHoursOf(totals, "shop") > 0);
    assert.ok(basisHoursOf(totals, "standby") > 0);
    assert.equal(basisHoursOf(totals, "eng_family"), totals.eng + totals.engOt);
    const fieldHours = autoHours(su, 0.15);
    const inhouseHours = autoHours(engineering, 0.1);
    const roundedField = Math.round(fieldHours * 100) / 100;
    const roundedInhouse = Math.round(inhouseHours * 100) / 100;
    assert.notEqual(money(fieldHours * FIELD_MGMT_RATE), money(roundedField * FIELD_MGMT_RATE));
    assert.notEqual(money(inhouseHours * INHOUSE_RATE), money(roundedInhouse * INHOUSE_RATE));
    const decoy = 99999;
    const priced = priceCostBlocks(
      {
        project: block("project", [
          hoursRow({
            id: 1,
            description: "In-house PM",
            hours: 0,
            hourCode: "inhouse_mgmt",
            hoursMode: "auto",
            hoursPctFollows: true,
          }),
        ]),
        field: block("field", [
          hoursRow({
            id: 2,
            description: "Field PM",
            hours: decoy,
            hourCode: "field_mgmt",
            hoursMode: "auto",
            hoursPctFollows: true,
          }),
          hoursRow({ id: 3, description: "Typed", hours: decoy, hourCode: "sb" }),
        ]),
      },
      book({
        laborHours: totals,
        pmDefaults: DEFAULT_PM_HOUR_DEFAULTS,
        hoursLive: true,
      }),
    );
    assert.equal(priced.field.rows[0]?.hours, fieldHours);
    assert.equal(priced.project.rows[0]?.hours, inhouseHours);
    assert.notEqual(priced.field.rows[0]?.hours, autoHours(su + decoy, 0.15));
    assert.equal(priced.field.rows[0]?.total, money(fieldHours * FIELD_MGMT_RATE));
    assert.equal(priced.project.rows[0]?.total, money(inhouseHours * INHOUSE_RATE));
    assert.equal(priced.field.rows[0]?.autoSentence, autoHoursSentence(0.15, su, "su_db_family", fieldHours));
    assert.equal(
      autoHoursSentence(0.15, 1870.308435526, "su_db_family", 1870.308435526 * 0.15),
      "15% of 1,870.31 SU/DB h = 280.55 h",
    );
    assert.equal(defaultHourBasis("field_mgmt", "field"), "su_db_family");
    assert.equal(defaultHourBasis("inhouse_mgmt", "project"), "eng_family");
    assert.equal(autoHoursPrefill({ hourCode: "field_mgmt", kind: "field", company: DEFAULT_PM_HOUR_DEFAULTS }).percentText, "15");
    assert.equal(autoHoursPrefill({ hourCode: "inhouse_mgmt", kind: "project", company: DEFAULT_PM_HOUR_DEFAULTS }).percentText, "10");
    const kept = autoHoursAfterRate({
      previousHourCode: "field_mgmt",
      nextHourCode: "inhouse_mgmt",
      kind: "field",
      basis: "shop",
      followsCompany: true,
      percentText: "15",
      company: DEFAULT_PM_HOUR_DEFAULTS,
    });
    assert.equal(kept.basis, "shop");
    assert.equal(kept.percentText, "10");
  });

  it("closes the row editor on Cancel and Escape even when nothing changed", () => {
    assert.equal(costRowEditorCommand("cancel"), "close");
    assert.equal(costRowEditorCommand("escape"), "close");
    assert.equal(costRowEditorCommand("discard"), "revert");
    assert.equal(costRowEditorCommand("escape", { pending: true }), "stay");
    assert.equal(costEditorCanLeave({ action: "cancel", dirty: false, pending: false }), true);
    assert.equal(costEditorCanLeave({ action: "discard", dirty: false, pending: false }), false);
    assert.equal(costEditorCanLeave({ action: "cancel", dirty: true, pending: true }), false);
    const ui = readFileSync(join(root, "src/components/estimate-cost-blocks.tsx"), "utf8");
    assert.equal(ui.split('data-testid="cost-block-cancel"').length - 1, 1);
    assert.match(ui, /function RowForm/);
    assert.match(ui, /Manual hours/);
    assert.match(ui, /Auto % of hours/);
    assert.match(ui, /data-testid="cost-block-auto-hours"/);
    assert.match(ui, /costRowEditorCommand/);
    assert.match(ui, /event\.key !== "Escape"/);
    const cancelAt = ui.indexOf('data-testid="cost-block-cancel"');
    assert.doesNotMatch(ui.slice(Math.max(0, cancelAt - 220), cancelAt + 80), /disabled=\{!dirty/);
    assert.ok(ui.indexOf("function RowForm") < ui.indexOf('data-testid="cost-block-cancel"'));
    assert.equal(costHoursAreLive("estimate", "draft"), true);
    assert.equal(costHoursAreLive("estimate", "published"), false);
    assert.equal(costHoursAreLive("estimate", "accepted"), false);
    assert.equal(costHoursAreLive("won", "draft"), false);
    assert.equal(costHoursAreLive("active", null), false);
    const settings = readFileSync(join(root, "src/routes/print-options.tsx"), "utf8");
    const rates = readFileSync(join(root, "src/components/pm-hour-defaults.tsx"), "utf8");
    const server = readFileSync(join(root, "src/lib/pm-hour-defaults.ts"), "utf8");
    assert.match(settings, /estimate-settings-tab-rates/);
    assert.match(settings, /<PmHourDefaults/);
    assert.match(rates, /Added PM Inhouse/);
    assert.match(rates, /Added PM Field/);
    assert.match(rates, /Sunday ENG OT is not included/);
    assert.match(rates, /StickySaveBar/);
    assert.match(rates, /pm-rate-row/);
    assert.match(rates, /pm-rate-fields/);
    assert.match(rates, /pm-rate-input/);
    assert.match(rates, /className="pm-rate-save"/);
    assert.match(rates, /pm-rate-suffix" aria-hidden="true">\s*%/);
    assert.match(rates, /settings-note/);
    assert.doesNotMatch(rates, /sm:grid-cols-2/);
    assert.doesNotMatch(rates, /max-w-3xl/);
    assert.match(server, /authMiddleware/);
    assert.match(server, /assertCanEditEstimateSetup/);
    assert.doesNotMatch(settings, /Hour types/);
    const css = readFileSync(join(root, "src/styles.css"), "utf8");
    assert.match(css, /\.pm-rate-input \{[^}]*width:\s*6ch/);
    assert.match(css, /\.settings-note \{[^}]*max-width:\s*65ch/);
    assert.match(css, /\.settings-fit-days \{[^}]*width:\s*6ch/);
    assert.match(css, /\.letterhead-mark \{[^}]*width:\s*5\.5rem/);
    assert.match(css, /\.accred-name \{[^}]*width:\s*14ch/);
    assert.match(css, /field-sizing:\s*content/);
    const phoneFit = css.slice(css.lastIndexOf("@media (max-width: 40rem)"));
    assert.match(phoneFit, /\.pm-rate-row[\s\S]*?flex-direction:\s*column/);
    const sql = readFileSync(join(root, "migrations/0215_pm_auto_hours.sql"), "utf8");
    assert.match(sql, /This is 0215/);
    assert.match(sql, /shop_pm_hour_defaults/);
    assert.match(sql, /cost_hours_audit/);
    assert.match(sql, /0\.10/);
    assert.match(sql, /0\.15/);
    assert.doesNotMatch(sql.replace(/--.*$/gm, ""), /update\s+projects/i);
    assert.doesNotMatch(sql, /assembly_blocks|misc_resolved/);
  });
});

describe("auto hours stay live on a draft and frozen after publish", () => {
  it("proves 15% of SU/DB family and 10% of ENG + ENG OT, then holds a published copy", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    const names = readdirSync(join(root, "migrations")).filter((name) => name.endsWith(".sql")).sort();
    const q = async <T>(text: string, params: unknown[] = []) => (await db.query<T>(text, params)).rows;
    const sectionLines = [
      {
        qty: 3,
        engHours: 10.125,
        engOtHours: 2.5,
        shopHours: 80,
        suDbHours: 100.123456789,
        suDbOtHours: 20.2,
        sbHours: 9,
        sbOtHours: 1,
        shopWireHours: 4,
      },
      {
        qty: 2,
        engHours: 4,
        engOtHours: 1.25,
        shopHours: 0,
        suDbHours: 50.5,
        suDbOtHours: 0.25,
        sbHours: 0,
        sbOtHours: 0,
        shopWireHours: 0,
      },
    ];
    try {
      for (const name of names) await db.exec(readFileSync(join(root, "migrations", name), "utf8"));
      const project = (await db.query<{ id: number }>(
        `insert into projects (
           user_id, year, seq, number, name, client, description, status,
           overhead_pct, profit_pct, tax_pct, tax_exempt, field_method, field_pct
         ) values (
           $1, 2026, 7, 'E-PMH-1', 'Panel skid', 'Sample Co', 'Scope', 'estimate',
           0, 0, 0, true, 'hour', 0
         ) returning id`,
        [shop],
      )).rows[0];
      assert.ok(project);
      const projectId = Number(project.id);
      for (let i = 0; i < sectionLines.length; i += 1) {
        const section = (await db.query<{ id: number }>(
          `insert into estimate_sections (user_id, project_id, name, sort_order, is_default)
           values ($1, $2, $3, $4, $5) returning id`,
          [shop, projectId, `Section ${i + 1}`, i + 1, i === 0],
        )).rows[0];
        assert.ok(section);
        const line = sectionLines[i]!;
        await db.query(
          `insert into line_items (
             user_id, project_id, section, part_number, description, qty, unit, unit_cost,
             estimate_section_id, eng_hours, eng_ot_hours, shop_hours, su_db_hours, su_db_ot_hours,
             sb_hours, sb_ot_hours, shop_wire_hours
           ) values (
             $1, $2, 'Material', $3, 'Panel', $4, 'ea', 1,
             $5, $6, $7, $8, $9, $10, $11, $12, $13
           )`,
          [
            shop,
            projectId,
            `PN-${i + 1}`,
            line.qty,
            section.id,
            line.engHours,
            line.engOtHours,
            line.shopHours,
            line.suDbHours,
            line.suDbOtHours,
            line.sbHours,
            line.sbOtHours,
            line.shopWireHours,
          ],
        );
      }
      const audit = { shopId: shop, actorId: "sample-editor" };
      await saveCostRow(q, projectId, "field", {
        rowKind: "hours",
        description: "Field PM",
        hourCode: "field_mgmt",
        tabItemId: null,
        hours: 0,
        category: null,
        amount: 0,
        multiplier: 1,
        bmPct: 0,
        hoursMode: "auto",
        hoursPctFollows: true,
        hoursBasis: "su_db_family",
      }, audit);
      await saveCostRow(q, projectId, "project", {
        rowKind: "hours",
        description: "In-house PM",
        hourCode: "inhouse_mgmt",
        tabItemId: null,
        hours: 0,
        category: null,
        amount: 0,
        multiplier: 1,
        bmPct: 0,
        hoursMode: "auto",
        hoursPctFollows: true,
        hoursBasis: "eng_family",
      }, audit);
      await saveCostRow(q, projectId, "field", {
        rowKind: "hours",
        description: "Typed standby",
        hourCode: "sb",
        tabItemId: null,
        hours: 99999,
        category: null,
        amount: 0,
        multiplier: 1,
        bmPct: 0,
      }, audit);
      const load = (bidState: string, status = "estimate") => loadEstimateCostState(q, {
        projectId,
        shopId: shop,
        status,
        bidState,
        hourRates: blankHourRates(),
        management: { inhouse: INHOUSE_RATE, field: FIELD_MGMT_RATE },
      });
      const totals = await sectionLaborHourTotals(q, projectId);
      const jsTotals = laborHourTotalsOf(sectionLines);
      assert.ok(Math.abs(totals.suDb - jsTotals.suDb) < 1e-9);
      assert.ok(Math.abs(totals.eng - jsTotals.eng) < 1e-9);
      const su = basisHoursOf(totals, "su_db_family");
      const engineering = basisHoursOf(totals, "eng_family");
      assert.ok(su < 99999);
      assert.equal(engineering, totals.eng + totals.engOt);
      const live = await load("draft");
      const fieldRow = live.blocks.field.rows.find((row) => row.description === "Field PM");
      const inhouseRow = live.blocks.project.rows.find((row) => row.description === "In-house PM");
      assert.ok(fieldRow && inhouseRow);
      assert.equal(fieldRow.hours, autoHours(su, 0.15));
      assert.equal(inhouseRow.hours, autoHours(engineering, 0.1));
      assert.equal(fieldRow.total, money(fieldRow.hours * FIELD_MGMT_RATE));
      assert.equal(inhouseRow.total, money(inhouseRow.hours * INHOUSE_RATE));
      assert.match(fieldRow.autoSentence, /15% of .+ SU\/DB h = /);
      const logged = await q<{ field: string; new_value: string }>(
        `select field, new_value from cost_hours_audit where project_id = $1 order by id`,
        [projectId],
      );
      assert.ok(logged.some((row) => row.field === "mode" && row.new_value === "auto"));
      assert.ok(logged.some((row) => row.field === "pct" && row.new_value.startsWith("company:")));
      assert.ok(logged.some((row) => row.field === "basis" && row.new_value === "su_db_family"));
      await writePmHourDefaults(q, shop, { inhousePct: 0.1, fieldPct: 0.2 }, "sample-editor");
      const raised = await load("draft");
      const raisedField = raised.blocks.field.rows.find((row) => row.description === "Field PM");
      const raisedInhouse = raised.blocks.project.rows.find((row) => row.description === "In-house PM");
      assert.equal(raisedField?.hours, autoHours(su, 0.2));
      assert.equal(raisedInhouse?.hours, autoHours(engineering, 0.1));
      const companyLog = await q<{ field: string; new_value: string }>(
        `select field, new_value from cost_hours_audit where field = 'company_field'`,
      );
      assert.equal(companyLog.at(-1)?.new_value, "0.2");
      await saveCostRow(q, projectId, "field", {
        id: fieldRow.id,
        rowKind: "hours",
        description: "Field PM",
        hourCode: "field_mgmt",
        tabItemId: null,
        hours: 0,
        category: null,
        amount: 0,
        multiplier: 1,
        bmPct: 0,
        hoursMode: "auto",
        hoursPct: 0.12,
        hoursPctFollows: false,
        hoursBasis: "su_db_family",
      }, audit);
      await writePmHourDefaults(q, shop, { inhousePct: 0.1, fieldPct: 0.25 }, "sample-editor");
      const pinned = await load("draft");
      assert.equal(pinned.blocks.field.rows.find((row) => row.description === "Field PM")?.hours, autoHours(su, 0.12));
      const pctLog = await q<{ old_value: string | null; new_value: string }>(
        `select old_value, new_value from cost_hours_audit
          where project_id = $1 and row_id = $2 and field = 'pct'
          order by id desc limit 1`,
        [projectId, fieldRow.id],
      );
      assert.match(pctLog[0]?.new_value ?? "", /^row:0\.12/);
      await saveCostRow(q, projectId, "field", {
        id: fieldRow.id,
        rowKind: "hours",
        description: "Field PM",
        hourCode: "field_mgmt",
        tabItemId: null,
        hours: 0,
        category: null,
        amount: 0,
        multiplier: 1,
        bmPct: 0,
        hoursMode: "auto",
        hoursPctFollows: true,
        hoursBasis: "su_db_family",
      }, audit);
      await writePmHourDefaults(q, shop, { inhousePct: 0.1, fieldPct: 0.15 }, "sample-editor");
      const restored = await load("draft");
      const heldField = restored.blocks.field.rows.find((row) => row.description === "Field PM")?.hours;
      const heldInhouse = restored.blocks.project.rows.find((row) => row.description === "In-house PM")?.hours;
      assert.equal(heldField, autoHours(su, 0.15));
      assert.equal(heldInhouse, autoHours(engineering, 0.1));
      await db.query(`update line_items set su_db_hours = su_db_hours + 10 where project_id = $1`, [projectId]);
      const moved = await load("draft");
      const movedField = moved.blocks.field.rows.find((row) => row.description === "Field PM")?.hours ?? 0;
      assert.ok(movedField > (heldField ?? 0));
      await db.query(`update line_items set su_db_hours = su_db_hours - 10 where project_id = $1`, [projectId]);
      await freezeEstimateCostRates(q, { projectId, shopId: shop, bidState: "draft" });
      await db.query(`update projects set bid_state = 'published' where id = $1`, [projectId]);
      await writePmHourDefaults(q, shop, { inhousePct: 0.5, fieldPct: 0.5 }, "sample-editor");
      const published = await load("published");
      assert.equal(published.blocks.field.rows.find((row) => row.description === "Field PM")?.hours, heldField);
      assert.equal(published.blocks.project.rows.find((row) => row.description === "In-house PM")?.hours, heldInhouse);
      const job = (await db.query<{ id: number }>(
        `insert into projects (
           user_id, year, seq, number, name, client, description, status, bid_state,
           overhead_pct, profit_pct, tax_pct, tax_exempt
         ) values (
           $1, 2026, 8, 'E-PMH-2', 'Panel skid', 'Sample Co', 'Scope', 'active', 'draft',
           0, 0, 0, true
         ) returning id`,
        [shop],
      )).rows[0];
      assert.ok(job);
      await copyCostBlocks(q, projectId, Number(job.id), true);
      await db.query(
        `insert into line_items (
           user_id, project_id, section, description, qty, unit, unit_cost, su_db_hours, eng_hours
         ) values ($1, $2, 'Material', 'Job panel', 1, 'ea', 1, 5000, 5000)`,
        [shop, job.id],
      );
      const copied = await loadEstimateCostState(q, {
        projectId: Number(job.id),
        shopId: shop,
        status: "active",
        bidState: "draft",
        hourRates: blankHourRates(),
        management: { inhouse: INHOUSE_RATE, field: FIELD_MGMT_RATE },
      });
      assert.equal(copied.blocks.field.rows.find((row) => row.description === "Field PM")?.hours, heldField);
      assert.equal(copied.blocks.project.rows.find((row) => row.description === "In-house PM")?.hours, heldInhouse);
    } finally {
      await db.close();
    }
  });
});
