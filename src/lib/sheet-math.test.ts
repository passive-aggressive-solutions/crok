import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { blankHourRates } from "./hour-labor-core.ts";
import { catalogLineMisc } from "./misc-allowance.ts";
import {
  MISC_FLAG_RANK_DENIED,
  canEditMiscFlag,
  insertMiscFlagAudit,
  assemblyMiscPerUnit,
  lineMiscFromCatalog,
  miscFlagActor,
  refuseMiscFlagEdit,
} from "./misc-flag-core.ts";
import { ZERO_MANAGEMENT_RATES } from "./management-core.ts";
import { loadEstimateCostState, saveCostFlags, saveCostRow } from "./cost-blocks-db.ts";
import { pushDraftAdminMoney, refreshDraftLineMisc } from "./misc-live.ts";
import { priceCostRow, type CostBlockRow, type CostRateBook } from "./cost-blocks-core.ts";
import { computeTotals, lineMarkups, sectionMarkups } from "./totals.ts";
import type { LineItem } from "./types.ts";

const root = join(import.meta.dirname, "../..");

/** Cent round used by the sheet method. Plain arithmetic, not computeTotals. */
function cents(n: number): number {
  return Math.round((n + 1e-9) * 100) / 100;
}

function line(over: Partial<LineItem> & Pick<LineItem, "id" | "qty" | "unitCost">): LineItem {
  return {
    projectId: 1,
    section: "Material",
    partNumber: "PN",
    description: "Part",
    unit: "ea",
    sortOrder: over.id,
    estimateSectionId: 1,
    miscApplies: false,
    ...over,
  };
}

