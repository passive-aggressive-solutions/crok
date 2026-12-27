import assert from "node:assert/strict";
import { after, describe, it } from "node:test";
import { assertEstimateLineAdd, zeroCostProblem } from "./estimate-line-guard.ts";
import {
  baselineDrift,
  lineExtended,
  linesDirect,
  linesExtendedSum,
  repeatedSourceCopy,
  requestTotal,
  snapshotBaselineDrift,
  totalsMatch,
} from "./math-invariants.ts";
import { computeTotals } from "./totals.ts";
import type { LineItem } from "./types.ts";

const assembly = {
  description: "400A PDP Siemens",
  partNumber: "66898",
  unitCost: 32149.7,
  isAssembly: true,
};

describe("line math", () => {
  it("rounds qty × unit cost to cents and matches a stored header", () => {
    assert.equal(lineExtended(12, 310), 3720);
    assert.equal(lineExtended(1, 129.95), 129.95);
    assert.equal(lineExtended(3, 0.335), 1.01);
    const lines = [
      { qty: 12, unitCost: 310 },
      { qty: 1, unitCost: 129.95 },
      { qty: 3, unitCost: 0.335 },
    ];
    assert.equal(linesDirect(lines), requestTotal(lines));
    assert.equal(totalsMatch(lines, linesDirect(lines)), true);
    assert.equal(totalsMatch(lines, linesDirect(lines) + 10), false);
    assert.equal(Number.isFinite(linesExtendedSum(lines)), true);
  });

  it("a revision baseline that drifts from its snapshot lines is reported", () => {
    const items = [
      line({ section: "Labor", qty: 24, unitCost: 68, description: "Electrician" }),
      line({ section: "Material", qty: 12, unitCost: 310, description: "LED high-bay fixture" }),
    ];
    const project = {
      overheadPct: 0.1,
      profitPct: 0.15,
      taxPct: 0.0825,
      taxExempt: false,
      businessPct: 0,
      businessTabs: [] as string[],
    };
    const stored = baselineDrift(project, items, [], 1);
    assert.match(stored ?? "", /does not match the lines/);
    const snap = {
      items: items.map((item) => ({ section: item.section, qty: item.qty, unitCost: item.unitCost })),
      ...project,
    };
    assert.notEqual(snapshotBaselineDrift(snap, 1), null);
    const exact = computeTotals(project, items, []).baseline;
    assert.equal(snapshotBaselineDrift(snap, exact), null);
    assert.equal(baselineDrift(project, items, [], exact), null);
  });

  it("checks hours and rates when the snapshot stored them, and leaves an older snapshot alone", () => {
    const hours = line({
      section: "Material",
      qty: 2,
      unitCost: 40,
      description: "Gear",
      engHours: 1.5,
      shopHours: 1,
    });
    const rates = { eng: 175, shop: 80, field: 0, engOt: 0, suDbOt: 0, sb: 0, sbOt: 0, wire: 0 };
    const priced = {
      overheadPct: 0,
      profitPct: 0,
      taxPct: 0,
      taxExempt: true,
      businessPct: 0,
      businessTabs: [] as string[],
      laborBasis: "hours" as const,
      hourRates: rates,
    };
    const withHours = computeTotals(priced, [hours], []);
    const snap = {
      items: [{ section: hours.section, qty: hours.qty, unitCost: hours.unitCost, engHours: 1.5, shopHours: 1 }],
      overheadPct: 0,
      profitPct: 0,
      taxPct: 0,
      taxExempt: true,
      businessPct: 0,
      businessTabs: [] as string[],
      laborBasis: "hours" as const,
      hourRates: rates,
    };
    assert.equal(snapshotBaselineDrift(snap, withHours.baseline), null);
    assert.equal(withHours.profit, 2 * 1.5 * 175 + 2 * 1 * 80);

    const older = {
      items: [{ section: hours.section, qty: hours.qty, unitCost: hours.unitCost }],
      overheadPct: 0,
      profitPct: 0,
      taxPct: 0,
      taxExempt: true,
      businessPct: 0,
      businessTabs: [] as string[],
    };
    const withoutHours = computeTotals(
      { overheadPct: 0, profitPct: 0, taxPct: 0, taxExempt: true, businessPct: 0, businessTabs: [] },
      [line({ section: "Material", qty: 2, unitCost: 40, description: "Gear" })],
      [],
    );
    assert.equal(snapshotBaselineDrift(older, withoutHours.baseline), null);
    assert.notEqual(snapshotBaselineDrift(older, withHours.baseline), null);
    assert.equal(withoutHours.baseline, 80);
  });
});

describe("the same source line copied twice", () => {
  it("skips a snapshot item that repeats a live part-list line and keeps a real $0 sibling", () => {
    const live = [{
      partListId: 9,
      partNumber: "",
      description: "LED high-bay fixture",
      qty: 12,
      unit: "ea",
      unitCost: 310,
    }];
    const same = { partListId: null, partNumber: "", description: "LED high-bay fixture", qty: 12, unit: "ea", unitCost: 310 };
    const sibling = { partListId: null, partNumber: "", description: "LED high-bay fixture", qty: 1, unit: "ea", unitCost: 0 };
    assert.equal(repeatedSourceCopy(live, same), true);
    assert.equal(repeatedSourceCopy(live, sibling), false);
  });
});

