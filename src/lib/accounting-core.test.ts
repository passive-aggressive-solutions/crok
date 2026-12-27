import { before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import {
  AcctError,
  acctRights,
  billFromDocument,
  checkBalanced,
  createBill,
  createInvoice,
  customersFromJobs,
  documentVisible,
  fromCents,
  jobCostLines,
  jobSummaries,
  listBills,
  listInvoices,
  listJournal,
  overheadLines,
  overview,
  payBill,
  postExpenseItem,
  postJournal,
  receivePayment,
  releaseRetainage,
  retainageOf,
  listJobCostCodes,
  setReceiptCostCode,
  splitSql,
  schemaRunAllowed,
  syncReceipts,
  toCents,
  trialBalance,
  type AcctViewer,
  type Query,
} from "./accounting-core.ts";

const doug: AcctViewer = { userId: "doug", shopId: "doug", canEdit: true };
const reader: AcctViewer = { userId: "rita", shopId: "doug", canEdit: false };
const other: AcctViewer = { userId: "zed", shopId: "zed", canEdit: true };

describe("money and balance rules", () => {
  it("parses dollars to cents", () => {
    assert.equal(toCents("1,234.56"), 123456);
    assert.equal(toCents("$9"), 900);
    assert.equal(toCents(0.1 + 0.2), 30);
    assert.equal(fromCents(123456), "1234.56");
    assert.equal(fromCents(-5), "-0.05");
    assert.throws(() => toCents("abc"), AcctError);
  });
  it("refuses unbalanced, one-line, two-sided or negative entries", () => {
    assert.deepEqual(checkBalanced([{ debit: 100 }, { credit: 100 }]), { debit: 100, credit: 100 });
    assert.throws(() => checkBalanced([{ debit: 100 }, { credit: 99 }]), /Out of balance/);
    assert.throws(() => checkBalanced([{ debit: 100 }]), /two lines/);
    assert.throws(() => checkBalanced([{ debit: 100, credit: 100 }, { credit: 0, debit: 0 }]), /either a debit or a credit/);
    assert.throws(() => checkBalanced([{ debit: -1 }, { credit: -1 }]), /negative/);
    assert.throws(() => checkBalanced([{ debit: 1.5 }, { credit: 1.5 }]), /whole cents/);
  });
  it("retainage", () => {
    assert.equal(retainageOf(1000000, 10), 100000);
    assert.equal(retainageOf(33333, 5), 1667);
    assert.throws(() => retainageOf(100, 60), AcctError);
  });
  it("rights: stage-new is owner/dev only (posting-role rules are in accounting-books-core.test.ts)", () => {
    const base = { level: "edit", role: "admin", isOwner: false, isDeveloper: false, stageNew: false };
    assert.deepEqual(acctRights({ ...base, isOwner: true, stageNew: true }), { canView: true, canEdit: true });
    assert.deepEqual(acctRights({ ...base, isDeveloper: true, level: "none" }), { canView: true, canEdit: true });
    assert.deepEqual(acctRights({ ...base, stageNew: true }), { canView: false, canEdit: false });
    assert.deepEqual(acctRights({ ...base, role: "estimator", level: "view" }), { canView: true, canEdit: false });
  });
});

describe("ledger (PGLite)", () => {
  let q: Query;
  let raw: import("@electric-sql/pglite").PGlite;
  let job: number;
  let otherJob: number;
  before(async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    raw = new PGlite();
    const dir = join(import.meta.dirname, "..", "..", "migrations");
    for (const f of readdirSync(dir).filter((n) => n.endsWith(".sql")).sort()) {
      await raw.exec(readFileSync(join(dir, f), "utf8"));
    }
    // Running the accounting migration again is a no-op (previews re-run it on demand).
    await raw.exec(readFileSync(join(dir, "0036_accounting.sql"), "utf8"));
    q = async <T>(text: string, params: unknown[] = []) => (await raw.query<T>(text, params)).rows;
    job = (await q<{ id: number }>(
      `insert into projects (user_id, year, seq, number, name, client, status) values ('doug', 2026, 1, '000001-2026', 'Mill roof', 'Acme Mills', 'job') returning id`,
    ))[0].id;
    otherJob = (await q<{ id: number }>(
      `insert into projects (user_id, year, seq, number, name, client, status) values ('zed', 2026, 1, '000001-2026', 'Zed job', 'Zed Co', 'job') returning id`,
    ))[0].id;
  });

  it("the database itself refuses an unbalanced entry", async () => {
    await postJournal(q, doug, { date: "2026-10-01", memo: "seed", lines: [{ accountCode: "1000", debit: 100 }, { accountCode: "3000", credit: 100 }] });
    const acct = (await q<{ id: number }>(`select id from acct_accounts where shop_id = 'doug' and code = '1000'`))[0].id;
    const jid = (await q<{ id: number }>(`insert into acct_journal (shop_id, entry_date) values ('doug', '2026-10-01') returning id`))[0].id;
    await assert.rejects(
      raw.query(`insert into acct_journal_lines (journal_id, shop_id, account_id, debit) values ($1, 'doug', $2, 5)`, [jid, acct]),
      /out of balance/,
    );
  });

  it("posting refuses viewers without edit and unknown accounts", async () => {
    await assert.rejects(postJournal(q, reader, { date: "2026-10-01", memo: "x", lines: [{ accountCode: "1000", debit: 1 }, { accountCode: "3000", credit: 1 }] }), /not change/);
    await assert.rejects(postJournal(q, doug, { date: "2026-10-01", memo: "x", lines: [{ accountCode: "9999", debit: 1 }, { accountCode: "3000", credit: 1 }] }), /Unknown account/);
    const zedAcct = (await (async () => {
      await postJournal(q, other, { date: "2026-10-01", memo: "z", lines: [{ accountCode: "1000", debit: 1 }, { accountCode: "3000", credit: 1 }] });
      return q<{ id: number }>(`select id from acct_accounts where shop_id = 'zed' and code = '1000'`);
    })())[0].id;
    await assert.rejects(postJournal(q, doug, { date: "2026-10-01", memo: "x", lines: [{ accountId: zedAcct, debit: 1 }, { accountCode: "3000", credit: 1 }] }), /Unknown account/);
  });

  it("a scanned job receipt posts to job cost with job, cost code and category, once", async () => {
    const doc = (await q<{ id: number }>(
      `insert into documents (user_id, shop_id, scope, project_id, filename, status) values ('doug', 'doug', 'job', $1, 'lowes-1013.jpg', 'posted') returning id`,
      [job],
    ))[0].id;
    const x = (await q<{ id: number }>(
      `insert into expense_items (user_id, project_id, document_id, vendor, amount, spent_on, cost_code) values ('doug', $1, $2, 'Lowes', 212.37, '2026-10-12', 'Material') returning id`,
      [job, doc],
    ))[0].id;
    const j1 = await postExpenseItem(q, doug, x);
    const j2 = await postExpenseItem(q, doug, x);
    assert.equal(j1, j2, "posting the same receipt twice returns the first entry");
    // Cost codes are made on the Job screen (field_jobs, same job number as the project).
    assert.deepEqual(await listJobCostCodes(q, doug, job), [], "no field_jobs table yet: no codes, no error");
    await q(`create table if not exists field_jobs (id serial primary key, user_id text not null, number text not null, name text not null, source_ref text not null default '')`);
    const fj = (await q<{ id: number }>(`insert into field_jobs (user_id, number, name, source_ref) values ('doug', '2026-000001', 'Mill roof', '000001-2026') returning id`))[0].id;
    const zfj = (await q<{ id: number }>(`insert into field_jobs (user_id, number, name) values ('zed', '000001-2026', 'Zed job') returning id`))[0].id;
    const cc = (await q<{ id: number }>(`insert into job_cost_codes (field_job_id, code, description) values ($1, 'ROOF-1', 'Roof tear-off') returning id`, [fj]))[0];
    const zcc = (await q<{ id: number }>(`insert into job_cost_codes (field_job_id, code, description) values ($1, 'Z1', 'Zed code') returning id`, [zfj]))[0];
    assert.deepEqual((await listJobCostCodes(q, doug, job)).map((c) => c.code), ["ROOF-1"], "only this shop's job's codes");
    await assert.rejects(setReceiptCostCode(q, doug, x, zcc.id), /not on this job/);
    await assert.rejects(setReceiptCostCode(q, reader, x, cc.id), /not change/);
    await setReceiptCostCode(q, doug, x, cc.id);
    const lines = await jobCostLines(q, doug, job);
    assert.equal(lines.length, 1);
    assert.equal(lines[0].accountCode, "5100");
    assert.equal(lines[0].amountCents, 21237);
    assert.equal(lines[0].costCode, "ROOF-1");
    assert.equal(lines[0].category, "Material");
    assert.equal(lines[0].documentId, doc);
    assert.equal(lines[0].filename, "lowes-1013.jpg");
    assert.equal(lines[0].vendor, "Lowes");
    assert.equal(await documentVisible(q, doug, doc), true);
    assert.equal(await documentVisible(q, other, doc), false);
    await assert.rejects(postExpenseItem(q, other, x), /not on this shop/);
  });

  it("overhead receipts and sync post everything not yet in the ledger", async () => {
    await q(`insert into expense_items (user_id, project_id, vendor, amount, spent_on, cost_code, approval_status) values ('doug', $1, 'Sunbelt', 450, '2026-10-10', 'Rental', 'approved')`, [job]);
    await q(`insert into account_items (user_id, person_name, category, amount, spent_on, notes, approval_status) values ('doug', 'Doug', 'fuel', 80.5, '2026-10-11', 'Speedway', 'approved')`);
    // Waiting on a supervisor: sync leaves it alone until it is approved.
    await q(`insert into expense_items (user_id, project_id, vendor, amount, spent_on, cost_code) values ('doug', $1, 'Pending Supply', 999, '2026-10-11', 'Material')`, [job]);
    const r = await syncReceipts(q, doug);
    assert.deepEqual(r, { posted: 2, failed: 0 });
    assert.deepEqual(await syncReceipts(q, doug), { posted: 0, failed: 0 });
    const oh = await overheadLines(q, doug);
    assert.equal(oh.length, 1);
    assert.equal(oh[0].accountCode, "6100");
    assert.equal(oh[0].amountCents, 8050);
  });

  it("AP: bill with retainage, partial and final payment, overpay refused", async () => {
    const billId = await createBill(q, doug, { vendorName: "Ace Electric", billNo: "A-77", billDate: "2026-10-05", projectId: job, category: "Subcontract", amount: "10,000", retainage: "1000" });
    let bill = (await listBills(q, doug)).find((b) => b.id === billId)!;
    assert.equal(bill.accountCode, "5200");
    assert.equal(bill.openCents, 900000);
    assert.equal(bill.dueDate, "2026-11-04");
    await payBill(q, doug, { billId, amount: 4000, paidOn: "2026-10-06", reference: "1001" });
    await assert.rejects(payBill(q, doug, { billId, amount: 5000.01 }), /more than/);
    await payBill(q, doug, { billId, amount: 5000, paidOn: "2026-10-07" });
    bill = (await listBills(q, doug)).find((b) => b.id === billId)!;
    assert.equal(bill.status, "open", "retainage still held");
    assert.equal(bill.openCents, 0);
    await assert.rejects(payBill(q, doug, { billId, amount: 1 }), /more than/);
    await assert.rejects(createBill(q, doug, { vendorName: "X", billDate: "2026-10-05", amount: 0 }), /amount/);
    await assert.rejects(payBill(q, other, { billId, amount: 1 }), /not found/);
    await assert.rejects(createBill(q, doug, { vendorName: "X", billDate: "2026-10-05", amount: 5, projectId: otherJob }), /not on this shop/);
    await assert.rejects(createBill(q, reader, { vendorName: "X", billDate: "2026-10-05", amount: 5 }), /not change/);
  });

  it("AP: a scanned vendor invoice becomes a bill; a paid receipt cannot", async () => {
    const doc = (await q<{ id: number }>(
      `insert into documents (user_id, shop_id, scope, project_id, filename, status, facts) values ('doug', 'doug', 'job', $1, 'inv.pdf', 'extracted', $2) returning id`,
      [job, JSON.stringify({ vendor: "ABC Supply", amount: 1500, spentOn: "2026-10-09", costCode: "Material" })],
    ))[0].id;
    const id = await billFromDocument(q, doug, { documentId: doc });
    assert.equal(await billFromDocument(q, doug, { documentId: doc }), id);
    const posted = (await q<{ document_id: number }>(`select document_id from expense_items where document_id is not null limit 1`))[0].document_id;
    await assert.rejects(billFromDocument(q, doug, { documentId: posted }), /already posted as paid/);
  });

  it("AR: customers from jobs, progress invoice with retainage, payments, release", async () => {
    assert.equal(await customersFromJobs(q, doug), 1);
    assert.equal(await customersFromJobs(q, doug), 0);
    const invId = await createInvoice(q, doug, { customerName: "Acme Mills", projectId: job, kind: "progress", invoiceDate: "2026-10-01", amount: 20000, retainagePct: 10 });
    let inv = (await listInvoices(q, doug)).find((i) => i.id === invId)!;
    assert.equal(inv.invoiceNo, "INV-00001");
    assert.equal(inv.retainageCents, 200000);
    assert.equal(inv.openCents, 1800000);
    await assert.rejects(receivePayment(q, doug, { invoiceId: invId, amount: 18000.01 }), /more than/);
    await receivePayment(q, doug, { invoiceId: invId, amount: 18000, receivedOn: "2026-10-20" });
    inv = (await listInvoices(q, doug)).find((i) => i.id === invId)!;
    assert.equal(inv.status, "open", "retainage still held");
    assert.equal(inv.openCents, 0);
    await releaseRetainage(q, doug, invId, "2026-12-01");
    await assert.rejects(releaseRetainage(q, doug, invId), /No retainage/);
    await receivePayment(q, doug, { invoiceId: invId, amount: 2000 });
    inv = (await listInvoices(q, doug)).find((i) => i.id === invId)!;
    assert.equal(inv.status, "paid");
    const second = await createInvoice(q, doug, { customerName: "Acme Mills", invoiceDate: "2026-10-02", amount: 100 });
    assert.equal((await listInvoices(q, doug)).find((i) => i.id === second)!.invoiceNo, "INV-00002");
    await assert.rejects(createInvoice(q, doug, { customerName: "Acme Mills", invoiceNo: "INV-00002", invoiceDate: "2026-10-02", amount: 1 }), /already exists/);
    assert.equal((await listInvoices(q, other)).length, 0, "shops never see each other's invoices");
  });

  it("the books balance and the reports add up", async () => {
    const tb = await trialBalance(q, doug);
    const d = tb.reduce((s, a) => s + a.debitCents, 0);
    const c = tb.reduce((s, a) => s + a.creditCents, 0);
    assert.equal(d, c);
    const o = await overview(q, doug);
    assert.equal(o.balanced, true);
    assert.equal(o.unpostedReceipts, 0);
    assert.equal(o.jobCostCents, 21237 + 45000 + 1000000 + 150000);
    assert.equal(o.overheadCents, 8050);
    assert.equal(o.apCents, 150000, "only the ABC Supply bill is still owed");
    assert.equal(o.arCents, 10000);
    assert.equal(o.revenueCents, 2010000);
    const jobs = await jobSummaries(q, doug);
    assert.equal(jobs.length, 1);
    assert.equal(jobs[0].costCents, o.jobCostCents);
    const journal = await listJournal(q, doug);
    assert.ok(journal.length >= 10);
    for (const e of journal) {
      assert.equal(e.lines.reduce((s, l) => s + l.debitCents, 0), e.lines.reduce((s, l) => s + l.creditCents, 0));
    }
    assert.ok((await listJournal(q, other)).every((e) => e.memo === "z"));
  });
});

