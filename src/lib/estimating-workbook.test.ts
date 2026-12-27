import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { Query } from "./accounting-core.ts";
import { applyCatalogPriceChunk, applyCatalogPriceList, summarizePriceLists } from "./price-list-apply.ts";
import { SECRET_CELL, SECRET_FILE, SECRET_PART, SECRET_TAB, blankGvossCatalogWorkbook, collisionWorkbook, formulaCatalogWorkbook, hourTemplateWorkbook, manyTabWorkbook, namedCatalogWorkbook, syntheticWorkbook, wideListWorkbook } from "./estimating-workbook-fixture.ts";
import { previewPage } from "./estimating-workbook-core.ts";
import {
  estimatingParseHeapMb,
  estimatingParseRuns,
  estimatingParseTimeoutMs,
  estimatingParseProgressLine,
  estimatingParseTimingEnabled,
  estimatingParseTimingLine,
  estimatingParseYoungMb,
  parseEstimatingOffThread,
} from "./estimating-workbook-parse.ts";
import { isClientAbort } from "./client-abort.ts";
import { uploadFollowUp } from "./estimating-upload-status.ts";
import {
  clearEstimatingHistory,
  clearEstimatingUpload,
  commitEstimating,
  discardEstimating,
  HISTORY_KEEP,
  HISTORY_OPEN,
  HISTORY_RETIRE_FIRST,
  RETIRE_NEEDS_NEWER,
  removeEstimatingHistory,
  retireStaleEstimatingLists,
  UNDO_BLOCKED,
  estimatingUploadStatus,
  type EstimatingUploadStatus,
  finishEstimatingUpload,
  previewEstimating,
  previewForScreen,
  putEstimatingChunk,
  saveEstimatingMapping,
  stageEstimating,
  startEstimatingUpload,
  sweepAbandonedEstimatingUploads,
  ESTIMATING_PART_CONFLICT,
  sweepInterruptedEstimatingUploads,
  undoEstimating,
  type Tx,
} from "./estimating-workbook-run.ts";
import { ImportError, type ImportActor } from "./shared-import-meta.ts";

const owner: ImportActor = { userId: "doug", shopId: "doug", role: "owner", isOwner: true };
const admin: ImportActor = { userId: "amy", shopId: "doug", role: "admin", isOwner: false };
const estimator: ImportActor = { userId: "ed", shopId: "doug", role: "estimator", isOwner: false };
const other: ImportActor = { userId: "zed", shopId: "zed", role: "owner", isOwner: true };
const secret = "estimating-test-secret-value";

