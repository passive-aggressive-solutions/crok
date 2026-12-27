import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import * as XLSX from "xlsx";
import { money } from "./money.ts";
import { computeTotals, lineMarkups } from "./totals.ts";
import { blockTypeKey, blockTypeMode, blockTypeName, priceAssemblyBlocks } from "./assembly-block-core.ts";
import {
  applyBlockPlan,
  cloneAssemblyBlock,
  createAssemblyBlock,
  refreshDraftBlockMisc,
  setAssemblyBlockLock,
  setAssemblyBlockMode,
  updateAssemblyBlock,
  applySheetPartDescriptions,
} from "./assembly-block-db.ts";
import { ASSEMBLY_BLOCK_LOCKED } from "./assembly-block-edit-core.ts";
import { catalogLineMisc } from "./misc-allowance.ts";
import { randomUUID } from "node:crypto";
import {
  ASSEMBLY_BLOCK_PARSER_REVISION,
  blockTypeCountText,
  blockTypeMatchSummary,
  emptyAssemblyGroups,
  isLaborRateLabel,
  parseAssemblySheet,
  parseAssemblyWorkbook,
  readLPartDescriptions,
  planAssemblyBlocks,
  skipAssemblySheet,
  type CatalogAssembly,
  type SheetGrid,
} from "./assembly-block-sheet.ts";
import {
  beginAssemblyBlockJob,
  clearAssemblyBlockPreview,
  latestAssemblyBlockJob,
  readAssemblyBlockJob,
  runAssemblyBlockParse,
  startAssemblyBlockParse,
} from "./assembly-block-job.ts";
import { installFileScan } from "./file-scan.ts";
import { ASSEMBLY_SYNC_EMPTY, assemblyDraftApplyNote, nextAssemblySync } from "./assembly-block-sync-core.ts";
import type { LineItem } from "./types.ts";

const root = join(import.meta.dirname, "../..");

function cell(value: string | number, formula?: string): XLSX.CellObject {
  if (formula) return { t: typeof value === "number" ? "n" : "s", v: value, f: formula };
  return typeof value === "number" ? { t: "n", v: value } : { t: "s", v: value };
}

function bookBytes(): Uint8Array {
  const skid: XLSX.WorkSheet = {
    "!ref": "A1:Q16",
    M4: cell(0.045, "RATES!B7"),
    A6: cell("Control Panel"),
    C7: cell("Part Number"),
    N7: cell("Price"),
    O7: cell("Misc Matl"),
    B8: cell(1),
    C8: cell("PANEL-1"),
    H8: cell("Panel supply"),
    N8: cell(20224),
    O8: cell(0, "B8*N8*P9"),
    A9: cell("MISC. MAT'L:"),
    P9: cell(0.045, "M$4"),
    L10: cell("TOTAL:"),
    A12: cell("Field Material"),
    C13: cell("Part Number"),
    N13: cell("Price"),
    O13: cell("Misc Matl"),
    B14: cell(1),
    C14: cell("FIELD-1"),
    D14: cell(0),
    H14: cell("Field cable"),
    N14: cell(50899.18),
    O14: cell(99999, "B14*N14*P15"),
    A15: cell("MISC. MAT'L:"),
    P15: cell(0, "0"),
    L16: cell("TOTAL:"),
  };
  const legacy: XLSX.WorkSheet = {
    "!ref": "A1:Q10",
    M4: cell(0),
    A6: cell("Control Panel"),
    C7: cell("Part Number"),
    N7: cell("Price"),
    O7: cell("Misc Matl"),
    B8: cell(1),
    C8: cell("OLD-1"),
    H8: cell("Old part"),
    N8: cell(10),
    A9: cell("MISC. MAT'L:"),
    P9: cell(0, "M$4"),
    L10: cell("TOTAL:"),
  };
  const spare: XLSX.WorkSheet = {
    "!ref": "A6:Q10",
    A6: cell("Control Panel"),
    C7: cell("Part Number"),
    N7: cell("Price"),
    O7: cell("Misc Matl"),
    B8: cell(1),
    C8: cell("NO-SUCH"),
    H8: cell("Loose part"),
    N8: cell(5),
    A9: cell("MISC. MAT'L:"),
    P9: cell(0, "0"),
    L10: cell("TOTAL:"),
  };
  const rates: XLSX.WorkSheet = { "!ref": "A1:B7", B7: cell(0.045) };
  const cover: XLSX.WorkSheet = { "!ref": "A1:A1", A1: cell("Notes") };
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, rates, "RATES");
  XLSX.utils.book_append_sheet(book, cover, "Cover");
  XLSX.utils.book_append_sheet(book, skid, "Pump skid");
  XLSX.utils.book_append_sheet(book, legacy, "Old skid");
  XLSX.utils.book_append_sheet(book, spare, "Spare kit");
  return new Uint8Array(XLSX.write(book, { type: "array", bookType: "xlsx" }));
}

function sectionBook(): Uint8Array {
  const ws: XLSX.WorkSheet = { "!ref": "A1:U400" };
  const put = (addr: string, value: XLSX.CellObject) => {
    ws[addr] = value;
  };
  put("M4", cell(0.045, "RATES!B7"));
  put("C400", cell("CP-100"));
  const blocks: { name: string; rate: "shop" | "zero"; part: string; formula?: string; afterTotal?: boolean }[] = [
    { name: "Control Panel", rate: "shop", part: "CP-100", formula: "C400" },
    { name: "Mimic", rate: "shop", part: "MM-200", afterTotal: true },
    { name: "PB Station", rate: "shop", part: "PB-1" },
    { name: "Modular J-Box", rate: "shop", part: "JB-1" },
    { name: "Field Material", rate: "zero", part: "FIELD-1" },
    { name: "Tees & Drops", rate: "zero", part: "TEE-1" },
    { name: "Motor Cables", rate: "zero", part: "MC-1" },
    { name: "Trunk Cables", rate: "zero", part: "TC-1" },
  ];
  let row = 6;
  for (const block of blocks) {
    put(`A${row}`, cell(block.name));
    put(`C${row + 1}`, cell("Part Number"));
    put(`N${row + 1}`, cell("Price"));
    put(`O${row + 1}`, cell("Misc Matl"));
    const partCell: XLSX.CellObject = block.formula ? { t: "s", f: block.formula } : cell(block.part);
    put(`C${row + 2}`, partCell);
    put(`B${row + 2}`, cell(1));
    put(`A${row + 3}`, cell("MISC. MAT'L:"));
    put(`P${row + 3}`, block.rate === "shop" ? cell(0.045, "M$4") : cell(0, "0"));
    put(`L${row + 4}`, cell("TOTAL:"));
    if (block.afterTotal) {
      put(`C${row + 5}`, cell("Eng"));
      put(`B${row + 5}`, cell("Adjust Hours"));
    }
    row += 6;
  }
  const bare: XLSX.WorkSheet = {
    "!ref": "A1:Q12",
    M4: cell(0.045, "RATES!B7"),
    A6: cell("Control Panel"),
    C7: cell("Part Number"),
    N7: cell("Price"),
    O7: cell("Misc Matl"),
    C8: cell("NO-SUCH"),
    A9: cell("MISC. MAT'L:"),
    P9: cell(0.045, "M$4"),
    L10: cell("TOTAL:"),
  };
  const listed: XLSX.WorkSheet = {
    "!ref": "A6:Q10",
    A6: cell("Control Panel"),
    C7: cell("Part Number"),
    N7: cell("Price"),
    O7: cell("Misc Matl"),
    C8: cell("CP-9"),
    A9: cell("MISC. MAT'L:"),
    P9: cell(0, "0"),
    L10: cell("TOTAL:"),
  };
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, ws, "Panel stand");
  XLSX.utils.book_append_sheet(book, bare, "Bare stand");
  XLSX.utils.book_append_sheet(book, listed, "PARTLIST");
  return new Uint8Array(XLSX.write(book, { type: "array", bookType: "xlsx" }));
}

/** Mimic parts sit after the total, use a slash the cleanup column removes, or sit in a shifted header. */
function mimicBook(): Uint8Array {
  const ws: XLSX.WorkSheet = { "!ref": "A1:U40" };
  const put = (addr: string, value: XLSX.CellObject) => {
    ws[addr] = value;
  };
  put("M4", cell(0.045, "RATES!B7"));
  put("A6", cell("Control Panel"));
  put("C7", cell("Part Number"));
  put("N7", cell("Price"));
  put("O7", cell("Misc Matl"));
  put("C8", cell("CP-100"));
  put("C9", cell("CP-101"));
  put("A10", cell("MISC. MAT'L:"));
  put("P10", cell(0.045, "M$4"));
  put("L11", cell("TOTAL:"));
  put("A13", cell("Mimic Panel"));
  put("C14", cell("Part Number"));
  put("N14", cell("Price"));
  put("O14", cell("Misc Matl"));
  put("C15", cell("ZZ-9"));
  put("C16", cell("MM/200"));
  put("U16", cell("MM200", 'TRIM(SUBSTITUTE(C16,"/",""))'));
  put("C17", cell("MM/201"));
  put("U17", cell("MM201", 'TRIM(SUBSTITUTE(C17,"/",""))'));
  put("A18", cell("MISC. MAT'L:"));
  put("P18", cell(0.045, "M$4"));
  put("L19", cell("TOTAL:"));
  put("C20", cell("Shop"));
  put("C21", cell("Eng"));
  put("B21", cell("Adjust Hours"));
  put("C22", cell("Debug"));
  put("C23", cell("Eng/Shop ratio"));
  put("C24", cell("Field/Eng ratio"));
  put("P22", cell("GRAND TOTAL MIMIC PANEL:"));
  put("A26", cell("Mimic Bus"));
  put("C27", cell("MB-10"));
  put("C30", cell("MIMIC"));
  put("E30", cell("Part Number"));
  put("P30", cell("Price"));
  put("Q30", cell("Misc Matl"));
  put("E31", cell("MB-20"));
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, ws, "Stand A");
  return new Uint8Array(XLSX.write(book, { type: "array", bookType: "xlsx" }));
}

