/**
 * Price-list hours keeps the labor and material margins.
 * Inhouse management and Field management price from the job method and the
 * section cost or section hours. A published snapshot does not follow later
 * Lists edits. Synthetic shop only.
 */
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { copyAcceptedEstimate } from "./accepted-estimate-lock.ts";
import { blankHourRates, resolveManagementRates } from "./hour-labor-core.ts";
import { holdEstimateHourRates, readShopHourPricing, releaseEstimateHourRates } from "./hour-rates.ts";
import { snapshotBaselineDrift } from "./math-invariants.ts";
import { money } from "./money.ts";
import { ZERO_HOUR_ADJUSTMENTS, type HourRates } from "./parts-labor.ts";
import { parseRevisionSnapshot, proposalFromSnapshot, revisionSnapshotOf } from "./revision-proposal-core.ts";
import { computeTotals } from "./totals.ts";
import type { EstimateSection } from "./estimate-sections-core.ts";
import type { Job, LineItem } from "./types.ts";

const root = join(import.meta.dirname, "../..");
const shop = "harbor-pine";

function line(partial: Partial<LineItem> & Pick<LineItem, "section" | "qty" | "unitCost">): LineItem {
  return {
    id: partial.id ?? 1,
    projectId: 1,
    partNumber: "",
    description: partial.section,
    unit: "ea",
    sortOrder: partial.id ?? 1,
    estimateSectionId: 1,
    ...partial,
  };
}

function section(partial: Partial<EstimateSection> = {}): EstimateSection {
  return {
    id: 1,
    projectId: 1,
    name: "Gear",
    sortOrder: 0,
    isDefault: true,
    description: "",
    inhouseHours: 0,
    fieldHours: 0,
    ...partial,
  };
}

function rates(partial: Partial<HourRates> = {}): HourRates {
  return { ...blankHourRates(), ...partial };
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
  hourAdjustments: ZERO_HOUR_ADJUSTMENTS,
};

describe("price-list hours margins", () => {
  it("applies 0.15 and 0.10 on labor cost and material cost, and does not skip them", () => {
    const items = [
      line({ section: "Material", qty: 1, unitCost: 1000, engHours: 10 }),
      line({ id: 2, section: "Equipment", qty: 1, unitCost: 40 }),
    ];
    const hourRates = rates({ eng: 50 });
    const skipped = computeTotals(
      { ...quiet, laborBasis: "hours", laborProfitPct: 0, materialProfitPct: 0, hourRates },
      items,
      [],
    );
    const priced = computeTotals(
      { ...quiet, laborBasis: "hours", laborProfitPct: 0.15, materialProfitPct: 0.1, hourRates },
      items,
      [],
    );
    const laborCost = 10 * 50;
    const materialCost = 1000;
    assert.equal(skipped.profit, laborCost);
    assert.equal(priced.profit, money(laborCost + laborCost * 0.15 + materialCost * 0.1));
    assert.notEqual(priced.profit, laborCost);
    assert.equal(priced.direct, 1040);
    assert.equal(priced.overhead, skipped.overhead);
  });
});

