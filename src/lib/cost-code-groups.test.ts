import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import {
  NO_COST_CODE_KEY,
  NO_COST_CODE_LABEL,
  costCodeGroupStorageKey,
  costCodeGroupSummary,
  groupByCostCode,
  purchaseCostCodeFacts,
} from "./cost-code-groups.ts";

const hints = [
  { id: 1, code: "01-0000", description: "General conditions" },
  { id: 2, code: "23-0500", description: "HVAC" },
  { id: 9, code: "TBD", description: "Unassigned" },
];

describe("cost code groups", () => {
  it("groups interleaved lines by code, sorts the codes, and puts a blank code last", () => {
    const groups = groupByCostCode(
      [
        { id: 1, costCode: "23-0500", qty: 2, unit: "ea", unitCost: 10 },
        { id: 2, costCode: "01-0000", qty: 4, unit: "ft", unitCost: 1.5 },
        { id: 3, costCode: "23-0500", qty: 1, unit: "ea", unitCost: 5 },
        { id: 4, costCode: "", qty: 3, unit: "ea", unitCost: 2 },
        { id: 5, costCode: "   ", qty: 1, unit: "ea", unitCost: 8 },
        { id: 6, costCode: "10-1000", qty: 1, unit: "ea", unitCost: 1 },
        { id: 7, costCode: "2-1000", qty: 1, unit: "ea", unitCost: 1 },
      ],
      hints,
    );
    assert.deepEqual(
      groups.map((g) => g.code),
      ["01-0000", "2-1000", "10-1000", "23-0500", ""],
    );
    assert.equal(groups[0].description, "General conditions");
    assert.equal(groups[3].description, "HVAC");
    assert.equal(groups[3].lines.map((l) => l.id).join(","), "1,3");
    assert.equal(groups[4].key, NO_COST_CODE_KEY);
    assert.equal(groups[4].lineCount, 2);
    assert.equal(groups[4].description, "");
    assert.equal(NO_COST_CODE_LABEL, "No cost code");
  });

  it("totals qty and cost only where the numbers exist, and drops a mixed unit", () => {
    const [roof] = groupByCostCode([
      { costCode: "23-0500", qty: 2, unit: "ea", unitCost: 10 },
      { costCode: "23-0500", qty: 1, unit: "ft", unitCost: 5.005 },
      { costCode: "23-0500", qty: 4, unit: "ea" },
      { costCode: "23-0500", unit: "ea", unitCost: 99 },
    ]);
    assert.equal(roof.lineCount, 4);
    assert.equal(roof.qty, 7);
    assert.equal(roof.unit, null);
    assert.equal(roof.cost, 25.01);
    assert.equal(costCodeGroupSummary(roof), "4 lines · qty 7 · $25.01");

    const [one] = groupByCostCode([{ costCode: "01-0000", qty: 3, unit: "ea", unitCost: 0 }]);
    assert.equal(one.qty, 3);
    assert.equal(one.unit, "ea");
    assert.equal(one.cost, 0);
    assert.equal(costCodeGroupSummary(one), "1 line · qty 3 ea · $0.00");

    const [bare] = groupByCostCode([{ costCode: "01-0000", description: "x" }]);
    assert.equal(bare.qty, null);
    assert.equal(bare.cost, null);
    assert.equal(costCodeGroupSummary(bare), "1 line");

    const [gap] = groupByCostCode([
      { costCode: "01-0000", qty: 1, unit: "", unitCost: 2 },
      { costCode: "01-0000", qty: 1, unit: "ea", unitCost: 2 },
    ]);
    assert.equal(gap.unit, null);
    assert.equal(gap.qty, 2);
    assert.equal(gap.cost, 4);
  });

  it("uses a line description, then the job's code list, and an id when the code text is missing", () => {
    const [own] = groupByCostCode(
      [{ costCode: "23-0500", costCodeDescription: "Ductwork", qty: 1, unitCost: 1 }],
      hints,
    );
    assert.equal(own.description, "Ductwork");
    const [byId] = groupByCostCode([{ costCodeId: 2, qty: 2, unit: "ea", unitCost: 4 }], hints);
    assert.equal(byId.code, "23-0500");
    assert.equal(byId.description, "HVAC");
    assert.equal(byId.cost, 8);
    const [cased] = groupByCostCode([
      { costCode: "elec", qty: 1, unit: "ea", unitCost: 1 },
      { costCode: "ELEC", qty: 1, unit: "ea", unitCost: 1 },
    ]);
    assert.equal(cased.lineCount, 2);
    assert.equal(cased.code, "elec");
  });

  it("a purchase request can mix cost codes; a new one cannot omit a code, and the UI still groups a blank", () => {
    const mixed = purchaseCostCodeFacts(
      [
        { costCode: "23-0500", qty: 1, unitCost: 1 },
        { costCode: "01-0000", qty: 1, unitCost: 1 },
      ],
      hints,
    );
    assert.deepEqual(mixed.codes, ["01-0000", "23-0500"]);
    assert.equal(mixed.mixed, true);
    assert.equal(mixed.missing, 0);
    assert.equal(mixed.none, false);

    const one = purchaseCostCodeFacts([{ costCode: "23-0500" }], hints);
    assert.equal(one.mixed, false);
    assert.deepEqual(one.codes, ["23-0500"]);

    const blank = purchaseCostCodeFacts([{ costCode: "" }, { costCodeId: null }], hints);
    assert.equal(blank.none, true);
    assert.equal(blank.mixed, false);
    assert.equal(blank.missing, 2);

    const both = purchaseCostCodeFacts([{ costCode: "23-0500" }, { costCode: "" }], hints);
    assert.equal(both.mixed, true);
    assert.equal(both.missing, 1);

    const core = readFileSync(join(import.meta.dirname, "job-materials-core.ts"), "utf8");
    const create = core.slice(
      core.indexOf("export async function createRequest"),
      core.indexOf("type ReqRow"),
    );
    assert.match(
      create,
      /insert into purchase_requests \(field_job_id, status, note, requested_by, shop_id\)/,
    );
    assert.match(create, /assertPurchasable/);
    assert.doesNotMatch(create, /cost_code/);
    const ui = readFileSync(join(import.meta.dirname, "../components/job-materials.tsx"), "utf8");
    assert.match(ui, /groupByCostCode/);
    assert.match(ui, /NO_COST_CODE_LABEL/);
    assert.match(ui, /Expand all/);
    assert.match(ui, /Collapse all/);
    assert.match(ui, /costCodeGroupStorageKey\(fieldJobId\)/);
    assert.equal(costCodeGroupStorageKey(22), "crok.job-cost-groups.v1:22");
  });
});