describe("qty-1 $0 description copies", () => {
  it("rejects a $0 empty-part line that repeats a priced line or a priced catalog assembly", () => {
    const led = zeroCostProblem({
      section: "Material",
      description: "LED high-bay fixture",
      partNumber: "",
      unitCost: 0,
      qty: 1,
      catalog: [],
      pricedSiblings: [{ description: "LED high-bay fixture", unitCost: 310 }],
    });
    assert.match(led.error ?? "", /already on this estimate/);
    assert.equal(led.warning, null);

    const pdp = zeroCostProblem({
      section: "Material",
      description: "400A PDP Siemens",
      partNumber: "",
      unitCost: 0,
      qty: 1,
      catalog: [assembly],
      pricedSiblings: [],
    });
    assert.match(pdp.error ?? "", /66898/);
    assert.match(pdp.error ?? "", /32149\.70/);
    assert.match(pdp.error ?? "", /assembly/);

    const labor = zeroCostProblem({
      section: "Labor",
      description: "Electrician",
      partNumber: "",
      unitCost: 0,
      qty: 24,
      catalog: [],
      pricedSiblings: [{ description: "Electrician", unitCost: 68 }],
    });
    assert.equal(labor.error, null);

    const named = zeroCostProblem({
      section: "Material",
      description: "PUSHBUTTON BLACK/BLACK",
      partNumber: "00662-001",
      unitCost: 0,
      qty: 1,
      catalog: [{ description: "PUSHBUTTON BLACK/BLACK", partNumber: "00662-001", unitCost: 129.95, isAssembly: false }],
      pricedSiblings: [],
    });
    assert.equal(named.error, null);
    assert.match(named.warning ?? "", /129\.95/);

    const priced = zeroCostProblem({
      section: "Material",
      description: "LED high-bay fixture",
      partNumber: "",
      unitCost: 310,
      qty: 12,
      catalog: [],
      pricedSiblings: [],
    });
    assert.equal(priced.error, null);
    assert.equal(priced.warning, null);
  });
});

describe("estimate add against the catalog", () => {
  let db: import("@electric-sql/pglite").PGlite;
  const q = <T>(text: string, params?: unknown[]) => db.query<T>(text, params).then((r) => r.rows);

  it("a priced qty-12 line plus a qty-1 $0 description is rejected, and so is a $0 catalog name", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    db = new PGlite();
    await db.exec(`
      create table parts (
        id serial primary key,
        user_id text not null,
        part_number text not null default '',
        description text not null default '',
        unit_cost double precision not null default 0,
        is_assembly boolean not null default false
      );
      create table line_items (
        id serial primary key,
        project_id int not null,
        section text not null default 'Material',
        part_number text not null default '',
        description text not null default '',
        qty double precision not null default 1,
        unit text not null default 'ea',
        unit_cost double precision not null default 0
      );
    `);
    await q(
      `insert into parts (user_id, part_number, description, unit_cost, is_assembly)
       values ('harbor', '66898', '400A PDP Siemens', 32149.70, true)`,
    );
    await q(
      `insert into line_items (project_id, part_number, description, qty, unit, unit_cost)
       values (48, '', 'LED high-bay fixture', 12, 'ea', 310),
              (48, '00662-002', 'PUSHBUTTON RED/YELLOW', 1, 'ea', 129.95)`,
    );
    await assert.rejects(
      assertEstimateLineAdd(q, "harbor", 48, {
        section: "Material",
        description: "LED high-bay fixture",
        partNumber: "",
        unitCost: 0,
        qty: 1,
      }),
      /already on this estimate/,
    );
    await assert.rejects(
      assertEstimateLineAdd(q, "harbor", 48, {
        section: "Material",
        description: "400A PDP Siemens",
        partNumber: "",
        unitCost: 0,
        qty: 1,
      }),
      /66898/,
    );
    const priced = await assertEstimateLineAdd(q, "harbor", 48, {
      section: "Material",
      description: "LED high-bay fixture",
      partNumber: "",
      unitCost: 310,
      qty: 12,
    });
    assert.equal(priced, null);
    const rows = await q<{ n: number }>(`select count(*)::int as n from line_items where project_id = 48 and unit_cost = 0`);
    assert.equal(Number(rows[0]?.n), 0);
  });

  after(async () => {
    await db?.close();
  });
});

function line(partial: Partial<LineItem> & Pick<LineItem, "section" | "qty" | "unitCost" | "description">): LineItem {
  return {
    id: 1,
    projectId: 1,
    partNumber: "",
    unit: partial.section === "Labor" ? "hr" : "ea",
    sortOrder: 1,
    ...partial,
  };
}

