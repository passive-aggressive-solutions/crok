import { before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import * as XLSX from "xlsx";
import { isAiExcluded } from "./ai-exclude.ts";
import { listBills, listInvoices, trialBalance, type AcctViewer, type Query } from "./accounting-core.ts";
import {
  autoMap,
  commitImport,
  discardImport,
  listImportTemplates,
  mapAccountType,
  parseCsv,
  parseDate,
  parseIif,
  parseMoney,
  parseTerms,
  previewImport,
  readTable,
  saveImportTemplate,
  setImportMapping,
  splitAccount,
  splitHeader,
  stageImport,
  type ImportKind,
} from "./accounting-import-core.ts";

const doug: AcctViewer = { userId: "doug", shopId: "doug", canEdit: true };
const reader: AcctViewer = { userId: "rita", shopId: "doug", canEdit: false };
const other: AcctViewer = { userId: "zed", shopId: "zed", canEdit: true };
const enc = (s: string) => new TextEncoder().encode(s);

describe("parsing", () => {
  it("CSV with quotes, commas and newlines", () => {
    assert.deepEqual(parseCsv('a,b\n"x, y","say ""hi""\nthere"\n'), [["a", "b"], ["x, y", 'say "hi"\nthere']]);
    assert.deepEqual(parseCsv("a\tb\n1\t2"), [["a", "b"], ["1", "2"]]);
  });
  it("money, dates, terms, types and account labels", () => {
    assert.equal(parseMoney("$1,234.56"), 123456);
    assert.equal(parseMoney("(12.50)"), -1250);
    assert.equal(parseMoney("-3"), -300);
    assert.equal(parseMoney("1.234,50"), 123450);
    assert.equal(parseMoney(""), null);
    assert.ok(Number.isNaN(parseMoney("abc")));
    assert.equal(parseDate("9/30/26"), "2026-09-30");
    assert.equal(parseDate("2026-02-30"), "");
    assert.equal(parseDate("Sep 30, 2026"), "2026-09-30");
    assert.equal(parseTerms("Net 45"), 45);
    assert.equal(parseTerms("Due on receipt"), 0);
    assert.deepEqual(mapAccountType("Accounts receivable (A/R)"), { type: "asset", subtype: "ar" });
    assert.deepEqual(mapAccountType("Cost of Goods Sold"), { type: "expense", subtype: "job_cost" });
    assert.deepEqual(mapAccountType("Credit Card"), { type: "liability", subtype: "card" });
    assert.deepEqual(mapAccountType("Direct Costs"), { type: "expense", subtype: "job_cost" });
    assert.equal(mapAccountType("Wibble"), null);
    assert.deepEqual(splitAccount("1000 · Checking"), { code: "1000", name: "Checking" });
    assert.deepEqual(splitAccount("Checking (1010)"), { code: "1010", name: "Checking" });
  });
  it("finds the header under report titles and drops totals", () => {
    const { headers, data } = splitHeader([["Acme Roofing"], ["A/R Aging Detail"], [""], ["Customer", "Num", "Open Balance"], ["Acme", "1001", "500"], ["", "", ""], ["TOTAL", "", "500"]]);
    assert.deepEqual(headers, ["Customer", "Num", "Open Balance"]);
    assert.deepEqual(data.map((d) => d.rowNo), [5]);
  });
  it("auto-maps QuickBooks, Xero and Wave headers", () => {
    assert.deepEqual(autoMap("open_ar", ["Date", "Transaction Type", "Num", "Customer", "Due Date", "Open Balance"]), { party: 3, number: 2, date: 0, due: 4, amount: 5, job: null, memo: null });
    assert.equal(autoMap("vendors", ["*ContactName", "EmailAddress"]).name, 0);
    assert.equal(autoMap("accounts", ["Account Number", "Account Name", "Account Type"]).type, 2);
  });
  it("reads Excel and QuickBooks Desktop IIF", () => {
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([["Name", "Terms"], ["Ace Supply", "Net 30"]]), "Vendors");
    const bytes = new Uint8Array(XLSX.write(wb, { type: "array", bookType: "xlsx" }));
    assert.deepEqual(readTable("vendors.xlsx", bytes, "vendors"), [["Name", "Terms"], ["Ace Supply", "Net 30"]]);
    const iif = "!ACCNT\tNAME\tACCNTTYPE\tACCNUM\nACCNT\tChecking\tBANK\t1000\nACCNT\tTools\tEXP\t6400\n!VEND\tNAME\nVEND\tAce\n";
    assert.deepEqual(parseIif(iif, "accounts"), [["NAME", "ACCNTTYPE", "ACCNUM"], ["Checking", "BANK", "1000"], ["Tools", "EXP", "6400"]]);
    assert.throws(() => parseIif(iif, "open_ar"), /report export/);
    assert.throws(() => readTable("x.pdf", enc("x"), "vendors"), /Upload a CSV/);
  });
});