describe("estimating workbook import", () => {
  let q: Query;
  let tx: Tx;
  let customerId = "";
  let db: {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(text: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  };

  before(async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    db = new PGlite();
    const dir = join(import.meta.dirname, "..", "..", "migrations");
    for (const name of readdirSync(dir).filter((n) => n.endsWith(".sql")).sort()) {
      await db.exec(readFileSync(join(dir, name), "utf8"));
    }
    q = async <T>(text: string, params: unknown[] = []) => (await db.query<T>(text, params)).rows;
    tx = async (fn) => {
      await db.exec("begin");
      try {
        const out = await fn(q);
        await db.exec("commit");
        return out;
      } catch (err) {
        await db.exec("rollback");
        throw err;
      }
    };
    const pump = await q<{ id: number }>(
      `insert into parts (user_id, part_number, description, unit_cost, labor_hours) values ('doug', 'PN-200', 'Old pump', 1, 0) returning id`,
    );
    const asm = await q<{ id: number }>(
      `insert into parts (user_id, part_number, description, unit_cost, is_assembly, labor_hours)
       values ('doug', 'ASM-01', 'Old asm', 3, true, 0) returning id`,
    );
    await q(
      `insert into assembly_members (user_id, assembly_id, component_id, qty) values ('doug', $1, $2, 1)`,
      [asm[0].id, pump[0].id],
    );
    const customer = await q<{ id: string }>(
      `insert into crm_accounts (shop_id, name, kind, created_by) values ('doug', 'Harbor Electric', 'customer', 'doug') returning id::text`,
    );
    customerId = customer[0].id;
  });

  after(() => undefined);

  it("applies labor hours at cutover and does not insert a second part", async () => {
    const list = await q<{ id: number }>(
      `insert into price_lists (shop_id, owner_user_id, catalog, filename, status, created_by, price_date)
       values ('doug', 'doug', 'Material', 'Preferred parts', 'approved', 'doug', '2026-03-01') returning id`,
    );
    await q(
      `insert into price_list_rows (list_id, part_number, description, unit_cost, list_price, action, labor_hours)
       values ($1, 'PN-200', 'Pump', 20, 20, 'update', 2),
             ($1, 'NEW-9', 'New', 6, 6, 'insert', 1),
             ($1, 'PN-200', 'Skip me', 4, 4, 'superseded', 9)`,
      [list[0].id],
    );
    const applied = await applyCatalogPriceList(q, Number(list[0].id));
    assert.equal(applied?.catalog, "Material");
    const pump = await q<{ unit_cost: number; labor_hours: number; n: number }>(
      `select unit_cost, labor_hours, (select count(*)::int from parts where user_id = 'doug' and part_number = 'PN-200') as n
       from parts where user_id = 'doug' and part_number = 'PN-200' and coalesce(is_assembly, false) = false`,
    );
    assert.equal(Number(pump[0].unit_cost), 20);
    assert.equal(Number(pump[0].labor_hours), 2);
    assert.equal(Number(pump[0].n), 1);
    const created = await q<{ unit_cost: number; labor_hours: number }>(
      `select unit_cost, labor_hours from parts where user_id = 'doug' and part_number = 'NEW-9'`,
    );
    assert.equal(Number(created[0].unit_cost), 6);
    assert.equal(Number(created[0].labor_hours), 1);
    assert.equal(await applyCatalogPriceList(q, Number(list[0].id)), null);
    await q(
      `insert into price_list_rows (list_id, part_number, unit_cost, list_price, action, labor_hours)
       values ($1, 'NEW-9', 8, 8, 'insert', 3)`,
      [list[0].id],
    );
    await q(`update price_lists set status = 'approved', applied_at = null where id = $1`, [list[0].id]);
    await applyCatalogPriceList(q, Number(list[0].id));
    const again = await q<{ n: number; unit_cost: number }>(
      `select count(*)::int as n, max(unit_cost) as unit_cost from parts where user_id = 'doug' and part_number = 'NEW-9'`,
    );
    assert.equal(Number(again[0].n), 1);
    assert.equal(Number(again[0].unit_cost), 8);
    await q(`update parts set unit_cost = 1, labor_hours = 0 where user_id = 'doug' and part_number = 'PN-200' and coalesce(is_assembly, false) = false`);
  });

  it("imports a synthetic workbook and keeps the log free of workbook text", async () => {
    await assert.rejects(stageEstimating(q, tx, estimator, { filename: "nope.xlsx", bytes: new Uint8Array([1]), ext: "xlsx", secret }), /Owner or Admin/);
    const file = syntheticWorkbook();
    await assert.rejects(
      stageEstimating(q, tx, owner, { filename: SECRET_FILE, bytes: new Uint8Array([1, 2, 3, 4]), ext: "xlsx", secret }),
      (err: unknown) => err instanceof ImportError && err.message.startsWith("Could not read that workbook.") && !err.message.includes("SECRET"),
    );
    const id = await stageEstimating(q, tx, admin, { filename: file.filename, bytes: file.bytes, ext: "xlsx", secret });
    await assert.rejects(previewEstimating(q, other, id, secret), /not found/);
    const preview = await previewEstimating(q, owner, id, secret);
    assert.equal(preview.fileName, SECRET_FILE);
    assert.equal(preview.model.counts.assemblies, 20);
    assert.equal(preview.model.counts.unrecognized, 1);
    assert.equal(preview.model.counts.ignored, 1);
    assert.ok(preview.model.counts.preferredDuplicate >= 1);
    assert.ok(preview.model.counts.fallbackSuperseded >= 1);
    assert.ok(preview.model.counts.listedZero >= 1);
    assert.ok(preview.model.counts.customerSupplied >= 1);
    assert.ok(preview.model.counts.emptyAssemblies >= 1);
    const hidden = preview.model.fallback.find((row) => row.partNumber === "PN-HIDE");
    assert.ok(hidden);
    assert.equal(hidden.action === "insert" || hidden.action === "update", true);
    assert.equal(preview.model.counts.rates, 20);
    assert.equal(preview.model.customerPrices.length, 1);
    assert.equal(preview.model.mapping.priceDate, "2026-03-01");
    assert.equal(preview.model.issues.some((issue) => issue.type === "missing_summary"), true);
    const g = preview.model.assemblies.find((row) => row.code === "ASM-03");
    assert.equal(g?.material, 15);
    assert.equal(g?.members[0]?.source, "fallback");
    assert.equal(g?.materialOk, true);
    const supplied = preview.model.assemblies.find((row) => row.code === "ASM-04");
    assert.equal(supplied?.material, 0);
    assert.equal(supplied?.hours, 2);
    assert.equal(supplied?.members[0]?.customerSupplied, true);
    const panel = preview.model.assemblies.find((row) => row.code === "ASM-01");
    assert.equal(panel?.material, 40);
    assert.equal(panel?.hours, 5);
    assert.equal(panel?.materialOk, true);
    const late = preview.model.assemblies.find((row) => row.code === "ASM-07");
    assert.equal(late?.members.find((row) => row.partNumber === "PN-FALL")?.block, "Block 2");
    assert.equal(late?.members.find((row) => row.partNumber === "PN-100")?.block, "Block 3");
    assert.equal(late?.members.find((row) => row.partNumber === "PN-200")?.block, "Block 3");
    assert.equal(late?.material, 88);
    assert.equal(late?.hours, 17);
    assert.equal(late?.materialOk, true);
    assert.equal(late?.hoursOk, true);
    assert.equal(preview.model.mapping.lineBlockLimit, 500);
    assert.equal(preview.model.assemblies.some((row) => row.code === "Variant"), false);
    assert.equal(preview.model.sheets.some((sheet) => sheet.name === SECRET_TAB && sheet.role === "ignored"), true);
    const unresolved = preview.model.unresolved.find((row) => row.partNumber === "NOTINLIST");
    assert.ok(unresolved);
    const sealedExtract = await q<{ sealed: Uint8Array | string }>(
      `select sealed from estimating_workbook_extract where batch_id = $1`,
      [id],
    );
    assert.equal(sealedExtract.length, 1);
    const sealedText = Buffer.from(sealedExtract[0].sealed as Uint8Array).toString("utf8");
    assert.equal(sealedText.includes(SECRET_PART), false);
    assert.equal(sealedText.includes(SECRET_TAB), false);
    await saveEstimatingMapping(
      q,
      owner,
      id,
      { ...preview.model.mapping, customerId, unresolved: { ...preview.model.mapping.unresolved, [unresolved.key]: "create" } },
      "Estimating workbook",
      secret,
    );
    const parses = estimatingParseRuns();
    let step = await commitEstimating(q, tx, owner, id, secret);
    for (let i = 0; i < 40 && !step.done; i += 1) step = await commitEstimating(q, tx, owner, id, secret);
    assert.equal(step.done, true);
    assert.equal(estimatingParseRuns(), parses);
    const cleared = await q<{ n: number }>(
      `select
         (select count(*)::int from estimating_workbook_hold where batch_id = $1) +
         (select count(*)::int from estimating_workbook_extract where batch_id = $1) as n`,
      [id],
    );
    assert.equal(Number(cleared[0].n), 0);

    const pump = await q<{ unit_cost: number; labor_hours: number }>(
      `select unit_cost, labor_hours from parts where user_id = 'doug' and part_number = 'PN-200' and coalesce(is_assembly, false) = false`,
    );
    assert.equal(Number(pump[0].unit_cost), 20);
    assert.equal(Number(pump[0].labor_hours), 2);
    const created = await q<{ source_format: string; labor_hours: number; unit_cost: number }>(
      `select source_format, labor_hours, unit_cost from parts where user_id = 'doug' and part_number = 'PN-100'`,
    );
    assert.equal(created[0].source_format, "estimating");
    assert.equal(Number(created[0].labor_hours), 1.5);
    assert.equal(Number(created[0].unit_cost), 10);
    const manual = await q<{ n: number }>(`select count(*)::int as n from parts where user_id = 'doug' and part_number = 'MANUAL-1'`);
    assert.equal(Number(manual[0].n), 1);
    const orphan = await q<{ n: number }>(`select count(*)::int as n from parts where user_id = 'doug' and part_number = 'ORPHAN'`);
    assert.equal(Number(orphan[0].n), 0);
    const lists = await q<{ filename: string; status: string; price_date: string; n: number }>(
      `select filename, status, price_date::text, (select count(*)::int from price_list_rows r where r.list_id = price_lists.id) as n
       from price_lists where shop_id = 'doug' and import_batch_id = $1 order by filename`,
      [id],
    );
    assert.deepEqual(lists.map((row) => row.filename).sort(), ["Fallback parts", "Preferred parts"]);
    assert.ok(lists.every((row) => row.status === "applied" && row.price_date === "2026-03-01"));
    const both = await q<{ filename: string }>(
      `select l.filename from price_list_rows r join price_lists l on l.id = r.list_id
       where l.import_batch_id = $1 and r.part_number = 'PN-BOTH'`,
      [id],
    );
    assert.deepEqual(both.map((row) => row.filename), ["Preferred parts"]);
    const member = await q<{ customer_supplied: boolean; group_label: string }>(
      `select m.customer_supplied, m.group_label
       from assembly_members m
       join parts a on a.id = m.assembly_id
       join parts c on c.id = m.component_id
       where a.user_id = 'doug' and a.part_number = 'ASM-04' and c.part_number = 'PN-CS'`,
    );
    assert.equal(member[0].customer_supplied, true);
    assert.equal(member[0].group_label, "Block 1");
    const block = await q<{ group_label: string }>(
      `select m.group_label from assembly_members m
       join parts a on a.id = m.assembly_id
       join parts c on c.id = m.component_id
       where a.part_number = 'ASM-07' and c.part_number = 'PN-FALL'`,
    );
    assert.equal(block[0].group_label, "Block 2");
    const lateMembers = await q<{ part_number: string; group_label: string }>(
      `select c.part_number, m.group_label from assembly_members m
       join parts a on a.id = m.assembly_id
       join parts c on c.id = m.component_id
       where a.part_number = 'ASM-07' and c.part_number in ('PN-100', 'PN-200')
       order by c.part_number`,
    );
    assert.deepEqual(
      lateMembers.map((row) => `${row.part_number}:${row.group_label}`),
      ["PN-100:Block 3", "PN-200:Block 3"],
    );
    const rates = await q<{ label: string; kind: string }>(
      `select label, kind from estimating_rates where shop_id = 'doug' and effective_date = '2026-03-01'`,
    );
    assert.equal(rates.find((row) => row.label === "Shop")?.kind, "rate");
    assert.equal(rates.find((row) => row.label === "Misc percent")?.kind, "percent");
    assert.equal(rates.find((row) => row.label === "Multiplier")?.kind, "multiplier");
    const price = await q<{ raw_cost: number; part_id: number | null }>(
      `select raw_cost, part_id from customer_part_prices where shop_id = 'doug' and customer_id = $1 and part_key = 'PN-100'`,
      [customerId],
    );
    assert.equal(Number(price[0].raw_cost), 9);
    assert.ok(price[0].part_id);
    const stored = await q<{ filename: string; sealed: string; summary: string; options: string }>(
      `select filename, filename_sealed as sealed, summary::text, options::text from shop_import_batches where id = $1`,
      [id],
    );
    assert.equal(stored[0].filename, "");
    assert.equal(stored[0].sealed.startsWith("v1:"), true);
    assert.equal(stored[0].sealed.includes(SECRET_FILE), false);
    assert.equal(stored[0].summary.includes("SECRET"), false);
    assert.equal(stored[0].options.includes("SECRET"), false);
    const logs = await q<{ action: string; detail: string }>(`select action, detail from shop_import_log where shop_id = 'doug'`);
    const blob = logs.map((row) => `${row.action} ${row.detail}`).join("\n");
    for (const canary of [SECRET_FILE, SECRET_TAB, SECRET_PART, SECRET_CELL, "NOTINLIST", "PN-100", "Main list"]) {
      assert.equal(blob.includes(canary), false, canary);
    }
    assert.match(blob, /batch=\d+/);

    let undone = await undoEstimating(q, tx, owner, id);
    for (let i = 0; i < 40 && !undone.done; i += 1) undone = await undoEstimating(q, tx, owner, id);
    assert.equal(undone.done, true);
    const left = await q<{ n: number }>(
      `select count(*)::int as n from parts where user_id = 'doug' and part_number in ('PN-100', 'MANUAL-1', 'ASM-02')`,
    );
    assert.equal(Number(left[0].n), 0);
    const restored = await q<{ description: string; members: number; is_assembly: boolean }>(
      `select p.description, coalesce(p.is_assembly, false) as is_assembly,
              (select count(*)::int from assembly_members m where m.assembly_id = p.id) as members
       from parts p where p.user_id = 'doug' and p.part_number = 'ASM-01'`,
    );
    assert.equal(restored[0].description, "Old asm");
    assert.equal(restored[0].is_assembly, true);
    assert.equal(Number(restored[0].members), 1);
    const pumpAgain = await q<{ unit_cost: number; labor_hours: number }>(
      `select unit_cost, labor_hours from parts where user_id = 'doug' and part_number = 'PN-200' and coalesce(is_assembly, false) = false`,
    );
    assert.equal(Number(pumpAgain[0].unit_cost), 1);
    assert.equal(Number(pumpAgain[0].labor_hours), 0);
    const gone = await q<{ n: number }>(
      `select
         (select count(*)::int from price_lists where import_batch_id = $1) +
         (select count(*)::int from estimating_rates where batch_id = $1) +
         (select count(*)::int from customer_part_prices where batch_id = $1) as n`,
      [id],
    );
    assert.equal(Number(gone[0].n), 0);
    const stillGone = await q<{ n: number }>(
      `select
         (select count(*)::int from estimating_workbook_hold where batch_id = $1) +
         (select count(*)::int from estimating_workbook_extract where batch_id = $1) as n`,
      [id],
    );
    assert.equal(Number(stillGone[0].n), 0);
    const after = await q<{ detail: string }>(`select detail from shop_import_log where shop_id = 'doug'`);
    assert.equal(after.map((row) => row.detail).join("\n").includes("SECRET"), false);
  });

  it("writes the three named catalogs as separate price lists", async () => {
    const file = namedCatalogWorkbook();
    const id = await stageEstimating(q, tx, admin, { filename: file.filename, bytes: file.bytes, ext: "xlsx", secret });
    const preview = await previewEstimating(q, owner, id, secret);
    assert.equal(preview.model.counts.assemblies, 1);
    assert.equal(preview.model.assemblies[0]?.code, "ASM-CAT");
    assert.equal(preview.model.assemblies[0]?.members[0]?.source, "PARTLIST");
    assert.equal(preview.model.assemblies[0]?.members[0]?.price, 40);
    assert.equal(preview.model.assemblies[0]?.members[1]?.source, "SpecialPricing");
    assert.ok(preview.model.counts.partlistNew >= 2);
    assert.ok(preview.model.counts.specialPricingNew >= 2);
    assert.ok(preview.model.counts.gvossNew >= 2);
    assert.equal(preview.model.catalogs.find((row) => row.name === "PARTLIST")?.rows.find((row) => row.partNumber === "PN-CAT")?.action, "insert");
    assert.equal(preview.model.catalogs.find((row) => row.name === "SpecialPricing")?.rows.find((row) => row.partNumber === "PN-CAT")?.price, 4);
    assert.equal(preview.model.catalogs.find((row) => row.name === "GVOSS All Templates")?.rows.find((row) => row.partNumber === "PN-CAT")?.price, 1);
    await saveEstimatingMapping(q, owner, id, preview.model.mapping, "Named catalogs", secret);
    let step = await commitEstimating(q, tx, owner, id, secret);
    for (let i = 0; i < 40 && !step.done; i += 1) step = await commitEstimating(q, tx, owner, id, secret);
    assert.equal(step.done, true);
    const lists = await q<{ catalog: string; filename: string; n: number }>(
      `select catalog, filename, (select count(*)::int from price_list_rows r where r.list_id = price_lists.id) as n
       from price_lists where shop_id = 'doug' and import_batch_id = $1 order by filename`,
      [id],
    );
    assert.deepEqual(lists.map((row) => row.filename).sort(), ["GVOSS All Templates", "PARTLIST", "Preferred parts", "SpecialPricing"]);
    assert.deepEqual(lists.map((row) => row.catalog).sort(), ["GVOSS All Templates", "Material", "PARTLIST", "SpecialPricing"]);
    const shared = await q<{ catalog: string; unit_cost: number }>(
      `select l.catalog, r.unit_cost
       from price_list_rows r join price_lists l on l.id = r.list_id
       where l.import_batch_id = $1 and r.part_number = 'PN-CAT'
       order by l.catalog`,
      [id],
    );
    assert.deepEqual(
      shared.map((row) => `${row.catalog}:${Number(row.unit_cost)}`),
      ["GVOSS All Templates:1", "PARTLIST:40", "SpecialPricing:4"],
    );
    const shell = await q<{ unit_cost: number; catalogs: string }>(
      `select unit_cost, catalogs from parts where user_id = 'doug' and part_number = 'PN-CAT' and coalesce(is_assembly, false) = false`,
    );
    assert.equal(Number(shell[0].unit_cost), 40);
    assert.deepEqual(JSON.parse(shell[0].catalogs), ["PARTLIST", "SpecialPricing", "GVOSS All Templates"]);
    const asm = await q<{ n: number }>(
      `select count(*)::int as n from parts where user_id = 'doug' and part_number = 'ASM-CAT' and coalesce(is_assembly, false) = true`,
    );
    assert.equal(Number(asm[0].n), 1);
    const logs = await q<{ detail: string }>(`select detail from shop_import_log where batch_id = $1`, [id]);
    const blob = logs.map((row) => row.detail).join("\n");
    assert.equal(blob.includes("PN-CAT"), false);
    assert.equal(blob.includes("PARTLIST"), false);
    assert.equal(blob.includes("SpecialPricing"), false);
    let undone = await undoEstimating(q, tx, owner, id);
    for (let i = 0; i < 40 && !undone.done; i += 1) undone = await undoEstimating(q, tx, owner, id);
    assert.equal(undone.done, true);
  });

  it("writes a formula-priced GVOSS sheet as its own pending list", async () => {
    const file = formulaCatalogWorkbook();
    const id = await stageEstimating(q, tx, admin, { filename: file.filename, bytes: file.bytes, ext: "xlsx", secret });
    const preview = await previewEstimating(q, owner, id, secret);
    assert.equal(preview.model.counts.gvossNew, 2);
    assert.equal(preview.model.catalogs.find((row) => row.name === "GVOSS All Templates")?.rows.find((row) => row.partNumber === "PN-CAT")?.price, 1);
    assert.equal(preview.model.missingPrices.some((row) => row.list === "GVOSS All Templates"), false);
    let step = await commitEstimating(q, tx, owner, id, secret);
    for (let i = 0; i < 40 && !step.done; i += 1) step = await commitEstimating(q, tx, owner, id, secret);
    assert.equal(step.done, true);
    const lists = await q<{ catalog: string; filename: string; n: number }>(
      `select catalog, filename, (select count(*)::int from price_list_rows r where r.list_id = price_lists.id) as n
       from price_lists where shop_id = 'doug' and import_batch_id = $1 order by filename`,
      [id],
    );
    assert.deepEqual(lists.map((row) => row.filename).sort(), ["GVOSS All Templates", "PARTLIST", "SpecialPricing"]);
    assert.deepEqual(lists.map((row) => row.catalog).sort(), ["GVOSS All Templates", "PARTLIST", "SpecialPricing"]);
    assert.deepEqual(lists.map((row) => `${row.filename}:${Number(row.n)}`).sort(), [
      "GVOSS All Templates:2",
      "PARTLIST:2",
      "SpecialPricing:2",
    ]);
    const shared = await q<{ catalog: string; unit_cost: number }>(
      `select l.catalog, r.unit_cost
       from price_list_rows r join price_lists l on l.id = r.list_id
       where l.import_batch_id = $1 and r.part_number = 'PN-CAT'
       order by l.catalog`,
      [id],
    );
    assert.deepEqual(
      shared.map((row) => `${row.catalog}:${Number(row.unit_cost)}`),
      ["GVOSS All Templates:1", "PARTLIST:40", "SpecialPricing:4"],
    );
    const shown = await summarizePriceLists(q, "doug");
    const names = shown.filter((row) => row.status === "applied").map((row) => row.filename);
    for (const name of ["PARTLIST", "SpecialPricing", "GVOSS All Templates"]) {
      assert.equal(names.includes(name), true, name);
    }
    const logs = await q<{ detail: string }>(`select detail from shop_import_log where batch_id = $1`, [id]);
    const blob = logs.map((row) => row.detail).join("\n");
    assert.equal(blob.includes("PN-CAT"), false);
    assert.equal(blob.includes("GVOSS"), false);
    let undone = await undoEstimating(q, tx, owner, id);
    for (let i = 0; i < 40 && !undone.done; i += 1) undone = await undoEstimating(q, tx, owner, id);
    assert.equal(undone.done, true);
  });

  it("keeps a mapped GVOSS sheet with no price as its own pending list", async () => {
    const file = blankGvossCatalogWorkbook();
    const id = await stageEstimating(q, tx, owner, { filename: file.filename, bytes: file.bytes, ext: "xlsx", secret });
    const preview = await previewEstimating(q, owner, id, secret);
    assert.equal(preview.model.counts.gvossNew, 1);
    assert.equal(preview.model.counts.partlistNew, 1);
    assert.equal(preview.model.counts.specialPricingNew, 1);
    let step = await commitEstimating(q, tx, owner, id, secret);
    for (let i = 0; i < 40 && !step.done; i += 1) step = await commitEstimating(q, tx, owner, id, secret);
    assert.equal(step.done, true);
    const lists = await q<{ catalog: string; filename: string; n: number }>(
      `select catalog, filename, (select count(*)::int from price_list_rows r where r.list_id = price_lists.id) as n
       from price_lists where shop_id = 'doug' and import_batch_id = $1 order by filename`,
      [id],
    );
    assert.deepEqual(lists.map((row) => `${row.filename}:${row.catalog}:${Number(row.n)}`).sort(), [
      "GVOSS All Templates:GVOSS All Templates:0",
      "PARTLIST:PARTLIST:1",
      "SpecialPricing:SpecialPricing:1",
    ]);
    const shown = (await summarizePriceLists(q, "doug")).filter((row) => row.filename === "GVOSS All Templates" && row.status === "applied");
    assert.equal(shown.length >= 1, true);
    let undone = await undoEstimating(q, tx, owner, id);
    for (let i = 0; i < 40 && !undone.done; i += 1) undone = await undoEstimating(q, tx, owner, id);
    assert.equal(undone.done, true);
  });

  it("shows pending named catalogs after forty newer applied lists", async () => {
    const names = ["PARTLIST", "SpecialPricing", "GVOSS All Templates"];
    for (const name of names) {
      await q(
        `insert into price_lists (shop_id, owner_user_id, catalog, filename, status, created_by, created_at)
         values ('gvoss-ui', 'gvoss-ui', $1, $1, 'pending', 'gvoss-ui', now() - interval '3 days')`,
        [name],
      );
    }
    for (let i = 0; i < 45; i += 1) {
      await q(
        `insert into price_lists (shop_id, owner_user_id, catalog, filename, status, created_by, created_at)
         values ('gvoss-ui', 'gvoss-ui', 'Material', $1, 'applied', 'gvoss-ui', now() - ($2::int * interval '1 minute'))`,
        [`old-${i}`, i],
      );
    }
    const lists = await summarizePriceLists(q, "gvoss-ui");
    assert.deepEqual(
      lists.filter((row) => row.status === "pending").map((row) => row.filename).sort(),
      [...names].sort(),
    );
    assert.equal(lists.filter((row) => row.status === "applied").length, 40);
  });

  it("stages more than 5,000 rows and can discard the batch", async () => {
    const bytes = wideListWorkbook(5001);
    const id = await stageEstimating(q, tx, owner, { filename: "wide.xlsx", bytes, ext: "xlsx", secret });
    const preview = await previewEstimating(q, owner, id, secret);
    assert.equal(preview.model.counts.preferredNew, 5001);
    await discardEstimating(q, owner, id);
    const status = await q<{ status: string }>(`select status from shop_import_batches where id = $1`, [id]);
    assert.equal(status[0].status, "discarded");
    const held = await q<{ n: number }>(
      `select
         (select count(*)::int from estimating_workbook_hold where batch_id = $1) +
         (select count(*)::int from estimating_workbook_extract where batch_id = $1) as n`,
      [id],
    );
    assert.equal(Number(held[0].n), 0);
  });

  it("does not parse a staged batch that has no extract, and discard skips the hold bytes", async () => {
    const inserted = await q<{ id: number }>(
      `insert into shop_import_batches
         (shop_id, kind, filename, filename_sealed, source_format, status, headers, mapping, options, row_count, summary, created_by)
       values ('doug', 'estimating_workbook', '', '', 'estimating', 'staged', '[]', '{}', '{}', 0, '{}', 'doug')
       returning id`,
    );
    const id = Number(inserted[0].id);
    await q(`insert into estimating_workbook_hold (batch_id, shop_id, ext, bytes) values ($1, 'doug', 'xlsx', $2)`, [
      id,
      Buffer.from([1, 2, 3, 4]),
    ]);
    await q(
      `insert into estimating_upload_sessions (id, shop_id, user_id, filename_sealed, ext, total_chunks, batch_id)
       values ($1, 'doug', 'doug', 'v1:sealed', 'xlsx', 1, $2)`,
      [`old-${id}`, id],
    );
    await q(`insert into estimating_upload_chunks (upload_id, seq, data) values ($1, 0, $2)`, [`old-${id}`, Buffer.from([9])]);
    const parses = estimatingParseRuns();
    const { estimatingReviewBuilds } = await import("./estimating-workbook-parse.ts");
    const reviewBuilds = estimatingReviewBuilds();
    const preview = await previewEstimating(q, owner, id, secret);
    assert.equal(preview.needsReupload, true);
    assert.equal(estimatingParseRuns(), parses);
    assert.equal(estimatingReviewBuilds(), reviewBuilds);
    const guarded: Query = async (text, params) => {
      if (/estimating_workbook_hold/i.test(text) && /\bbytes\b/i.test(text)) throw new Error("selected hold bytes");
      return q(text, params ?? []);
    };
    await discardEstimating(guarded, owner, id);
    assert.equal(estimatingParseRuns(), parses);
    const left = await q<{ status: string; hold: number; extract: number; uploads: number; chunks: number }>(
      `select b.status,
         (select count(*)::int from estimating_workbook_hold where batch_id = b.id) as hold,
         (select count(*)::int from estimating_workbook_extract where batch_id = b.id) as extract,
         (select count(*)::int from estimating_upload_sessions where batch_id = b.id) as uploads,
         (select count(*)::int from estimating_upload_chunks where upload_id = $2) as chunks
       from shop_import_batches b where b.id = $1`,
      [id, `old-${id}`],
    );
    assert.equal(left[0].status, "discarded");
    assert.equal(Number(left[0].hold), 0);
    assert.equal(Number(left[0].extract), 0);
    assert.equal(Number(left[0].uploads), 0);
    assert.equal(Number(left[0].chunks), 0);
  });

  it("builds a staged workbook once for concurrent previews and drops it on discard", async () => {
    const file = syntheticWorkbook();
    const id = await stageEstimating(q, tx, owner, { filename: file.filename, bytes: file.bytes, ext: "xlsx", secret });
    const { estimatingReviewBuilds } = await import("./estimating-workbook-parse.ts");
    const before = estimatingReviewBuilds();
    const pages = await Promise.all([0, 1, 2, 3, 4].map(() => previewForScreen(q, owner, id, secret)));
    assert.equal(estimatingReviewBuilds(), before + 1);
    for (const page of pages) {
      assert.equal(page.review?.counts.assemblies, 20);
      assert.equal(page.preview.needsReupload, false);
    }
    const again = await previewForScreen(q, owner, id, secret);
    assert.equal(estimatingReviewBuilds(), before + 1);
    assert.equal(again.review?.counts.assemblies, 20);
    await discardEstimating(q, owner, id);
    const gone = await previewForScreen(q, owner, id, secret);
    assert.equal(gone.review, null);
    assert.equal(gone.preview.needsReupload, false);
    assert.equal(estimatingReviewBuilds(), before + 1);
  });

  it("keeps the event loop moving while a wide workbook is parsed once", async () => {
    const bytes = manyTabWorkbook(530);
    const parses = estimatingParseRuns();
    const runSource = readFileSync(new URL("./estimating-workbook-run.ts", import.meta.url), "utf8");
    assert.equal(runSource.includes("readEstimatingFile"), false);
    let pending = true;
    let last = Date.now();
    let maxGap = 0;
    let peak = process.memoryUsage().rss;
    const pump = () => {
      if (!pending) return;
      const now = Date.now();
      maxGap = Math.max(maxGap, now - last);
      last = now;
      peak = Math.max(peak, process.memoryUsage().rss);
      setImmediate(pump);
    };
    setImmediate(pump);
    const interval = setInterval(() => {
      peak = Math.max(peak, process.memoryUsage().rss);
    }, 20);
    const id = await stageEstimating(q, tx, owner, { filename: "wide-tabs.xlsx", bytes, ext: "xlsx", secret });
    pending = false;
    clearInterval(interval);
    console.log(`estimating parse heartbeat lag ${maxGap}ms peak rss ${peak}`);
    assert.ok(maxGap < 250, `heartbeat lag ${maxGap}ms peak rss ${peak}`);
    assert.equal(estimatingParseRuns(), parses + 1);
    const { estimatingReviewBuilds } = await import("./estimating-workbook-parse.ts");
    const reviewBuilds = estimatingReviewBuilds();
    let previewPending = true;
    let previewLast = Date.now();
    let previewGap = 0;
    const previewPump = () => {
      if (!previewPending) return;
      const now = Date.now();
      previewGap = Math.max(previewGap, now - previewLast);
      previewLast = now;
      setImmediate(previewPump);
    };
    setImmediate(previewPump);
    const previewStarted = Date.now();
    const preview = await previewEstimating(q, owner, id, secret);
    previewPending = false;
    assert.ok(Date.now() - previewStarted < 20_000, `preview held the caller for ${Date.now() - previewStarted}ms`);
    assert.ok(previewGap < 750, `preview blocked the event loop for ${previewGap}ms`);
    assert.equal(estimatingReviewBuilds(), reviewBuilds + 1);
    const cached = await previewEstimating(q, owner, id, secret);
    assert.equal(estimatingReviewBuilds(), reviewBuilds + 1);
    assert.equal(cached.model.counts.sheets, preview.model.counts.sheets);
    assert.equal(preview.needsReupload, false);
    assert.ok(preview.model.counts.assemblies >= 500);
    assert.equal(preview.model.counts.sheets, 530);
    const first = previewPage(preview.model, "Assemblies", 0);
    const second = previewPage(preview.model, "Assemblies", 1);
    assert.equal(first.view.assemblies.length, 100);
    assert.equal(second.view.assemblies.length, 100);
    assert.equal(first.pageSize, 100);
    assert.notEqual(first.view.assemblies[0]?.code, second.view.assemblies[0]?.code);
    assert.equal(first.view.sheets.length, 0);
    assert.equal(previewPage(preview.model, "Sheets", 0).view.sheets.length, 100);
    assert.equal(preview.model.counts.sheets, 530);
    assert.equal(estimatingParseRuns(), parses + 1);
    let step = await commitEstimating(q, tx, owner, id, secret);
    for (let i = 0; i < 80 && !step.done; i += 1) step = await commitEstimating(q, tx, owner, id, secret);
    assert.equal(step.done, true);
    assert.equal(estimatingParseRuns(), parses + 1);
    const left = await q<{ n: number }>(
      `select
         (select count(*)::int from estimating_workbook_hold where batch_id = $1) +
         (select count(*)::int from estimating_workbook_extract where batch_id = $1) as n`,
      [id],
    );
    assert.equal(Number(left[0].n), 0);
  });

  it("stops a parse that exceeds the time limit and refuses a third parse", async () => {
    assert.equal(estimatingParseTimeoutMs({} as NodeJS.ProcessEnv), 120_000);
    assert.equal(estimatingParseTimeoutMs({ CROK_ESTIMATING_PARSE_TIMEOUT_MS: "500" } as NodeJS.ProcessEnv), 120_000);
    assert.equal(estimatingParseTimeoutMs({ CROK_ESTIMATING_PARSE_TIMEOUT_MS: "5000" } as NodeJS.ProcessEnv), 5000);
    const slow = parseEstimatingOffThread(
      { bytes: Uint8Array.from([1, 2, 3, 4]), ext: "xlsx", saved: null, existing: [], stallMs: 5_000 },
      200,
    );
    const queued = parseEstimatingOffThread(
      { bytes: syntheticWorkbook().bytes, ext: "xlsx", saved: null, existing: [] },
      30_000,
    );
    await assert.rejects(
      parseEstimatingOffThread({ bytes: Uint8Array.from([1]), ext: "xlsx", saved: null, existing: [] }, 30_000),
      (err: unknown) => err instanceof ImportError && /Another workbook is being read/.test(err.message),
    );
    await assert.rejects(slow, (err: unknown) => err instanceof ImportError && err.message.startsWith("That workbook took too long to read."));
    const parsed = await queued;
    assert.ok(parsed.gz.byteLength > 0);
    assert.ok(parsed.model.counts.assemblies >= 1);
    assert.ok(parsed.timing.cells > 0);
  });

  it("returns before a slow parse, then a status poll reports the batch", async () => {
    const { bytes } = syntheticWorkbook();
    const started = await startEstimatingUpload(q, owner, {
      filename: `${SECRET_FILE}.xlsx`,
      ext: "xlsx",
      totalChunks: 1,
      secret,
    });
    await putEstimatingChunk(q, owner, { id: started.id, seq: 0, bytes });
    const began = Date.now();
    const finished = await finishEstimatingUpload(q, tx, owner, started.id, secret, 500);
    const held = Date.now() - began;
    assert.ok(held < 300, `finish held the caller for ${held}ms`);
    assert.equal(finished.id, started.id);
    const staging = await estimatingUploadStatus(q, owner, started.id);
    assert.equal(staging.state, "staging");
    assert.equal(JSON.stringify(staging).includes("batchId"), false);
    const hidden = await estimatingUploadStatus(q, other, started.id);
    assert.equal(hidden.state, "failed");
    assert.equal(JSON.stringify(hidden).includes("SECRET"), false);
    await q(`update estimating_upload_sessions set created_at = now() - interval '2 hours' where id = $1`, [started.id]);
    const during = await sweepAbandonedEstimatingUploads(q);
    assert.equal(during.sessions, 0);
    let status: EstimatingUploadStatus = staging;
    for (let i = 0; i < 50 && status.state === "staging"; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      status = await estimatingUploadStatus(q, owner, started.id);
    }
    assert.equal(status.state, "ready");
    if (status.state !== "ready") return;
    assert.ok(status.batchId > 0);
    const follow = uploadFollowUp(status);
    assert.equal(follow.kind, "open");
    if (follow.kind === "open") assert.equal(follow.batchId, status.batchId);
    const left = await q<{ sessions: number; chunks: number }>(
      `select
         (select count(*)::int from estimating_upload_sessions where id = $1) as sessions,
         (select count(*)::int from estimating_upload_chunks where upload_id = $1) as chunks`,
      [started.id],
    );
    assert.equal(Number(left[0].sessions), 0);
    assert.equal(Number(left[0].chunks), 0);
    assert.equal(JSON.stringify(status).includes("SECRET"), false);
  });

  it("drops chunks when the background read fails, and sweeps abandoned sessions", async () => {
    const bad = Uint8Array.from([0x50, 0x4b, 0x03, 0x04, 9, 9, 9]);
    const started = await startEstimatingUpload(q, owner, { filename: "bad.xlsx", ext: "xlsx", totalChunks: 1, secret });
    await putEstimatingChunk(q, owner, { id: started.id, seq: 0, bytes: bad });
    await finishEstimatingUpload(q, tx, owner, started.id, secret, 0);
    let status = await estimatingUploadStatus(q, owner, started.id);
    for (let i = 0; i < 40 && status.state === "staging"; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 25));
      status = await estimatingUploadStatus(q, owner, started.id);
    }
    assert.equal(status.state, "failed");
    if (status.state === "failed") assert.match(status.message, /Could not read that workbook|too large|too long|not found/);
    const failedLeft = await q<{ n: number }>(
      `select (select count(*)::int from estimating_upload_sessions where id = $1) +
              (select count(*)::int from estimating_upload_chunks where upload_id = $1) as n`,
      [started.id],
    );
    assert.equal(Number(failedLeft[0].n), 0);

    await q(
      `insert into estimating_upload_sessions (id, shop_id, user_id, filename_sealed, ext, total_chunks, created_at)
       values ('old-upload', 'doug', 'doug', 'SECRET-NAME', 'xlsx', 1, now() - interval '2 hours')`,
    );
    await q(`insert into estimating_upload_chunks (upload_id, seq, data) values ('old-upload', 0, $1)`, [Buffer.from([1])]);
    await q(
      `insert into estimating_upload_sessions (id, shop_id, user_id, filename_sealed, ext, total_chunks)
       values ('fresh-upload', 'doug', 'doug', 'SECRET-NAME', 'xlsx', 1)`,
    );
    await q(`insert into estimating_upload_chunks (upload_id, seq, data) values ('fresh-upload', 0, $1)`, [Buffer.from([2])]);
    await q(
      `insert into estimating_upload_sessions (id, shop_id, user_id, filename_sealed, ext, total_chunks, phase)
       values ('dead-parse', 'doug', 'doug', 'SECRET-NAME', 'xlsx', 1, 'parsing')`,
    );
    await q(`insert into estimating_upload_chunks (upload_id, seq, data) values ('dead-parse', 0, $1)`, [Buffer.from([3])]);
    const abandoned = await sweepAbandonedEstimatingUploads(q);
    assert.equal(abandoned.sessions, 1);
    assert.equal(abandoned.chunks, 1);
    const interrupted = await sweepInterruptedEstimatingUploads(q);
    assert.equal(interrupted.sessions, 0);
    assert.equal(interrupted.chunks, 0);
    const remain = await q<{ id: string }>(`select id from estimating_upload_sessions where id in ('old-upload', 'fresh-upload', 'dead-parse') order by id`);
    assert.deepEqual(remain.map((row) => row.id), ["dead-parse", "fresh-upload"]);
    await q(`delete from estimating_upload_sessions where id = 'fresh-upload'`);
    const cascaded = await q<{ n: number }>(`select count(*)::int as n from estimating_upload_chunks where upload_id = 'fresh-upload'`);
    assert.equal(Number(cascaded[0].n), 0);
    const cleared = await startEstimatingUpload(q, owner, { filename: "again.xlsx", ext: "xlsx", totalChunks: 1, secret });
    await putEstimatingChunk(q, owner, { id: cleared.id, seq: 0, bytes: Uint8Array.from([4]) });
    const removed = await clearEstimatingUpload(q, owner, cleared.id);
    assert.equal(removed.chunks, 1);
    await assert.rejects(
      clearEstimatingUpload(q, estimator, cleared.id),
      (err: unknown) => err instanceof ImportError,
    );
    const listed = await (await import("./estimating-workbook-run.ts")).listEstimating(q, owner);
    assert.equal(JSON.stringify(listed.uploads).includes("SECRET"), false);
    assert.equal(uploadFollowUp(undefined).kind, "wait");
    assert.equal(uploadFollowUp({ state: "failed", message: "" }).kind, "fail");
    assert.equal(isClientAbort(Object.assign(new Error("The operation was aborted"), { name: "AbortError" })), true);
    assert.equal(isClientAbort(new Error("The operation was aborted")), true);
    assert.equal(isClientAbort(new Error("Could not read that workbook.", { cause: Object.assign(new Error("aborted"), { name: "AbortError" }) })), true);
    assert.equal(isClientAbort(new Error("Could not read that workbook.")), false);
    const server = readFileSync(new URL("./estimating-workbook.ts", import.meta.url), "utf8");
    assert.equal(server.includes("stallMs"), false);
    assert.match(server, /return await finish/);
    const run = readFileSync(new URL("./estimating-workbook-run.ts", import.meta.url), "utf8");
    const stage = run.slice(run.indexOf("export async function stageEstimating"), run.indexOf("export type EstimatingPreview"));
    assert.ok(stage.indexOf("await requireCleanUpload") >= 0);
    assert.ok(stage.indexOf("await requireCleanUpload") < stage.indexOf("parseEstimatingOffThread"));
    assert.equal(stage.includes("setTimeout"), false);
    const job = run.slice(run.indexOf("async function runUploadParse"), run.indexOf("export type EstimatingUploadStatus"));
    assert.ok(job.indexOf("parsingUploads.add") < job.indexOf("stageStoredUpload"));
    assert.match(run, /uploadFailureText/);
    assert.match(job, /safeUploadMessage/);
  });

  it("keeps the heap cap in range and logs timings as counts only", async () => {
    assert.equal(estimatingParseHeapMb({} as NodeJS.ProcessEnv), 4096);
    assert.equal(estimatingParseHeapMb({ CROK_ESTIMATING_PARSE_HEAP_MB: "128" } as NodeJS.ProcessEnv), 4096);
    assert.equal(estimatingParseHeapMb({ CROK_ESTIMATING_PARSE_HEAP_MB: "511" } as NodeJS.ProcessEnv), 4096);
    assert.equal(estimatingParseHeapMb({ CROK_ESTIMATING_PARSE_HEAP_MB: "512" } as NodeJS.ProcessEnv), 512);
    assert.equal(estimatingParseHeapMb({ CROK_ESTIMATING_PARSE_HEAP_MB: "2048" } as NodeJS.ProcessEnv), 2048);
    assert.equal(estimatingParseHeapMb({ CROK_ESTIMATING_PARSE_HEAP_MB: "4096" } as NodeJS.ProcessEnv), 4096);
    assert.equal(estimatingParseHeapMb({ CROK_ESTIMATING_PARSE_HEAP_MB: "6144" } as NodeJS.ProcessEnv), 6144);
    assert.equal(estimatingParseHeapMb({ CROK_ESTIMATING_PARSE_HEAP_MB: "6145" } as NodeJS.ProcessEnv), 4096);
    assert.equal(estimatingParseHeapMb({ CROK_ESTIMATING_PARSE_HEAP_MB: "4096.5" } as NodeJS.ProcessEnv), 4096);
    assert.equal(estimatingParseYoungMb(4096), 256);
    assert.equal(estimatingParseYoungMb(512), 128);
    assert.equal(estimatingParseTimingEnabled({} as NodeJS.ProcessEnv), false);
    const sample = estimatingParseTimingLine({
      readMs: 1.2,
      sheetsMs: 2,
      mapMs: 3,
      modelMs: 4,
      extractMs: 5,
      gzipMs: 6,
      sheets: 7,
      cells: 8,
    });
    assert.equal(sample, "estimating parse read=1ms sheets=2ms map=3ms model=4ms extract=5ms gzip=6ms sheetCount=7 cells=8");
    assert.equal(
      estimatingParseProgressLine({ stage: "read", sheetsDone: 2, sheetsTotal: 9, cells: 40, elapsedMs: 15.2, heapMb: 128.4 }),
      "estimating parse stage=read sheetsDone=2 sheetsTotal=9 cells=40 elapsed=15ms heapMb=128",
    );
    assert.equal(
      estimatingParseProgressLine({ stage: "nope", sheetsDone: 1, sheetsTotal: 1, cells: 1, elapsedMs: 1, heapMb: 12, outcome: "timeout" }),
      "estimating parse stage=read sheetsDone=1 sheetsTotal=1 cells=1 elapsed=1ms heapMb=12 outcome=timeout",
    );
    const doc = readFileSync(new URL("../../docs/self-host-prod.md", import.meta.url), "utf8");
    assert.match(doc, /journalctl -u crok\.service -o cat --no-pager \| grep 'estimating parse'/);
    const prev = process.env.CROK_ESTIMATING_PARSE_TIMING;
    process.env.CROK_ESTIMATING_PARSE_TIMING = "1";
    const seen: string[] = [];
    const orig = console.info;
    console.info = (...args: unknown[]) => {
      seen.push(args.map((part) => String(part)).join(" "));
    };
    try {
      const parsed = await parseEstimatingOffThread(
        { bytes: syntheticWorkbook().bytes, ext: "xlsx", saved: null, existing: [] },
        30_000,
      );
      assert.ok(parsed.timing.sheets >= 1);
      assert.ok(parsed.timing.cells > 0);
    } finally {
      console.info = orig;
      if (prev === undefined) delete process.env.CROK_ESTIMATING_PARSE_TIMING;
      else process.env.CROK_ESTIMATING_PARSE_TIMING = prev;
    }
    const text = seen.join("\n");
    assert.match(text, /estimating parse stage=read sheetsDone=\d+ sheetsTotal=\d+ cells=\d+ elapsed=\d+ms heapMb=\d+/);
    assert.match(text, /estimating parse stage=gzip sheetsDone=\d+ sheetsTotal=\d+ cells=\d+ elapsed=\d+ms heapMb=\d+/);
    assert.match(text, /estimating parse assemblyMiss uMissing=\d+ uTemplate=\d+ vwMatch=\d+ refRow=\d+ matchArg=\d+/);
    assert.match(text, /estimating parse read=\d+ms sheets=\d+ms map=\d+ms model=\d+ms extract=\d+ms gzip=\d+ms sheetCount=\d+ cells=\d+/);
    assert.equal(text.includes("SECRET"), false);
    assert.equal(text.includes("ASM"), false);
    assert.equal(text.includes("Main list"), false);
    assert.equal(text.includes("PN-"), false);
  });

  it("logs the last stage when a parse stops", async () => {
    const seen: string[] = [];
    const orig = console.info;
    console.info = (...args: unknown[]) => {
      seen.push(args.map((part) => String(part)).join(" "));
    };
    try {
      await assert.rejects(
        parseEstimatingOffThread(
          { bytes: syntheticWorkbook().bytes, ext: "xlsx", saved: null, existing: [], stallMs: 5_000 },
          400,
        ),
        (err: unknown) => err instanceof ImportError && err.message.startsWith("That workbook took too long to read."),
      );
      await assert.rejects(
        parseEstimatingOffThread({ bytes: Uint8Array.from([1, 2, 3, 4]), ext: "xlsx", saved: null, existing: [] }, 10_000),
        (err: unknown) => err instanceof ImportError && /^Could not read that workbook\. Ref [0-9a-f]{8}\.$/.test(err.message),
      );
    } finally {
      console.info = orig;
    }
    const text = seen.join("\n");
    assert.match(text, /estimating parse stage=read sheetsDone=\d+ sheetsTotal=\d+ cells=\d+ elapsed=\d+ms heapMb=\d+ outcome=timeout/);
    assert.match(text, /estimating parse stage=read sheetsDone=\d+ sheetsTotal=\d+ cells=\d+ elapsed=\d+ms heapMb=\d+ outcome=error/);
    assert.equal(text.includes("SECRET"), false);
    assert.equal(text.includes("ASM"), false);
  });

  it("imports assembly codes that match a material part and keeps named catalog prices", async () => {
    await q(
      `insert into parts (user_id, part_number, description, unit_cost, is_assembly, labor_hours)
       values ('doug', 'COLL-OLD', 'Leave this material', 2, false, 0)`,
    );
    const id = await stageEstimating(q, tx, owner, { filename: "collision.xlsx", bytes: collisionWorkbook(), ext: "xlsx", secret });
    const preview = await previewEstimating(q, owner, id, secret);
    assert.equal(preview.model.counts.assemblyPartHits, 2);
    assert.equal(preview.model.mapping.assemblyPartConflict, "promote");
    const stopped = { ...preview.model, mapping: { ...preview.model.mapping, assemblyPartConflict: "stop" as const } };
    const { blockingIssue } = await import("./estimating-workbook-core.ts");
    assert.equal(blockingIssue(stopped), "assembly_part");
    await q(
      `update shop_import_batches set mapping = jsonb_set(mapping, '{assemblyPartConflict}', '"skip"') where id = $1`,
      [id],
    );
    let step = await commitEstimating(q, tx, owner, id, secret);
    for (let i = 0; i < 40 && !step.done; i += 1) step = await commitEstimating(q, tx, owner, id, secret);
    assert.equal(step.done, true);
    const old = await q<{ description: string; is_assembly: boolean; n: number; unit_cost: number }>(
      `select description, coalesce(is_assembly, false) as is_assembly, unit_cost,
              (select count(*)::int from parts where user_id = 'doug' and part_number = 'COLL-OLD') as n
       from parts where user_id = 'doug' and part_number = 'COLL-OLD'`,
    );
    assert.equal(old[0].description, "COLL-OLD");
    assert.equal(old[0].is_assembly, true);
    assert.equal(Number(old[0].n), 1);
    const created = await q<{ part_number: string; is_assembly: boolean; manufacturer: string; catalogs: string; unit_cost: number }>(
      `select part_number, coalesce(is_assembly, false) as is_assembly, manufacturer, catalogs::text, unit_cost
       from parts where user_id = 'doug' and part_number in ('COLL-NEW', 'COLL-DUP', 'COLL-OK', 'COLL-BIT')
       order by part_number, is_assembly`,
    );
    assert.deepEqual(
      created.map((row) => `${row.part_number}:${row.is_assembly}`),
      ["COLL-BIT:false", "COLL-DUP:false", "COLL-NEW:false", "COLL-NEW:true", "COLL-OK:true"],
    );
    const material = created.find((row) => row.part_number === "COLL-NEW" && row.is_assembly === false);
    const gvossKit = created.find((row) => row.part_number === "COLL-NEW" && row.is_assembly === true);
    assert.equal(material?.manufacturer, "ACME");
    assert.equal(JSON.parse(gvossKit?.catalogs ?? "[]").includes("GVOSS All Templates"), true);
    // COLL-NEW already has a template member, so the GVOSS list price (3) does not replace I6 (4).
    assert.equal(Number(gvossKit?.unit_cost), 4);
    const stem = "A".repeat(120);
    const long = await q<{ n: number }>(
      `select count(*)::int as n from parts where user_id = 'doug' and part_number = $1`,
      [stem],
    );
    assert.equal(Number(long[0].n), 1);
    const members = await q<{ assembly: string; component: string; qty: number }>(
      `select a.part_number as assembly, c.part_number as component, m.qty
       from assembly_members m
       join parts a on a.id = m.assembly_id
       join parts c on c.id = m.component_id
       where a.user_id = 'doug' and a.part_number in ('COLL-OLD', 'COLL-NEW', 'COLL-OK')
       order by a.part_number, c.part_number`,
    );
    assert.deepEqual(
      members.map((row) => `${row.assembly}:${row.component}:${Number(row.qty)}`),
      ["COLL-NEW:COLL-BIT:1", "COLL-OK:COLL-BIT:1", "COLL-OLD:COLL-BIT:1"],
    );
    const lists = await q<{ catalog: string; filename: string; status: string }>(
      `select catalog, filename, status from price_lists where shop_id = 'doug' and import_batch_id = $1 order by catalog`,
      [id],
    );
    assert.deepEqual(
      lists.map((row) => `${row.catalog}:${row.filename}:${row.status}`),
      [
        "GVOSS All Templates:GVOSS All Templates:applied",
        "Material:Preferred parts:applied",
        "PARTLIST:PARTLIST:applied",
        "SpecialPricing:SpecialPricing:applied",
      ],
    );
    const prices = await q<{ catalog: string; unit_cost: number }>(
      `select l.catalog, r.unit_cost
       from price_list_rows r join price_lists l on l.id = r.list_id
       where l.import_batch_id = $1 and r.part_number = 'COLL-NEW'
       order by l.catalog`,
      [id],
    );
    assert.deepEqual(
      prices.map((row) => `${row.catalog}:${Number(row.unit_cost)}`),
      ["GVOSS All Templates:3", "Material:4", "PARTLIST:11", "SpecialPricing:7"],
    );
    const saved = await q<{ options: string }>(`select options::text from shop_import_batches where id = $1`, [id]);
    const cursor = JSON.parse(saved[0].options) as { commit?: { assembliesSkipped?: number } };
    assert.equal(cursor.commit?.assembliesSkipped, 0);
    const logs = await q<{ detail: string }>(`select detail from shop_import_log where batch_id = $1`, [id]);
    const blob = logs.map((row) => row.detail).join("\n");
    assert.match(blob, /assemblies_skipped=0/);
    for (const canary of ["COLL-OLD", "COLL-NEW", "COLL-OK", "COLL-BIT", "COLL-DUP", "PARTLIST", "GVOSS", stem]) {
      assert.equal(blob.includes(canary), false, canary);
    }
    let undone = await undoEstimating(q, tx, owner, id);
    for (let i = 0; i < 40 && !undone.done; i += 1) undone = await undoEstimating(q, tx, owner, id);
    assert.equal(undone.done, true);
    const left = await q<{ n: number }>(
      `select count(*)::int as n from parts where user_id = 'doug' and part_number in ('COLL-NEW', 'COLL-DUP', 'COLL-OK', 'COLL-BIT', $1)`,
      [stem],
    );
    assert.equal(Number(left[0].n), 0);
    const kept = await q<{ n: number; description: string; is_assembly: boolean; unit_cost: number; members: number }>(
      `select count(*)::int as n, max(description) as description,
              coalesce(bool_or(is_assembly), false) as is_assembly, coalesce(max(unit_cost), 0) as unit_cost,
              (select count(*)::int from assembly_members m
               join parts a on a.id = m.assembly_id
               where a.user_id = 'doug' and a.part_number = 'COLL-OLD') as members
       from parts where user_id = 'doug' and part_number = 'COLL-OLD'`,
    );
    assert.equal(Number(kept[0].n), 1);
    assert.equal(kept[0].description, "Leave this material");
    assert.equal(kept[0].is_assembly, false);
    assert.equal(Number(kept[0].unit_cost), 2);
    assert.equal(Number(kept[0].members), 0);
  });

  it("refuses the import when assembly codes match part numbers and stop is selected", async () => {
    await q(
      `delete from assembly_members where user_id = 'doug' and (
         assembly_id in (select id from parts where user_id = 'doug' and part_number like 'COLL-%')
         or component_id in (select id from parts where user_id = 'doug' and part_number like 'COLL-%')
       )`,
    );
    await q(`delete from parts where user_id = 'doug' and part_number like 'COLL-%' and part_number <> 'COLL-OLD'`);
    await q(
      `update parts set description = 'Leave this material', unit_cost = 2, list_price = 0, is_assembly = false, labor_hours = 0
       where user_id = 'doug' and part_number = 'COLL-OLD'`,
    );
    await q(
      `insert into parts (user_id, part_number, description, unit_cost, is_assembly, labor_hours)
       select 'doug', 'COLL-OLD', 'Leave this material', 2, false, 0
       where not exists (select 1 from parts where user_id = 'doug' and part_number = 'COLL-OLD')`,
    );
    const id = await stageEstimating(q, tx, owner, { filename: "collision-stop.xlsx", bytes: collisionWorkbook(), ext: "xlsx", secret });
    const preview = await previewEstimating(q, owner, id, secret);
    assert.equal(preview.model.counts.assemblyPartHits, 2);
    await saveEstimatingMapping(q, owner, id, { ...preview.model.mapping, assemblyPartConflict: "stop" }, null, secret);
    await assert.rejects(
      () => commitEstimating(q, tx, owner, id, secret),
      (err: unknown) => err instanceof ImportError && err.message === "The import needs a choice before it can be saved.",
    );
    const status = await q<{ status: string }>(`select status from shop_import_batches where id = $1`, [id]);
    assert.equal(status[0].status, "staged");
    const old = await q<{ description: string; is_assembly: boolean }>(
      `select description, coalesce(is_assembly, false) as is_assembly
       from parts where user_id = 'doug' and part_number = 'COLL-OLD'`,
    );
    assert.equal(old[0].description, "Leave this material");
    assert.equal(old[0].is_assembly, false);
    const created = await q<{ n: number }>(
      `select count(*)::int as n from parts where user_id = 'doug' and part_number in ('COLL-NEW', 'COLL-OK', 'COLL-BIT')`,
    );
    assert.equal(Number(created[0].n), 0);
    const lists = await q<{ n: number }>(`select count(*)::int as n from price_lists where import_batch_id = $1`, [id]);
    assert.equal(Number(lists[0].n), 0);
  });

  it("finishes a customer-less commit without opening the workbook", async () => {
    const before = process.memoryUsage().heapUsed;
    const inserted = await q<{ id: number }>(
      `insert into shop_import_batches
         (shop_id, kind, filename, filename_sealed, source_format, status, headers, mapping, options, row_count, summary, created_by)
       values ('doug', 'estimating_workbook', '', '', 'estimating', 'committing', '[]', $1, $2, 0, $3, 'doug')
       returning id`,
      [
        JSON.stringify({ customerId: null }),
        JSON.stringify({ commit: { phase: "customers", offset: 0 } }),
        JSON.stringify({ counts: { assemblies: 4 }, issues: [] }),
      ],
    );
    const id = Number(inserted[0].id);
    const step = await commitEstimating(q, tx, owner, id, secret);
    const after = process.memoryUsage().heapUsed;
    assert.deepEqual(step, { done: true, phase: "finish", status: "committed", assemblies: 4 });
    assert.ok(after - before < 64 * 1024 * 1024, `light commit grew ${after - before} bytes`);
    const row = await q<{ status: string; committed_at: string | null }>(
      `select status, committed_at::text from shop_import_batches where id = $1`,
      [id],
    );
    assert.equal(row[0].status, "committed");
    assert.ok(row[0].committed_at);
    const again = await commitEstimating(q, tx, owner, id, secret);
    assert.deepEqual(again, { done: true, phase: "committed", status: "committed", assemblies: 4 });
  });

  it("undoes a committing batch, members before parts, and refuses discard", async () => {
    const inserted = await q<{ id: number }>(
      `insert into shop_import_batches
         (shop_id, kind, filename, filename_sealed, source_format, status, headers, mapping, options, row_count, summary, created_by)
       values ('doug', 'estimating_workbook', '', '', 'estimating', 'committing', '[]', '{}', '{}', 0, '{}', 'doug')
       returning id`,
    );
    const id = Number(inserted[0].id);
    const list = await q<{ id: number }>(
      `insert into price_lists (shop_id, owner_user_id, catalog, filename, status, created_by, import_batch_id)
       values ('doug', 'doug', 'Material', 'Preferred parts', 'pending', 'doug', $1) returning id`,
      [id],
    );
    await q(
      `insert into price_list_rows (list_id, part_number, description, unit_cost, list_price, action)
       values ($1, 'UNDO-COMP', 'Component', 1, 1, 'insert'),
             ($1, 'UNDO-ASM', 'Assembly', 2, 2, 'insert')`,
      [list[0].id],
    );
    const component = await q<{ id: number }>(
      `insert into parts (user_id, part_number, description, unit_cost, is_assembly) values ('doug', 'UNDO-COMP', 'Component', 1, false) returning id`,
    );
    const assembly = await q<{ id: number }>(
      `insert into parts (user_id, part_number, description, unit_cost, is_assembly) values ('doug', 'UNDO-ASM', 'Assembly', 2, true) returning id`,
    );
    const member = await q<{ id: number }>(
      `insert into assembly_members (user_id, assembly_id, component_id, qty) values ('doug', $1, $2, 1) returning id`,
      [assembly[0].id, component[0].id],
    );
    const journal: [number, string, string][] = [
      [1, "price_lists", String(list[0].id)],
      [2, "parts", String(component[0].id)],
      [3, "parts", String(assembly[0].id)],
      [4, "assembly_members", String(member[0].id)],
    ];
    for (const [seq, table, entity] of journal) {
      await q(
        `insert into estimating_import_undo (batch_id, shop_id, seq, action, entity_table, entity_id)
         values ($1, 'doug', $2, 'insert', $3, $4)`,
        [id, seq, table, entity],
      );
    }
    await assert.rejects(() => discardEstimating(q, owner, id), (err: unknown) => err instanceof ImportError);
    const still = await q<{ status: string }>(`select status from shop_import_batches where id = $1`, [id]);
    assert.equal(still[0].status, "committing");
    const order: string[] = [];
    const recordingTx: Tx = async (fn) =>
      tx(async (inner) =>
        fn(async (text, params) => {
          const sql = String(text).replace(/\s+/g, " ").trim().toLowerCase();
          if (sql.startsWith("delete from ")) order.push(`${sql.split(" ")[2]}:${String(params?.[0] ?? "")}`);
          return inner(text, params ?? []);
        }),
      );
    const undone = await undoEstimating(q, recordingTx, owner, id);
    assert.equal(undone.done, true);
    const memberAt = order.findIndex((row) => row.startsWith("assembly_members:"));
    const componentAt = order.findIndex((row) => row === `parts:${component[0].id}`);
    const assemblyAt = order.findIndex((row) => row === `parts:${assembly[0].id}`);
    assert.ok(memberAt >= 0 && componentAt > memberAt && assemblyAt > memberAt);
    const left = await q<{ parts: number; members: number; lists: number; rows: number; status: string }>(
      `select
         (select count(*)::int from parts where user_id = 'doug' and part_number in ('UNDO-COMP', 'UNDO-ASM')) as parts,
         (select count(*)::int from assembly_members where id = $2) as members,
         (select count(*)::int from price_lists where id = $3) as lists,
         (select count(*)::int from price_list_rows where list_id = $3) as rows,
         (select status from shop_import_batches where id = $1) as status`,
      [id, member[0].id, list[0].id],
    );
    assert.equal(Number(left[0].parts), 0);
    assert.equal(Number(left[0].members), 0);
    assert.equal(Number(left[0].lists), 0);
    assert.equal(Number(left[0].rows), 0);
    assert.equal(left[0].status, "undone");
  });

  it("returns a counts-only message when a part number is already taken", async () => {
    const open = await q<{ id: number }>(
      `select id from shop_import_batches where shop_id = 'doug' and kind = 'estimating_workbook' and status = 'staged'`,
    );
    for (const row of open) await discardEstimating(q, owner, Number(row.id));
    await q(`delete from assembly_members where user_id = 'doug' and assembly_id in (select id from parts where user_id = 'doug' and part_number like 'COLL-%')`);
    await q(`delete from parts where user_id = 'doug' and (part_number like 'COLL-%' or part_number = $1)`, ["A".repeat(120)]);
    const id = await stageEstimating(q, tx, owner, { filename: "conflict.xlsx", bytes: collisionWorkbook(), ext: "xlsx", secret });
    const leak = "LEAK-PN-XYZ";
    const boomTx: Tx = async (fn) =>
      tx(async (inner) =>
        fn(async (text, params) => {
          if (String(text).includes("'Assembly', 'Assembly'")) {
            const err = new Error(`duplicate key value violates unique constraint "parts_user_number_idx" Key (part_number)=(${leak})`) as Error & {
              code: string;
              constraint: string;
            };
            err.code = "23505";
            err.constraint = "parts_user_number_idx";
            throw err;
          }
          return inner(text, params ?? []);
        }),
      );
    await assert.rejects(
      async () => {
        let step = await commitEstimating(q, boomTx, owner, id, secret);
        for (let i = 0; i < 40 && !step.done; i += 1) step = await commitEstimating(q, boomTx, owner, id, secret);
      },
      (err: unknown) => err instanceof ImportError && err.message === ESTIMATING_PART_CONFLICT && !err.message.includes(leak),
    );
    const status = await q<{ status: string }>(`select status from shop_import_batches where id = $1`, [id]);
    assert.equal(status[0].status, "committing");
    const logs = await q<{ detail: string }>(`select detail from shop_import_log where batch_id = $1`, [id]);
    const blob = logs.map((row) => row.detail).join("\n");
    assert.match(blob, /error_type=conflict/);
    assert.equal(blob.includes(leak), false);
    assert.equal(blob.includes("COLL-"), false);
    await assert.rejects(() => discardEstimating(q, owner, id), (err: unknown) => err instanceof ImportError);
    let undone = await undoEstimating(q, tx, owner, id);
    for (let i = 0; i < 20 && !undone.done; i += 1) undone = await undoEstimating(q, tx, owner, id);
    assert.equal(undone.done, true);
  });

  it("backfills GVOSS rows as assemblies and missing PARTLIST parts without a row cap", async () => {
    const run = readFileSync(join(import.meta.dirname, "estimating-workbook-run.ts"), "utf8");
    assert.doesNotMatch(run, /limit\s+30000|slice\(0,\s*30000\)|MAX_PARTS\s*=\s*30000/);
    await q(
      `insert into parts (user_id, part_number, description, unit_cost, is_assembly, catalogs, labor_hours)
       values ('gvoss-bf', 'PN-SHARED', 'Shared', 40, false, '["PARTLIST"]', 0),
              ('gvoss-bf', 'PN-CHILD', 'Child', 3, false, '["PARTLIST"]', 0)`,
    );
    const ids = await q<{ id: number; part_number: string }>(
      `select id, part_number from parts where user_id = 'gvoss-bf' order by part_number`,
    );
    const child = ids.find((row) => row.part_number === "PN-CHILD")!;
    const kit = await q<{ id: number }>(
      `insert into parts (user_id, part_number, description, unit_cost, is_assembly, catalogs, labor_hours)
       values ('gvoss-bf', 'TPL-1', 'Template', 1, true, '[]', 0) returning id`,
    );
    await q(`insert into assembly_members (user_id, assembly_id, component_id, qty) values ('gvoss-bf', $1, $2, 2)`, [
      kit[0].id,
      child.id,
    ]);
    const gvoss = await q<{ id: number }>(
      `insert into price_lists (shop_id, owner_user_id, catalog, filename, status, created_by, import_batch_id)
       values ('gvoss-bf', 'gvoss-bf', 'GVOSS All Templates', 'GVOSS All Templates', 'pending', 'gvoss-bf', 7) returning id`,
    );
    await q(
      `insert into price_list_rows (list_id, part_number, description, unit_cost, list_price, action)
       values ($1, 'PN-SHARED', 'Shared', 9, 9, 'update'),
              ($1, 'TPL-1', 'Template', 15, 15, 'insert'),
              ($1, 'PN-ONLY', 'Only', 2, 2, 'insert')`,
      [gvoss[0].id],
    );
    const partList = await q<{ id: number }>(
      `insert into price_lists (shop_id, owner_user_id, catalog, filename, status, created_by, import_batch_id)
       values ('gvoss-bf', 'gvoss-bf', 'PARTLIST', 'PARTLIST', 'pending', 'gvoss-bf', 7) returning id`,
    );
    await q(
      `insert into price_list_rows (list_id, part_number, description, unit_cost, list_price, action)
       values ($1, 'PN-MISSING', 'Missing', 5, 5, 'insert')`,
      [partList[0].id],
    );
    const sql = readFileSync(join(import.meta.dirname, "..", "..", "migrations", "0186_gvoss_assemblies.sql"), "utf8");
    await db.exec(sql);
    await db.exec(sql);
    const rows = await q<{ part_number: string; is_assembly: boolean; unit_cost: number; catalogs: string }>(
      `select part_number, coalesce(is_assembly, false) as is_assembly, unit_cost, catalogs::text
       from parts where user_id = 'gvoss-bf' order by part_number, is_assembly`,
    );
    const line = (part: string, assembly: boolean) => rows.find((row) => row.part_number === part && row.is_assembly === assembly);
    assert.equal(Number(line("PN-SHARED", false)?.unit_cost), 40);
    assert.equal(JSON.parse(line("PN-SHARED", false)?.catalogs ?? "[]").includes("PARTLIST"), true);
    assert.equal(Number(line("PN-SHARED", true)?.unit_cost), 9);
    assert.equal(JSON.parse(line("PN-SHARED", true)?.catalogs ?? "[]").includes("GVOSS All Templates"), true);
    assert.equal(Number(line("TPL-1", true)?.unit_cost), 15);
    assert.equal(line("TPL-1", false), undefined);
    assert.equal(Number(line("PN-ONLY", true)?.unit_cost), 2);
    assert.equal(Number(line("PN-MISSING", false)?.unit_cost), 5);
    assert.equal(line("PN-MISSING", true), undefined);
    const members = await q<{ assembly: string; component: string; qty: number }>(
      `select a.part_number as assembly, c.part_number as component, m.qty
       from assembly_members m
       join parts a on a.id = m.assembly_id
       join parts c on c.id = m.component_id
       where a.user_id = 'gvoss-bf'
       order by a.part_number, c.part_number`,
    );
    assert.deepEqual(
      members.map((row) => `${row.assembly}:${row.component}:${Number(row.qty)}`),
      ["PN-ONLY:PN-ONLY:1", "PN-SHARED:PN-SHARED:1", "TPL-1:PN-CHILD:2"],
    );
    const kits = rows.filter((row) => row.is_assembly && JSON.parse(row.catalogs).includes("GVOSS All Templates"));
    assert.equal(kits.length, 3);
  });

  it("writes template Eng and Shop hours when a wide formula row is committed", async () => {
    const file = hourTemplateWorkbook();
    const id = await stageEstimating(q, tx, owner, { filename: file.filename, bytes: file.bytes, ext: "xlsx", secret });
    const preview = await previewEstimating(q, owner, id, secret);
    const page = previewPage(preview.model, "Assemblies", 0);
    const asm = page.view.assemblies.find((row) => row.code === "HOUR-ASM");
    const hours = Object.fromEntries((asm?.templateHours ?? []).map((row) => [row.code, row.hours]));
    assert.equal(hours.eng, 2.4);
    assert.equal(hours.shop, 3);
    assert.equal(hours.su_db, 0.6);
    assert.equal(asm?.hours, 1.5);
    let step = await commitEstimating(q, tx, owner, id, secret);
    for (let i = 0; i < 40 && !step.done; i += 1) step = await commitEstimating(q, tx, owner, id, secret);
    assert.equal(step.done, true);
    assert.equal(step.assemblies, preview.model.counts.assemblies);
    const stored = await q<{ code: string; hours: number }>(
      `select ht.code, ph.hours
       from part_hours ph
       join hour_types ht on ht.id = ph.hour_type_id
       join parts p on p.id = ph.part_id
       where p.user_id = 'doug' and p.part_number = 'HOUR-ASM' and coalesce(p.is_assembly, false) = true
       order by ht.code`,
    );
    const byCode = Object.fromEntries(stored.map((row) => [row.code, Number(row.hours)]));
    assert.equal(byCode.eng, 2.4);
    assert.equal(byCode.shop, 3);
    assert.equal(byCode.su_db, 0.6);
    const labor = await q<{ labor_hours: number }>(
      `select labor_hours from parts where user_id = 'doug' and part_number = 'HOUR-ASM' and coalesce(is_assembly, false) = true`,
    );
    assert.equal(Number(labor[0]?.labor_hours), 3);
  });

  it("resumes a preferred apply that stopped before the last of three catalog lists", async () => {
    const file = namedCatalogWorkbook();
    const id = await stageEstimating(q, tx, owner, { filename: file.filename, bytes: file.bytes, ext: "xlsx", secret });
    const preview = await previewEstimating(q, owner, id, secret);
    await saveEstimatingMapping(q, owner, id, preview.model.mapping, null, secret);
    let step = await commitEstimating(q, tx, owner, id, secret, { stallApplyAt: 2 });
    for (let i = 0; i < 40 && !(step.phase === "apply" && step.offset === 2 && step.done === false); i += 1) {
      assert.equal(step.done, false);
      step = await commitEstimating(q, tx, owner, id, secret, { stallApplyAt: 2 });
    }
    assert.equal(step.done, false);
    assert.equal(step.status, "committing");
    assert.equal(step.phase, "apply");
    assert.equal(step.offset, 2);
    const mid = await q<{ filename: string; status: string; options: string }>(
      `select l.filename, l.status, b.options::text
       from shop_import_batches b
       join price_lists l on l.import_batch_id = b.id
       where b.id = $1
       order by l.filename`,
      [id],
    );
    const byName = Object.fromEntries(mid.map((row) => [row.filename, row.status]));
    assert.equal(byName["GVOSS All Templates"], "applied");
    assert.equal(byName.SpecialPricing, "applied");
    assert.equal(byName.PARTLIST, "pending");
    const saved = JSON.parse(mid[0].options) as { commit?: { phase?: string; which?: string; catalogAt?: number; offset?: number; catalogListIds?: number[] } };
    assert.equal(saved.commit?.phase, "apply");
    assert.equal(saved.commit?.which, "preferred");
    assert.equal(saved.commit?.catalogAt, 0);
    assert.equal(saved.commit?.offset, 2);
    assert.equal(saved.commit?.catalogListIds?.length, 3);
    let slow = false;
    let again = await commitEstimating(q, tx, owner, id, secret, {
      beforeApply: async (index) => {
        if (index !== 2) return;
        slow = true;
        await new Promise((resolve) => setTimeout(resolve, 40));
      },
    });
    for (let i = 0; i < 10 && !again.done; i += 1) {
      again = await commitEstimating(q, tx, owner, id, secret, {
        beforeApply: async (index) => {
          if (index !== 2) return;
          slow = true;
          await new Promise((resolve) => setTimeout(resolve, 40));
        },
      });
    }
    assert.equal(slow, true);
    assert.equal(again.done, true);
    assert.equal(again.status, "committed");
    assert.equal(again.phase, "finish");
    const done = await q<{ filename: string; status: string; batch: string }>(
      `select l.filename, l.status, b.status as batch
       from shop_import_batches b
       join price_lists l on l.import_batch_id = b.id
       where b.id = $1
       order by l.filename`,
      [id],
    );
    assert.equal(done[0].batch, "committed");
    for (const row of done) assert.equal(row.status, "applied", row.filename);
  });

  it("resumes batch 17's apply cursor and chunks a large PARTLIST without the workbook", async () => {
    const shop = "apply17";
    const actor: ImportActor = { userId: shop, shopId: shop, role: "owner", isOwner: true };
    const lists = await q<{ id: number }>(
      `insert into price_lists (shop_id, owner_user_id, catalog, filename, status, created_by)
       values
         ($1, $1, 'PARTLIST', 'PARTLIST', 'pending', $1),
         ($1, $1, 'SpecialPricing', 'SpecialPricing', 'applied', $1),
         ($1, $1, 'GVOSS All Templates', 'GVOSS All Templates', 'applied', $1)
       returning id`,
      [shop],
    );
    const partId = Number(lists[0].id);
    const specialId = Number(lists[1].id);
    const gvossId = Number(lists[2].id);
    const rows = 2000;
    for (let start = 0; start < rows; start += 500) {
      const params: unknown[] = [];
      const values: string[] = [];
      const end = Math.min(rows, start + 500);
      for (let i = start; i < end; i += 1) {
        params.push(partId, `PL-${i}`, `Synthetic ${i}`, 1 + (i % 5));
        const b = params.length - 4;
        values.push(`($${b + 1}, $${b + 2}, $${b + 3}, 'ea', $${b + 4}, $${b + 4}, 'insert')`);
      }
      await q(
        `insert into price_list_rows (list_id, part_number, description, uom, unit_cost, list_price, action) values ${values.join(",")}`,
        params,
      );
    }
    const cursor = {
      phase: "apply",
      which: "preferred",
      offset: 2,
      catalogAt: 0,
      catalogListIds: [partId, specialId, gvossId],
      fallbackListId: null,
      preferredListId: null,
      assembliesSkipped: 1,
    };
    const inserted = await q<{ id: number }>(
      `insert into shop_import_batches
         (shop_id, kind, filename, filename_sealed, source_format, status, headers, mapping, options, row_count, summary, created_by)
       values ($1, 'estimating_workbook', '', '', 'estimating', 'committing', '[]', '{}', $2, 0, $3, $1)
       returning id`,
      [shop, JSON.stringify({ commit: cursor }), JSON.stringify({ counts: { assemblies: 4 }, issues: [] })],
    );
    const id = Number(inserted[0].id);
    const run = readFileSync(join(import.meta.dirname, "estimating-workbook-run.ts"), "utf8");
    const body = run.slice(run.indexOf("export async function commitEstimating"));
    assert.ok(body.indexOf('ahead.phase === "apply"') < body.indexOf("modelFor("));
    const lines: string[] = [];
    const orig = console.info;
    console.info = (...args: unknown[]) => {
      lines.push(args.map(String).join(" "));
    };
    let stalled: { done: boolean; status?: string; offset?: number; row?: number };
    try {
      stalled = await commitEstimating(q, tx, actor, id, secret, { stallApplyAt: 2 });
    } finally {
      console.info = orig;
    }
    assert.equal(stalled.done, false);
    assert.equal(stalled.status, "committing");
    assert.equal(stalled.offset, 2);
    assert.equal(stalled.row ?? 0, 0);
    const logged = lines.join("\n");
    assert.match(logged, /estimating commit batch=\d+ phase=apply offset=2 row=0 progress=0 reason=stall/);
    assert.equal(logged.includes("PL-"), false);
    assert.equal(logged.includes("Synthetic"), false);
    const first = await commitEstimating(q, tx, actor, id, secret, { maxApplyRows: 100, maxApplyChunks: 1 });
    assert.equal(first.done, false);
    assert.equal(first.phase, "apply");
    assert.equal(first.offset, 2);
    assert.equal(first.row, 100);
    assert.equal(first.status, "committing");
    const mid = await q<{ status: string; parts: number }>(
      `select status, (select count(*)::int from parts where user_id = $2 and part_number like 'PL-%') as parts
       from price_lists where id = $1`,
      [partId, shop],
    );
    assert.equal(mid[0].status, "pending");
    assert.equal(Number(mid[0].parts), 100);
    let step = first;
    for (let i = 0; i < 30 && !step.done; i += 1) {
      step = await commitEstimating(q, tx, actor, id, secret, { maxApplyRows: 100, maxApplyChunks: 1 });
    }
    assert.equal(step.done, true);
    assert.equal(step.status, "committed");
    const after = await q<{ batch: string; status: string; parts: number }>(
      `select b.status as batch, l.status,
              (select count(*)::int from parts where user_id = $2 and part_number like 'PL-%') as parts
       from shop_import_batches b
       join price_lists l on l.id = $1
       where b.id = $3`,
      [partId, shop, id],
    );
    assert.equal(after[0].batch, "committed");
    assert.equal(after[0].status, "applied");
    assert.equal(Number(after[0].parts), rows);
    const kept = await q<{ status: string }>(`select status from price_lists where id in ($1, $2)`, [specialId, gvossId]);
    assert.equal(kept.every((row) => row.status === "applied"), true);
  });

  it("reuses a staged file with the same bytes and ignores a repeat undo or discard", async () => {
    const bytes = Uint8Array.from([4, 5, 6, 7, 8]);
    const inserted = await q<{ id: number }>(
      `insert into shop_import_batches
         (shop_id, kind, filename, filename_sealed, source_format, status, headers, mapping, options, row_count, summary, created_by)
       values ('doug', 'estimating_workbook', '', '', 'estimating', 'staged', '[]', '{}', '{}', 0, '{}', 'doug')
       returning id`,
    );
    const id = Number(inserted[0].id);
    await q(`insert into estimating_workbook_hold (batch_id, shop_id, ext, bytes) values ($1, 'doug', 'xlsx', $2)`, [id, Buffer.from(bytes)]);
    const reused = await stageEstimating(q, tx, owner, { filename: "again.xlsx", bytes, ext: "xlsx", secret });
    assert.equal(reused, id);
    const tagged = await q<{ hash: string }>(`select options->>'contentHash' as hash from shop_import_batches where id = $1`, [id]);
    assert.equal(tagged[0].hash?.length, 64);
    const third = await stageEstimating(q, tx, owner, { filename: "third.xlsx", bytes, ext: "xlsx", secret });
    assert.equal(third, id);
    const count = await q<{ n: number }>(
      `select count(*)::int as n from shop_import_batches where shop_id = 'doug' and status = 'staged' and options->>'contentHash' = $1`,
      [tagged[0].hash],
    );
    assert.equal(Number(count[0].n), 1);
    await discardEstimating(q, owner, id);
    await discardEstimating(q, owner, id);
    const discarded = await q<{ status: string }>(`select status from shop_import_batches where id = $1`, [id]);
    assert.equal(discarded[0].status, "discarded");

    const undoneRow = await q<{ id: number }>(
      `insert into shop_import_batches
         (shop_id, kind, filename, filename_sealed, source_format, status, headers, mapping, options, row_count, summary, created_by)
       values ('doug', 'estimating_workbook', '', '', 'estimating', 'undone', '[]', '{}', '{}', 0, '{}', 'doug')
       returning id`,
    );
    const repeat = await undoEstimating(q, tx, owner, Number(undoneRow[0].id));
    assert.equal(repeat.done, true);
    const still = await q<{ status: string }>(`select status from shop_import_batches where id = $1`, [undoneRow[0].id]);
    assert.equal(still[0].status, "undone");

    const committed = await commitEstimating(q, tx, owner, Number(undoneRow[0].id), secret);
    assert.equal(committed.done, true);
    assert.equal(committed.phase, "undone");

    const run = readFileSync(new URL("./estimating-workbook-run.ts", import.meta.url), "utf8");
    const list = run.slice(run.indexOf("export async function listEstimating"), run.indexOf("export const UPLOAD_CHUNK_BYTES"));
    assert.equal(list.includes("resumeEstimatingUploads"), false);
    const job = run.slice(run.indexOf("async function runUploadParse"), run.indexOf("export type EstimatingUploadStatus"));
    const fin = job.slice(job.indexOf("finally"));
    assert.ok(fin.indexOf("deleteUploadSession") >= 0);
    assert.ok(fin.indexOf("deleteUploadSession") < fin.indexOf("parsingUploads.delete"));
    assert.match(run, /parsingUploads\.has\(row\.id\)/);
  });

  it("undoes one committed batch when nothing later depends on it", async () => {
    const shop = "safe-undo";
    const lead: ImportActor = { userId: shop, shopId: shop, role: "owner", isOwner: true };
    const inserted = await q<{ id: number }>(
      `insert into shop_import_batches
         (shop_id, kind, filename, filename_sealed, source_format, status, headers, mapping, options, row_count, summary, created_by)
       values ($1, 'estimating_workbook', '', '', 'estimating', 'committed', '[]', '{}', '{}', 0, '{}', $1)
       returning id`,
      [shop],
    );
    const id = Number(inserted[0].id);
    const part = await q<{ id: number }>(
      `insert into parts (user_id, part_number, description, unit_cost, list_price, labor_hours, is_assembly)
       values ($1, 'SAFE-BIT', 'Bit', 1, 2, 0.25, false) returning id`,
      [shop],
    );
    const kit = await q<{ id: number }>(
      `insert into parts (user_id, part_number, description, unit_cost, list_price, labor_hours, is_assembly)
       values ($1, 'SAFE-KIT', 'Kit', 3, 4, 0, true) returning id`,
      [shop],
    );
    const member = await q<{ id: number }>(
      `insert into assembly_members (user_id, assembly_id, component_id, qty) values ($1, $2, $3, 1) returning id`,
      [shop, kit[0].id, part[0].id],
    );
    const journal: [number, string, string][] = [
      [1, "parts", String(part[0].id)],
      [2, "parts", String(kit[0].id)],
      [3, "assembly_members", String(member[0].id)],
    ];
    for (const [seq, table, entity] of journal) {
      await q(
        `insert into estimating_import_undo (batch_id, shop_id, seq, action, entity_table, entity_id)
         values ($1, $2, $3, 'insert', $4, $5)`,
        [id, shop, seq, table, entity],
      );
    }
    let undone = await undoEstimating(q, tx, lead, id);
    for (let i = 0; i < 5 && !undone.done; i += 1) undone = await undoEstimating(q, tx, lead, id);
    assert.equal(undone.done, true);
    const left = await q<{ parts: number; members: number; status: string }>(
      `select
         (select count(*)::int from parts where user_id = $1 and part_number in ('SAFE-BIT', 'SAFE-KIT')) as parts,
         (select count(*)::int from assembly_members where id = $2) as members,
         (select status from shop_import_batches where id = $3) as status`,
      [shop, member[0].id, id],
    );
    assert.equal(Number(left[0].parts), 0);
    assert.equal(Number(left[0].members), 0);
    assert.equal(left[0].status, "undone");
  });

  it("refuses a later-dependent undo, retires stale lists, and deletes only that history", async () => {
    const shop = "stale-shop";
    const lead: ImportActor = { userId: shop, shopId: shop, role: "owner", isOwner: true };
    const viewer: ImportActor = { userId: "ed", shopId: shop, role: "estimator", isOwner: false };
    const names = ["PARTLIST", "SpecialPricing", "GVOSS All Templates", "Shelf book"];
    for (const name of names) {
      await q(`insert into shop_catalogs (shop_id, name) values ($1, $2)`, [shop, name]);
    }
    const makeBatch = async (status: string, ago: string) => {
      const rows = await q<{ id: number }>(
        `insert into shop_import_batches
           (shop_id, kind, filename, filename_sealed, source_format, status, headers, mapping, options, row_count, summary, created_by, created_at)
         values ($1, 'estimating_workbook', '', '', 'estimating', $2, '[]', '{}', '{}', 0, '{}', $1, now() - $3::interval)
         returning id`,
        [shop, status, ago],
      );
      return Number(rows[0].id);
    };
    const oldId = await makeBatch("committed", "5 days");
    const liveId = await makeBatch("committed", "1 day");
    const stagedId = await makeBatch("staged", "2 hours");
    const discardedId = await makeBatch("discarded", "6 days");
    const failedId = await makeBatch("failed", "7 days");
    const undoneId = await makeBatch("undone", "8 days");
    const makeList = async (batchId: number, catalog: string, status: string) => {
      const rows = await q<{ id: number }>(
        `insert into price_lists (shop_id, owner_user_id, catalog, filename, status, created_by, import_batch_id)
         values ($1, $1, $2, $2, $3, $1, $4) returning id`,
        [shop, catalog, status, batchId],
      );
      return Number(rows[0].id);
    };
    const oldLists = [];
    const liveLists = [];
    for (const name of ["PARTLIST", "SpecialPricing", "GVOSS All Templates"]) {
      oldLists.push(await makeList(oldId, name, "applied"));
      liveLists.push(await makeList(liveId, name, "applied"));
    }
    const approvedId = await makeList(oldId, "PARTLIST", "approved");
    await q(
      `insert into price_list_rows (list_id, part_number, description, unit_cost, list_price, action, labor_hours)
       values ($1, 'OLD-FIELD', 'Field unit', 99, 99, 'update', 9)`,
      [approvedId],
    );
    const field = await q<{ id: number }>(
      `insert into parts (user_id, part_number, description, unit_cost, list_price, labor_hours, is_assembly)
       values ($1, 'OLD-FIELD', 'Field unit', 4, 12.25, 1.5, false) returning id`,
      [shop],
    );
    const oldKit = await q<{ id: number }>(
      `insert into parts (user_id, part_number, description, unit_cost, list_price, labor_hours, is_assembly)
       values ($1, 'OLD-KIT', 'Old kit', 1, 1, 0, true) returning id`,
      [shop],
    );
    const liveKit = await q<{ id: number }>(
      `insert into parts (user_id, part_number, description, unit_cost, list_price, labor_hours, is_assembly)
       values ($1, 'LIVE-KIT', 'Live kit', 1, 1, 0, true) returning id`,
      [shop],
    );
    const oldMember = await q<{ id: number }>(
      `insert into assembly_members (user_id, assembly_id, component_id, qty) values ($1, $2, $3, 1) returning id`,
      [shop, oldKit[0].id, field[0].id],
    );
    const liveMember = await q<{ id: number }>(
      `insert into assembly_members (user_id, assembly_id, component_id, qty) values ($1, $2, $3, 2) returning id`,
      [shop, liveKit[0].id, field[0].id],
    );
    await q(
      `insert into catalog_prices (shop_id, catalog_name, part_id, unit_cost, list_price) values ($1, 'PARTLIST', $2, 4, 12.25)`,
      [shop, field[0].id],
    );
    const hour = await q<{ id: number }>(
      `insert into hour_types (company_id, code, label, sort_order, source_column)
       values ($1, 'eng', 'Eng', 1, 'DA') returning id`,
      [shop],
    );
    await q(
      `insert into part_hours (company_id, part_id, hour_type_id, hours) values ($1, $2, $3, 1.5)`,
      [shop, field[0].id, hour[0].id],
    );
    const remember = async (batchId: number, seq: number, action: string, table: string, entity: string) => {
      await q(
        `insert into estimating_import_undo (batch_id, shop_id, seq, action, entity_table, entity_id)
         values ($1, $2, $3, $4, $5, $6)`,
        [batchId, shop, seq, action, table, entity],
      );
    };
    await remember(oldId, 1, "insert", "price_lists", String(oldLists[0]));
    await remember(oldId, 2, "insert", "price_lists", String(oldLists[1]));
    await remember(oldId, 3, "insert", "price_lists", String(oldLists[2]));
    await remember(oldId, 4, "insert", "parts", String(field[0].id));
    await remember(oldId, 5, "insert", "parts", String(oldKit[0].id));
    await remember(oldId, 6, "insert", "assembly_members", String(oldMember[0].id));
    await remember(liveId, 1, "update", "parts", String(field[0].id));
    await remember(liveId, 2, "insert", "parts", String(liveKit[0].id));
    await remember(liveId, 3, "insert", "assembly_members", String(liveMember[0].id));
    await q(`insert into estimating_workbook_hold (batch_id, shop_id, ext, bytes) values ($1, $2, 'xlsx', $3)`, [
      oldId,
      shop,
      Buffer.from([1, 2]),
    ]);
    await q(`insert into estimating_workbook_extract (batch_id, shop_id, sealed) values ($1, $2, $3)`, [
      oldId,
      shop,
      Buffer.from([3, 4]),
    ]);
    await q(
      `insert into estimating_upload_sessions (id, shop_id, user_id, filename_sealed, ext, total_chunks, batch_id)
       values ('stale-up', $1, $1, 'sealed', 'xlsx', 1, $2)`,
      [shop, oldId],
    );
    await q(`insert into estimating_upload_chunks (upload_id, seq, data) values ('stale-up', 0, $1)`, [Buffer.from([5])]);

    let deletes = 0;
    let commits = 0;
    const recordingTx: Tx = async (fn) => {
      await db.exec("begin");
      try {
        const out = await fn(async (text, params) => {
          const sql = String(text).replace(/\s+/g, " ").trim().toLowerCase();
          if (
            sql.startsWith("delete from parts") ||
            sql.startsWith("delete from price_lists") ||
            sql.startsWith("delete from assembly_members") ||
            sql.startsWith("delete from catalog_prices") ||
            sql.startsWith("delete from part_hours")
          ) {
            deletes += 1;
          }
          return q(text, params ?? []);
        });
        await db.exec("commit");
        commits += 1;
        return out;
      } catch (err) {
        await db.exec("rollback");
        throw err;
      }
    };
    const undoRowsBefore = await q<{ n: number }>(`select count(*)::int as n from estimating_import_undo where batch_id = $1`, [oldId]);
    await assert.rejects(
      () => undoEstimating(q, recordingTx, lead, oldId),
      (err: unknown) => err instanceof ImportError && err.message === UNDO_BLOCKED && !err.message.includes("OLD-FIELD"),
    );
    assert.equal(deletes, 0);
    assert.equal(commits, 0);
    const undoRowsAfter = await q<{ n: number }>(`select count(*)::int as n from estimating_import_undo where batch_id = $1`, [oldId]);
    assert.equal(Number(undoRowsAfter[0].n), Number(undoRowsBefore[0].n));
    const still = await q<{ status: string; price: number; hours: number }>(
      `select b.status, p.list_price as price, p.labor_hours as hours
       from shop_import_batches b, parts p
       where b.id = $1 and p.id = $2`,
      [oldId, field[0].id],
    );
    assert.equal(still[0].status, "committed");
    assert.equal(Number(still[0].price), 12.25);
    assert.equal(Number(still[0].hours), 1.5);

    const desk = await (await import("./estimating-workbook-run.ts")).listEstimating(q, lead);
    const oldRow = desk.batches.find((row) => row.id === oldId);
    const liveRow = desk.batches.find((row) => row.id === liveId);
    assert.equal(oldRow?.undoSafe, false);
    assert.equal(oldRow?.retireLists, true);
    assert.equal(oldRow?.remove, false);
    assert.equal(liveRow?.undoSafe, true);
    assert.equal(liveRow?.retireLists, false);
    assert.equal(liveRow?.remove, false);
    assert.equal(JSON.stringify(desk).includes("OLD-FIELD"), false);

    await assert.rejects(
      () => removeEstimatingHistory(q, tx, lead, liveId),
      (err: unknown) => err instanceof ImportError && err.message === HISTORY_KEEP,
    );
    await assert.rejects(
      () => removeEstimatingHistory(q, tx, lead, oldId),
      (err: unknown) => err instanceof ImportError && err.message === HISTORY_RETIRE_FIRST,
    );
    await assert.rejects(
      () => removeEstimatingHistory(q, tx, lead, stagedId),
      (err: unknown) => err instanceof ImportError && err.message === HISTORY_OPEN,
    );
    await assert.rejects(
      () => retireStaleEstimatingLists(q, tx, viewer, oldId),
      (err: unknown) => err instanceof ImportError,
    );
    await assert.rejects(
      () => retireStaleEstimatingLists(q, tx, lead, liveId),
      (err: unknown) => err instanceof ImportError && err.message === RETIRE_NEEDS_NEWER,
    );

    const retired = await retireStaleEstimatingLists(q, tx, lead, oldId);
    assert.equal(retired.retired, 4);
    const lists = await q<{ id: number; status: string; batch: number }>(
      `select id, status, import_batch_id as batch from price_lists where shop_id = $1 order by id`,
      [shop],
    );
    for (const row of lists) {
      if (Number(row.batch) === oldId) assert.equal(row.status, "retired");
      if (Number(row.batch) === liveId) assert.equal(row.status, "applied");
    }
    const price = await q<{ list_price: number; labor_hours: number; catalogs: number; hours: number; members: number }>(
      `select p.list_price, p.labor_hours,
         (select count(*)::int from catalog_prices c where c.part_id = p.id) as catalogs,
         (select count(*)::int from part_hours h where h.part_id = p.id) as hours,
         (select count(*)::int from assembly_members m where m.component_id = p.id) as members
       from parts p where p.id = $1`,
      [field[0].id],
    );
    assert.equal(Number(price[0].list_price), 12.25);
    assert.equal(Number(price[0].labor_hours), 1.5);
    assert.equal(Number(price[0].catalogs), 1);
    assert.equal(Number(price[0].hours), 1);
    assert.equal(Number(price[0].members), 2);
    const catalogs = await q<{ name: string; retired_at: string | null }>(
      `select name, retired_at::text from shop_catalogs where shop_id = $1 order by name`,
      [shop],
    );
    assert.deepEqual(catalogs.map((row) => row.name), [...names].sort());
    assert.equal(catalogs.every((row) => row.retired_at == null), true);
    const tombs = await q<{ n: number }>(`select count(*)::int as n from shop_catalog_tombstones where shop_id = $1`, [shop]);
    assert.equal(Number(tombs[0].n), 0);
    const shown = await summarizePriceLists(q, shop);
    assert.equal(shown.some((row) => row.status === "retired"), false);
    assert.deepEqual(shown.map((row) => row.id).sort(), [...liveLists].sort());
    assert.equal(await applyCatalogPriceList(q, approvedId), null);
    const chunk = await applyCatalogPriceChunk(q, oldLists[0], 0, 20);
    assert.equal(chunk?.skipped, true);
    const priceAgain = await q<{ list_price: number }>(`select list_price from parts where id = $1`, [field[0].id]);
    assert.equal(Number(priceAgain[0].list_price), 12.25);
    const undoStill = await q<{ n: number }>(`select count(*)::int as n from estimating_import_undo where batch_id = $1`, [oldId]);
    assert.equal(Number(undoStill[0].n), 6);
    await assert.rejects(
      () => undoEstimating(q, recordingTx, lead, oldId),
      (err: unknown) => err instanceof ImportError && err.message === UNDO_BLOCKED,
    );
    assert.equal(deletes, 0);

    const after = await (await import("./estimating-workbook-run.ts")).listEstimating(q, lead);
    const retiredRow = after.batches.find((row) => row.id === oldId);
    assert.equal(retiredRow?.undoSafe, false);
    assert.equal(retiredRow?.retireLists, false);
    assert.equal(retiredRow?.remove, true);
    assert.equal(after.batches.find((row) => row.id === discardedId)?.remove, true);
    assert.equal(after.batches.find((row) => row.id === failedId)?.remove, true);
    assert.equal(after.batches.find((row) => row.id === undoneId)?.remove, true);
    assert.equal(after.batches.find((row) => row.id === stagedId)?.remove, false);
    assert.equal(after.historyReady, true);

    await removeEstimatingHistory(q, tx, lead, discardedId);
    const cleared = await clearEstimatingHistory(q, tx, lead);
    assert.equal(cleared.removed, 3);
    const batches = await q<{ id: number; status: string }>(
      `select id, status from shop_import_batches where shop_id = $1 order by id`,
      [shop],
    );
    assert.deepEqual(
      batches.map((row) => `${row.id}:${row.status}`),
      [`${liveId}:committed`, `${stagedId}:staged`],
    );
    const kept = await q<{
      parts: number;
      members: number;
      prices: number;
      hours: number;
      oldLists: number;
      liveApplied: number;
      undoOld: number;
      undoLive: number;
      hold: number;
      extract: number;
      uploads: number;
    }>(
      `select
         (select count(*)::int from parts where user_id = $1 and part_number = 'OLD-FIELD') as parts,
         (select count(*)::int from assembly_members where user_id = $1 and component_id = $2) as members,
         (select count(*)::int from catalog_prices where shop_id = $1 and part_id = $2) as prices,
         (select count(*)::int from part_hours where company_id = $1 and part_id = $2) as hours,
         (select count(*)::int from price_lists where shop_id = $1 and import_batch_id = $3 and status = 'retired') as "oldLists",
         (select count(*)::int from price_lists where shop_id = $1 and import_batch_id = $4 and status = 'applied') as "liveApplied",
         (select count(*)::int from estimating_import_undo where batch_id = $3) as "undoOld",
         (select count(*)::int from estimating_import_undo where batch_id = $4) as "undoLive",
         (select count(*)::int from estimating_workbook_hold where batch_id = $3) as hold,
         (select count(*)::int from estimating_workbook_extract where batch_id = $3) as extract,
         (select count(*)::int from estimating_upload_sessions where id = 'stale-up') as uploads`,
      [shop, field[0].id, oldId, liveId],
    );
    assert.equal(Number(kept[0].parts), 1);
    assert.equal(Number(kept[0].members), 2);
    assert.equal(Number(kept[0].prices), 1);
    assert.equal(Number(kept[0].hours), 1);
    assert.equal(Number(kept[0].oldLists), 4);
    assert.equal(Number(kept[0].liveApplied), 3);
    assert.equal(Number(kept[0].undoOld), 0);
    assert.equal(Number(kept[0].undoLive), 3);
    assert.equal(Number(kept[0].hold), 0);
    assert.equal(Number(kept[0].extract), 0);
    assert.equal(Number(kept[0].uploads), 0);
    const logs = await q<{ detail: string }>(`select detail from shop_import_log where shop_id = $1`, [shop]);
    const blob = logs.map((row) => row.detail).join("\n");
    assert.equal(blob.includes("OLD-FIELD"), false);
    assert.equal(blob.includes("PARTLIST"), false);
    assert.equal(blob.includes("GVOSS"), false);

    const run = readFileSync(new URL("./estimating-workbook-run.ts", import.meta.url), "utf8");
    const del = run.slice(run.indexOf("async function deleteEstimatingHistory"), run.indexOf("export async function retireStaleEstimatingLists"));
    assert.doesNotMatch(del, /delete from parts|delete from assembly_members|delete from catalog_prices|delete from part_hours|delete from price_lists|shop_catalogs|retireShopCatalog|undoEstimating/);
    const retireFn = run.slice(run.indexOf("export async function retireStaleEstimatingLists"), run.indexOf("export async function removeEstimatingHistory"));
    assert.match(retireFn, /status = 'retired'/);
    assert.doesNotMatch(retireFn, /delete from parts|shop_catalogs|undoEstimating|delete from price_lists/);
    const server = readFileSync(new URL("./estimating-workbook.ts", import.meta.url), "utf8");
    const removeFn = server.slice(server.indexOf("export const removeEstimatingHistory"), server.indexOf("export const clearEstimatingHistory"));
    assert.ok(removeFn.indexOf("commitMajorStep") < removeFn.indexOf("remove("));
    assert.match(removeFn, /workbook\.history/);
    const clearFn = server.slice(server.indexOf("export const clearEstimatingHistory"), server.indexOf("export const discardEstimatingImport"));
    assert.ok(clearFn.indexOf("commitMajorStep") < clearFn.indexOf("clear("));
    const retireServer = server.slice(server.indexOf("export const retireStaleEstimatingLists"), server.indexOf("export const removeEstimatingHistory"));
    assert.doesNotMatch(retireServer, /requireMajorStepUp|commitMajorStep/);
    const deskSrc = readFileSync(new URL("../components/estimating-workbook-desk.tsx", import.meta.url), "utf8");
    assert.match(deskSrc, /Retire lists/);
    assert.match(deskSrc, /Clear old history/);
    assert.match(deskSrc, /showEstimatingUndo/);
    assert.match(deskSrc, /workbook\.history/);
  });

  it("refuses undo when a later committed batch updated a part this batch inserted", async () => {
    const shop = "update-block";
    const lead: ImportActor = { userId: shop, shopId: shop, role: "owner", isOwner: true };
    const older = await q<{ id: number }>(
      `insert into shop_import_batches
         (shop_id, kind, filename, filename_sealed, source_format, status, headers, mapping, options, row_count, summary, created_by, created_at)
       values ($1, 'estimating_workbook', '', '', 'estimating', 'committed', '[]', '{}', '{}', 0, '{}', $1, now() - interval '3 days')
       returning id`,
      [shop],
    );
    const newer = await q<{ id: number }>(
      `insert into shop_import_batches
         (shop_id, kind, filename, filename_sealed, source_format, status, headers, mapping, options, row_count, summary, created_by, created_at)
       values ($1, 'estimating_workbook', '', '', 'estimating', 'committed', '[]', '{}', '{}', 0, '{}', $1, now() - interval '1 day')
       returning id`,
      [shop],
    );
    const part = await q<{ id: number }>(
      `insert into parts (user_id, part_number, description, unit_cost, list_price, labor_hours)
       values ($1, 'UPD-BIT', 'Bit', 2, 8, 0.5) returning id`,
      [shop],
    );
    await q(
      `insert into estimating_import_undo (batch_id, shop_id, seq, action, entity_table, entity_id)
       values ($1, $2, 1, 'insert', 'parts', $3)`,
      [older[0].id, shop, String(part[0].id)],
    );
    await q(
      `insert into estimating_import_undo (batch_id, shop_id, seq, action, entity_table, entity_id, before)
       values ($1, $2, 1, 'update', 'parts', $3, '{"list_price":1}')`,
      [newer[0].id, shop, String(part[0].id)],
    );
    await assert.rejects(
      () => undoEstimating(q, tx, lead, Number(older[0].id)),
      (err: unknown) => err instanceof ImportError && err.message === UNDO_BLOCKED,
    );
    const left = await q<{ n: number; list_price: number; status: string }>(
      `select
         (select count(*)::int from parts where id = $1) as n,
         (select list_price from parts where id = $1) as list_price,
         (select status from shop_import_batches where id = $2) as status`,
      [part[0].id, older[0].id],
    );
    assert.equal(Number(left[0].n), 1);
    assert.equal(Number(left[0].list_price), 8);
    assert.equal(left[0].status, "committed");
  });
});