describe("on-demand schema", () => {
  it("never creates tables on a request", () => {
    assert.equal(schemaRunAllowed({}), false);
    assert.equal(schemaRunAllowed({ NODE_ENV: "production" }), false);
    assert.equal(schemaRunAllowed({ NODE_ENV: "development" }), false);
  });
  it("the server only runs the schema behind the guard and reports not-ready", () => {
    const src = readFileSync(join(import.meta.dirname, "accounting.ts"), "utf8");
    const body = src.slice(src.indexOf("async function ensureSchema"), src.indexOf("async function viewerFor"));
    assert.ok(body.indexOf("schemaRunAllowed(process.env)") > 0 && body.indexOf("schemaRunAllowed") < body.indexOf("splitSql(text)"));
    assert.match(src, /ready: false/);
  });
  it("splits the migration into whole statements and they build the tables on a fresh database", async () => {
    const text = readFileSync(join(import.meta.dirname, "..", "..", "migrations", "0036_accounting.sql"), "utf8");
    const stmts = splitSql(text);
    const fn = stmts.find((s) => s.includes("function acct_check_balanced"));
    assert.ok(fn && fn.includes("raise exception") && fn.trimEnd().endsWith("$f$;"));
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    await db.exec("create table expense_items (id serial primary key);");
    for (const s of stmts) await db.query(s);
    const n = await db.query<{ n: number }>("select count(*)::int as n from acct_coa_template");
    assert.ok(n.rows[0].n >= 40);
  });
});

describe("server functions", () => {
  it("every accounting server function runs authMiddleware and the rights check", () => {
    const src = readFileSync(join(import.meta.dirname, "accounting.ts"), "utf8");
    const fns = [...src.matchAll(/export const (\w+) = createServerFn/g)].map((m) => m[1]);
    assert.ok(fns.length >= 15, `found ${fns.length}`);
    for (const fn of fns) {
      const start = src.indexOf(`export const ${fn} = createServerFn`);
      const next = src.indexOf("export const ", start + 10);
      const body = src.slice(start, next < 0 ? undefined : next);
      assert.match(body, /\.middleware\(\[authMiddleware\]\)/, `${fn} needs authMiddleware`);
      assert.match(body, /await (viewerFor|editorFor)\(context\.userId\)/, `${fn} needs the rights check`);
    }
  });
  it("the receipt file route checks the session and the books grant", () => {
    const src = readFileSync(join(import.meta.dirname, "..", "routes", "api", "acct-file.ts"), "utf8");
    assert.match(src, /authorizeRoute\(request/);
    assert.match(src, /documentVisible\(/);
  });
});