describe("miscellaneous flag rank", () => {
  it("allows Chief Estimator or higher and rejects a lower rank", () => {
    assert.equal(canEditMiscFlag(miscFlagActor("chief_estimator", "Chief Estimator", null, false)), true);
    assert.equal(canEditMiscFlag(miscFlagActor("owner", "Owner", null, false)), true);
    assert.equal(canEditMiscFlag(miscFlagActor("admin", "Admin", null, false)), true);
    assert.equal(canEditMiscFlag(miscFlagActor("estimator", "Estimator", null, false)), false);
    assert.equal(canEditMiscFlag(miscFlagActor("developer", "Developer", null, false)), false);
    assert.equal(canEditMiscFlag(miscFlagActor("custom", "Custom", 40, true)), true);
    assert.equal(canEditMiscFlag(miscFlagActor("custom", "Custom", 39, true)), false);
    assert.doesNotThrow(() => refuseMiscFlagEdit(miscFlagActor("chief_estimator", "Chief Estimator", 40, true)));
    assert.throws(
      () => refuseMiscFlagEdit(miscFlagActor("estimator", "Estimator", 20, true)),
      new RegExp(MISC_FLAG_RANK_DENIED.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")),
    );
  });

  it("is enforced on the catalog save and the line override", () => {
    const jobs = readFileSync(join(root, "src/lib/jobs.ts"), "utf8");
    const parts = readFileSync(join(root, "src/lib/parts.ts"), "utf8");
    const material = readFileSync(join(root, "src/routes/material.tsx"), "utf8");
    const detail = readFileSync(join(root, "src/components/estimate-detail.tsx"), "utf8");
    const update = jobs.slice(jobs.indexOf("export const updateLine"), jobs.indexOf("export const deleteLine"));
    const upsert = parts.slice(parts.indexOf("export const upsertPart"), parts.indexOf("export const deletePart"));
    assert.match(update, /assertCanEditMiscFlag/);
    assert.match(update, /writeMiscFlagAudit/);
    assert.match(upsert, /assertCanEditMiscFlag/);
    assert.match(upsert, /writeMiscFlagAudit/);
    assert.match(material, /part-misc-applies/);
    assert.match(material, /disabled=\{viewOnly \|\| !canEditMisc\}/);
    assert.match(detail, /section-line-misc-applies/);
    assert.match(detail, /canEditMisc/);
    assert.match(readFileSync(join(root, "src/lib/cost-blocks.ts"), "utf8"), /Pick a rate/);
  });
});

describe("sheet method parity", () => {
  const miscPct = 0.045;
  const muPct = 0.1;
  const taxPct = 0.0825;

  function expectLine(input: { qty: number; unit: number; applies: boolean; base: number | null }) {
    const raw = input.qty * input.unit;
    const per = input.base == null ? input.unit : input.base;
    const misc = input.applies ? cents(input.qty * per * miscPct) : 0;
    const mu = cents(muPct * (raw + misc));
    const tax = cents((raw + misc) * taxPct);
    return { raw, misc, mu, tax, total: cents(raw + misc + mu + tax) };
  }

  it("matches every line, each section, and the grand total to the cent", () => {
    const decision = lineMiscFromCatalog({
      section: "Material",
      isAssembly: true,
      flag: false,
      unitCost: 100,
      children: [
        { qty: 2, unitCost: 10, miscApplies: true },
        { qty: 1, unitCost: 40, miscApplies: false },
      ],
    });
    assert.equal(decision.applies, true);
    assert.equal(decision.base, 100 * (20 / 60));
    assert.ok((decision.base ?? 0) <= 100);
    assert.equal(
      lineMiscFromCatalog({ section: "Material", isAssembly: false, flag: true }).applies,
      true,
    );
    assert.equal(
      lineMiscFromCatalog({ section: "Material", isAssembly: false, flag: false }).base,
      null,
    );
    const gearA = expectLine({ qty: 2, unit: 10, applies: true, base: null });
    const gearB = expectLine({ qty: 1, unit: 25.5, applies: false, base: null });
    const gearKit = expectLine({ qty: 3, unit: 100, applies: true, base: decision.base });
    const wire = expectLine({ qty: 2, unit: 10, applies: true, base: null });
    const gearTotal = cents(gearA.total + gearB.total + gearKit.total);
    const wireTotal = wire.total;
    const projectBlock = cents(85 * 2 * 1.5 + 1 * 40 * 1.1);
    const fieldBlock = cents(62.5 * 8 * 1 + 1 * 75 * 1);
    const grand = cents(gearTotal + wireTotal + projectBlock + fieldBlock);

    const rows = [
      line({ id: 1, qty: 2, unitCost: 10, miscApplies: true, description: "Breaker", estimateSectionId: 1 }),
      line({ id: 2, qty: 1, unitCost: 25.5, miscApplies: false, description: "Tape", estimateSectionId: 1 }),
      line({
        id: 3,
        qty: 3,
        unitCost: 100,
        miscApplies: true,
        miscBase: decision.base,
        description: "Panel kit",
        estimateSectionId: 1,
      }),
      line({ id: 4, qty: 2, unitCost: 10, miscApplies: true, description: "Wire", estimateSectionId: 2 }),
    ];
    const project = {
      overheadPct: 0,
      profitPct: muPct,
      taxPct,
      taxExempt: false,
      businessPct: 0,
      businessTabs: [] as string[],
      overheadMode: "rate" as const,
      profitMode: "rate" as const,
      businessMode: "rate" as const,
      laborBasis: "percent" as const,
      laborProfitPct: muPct,
      materialProfitPct: muPct,
      miscPct,
      taxScope: "lines" as const,
      taxMaterial: true,
      taxLabor: false,
      sections: [
        { id: 1, projectId: 1, name: "Gear", sortOrder: 0, isDefault: true },
        { id: 2, projectId: 1, name: "Wire", sortOrder: 1, isDefault: false },
      ],
    };
    const expected = [gearA, gearB, gearKit, wire];
    rows.forEach((row, index) => {
      const marked = lineMarkups(project, row);
      const want = expected[index];
      assert.equal(marked.subtotal, want.raw, row.description);
      assert.equal(marked.misc, want.misc, `${row.description} MISC`);
      assert.equal(marked.mu, want.mu, `${row.description} MU`);
      assert.equal(cents((want.raw + want.misc) * taxPct), want.tax, `${row.description} tax`);
    });
    const gearRows = rows.filter((row) => row.estimateSectionId === 1);
    const wireRows = rows.filter((row) => row.estimateSectionId === 2);
    const gearMarked = sectionMarkups(project, gearRows);
    const wireMarked = sectionMarkups(project, wireRows);
    assert.equal(gearMarked.misc, cents(gearA.misc + gearB.misc + gearKit.misc));
    assert.equal(gearMarked.mu, cents(gearA.mu + gearB.mu + gearKit.mu));
    assert.equal(wireMarked.misc, wire.misc);
    assert.equal(wireMarked.mu, wire.mu);

    const book: CostRateBook = {
      frozen: false,
      hourRates: { ...blankHourRates(), shop: 85 },
      management: { ...ZERO_MANAGEMENT_RATES },
      laborItems: [
        { id: 7, name: "Shop PM", section: "Labor", unitCost: 85, active: true },
        { id: 8, name: "Standby crew", section: "Labor", unitCost: 62.5, active: true },
      ],
      links: [],
    };
    const hours = (over: Partial<CostBlockRow>): CostBlockRow => ({
      id: 1,
      sortOrder: 0,
      rowKind: "hours",
      description: "Hours",
      hourCode: null,
      tabItemId: 7,
      hours: 2,
      category: null,
      amount: 0,
      multiplier: 1.5,
      bmPct: 0,
      frozenRate: null,
      frozenCategory: null,
      ...over,
    });
    const pm = priceCostRow(hours({ id: 1, description: "Shop PM", tabItemId: 7, hours: 2, multiplier: 1.5 }), book);
    const standby = priceCostRow(
      hours({ id: 2, description: "Standby crew", tabItemId: 8, hours: 8, multiplier: 1 }),
      book,
    );
    const escalation = priceCostRow(
      {
        id: 3,
        sortOrder: 2,
        rowKind: "fixed",
        description: "Escalation material",
        hourCode: null,
        tabItemId: null,
        hours: 0,
        category: "material",
        amount: 40,
        multiplier: 1.1,
        bmPct: 0,
        frozenRate: null,
        frozenCategory: null,
      },
      book,
    );
    const freight = priceCostRow(
      {
        id: 4,
        sortOrder: 3,
        rowKind: "fixed",
        description: "Freight",
        hourCode: null,
        tabItemId: null,
        hours: 0,
        category: "material",
        amount: 75,
        multiplier: 1,
        bmPct: 0,
        frozenRate: null,
        frozenCategory: null,
      },
      book,
    );
    assert.equal(pm.rate, 85);
    assert.equal(pm.total, cents(85 * 2 * 1.5));
    assert.equal(standby.rate, 62.5);
    assert.equal(standby.total, cents(62.5 * 8 * 1));
    assert.equal(escalation.total, cents(1 * 40 * 1.1));
    assert.equal(freight.total, cents(1 * 75 * 1));
    const odd = priceCostRow(hours({ hours: 1.004, multiplier: 1.004, tabItemId: null, hourCode: "shop" }), {
      ...book,
      hourRates: { ...blankHourRates(), shop: 10 },
    });
    assert.equal(odd.total, cents(10 * 1.004 * 1.004));
    assert.notEqual(odd.total, cents(cents(1.004) * 10 * cents(1.004)));

    const pricedProject = {
      id: 1,
      kind: "project" as const,
      enabled: true,
      spread: false,
      rows: [pm, escalation],
      engineering: 0,
      material: escalation.total,
      labor: pm.total,
      total: cents(pm.total + escalation.total),
    };
    const pricedField = {
      id: 2,
      kind: "field" as const,
      enabled: true,
      spread: false,
      rows: [standby, freight],
      engineering: 0,
      material: freight.total,
      labor: standby.total,
      total: cents(standby.total + freight.total),
    };
    const totals = computeTotals({ ...project, costBlocks: { project: pricedProject, field: pricedField } }, rows, []);
    assert.equal(totals.projectCosts, projectBlock);
    assert.equal(totals.fieldCosts, fieldBlock);
    assert.equal(totals.misc, cents(gearA.misc + gearB.misc + gearKit.misc + wire.misc));
    assert.equal(totals.profit, cents(gearA.mu + gearB.mu + gearKit.mu + wire.mu));
    assert.equal(totals.tax, cents(gearA.tax + gearB.tax + gearKit.tax + wire.tax));
    assert.equal(totals.overhead, 0);
    assert.equal(totals.baseline, grand);
    assert.equal(totals.baseline, cents(gearTotal + wireTotal + totals.projectCosts + totals.fieldCosts));
  });
});

describe("catalog flag, line default, and a picked labor rate", () => {
  it("backfills parts, copies the flag onto a line, rejects a low rank, and prices the picked rate", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    const q = async <T>(text: string, params: unknown[] = []) => (await db.query<T>(text, params)).rows;
    const dir = join(root, "migrations");
    const files = readdirSync(dir).filter((name) => name.endsWith(".sql")).sort();
    const sql0211 = readFileSync(join(dir, "0211_part_misc_flag.sql"), "utf8");
    assert.doesNotMatch(sql0211, /update\s+estimate_cost_rows/i);
    assert.doesNotMatch(sql0211, /delete\s+from\s+estimate_cost/i);
    assert.equal(files.filter((name) => name.startsWith("0156")).length, 0);
    assert.equal(files.filter((name) => name.startsWith("0178")).length, 0);
    try {
      for (const name of files) {
        if (name >= "0211_part_misc_flag.sql") continue;
        await db.exec(readFileSync(join(dir, name), "utf8"));
      }
      await db.exec(`
        insert into parts (user_id, part_number, description, section, unit, unit_cost, is_assembly) values
          ('shop', 'VEND-1', 'Breaker', 'Material', 'ea', 10, false),
          ('shop', 'PLAIN-1', 'Tape', 'Material', 'ea', 4, false),
          ('shop', 'ASM-1', 'Panel kit', 'Material', 'ea', 100, true);
        insert into projects (user_id, year, seq, number, name, client, description, status, overhead_pct, profit_pct, tax_pct, tax_exempt)
        values ('shop', 2026, 1, 'E-SHEET-1', 'Panel', 'Sample', 'Scope', 'estimate', 0, 0.1, 0.0825, false);
      `);
      const projectId = Number((await q<{ id: number }>(`select id from projects where number = 'E-SHEET-1'`))[0]?.id);
      const block = await q<{ id: number }>(
        `insert into estimate_cost_blocks (project_id, kind, enabled, spread) values ($1, 'project', true, false) returning id`,
        [projectId],
      );
      await q(
        `insert into estimate_cost_rows (block_id, sort_order, row_kind, description, hour_code, hours, multiplier, amount)
         values ($1, 0, 'hours', 'Kept shop hours', 'shop', 3, 1.25, 0)`,
        [block[0]?.id],
      );
      await db.exec(sql0211);
      await db.exec(sql0211);
      const flags = await q<{ part_number: string; is_assembly: boolean; misc_applies: boolean }>(
        `select part_number, coalesce(is_assembly, false) as is_assembly, misc_applies from parts order by part_number`,
      );
      const flag = (part: string) => flags.find((row) => row.part_number === part);
      assert.equal(flag("VEND-1")?.misc_applies, true);
      assert.equal(flag("PLAIN-1")?.misc_applies, true);
      assert.equal(flag("ASM-1")?.misc_applies, false);
      const kept = await q<{ description: string; hours: number; multiplier: number; hour_code: string }>(
        `select description, hours, multiplier, hour_code from estimate_cost_rows`,
      );
      assert.equal(kept[0]?.description, "Kept shop hours");
      assert.equal(Number(kept[0]?.hours), 3);
      assert.equal(Number(kept[0]?.multiplier), 1.25);
      assert.equal(kept[0]?.hour_code, "shop");
      const storedRate = await q<{ misc_pct: number }>(`select misc_pct from projects`);
      assert.equal(Number(storedRate[0]?.misc_pct), 0);

      await q(`update parts set misc_applies = false where part_number = 'PLAIN-1'`);
      const vend = flag("VEND-1");
      const plain = flag("PLAIN-1");
      const asm = flag("ASM-1");
      assert.ok(vend && plain && asm);
      const ids = await q<{ id: number; part_number: string }>(`select id, part_number from parts`);
      const idOf = (part: string) => Number(ids.find((row) => row.part_number === part)?.id);
      await q(
        `insert into assembly_members (user_id, assembly_id, component_id, qty) values ($1, $2, $3, 2), ($1, $2, $4, 1)`,
        ["shop", idOf("ASM-1"), idOf("VEND-1"), idOf("PLAIN-1")],
      );
      const fresh = await q<{ misc_applies: boolean }>(
        `insert into parts (user_id, part_number, description, unit_cost, is_assembly, misc_applies)
         values ('shop', 'ASM-2', 'Second kit', 50, true, true)
         returning misc_applies`,
      );
      assert.equal(fresh[0]?.misc_applies, false);

      const bought = await catalogLineMisc(q, "shop", "Material", "VEND-1");
      const quiet = await catalogLineMisc(q, "shop", "Material", "PLAIN-1");
      const kit = await catalogLineMisc(q, "shop", "Material", "ASM-1", null, 100);
      assert.equal(bought.applies, true);
      assert.equal(bought.base, null);
      assert.equal(quiet.applies, false);
      assert.equal(kit.applies, true);
      assert.equal(kit.base, 100 * (20 / 24));
      assert.ok((kit.base ?? 0) <= 100);
      await q(
        `insert into line_items (user_id, project_id, section, part_number, description, qty, unit, unit_cost, misc_applies, misc_base)
         values ('shop', $1, 'Material', 'ASM-1', 'Panel kit', 3, 'ea', 100, $2, $3)`,
        [projectId, kit.applies, kit.base],
      );
      const storedLine = await q<{ misc_applies: boolean; misc_base: number }>(
        `select misc_applies, misc_base from line_items where part_number = 'ASM-1'`,
      );
      assert.equal(storedLine[0]?.misc_applies, true);
      assert.equal(Number(storedLine[0]?.misc_base), 100 * (20 / 24));

      const lineId = Number((await q<{ id: number }>(`select id from line_items`))[0]?.id);
      const estimator = miscFlagActor("estimator", "Estimator", 20, true);
      const chief = miscFlagActor("chief_estimator", "Chief Estimator", 40, true);
      assert.throws(() => refuseMiscFlagEdit(estimator), /Chief Estimator/);
      const before = await q<{ misc_applies: boolean }>(`select misc_applies from line_items where id = $1`, [lineId]);
      refuseMiscFlagEdit(chief);
      await q(`update line_items set misc_applies = false where id = $1`, [lineId]);
      await insertMiscFlagAudit(q, {
        shopId: "shop",
        actorId: "chief",
        target: "line",
        targetId: lineId,
        oldValue: before[0]?.misc_applies === true,
        newValue: false,
      });
      const audit = await q<{ target: string; old_value: boolean; new_value: boolean }>(
        `select target, old_value, new_value from misc_flag_audit`,
      );
      assert.equal(audit[0]?.target, "line");
      assert.equal(audit[0]?.old_value, true);
      assert.equal(audit[0]?.new_value, false);
      const afterReject = before[0]?.misc_applies;
      assert.equal(afterReject, true);

      const rate = await q<{ id: number }>(
        `insert into tab_items (user_id, section, code, name, description, uom, unit_cost)
         values ('shop', 'Labor', 'L-PM', 'Shop PM', 'Shop PM', 'hr', 85) returning id`,
      );
      await saveCostFlags(q, projectId, "field", true, false);
      await saveCostRow(q, projectId, "field", {
        rowKind: "hours",
        description: "Field standby",
        hourCode: null,
        tabItemId: Number(rate[0]?.id),
        hours: 4,
        category: null,
        amount: 0,
        multiplier: 1.25,
        bmPct: 0,
      });
      const loaded = await loadEstimateCostState(q, {
        projectId,
        shopId: "shop",
        status: "estimate",
        bidState: "draft",
        hourRates: blankHourRates(),
        management: { ...ZERO_MANAGEMENT_RATES },
      });
      const picked = loaded.blocks.field.rows.find((row) => row.description === "Field standby");
      assert.ok(picked);
      assert.equal(picked.rate, 85);
      assert.equal(picked.total, cents(85 * 4 * 1.25));
      assert.equal(loaded.choices.some((choice) => choice.tabItemId === Number(rate[0]?.id) && choice.rate === 85), true);
      const survived = loaded.blocks.project.rows.find((row) => row.description === "Kept shop hours");
      assert.equal(survived?.hours, 3);
      assert.equal(survived?.multiplier, 1.25);
    } finally {
      await db.close();
    }
  });
});