describe("assembly block MISC", () => {
  it("prices a shop-rate block and a zero block from the line price", () => {
    const priced = priceAssemblyBlocks({
      unitCost: 71123.18,
      qty: 1,
      shopPct: 0.045,
      children: [
        { qty: 1, unitCost: 20224, miscApplies: true, blockKey: "panel" },
        { qty: 1, unitCost: 50899.18, miscApplies: true, blockKey: "field" },
      ],
      blocks: [
        { key: "panel", mode: "shop", pct: null },
        { key: "field", mode: "zero", pct: null },
      ],
    });
    assert.equal(priced.resolved, true);
    assert.equal(money(priced.misc), 910.08);
    assert.equal(money(priced.perUnit), 20224);
    const project = {
      overheadPct: 0,
      profitPct: 0.1,
      taxPct: 0,
      taxExempt: true,
      businessPct: 0,
      businessTabs: [] as string[],
      overheadMode: "rate" as const,
      profitMode: "rate" as const,
      businessMode: "rate" as const,
      laborBasis: "percent" as const,
      miscPct: 0.045,
      taxScope: "lines" as const,
      taxMaterial: false,
      taxLabor: false,
    };
    const line: LineItem = {
      id: 1,
      projectId: 1,
      section: "Material",
      partNumber: "SKID",
      description: "Pump skid",
      qty: 1,
      unit: "ea",
      unitCost: 71123.18,
      sortOrder: 0,
      miscApplies: true,
      miscBase: priced.perUnit,
      miscResolved: true,
    };
    const marked = lineMarkups(project, line);
    assert.equal(marked.misc, 910.08);
    assert.equal(marked.mu, money(0.1 * (71123.18 + 910.08)));
    assert.equal(marked.total, money(71123.18 + 910.08 + marked.mu));

    const quiet = priceAssemblyBlocks({
      unitCost: 150,
      qty: 1,
      shopPct: 0.045,
      children: [
        { qty: 1, unitCost: 100, miscApplies: true, blockKey: "a" },
        { qty: 1, unitCost: 50, miscApplies: true, blockKey: "b" },
      ],
      blocks: [
        { key: "a", mode: "zero", pct: null },
        { key: "b", mode: "zero", pct: null },
      ],
    });
    assert.equal(quiet.misc, 0);
    const quietLine = lineMarkups(project, { ...line, unitCost: 150, miscBase: 0, description: "Quiet skid" });
    assert.equal(quietLine.misc, 0);
    assert.equal(quietLine.total, money(150 * 1.1));

    const legacy = priceAssemblyBlocks({
      unitCost: 100,
      qty: 2,
      shopPct: 0.045,
      children: [
        { qty: 1, unitCost: 40, miscApplies: true, blockKey: null },
        { qty: 1, unitCost: 60, miscApplies: false, blockKey: null },
      ],
      blocks: [],
    });
    assert.equal(legacy.resolved, false);
    assert.equal(legacy.perUnit, 40);
  });

  it("uses shop-mode child cost, drops zero blocks, and leaves a supplied part out", () => {
    const project = {
      overheadPct: 0,
      profitPct: 0.1,
      taxPct: 0,
      taxExempt: true,
      businessPct: 0,
      businessTabs: [] as string[],
      overheadMode: "rate" as const,
      profitMode: "rate" as const,
      businessMode: "rate" as const,
      laborBasis: "percent" as const,
      miscPct: 0.045,
      taxScope: "lines" as const,
      taxMaterial: false,
      taxLabor: false,
    };
    const mixed = priceAssemblyBlocks({
      unitCost: 30000,
      qty: 1,
      shopPct: 0.045,
      children: [
        { qty: 1, unitCost: 19724, miscApplies: true, blockKey: "panel" },
        { qty: 1, unitCost: 8726.34, miscApplies: true, blockKey: "field" },
        { qty: 1, unitCost: 500, miscApplies: true, blockKey: "panel", supplied: true },
      ],
      blocks: [
        { key: "panel", mode: "shop", pct: null },
        { key: "field", mode: "zero", pct: null },
      ],
    });
    assert.equal(money(mixed.perUnit), 19724);
    assert.notEqual(money(mixed.perUnit), 28450.34);
    assert.equal(money(mixed.misc), money(19724 * 0.045));
    const quiet = priceAssemblyBlocks({
      unitCost: 1496.61,
      qty: 1,
      shopPct: 0.045,
      children: [{ qty: 1, unitCost: 1496.61, miscApplies: true, blockKey: "field" }],
      blocks: [{ key: "field", mode: "zero", pct: null }],
    });
    assert.equal(quiet.perUnit, 0);
    assert.equal(quiet.misc, 0);
    const rated = priceAssemblyBlocks({
      unitCost: 50,
      qty: 1,
      shopPct: 0.045,
      children: [{ qty: 2, unitCost: 100, miscApplies: true, blockKey: "custom" }],
      blocks: [{ key: "custom", mode: "rate", pct: 0.02 }],
    });
    assert.equal(money(rated.perUnit), money(200 * (0.02 / 0.045)));
    assert.equal(money(rated.misc), money(200 * 0.02));
    const kit = {
      id: 1,
      projectId: 1,
      section: "Material",
      partNumber: "KIT-1",
      description: "Panel kit",
      qty: 1,
      unit: "ea",
      unitCost: 30000,
      sortOrder: 0,
      miscApplies: true,
      miscBase: mixed.perUnit,
      miscResolved: true,
    };
    const cable = {
      ...kit,
      id: 2,
      partNumber: "CABLE-KIT",
      description: "Cable kit",
      unitCost: 1496.61,
      miscApplies: false,
      miscBase: quiet.perUnit,
    };
    const marked = lineMarkups(project, kit);
    assert.equal(marked.misc, money(19724 * 0.045));
    assert.equal(marked.mu, money(0.1 * (30000 + marked.misc)));
    assert.equal(lineMarkups(project, cable).misc, 0);
    const fresh = computeTotals(project, [kit, cable], []);
    const stale = computeTotals(project, [{ ...kit, miscBase: 28450.34 }, { ...cable, miscBase: 1496.61, miscApplies: true }], []);
    assert.equal(fresh.misc, marked.misc);
    assert.ok(stale.misc != null && fresh.misc != null && fresh.misc < stale.misc);
    assert.ok(stale.profit != null && fresh.profit != null && fresh.profit < stale.profit);
  });

  it("reads block rates from formulas and does not guess a tab", async () => {
    const parsed = await parseAssemblyWorkbook(bookBytes());
    assert.ok(parsed.skipped.includes("RATES"));
    assert.ok(parsed.skipped.includes("Cover"));
    const skid = parsed.tabs.find((tab) => tab.name === "Pump skid");
    assert.ok(skid);
    assert.equal(skid.blocks[0]?.mode, "shop");
    assert.equal(skid.blocks[1]?.mode, "zero");
    assert.equal(skid.blocks[1]?.parts[0]?.partNumber, "FIELD-1");
    const old = parsed.tabs.find((tab) => tab.name === "Old skid");
    assert.equal(old?.blocks[0]?.mode, "zero");
    const catalog: CatalogAssembly[] = [
      {
        id: 1,
        partNumber: "SKID",
        name: "Pump skid",
        members: [{ partNumber: "PANEL-1" }, { partNumber: "FIELD-1" }],
      },
    ];
    const plan = planAssemblyBlocks(parsed.tabs, parsed.skipped, catalog);
    assert.deepEqual(plan.assemblies.map((row) => row.name), ["Pump skid"]);
    assert.deepEqual(plan.unmatchedTabs.sort(), ["Old skid", "Spare kit"]);
    assert.deepEqual(plan.assemblies[0]?.unknownParts, []);
    assert.equal(plan.assemblies[0]?.blocks[0]?.mode, "shop");
    assert.equal(plan.assemblies[0]?.blocks[1]?.mode, "zero");
    assert.equal(plan.assemblies[0]?.matchedCount, 2);
    assert.equal(plan.assemblies[0]?.unmatchedCount, 0);
    assert.equal(plan.assemblies[0]?.blocks[0]?.parts.length, 1);
  });

  it("applies the plan to drafts and leaves a published line", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    const q = async <T>(text: string, params: unknown[] = []) => (await db.query<T>(text, params)).rows;
    const dir = join(root, "migrations");
    try {
      for (const name of readdirSync(dir).filter((file) => file.endsWith(".sql")).sort()) {
        if (name === "0214_assembly_block_misc.sql") continue;
        await db.exec(readFileSync(join(dir, name), "utf8"));
      }
      await db.exec(`
        insert into parts (user_id, part_number, description, section, unit, unit_cost, is_assembly, misc_applies) values
          ('shop', 'PANEL-1', 'Panel supply', 'Material', 'ea', 20224, false, true),
          ('shop', 'FIELD-1', 'Field cable', 'Material', 'ea', 50899.18, false, true),
          ('shop', 'SKID', 'Pump skid', 'Material', 'ea', 71123.18, true, false),
          ('shop', 'VFD-1', 'Drive unit', 'Material', 'ea', 100, false, true);
      `);
      const ids = await q<{ id: number; part_number: string }>(`select id, part_number from parts`);
      const idOf = (part: string) => Number(ids.find((row) => row.part_number === part)?.id);
      await q(
        `insert into assembly_members (user_id, assembly_id, component_id, qty) values ($1, $2, $3, 1), ($1, $2, $4, 1)`,
        ["shop", idOf("SKID"), idOf("PANEL-1"), idOf("FIELD-1")],
      );
      const sql = readFileSync(join(dir, "0214_assembly_block_misc.sql"), "utf8");
      assert.match(sql, /bid_state = 'draft'/);
      assert.match(sql, /status = 'estimate'/);
      await db.exec(sql);
      await db.exec(sql);
      const types = await q<{ name: string; mode: string }>(
        `select name, mode from assembly_block_types where user_id = 'shop' order by name`,
      );
      assert.equal(types.find((row) => row.name === "Control Panel")?.mode, "shop");
      assert.equal(types.find((row) => row.name === "Field Material")?.mode, "zero");
      assert.equal(types.length, 8);
      const draft = await q<{ id: number }>(
        `insert into projects (
           user_id, year, seq, number, name, client, description, status,
           overhead_pct, profit_pct, tax_pct, tax_exempt, misc_pct, bid_state
         ) values ('shop', 2026, 1, 'E-OPEN', 'Skid', 'Sample', 'Scope', 'estimate', 0, 0.1, 0, true, 0.045, 'draft')
         returning id`,
      );
      const held = await q<{ id: number }>(
        `insert into projects (
           user_id, year, seq, number, name, client, description, status,
           overhead_pct, profit_pct, tax_pct, tax_exempt, misc_pct, bid_state
         ) values ('shop', 2026, 2, 'E-HELD', 'Skid', 'Sample', 'Scope', 'estimate', 0, 0.1, 0, true, 0.045, 'draft')
         returning id`,
      );
      const draftId = Number(draft[0]?.id);
      const heldId = Number(held[0]?.id);
      await q(
        `insert into line_items (
           user_id, project_id, section, part_number, description, qty, unit, unit_cost, misc_applies, misc_base
         ) values
           ('shop', $1, 'Material', 'SKID', 'Pump skid', 1, 'ea', 71123.18, true, 71123.18),
           ('shop', $1, 'Material', 'VFD-1', 'Drive unit', 1, 'ea', 100, true, 100),
           ('shop', $2, 'Material', 'SKID', 'Pump skid', 1, 'ea', 71123.18, true, 71123.18)`,
        [draftId, heldId],
      );
      await q(`update projects set bid_state = 'published' where id = $1`, [heldId]);
      const changed = await applyBlockPlan(q, "shop", "chief", {
        assemblies: [
          {
            assemblyId: idOf("SKID"),
            name: "Pump skid",
            blocks: [
              { name: "Control Panel", mode: "shop", pct: null, parts: ["PANEL-1"] },
              { name: "Field Material", mode: "zero", pct: null, parts: ["FIELD-1"] },
            ],
            unknownParts: ["NO-SUCH"],
            missingMembers: [],
            matchedCount: 2,
            unmatchedCount: 0,
          },
        ],
        unmatchedTabs: ["Spare kit"],
        skippedTabs: ["RATES"],
        junkTabs: [],
        unknownRates: [],
      });
      assert.equal(changed.blocks, 2);
      assert.equal(changed.draftLines, 1);
      assert.equal(changed.publishedSkipped, 1);
      const again = await applyBlockPlan(q, "shop", "chief", {
        assemblies: [
          {
            assemblyId: idOf("SKID"),
            name: "Pump skid",
            blocks: [
              { name: "Control Panel", mode: "shop", pct: null, parts: ["PANEL-1"] },
              { name: "Field Material", mode: "zero", pct: null, parts: ["FIELD-1"] },
            ],
            unknownParts: [],
            missingMembers: [],
            matchedCount: 2,
            unmatchedCount: 0,
          },
        ],
        unmatchedTabs: [],
        skippedTabs: [],
        junkTabs: [],
        unknownRates: [],
      });
      assert.equal(again.blocks, 2);
      assert.equal(again.draftLines, 1);
      assert.equal(again.publishedSkipped, 1);
      const lines = await q<{ project_id: number; part_number: string; misc_base: number | null; misc_resolved: boolean }>(
        `select project_id, part_number, misc_base, misc_resolved from line_items`,
      );
      const draftLine = lines.find((row) => Number(row.project_id) === draftId && row.part_number === "SKID");
      const plainLine = lines.find((row) => Number(row.project_id) === draftId && row.part_number === "VFD-1");
      const heldLine = lines.find((row) => Number(row.project_id) === heldId);
      assert.equal(draftLine?.misc_resolved, true);
      assert.equal(money(Number(draftLine?.misc_base)), 20224);
      const marked = lineMarkups(
        {
          overheadPct: 0,
          profitPct: 0.1,
          taxPct: 0,
          taxExempt: true,
          businessPct: 0,
          businessTabs: [],
          overheadMode: "rate",
          profitMode: "rate",
          businessMode: "rate",
          laborBasis: "percent",
          miscPct: 0.045,
          taxScope: "lines",
          taxMaterial: false,
          taxLabor: false,
        },
        {
          id: 1,
          projectId: draftId,
          section: "Material",
          partNumber: "SKID",
          description: "Pump skid",
          qty: 1,
          unit: "ea",
          unitCost: 71123.18,
          sortOrder: 0,
          miscApplies: true,
          miscBase: Number(draftLine?.misc_base),
          miscResolved: true,
        },
      );
      assert.equal(marked.misc, 910.08);
      assert.equal(plainLine?.misc_resolved, false);
      assert.equal(plainLine?.misc_base, null);
      assert.equal(heldLine?.misc_resolved, false);
      assert.equal(Number(heldLine?.misc_base), 71123.18);
      const audit = await q<{ block_name: string; new_mode: string }>(
        `select block_name, new_mode from assembly_block_audit order by id`,
      );
      assert.equal(audit.length, 2);
      assert.equal(audit[0]?.new_mode, "shop");
      const server = readFileSync(join(root, "src/lib/assembly-block.ts"), "utf8");
      assert.match(server, /assertCanEditMiscFlag/);
      assert.match(server, /commitMajorStep/);
      assert.match(server, /assembly\.blocks/);
      assert.match(server, /ESTIMATING_MAX_BYTES/);
      assert.match(server, /startAssemblyBlockParse/);
      assert.match(server, /commitMajorStep/);
      const job = readFileSync(join(root, "src/lib/assembly-block-job.ts"), "utf8");
      assert.match(job, /void runAssemblyBlockParse/);
      assert.match(job, /requireCleanUploadRetry/);
      const panel = readFileSync(join(root, "src/components/assembly-block-sync.tsx"), "utf8");
      assert.match(panel, /nextAssemblySync\(finished\)/);
      assert.match(panel, /role="alert"/);
      assert.match(panel, /Discard preview/);
      assert.match(panel, /majorCommitNote\(/);
      assert.match(panel, /assemblyDraftApplyNote\(/);
    } finally {
      await db.close();
    }
  });

  it("recomputes a stale draft base from block modes and leaves a published line", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    const q = async <T>(text: string, params: unknown[] = []) => (await db.query<T>(text, params)).rows;
    const dir = join(root, "migrations");
    try {
      for (const name of readdirSync(dir).filter((file) => file.endsWith(".sql")).sort()) {
        await db.exec(readFileSync(join(dir, name), "utf8"));
      }
      await db.exec(`
        insert into parts (user_id, part_number, description, section, unit, unit_cost, is_assembly, misc_applies) values
          ('shop', 'SHOP-1', 'Panel part', 'Material', 'ea', 19724, false, true),
          ('shop', 'ZERO-1', 'Field part', 'Material', 'ea', 8726.34, false, true),
          ('shop', 'GIFT-1', 'Supplied part', 'Material', 'ea', 500, false, true),
          ('shop', 'CABLE-1', 'Cable part', 'Material', 'ea', 1496.61, false, true),
          ('shop', 'KIT-1', 'Panel kit', 'Material', 'ea', 30000, true, false),
          ('shop', 'CABLE-KIT', 'Cable kit', 'Material', 'ea', 1496.61, true, false);
      `);
      const ids = await q<{ id: number; part_number: string }>(`select id, part_number from parts`);
      const idOf = (part: string) => Number(ids.find((row) => row.part_number === part)?.id);
      await q(
        `insert into assembly_members (user_id, assembly_id, component_id, qty, customer_supplied) values
           ($1, $2, $3, 1, false),
           ($1, $2, $4, 1, false),
           ($1, $2, $5, 1, true),
           ($1, $6, $7, 1, false)`,
        ["shop", idOf("KIT-1"), idOf("SHOP-1"), idOf("ZERO-1"), idOf("GIFT-1"), idOf("CABLE-KIT"), idOf("CABLE-1")],
      );
      const draft = await q<{ id: number }>(
        `insert into projects (
           user_id, year, seq, number, name, client, description, status,
           overhead_pct, profit_pct, tax_pct, tax_exempt, misc_pct, bid_state
         ) values ('shop', 2026, 3, 'E-DRAFT', 'Kit', 'Sample', 'Scope', 'estimate', 0, 0.1, 0, true, 0.045, 'draft')
         returning id`,
      );
      const sent = await q<{ id: number }>(
        `insert into projects (
           user_id, year, seq, number, name, client, description, status,
           overhead_pct, profit_pct, tax_pct, tax_exempt, misc_pct, bid_state
         ) values ('shop', 2026, 4, 'E-SENT', 'Kit', 'Sample', 'Scope', 'estimate', 0, 0.1, 0, true, 0.045, 'draft')
         returning id`,
      );
      const draftId = Number(draft[0]?.id);
      const sentId = Number(sent[0]?.id);
      await q(
        `insert into line_items (
           user_id, project_id, section, part_number, description, qty, unit, unit_cost, misc_applies, misc_base
         ) values
           ('shop', $1, 'Material', 'KIT-1', 'Panel kit', 1, 'ea', 30000, true, 28450.34),
           ('shop', $1, 'Material', 'CABLE-KIT', 'Cable kit', 1, 'ea', 1496.61, true, 1496.61),
           ('shop', $2, 'Material', 'KIT-1', 'Panel kit', 1, 'ea', 30000, true, 28450.34)`,
        [draftId, sentId],
      );
      await q(`update projects set bid_state = 'published' where id = $1`, [sentId]);
      const applied = await applyBlockPlan(q, "shop", "chief", {
        assemblies: [
          {
            assemblyId: idOf("KIT-1"),
            name: "Panel kit",
            blocks: [
              { name: "Control Panel", mode: "shop", pct: null, parts: ["SHOP-1", "GIFT-1"] },
              { name: "Field Material", mode: "zero", pct: null, parts: ["ZERO-1"] },
            ],
            unknownParts: [],
            missingMembers: [],
            matchedCount: 3,
            unmatchedCount: 0,
          },
          {
            assemblyId: idOf("CABLE-KIT"),
            name: "Cable kit",
            blocks: [{ name: "Field Material", mode: "zero", pct: null, parts: ["CABLE-1"] }],
            unknownParts: [],
            missingMembers: [],
            matchedCount: 1,
            unmatchedCount: 0,
          },
        ],
        unmatchedTabs: [],
        skippedTabs: [],
        junkTabs: [],
        unknownRates: [],
      });
      assert.equal(applied.draftLines, 2);
      assert.equal(applied.publishedSkipped, 1);
      const lines = await q<{ project_id: number; part_number: string; misc_base: number | null; misc_resolved: boolean }>(
        `select project_id, part_number, misc_base, misc_resolved from line_items`,
      );
      const on = (projectId: number, part: string) =>
        lines.find((row) => Number(row.project_id) === projectId && row.part_number === part);
      const kit = on(draftId, "KIT-1");
      const cable = on(draftId, "CABLE-KIT");
      const held = on(sentId, "KIT-1");
      assert.equal(money(Number(kit?.misc_base)), 19724);
      assert.equal(Number(cable?.misc_base), 0);
      assert.equal(cable?.misc_resolved, true);
      assert.equal(Number(held?.misc_base), 28450.34);
      const bought = await catalogLineMisc(q, "shop", "Material", "KIT-1", null, 30000, 0.045);
      assert.equal(money(Number(bought.base)), 19724);
      const project = {
        overheadPct: 0,
        profitPct: 0.1,
        taxPct: 0,
        taxExempt: true,
        businessPct: 0,
        businessTabs: [] as string[],
        overheadMode: "rate" as const,
        profitMode: "rate" as const,
        businessMode: "rate" as const,
        laborBasis: "percent" as const,
        miscPct: 0.045,
        taxScope: "lines" as const,
        taxMaterial: false,
        taxLabor: false,
      };
      const kitLine = {
        id: 1,
        projectId: draftId,
        section: "Material",
        partNumber: "KIT-1",
        description: "Panel kit",
        qty: 1,
        unit: "ea",
        unitCost: 30000,
        sortOrder: 0,
        miscApplies: true,
        miscBase: Number(kit?.misc_base),
        miscResolved: true,
      };
      const cableLine = {
        ...kitLine,
        id: 2,
        partNumber: "CABLE-KIT",
        description: "Cable kit",
        unitCost: 1496.61,
        miscApplies: false,
        miscBase: Number(cable?.misc_base),
      };
      const fresh = computeTotals(project, [kitLine, cableLine], []);
      const stale = computeTotals(
        project,
        [
          { ...kitLine, miscBase: 28450.34 },
          { ...cableLine, miscBase: 1496.61, miscApplies: true },
        ],
        [],
      );
      assert.equal(fresh.misc, money(19724 * 0.045));
      assert.equal(lineMarkups(project, cableLine).misc, 0);
      assert.ok(stale.misc != null && fresh.misc != null && fresh.misc < stale.misc);
      assert.ok(stale.profit != null && fresh.profit != null && fresh.profit < stale.profit);
      await q(`update parts set unit_cost = 100 where part_number = 'SHOP-1'`);
      const refreshed = await refreshDraftBlockMisc(q, "shop", draftId);
      assert.ok(refreshed >= 2);
      const afterBom = await q<{ misc_base: number }>(
        `select misc_base from line_items where project_id = $1 and part_number = 'KIT-1'`,
        [draftId],
      );
      assert.equal(Number(afterBom[0]?.misc_base), 100);
      const heldAfter = await q<{ misc_base: number }>(
        `select misc_base from line_items where project_id = $1`,
        [sentId],
      );
      assert.equal(Number(heldAfter[0]?.misc_base), 28450.34);
    } finally {
      await db.close();
    }
  });

  it("backfills draft bases and leaves a published revision", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    const q = async <T>(text: string, params: unknown[] = []) => (await db.query<T>(text, params)).rows;
    const dir = join(root, "migrations");
    const sql = readFileSync(join(dir, "0221_assembly_misc_base_refresh.sql"), "utf8");
    assert.match(sql, /bid_state = 'draft'/);
    assert.match(sql, /0156 is reserved/);
    assert.match(sql, /0178 is unused/);
    try {
      for (const name of readdirSync(dir).filter((file) => file.endsWith(".sql") && file < "0221").sort()) {
        await db.exec(readFileSync(join(dir, name), "utf8"));
      }
      await db.exec(`
        insert into parts (user_id, part_number, description, section, unit, unit_cost, is_assembly, misc_applies) values
          ('shop', 'SHOP-1', 'Panel part', 'Material', 'ea', 19724, false, true),
          ('shop', 'ZERO-1', 'Field part', 'Material', 'ea', 8726.34, false, true),
          ('shop', 'GIFT-1', 'Supplied part', 'Material', 'ea', 500, false, true),
          ('shop', 'CABLE-1', 'Cable part', 'Material', 'ea', 5504.43, false, true),
          ('shop', 'KIT-1', 'Panel kit', 'Material', 'ea', 30000, true, false),
          ('shop', 'CABLE-KIT', 'Cable kit', 'Material', 'ea', 5504.43, true, false);
      `);
      const ids = await q<{ id: number; part_number: string }>(`select id, part_number from parts`);
      const idOf = (part: string) => Number(ids.find((row) => row.part_number === part)?.id);
      await q(
        `insert into assembly_members (user_id, assembly_id, component_id, qty, customer_supplied) values
           ($1, $2, $3, 1, false),
           ($1, $2, $4, 1, false),
           ($1, $2, $5, 1, true),
           ($1, $6, $7, 1, false)`,
        ["shop", idOf("KIT-1"), idOf("SHOP-1"), idOf("ZERO-1"), idOf("GIFT-1"), idOf("CABLE-KIT"), idOf("CABLE-1")],
      );
      const panel = await q<{ id: number }>(
        `insert into assembly_blocks (user_id, assembly_id, name, mode) values ('shop', $1, 'Control Panel', 'shop') returning id`,
        [idOf("KIT-1")],
      );
      const field = await q<{ id: number }>(
        `insert into assembly_blocks (user_id, assembly_id, name, mode) values ('shop', $1, 'Field Material', 'zero') returning id`,
        [idOf("KIT-1")],
      );
      const cableBlock = await q<{ id: number }>(
        `insert into assembly_blocks (user_id, assembly_id, name, mode) values ('shop', $1, 'Field Material', 'zero') returning id`,
        [idOf("CABLE-KIT")],
      );
      await q(`update assembly_members set block_id = $1 where component_id = $2`, [panel[0]?.id, idOf("SHOP-1")]);
      await q(`update assembly_members set block_id = $1 where component_id = $2`, [panel[0]?.id, idOf("GIFT-1")]);
      await q(`update assembly_members set block_id = $1 where component_id = $2`, [field[0]?.id, idOf("ZERO-1")]);
      await q(`update assembly_members set block_id = $1 where component_id = $2`, [cableBlock[0]?.id, idOf("CABLE-1")]);
      const draft = await q<{ id: number }>(
        `insert into projects (
           user_id, year, seq, number, name, client, description, status,
           overhead_pct, profit_pct, tax_pct, tax_exempt, misc_pct, bid_state
         ) values ('shop', 2026, 5, 'E-OPEN', 'Kit', 'Sample', 'Scope', 'estimate', 0, 0.1, 0, true, 0.045, 'draft')
         returning id`,
      );
      const sent = await q<{ id: number }>(
        `insert into projects (
           user_id, year, seq, number, name, client, description, status,
           overhead_pct, profit_pct, tax_pct, tax_exempt, misc_pct, bid_state
         ) values ('shop', 2026, 6, 'E-HELD', 'Kit', 'Sample', 'Scope', 'estimate', 0, 0.1, 0, true, 0.045, 'draft')
         returning id`,
      );
      await q(
        `insert into line_items (
           user_id, project_id, section, part_number, description, qty, unit, unit_cost, misc_applies, misc_base
         ) values
           ('shop', $1, 'Material', 'KIT-1', 'Panel kit', 1, 'ea', 30000, true, 28450.34),
           ('shop', $1, 'Material', 'CABLE-KIT', 'Cable kit', 1, 'ea', 5504.43, true, 5504.43),
           ('shop', $2, 'Material', 'KIT-1', 'Panel kit', 1, 'ea', 30000, true, 28450.34)`,
        [draft[0]?.id, sent[0]?.id],
      );
      await q(`update projects set bid_state = 'published' where id = $1`, [sent[0]?.id]);
      await db.exec(sql);
      await db.exec(sql);
      const lines = await q<{ project_id: number; part_number: string; misc_base: number }>(
        `select project_id, part_number, misc_base from line_items order by project_id, part_number`,
      );
      const base = (projectId: number, part: string) =>
        Number(lines.find((row) => Number(row.project_id) === Number(projectId) && row.part_number === part)?.misc_base);
      assert.equal(base(Number(draft[0]?.id), "KIT-1"), 19724);
      assert.equal(base(Number(draft[0]?.id), "CABLE-KIT"), 0);
      assert.equal(base(Number(sent[0]?.id), "KIT-1"), 28450.34);
    } finally {
      await db.close();
    }
  });

  it("shows an error when the finish response is empty or timed out", () => {
    assert.equal(assemblyDraftApplyNote({ draftLines: 2, publishedSkipped: 0 }), "Updated 2 draft lines.");
    assert.equal(
      assemblyDraftApplyNote({ draftLines: 2, publishedSkipped: 0, descriptions: 3 }),
      "Updated 2 draft lines. Restored 3 descriptions that were the letter L.",
    );
    assert.equal(
      assemblyDraftApplyNote({ draftLines: 2, publishedSkipped: 0, descriptions: 1, lineDescriptions: 2 }),
      "Updated 2 draft lines. Restored 1 description that was the letter L. Restored 2 line descriptions that were the letter L.",
    );
    assert.equal(
      assemblyDraftApplyNote({ draftLines: 1, publishedSkipped: 1 }),
      "Updated 1 draft line. The current revision is published. Create a new revision to take the change.",
    );
    const empty = nextAssemblySync(undefined);
    assert.equal(empty.kind, "error");
    if (empty.kind === "error") assert.equal(empty.message, ASSEMBLY_SYNC_EMPTY);
    const blank = nextAssemblySync({});
    assert.equal(blank.kind, "error");
    const timed = nextAssemblySync(undefined, new Error("This request took too long. Ref ab12."));
    assert.equal(timed.kind, "error");
    if (timed.kind === "error") assert.match(timed.message, /took too long/);
    const quiet = nextAssemblySync({ id: "7d0b6a2e-1c3f-4a8e-9b21-6c5d4e3f2a10", bytes: 0 });
    assert.equal(quiet.kind, "error");
    const running = nextAssemblySync({ id: "7d0b6a2e-1c3f-4a8e-9b21-6c5d4e3f2a10", state: "running", sheetsDone: 2, sheetsTotal: 9 });
    assert.equal(running.kind, "wait");
    if (running.kind === "wait") assert.equal(running.sheetsDone, 2);
    const failed = nextAssemblySync({ id: "7d0b6a2e-1c3f-4a8e-9b21-6c5d4e3f2a10", state: "failed", message: "Could not read that workbook." });
    assert.equal(failed.kind, "error");
    assert.equal(skipAssemblySheet("PARTLIST", 100), true);
    assert.equal(skipAssemblySheet("Rates", 20), true);
    assert.equal(skipAssemblySheet("Panel stand", 100), false);
    assert.equal(skipAssemblySheet("Panel stand", 4 * 1024 * 1024), true);
  });

  it("maps formula and dashed part rows onto catalog members", async () => {
    const parsed = await parseAssemblyWorkbook(sectionBook());
    assert.ok(parsed.skipped.includes("PARTLIST"));
    assert.equal(parsed.tabs.some((tab) => tab.name === "PARTLIST"), false);
    const stand = parsed.tabs.find((tab) => tab.name === "Panel stand");
    assert.ok(stand);
    const names = ["Control Panel", "Mimic", "PB Station", "Modular J-Box", "Field Material", "Tees & Drops", "Motor Cables", "Trunk Cables"];
    assert.deepEqual(stand.blocks.map((block) => block.name), names);
    for (const block of stand.blocks) assert.ok(block.parts.length > 0, block.name);
    assert.equal(stand.blocks[0]?.mode, "shop");
    assert.equal(stand.blocks[0]?.parts[0]?.partNumber, "CP-100");
    assert.equal(stand.blocks[1]?.parts[0]?.partNumber, "MM-200");
    assert.equal(stand.blocks[4]?.mode, "zero");
    assert.equal(stand.blocks[7]?.mode, "zero");
    const catalog: CatalogAssembly[] = [
      {
        id: 7,
        partNumber: "STAND",
        name: "Panel stand",
        members: [
          { partNumber: "CP100" },
          { partNumber: "MM200" },
          { partNumber: "PB1" },
          { partNumber: "JB1" },
          { partNumber: "FIELD-1" },
          { partNumber: "TEE1" },
          { partNumber: "MC1" },
          { partNumber: "TC1" },
          { partNumber: "LEFT-1" },
        ],
      },
      { id: 8, partNumber: "BARE", name: "Bare stand", members: [{ partNumber: "OTHER-1" }] },
    ];
    const plan = planAssemblyBlocks(parsed.tabs, parsed.skipped, catalog);
    const ready = plan.assemblies.find((row) => row.name === "Panel stand");
    assert.ok(ready);
    assert.equal(ready.matchedCount, 8);
    assert.equal(ready.unmatchedCount, 1);
    assert.deepEqual(ready.missingMembers, ["LEFT-1"]);
    assert.deepEqual(
      ready.blocks.map((block) => block.parts[0]),
      ["CP100", "MM200", "PB1", "JB1", "FIELD-1", "TEE1", "MC1", "TC1"],
    );
    const bare = plan.assemblies.find((row) => row.name === "Bare stand");
    assert.equal(bare?.matchedCount, 0);
    assert.equal(bare?.unmatchedCount, 1);
    assert.equal(bare?.blocks[0]?.parts.length, 0);
  });

  it("returns a running job, then the preview, and resumes the pending row", async () => {
    installFileScan(async () => "clean");
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    const q = async <T>(text: string, params: unknown[] = []) => (await db.query<T>(text, params)).rows;
    const dir = join(root, "migrations");
    try {
      for (const name of readdirSync(dir).filter((file) => file.endsWith(".sql")).sort()) {
        await db.exec(readFileSync(join(dir, name), "utf8"));
      }
      await db.exec(`
        insert into parts (user_id, part_number, description, section, unit, unit_cost, is_assembly) values
          ('shop', 'CP100', 'Panel part', 'Material', 'ea', 10, false),
          ('shop', 'MM200', 'Mimic part', 'Material', 'ea', 10, false),
          ('shop', 'PB1', 'Station part', 'Material', 'ea', 10, false),
          ('shop', 'JB1', 'Box part', 'Material', 'ea', 10, false),
          ('shop', 'FIELD-1', 'Field part', 'Material', 'ea', 10, false),
          ('shop', 'TEE1', 'Tee part', 'Material', 'ea', 10, false),
          ('shop', 'MC1', 'Motor part', 'Material', 'ea', 10, false),
          ('shop', 'TC1', 'Trunk part', 'Material', 'ea', 10, false),
          ('shop', 'LEFT-1', 'Left off', 'Material', 'ea', 10, false),
          ('shop', 'OTHER-1', 'Other part', 'Material', 'ea', 10, false),
          ('shop', 'STAND', 'Panel stand', 'Material', 'ea', 80, true),
          ('shop', 'BARE', 'Bare stand', 'Material', 'ea', 10, true);
      `);
      const ids = await q<{ id: number; part_number: string }>(`select id, part_number from parts where user_id = 'shop'`);
      const idOf = (part: string) => Number(ids.find((row) => row.part_number === part)?.id);
      const members = ["CP100", "MM200", "PB1", "JB1", "FIELD-1", "TEE1", "MC1", "TC1", "LEFT-1"];
      for (const part of members) {
        await q(
          `insert into assembly_members (user_id, assembly_id, component_id, qty) values ('shop', $1, $2, 1)`,
          [idOf("STAND"), idOf(part)],
        );
      }
      await q(
        `insert into assembly_members (user_id, assembly_id, component_id, qty) values ('shop', $1, $2, 1)`,
        [idOf("BARE"), idOf("OTHER-1")],
      );
      const uploadId = randomUUID();
      const bytes = Buffer.from(sectionBook());
      await q(
        `insert into assembly_block_uploads (id, shop_id, seq, total, filename, bytes) values ($1, 'shop', 0, 1, 'blocks.xlsx', $2)`,
        [uploadId, bytes],
      );
      await q(
        `insert into assembly_block_previews (id, shop_id, actor_id, plan, status, created_at, expires_at)
         values ('00000000-0000-4000-8000-000000000099', 'shop', 'chief', '{"assemblies":[]}'::jsonb, 'ready', now() - interval '30 days', now() - interval '1 day')`,
      );
      await beginAssemblyBlockJob(q, "shop", "chief", uploadId);
      let release = () => {};
      const gate = new Promise<void>((resolve) => {
        release = () => resolve();
      });
      const done = runAssemblyBlockParse(q, "shop", "chief", uploadId, { wait: gate });
      await new Promise((resolve) => setImmediate(resolve));
      const running = await readAssemblyBlockJob(q, "shop", uploadId);
      assert.equal(running?.state, "running");
      release();
      await done;
      const ready = await readAssemblyBlockJob(q, "shop", uploadId);
      assert.equal(ready?.state, "ready");
      if (ready?.state !== "ready") return;
      const stand = ready.plan.assemblies.find((row) => row.name === "Panel stand");
      assert.ok(stand);
      assert.equal(stand.matchedCount, 8);
      assert.ok(stand.blocks.every((block) => block.parts.length > 0));
      const left = await q<{ n: number }>(
        `select count(*)::int as n from assembly_block_uploads where id = $1`,
        [uploadId],
      );
      assert.equal(Number(left[0]?.n), 0);
      const pending = await latestAssemblyBlockJob(q, "shop");
      assert.equal(pending?.state, "ready");
      assert.equal(pending && "id" in pending ? pending.id : "", uploadId);
      assert.equal(ready.plan.revision, ASSEMBLY_BLOCK_PARSER_REVISION);
      await q(
        `insert into assembly_block_uploads (id, shop_id, seq, total, filename, bytes) values ($1, 'shop', 0, 1, 'blocks.xlsx', $2)`,
        [uploadId, bytes],
      );
      await q(
        `update assembly_block_previews set status = 'ready', plan = '{"assemblies":[],"revision":1}'::jsonb where id = $1`,
        [uploadId],
      );
      const restarted = await startAssemblyBlockParse(q, "shop", "chief", uploadId);
      assert.equal(restarted.state, "running");
      let replay: Awaited<ReturnType<typeof readAssemblyBlockJob>> = null;
      for (let i = 0; i < 40; i += 1) {
        replay = await readAssemblyBlockJob(q, "shop", uploadId);
        if (replay?.state !== "running") break;
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      assert.equal(replay?.state, "ready");
      if (replay?.state === "ready") assert.equal(replay.plan.revision, ASSEMBLY_BLOCK_PARSER_REVISION);
      await clearAssemblyBlockPreview(q, "shop", uploadId);
      const gone = await q<{ id: string }>(`select id from assembly_block_previews where id = $1`, [uploadId]);
      assert.equal(gone.length, 0);
      await q(
        `insert into assembly_block_previews (id, shop_id, actor_id, plan, status, expires_at)
         values ('00000000-0000-4000-8000-000000000088', 'shop', 'chief', '{"assemblies":[]}'::jsonb, 'ready', now() + interval '1 day')`,
      );
      const stale = await latestAssemblyBlockJob(q, "shop");
      assert.equal(stale, null);
      const staleRead = await readAssemblyBlockJob(q, "shop", "00000000-0000-4000-8000-000000000088");
      assert.equal(staleRead?.state, "failed");
    } finally {
      installFileScan(null);
      await db.close();
    }
  });

  it("reads a zero cell as 0% and a blank field section from the block type", () => {
    assert.equal(blockTypeKey("FIELD MATERIAL SECTION"), blockTypeKey("Field Material"));
    assert.equal(blockTypeKey("TEES & DROPS SECTION"), blockTypeKey("Tees and Drops"));
    assert.equal(blockTypeMode("MOTOR CABLES SECTION"), "zero");
    assert.equal(blockTypeMode("TRUNK CABLES SECTION"), "zero");
    assert.equal(blockTypeMode("Control Panel"), "shop");
    assert.equal(blockTypeMode("CONTROL PANEL EQUIPMENT SECTION"), "shop");
    assert.equal(blockTypeMode("MIMIC MATERIAL SECTION"), "shop");
    assert.equal(blockTypeMode("ECPL CONTROL PANEL EQUIPMENT SECTION"), "shop");
    const cell = (value: string | number | null, formula?: string) => ({ formula: formula ?? null, value });
    const sheet: SheetGrid = {
      name: "Panel stand",
      maxRow: 16,
      cell(row, col) {
        const at: Record<string, { formula: string | null; value: string | number | null }> = {
          "4:13": cell(0.045, "RATES!B7"),
          "6:1": cell("FIELD MATERIAL SECTION"),
          "7:3": cell("Part Number"),
          "7:14": cell("Price"),
          "7:15": cell("Misc Matl"),
          "8:3": cell("FIELD-1"),
          "9:1": cell("MISC. MAT'L:"),
          "10:12": cell("TOTAL:"),
          "12:1": cell("Control Panel"),
          "13:3": cell("Part Number"),
          "13:14": cell("Price"),
          "13:15": cell("Misc Matl"),
          "14:3": cell("CP-1"),
          "15:1": cell("MISC. MAT'L:"),
          "15:16": cell(0.045, "M$4"),
          "16:12": cell("TOTAL:"),
        };
        return at[`${row}:${col}`] ?? { formula: null, value: null };
      },
    };
    const parsed = parseAssemblySheet(sheet);
    assert.equal(parsed?.blocks.find((block) => block.name.startsWith("FIELD"))?.mode, "zero");
    assert.equal(parsed?.blocks.find((block) => block.name === "Control Panel")?.mode, "shop");
    const odd: SheetGrid = {
      name: "Odd stand",
      maxRow: 10,
      cell(row, col) {
        const at: Record<string, { formula: string | null; value: string | number | null }> = {
          "4:13": cell(0.045, "RATES!B7"),
          "6:1": cell("Slat Conveyor CONTROL PANEL EQUIPMENT SECTION"),
          "7:3": cell("Part Number"),
          "7:14": cell("Price"),
          "7:15": cell("Misc Matl"),
          "8:3": cell("CP-1"),
          "9:12": cell("TOTAL:"),
        };
        return at[`${row}:${col}`] ?? { formula: null, value: null };
      },
    };
    const unread = parseAssemblySheet(odd);
    assert.equal(unread?.blocks[0]?.mode, "shop");
    assert.equal(unread?.blocks[0]?.name, "Slat Conveyor CONTROL PANEL EQUIPMENT SECTION");
    assert.equal(unread?.unknownRates.length, 0);
    const panel = readFileSync(join(root, "src/components/assembly-block-sync.tsx"), "utf8");
    assert.match(panel, /blocks at 0%/);
    assert.match(panel, /blocks at the shop rate/);
    assert.match(panel, /assembly-block-junk/);
  });

  it("keeps eight blocks when the shop-rate cell is a formula reference", () => {
    const cell = (value: string | number | null, formula?: string) => ({ formula: formula ?? null, value });
    const sections: { name: string; part: string; rate: "formula" | "zero" }[] = [
      { name: "CONTROL PANEL EQUIPMENT SECTION", part: "1492-A", rate: "formula" },
      { name: "MIMIC MATERIAL SECTION", part: "MM-1", rate: "formula" },
      { name: "PB Station", part: "PB-1", rate: "formula" },
      { name: "Modular J-Box", part: "JB-1", rate: "formula" },
      { name: "FIELD MATERIAL SECTION", part: "FIELD-1", rate: "zero" },
      { name: "TEES & DROPS SECTION", part: "TEE-1", rate: "zero" },
      { name: "MOTOR CABLES SECTION", part: "MC-1", rate: "zero" },
      { name: "TRUNK CABLES SECTION", part: "TC-1", rate: "zero" },
    ];
    const at: Record<string, { formula: string | null; value: string | number | null }> = {
      "4:13": cell(0.045, "RATES!B7"),
      "4:16": cell(0.045, "M$4"),
    };
    let row = 6;
    for (const section of sections) {
      at[`${row}:1`] = cell(section.name);
      at[`${row + 1}:3`] = cell("Part Number");
      at[`${row + 1}:14`] = cell("Price");
      at[`${row + 1}:15`] = cell("Misc Matl");
      at[`${row + 2}:3`] = cell(section.part);
      at[`${row + 3}:3`] = cell("-");
      at[`${row + 4}:1`] = cell("MISC. MAT'L:");
      at[`${row + 4}:16`] = section.rate === "formula" ? cell(null, "P4") : cell(0);
      at[`${row + 5}:12`] = cell("TOTAL:");
      row += 7;
    }
    const sheet: SheetGrid = {
      name: "Panel stand",
      maxRow: row,
      cell(r, c) {
        return at[`${r}:${c}`] ?? { formula: null, value: null };
      },
    };
    const parsed = parseAssemblySheet(sheet);
    assert.equal(parsed?.blocks.length, 8);
    assert.deepEqual(
      parsed?.blocks.map((block) => block.mode),
      ["shop", "shop", "shop", "shop", "zero", "zero", "zero", "zero"],
    );
    for (const block of parsed?.blocks ?? []) assert.equal(block.parts.length, 1, block.name);
    const catalog: CatalogAssembly[] = [
      {
        id: 1,
        partNumber: "STAND",
        name: "Panel stand",
        members: sections.map((section) => ({ partNumber: section.part })),
      },
    ];
    const plan = planAssemblyBlocks(
      [
        parsed!,
        {
          name: "L",
          blocks: [{ name: "Control Panel", mode: "shop", pct: null, formula: null, parts: [{ partNumber: "-", supplied: false }] }],
          unknownRates: [],
        },
      ],
      [],
      catalog,
    );
    assert.deepEqual(plan.junkTabs, ["L"]);
    assert.equal(plan.assemblies.length, 1);
    assert.equal(plan.assemblies[0]?.blocks.length, 8);
    assert.deepEqual(plan.assemblies[0]?.unknownParts, []);
    assert.equal(plan.assemblies[0]?.missingMembers.length, 0);
    assert.equal(plan.assemblies[0]?.blocks[0]?.parts[0], "1492-A");
  });

  it("sets existing shop rows to zero when the name is a zero block type", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    const q = async <T>(text: string, params: unknown[] = []) => (await db.query<T>(text, params)).rows;
    const dir = join(root, "migrations");
    try {
      for (const name of readdirSync(dir).filter((file) => file.endsWith(".sql")).sort()) {
        await db.exec(readFileSync(join(dir, name), "utf8"));
      }
      const assembly = await q<{ id: number }>(
        `insert into parts (user_id, part_number, description, section, unit, unit_cost, is_assembly)
         values ('shop', 'STAND', 'Panel stand', 'Material', 'ea', 80, true)
         returning id`,
      );
      const assemblyId = Number(assembly[0]?.id);
      await q(
        `insert into assembly_block_types (user_id, name, mode) values
           ('shop', 'Field Material', 'zero'),
           ('shop', 'Tees & Drops', 'zero'),
           ('shop', 'Motor Cables', 'zero'),
           ('shop', 'Trunk Cables', 'zero'),
           ('shop', 'Control Panel', 'shop')`,
      );
      await q(
        `insert into assembly_blocks (user_id, assembly_id, name, mode, misc_pct) values
           ('shop', $1, 'FIELD MATERIAL SECTION', 'shop', null),
           ('shop', $1, 'TEES & DROPS SECTION', 'shop', null),
           ('shop', $1, 'Control Panel', 'shop', null),
           ('shop', $1, 'Field Material', 'rate', 0.02)`,
        [assemblyId],
      );
      await db.exec(readFileSync(join(dir, "0219_assembly_block_zero_mode.sql"), "utf8"));
      await db.exec(readFileSync(join(dir, "0219_assembly_block_zero_mode.sql"), "utf8"));
      const rows = await q<{ name: string; mode: string; misc_pct: number | null }>(
        `select name, mode, misc_pct from assembly_blocks where user_id = 'shop' order by name`,
      );
      const modeOf = (name: string) => rows.find((row) => row.name === name);
      assert.equal(modeOf("FIELD MATERIAL SECTION")?.mode, "zero");
      assert.equal(modeOf("TEES & DROPS SECTION")?.mode, "zero");
      assert.equal(modeOf("Control Panel")?.mode, "shop");
      assert.equal(modeOf("Field Material")?.mode, "rate");
      assert.equal(Number(modeOf("Field Material")?.misc_pct), 0.02);
    } finally {
      await db.close();
    }
  });

  it("lists locked and manual blocks the sheet will skip, and keeps manual sub-parts", () => {
    const plan = planAssemblyBlocks(
      [
        {
          name: "Panel kit",
          blocks: [
            {
              name: "Control Panel",
              mode: "zero",
              pct: null,
              formula: null,
              parts: [{ partNumber: "SHOP-1", supplied: false }],
            },
          ],
          unknownRates: [],
        },
      ],
      [],
      [
        {
          id: 1,
          partNumber: "KIT-1",
          name: "Panel kit",
          members: [{ partNumber: "SHOP-1" }, { partNumber: "ADD-100", manual: true }],
          blocks: [
            { name: "Control Panel", locked: true },
            { name: "Extra panel", manual: true },
          ],
        },
      ],
    );
    const row = plan.assemblies[0];
    assert.deepEqual(row?.skippedLocked, ["Control Panel"]);
    assert.deepEqual(row?.skippedManual, ["Extra panel"]);
    assert.deepEqual(row?.keptManual, ["ADD-100"]);
    const panel = readFileSync(join(root, "src/components/assembly-block-sync.tsx"), "utf8");
    assert.match(panel, /data-testid="assembly-block-skip-locked"/);
    assert.match(panel, /data-testid="assembly-block-skip-manual"/);
    assert.match(panel, /data-testid="assembly-block-manual-kept"/);
  });

  it("creates, clones, locks, and edits blocks, and the sheet does not overwrite them", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    const q = async <T>(text: string, params: unknown[] = []) => (await db.query<T>(text, params)).rows;
    const dir = join(root, "migrations");
    try {
      for (const name of readdirSync(dir).filter((file) => file.endsWith(".sql")).sort()) {
        await db.exec(readFileSync(join(dir, name), "utf8"));
      }
      await db.exec(`
        insert into parts (user_id, part_number, description, section, unit, unit_cost, is_assembly, misc_applies) values
          ('shop', 'SHOP-1', 'Panel part', 'Material', 'ea', 100, false, true),
          ('shop', 'ADD-100', 'Added part', 'Material', 'ea', 40, false, true),
          ('shop', 'MOVE-1', 'Loose part', 'Material', 'ea', 25, false, true),
          ('shop', 'KIT-1', 'Panel kit', 'Material', 'ea', 165, true, false);
      `);
      const ids = await q<{ id: number; part_number: string }>(`select id, part_number from parts`);
      const idOf = (part: string) => Number(ids.find((row) => row.part_number === part)?.id);
      const panelId = await createAssemblyBlock(q, {
        shopId: "shop",
        actorId: "chief",
        assemblyId: idOf("KIT-1"),
        name: "Control Panel",
        mode: "shop",
      });
      const extraId = await createAssemblyBlock(q, {
        shopId: "shop",
        actorId: "chief",
        assemblyId: idOf("KIT-1"),
        name: "Extra panel",
        mode: "shop",
      });
      const fieldId = await createAssemblyBlock(q, {
        shopId: "shop",
        actorId: "chief",
        assemblyId: idOf("KIT-1"),
        name: "Field Material",
        mode: "zero",
      });
      await q(
        `insert into assembly_members (user_id, assembly_id, component_id, qty, block_id, manual) values
           ('shop', $1, $2, 1, $3, false),
           ('shop', $1, $4, 1, $5, true),
           ('shop', $1, $6, 1, null, false)`,
        [idOf("KIT-1"), idOf("SHOP-1"), panelId, idOf("ADD-100"), extraId, idOf("MOVE-1")],
      );
      void fieldId;
      await setAssemblyBlockLock(q, { shopId: "shop", blockId: panelId, locked: true });
      await assert.rejects(
        () => updateAssemblyBlock(q, { shopId: "shop", actorId: "chief", blockId: panelId, name: "Control Panel", mode: "zero" }),
        new Error(ASSEMBLY_BLOCK_LOCKED),
      );
      await assert.rejects(
        () => setAssemblyBlockMode(q, { shopId: "shop", actorId: "chief", blockId: panelId, mode: "zero", pct: null }),
        new Error(ASSEMBLY_BLOCK_LOCKED),
      );
      await updateAssemblyBlock(q, { shopId: "shop", actorId: "chief", blockId: extraId, name: "Extra panel", mode: "shop" });
      const draft = await q<{ id: number }>(
        `insert into projects (
           user_id, year, seq, number, name, client, description, status,
           overhead_pct, profit_pct, tax_pct, tax_exempt, misc_pct, bid_state
         ) values ('shop', 2026, 8, 'E-BLOCK', 'Kit', 'Sample', 'Scope', 'estimate', 0, 0.1, 0, true, 0.045, 'draft')
         returning id`,
      );
      const draftId = Number(draft[0]?.id);
      await q(
        `insert into line_items (
           user_id, project_id, section, part_number, description, qty, unit, unit_cost, misc_applies, misc_base
         ) values ('shop', $1, 'Material', 'KIT-1', 'Panel kit', 1, 'ea', 165, true, 0)`,
        [draftId],
      );
      await refreshDraftBlockMisc(q, "shop", draftId);
      const before = await q<{ misc_base: number }>(`select misc_base from line_items where project_id = $1`, [draftId]);
      assert.equal(Number(before[0]?.misc_base), 165);
      const copyId = await cloneAssemblyBlock(q, { shopId: "shop", actorId: "chief", blockId: extraId });
      const copied = await q<{ n: number; mode: string; manual: boolean; locked: boolean }>(
        `select
           (select count(*)::int from assembly_members where block_id = $1) as n,
           mode, manual, locked
         from assembly_blocks where id = $1`,
        [copyId],
      );
      assert.equal(Number(copied[0]?.n), 1);
      assert.equal(copied[0]?.mode, "shop");
      assert.equal(copied[0]?.manual, true);
      assert.equal(copied[0]?.locked, false);
      await refreshDraftBlockMisc(q, "shop", draftId);
      const cloned = await q<{ misc_base: number }>(`select misc_base from line_items where project_id = $1`, [draftId]);
      assert.equal(Number(cloned[0]?.misc_base), 205);
      const memberCount = Number(
        (await q<{ n: number }>(`select count(*)::int as n from assembly_members where assembly_id = $1`, [idOf("KIT-1")]))[0]?.n,
      );
      await applyBlockPlan(q, "shop", "chief", {
        assemblies: [
          {
            assemblyId: idOf("KIT-1"),
            name: "Panel kit",
            blocks: [
              { name: "Control Panel", mode: "zero", pct: null, parts: ["SHOP-1"] },
              { name: "Extra panel", mode: "zero", pct: null, parts: ["ADD-100"] },
              { name: "Wire", mode: "zero", pct: null, parts: ["MOVE-1"] },
            ],
            unknownParts: [],
            missingMembers: ["ADD-100"],
            matchedCount: 2,
            unmatchedCount: 1,
            keptManual: ["ADD-100"],
            skippedLocked: ["Control Panel"],
            skippedManual: ["Extra panel"],
          },
        ],
        unmatchedTabs: [],
        skippedTabs: [],
        junkTabs: [],
        unknownRates: [],
      });
      const afterMembers = await q<{ part_number: string; mode: string | null; manual: boolean; locked: boolean }>(
        `select p.part_number, b.mode, coalesce(b.manual, false) as manual, coalesce(b.locked, false) as locked
           from assembly_members m
           join parts p on p.id = m.component_id
           left join assembly_blocks b on b.id = m.block_id
          where m.assembly_id = $1
          order by p.part_number, m.id`,
        [idOf("KIT-1")],
      );
      assert.equal(afterMembers.length, memberCount);
      const panelRow = afterMembers.find((row) => row.part_number === "SHOP-1");
      const added = afterMembers.filter((row) => row.part_number === "ADD-100");
      const field = afterMembers.find((row) => row.part_number === "MOVE-1");
      assert.equal(panelRow?.mode, "shop");
      assert.equal(panelRow?.locked, true);
      assert.equal(added.length, 2);
      assert.ok(added.every((row) => row.mode === "shop" && row.manual === true));
      assert.equal(field?.mode, "zero");
      await refreshDraftBlockMisc(q, "shop", draftId);
      const priced = await q<{ misc_base: number }>(`select misc_base from line_items where project_id = $1`, [draftId]);
      assert.equal(Number(priced[0]?.misc_base), 180);
    } finally {
      await db.close();
    }
  });

  it("matches Mimic rows when the title, the column, or the cleanup text differs", async () => {
    assert.equal(blockTypeName("MIMIC"), "Mimic");
    assert.equal(blockTypeName("Mimic Panel"), "Mimic");
    assert.equal(blockTypeName("Mimic Bus"), "Mimic");
    assert.equal(blockTypeName("CONTROL PANEL EQUIPMENT SECTION"), "Control Panel");
    assert.equal(blockTypeMode("Mimic Panel"), "shop");
    const parsed = await parseAssemblyWorkbook(mimicBook());
    const stand = parsed.tabs.find((tab) => tab.name === "Stand A");
    assert.ok(stand);
    assert.deepEqual(
      stand.blocks.map((block) => block.name),
      ["Control Panel", "Mimic Panel", "Mimic Bus", "MIMIC"],
    );
    assert.deepEqual(
      stand.blocks.map((block) => block.mode),
      ["shop", "shop", "shop", "shop"],
    );
    const catalog: CatalogAssembly[] = [
      {
        id: 3,
        partNumber: "STAND-A",
        name: "Stand A",
        members: [
          { partNumber: "CP-100" },
          { partNumber: "CP-101" },
          { partNumber: "MM200" },
          { partNumber: "MM201" },
          { partNumber: "MB-10" },
          { partNumber: "MB-20" },
          { partNumber: "LEFT-9" },
        ],
      },
    ];
    const plan = planAssemblyBlocks(parsed.tabs, parsed.skipped, catalog);
    const ready = plan.assemblies[0];
    assert.ok(ready);
    const byName = (name: string) => ready.blocks.find((block) => block.name === name);
    assert.deepEqual(byName("Control Panel")?.parts, ["CP-100", "CP-101"]);
    assert.deepEqual(byName("Mimic Panel")?.parts, ["MM200", "MM201"]);
    assert.deepEqual(byName("Mimic Panel")?.unmatchedParts, ["ZZ-9"]);
    assert.deepEqual(byName("Mimic Bus")?.parts, ["MB-10"]);
    assert.deepEqual(byName("MIMIC")?.parts, ["MB-20"]);
    assert.equal(ready.matchedCount, 6);
    assert.deepEqual(ready.missingMembers, ["LEFT-9"]);
    const types = blockTypeMatchSummary(plan);
    assert.deepEqual(
      types.find((row) => row.typeName === "Control Panel"),
      { typeName: "Control Panel", matched: 2, unmatched: 0, blank: 0 },
    );
    assert.deepEqual(
      types.find((row) => row.typeName === "Mimic"),
      { typeName: "Mimic", matched: 4, unmatched: 1, blank: 0 },
    );
    const panelParts = stand.blocks.flatMap((block) => block.parts.map((part) => part.partNumber));
    assert.equal(panelParts.some((part) => /^(eng|shop|debug)$/i.test(part) || /ratio/i.test(part)), false);
    const panel = readFileSync(join(root, "src/components/assembly-block-sync.tsx"), "utf8");
    assert.match(panel, /assembly-block-type-count/);
    assert.match(panel, /assembly-block-unmatched-parts/);
    assert.match(panel, /assembly-block-actions/);
    assert.match(panel, /no parts on the sheet/);
  });

  it("stops at the total, ignores the labor tail, and does not name an assembly L", async () => {
    assert.equal(isLaborRateLabel("Eng"), true);
    assert.equal(isLaborRateLabel("Shop"), true);
    assert.equal(isLaborRateLabel("Eng/Shop ratio"), true);
    assert.equal(isLaborRateLabel("Field/Eng ratio"), true);
    assert.equal(isLaborRateLabel("ENG-9"), false);
    const stand: XLSX.WorkSheet = { "!ref": "A1:P30" };
    const put = (addr: string, value: XLSX.CellObject) => {
      stand[addr] = value;
    };
    put("A1", cell("Dash stand label"));
    put("C7", cell("Part Number"));
    put("A6", cell("CONTROL PANEL EQUIPMENT SECTION"));
    put("A7", cell("Ref ID"));
    put("B7", cell("Qty"));
    put("C7", cell("Part Number"));
    put("N7", cell("Price (ea)"));
    put("O7", cell("Misc Matl"));
    put("B8", cell(2));
    put("C8", cell("CP-100"));
    put("C9", cell("-"));
    put("O9", cell("L"));
    put("A10", cell("**INSERT NEW ROWS FOR THIS UNIT ABOVE THIS ROW **"));
    put("L11", cell("TOTAL:"));
    put("B12", cell("Adjust Hours"));
    put("C12", cell("Shop"));
    put("C13", cell("Eng"));
    put("C14", cell("Debug"));
    put("C15", cell("Eng/Shop ratio"));
    put("C16", cell("Field/Eng ratio"));
    put("P17", cell("GRAND TOTAL CONTROL PANEL:"));
    put("A20", cell("MIMIC MATERIAL SECTION"));
    put("A21", cell("Ref ID"));
    put("B21", cell("Qty"));
    put("C21", cell("Part Number"));
    put("N21", cell("Price (ea)"));
    put("O21", cell("Misc Matl"));
    put("C22", cell("-"));
    put("C23", cell("-"));
    put("C24", cell("-"));
    put("L25", cell("TOTAL:"));
    put("C26", cell("Eng"));
    const master: XLSX.WorkSheet = {
      "!ref": "A6:O10",
      A6: cell("CONTROL PANEL EQUIPMENT SECTION"),
      C7: cell("Part Number"),
      N7: cell("Price (ea)"),
      O7: cell("Misc Matl"),
      C8: cell("-"),
      L9: cell("TOTAL:"),
    };
    const rollup: XLSX.WorkSheet = {
      "!ref": "C1:D3",
      C1: cell("Sheet"),
      D1: cell("Link"),
      C2: cell("Dash stand"),
      D2: cell("L", 'IF(ISTEXT(C2),HYPERLINK("#\'Dash stand\'!A1","L"),"")'),
      C3: cell("Bare kit"),
      D3: cell("L", 'IF(ISTEXT(C3),HYPERLINK("#\'Bare kit\'!A1","L"),"")'),
    };
    const bare: XLSX.WorkSheet = {
      "!ref": "A6:O9",
      A6: cell("CONTROL PANEL EQUIPMENT SECTION"),
      C7: cell("Part Number"),
      N7: cell("Price"),
      O7: cell("Misc Matl"),
      C8: cell("ZZ-1"),
      L9: cell("TOTAL:"),
    };
    const empty: XLSX.WorkSheet = {
      "!ref": "A6:O8",
      A6: cell("Field Material"),
      C7: cell("Part Number"),
      N7: cell("Price"),
      O7: cell("Misc Matl"),
    };
    const junk: XLSX.WorkSheet = {
      "!ref": "A6:O8",
      A6: cell("Control Panel"),
      C7: cell("Part Number"),
      N7: cell("Price"),
      O7: cell("Misc Matl"),
      C8: cell("CP-100"),
    };
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, stand, "Dash stand");
    XLSX.utils.book_append_sheet(book, master, "BUILD MASTER");
    XLSX.utils.book_append_sheet(book, rollup, "TOTAL-SubTotal");
    XLSX.utils.book_append_sheet(book, bare, "Bare kit");
    XLSX.utils.book_append_sheet(book, empty, "Empty kit");
    XLSX.utils.book_append_sheet(book, junk, "E");
    const parsed = await parseAssemblyWorkbook(new Uint8Array(XLSX.write(book, { type: "array", bookType: "xlsx" })));
    assert.deepEqual(parsed.templateTabs, ["BUILD MASTER"]);
    assert.deepEqual(parsed.rollupTabs, ["TOTAL-SubTotal"]);
    assert.equal(parsed.tabs.some((tab) => tab.name === "BUILD MASTER" || tab.name === "TOTAL-SubTotal"), false);
    const dash = parsed.tabs.find((tab) => tab.name === "Dash stand");
    assert.ok(dash);
    assert.deepEqual(
      dash.blocks.map((block) => block.name),
      ["CONTROL PANEL EQUIPMENT SECTION", "MIMIC MATERIAL SECTION"],
    );
    assert.deepEqual(dash.blocks[0]?.parts.map((part) => part.partNumber), ["CP-100"]);
    assert.equal(dash.blocks[0]?.blankParts, 1);
    assert.equal(dash.blocks[1]?.parts.length, 0);
    assert.equal((dash.blocks[1]?.blankParts ?? 0) > 0, true);
    const catalog: CatalogAssembly[] = [
      { id: 1, partNumber: "Dash stand", name: "L", members: [{ partNumber: "CP-100" }, { partNumber: "MM-1" }] },
      { id: 2, partNumber: "Bare kit", name: "Bare kit", members: [{ partNumber: "NO-HIT" }] },
      { id: 3, partNumber: "Empty kit", name: "Empty kit", members: [] },
    ];
    const plan = planAssemblyBlocks(parsed.tabs, parsed.skipped, catalog, {
      rollupTabs: parsed.rollupTabs,
      templateTabs: parsed.templateTabs,
    });
    assert.equal(plan.revision, ASSEMBLY_BLOCK_PARSER_REVISION);
    assert.equal(dash.sheetDescription, "Dash stand label");
    assert.deepEqual(plan.assemblies.map((row) => row.name).sort(), ["Bare kit", "Dash stand label", "Empty kit"]);
    assert.equal(plan.assemblies.find((row) => row.tab === "Dash stand")?.sheetDescription, "Dash stand label");
    assert.equal(plan.assemblies.some((row) => row.name.trim().toUpperCase() === "L"), false);
    assert.equal(plan.singleLetterNames, 1);
    assert.deepEqual(plan.junkTabs, ["E"]);
    assert.deepEqual(plan.templateTabs, ["BUILD MASTER"]);
    assert.deepEqual(plan.rollupTabs, ["TOTAL-SubTotal"]);
    const mimic = blockTypeMatchSummary(plan).find((row) => row.typeName === "Mimic");
    assert.equal(blockTypeCountText(mimic!), "Mimic: no parts on the sheet (all rows are -)");
    const groups = emptyAssemblyGroups(plan);
    assert.deepEqual(groups.noMatch, ["Bare kit"]);
    assert.deepEqual(groups.noMembers, ["Empty kit"]);
    assert.equal(groups.dashes.includes("Dash stand"), false);
    const panel = readFileSync(join(root, "src/components/assembly-block-sync.tsx"), "utf8");
    assert.match(panel, /max-h-\[22rem\]/);
    assert.match(panel, /Apply writes the description from the assembly tab/);
  });

  it("restores a stored letter L from the assembly tab and leaves other descriptions", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    const q = async <T>(text: string, params: unknown[] = []) => (await db.query<T>(text, params)).rows;
    const dir = join(root, "migrations");
    try {
      for (const name of readdirSync(dir).filter((file) => file.endsWith(".sql")).sort()) {
        await db.exec(readFileSync(join(dir, name), "utf8"));
      }
      await db.exec(`
        insert into parts (user_id, part_number, description, section, unit, unit_cost, is_assembly) values
          ('shop', 'DASH-1', 'L', 'Material', 'ea', 10, true),
          ('shop', 'KEEP-1', 'Keep me', 'Material', 'ea', 10, true),
          ('shop', 'PLAIN-1', 'L', 'Material', 'ea', 10, false),
          ('shop', 'HEADER-1', 'L', 'Material', 'ea', 10, true);
      `);
      const ids = await q<{ id: number; part_number: string }>(`select id, part_number from parts where user_id = 'shop'`);
      const idOf = (part: string) => Number(ids.find((row) => row.part_number === part)?.id);
      const row = (assemblyId: number, sheetDescription: string) => ({
        assemblyId,
        name: sheetDescription,
        sheetDescription,
        blocks: [],
        unknownParts: [],
        missingMembers: [],
        matchedCount: 0,
        unmatchedCount: 0,
      });
      const plan = {
        assemblies: [
          row(idOf("DASH-1"), "Dash stand label"),
          row(idOf("KEEP-1"), "Other label"),
          row(idOf("PLAIN-1"), "Plain label"),
          row(idOf("HEADER-1"), "Part Number"),
        ],
        unmatchedTabs: [],
        skippedTabs: [],
        junkTabs: [],
        unknownRates: [],
        revision: ASSEMBLY_BLOCK_PARSER_REVISION,
      };
      await q(
        `insert into parts (user_id, part_number, description, section, unit, unit_cost, is_assembly)
         values ('shop', 'PART-123', 'Panel layout', 'Material', 'ea', 12, false)`,
      );
      const draft = await q<{ id: number }>(
        `insert into projects (
           user_id, year, seq, number, name, client, description, status,
           overhead_pct, profit_pct, tax_pct, tax_exempt, bid_state
         ) values
           ('shop', 2026, 11, 'E-1', 'Sample plant', 'Acme', 'Scope', 'estimate', 0.1, 0.1, 0.0825, false, 'draft')
         returning id`,
      );
      const published = await q<{ id: number }>(
        `insert into projects (
           user_id, year, seq, number, name, client, description, status,
           overhead_pct, profit_pct, tax_pct, tax_exempt, bid_state
         ) values
           ('shop', 2026, 12, 'E-2', 'Sample plant', 'Acme', 'Scope', 'estimate', 0.1, 0.1, 0.0825, false, 'draft')
         returning id`,
      );
      const draftId = Number(draft[0]?.id);
      const publishedId = Number(published[0]?.id);
      await q(
        `insert into line_items (user_id, project_id, section, part_number, description, qty, unit, unit_cost)
         values
           ('shop', $1, 'Material', 'DASH-1', 'L', 1, 'ea', 10),
           ('shop', $1, 'Material', 'PART-123', 'L', 1, 'ea', 12),
           ('shop', $1, 'Material', 'PLAIN-1', 'L', 1, 'ea', 10),
           ('shop', $1, 'Material', 'KEEP-1', 'Keep me', 1, 'ea', 10),
           ('shop', $2, 'Material', 'PART-123', 'L', 1, 'ea', 12)`,
        [draftId, publishedId],
      );
      await q(`update projects set bid_state = 'published' where id = $1`, [publishedId]);
      const applied = await applyBlockPlan(q, "shop", "chief", plan);
      assert.equal(applied.descriptions, 1);
      assert.equal(applied.lineDescriptions, 2);
      const again = await applyBlockPlan(q, "shop", "chief", plan);
      assert.equal(again.descriptions, 0);
      assert.equal(again.lineDescriptions, 0);
      const descriptions = await q<{ part_number: string; description: string }>(
        `select part_number, description from parts where user_id = 'shop' order by part_number`,
      );
      const text = (part: string) => descriptions.find((item) => item.part_number === part)?.description;
      assert.equal(text("DASH-1"), "Dash stand label");
      assert.equal(text("KEEP-1"), "Keep me");
      assert.equal(text("PLAIN-1"), "L");
      assert.equal(text("HEADER-1"), "L");
      assert.equal(text("PART-123"), "Panel layout");
      const lines = await q<{ project_id: number; part_number: string; description: string }>(
        `select project_id, part_number, description from line_items order by project_id, part_number`,
      );
      const lineText = (projectId: number, part: string) =>
        lines.find((row) => Number(row.project_id) === projectId && row.part_number === part)?.description;
      assert.equal(lineText(draftId, "DASH-1"), "Dash stand label");
      assert.equal(lineText(draftId, "PART-123"), "Panel layout");
      assert.equal(lineText(draftId, "PLAIN-1"), "L");
      assert.equal(lineText(draftId, "KEEP-1"), "Keep me");
      assert.equal(lineText(publishedId, "PART-123"), "L");
      const publish = readFileSync(join(root, "src/lib/revisions.ts"), "utf8");
      const handler = publish.slice(publish.indexOf("export const publishRevision"), publish.indexOf("async function runAccept"));
      assert.ok(handler.indexOf("refreshDraftLetterDescriptions") < handler.indexOf("snapshotOf"));
      assert.match(readFileSync(join(root, "src/lib/assembly-block-db.ts"), "utf8"), /bid_state = 'draft'/);
      assert.doesNotMatch(readFileSync(join(root, "src/lib/assembly-block-db.ts"), "utf8").slice(readFileSync(join(root, "src/lib/assembly-block-db.ts"), "utf8").indexOf("LETTER_L_SQL")), /estimate_revisions/);
    } finally {
      await db.close();
    }
  });

  it("fills a type L part description from the sheet and leaves a hand edit", async () => {
    const sheet: SheetGrid = {
      name: "Stand A",
      maxRow: 3,
      cell(row, col) {
        const at: Record<string, string> = {
          "2:1": "Rack with power supply",
          "2:2": "#VALUE!",
          "2:3": "PS-8A",
          "2:4": "L",
          "2:5": "2",
          "3:1": "NET-16",
          "3:2": "L",
          "3:3": "Sixteen port switch",
        };
        const value = at[`${row}:${col}`];
        return { formula: null, value: value ?? null };
      },
    };
    const found = readLPartDescriptions(sheet);
    assert.deepEqual(found, [
      { partNumber: "PS-8A", description: "Rack with power supply" },
      { partNumber: "NET-16", description: "Sixteen port switch" },
    ]);
    const rollup: XLSX.WorkSheet = {
      "!ref": "A1:E3",
      A2: cell("Base frame"),
      B2: cell("#VALUE!"),
      C2: cell("BASE-1"),
      D2: cell("L"),
      E2: cell(1),
    };
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, rollup, "TOTAL-SubTotal");
    const parsed = await parseAssemblyWorkbook(new Uint8Array(XLSX.write(book, { type: "array", bookType: "xlsx" })));
    assert.deepEqual(parsed.partDescriptions, [{ partNumber: "BASE-1", description: "Base frame" }]);
    assert.deepEqual(parsed.rollupTabs, ["TOTAL-SubTotal"]);
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    const q = async <T>(text: string, params: unknown[] = []) => (await db.query<T>(text, params)).rows;
    const dir = join(root, "migrations");
    try {
      for (const name of readdirSync(dir).filter((file) => file.endsWith(".sql")).sort()) {
        await db.exec(readFileSync(join(dir, name), "utf8"));
      }
      await db.exec(`
        insert into parts (user_id, part_number, description, section, unit, unit_cost, is_assembly) values
          ('shop', 'PS-8A', 'PS-8A', 'Material', 'ea', 12, false),
          ('shop', 'NET-16', '', 'Material', 'ea', 8, false),
          ('shop', 'BASE-1', 'L', 'Material', 'ea', 4, false),
          ('shop', 'HAND-1', 'Hand label', 'Material', 'ea', 3, false);
      `);
      const draft = await q<{ id: number }>(
        `insert into projects (
           user_id, year, seq, number, name, client, description, status,
           overhead_pct, profit_pct, tax_pct, tax_exempt, bid_state
         ) values ('shop', 2026, 3, 'E-3', 'Sample plant', 'Sample', 'Scope', 'estimate', 0, 0, 0, true, 'draft')
         returning id`,
      );
      const published = await q<{ id: number }>(
        `insert into projects (
           user_id, year, seq, number, name, client, description, status,
           overhead_pct, profit_pct, tax_pct, tax_exempt, bid_state
         ) values ('shop', 2026, 4, 'E-4', 'Sample plant', 'Sample', 'Scope', 'estimate', 0, 0, 0, true, 'draft')
         returning id`,
      );
      const draftId = Number(draft[0]?.id);
      const publishedId = Number(published[0]?.id);
      await q(
        `insert into line_items (user_id, project_id, section, part_number, description, qty, unit, unit_cost) values
           ('shop', $1, 'Material', 'PS-8A', 'PS-8A', 2, 'ea', 12),
           ('shop', $1, 'Material', 'NET-16', 'Keep this wording', 1, 'ea', 8),
           ('shop', $2, 'Material', 'BASE-1', 'L', 1, 'ea', 4)`,
        [draftId, publishedId],
      );
      await q(`update projects set bid_state = 'published' where id = $1`, [publishedId]);
      const applied = await applySheetPartDescriptions(q, "shop", found.concat(parsed.partDescriptions));
      assert.equal(applied.parts, 3);
      assert.equal(applied.lines, 1);
      const again = await applySheetPartDescriptions(q, "shop", found.concat(parsed.partDescriptions));
      assert.equal(again.parts, 0);
      assert.equal(again.lines, 0);
      const descriptions = await q<{ part_number: string; description: string }>(
        `select part_number, description from parts where user_id = 'shop' order by part_number`,
      );
      const text = (part: string) => descriptions.find((row) => row.part_number === part)?.description;
      assert.equal(text("PS-8A"), "Rack with power supply");
      assert.equal(text("NET-16"), "Sixteen port switch");
      assert.equal(text("BASE-1"), "Base frame");
      assert.equal(text("HAND-1"), "Hand label");
      const lines = await q<{ project_id: number; part_number: string; description: string }>(
        `select project_id, part_number, description from line_items order by project_id, part_number`,
      );
      const lineText = (projectId: number, part: string) =>
        lines.find((row) => Number(row.project_id) === projectId && row.part_number === part)?.description;
      assert.equal(lineText(draftId, "PS-8A"), "Rack with power supply");
      assert.equal(lineText(draftId, "NET-16"), "Keep this wording");
      assert.equal(lineText(publishedId, "BASE-1"), "L");
    } finally {
      await db.close();
    }
  });
});