describe("imports (PGLite)", () => {
  let q: Query;
  let execSql: (sql: string) => Promise<unknown>;
  let job: number;
  const stage = (kind: ImportKind, csv: string, extra: { asOf?: string; templateId?: number } = {}) => stageImport(q, doug, { kind, filename: `${kind}.csv`, bytes: enc(csv), ...extra });
  before(async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    execSql = (sql) => db.exec(sql);
    const dir = join(import.meta.dirname, "..", "..", "migrations");
    for (const f of readdirSync(dir).filter((n) => n.endsWith(".sql")).sort()) await db.exec(readFileSync(join(dir, f), "utf8"));
    await db.exec(readFileSync(join(dir, "0042_accounting_import.sql"), "utf8")); // re-run is a no-op
    await db.exec(`create table if not exists "user" (id text primary key, name text, email text)`);
    q = async <T>(text: string, params: unknown[] = []) => (await db.query<T>(text, params)).rows;
    job = (await q<{ id: number }>(`insert into projects (user_id, year, seq, number, name, client, status) values ('doug', 2026, 1, '000001-2026', 'Mill roof', 'Acme', 'job') returning id`))[0].id;
  });

  it("chart of accounts: maps types, numbers unnumbered accounts, skips existing", async () => {
    await assert.rejects(stageImport(q, reader, { kind: "accounts", filename: "a.csv", bytes: enc("a,b\n1,2") }), /not change/);
    const b = await stage("accounts", "Account Name,Type,Account Number\nShop truck,Fixed Assets,1610\nChecking,Bank,1000\nLine of credit,Long Term Liabilities,\nMystery,Wibble,\nTruck again,Fixed Assets,1610\n");
    let pv = await previewImport(q, doug, b);
    assert.deepEqual(pv.counts, { create: 2, skip: 1, error: 2 });
    assert.match(pv.rows[0].errors.join(" "), /Wibble|twice/);
    await assert.rejects(commitImport(q, doug, b), /2 rows have errors/);
    await assert.rejects(previewImport(q, other, b), /not found/);
    const r = await commitImport(q, doug, b, { skipErrors: true });
    assert.deepEqual([r.imported, r.skipped, r.errors], [2, 1, 2]);
    const accts = await q<{ code: string; type: string }>(`select code, type from acct_accounts where shop_id = 'doug' and name in ('Shop truck', 'Line of credit') order by code`);
    assert.deepEqual(accts.map((a) => a.type), ["asset", "liability"]);
    assert.match(accts[1].code, /^2\d{3}$/);
    await assert.rejects(commitImport(q, doug, b), /already done/);
    pv = await previewImport(q, doug, b);
    assert.equal(pv.batch.status, "committed");
  });

  it("vendors and customers, with a saved mapping template that follows moved columns", async () => {
    const b = await stage("vendors", "Supplier,Payment terms,Email,Track 1099\nAce Supply,Net 15,ap@ace.test,Yes\nBolt Co,Due on receipt,,No\n");
    const t = await saveImportTemplate(q, doug, { batchId: b, name: "Our vendor list" });
    assert.deepEqual((await previewImport(q, doug, b)).counts, { create: 2, skip: 0, error: 0 });
    await commitImport(q, doug, b);
    const v = await q<{ name: string; terms_days: number; is_1099: boolean }>(`select name, terms_days, is_1099 from acct_vendors where shop_id = 'doug' order by name`);
    assert.deepEqual(v.map((x) => [x.name, x.terms_days, x.is_1099]), [["Ace Supply", 15, true], ["Bolt Co", 0, false]]);
    const b2 = await stage("vendors", "Email,Supplier,Payment terms\nc@c.test,Cobalt,Net 30\n", { templateId: t });
    const pv = await previewImport(q, doug, b2);
    assert.equal(pv.rows[0].values.name, "Cobalt");
    assert.equal((await listImportTemplates(q, doug))[0].name, "Our vendor list");
    await discardImport(q, doug, b2);
    await assert.rejects(commitImport(q, doug, b2), /already done/);

    const c = await stage("customers", "Customer,Terms,Tax exempt,Resale number\nAcme,Net 30,No,\nHarbor School,Net 30,Yes,EX-9\nNo Cert,Net 30,Yes,\n");
    assert.deepEqual((await previewImport(q, doug, c)).counts, { create: 2, skip: 0, error: 1 });
    await commitImport(q, doug, c, { skipErrors: true });
    const hs = await q<{ tax_exempt: boolean; exempt_cert_no: string }>(`select tax_exempt, exempt_cert_no from acct_customers where name = 'Harbor School'`);
    assert.deepEqual(hs[0], { tax_exempt: true, exempt_cert_no: "EX-9" });
  });

  it("open AP and AR post against opening balance equity, not revenue or expense", async () => {
    const ar = await stage("open_ar", "Date,Num,Customer,Due Date,Open Balance,Job\n09/15/2026,1001,Acme,10/15/2026,\"$5,000.00\",000001-2026\n09/20/2026,1002,Harbor School,,1200\n09/21/2026,1003,Acme,,-50\n09/22/2026,1004,Acme,,10,999999-2026\n");
    const pv = await previewImport(q, doug, ar);
    assert.deepEqual(pv.counts, { create: 2, skip: 0, error: 2 });
    await commitImport(q, doug, ar, { skipErrors: true });
    const inv = (await listInvoices(q, doug)).filter((i) => ["1001", "1002"].includes(i.invoiceNo));
    assert.equal(inv.length, 2);
    assert.equal(inv.find((i) => i.invoiceNo === "1001")!.projectId, job);
    const ap = await stage("open_ap", "Vendor,Bill no,Date,Open balance\nAce Supply,A-77,2026-09-10,800\n");
    await commitImport(q, doug, ap);
    assert.equal((await listBills(q, doug)).length, 1);
    const again = await stage("open_ar", "Date,Num,Customer,Open Balance\n09/15/2026,1001,Acme,5000\n");
    assert.deepEqual((await previewImport(q, doug, again)).counts, { create: 0, skip: 1, error: 0 }, "duplicate invoice skipped");
    const tb = await trialBalance(q, doug);
    const bal = (code: string) => tb.find((a) => a.code === code)?.balanceCents ?? 0;
    assert.equal(bal("1100"), 620000);
    assert.equal(bal("2000"), 80000, "credit-normal");
    assert.equal(bal("3950"), 540000);
    assert.equal(bal("4000"), 0);
  });

  it("opening trial balance: dry run skips AR/AP carried by open items and offsets to 3950", async () => {
    const csv = "Trial Balance\nAs of Sep 30 2026\n\nAccount,Debit,Credit\n1000 · Checking,\"25,000.00\",\n1100 · Accounts receivable,\"6,300.00\",\n2000 · Accounts payable,,800.00\n3900 · Retained earnings,,\"20,000.00\"\nNot an account,1,\nTOTAL,\"31,300.00\",\"20,800.00\"\n";
    const b = await stage("opening_tb", csv);
    let pv = await previewImport(q, doug, b);
    assert.equal(pv.counts.error, 1);
    assert.match(pv.rows[0].errors[0], /not on the chart/);
    await assert.rejects(commitImport(q, doug, b, { skipErrors: true }), /opening balance date/);
    await setImportMapping(q, doug, b, pv.mapping, "2026-09-30");
    pv = await previewImport(q, doug, b);
    const plan = pv.opening!;
    assert.deepEqual(plan.controls.map((c) => [c.code, c.trialBalanceCents, c.openItemsCents, c.differenceCents]), [["1100", 630000, 620000, 10000], ["2000", -80000, -80000, 0]]);
    assert.deepEqual(plan.lines.filter((l) => l.action === "post").map((l) => l.code), ["1000", "3900"]);
    assert.equal(plan.offsetCents, 500000);
    assert.deepEqual(plan.journal.at(-1), { code: "3950", debitCents: 0, creditCents: 500000 });
    const before = await trialBalance(q, doug);
    assert.equal(before.find((a) => a.code === "1000")?.balanceCents ?? 0, 0, "dry run posts nothing");
    const r = await commitImport(q, doug, b, { skipErrors: true });
    assert.ok(r.journalId);
    const tb = await trialBalance(q, doug);
    const bal = (code: string) => tb.find((a) => a.code === code)?.balanceCents ?? 0;
    assert.equal(bal("1000"), 2500000);
    assert.equal(bal("3900"), 2000000);
    assert.equal(bal("3950"), 540000 + 500000);
    assert.equal(tb.reduce((s, a) => s + a.debitCents - a.creditCents, 0), 0, "books balance");
  });

  it("stamps the batch format on committed rows and backfills an opening journal from its batch id", async () => {
    const accounts = await stageImport(q, doug, {
      kind: "accounts", filename: "xero-accounts.csv", sourceFormat: "xero",
      bytes: enc("Account Name,Type,Account Number\nXero truck,Fixed Assets,1620\nChecking,Bank,1000\n"),
    });
    await commitImport(q, doug, accounts, { skipErrors: true });
    const truck = (await q<{ source_format: string | null }>(`select source_format from acct_accounts where shop_id = 'doug' and code = '1620'`))[0];
    const checking = (await q<{ source_format: string | null }>(`select source_format from acct_accounts where shop_id = 'doug' and code = '1000'`))[0];
    assert.equal(truck.source_format, "xero");
    assert.equal(isAiExcluded(truck), true);
    assert.notEqual(checking.source_format, "xero", "a skipped account keeps the format it already had");
    assert.equal(isAiExcluded(checking), false);

    const vendors = await stageImport(q, doug, {
      kind: "vendors", filename: "xero-vendors.csv", sourceFormat: "xero",
      bytes: enc("Supplier,Email\nXero Supply,ap@xero.test\n"),
    });
    await commitImport(q, doug, vendors);
    const vendor = (await q<{ source_format: string }>(`select source_format from acct_vendors where shop_id = 'doug' and name = 'Xero Supply'`))[0];
    assert.equal(isAiExcluded(vendor), true);

    const customers = await stageImport(q, doug, {
      kind: "customers", filename: "xero-customers.csv", sourceFormat: "xero",
      bytes: enc("Customer,Terms\nXero School,Net 30\n"),
    });
    await commitImport(q, doug, customers);
    const customer = (await q<{ source_format: string }>(`select source_format from acct_customers where shop_id = 'doug' and name = 'Xero School'`))[0];
    assert.equal(isAiExcluded(customer), true);

    const ar = await stageImport(q, doug, {
      kind: "open_ar", filename: "xero-ar.csv", sourceFormat: "xero",
      bytes: enc("Date,Num,Customer,Open Balance\n09/15/2026,9001,Acme,10\n"),
    });
    await commitImport(q, doug, ar);
    const inv = (await q<{ source_format: string; journal_id: number }>(`select source_format, journal_id from acct_invoices where shop_id = 'doug' and invoice_no = '9001'`))[0];
    assert.equal(isAiExcluded(inv), true);
    const invLines = await q<{ source_format: string }>(`select l.source_format from acct_journal_lines l where l.journal_id = $1`, [inv.journal_id]);
    assert.ok(invLines.length >= 2);
    assert.ok(invLines.every((l) => isAiExcluded(l)));
    const invJournal = (await q<{ source_format: string }>(`select source_format from acct_journal where id = $1`, [inv.journal_id]))[0];
    assert.equal(isAiExcluded(invJournal), true);

    const ap = await stageImport(q, doug, {
      kind: "open_ap", filename: "qbo-ap.csv", sourceFormat: "qbo",
      bytes: enc("Vendor,Bill no,Date,Open balance\nAce Supply,X-1,2026-09-10,12\n"),
    });
    await commitImport(q, doug, ap);
    const bill = (await q<{ source_format: string; journal_id: number }>(`select source_format, journal_id from acct_bills where shop_id = 'doug' and bill_no = 'X-1'`))[0];
    assert.equal(bill.source_format, "qbo");
    assert.equal(isAiExcluded(bill), false);
    const billLines = await q<{ source_format: string }>(`select source_format from acct_journal_lines where journal_id = $1`, [bill.journal_id]);
    assert.ok(billLines.every((l) => l.source_format === "qbo" && !isAiExcluded(l)));

    const opening = (await q<{ source_format: string | null }>(`select source_format from acct_journal where shop_id = 'doug' and source_type = 'opening' and source_id like 'import:%' order by id`))[0];
    assert.equal(opening.source_format, "crok");
    assert.equal(isAiExcluded(opening), false);

    const batchId = (await q<{ id: number }>(
      `insert into acct_import_batches (shop_id, kind, filename, source_format, status) values ('doug', 'opening_tb', 'old.csv', 'Xero', 'committed') returning id`,
    ))[0].id;
    const cash = (await q<{ id: number }>(`select id from acct_accounts where shop_id = 'doug' and code = '1000'`))[0].id;
    const equity = (await q<{ id: number }>(`select id from acct_accounts where shop_id = 'doug' and code = '3950'`))[0].id;
    const oldId = (await q<{ id: number }>(
      `insert into acct_journal (shop_id, entry_date, memo, source_type, source_id) values ('doug', '2026-01-01', 'old books', 'opening', $1) returning id`,
      [`import:${batchId}`],
    ))[0].id;
    await q(
      `insert into acct_journal_lines (journal_id, shop_id, account_id, debit, credit) values ($1, 'doug', $2, 10, 0), ($1, 'doug', $3, 0, 10)`,
      [oldId, cash, equity],
    );
    const otherId = (await q<{ id: number }>(
      `insert into acct_journal (shop_id, entry_date, source_type, source_id) values ('zed', '2026-01-01', 'opening', $1) returning id`,
      [`import:${batchId}`],
    ))[0].id;
    const sql = readFileSync(join(import.meta.dirname, "..", "..", "migrations", "0108_acct_source_format.sql"), "utf8");
    const backfill = sql.slice(sql.indexOf("update acct_journal j"), sql.indexOf("alter table acct_accounts drop constraint"));
    await execSql(backfill);
    const filled = (await q<{ source_format: string | null }>(`select source_format from acct_journal where id = $1`, [oldId]))[0];
    const filledLines = await q<{ source_format: string | null }>(`select source_format from acct_journal_lines where journal_id = $1`, [oldId]);
    const untouched = (await q<{ source_format: string | null }>(`select source_format from acct_journal where id = $1`, [otherId]))[0];
    assert.equal(filled.source_format, "xero");
    assert.equal(isAiExcluded(filled), true);
    assert.ok(filledLines.length === 2 && filledLines.every((l) => isAiExcluded(l)));
    assert.equal(untouched.source_format, null);
    assert.equal(isAiExcluded(untouched), false);
  });
});

