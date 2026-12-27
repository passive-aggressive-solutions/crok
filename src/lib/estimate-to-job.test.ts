/**
 * Accept a current estimate into a job and check the job functions that read that copy.
 * Synthetic shop only: no customer, no person, no live job number.
 */
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { acceptInside, type AcceptJob } from "./accept-estimate-core.ts";
import type { Query as CoreQuery } from "./accounting-core.ts";
import { saveCostFlags, saveCostRow, loadEstimateCostState } from "./cost-blocks-db.ts";
import { listEstimateSections } from "./estimate-sections-db.ts";
import { defaultCodes } from "./industry-seeds-core.ts";
import { seedJob } from "./industry-seeds-core.ts";
import { readShopHourPricing } from "./hour-rates.ts";
import {
  addOffEstimate,
  approveRequest,
  createRequest,
  listMaterials,
  listRequests,
  type Actor,
} from "./job-materials-core.ts";
import { seedEstimateLines } from "./job-materials-core.ts";
import { sourceEstimateRemoved } from "./job-source-link.ts";
import { money } from "./money.ts";
import { buildReportQuery } from "./report-spec.ts";
import { NO_PRICED_LINES, parseRevisionSnapshot, pricedSnapshotCount, revisionSnapshotOf, snapshotHadNoPricedLines } from "./revision-proposal-core.ts";
import { computeTotals, lineMarkups } from "./totals.ts";
import type { Job, LineItem } from "./types.ts";

const root = join(import.meta.dirname, "..", "..");
const SHOP = "shop-copy";
const OWNER = "owner-copy";
const ESTIMATOR = "estimator-copy";
const RATES = { eng: 90, shop: 55, field: 0, engOt: 0, suDbOt: 0, sb: 0, sbOt: 0, wire: 0 };

const owner: Actor = { userId: OWNER, shopId: SHOP, role: "owner", isOwner: true, isDeveloper: false };
const estimator: Actor = { userId: ESTIMATOR, shopId: SHOP, role: "estimator", isOwner: false, isDeveloper: false };

describe("empty revision and a removed source", () => {
  it("counts a priced line from cost or hours and ignores an empty section", () => {
    assert.equal(pricedSnapshotCount([]), 0);
    assert.equal(pricedSnapshotCount([{ section: "Labor", qty: 0, unitCost: 0 }]), 0);
    assert.equal(pricedSnapshotCount([{ section: "Material", qty: 2, unitCost: 5 }]), 1);
    assert.equal(pricedSnapshotCount([{ section: "Material", qty: 1, unitCost: 0, engHours: 3 }]), 1);
    assert.equal(snapshotHadNoPricedLines(JSON.stringify({ items: [], sections: [{ id: 1, name: "Labor", description: "", sortOrder: 0 }] })), true);
    assert.equal(snapshotHadNoPricedLines("{}"), false);
    assert.match(NO_PRICED_LINES, /no priced lines/);
  });

  it("drops the print link when the source estimate is gone", () => {
    assert.equal(sourceEstimateRemoved({ sourceRef: "E-4100", sourceEstimateId: 8, printTargetId: 8 }), false);
    assert.equal(sourceEstimateRemoved({ sourceRef: "E-4100", sourceEstimateId: null, printTargetId: 8 }), true);
    assert.equal(sourceEstimateRemoved({ sourceRef: "E-4100", sourceEstimateId: 8, printTargetId: null }), true);
    assert.equal(sourceEstimateRemoved({ sourceRef: "E-4100", sourceEstimateId: 8, printTargetId: 9 }), true);
    assert.equal(sourceEstimateRemoved({ sourceRef: "", printTargetId: null }), false);
    const header = readFileSync(join(root, "src/routes/field.index.tsx"), "utf8");
    assert.match(header, /source estimate removed/);
    assert.match(header, /data-testid="job-source-removed"/);
    assert.match(header, /search=\{selected\.sourceRev > 0 \? \{ rev: selected\.sourceRev \} : \{\}\}/);
    assert.ok(header.indexOf("sourceEstimateRemoved") < header.indexOf('to="/print/$ref"'));
    const materials = readFileSync(join(root, "src/components/job-materials.tsx"), "utf8");
    assert.match(materials, /The source revision had no priced lines/);
    assert.match(materials, /No estimate copy on this job/);
    const panel = readFileSync(join(root, "src/components/revisions-panel.tsx"), "utf8");
    assert.match(panel, /NO_PRICED_LINES/);
    assert.match(panel, /data-testid="no-priced-lines"/);
    const publish = readFileSync(join(root, "src/lib/revisions.ts"), "utf8");
    assert.match(publish, /pricedSnapshotCount\(snapBody\.items\) === 0/);
  });
});