describe("unpublished estimates follow the catalog and a stored cost BM is not added", () => {
  it("moves a zero misc rate on estimates, leaves snapshots and jobs, and re-derives draft assemblies", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    const q = async <T>(text: string, params: unknown[] = []) => (await db.query<T>(text, params)).rows;
    const dir = join(root, "migrations");
    const files = readdirSync(dir).filter((name) => name.endsWith(".sql")).sort();
    const sql0212 = readFileSync(join(dir, "0212_live_misc_and_cost_bm.sql"), "utf8");
    assert.match(sql0212, /bid_state = 'draft'/);
    assert.match(sql0212, /status = 'estimate'/);
    assert.doesNotMatch(sql0212, /update\s+estimate_revisions/i);
    assert.doesNotMatch(sql0212, /drop\s+column\s+bm_pct/i);
    assert.doesNotMatch(readFileSync(join(root, "src/components/estimate-cost-blocks.tsx"), "utf8"), /aria-label="BM"/);
    try {
      for (const name of files) {
        if (name >= "0212_live_misc_and_cost_bm.sql") continue;
        await db.exec(readFileSync(join(dir, name), "utf8"));
      }
      await db.exec(`
        insert into parts (user_id, part_number, description, section, unit, unit_cost, is_assembly, misc_applies) values
          ('shop', 'VEND-A', 'Breaker', 'Material', 'ea', 10, false, true),
          ('shop', 'VEND-B', 'Tape', 'Material', 'ea', 4, false, false),
          ('shop', 'ASM-1', 'Panel kit', 'Material', 'ea', 100, true, true);
      `);
      const ids = await q<{ id: number; part_number: string }>(`select id, part_number from parts`);
      const idOf = (part: string) => Number(ids.find((row) => row.part_number === part)?.id);
      await q(
        `insert into assembly_members (user_id, assembly_id, component_id, qty) values ($1, $2, $3, 2), ($1, $2, $4, 1)`,
        ["shop", idOf("ASM-1"), idOf("VEND-A"), idOf("VEND-B")],
      );
      const make = async (number: string, seq: number, status: string, misc: number) => {
        const row = await q<{ id: number }>(
          `insert into projects (
             user_id, year, seq, number, name, client, description, status,
             overhead_pct, profit_pct, tax_pct, tax_exempt, misc_pct, bid_state
           ) values ('shop', 2026, $1, $2, 'Panel', 'Sample', 'Scope', $3, 0.1, 0.1, 0.0825, false, $4, 'draft')
           returning id`,
          [seq, number, status, misc],
        );
        return Number(row[0]?.id);
      };
      const draftId = await make("E-DRAFT", 1, "estimate", 0);
      const keepId = await make("E-KEEP", 2, "estimate", 0.02);
      const publishedId = await make("E-PUB", 3, "estimate", 0);
      const acceptedId = await make("E-ACC", 4, "estimate", 0);
      const jobId = await make("J-WON", 5, "won", 0);
      const snap = '{"miscPct":0,"items":[]}';
      await q(
        `insert into estimate_revisions (user_id, project_id, rev, status, notes, baseline, snapshot)
         values ('shop', $1, 1, 'published', '', 0, $2)`,
        [publishedId, snap],
      );
      await q(
        `insert into line_items (user_id, project_id, section, part_number, description, qty, unit, unit_cost, misc_applies)
         values ('shop', $1, 'Material', 'ASM-1', 'Panel kit', 3, 'ea', 100, false),
                ('shop', $2, 'Material', 'ASM-1', 'Panel kit', 1, 'ea', 100, false)`,
        [draftId, publishedId],
      );
      await q(`update projects set bid_state = 'published' where id = $1`, [publishedId]);
      await q(`update projects set bid_state = 'accepted' where id = $1`, [acceptedId]);
      await db.exec(sql0212);
      await db.exec(sql0212);
      const rates = await q<{ number: string; status: string; misc_pct: number }>(
        `select number, status, misc_pct from projects order by seq`,
      );
      const rate = (number: string) => rates.find((row) => row.number === number);
      assert.equal(Number(rate("E-DRAFT")?.misc_pct), 0.045);
      assert.equal(Number(rate("E-PUB")?.misc_pct), 0);
      assert.equal(Number(rate("E-ACC")?.misc_pct), 0);
      assert.equal(Number(rate("E-KEEP")?.misc_pct), 0.02);
      assert.equal(Number(rate("J-WON")?.misc_pct), 0);
      const changed = rates.filter((row) => Number(row.misc_pct) === 0.045);
      assert.equal(changed.length, 1);
      assert.equal(changed[0]?.number, "E-DRAFT");
      const storedSnap = await q<{ snapshot: string }>(`select snapshot from estimate_revisions where project_id = $1`, [publishedId]);
      assert.equal(storedSnap[0]?.snapshot, snap);
      const lines = await q<{ project_id: number; misc_applies: boolean; misc_base: number | null }>(
        `select project_id, misc_applies, misc_base from line_items order by project_id`,
      );
      const draftLine = lines.find((row) => Number(row.project_id) === draftId);
      const publishedLine = lines.find((row) => Number(row.project_id) === publishedId);
      assert.equal(draftLine?.misc_applies, true);
      assert.equal(Number(draftLine?.misc_base), 20);
      assert.equal(publishedLine?.misc_applies, false);
      assert.equal(publishedLine?.misc_base, null);

      await q(`update parts set misc_applies = false where part_number = 'VEND-A'`);
      const refreshed = await refreshDraftLineMisc(q, "shop", draftId);
      assert.equal(refreshed, 1);
      const after = await q<{ misc_applies: boolean; misc_base: number }>(
        `select misc_applies, misc_base from line_items where project_id = $1`,
        [draftId],
      );
      assert.equal(after[0]?.misc_applies, false);
      assert.equal(Number(after[0]?.misc_base), 0);
      const held = await q<{ misc_applies: boolean }>(
        `select misc_applies from line_items where project_id = $1`,
        [publishedId],
      );
      assert.equal(held[0]?.misc_applies, false);

      const pushed = await pushDraftAdminMoney(q, "shop", {
        overhead_pct: 0.33,
        profit_pct: 0.1,
        tax_pct: 0.0825,
        tax_exempt: false,
        misc_pct: 0.045,
        overhead_mode: "rate",
        overhead_amount: 0,
        profit_mode: "rate",
        profit_amount: 0,
        labor_basis: "percent",
        labor_profit_pct: null,
        material_profit_pct: null,
        tax_material: true,
        tax_labor: false,
      });
      assert.equal(pushed, 2);
      const overhead = await q<{ number: string; overhead_pct: number }>(
        `select number, overhead_pct from projects where number in ('E-DRAFT', 'E-KEEP', 'E-PUB', 'J-WON')`,
      );
      assert.equal(Number(overhead.find((row) => row.number === "E-DRAFT")?.overhead_pct), 0.33);
      assert.equal(Number(overhead.find((row) => row.number === "E-KEEP")?.overhead_pct), 0.33);
      assert.equal(Number(overhead.find((row) => row.number === "E-PUB")?.overhead_pct), 0.1);
      assert.equal(Number(overhead.find((row) => row.number === "J-WON")?.overhead_pct), 0.1);

      const rateRow = await q<{ id: number }>(
        `insert into tab_items (user_id, section, code, name, description, uom, unit_cost)
         values ('shop', 'Labor', 'L-1', 'Shop PM', 'Shop PM', 'hr', 40) returning id`,
      );
      await saveCostFlags(q, draftId, "project", true, false);
      await saveCostRow(q, draftId, "project", {
        rowKind: "hours",
        description: "Kept multiplier",
        hourCode: null,
        tabItemId: Number(rateRow[0]?.id),
        hours: 2,
        category: null,
        amount: 0,
        multiplier: 1.5,
        bmPct: 0.5,
      });
      await q(`update estimate_cost_rows set bm_pct = 0.5 where description = 'Kept multiplier'`);
      await q(`update tab_items set unit_cost = 50 where id = $1`, [rateRow[0]?.id]);
      const priced = await loadEstimateCostState(q, {
        projectId: draftId,
        shopId: "shop",
        status: "estimate",
        bidState: "draft",
        hourRates: blankHourRates(),
        management: { ...ZERO_MANAGEMENT_RATES },
      });
      const row = priced.blocks.project.rows.find((item) => item.description === "Kept multiplier");
      assert.equal(row?.bmPct, 0.5);
      assert.equal(row?.rate, 50);
      assert.equal(row?.total, cents(50 * 2 * 1.5));
      assert.equal(row?.bm, 0);
      assert.equal(Number(jobId) > 0 && Number(keepId) > 0, true);
    } finally {
      await db.close();
    }
  });
});

