import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  JOB_FINANCIALS_FORBIDDEN,
  NOT_TRACKED,
  buildJobFinancials,
  canSeeJobFinancials,
  completedWeekEnds,
  moneyFromSnapshot,
  priceLabor,
  purchaseAmounts,
  readJobFinancials,
  weeklyContributionRatios,
  type JobFinancialFacts,
  type SqlQuery,
} from "./job-financials-core.ts";

const baseFacts = (over: Partial<JobFinancialFacts> = {}): JobFinancialFacts => ({
  baseSoldOrder: 27236.62,
  approvedRevisions: 0,
  revisionsWithoutPo: null,
  baseEstimateCost: 19890,
  estimatedCostWithRevisions: 19890,
  estimatedLaborCost: 9360,
  estimatedNonLaborCost: 10530,
  approvedPurchaseOrders: 9880,
  openPurchaseRequests: 0,
  laborHoursUsed: 26,
  estimatedLaborHours: 120,
  laborRate: 78,
  receivedMaterial: 5160,
  expenseReceipts: 0,
  unpricedRevisions: null,
  poTotal: 9880,
  plant: "Lexington field office",
  projectManager: "Sample PM",
  invoiced: 0,
  completionDate: null,
  weeklyContributionPct: null,
  ...over,
});

describe("who can see job financials", () => {
  const no = { isManager: false, isOwner: false, assignedPm: false };
  it("allows the assigned project manager, a manager, admin, owner, and the software owner", () => {
    assert.equal(canSeeJobFinancials({ ...no, role: "estimator", assignedPm: true }), true);
    assert.equal(canSeeJobFinancials({ ...no, role: "estimator", isManager: true }), true);
    assert.equal(canSeeJobFinancials({ ...no, role: "manager" }), true);
    assert.equal(canSeeJobFinancials({ ...no, role: "Admin" }), true);
    assert.equal(canSeeJobFinancials({ ...no, role: "owner" }), true);
    assert.equal(canSeeJobFinancials({ ...no, role: "viewer", isOwner: true }), true);
  });
  it("hides the numbers from everyone else, including another project manager", () => {
    for (const role of ["project_manager", "Project Manager", "estimator", "viewer", "developer", "it_admin"]) {
      assert.equal(canSeeJobFinancials({ ...no, role }), false, role);
    }
  });
});