describe("accept copies a current estimate onto the job", { concurrency: 1 }, () => {
  let db: import("@electric-sql/pglite").PGlite;
  let q: CoreQuery;

  before(async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    db = new PGlite();
    const dir = join(root, "migrations");
    for (const name of readdirSync(dir).filter((file) => file.endsWith(".sql")).sort()) {
      await db.exec(readFileSync(join(dir, name), "utf8"));
    }
    q = async <T>(text: string, params: unknown[] = []) => (await db.query<T>(text, params)).rows;
  });

  after(async () => {
    await db.close();
  });

  it("copies priced lines, totals, snapshot, cost codes, material, a purchase, the report, and the header", async () => {
    await q(
      `insert into employees (shop_id, user_id, name, role) values ($1, $2, 'Owner', 'owner'), ($1, $3, 'Estimator', 'estimator')`,
      [SHOP, OWNER, ESTIMATOR],
    );
    await q(
      `insert into estimating_rates (shop_id, label, kind, value, effective_date, sort_order)
       values ($1, 'EN', 'rate', 90, '2026-01-01', 0), ($1, 'SH', 'rate', 55, '2026-01-01', 1)`,
      [SHOP],
    );
    const breaker = (await q<{ id: number }>(
      `insert into parts (user_id, part_number, description, section, unit, unit_cost) values ($1, 'BRK-20', 'Breaker', 'Material', 'ea', 12) returning id`,
      [SHOP],
    ))[0]!.id;
    await q(
      `insert into parts (user_id, part_number, description, section, unit, unit_cost) values ($1, 'WIRE-12', 'Wire', 'Material', 'ft', 1.25)`,
      [SHOP],
    );
    const panel = (await q<{ id: number }>(
      `insert into parts (user_id, part_number, description, section, unit, unit_cost, is_assembly) values ($1, 'PANEL-1', 'Panel', 'Material', 'ea', 80, true) returning id`,
      [SHOP],
    ))[0]!.id;
    await q(
      `insert into assembly_members (user_id, assembly_id, component_id, qty) values ($1, $2, $3, 2)`,
      [SHOP, panel, breaker],
    );
    const tape = (await q<{ id: number }>(
      `insert into parts (user_id, part_number, description, section, unit, unit_cost) values ($1, 'TAPE-1', 'Tape', 'Material', 'ea', 3.5) returning id`,
      [SHOP],
    ))[0]!.id;

    const estimateId = (await q<{ id: number }>(
      `insert into projects (user_id, year, seq, number, name, client, description, status, bid_state,
          overhead_pct, profit_pct, tax_pct, tax_exempt, labor_basis, labor_profit_pct, material_profit_pct, misc_pct)
       values ($1, 2026, 410, 'E-4100', 'Panel room', 'Sample client', 'Gear and wire', 'estimate', 'draft',
          0.1, 0.1, 0.0825, false, 'hours', 0.2, 0.15, 0.05)
       returning id`,
      [SHOP],
    ))[0]!.id;
    const gearId = await section(estimateId, "Gear", 0, "Gear for this room");
    const wireId = await section(estimateId, "Wire", 1, "Home runs");
    const laborId = await section(estimateId, "Labor", 2, "");
    const lines: LineItem[] = [
      line(estimateId, 1, "Material", "BRK-20", "Breaker", 10, "ea", 12, gearId, "Gear", true, { engHours: 2 }),
      line(estimateId, 2, "Material", "PANEL-1", "Panel", 1, "ea", 80, gearId, "Gear", false, {}),
      line(estimateId, 3, "Material", "WIRE-12", "Wire", 50, "ft", 1.25, wireId, "Wire", true, {}),
      line(estimateId, 4, "Labor", "", "Install", 6, "hr", 70, laborId, "Labor", false, { shopHours: 4 }),
    ];
    for (const item of lines) {
      await q(
        `insert into line_items (
           user_id, project_id, section, part_number, description, qty, unit, unit_cost, sort_order,
           estimate_section_id, misc_applies, eng_hours, shop_hours
         ) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
        [
          SHOP, estimateId, item.section, item.partNumber, item.description, item.qty, item.unit, item.unitCost,
          item.sortOrder, item.estimateSectionId, item.miscApplies === true, item.engHours ?? 0, item.shopHours ?? 0,
        ],
      );
    }
    await saveCostFlags(q, estimateId, "project", true, true);
    await saveCostRow(q, estimateId, "project", {
      rowKind: "fixed", description: "Permit", hourCode: null, tabItemId: null, hours: 0, category: "material", amount: 250, multiplier: 1, bmPct: 0,
    });
    await saveCostFlags(q, estimateId, "field", true, true);
    await saveCostRow(q, estimateId, "field", {
      rowKind: "fixed", description: "Travel", hourCode: null, tabItemId: null, hours: 0, category: "labor", amount: 80, multiplier: 1, bmPct: 0,
    });

    const pricing = await readShopHourPricing(q, SHOP, { projectId: estimateId, bidState: "draft" });
    const costState = await loadEstimateCostState(q, {
      projectId: estimateId, shopId: SHOP, status: "estimate", bidState: "draft",
      hourRates: pricing.rates, management: pricing.management,
    });
    const sections = [
      { id: gearId, projectId: estimateId, name: "Gear", sortOrder: 0, isDefault: false, description: "Gear for this room", inhouseHours: 0, fieldHours: 0, businessPct: 0, businessMaterial: false, businessLabor: false, businessRest: false },
      { id: wireId, projectId: estimateId, name: "Wire", sortOrder: 1, isDefault: false, description: "Home runs", inhouseHours: 0, fieldHours: 0, businessPct: 0, businessMaterial: false, businessLabor: false, businessRest: false },
      { id: laborId, projectId: estimateId, name: "Labor", sortOrder: 2, isDefault: false, description: "", inhouseHours: 0, fieldHours: 0, businessPct: 0, businessMaterial: false, businessLabor: false, businessRest: false },
    ];
    const project = {
      overheadPct: 0.1,
      profitPct: 0.1,
      taxPct: 0.0825,
      taxExempt: false,
      businessPct: 0,
      businessTabs: [] as string[],
      laborBasis: "hours" as const,
      laborProfitPct: 0.2,
      materialProfitPct: 0.15,
      miscPct: 0.05,
      hourRates: pricing.rates,
      hourAdjustments: pricing.adjustments,
      managementRates: pricing.management,
      inhouseMethod: "hour" as const,
      inhousePct: 0,
      fieldMethod: "hour" as const,
      fieldPct: 0,
      costBlocks: costState.blocks,
      sections,
      businessMode: "rate" as const,
      businessAmount: 0,
      businessFromSections: false,
      overheadMode: "rate" as const,
      profitMode: "rate" as const,
    };
    const expected = computeTotals(project, lines, []);
    assert.ok((expected.misc ?? 0) > 0, "MISC is on");
    assert.ok((expected.projectCosts ?? 0) > 0 && (expected.fieldCosts ?? 0) > 0, "both cost blocks are on");
    assert.equal(expected.projectCostsSpread, true);
    assert.equal(expected.fieldCostsSpread, true);
    const spread = (expected.costSpreadBySection ?? []).reduce((sum, row) => sum + row.amount, 0);
    assert.equal(money((expected.projectCosts ?? 0) + (expected.fieldCosts ?? 0)), 330);
    assert.equal(money(spread), 330);
    const withoutBlocks = computeTotals({ ...project, costBlocks: undefined }, lines, []);
    const withoutMisc = computeTotals(
      { ...project, miscPct: 0 },
      lines.map((item) => ({ ...item, miscApplies: false })),
      [],
    );
    assert.notEqual(expected.baseline, withoutBlocks.baseline);
    assert.notEqual(expected.baseline, withoutMisc.baseline);
    assert.ok(expected.baseline > withoutBlocks.baseline);
    assert.ok(expected.baseline - withoutBlocks.baseline < 330 * 1.2);

    const snap = revisionSnapshotOf({
      ...project,
      id: estimateId,
      number: "E-4100",
      name: "Panel room",
      client: "Sample client",
      status: "estimate",
      items: lines,
      sections,
      printShowParts: true,
      printShowNotes: true,
      printShowSigs: true,
      printValidDays: 30,
      termsId: null,
    } as Job);
    assert.equal(snap.sections.length, 3);
    assert.equal(pricedSnapshotCount(snap.items), 4);
    const revId = (await q<{ id: number }>(
      `insert into estimate_revisions (user_id, project_id, rev, status, notes, baseline, snapshot, published_by)
       values ($1, $2, 1, 'published', 'Bid', $3, $4, $5) returning id`,
      [SHOP, estimateId, expected.baseline, JSON.stringify(snap), OWNER],
    ))[0]!.id;
    await q(`update projects set bid_state = 'published' where id = $1`, [estimateId]);

    await db.exec("begin");
    let accepted: { jobNumber: string; rev: number };
    try {
      accepted = await acceptInside(q, {
        projectId: estimateId,
        shopId: SHOP,
        userId: SHOP,
        actorUserId: OWNER,
        revisionId: revId,
        industry: "Electrical",
        allocate: async () => ({ seq: 410, number: "000410-2026" }),
        openJob: (job) => openLikeTheDesk(job),
      });
      await db.exec("commit");
    } catch (err) {
      await db.exec("rollback");
      throw err;
    }
    assert.equal(accepted.jobNumber, "000410-2026");
    assert.equal(accepted.rev, 1);

    const jobId = (await q<{ id: number }>(`select id from projects where source_estimate_id = $1`, [estimateId]))[0]!.id;
    const field = (await q<{ id: number; snapshot: string; source_ref: string; source_rev: number; source_project_id: number }>(
      `select id, snapshot, source_ref, source_rev, source_project_id from field_jobs where number = '000410-2026'`,
    ))[0]!;
    const stored = JSON.parse(field.snapshot) as { items: { description: string; estimateSectionName?: string; miscApplies?: boolean; engHours?: number; shopHours?: number }[]; sections: { name: string }[] };
    assert.deepEqual(stored.sections.map((section) => section.name), ["Gear", "Wire", "Labor"]);
    assert.equal(stored.items.length, 4);
    assert.equal(stored.items[0]?.engHours, 2);
    assert.equal(stored.items[0]?.miscApplies, true);
    assert.equal(stored.items[3]?.shopHours, 4);

    const copied = await q<{
      section: string; part_number: string; description: string; qty: number; unit_cost: number;
      misc_applies: boolean; eng_hours: number; shop_hours: number; section_name: string | null;
    }>(
      `select li.section, li.part_number, li.description, li.qty, li.unit_cost, li.misc_applies, li.eng_hours, li.shop_hours, s.name as section_name
         from line_items li
         left join estimate_sections s on s.id = li.estimate_section_id
        where li.project_id = $1
        order by li.sort_order, li.id`,
      [jobId],
    );
    assert.equal(copied.length, 4);
    const jobLines: LineItem[] = copied.map((row, index) => ({
      ...lines[index]!,
      projectId: jobId,
      section: row.section,
      partNumber: row.part_number,
      description: row.description,
      qty: Number(row.qty),
      unitCost: Number(row.unit_cost),
      miscApplies: row.misc_applies === true,
      engHours: Number(row.eng_hours),
      shopHours: Number(row.shop_hours),
      estimateSectionName: row.section_name,
    }));
    for (let i = 0; i < lines.length; i += 1) {
      const source = lines[i]!;
      const copy = jobLines[i]!;
      assert.equal(copy.qty, source.qty, source.description);
      assert.equal(copy.unitCost, source.unitCost, source.description);
      assert.equal(copy.estimateSectionName, source.estimateSectionName, source.description);
      assert.equal(copy.miscApplies, source.miscApplies === true, source.description);
      const sourceMark = lineMarkups({ ...project, hourRates: pricing.rates }, source);
      const copyMark = lineMarkups({ ...project, hourRates: pricing.rates }, copy);
      assert.equal(copyMark.mu, sourceMark.mu, `${source.description} MU`);
      assert.equal(copyMark.misc, sourceMark.misc, `${source.description} MISC`);
    }

    const estimateLines = await q<{ section: string; qty: number; unit_cost: number; description: string }>(
      `select section, qty, unit_cost, description from job_estimate_lines where field_job_id = $1 order by line_no`,
      [field.id],
    );
    assert.deepEqual(
      estimateLines.map((row) => [row.section, row.description, Number(row.qty), Number(row.unit_cost)]),
      [
        ["Gear", "Breaker", 10, 12],
        ["Gear", "Panel", 1, 80],
        ["Wire", "Wire", 50, 1.25],
        ["Labor", "Install", 6, 70],
      ],
    );

    const jobPricing = await readShopHourPricing(q, SHOP, { projectId: jobId, bidState: "draft" });
    const jobCosts = await loadEstimateCostState(q, {
      projectId: jobId, shopId: SHOP, status: "won", bidState: "draft",
      hourRates: jobPricing.rates, management: jobPricing.management,
    });
    const jobSections = await q<{ id: number; name: string }>(
      `select id, name from estimate_sections where project_id = $1 order by sort_order, id`,
      [jobId],
    );
    const jobProjectRow = (await q<{
      overhead_pct: number; profit_pct: number; tax_pct: number; tax_exempt: boolean;
      labor_basis: string; labor_profit_pct: number; material_profit_pct: number; misc_pct: number;
    }>(
      `select overhead_pct, profit_pct, tax_pct, tax_exempt, labor_basis, labor_profit_pct, material_profit_pct, misc_pct
         from projects where id = $1`,
      [jobId],
    ))[0]!;
    const jobTotals = computeTotals({
      ...project,
      overheadPct: Number(jobProjectRow.overhead_pct),
      profitPct: Number(jobProjectRow.profit_pct),
      taxPct: Number(jobProjectRow.tax_pct),
      taxExempt: jobProjectRow.tax_exempt === true,
      laborBasis: jobProjectRow.labor_basis === "hours" ? "hours" : "percent",
      laborProfitPct: Number(jobProjectRow.labor_profit_pct),
      materialProfitPct: Number(jobProjectRow.material_profit_pct),
      miscPct: Number(jobProjectRow.misc_pct),
      hourRates: jobPricing.rates,
      hourAdjustments: jobPricing.adjustments,
      managementRates: jobPricing.management,
      costBlocks: jobCosts.blocks,
      sections: jobSections.map((section, index) => ({ ...sections[index]!, id: Number(section.id), name: section.name })),
    }, jobLines, []);
    assert.equal(jobTotals.baseline, expected.baseline);
    assert.equal(jobTotals.misc, expected.misc);
    assert.equal(jobTotals.projectCosts, expected.projectCosts);
    assert.equal(jobTotals.fieldCosts, expected.fieldCosts);
    const jobSpread = (jobTotals.costSpreadBySection ?? []).reduce((sum, row) => sum + row.amount, 0);
    assert.equal(money(jobSpread), money((jobTotals.projectCosts ?? 0) + (jobTotals.fieldCosts ?? 0)));
    assert.equal(money(jobTotals.baseline), money(expected.baseline));

    const codes = await q<{ code: string }>(
      `select code from job_cost_codes where field_job_id = $1 and not coalesce(is_default, false) order by sort_order, code`,
      [field.id],
    );
    assert.deepEqual(codes.map((row) => row.code), defaultCodes("Electrical").map((row) => row.code));

    const mats = await listMaterials(q, owner, field.id);
    const breakerMat = mats.find((row) => row.partNumber === "BRK-20" && row.qty === 10);
    assert.ok(breakerMat, "the catalog breaker was copied onto the job");
    const codeId = breakerMat.costCodeId;
    const added = await addOffEstimate(q, estimator, field.id, {
      partId: tape, description: "Tape", qty: 4, costCodeId: codeId,
    });
    assert.equal(added.ids.length, 1);
    const hand = await addOffEstimate(q, estimator, field.id, {
      description: "Shop stock", qty: 3, unit: "ea", unitCost: 4, costCodeId: codeId,
    });
    assert.equal(hand.ids.length, 1);
    const afterAdd = await listMaterials(q, owner, field.id);
    assert.ok(afterAdd.some((row) => row.partNumber === "TAPE-1" && row.qty === 4));
    assert.ok(afterAdd.some((row) => row.description === "Shop stock" && row.qty === 3 && row.partId == null));

    const requestId = await createRequest(q, estimator, field.id, [breakerMat.id], "Breaker only");
    await approveRequest(q, owner, requestId);
    const requests = await listRequests(q, owner, "history", field.id);
    const approved = requests.find((row) => row.id === requestId);
    assert.equal(approved?.status, "approved");
    assert.equal(approved?.total, money(10 * 12));

    const report = buildReportQuery({
      dataset: "job_cost",
      columns: ["job_number", "est_material", "est_labor_cost", "est_cost"],
      filters: [{ column: "job_number", op: "eq", value: "000410-2026" }],
    }, { userIds: [SHOP] });
    const reportRow = (await q<Record<string, number | string>>(report.text, report.params))[0];
    assert.ok(reportRow, "job cost report lists the job");
    const materialExtended = money(10 * 12 + 1 * 80 + 50 * 1.25);
    const laborExtended = money(6 * 70);
    assert.equal(Number(reportRow.est_material), materialExtended);
    assert.equal(Number(reportRow.est_labor_cost), laborExtended);
    assert.equal(Number(reportRow.est_cost), money(materialExtended + laborExtended));
    assert.equal(approved?.total, money(10 * 12));
    assert.ok(Number(reportRow.est_material) > approved!.total);

    const link = (await q<{ source_estimate_id: number | null }>(
      `select source_estimate_id from projects where id = $1`,
      [jobId],
    ))[0]!;
    const print = (await q<{ id: number }>(`select id from projects where number = 'E-4100'`))[0]!;
    assert.equal(sourceEstimateRemoved({
      sourceRef: field.source_ref,
      sourceEstimateId: link.source_estimate_id == null ? null : Number(link.source_estimate_id),
      printTargetId: Number(print.id),
    }), false);
    assert.equal(field.source_ref, "E-4100");
    assert.equal(Number(field.source_rev), 1);
    await q(`update projects set source_estimate_id = null where id = $1`, [jobId]);
    assert.equal(sourceEstimateRemoved({
      sourceRef: "E-4100",
      sourceEstimateId: null,
      printTargetId: Number(print.id),
    }), true);
    assert.equal(snapshotHadNoPricedLines(field.snapshot), false);
  });

  it("accepts an unpublished draft with the same sections and totals as publish", async () => {
    const shop = "shop-sections";
    await q(
      `insert into estimating_rates (shop_id, label, kind, value, effective_date, sort_order)
       values ($1, 'EN', 'rate', 90, '2026-01-01', 0), ($1, 'SH', 'rate', 55, '2026-01-01', 1)`,
      [shop],
    );

    async function plant(number: string, seq: number): Promise<number> {
      const estimateId = (await q<{ id: number }>(
        `insert into projects (
           user_id, year, seq, number, name, client, description, status, bid_state,
           overhead_pct, profit_pct, tax_pct, tax_exempt, labor_basis, labor_profit_pct, material_profit_pct, misc_pct,
           business_pct, business_tabs, print_show_parts, print_show_notes, print_show_sigs, print_valid_days
         ) values (
           $1, 2026, $2, $3, 'Panel room', 'Sample client', 'Two sections', 'estimate', 'draft',
           0.1, 0.1, 0.0825, false, 'hours', 0.2, 0.15, 0.05,
           0, '[]', true, true, true, 30
         ) returning id`,
        [shop, seq, number],
      ))[0]!.id;
      const gearId = (await q<{ id: number }>(
        `insert into estimate_sections (user_id, project_id, name, sort_order, is_default, description, inhouse_hours, field_hours)
         values ($1, $2, 'Gear room', 0, false, 'Panels in this room', 2, 0.5) returning id`,
        [shop, estimateId],
      ))[0]!.id;
      const homeId = (await q<{ id: number }>(
        `insert into estimate_sections (user_id, project_id, name, sort_order, is_default, description, inhouse_hours, field_hours)
         values ($1, $2, 'Home runs', 1, false, 'Devices and raceway', 1, 3) returning id`,
        [shop, estimateId],
      ))[0]!.id;
      await q(
        `insert into line_items (
           user_id, project_id, section, part_number, description, qty, unit, unit_cost, sort_order,
           estimate_section_id, misc_applies, misc_base, eng_hours, shop_hours
         ) values
           ($1, $2, 'Material', 'LUG-1', 'Copper lug', 2, 'ea', 40, 1, $3, true, 25, 1.5, 0),
           ($1, $2, 'Labor', '', 'Pull wire', 4, 'hr', 70, 2, $4, false, null, 0, 3)`,
        [shop, estimateId, gearId, homeId],
      );
      await saveCostFlags(q, estimateId, "project", true, true);
      await saveCostRow(q, estimateId, "project", {
        rowKind: "fixed", description: "Permit", hourCode: null, tabItemId: null, hours: 0, category: "material", amount: 250, multiplier: 1, bmPct: 0,
      });
      await saveCostFlags(q, estimateId, "field", true, true);
      await saveCostRow(q, estimateId, "field", {
        rowKind: "fixed", description: "Travel", hourCode: null, tabItemId: null, hours: 0, category: "labor", amount: 80, multiplier: 1, bmPct: 0,
      });
      return estimateId;
    }

    async function publishedSnap(estimateId: number) {
      const sections = await listEstimateSections({ query: q }, estimateId);
      const nameOf = new Map(sections.map((section) => [section.id, section.name]));
      const rows = await q<{
        section: string;
        part_number: string;
        description: string;
        qty: number;
        unit: string;
        unit_cost: number;
        sort_order: number;
        estimate_section_id: number | null;
        misc_applies: boolean | null;
        misc_base: number | null;
        eng_hours: number | null;
        eng_ot_hours: number | null;
        shop_hours: number | null;
        su_db_hours: number | null;
        su_db_ot_hours: number | null;
        sb_hours: number | null;
        sb_ot_hours: number | null;
        shop_wire_hours: number | null;
      }>(
        `select section, part_number, description, qty, unit, unit_cost, sort_order, estimate_section_id,
                misc_applies, misc_base, eng_hours, eng_ot_hours, shop_hours, su_db_hours, su_db_ot_hours,
                sb_hours, sb_ot_hours, shop_wire_hours
           from line_items where project_id = $1 order by sort_order, id`,
        [estimateId],
      );
      const items: LineItem[] = rows.map((row, index) => {
        const sectionId = row.estimate_section_id == null ? null : Number(row.estimate_section_id);
        return {
          id: index + 1,
          projectId: estimateId,
          section: row.section ?? "",
          partNumber: row.part_number ?? "",
          description: row.description ?? "",
          qty: Number(row.qty) || 0,
          unit: row.unit || "ea",
          unitCost: Number(row.unit_cost) || 0,
          sortOrder: Number(row.sort_order) || 0,
          partListId: null,
          estimateSectionId: sectionId,
          estimateSectionName: sectionId == null ? null : (nameOf.get(sectionId) ?? null),
          miscApplies: row.misc_applies === true,
          miscBase: row.misc_base == null || !Number.isFinite(Number(row.misc_base)) ? null : Number(row.misc_base),
          engHours: Number(row.eng_hours) || 0,
          engOtHours: Number(row.eng_ot_hours) || 0,
          shopHours: Number(row.shop_hours) || 0,
          suDbHours: Number(row.su_db_hours) || 0,
          suDbOtHours: Number(row.su_db_ot_hours) || 0,
          sbHours: Number(row.sb_hours) || 0,
          sbOtHours: Number(row.sb_ot_hours) || 0,
          shopWireHours: Number(row.shop_wire_hours) || 0,
        };
      });
      const pricing = await readShopHourPricing(q, shop, { projectId: estimateId, bidState: "draft" });
      const costState = await loadEstimateCostState(q, {
        projectId: estimateId,
        shopId: shop,
        status: "estimate",
        bidState: "draft",
        hourRates: pricing.rates,
        management: pricing.management,
      });
      const source = {
        items,
        sections,
        overheadPct: 0.1,
        profitPct: 0.1,
        taxPct: 0.0825,
        taxExempt: false,
        businessPct: 0,
        businessTabs: [] as string[],
        printShowParts: true,
        printShowNotes: true,
        printShowSigs: true,
        printValidDays: 30,
        termsId: null,
        hourRates: pricing.rates,
        hourAdjustments: pricing.adjustments,
        laborBasis: "hours" as const,
        laborProfitPct: 0.2,
        materialProfitPct: 0.15,
        miscPct: 0.05,
        inhouseMethod: "hour" as const,
        inhousePct: 0,
        fieldMethod: "hour" as const,
        fieldPct: 0,
        managementRates: pricing.management,
        businessFromSections: false,
        businessMode: "rate" as const,
        businessAmount: 0,
        costBlocks: costState.blocks,
        sectionImages: [],
      };
      return {
        snap: revisionSnapshotOf(source),
        baseline: computeTotals(source, items, []).baseline,
        misc: computeTotals(source, items, []).misc,
      };
    }

    const draftId = await plant("E-SEC-1", 901);
    const publishedId = await plant("E-SEC-2", 902);
    const expected = await publishedSnap(draftId);
    const published = await publishedSnap(publishedId);
    assert.deepEqual(expected.snap.sections.map((section) => section.name), ["Gear room", "Home runs"]);
    assert.equal(expected.snap.items[0]?.estimateSectionName, "Gear room");
    assert.equal(expected.snap.items[0]?.miscBase, 25);
    assert.equal(expected.snap.items[0]?.engHours, 1.5);
    assert.equal(expected.snap.items[1]?.estimateSectionName, "Home runs");
    assert.equal(expected.snap.items[1]?.shopHours, 3);
    assert.equal(expected.snap.costBlocks?.project.total, 250);
    assert.equal(expected.snap.costBlocks?.field.total, 80);
    assert.ok((expected.misc ?? 0) > 0, "MISC is on");

    const revId = (await q<{ id: number }>(
      `insert into estimate_revisions (user_id, project_id, rev, status, notes, baseline, snapshot, published_by)
       values ($1, $2, 1, 'published', 'Bid', $3, $4, 'owner-sections') returning id`,
      [shop, publishedId, published.baseline, JSON.stringify(published.snap)],
    ))[0]!.id;
    await q(`update projects set bid_state = 'published' where id = $1`, [publishedId]);

    async function openCopy(job: AcceptJob): Promise<string> {
      const inserted = await q<{ id: number }>(
        `insert into field_jobs (user_id, number, name, client, industry, source_ref, source_rev, snapshot, year, shop_id)
         values ($1, $2, $3, $4, $5, $6, $7, $8, 2026, $1) returning id`,
        [shop, job.jobNumber, job.name, job.client, job.industry, job.estimateNumber, job.rev, JSON.stringify(job.snapshot)],
      );
      await seedEstimateLines(q, Number(inserted[0]!.id), job.jobProjectId, [shop]);
      return job.jobNumber;
    }

    async function accept(projectId: number, revisionId: number | undefined, number: string, seq: number) {
      await db.exec("begin");
      try {
        const result = await acceptInside(q, {
          projectId,
          shopId: shop,
          userId: shop,
          actorUserId: "owner-sections",
          revisionId,
          industry: "Electrical",
          allocate: async () => ({ seq, number }),
          openJob: openCopy,
        });
        await db.exec("commit");
        return result;
      } catch (err) {
        await db.exec("rollback");
        throw err;
      }
    }

    const publishedJob = await accept(publishedId, revId, "000901-2026", 901);
    const draftJob = await accept(draftId, undefined, "000902-2026", 902);
    assert.equal(publishedJob.rev, 1);
    assert.equal(draftJob.rev, 1);

    const storedRaw = (await q<{ snapshot: string }>(
      `select snapshot from estimate_revisions where project_id = $1`,
      [draftId],
    ))[0]!.snapshot;
    const stored = parseRevisionSnapshot(storedRaw);
    assert.ok(stored, "auto-publish stored a revision snapshot");
    assert.deepEqual(stored, parseRevisionSnapshot(JSON.stringify(expected.snap)));
    assert.deepEqual(stored.sections.map((section) => section.name), ["Gear room", "Home runs"]);
    assert.notEqual(stored.items[0]?.estimateSectionName, "Material");
    assert.equal(stored.items[0]?.estimateSectionName, "Gear room");

    async function estimateCopy(number: string) {
      const field = (await q<{ id: number }>(`select id from field_jobs where number = $1`, [number]))[0]!;
      const lines = await q<{ section: string; description: string; qty: number; unit_cost: number }>(
        `select section, description, qty, unit_cost from job_estimate_lines where field_job_id = $1 order by line_no`,
        [field.id],
      );
      return lines.map((row) => [row.section, row.description, Number(row.qty), Number(row.unit_cost)]);
    }

    const publishedCopy = await estimateCopy("000901-2026");
    const draftCopy = await estimateCopy("000902-2026");
    const wantCopy = [
      ["Gear room", "Copper lug", 2, 40],
      ["Home runs", "Pull wire", 4, 70],
    ];
    assert.deepEqual(publishedCopy, wantCopy);
    assert.deepEqual(draftCopy, wantCopy);

    async function jobBaseline(estimateId: number) {
      const jobId = (await q<{ id: number }>(`select id from projects where source_estimate_id = $1`, [estimateId]))[0]!.id;
      const sections = await listEstimateSections({ query: q }, jobId);
      const rows = await q<{
        section: string;
        description: string;
        qty: number;
        unit: string;
        unit_cost: number;
        sort_order: number;
        estimate_section_id: number | null;
        section_name: string | null;
        misc_applies: boolean | null;
        misc_base: number | null;
        eng_hours: number | null;
        shop_hours: number | null;
      }>(
        `select li.section, li.description, li.qty, li.unit, li.unit_cost, li.sort_order, li.estimate_section_id,
                s.name as section_name, li.misc_applies, li.misc_base, li.eng_hours, li.shop_hours
           from line_items li
           left join estimate_sections s on s.id = li.estimate_section_id
          where li.project_id = $1
          order by li.sort_order, li.id`,
        [jobId],
      );
      const items: LineItem[] = rows.map((row, index) => ({
        id: index + 1,
        projectId: jobId,
        section: row.section,
        partNumber: "",
        description: row.description,
        qty: Number(row.qty),
        unit: row.unit || "ea",
        unitCost: Number(row.unit_cost),
        sortOrder: Number(row.sort_order) || 0,
        estimateSectionId: row.estimate_section_id == null ? null : Number(row.estimate_section_id),
        estimateSectionName: row.section_name,
        miscApplies: row.misc_applies === true,
        miscBase: row.misc_base == null ? null : Number(row.misc_base),
        engHours: Number(row.eng_hours) || 0,
        shopHours: Number(row.shop_hours) || 0,
      }));
      const pricing = await readShopHourPricing(q, shop, { projectId: jobId, bidState: "draft" });
      const costs = await loadEstimateCostState(q, {
        projectId: jobId,
        shopId: shop,
        status: "won",
        bidState: "draft",
        hourRates: pricing.rates,
        management: pricing.management,
      });
      const project = (await q<{
        overhead_pct: number;
        profit_pct: number;
        tax_pct: number;
        tax_exempt: boolean;
        labor_basis: string;
        labor_profit_pct: number | null;
        material_profit_pct: number | null;
        misc_pct: number;
      }>(
        `select overhead_pct, profit_pct, tax_pct, tax_exempt, labor_basis, labor_profit_pct, material_profit_pct, misc_pct
           from projects where id = $1`,
        [jobId],
      ))[0]!;
      const totals = computeTotals({
        overheadPct: Number(project.overhead_pct),
        profitPct: Number(project.profit_pct),
        taxPct: Number(project.tax_pct),
        taxExempt: project.tax_exempt === true,
        businessPct: 0,
        businessTabs: [],
        laborBasis: project.labor_basis === "hours" ? "hours" : "percent",
        laborProfitPct: project.labor_profit_pct == null ? null : Number(project.labor_profit_pct),
        materialProfitPct: project.material_profit_pct == null ? null : Number(project.material_profit_pct),
        miscPct: Number(project.misc_pct),
        hourRates: pricing.rates,
        hourAdjustments: pricing.adjustments,
        managementRates: pricing.management,
        inhouseMethod: "hour",
        inhousePct: 0,
        fieldMethod: "hour",
        fieldPct: 0,
        costBlocks: costs.blocks,
        sections,
        businessMode: "rate",
        businessAmount: 0,
        businessFromSections: false,
      }, items, []);
      return { totals, names: rows.map((row) => row.section_name) };
    }

    const fromPublish = await jobBaseline(publishedId);
    const fromDraft = await jobBaseline(draftId);
    assert.deepEqual(fromDraft.names, ["Gear room", "Home runs"]);
    assert.deepEqual(fromPublish.names, fromDraft.names);
    assert.equal(fromDraft.totals.baseline, fromPublish.totals.baseline);
    assert.equal(fromDraft.totals.baseline, expected.baseline);
    assert.equal(fromDraft.totals.misc, fromPublish.totals.misc);
    assert.equal(fromDraft.totals.projectCosts, fromPublish.totals.projectCosts);
    assert.equal(fromDraft.totals.fieldCosts, fromPublish.totals.fieldCosts);
    assert.equal(fromDraft.totals.projectCosts, 250);
    assert.equal(fromDraft.totals.fieldCosts, 80);
  });

  async function section(projectId: number, name: string, sort: number, description: string): Promise<number> {
    const rows = await q<{ id: number }>(
      `insert into estimate_sections (user_id, project_id, name, sort_order, is_default, description)
       values ($1, $2, $3, $4, false, $5) returning id`,
      [SHOP, projectId, name, sort, description],
    );
    return Number(rows[0]!.id);
  }

  async function openLikeTheDesk(job: AcceptJob): Promise<string> {
    const inserted = await q<{ id: number }>(
      `insert into field_jobs (user_id, number, name, client, industry, source_ref, source_rev, snapshot, year, shop_id)
       values ($1, $2, $3, $4, $5, $6, $7, $8, 2026, $9) returning id`,
      [SHOP, job.jobNumber, job.name, job.client, job.industry, job.estimateNumber, job.rev, JSON.stringify(job.snapshot), SHOP],
    );
    const fieldJobId = Number(inserted[0]!.id);
    await seedJob(q, { shopId: SHOP, fieldJobId, industry: job.industry, userId: SHOP });
    await seedEstimateLines(q, fieldJobId, job.jobProjectId, [SHOP, OWNER, ESTIMATOR]);
    return job.jobNumber;
  }
});

function line(
  projectId: number,
  sort: number,
  section: string,
  partNumber: string,
  description: string,
  qty: number,
  unit: string,
  unitCost: number,
  estimateSectionId: number,
  estimateSectionName: string,
  miscApplies: boolean,
  hours: { engHours?: number; shopHours?: number },
): LineItem {
  return {
    id: sort,
    projectId,
    section,
    partNumber,
    description,
    qty,
    unit,
    unitCost,
    sortOrder: sort,
    estimateSectionId,
    estimateSectionName,
    miscApplies,
    engHours: hours.engHours ?? 0,
    engOtHours: 0,
    shopHours: hours.shopHours ?? 0,
    suDbHours: 0,
    suDbOtHours: 0,
    sbHours: 0,
    sbOtHours: 0,
    shopWireHours: 0,
  };
}