describe("management markups", () => {
  const items = [line({ section: "Material", qty: 1, unitCost: 1000, engHours: 10 })];
  const hourRates = rates({ eng: 50 });
  const laborCost = 500;
  const materialCost = 1000;

  it("mixes a percent of both with by-the-hour, and keeps profit off the management amount", () => {
    const priced = computeTotals(
      {
        ...quiet,
        laborBasis: "hours",
        laborProfitPct: 0.15,
        materialProfitPct: 0.1,
        hourRates,
        taxExempt: false,
        taxPct: 0.0825,
        businessPct: 0.1,
        inhouseMethod: "both",
        inhousePct: 0.1,
        fieldMethod: "hour",
        fieldPct: 0.5,
        managementRates: { inhouse: 999, field: 80 },
        sections: [section({ fieldHours: 4 })],
      },
      items,
      [],
    );
    const profit = money(laborCost + laborCost * 0.15 + materialCost * 0.1);
    const inhouse = money(0.1 * (materialCost + laborCost));
    const field = money(4 * 80);
    const management = money(inhouse + field);
    const lineBusiness = money(materialCost * 0.1 + 0);
    const managementBusiness = money(management * 0.1);
    assert.equal(priced.profit, profit);
    assert.equal(priced.management, management);
    assert.equal(inhouse, 150);
    assert.equal(field, 320);
    assert.equal(priced.business, money(lineBusiness + managementBusiness));
    const subtotal = money(priced.direct + lineBusiness + priced.overhead + profit + management + managementBusiness);
    // Tax is on material raw plus MISC. Management, profit, and overhead stay out of that base.
    assert.equal(priced.tax, money(materialCost * 0.0825));
    assert.equal(priced.baseline, money(subtotal + priced.tax));
    const bare = computeTotals(
      {
        ...quiet,
        laborBasis: "hours",
        laborProfitPct: 0.15,
        materialProfitPct: 0.1,
        hourRates,
        taxExempt: false,
        taxPct: 0.0825,
        businessPct: 0.1,
      },
      items,
      [],
    );
    assert.equal(priced.profit, bare.profit);
    assert.ok((priced.management ?? 0) > 0);
  });

  it("prices percent of material, percent of labor, and a broken by-the-hour link at $0", () => {
    const materialOnly = computeTotals(
      {
        ...quiet,
        laborBasis: "hours",
        hourRates,
        inhouseMethod: "material",
        inhousePct: 0.1,
        fieldMethod: "hour",
        managementRates: { inhouse: 0, field: 0 },
        sections: [section({ fieldHours: 4 })],
      },
      items,
      [],
    );
    assert.equal(materialOnly.management, money(0.1 * materialCost));

    const laborOnly = computeTotals(
      {
        ...quiet,
        laborBasis: "hours",
        hourRates,
        inhouseMethod: "labor",
        inhousePct: 0.1,
        fieldMethod: "hour",
        fieldPct: 0,
        managementRates: { inhouse: 0, field: 0 },
        sections: [section()],
      },
      items,
      [],
    );
    assert.equal(laborOnly.management, money(0.1 * laborCost));

    const broken = computeTotals(
      {
        ...quiet,
        laborBasis: "hours",
        hourRates,
        fieldMethod: "hour",
        managementRates: { inhouse: 0, field: 0 },
        sections: [section({ fieldHours: 4, inhouseHours: 6 })],
      },
      items,
      [],
    );
    assert.equal(broken.management, 0);

    const resolved = resolveManagementRates({
      links: [{ code: "field_mgmt", tabItemId: 4 }, { code: "inhouse_mgmt", tabItemId: null }],
      items: [{ id: 4, section: "Equipment", unitCost: 80, active: true }],
    });
    assert.equal(resolved.sources.field_mgmt, "broken");
    assert.equal(resolved.rates.field, 0);
    assert.equal(resolved.sources.inhouse_mgmt, "none");
    assert.equal(resolved.rates.inhouse, 0);
  });

  it("uses Labor line cost in percentages mode, not the hour dollars", () => {
    const mixed = [
      line({ section: "Labor", qty: 1, unitCost: 200, engHours: 10 }),
      line({ id: 2, section: "Material", qty: 1, unitCost: 800 }),
    ];
    const percent = computeTotals(
      {
        ...quiet,
        laborBasis: "percent",
        profitPct: 0.15,
        laborProfitPct: 0.15,
        materialProfitPct: 0.1,
        hourRates: rates({ eng: 50 }),
        inhouseMethod: "labor",
        inhousePct: 0.1,
        fieldMethod: "material",
        fieldPct: 0.05,
        managementRates: { inhouse: 0, field: 0 },
        sections: [section()],
      },
      mixed,
      [],
    );
    const afterOh = 1000;
    const profit = money(afterOh * (200 / 1000) * 0.15 + afterOh * (800 / 1000) * 0.1);
    assert.equal(percent.profit, profit);
    assert.equal(percent.management, money(0.1 * 200 + 0.05 * 800));
    assert.notEqual(percent.management, money(0.1 * (10 * 50) + 0.05 * 800));
  });

  it("does not treat SU/DB hours as Field management", () => {
    const priced = computeTotals(
      {
        ...quiet,
        laborBasis: "hours",
        hourRates: rates({ field: 90 }),
        fieldMethod: "hour",
        managementRates: { inhouse: 0, field: 90 },
        sections: [section({ fieldHours: 0 })],
      },
      [line({ section: "Material", qty: 1, unitCost: 20, suDbHours: 8 })],
      [],
    );
    assert.equal(priced.profit, 8 * 90);
    assert.equal(priced.management, 0);
  });
});