describe("isAiExcluded", () => {
  it("is true only for xero", () => {
    assert.equal(isAiExcluded({ source_format: "xero" }), true);
    assert.equal(isAiExcluded({ sourceFormat: "Xero" }), true);
    assert.equal(isAiExcluded({ source_format: "qbo" }), false);
    assert.equal(isAiExcluded({ source_format: "crok" }), false);
    assert.equal(isAiExcluded({ source_format: null }), false);
    assert.equal(isAiExcluded({}), false);
    assert.equal(isAiExcluded(null), false);
  });
});

describe("CROK helper", () => {
  it("Account > Import has its own walkthrough, and the helper reads ?tab= as the pane", async () => {
    const { helpFor } = await import("./help/screen-help.ts");
    assert.equal(helpFor("account", "import")?.key, "account:import");
    assert.equal(helpFor("account", "import")?.body.noob.steps.length, 4);
    const helper = readFileSync(join(import.meta.dirname, "..", "components", "crok-helper.tsx"), "utf8");
    assert.match(helper, /sp\.get\("pane"\) \?\? sp\.get\("tab"\)/);
  });
});

describe("server functions", () => {
  it("every import server function runs authMiddleware and the rights check", () => {
    const src = readFileSync(join(import.meta.dirname, "accounting-import.ts"), "utf8");
    const fns = [...src.matchAll(/export const (\w+) = createServerFn/g)].map((m) => m[1]);
    assert.ok(fns.length >= 7, `found ${fns.length}`);
    for (const fn of fns) {
      const start = src.indexOf(`export const ${fn} = createServerFn`);
      const next = src.indexOf("export const ", start + 10);
      const body = src.slice(start, next < 0 ? undefined : next);
      assert.match(body, /\.middleware\(\[authMiddleware\]\)/, `${fn} needs authMiddleware`);
      assert.match(body, /await (viewerFor|editorFor)\(context\.userId\)/, `${fn} needs the rights check`);
    }
  });
});