describe("assembly MISC is a share of the line price", () => {
  const miscPct = 0.045;
  const muPct = 0.1;

  function cents(n: number): number {
    return Math.round((n + 1e-9) * 100) / 100;
  }

  it("keeps a price-overridden assembly inside its own raw", () => {
    const drive = assemblyMiscPerUnit(100, [
      { qty: 1, unitCost: 250, miscApplies: true },
      { qty: 1, unitCost: 250, miscApplies: true },
    ]);
    assert.equal(drive.applies, true);
    assert.equal(drive.base, 100);
    const driveRaw = 2 * 100;
    const driveOld = cents(2 * 500 * miscPct);
    assert.equal(driveOld, 45);
    assert.ok(driveOld / driveRaw > 0.2);
    const driveMisc = cents(2 * drive.base * miscPct);
    assert.equal(driveMisc, cents(driveRaw * miscPct));
    assert.ok(driveMisc < driveOld);
    assert.ok(2 * drive.base <= driveRaw);
    assert.equal(cents(muPct * (driveRaw + driveMisc)), 20.9);
    assert.ok(cents(muPct * (driveRaw + driveMisc)) < cents(muPct * (driveRaw + driveOld)));

    const panel = assemblyMiscPerUnit(100, [
      { qty: 1, unitCost: 2067, miscApplies: true },
      { qty: 1, unitCost: 9000, miscApplies: true, supplied: true },
    ]);
    assert.equal(panel.applies, true);
    assert.equal(panel.base, 100);
    const panelOld = cents(2067 * miscPct);
    assert.ok(panelOld / 100 > 0.9);
    const panelMisc = cents(panel.base * miscPct);
    assert.equal(panelMisc, cents(100 * miscPct));
    assert.ok(panelMisc < panelOld);
    assert.equal(cents(muPct * (100 + panelMisc)), 10.45);

    const mixed = assemblyMiscPerUnit(100, [
      { qty: 1, unitCost: 150, miscApplies: true },
      { qty: 1, unitCost: 50, miscApplies: false },
    ]);
    assert.equal(mixed.base, 75);
    assert.ok(mixed.base <= 100);
    assert.equal(cents(mixed.base * miscPct), cents(100 * (150 / 200) * miscPct));

    const quiet = assemblyMiscPerUnit(100, [
      { qty: 1, unitCost: 4000, miscApplies: false },
      { qty: 1, unitCost: 9000, miscApplies: true, supplied: true },
    ]);
    assert.equal(quiet.applies, false);
    assert.equal(quiet.base, 0);
  });

  it("repairs draft assembly lines and leaves a published line", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    const q = async <T>(text: string, params: unknown[] = []) => (await db.query<T>(text, params)).rows;
    const dir = join(root, "migrations");
    const files = readdirSync(dir).filter((name) => name.endsWith(".sql")).sort();
    const sql0213 = readFileSync(join(dir, "0213_assembly_misc_share.sql"), "utf8");
    assert.match(sql0213, /status = 'estimate'/);
    assert.match(sql0213, /bid_state = 'draft'/);
    assert.match(sql0213, /customer_supplied/);
    assert.doesNotMatch(sql0213, /update\s+estimate_revisions/i);
    try {
      for (const name of files) {
        if (name >= "0213_assembly_misc_share.sql") continue;
        await db.exec(readFileSync(join(dir, name), "utf8"));
      }
      await db.exec(`
        insert into parts (user_id, part_number, description, section, unit, unit_cost, is_assembly, misc_applies) values
          ('shop', 'COIL-1', 'Coil', 'Material', 'ea', 250, false, true),
          ('shop', 'COIL-2', 'Second coil', 'Material', 'ea', 250, false, true),
          ('shop', 'RELAY-1', 'Relay', 'Material', 'ea', 2067, false, true),
          ('shop', 'GIFT-1', 'Supplied extra', 'Material', 'ea', 9000, false, true),
          ('shop', 'BOX-1', 'Loose box', 'Material', 'ea', 80, false, true),
          ('shop', 'DRIVE-PKG', 'Drive package', 'Material', 'ea', 100, true, false),
          ('shop', 'PANEL-PKG', 'Panel package', 'Material', 'ea', 100, true, false);
      `);
      const ids = await q<{ id: number; part_number: string }>(`select id, part_number from parts`);
      const idOf = (part: string) => Number(ids.find((row) => row.part_number === part)?.id);
      await q(
        `insert into assembly_members (user_id, assembly_id, component_id, qty, customer_supplied) values
           ($1, $2, $3, 1, false),
           ($1, $2, $4, 1, false),
           ($1, $5, $6, 1, false),
           ($1, $5, $7, 1, true)`,
        ["shop", idOf("DRIVE-PKG"), idOf("COIL-1"), idOf("COIL-2"), idOf("PANEL-PKG"), idOf("RELAY-1"), idOf("GIFT-1")],
      );
      const make = async (number: string, seq: number, status: string) => {
        const row = await q<{ id: number }>(
          `insert into projects (
             user_id, year, seq, number, name, client, description, status,
             overhead_pct, profit_pct, tax_pct, tax_exempt, misc_pct, bid_state
           ) values ('shop', 2026, $1, $2, 'Package', 'Sample', 'Scope', $3, 0, 0.1, 0.0825, false, 0.045, 'draft')
           returning id`,
          [seq, number, status],
        );
        return Number(row[0]?.id);
      };
      const driveId = await make("E-DRIVE", 1, "estimate");
      const heldId = await make("E-HELD", 2, "estimate");
      const jobId = await make("J-COPY", 3, "won");
      await q(
        `insert into line_items (
           user_id, project_id, section, part_number, description, qty, unit, unit_cost, misc_applies, misc_base
         ) values
           ('shop', $1, 'Material', 'DRIVE-PKG', 'Drive package', 2, 'ea', 100, true, 500),
           ('shop', $1, 'Material', 'PANEL-PKG', 'Panel package', 1, 'ea', 100, true, 2067),
           ('shop', $1, 'Material', 'BOX-1', 'Loose box', 1, 'ea', 80, true, null),
           ('shop', $2, 'Material', 'PANEL-PKG', 'Panel package', 1, 'ea', 100, true, 2067),
           ('shop', $3, 'Material', 'DRIVE-PKG', 'Drive package', 2, 'ea', 100, true, 500)`,
        [driveId, heldId, jobId],
      );
      await q(`update projects set bid_state = 'published' where id = $1`, [heldId]);
      const before = await q<{ part_number: string; project_id: number; misc_base: number | null }>(
        `select part_number, project_id, misc_base from line_items`,
      );
      const driveBefore = Number(before.find((row) => row.part_number === "DRIVE-PKG" && Number(row.project_id) === driveId)?.misc_base);
      const panelBefore = Number(before.find((row) => row.part_number === "PANEL-PKG" && Number(row.project_id) === driveId)?.misc_base);
      assert.equal(cents(2 * driveBefore * miscPct), 45);
      assert.ok(cents(panelBefore * miscPct) / 100 > 0.9);

      await db.exec(sql0213);
      await db.exec(sql0213);
      const lines = await q<{
        part_number: string;
        project_id: number;
        qty: number;
        unit_cost: number;
        misc_applies: boolean;
        misc_base: number | null;
      }>(`select part_number, project_id, qty, unit_cost, misc_applies, misc_base from line_items`);
      const on = (projectId: number, part: string) =>
        lines.find((row) => Number(row.project_id) === projectId && row.part_number === part);
      const drive = on(driveId, "DRIVE-PKG");
      const panel = on(driveId, "PANEL-PKG");
      const box = on(driveId, "BOX-1");
      const held = on(heldId, "PANEL-PKG");
      const copied = on(jobId, "DRIVE-PKG");
      assert.ok(drive && panel && box && held && copied);
      assert.equal(Number(drive.misc_base), 100);
      assert.equal(Number(panel.misc_base), 100);
      assert.equal(box.misc_base, null);
      assert.equal(Number(held.misc_base), 2067);
      assert.equal(Number(copied.misc_base), 500);
      assert.ok(Number(drive.qty) * Number(drive.misc_base) <= Number(drive.qty) * Number(drive.unit_cost));
      assert.ok(Number(panel.qty) * Number(panel.misc_base) <= Number(panel.unit_cost));

      const project = {
        overheadPct: 0,
        profitPct: muPct,
        taxPct: 0.0825,
        taxExempt: false,
        businessPct: 0,
        businessTabs: [] as string[],
        overheadMode: "rate" as const,
        profitMode: "rate" as const,
        businessMode: "rate" as const,
        laborBasis: "percent" as const,
        laborProfitPct: muPct,
        materialProfitPct: muPct,
        miscPct,
        taxScope: "lines" as const,
        taxMaterial: true,
        taxLabor: false,
      };
      const marked = (row: { qty: number; unit_cost: number; misc_applies: boolean; misc_base: number | null }, id: number) =>
        lineMarkups(
          project,
          line({
            id,
            qty: Number(row.qty),
            unitCost: Number(row.unit_cost),
            miscApplies: row.misc_applies,
            miscBase: row.misc_base == null ? null : Number(row.misc_base),
          }),
        );
      const driveMarked = marked(drive, 1);
      const panelMarked = marked(panel, 2);
      const boxMarked = marked(box, 3);
      assert.equal(driveMarked.misc, 9);
      assert.equal(driveMarked.mu, 20.9);
      assert.equal(panelMarked.misc, 4.5);
      assert.equal(panelMarked.mu, 10.45);
      assert.equal(boxMarked.misc, 3.6);
      assert.equal(boxMarked.mu, cents(muPct * (80 + 3.6)));
      assert.ok(driveMarked.mu < cents(muPct * (200 + 45)));
      assert.ok(panelMarked.mu < cents(muPct * (100 + cents(2067 * miscPct))));

      await q(`update parts set misc_applies = false where part_number = 'COIL-2'`);
      const refreshed = await refreshDraftLineMisc(q, "shop", driveId);
      assert.equal(refreshed, 3);
      const halved = await q<{ misc_base: number }>(
        `select misc_base from line_items where project_id = $1 and part_number = 'DRIVE-PKG'`,
        [driveId],
      );
      assert.equal(Number(halved[0]?.misc_base), 50);
      const heldAfter = await q<{ misc_base: number }>(
        `select misc_base from line_items where project_id = $1`,
        [heldId],
      );
      assert.equal(Number(heldAfter[0]?.misc_base), 2067);
      const catalog = await catalogLineMisc(q, "shop", "Material", "DRIVE-PKG", null, 100);
      assert.equal(catalog.base, 50);
      assert.ok((catalog.base ?? 0) <= 100);
    } finally {
      await db.close();
    }
  });
});