describe("job financial formulas", () => {
  it("prices the sold estimate, labor, and contribution without inventing a purchase order", () => {
    const panel = buildJobFinancials(baseFacts());
    assert.equal(panel.order.find((row) => row.id === "base-order")?.text, "$27,236.62");
    assert.equal(panel.order.find((row) => row.id === "revisions-order")?.text, "$0.00");
    assert.equal(panel.order.find((row) => row.id === "total-project")?.text, "$27,236.62");
    assert.equal(panel.order.find((row) => row.id === "revisions-without-po")?.text, NOT_TRACKED);
    assert.equal(panel.cost.find((row) => row.id === "committed")?.text, "$9,880.00");
    assert.equal(panel.cost.find((row) => row.id === "actual")?.text, "$7,188.00");
    assert.equal(panel.cost.find((row) => row.id === "forecast")?.text, "$19,890.00");
    assert.equal(panel.cost.find((row) => row.id === "labor-complete")?.text, "21.67%");
    assert.match(panel.contribution.find((row) => row.id === "base-sold")?.text ?? "", /^\$7,346\.62 · /);
    assert.equal(panel.contribution.find((row) => row.id === "expect")?.text, NOT_TRACKED);
    assert.equal(panel.chips.find((chip) => chip.id === "po-total")?.text, "$9,880.00");
    assert.equal(panel.chips.find((chip) => chip.id === "plant")?.text, "Lexington field office");
    assert.equal(panel.chips.find((chip) => chip.id === "completion")?.text, NOT_TRACKED);
    assert.equal(panel.chips.find((chip) => chip.id === "invoiced")?.text, "0%");
    assert.equal(panel.trend.tracked, false);
    assert.ok(panel.trend.weeks.every((week) => week.text === NOT_TRACKED));
    assert.ok(panel.donut.slices.every((slice) => slice.amount != null && slice.amount > 0));
    const shares = panel.donut.slices.reduce((sum, slice) => sum + slice.share, 0);
    assert.ok(Math.abs(shares - 1) < 0.001);
  });

  it("warns with a glyph when contribution is negative or forecast is over the sold total", () => {
    const panel = buildJobFinancials(baseFacts({
      baseSoldOrder: 10000,
      baseEstimateCost: 14000,
      estimatedCostWithRevisions: 14000,
      estimatedLaborCost: 4000,
      estimatedNonLaborCost: 10000,
      approvedPurchaseOrders: 1000,
      poTotal: 1000,
      laborHoursUsed: 10,
      estimatedLaborHours: 20,
      laborRate: 200,
      receivedMaterial: 6000,
      weeklyContributionPct: [0.2, 0.1, 0, -0.05],
    }));
    assert.match(panel.cost.find((row) => row.id === "forecast")?.text ?? "", /⚠ Forecast over sold/);
    assert.equal(panel.contribution.find((row) => row.id === "current")?.warn, "negative");
    assert.match(panel.contribution.find((row) => row.id === "current")?.text ?? "", /▼ Negative/);
    assert.equal(panel.trend.tracked, true);
    assert.match(panel.trend.weeks[3]?.text ?? "", /▼ Negative/);
    assert.equal(panel.donut.slices.find((slice) => slice.id === "funds")?.warn, "negative");
    assert.equal(panel.donut.slices.find((slice) => slice.id === "funds")?.share, 0);
  });

  it("does not price labor at zero when the estimate has hours and no rate", () => {
    const priced = priceLabor([{ hours: 8, rate: null }], 0, 0);
    assert.equal(priced.hours, 8);
    assert.equal(priced.cost, null);
    const panel = buildJobFinancials(baseFacts({ laborRate: null, laborHoursUsed: 4, estimatedLaborCost: null, estimatedNonLaborCost: null }));
    assert.equal(panel.cost.find((row) => row.id === "actual")?.text, NOT_TRACKED);
  });

  it("rebuilds four shop weeks and stops when a cost has no date", () => {
    assert.deepEqual(completedWeekEnds("2026-11-26")?.map((week) => week.end), [
      "2026-11-01",
      "2026-11-08",
      "2026-11-15",
      "2026-11-22",
    ]);
    const ratios = weeklyContributionRatios(
      "2026-11-26",
      { sold: 10000, estimatedLaborCost: 5000, estimatedNonLaborCost: 0, laborRate: 100 },
      [
        { date: "2026-10-20", laborHours: 10, nonLabor: 0, committed: 0, sold: 0 },
        { date: "2026-11-10", laborHours: 30, nonLabor: 0, committed: 0, sold: 0 },
        { date: "2026-11-18", laborHours: 20, nonLabor: 0, committed: 0, sold: 0 },
        { date: "2026-11-20", laborHours: 20, nonLabor: 0, committed: 0, sold: 0 },
      ],
    );
    assert.ok(ratios);
    assert.equal(ratios![0], 0.5);
    assert.ok((ratios![3] ?? 1) < (ratios![0] ?? 0));
    assert.equal(
      weeklyContributionRatios("2026-11-26", { sold: 10000, estimatedLaborCost: 5000, estimatedNonLaborCost: 0, laborRate: 100 }, [
        { date: "", laborHours: 0, nonLabor: 40, committed: 0, sold: 0 },
      ]),
      null,
    );
  });

  it("reads a published snapshot and ignores a customer purchase order that is not stored", () => {
    const snap = moneyFromSnapshot(JSON.stringify({
      items: [{ section: "Labor", qty: 2, unit: "hr", unitCost: 50, engHours: 0 }],
      hourRates: {},
    }));
    assert.equal(snap?.direct, 100);
    assert.equal(snap?.laborHours, 2);
    assert.equal(purchaseAmounts([{ status: "ordered", poCost: null, lineTotal: 25 }, { status: "requested", poCost: null, lineTotal: 5 }]).poTotal, 25);
  });
});

describe("the financials read refuses before it loads amounts", () => {
  it("stops an estimator who is not the project manager", async () => {
    const seen: string[] = [];
    const q = (async (sql: string) => {
      seen.push(sql);
      if (/to_regclass/.test(sql)) return [{ t: null }];
      if (/from field_jobs/.test(sql)) {
        return [{ id: 4, pm_employee_id: 9, pm_user: "pm-user", pm_name: null, office_name: null, source_project_id: null, source_ref: "", source_rev: 0 }];
      }
      throw new Error(sql);
    }) as SqlQuery;
    await assert.rejects(
      () => readJobFinancials(q, {
        shopUserIds: ["shop"],
        fieldJobId: 4,
        asOf: "2026-11-26",
        viewer: { userId: "est", employeeId: 3, role: "estimator", isManager: false, isOwner: false },
      }),
      new RegExp(JOB_FINANCIALS_FORBIDDEN),
    );
    assert.equal(seen.some((sql) => /line_items|change_orders|purchase_|expense_items|acct_invoices|time_segments/.test(sql)), false);
  });

  it("the server function requires sign-in and does not add a table", () => {
    const src = readFileSync(join(import.meta.dirname, "job-financials.ts"), "utf8");
    assert.match(src, /authMiddleware/);
    assert.doesNotMatch(src, /create table|alter table/i);
    assert.doesNotMatch(src, /private-owner@example\.invalid|Doug /);
    assert.doesNotMatch(JOB_FINANCIALS_FORBIDDEN, /\$\d/);
  });
});