describe("management snapshots", () => {
  it("is migration 0203, leaves the reserved numbers unused, and does not rewrite rows", () => {
    const names = readdirSync(join(root, "migrations")).filter((name) => name.endsWith(".sql"));
    assert.equal(names.includes("0203_management_markups.sql"), true);
    assert.equal(names.filter((name) => name.startsWith("0156")).length, 0);
    assert.equal(names.filter((name) => name.startsWith("0178")).length, 0);
    assert.equal(names.filter((name) => name.startsWith("0187")).length, 0);
    const sql = readFileSync(join(root, "migrations/0203_management_markups.sql"), "utf8");
    const code = sql.replace(/--.*$/gm, "");
    assert.match(sql, /inhouse_mgmt/);
    assert.match(sql, /field_mgmt/);
    assert.doesNotMatch(code, /update\s+projects/i);
    assert.doesNotMatch(code, /update\s+estimate_sections/i);
    assert.doesNotMatch(code, /disable\s+trigger/i);
    assert.doesNotMatch(`${sql}\n${readFileSync(join(root, "src/components/profit-basis-fields.tsx"), "utf8")}`, /BOSS/);
  });

  it("keeps a published proposal on A and prices the next draft from B", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    const names = readdirSync(join(root, "migrations")).filter((name) => name.endsWith(".sql")).sort();
    const q = async <T>(text: string, params: unknown[] = []) => (await db.query<T>(text, params)).rows;
    try {
      for (const name of names) await db.exec(readFileSync(join(root, "migrations", name), "utf8"));
      await db.exec(readFileSync(join(root, "migrations/0203_management_markups.sql"), "utf8"));
      const inhouse = (
        await db.query<{ id: number }>(
          `insert into tab_items (user_id, section, code, name, description, uom, unit_cost)
           values ($1, 'Labor', 'L-IN', 'Inhouse management', 'Inhouse management', 'hr', 40) returning id`,
          [shop],
        )
      ).rows[0];
      const field = (
        await db.query<{ id: number }>(
          `insert into tab_items (user_id, section, code, name, description, uom, unit_cost)
           values ($1, 'Labor', 'L-FM', 'Field management', 'Field management', 'hr', 80) returning id`,
          [shop],
        )
      ).rows[0];
      assert.ok(inhouse && field);
      await db.query(
        `insert into hour_labor_links (shop_id, hour_code, tab_item_id) values ($1, 'inhouse_mgmt', $2), ($1, 'field_mgmt', $3)`,
        [shop, inhouse.id, field.id],
      );
      const project = (
        await db.query<{ id: number }>(
          `insert into projects (
             user_id, year, seq, number, name, client, description, status,
             overhead_pct, profit_pct, tax_pct, tax_exempt, labor_basis,
             labor_profit_pct, material_profit_pct, inhouse_method, inhouse_pct, field_method, field_pct
           ) values (
             $1, 2026, 1, 'E-MGMT-1', 'Panel skid', 'Sample Co', 'Scope', 'estimate',
             0, 0, 0, true, 'hours', 0.15, 0.10, 'both', 0.10, 'hour', 0
           ) returning id`,
          [shop],
        )
      ).rows[0];
      assert.ok(project);
      const projectId = Number(project.id);
      const gear = (
        await db.query<{ id: number }>(
          `insert into estimate_sections (user_id, project_id, name, sort_order, is_default, field_hours)
           values ($1, $2, 'Gear', 0, true, 4) returning id`,
          [shop, projectId],
        )
      ).rows[0];
      assert.ok(gear);
      await db.query(
        `insert into line_items (user_id, project_id, section, description, qty, unit, unit_cost, eng_hours, estimate_section_id)
         values ($1, $2, 'Material', 'Gear', 1, 'ea', 1000, 10, $3)`,
        [shop, projectId, gear.id],
      );

      const liveA = await readShopHourPricing(q, shop, { projectId, bidState: "draft" });
      assert.equal(liveA.management.inhouse, 40);
      assert.equal(liveA.management.field, 80);
      const opened = jobAt({
        hourRates: rates({ eng: 50 }),
        managementRates: liveA.management,
        inhouseMethod: "both",
        inhousePct: 0.1,
        fieldMethod: "hour",
        sections: [section({ id: Number(gear.id), fieldHours: 4 })],
        items: [line({ section: "Material", qty: 1, unitCost: 1000, engHours: 10, estimateSectionId: Number(gear.id) })],
        laborProfitPct: 0.15,
        materialProfitPct: 0.1,
      });
      const snapA = parseRevisionSnapshot(JSON.stringify(revisionSnapshotOf(opened)));
      assert.ok(snapA?.management);
      assert.equal(snapA.management.inhouse.method, "both");
      assert.equal(snapA.management.inhouse.pct, 0.1);
      assert.equal(snapA.management.inhouse.rate, 40);
      assert.equal(snapA.management.field.rate, 80);
      assert.equal(snapA.sections[0]?.fieldHours, 4);
      assert.equal(snapshotBaselineDrift(snapA, opened.totals.baseline), null);
      await holdEstimateHourRates(q, projectId, rates({ eng: 50 }), "replace", liveA.management);
      await db.query(`update projects set bid_state = 'published' where id = $1`, [projectId]);

      await db.query(`update tab_items set unit_cost = 90 where id = $1`, [field.id]);
      await db.query(`update tab_items set unit_cost = 15 where id = $1`, [inhouse.id]);
      const published = await readShopHourPricing(q, shop, { projectId, bidState: "published" });
      assert.equal(published.management.field, 80);
      assert.equal(published.management.inhouse, 40);

      const liveAtB = jobAt({
        hourRates: rates({ eng: 50 }),
        managementRates: { inhouse: 15, field: 90 },
        inhouseMethod: "labor",
        inhousePct: 0.25,
        fieldMethod: "material",
        fieldPct: 0.2,
        sections: [section({ id: Number(gear.id), fieldHours: 9, inhouseHours: 3 })],
        items: [line({ section: "Material", qty: 1, unitCost: 1000, engHours: 10, estimateSectionId: Number(gear.id) })],
        laborProfitPct: 0.4,
        materialProfitPct: 0.4,
      });
      const printed = proposalFromSnapshot(liveAtB, snapA);
      assert.equal(printed.managementRates?.field, 80);
      assert.equal(printed.inhouseMethod, "both");
      assert.equal(printed.inhousePct, 0.1);
      assert.equal(printed.fieldMethod, "hour");
      assert.equal(printed.sections?.[0]?.fieldHours, 4);
      assert.equal(printed.laborProfitPct, 0.15);
      assert.equal(printed.totals.management, opened.totals.management);
      assert.equal(printed.totals.profit, opened.totals.profit);
      assert.equal(printed.totals.baseline, opened.totals.baseline);

      await db.query(`update projects set bid_state = 'draft' where id = $1`, [projectId]);
      await releaseEstimateHourRates(q, projectId);
      await db.query(
        `update projects set inhouse_method = 'labor', inhouse_pct = 0.25, field_method = 'material', field_pct = 0.2 where id = $1`,
        [projectId],
      );
      const draftB = await readShopHourPricing(q, shop, { projectId, bidState: "draft" });
      assert.equal(draftB.management.inhouse, 15);
      assert.equal(draftB.management.field, 90);
      const settings = (
        await db.query<{ inhouse_method: string; inhouse_pct: number; field_method: string }>(
          `select inhouse_method, inhouse_pct, field_method from projects where id = $1`,
          [projectId],
        )
      ).rows[0];
      assert.equal(settings?.inhouse_method, "labor");
      assert.equal(Number(settings?.inhouse_pct), 0.25);
      const stillA = proposalFromSnapshot(liveAtB, snapA);
      assert.equal(stillA.totals.baseline, opened.totals.baseline);
    } finally {
      await db.close();
    }
  });

  it("prices an older snapshot with no management fields at $0", () => {
    const older = parseRevisionSnapshot({
      items: [
        {
          section: "Material",
          partNumber: "",
          description: "Gear",
          qty: 1,
          unit: "ea",
          unitCost: 100,
          partListId: null,
          estimateSectionId: 1,
          estimateSectionName: "Gear",
        },
      ],
      sections: [{ id: 1, name: "Gear", description: "", sortOrder: 0 }],
      overheadPct: 0,
      profitPct: 0,
      taxPct: 0,
      taxExempt: true,
      businessPct: 0,
      businessTabs: [],
      printShowParts: true,
      printShowNotes: true,
      printShowSigs: true,
      printValidDays: 30,
      termsId: null,
    });
    assert.ok(older);
    assert.equal(older.management, undefined);
    const live = jobAt({
      inhouseMethod: "both",
      inhousePct: 0.5,
      fieldMethod: "hour",
      managementRates: { inhouse: 200, field: 200 },
      sections: [section({ inhouseHours: 10, fieldHours: 10 })],
      items: [line({ section: "Material", qty: 1, unitCost: 100 })],
    });
    const view = proposalFromSnapshot(live, older);
    assert.equal(view.inhousePct, 0);
    assert.equal(view.fieldPct, 0);
    assert.equal(view.managementRates?.inhouse, 0);
    assert.equal(view.managementRates?.field, 0);
    assert.equal(view.sections?.[0]?.inhouseHours, 0);
    assert.equal(view.sections?.[0]?.fieldHours, 0);
    assert.equal(view.totals.management ?? 0, 0);
    assert.equal(view.totals.baseline, 100);
  });

  it("copies an accepted estimate as a draft priced from the live links", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    const names = readdirSync(join(root, "migrations")).filter((name) => name.endsWith(".sql")).sort();
    const q = async <T>(text: string, params: unknown[] = []) => (await db.query<T>(text, params)).rows;
    try {
      for (const name of names) await db.exec(readFileSync(join(root, "migrations", name), "utf8"));
      const field = (
        await db.query<{ id: number }>(
          `insert into tab_items (user_id, section, code, name, description, uom, unit_cost)
           values ($1, 'Labor', 'L-FM', 'Field management', 'Field management', 'hr', 80) returning id`,
          [shop],
        )
      ).rows[0];
      assert.ok(field);
      await db.query(
        `insert into hour_labor_links (shop_id, hour_code, tab_item_id) values ($1, 'field_mgmt', $2)`,
        [shop, field.id],
      );
      const accepted = (
        await db.query<{ id: number }>(
          `insert into projects (
             user_id, year, seq, number, name, client, description, status,
             overhead_pct, profit_pct, tax_pct, tax_exempt, field_method, field_pct
           ) values (
             $1, 2026, 2, 'E-MGMT-2', 'Panel skid', 'Sample Co', 'Scope', 'estimate',
             0, 0, 0, true, 'hour', 0
           ) returning id`,
          [shop],
        )
      ).rows[0];
      assert.ok(accepted);
      const acceptedId = Number(accepted.id);
      await db.query(
        `insert into estimate_sections (user_id, project_id, name, sort_order, is_default, field_hours)
         values ($1, $2, 'Gear', 0, true, 4)`,
        [shop, acceptedId],
      );
      await holdEstimateHourRates(q, acceptedId, rates(), "replace", { inhouse: 0, field: 80 });
      await db.query(`update projects set bid_state = 'accepted' where id = $1`, [acceptedId]);
      await db.query(`update tab_items set unit_cost = 130 where id = $1`, [field.id]);
      const before = (
        await db.query<{ bid_state: string; field_method: string; name: string }>(
          `select bid_state, field_method, name from projects where id = $1`,
          [acceptedId],
        )
      ).rows[0];
      const copied = await copyAcceptedEstimate(q, {
        sourceId: acceptedId,
        year: 2026,
        seq: 3,
        number: "E-MGMT-3",
        actorUserId: "ada",
      });
      assert.ok(copied);
      const after = (
        await db.query<{ bid_state: string; field_method: string; name: string }>(
          `select bid_state, field_method, name from projects where id = $1`,
          [acceptedId],
        )
      ).rows[0];
      assert.deepEqual(after, before);
      const copyRow = (
        await db.query<{ status: string; bid_state: string | null; field_method: string; field_hours: number }>(
          `select p.status, p.bid_state, p.field_method, s.field_hours
             from projects p
             join estimate_sections s on s.project_id = p.id
            where p.id = $1`,
          [copied.id],
        )
      ).rows[0];
      assert.equal(copyRow?.status, "estimate");
      assert.equal(copyRow?.bid_state ?? "draft", "draft");
      assert.equal(copyRow?.field_method, "hour");
      assert.equal(Number(copyRow?.field_hours), 4);
      const heldCopy = await q<{ n: number }>(
        `select count(*)::int as n from estimate_hour_rates where project_id = $1`,
        [copied.id],
      );
      assert.equal(Number(heldCopy[0]?.n), 0);
      const copyRates = await readShopHourPricing(q, shop, { projectId: copied.id, bidState: "draft" });
      assert.equal(copyRates.management.field, 130);
      const acceptedRates = await readShopHourPricing(q, shop, { projectId: acceptedId, bidState: "accepted" });
      assert.equal(acceptedRates.management.field, 80);
      await assert.rejects(
        db.query(`update projects set name = 'Renamed' where id = $1`, [acceptedId]),
        /This estimate was accepted/,
      );
    } finally {
      await db.close();
    }
  });
});

function jobAt(partial: Partial<Job> & Pick<Job, "items">): Job {
  const job: Job = {
    id: 1,
    isTest: true,
    year: 2026,
    seq: 1,
    number: "E-MGMT-1",
    name: "Panel skid",
    client: "Sample Co",
    description: "Scope",
    overheadPct: 0,
    profitPct: 0,
    taxPct: 0,
    taxExempt: true,
    businessPct: 0,
    businessTabs: [],
    laborBasis: "hours",
    printShowParts: true,
    printShowNotes: true,
    printShowSigs: true,
    printValidDays: 30,
    termsId: null,
    printLogoId: null,
    createdAt: "2026-04-01T12:00:00.000Z",
    status: "estimate",
    jobStart: null,
    jobFinish: null,
    pmOwner: "",
    pmNotes: "",
    changes: [],
    schedule: [],
    attachments: [],
    totals: {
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
    },
    ...partial,
  };
  job.totals = computeTotals(job, job.items, []);
  return job;
}
