import { before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import {
  acctRights,
  createBill,
  createInvoice,
  listBills,
  listInvoices,
  listOwed,
  listPaymentSources,
  payBill,
  payReimbursement,
  pickRetainagePct,
  postAccountItem,
  postExpenseItem,
  receivePayment,
  releaseBillRetainage,
  savePaymentSource,
  setReceiptSource,
  trialBalance,
  type AcctViewer,
  type Query,
} from "./accounting-core.ts";
import {
  balanceSheet,
  cleanSettings,
  fiscalYear,
  getSettings,
  laborCostCents,
  listLaborPeople,
  profitAndLoss,
  saveLaborRate,
  saveSettings,
  setJobRetainage,
  setPartyRetainage,
  syncLabor,
} from "./accounting-books-core.ts";

const doug: AcctViewer = { userId: "doug", shopId: "doug", canEdit: true };
const reader: AcctViewer = { userId: "rita", shopId: "doug", canEdit: false };

describe("rules", () => {
  it("posting rights: exactly owner, admin and accounting; others view per grant", () => {
    const base = { level: "view", isOwner: false, isDeveloper: false, stageNew: false };
    assert.deepEqual(acctRights({ ...base, role: "owner", isOwner: true }), { canView: true, canEdit: true });
    assert.deepEqual(acctRights({ ...base, role: "admin" }), { canView: true, canEdit: true });
    assert.deepEqual(acctRights({ ...base, role: "accounting", level: "none" }), { canView: true, canEdit: true });
    // Exact slugs only: look-alike custom roles are not posting roles.
    assert.deepEqual(acctRights({ ...base, role: "Accounting team" }), { canView: true, canEdit: false });
    assert.deepEqual(acctRights({ ...base, role: "purchasing-admin" }), { canView: true, canEdit: false });
    assert.deepEqual(acctRights({ ...base, role: "estimator", level: "edit" }), { canView: true, canEdit: false });
    assert.deepEqual(acctRights({ ...base, role: "estimator", level: "none" }), { canView: false, canEdit: false });
    assert.deepEqual(acctRights({ ...base, role: "admin", stageNew: true }), { canView: false, canEdit: false });
  });
  it("fiscal years", () => {
    assert.deepEqual(fiscalYear("2026-10-13", 1), { from: "2026-01-01", to: "2026-12-31", label: "FY 2026" });
    assert.deepEqual(fiscalYear("2026-10-13", 7), { from: "2026-07-01", to: "2027-06-30", label: "FY 2026–27" });
    assert.deepEqual(fiscalYear("2026-03-01", 7), { from: "2025-07-01", to: "2026-06-30", label: "FY 2025–26" });
    assert.equal(fiscalYear("2028-02-10", 3).to, "2028-02-29");
  });
  it("settings validation and labor math", () => {
    assert.throws(() => cleanSettings({ fiscalYearStartMonth: 13 }), /month/);
    assert.throws(() => cleanSettings({ retainageArPct: 60 }), /Retainage/);
    assert.throws(() => cleanSettings({ basis: "modified" as "cash" }), /Basis/);
    assert.equal(cleanSettings({ basis: "cash", fiscalYearStartMonth: 4 }).fiscalYearStartMonth, 4);
    assert.equal(laborCostCents(8, 30, 25), 30000);
    assert.equal(laborCostCents(1.5, 22.5, 0), 3375);
    assert.equal(pickRetainagePct(null, undefined, "", 5, 10), 5);
    assert.equal(pickRetainagePct(0, 10), 0, "an explicit 0 wins");
    assert.equal(pickRetainagePct(), 0);
  });
});

describe("books (PGLite)", () => {
  let q: Query;
  let job: number;
  let ann: number;
  before(async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    const dir = join(import.meta.dirname, "..", "..", "migrations");
    for (const f of readdirSync(dir).filter((n) => n.endsWith(".sql")).sort()) await db.exec(readFileSync(join(dir, f), "utf8"));
    await db.exec(readFileSync(join(dir, "0037_accounting_settings.sql"), "utf8")); // re-run is a no-op
    await db.exec(`create table if not exists "user" (id text primary key, name text, email text)`);
    q = async <T>(text: string, params: unknown[] = []) => (await db.query<T>(text, params)).rows;
    job = (await q<{ id: number }>(`insert into projects (user_id, year, seq, number, name, client, status) values ('doug', 2026, 1, '000001-2026', 'Mill roof', 'Acme', 'job') returning id`))[0].id;
    ann = (await q<{ id: number }>(`insert into employees (shop_id, user_id, name, role) values ('doug', 'ann', 'Ann', 'estimator') returning id`))[0].id;
    await q(`insert into employees (shop_id, user_id, name, role) values ('doug', 'bo', 'Bo', 'field')`);
  });

  it("payment sources: seeded, validated, default picked for job receipts", async () => {
    const s = await listPaymentSources(q, doug);
    assert.deepEqual(s.map((x) => [x.name, x.kind, x.accountCode, x.isDefault]), [
      ["Company card", "card", "2060", true],
      ["Petty cash", "cash", "1020", false],
      ["Personal (reimburse)", "personal", "2100", false],
    ]);
    const card2 = await savePaymentSource(q, doug, { name: "Company card 2", kind: "card", accountCode: "2061", last4: "4417" });
    await assert.rejects(savePaymentSource(q, doug, { name: "Bad", kind: "cash", accountCode: "2061" }), /does not fit/);
    await assert.rejects(savePaymentSource(q, doug, { name: "company card", kind: "card", accountCode: "2060" }), /already exists/);
    await assert.rejects(savePaymentSource(q, doug, { name: "X", kind: "card", accountCode: "2060", last4: "12345" }), /four digits/);
    await assert.rejects(savePaymentSource(q, reader, { name: "Y", kind: "card", accountCode: "2060" }), /not change/);
    await savePaymentSource(q, doug, { id: card2, name: "Company card 2", kind: "card", accountCode: "2061", last4: "4417", isDefault: true });
    assert.equal((await listPaymentSources(q, doug)).find((x) => x.isDefault)?.name, "Company card 2");
    await savePaymentSource(q, doug, { id: (await listPaymentSources(q, doug)).find((x) => x.name === "Company card")!.id, name: "Company card", kind: "card", accountCode: "2060", isDefault: true });
  });

  it("receipts post to their payment source; personal ones are owed to the person, then paid back", async () => {
    const x = (await q<{ id: number }>(`insert into expense_items (user_id, project_id, vendor, amount, spent_on, cost_code) values ('ann', $1, 'Lowes', 100, '2026-02-01', 'Material') returning id`, [job]))[0].id;
    await postExpenseItem(q, doug, x);
    let tb = await trialBalance(q, doug);
    assert.equal(tb.find((a) => a.code === "2060")!.balanceCents, 10000, "default source is the company card");
    const personal = (await listPaymentSources(q, doug)).find((s) => s.kind === "personal")!;
    await setReceiptSource(q, doug, { expenseId: x, sourceId: personal.id });
    tb = await trialBalance(q, doug);
    assert.equal(tb.find((a) => a.code === "2060")!.balanceCents, 0);
    assert.deepEqual(await listOwed(q, doug), [{ employeeId: ann, name: "Ann", owedCents: 10000 }]);
    const a = (await q<{ id: number }>(`insert into account_items (user_id, employee_id, person_name, category, amount, spent_on) values ('doug', $1, 'Ann', 'fuel', 40, '2026-02-02') returning id`, [ann]))[0].id;
    await postAccountItem(q, doug, a);
    assert.equal((await listOwed(q, doug))[0].owedCents, 14000);
    await assert.rejects(payReimbursement(q, doug, { employeeId: ann, amount: 140.01 }), /more than/);
    await payReimbursement(q, doug, { employeeId: ann, amount: 140, paidOn: "2026-02-10" });
    assert.deepEqual(await listOwed(q, doug), []);
    await assert.rejects(setReceiptSource(q, doug, { expenseId: x, sourceId: personal.id }), /paid back/);
  });

  it("retainage defaults: document > job > customer/vendor > shop, on AR and AP; AP retainage release", async () => {
    await saveSettings(q, doug, { retainageArPct: 10, retainageApPct: 5 });
    const i1 = await createInvoice(q, doug, { customerName: "Acme", invoiceDate: "2026-03-01", amount: 1000 });
    const acme = (await listInvoices(q, doug)).find((i) => i.id === i1)!;
    assert.equal(acme.retainagePct, 10, "shop default");
    await setPartyRetainage(q, doug, "customer", acme.customerId, 7.5);
    const i2 = await createInvoice(q, doug, { customerId: acme.customerId, invoiceDate: "2026-03-02", amount: 1000 });
    assert.equal((await listInvoices(q, doug)).find((i) => i.id === i2)!.retainagePct, 7.5, "customer override");
    await setJobRetainage(q, doug, job, 3, 0);
    const i3 = await createInvoice(q, doug, { customerId: acme.customerId, projectId: job, invoiceDate: "2026-03-03", amount: 1000 });
    assert.equal((await listInvoices(q, doug)).find((i) => i.id === i3)!.retainagePct, 3, "job override");
    const i4 = await createInvoice(q, doug, { customerId: acme.customerId, projectId: job, invoiceDate: "2026-03-04", amount: 1000, retainagePct: 0 });
    assert.equal((await listInvoices(q, doug)).find((i) => i.id === i4)!.retainageCents, 0, "invoice override");

    const b0 = await createBill(q, doug, { vendorName: "Sub Co", billDate: "2026-03-05", amount: 2000 });
    assert.equal((await listBills(q, doug)).find((b) => b.id === b0)!.retainageCents, 10000, "shop AP default 5%");
    const b1 = await createBill(q, doug, { vendorName: "Sub Co", billDate: "2026-03-05", projectId: job, category: "Subcontract", amount: 2000 });
    assert.equal((await listBills(q, doug)).find((b) => b.id === b1)!.retainageCents, 0, "job AP override 0%");
    await payBill(q, doug, { billId: b0, amount: 1900, paidOn: "2026-03-20" });
    let b = (await listBills(q, doug)).find((x) => x.id === b0)!;
    assert.equal(b.status, "open", "retainage still held");
    assert.equal(b.openCents, 0);
    await releaseBillRetainage(q, doug, b0, "2026-06-01");
    await assert.rejects(releaseBillRetainage(q, doug, b0), /No retainage/);
    await payBill(q, doug, { billId: b0, amount: 100, paidOn: "2026-06-05" });
    b = (await listBills(q, doug)).find((x) => x.id === b0)!;
    assert.equal(b.status, "paid");
    await assert.rejects(setJobRetainage(q, doug, job, 70, null), /0 to 50/);
  });

  it("labor from time entries: wage + burden, owner excluded or at a rate, updates when hours change", async () => {
    await q(`create table if not exists field_jobs (id serial primary key, user_id text not null, number text not null, name text not null, source_ref text not null default '')`);
    const fj = (await q<{ id: number }>(`insert into field_jobs (user_id, number, name, source_ref) values ('doug', '2026-000001', 'Mill roof', '000001-2026') returning id`))[0].id;
    const seg = (await q<{ id: number }>(
      `insert into time_segments (user_id, work_date, hours, pay, charge, field_job_id, code_id) values ('ann', '2026-04-01', 8, 'regular', 'job', $1, 1) returning id`, [fj],
    ))[0].id;
    await q(`insert into time_segments (user_id, work_date, hours, pay, charge, project_id, code_id) values ('doug', '2026-04-01', 2, 'regular', 'job', $1, 1)`, [job]);
    await q(`insert into time_segments (user_id, work_date, hours, pay, charge, project_id, code_id) values ('bo', '2026-04-01', 3, 'regular', 'job', $1, 1)`, [job]);
    await q(`insert into time_segments (user_id, work_date, hours, pay, charge, code_id) values ('ann', '2026-04-02', 1, 'regular', 'shop', 1)`);
    // Only approved weeks reach the books: nothing posts while the week waits on a supervisor.
    await q(`insert into time_weeks (user_id, week_start, straight, ot) values ('ann', '2026-03-30', 9, 0), ('doug', '2026-03-30', 2, 0), ('bo', '2026-03-30', 3, 0)`);
    await saveSettings(q, doug, { laborBurdenPct: 25 });
    await saveLaborRate(q, doug, { userId: "ann", wage: 30 });
    const waiting = await syncLabor(q, doug, { from: "2026-01-01", to: "2026-12-31" });
    assert.equal(waiting.posted + waiting.noJob + waiting.skippedOwner, 0, "submitted, not approved");
    await q(`update time_weeks set status = 'approved' where week_start = '2026-03-30'`);
    await assert.rejects(saveLaborRate(q, doug, { userId: "stranger", wage: 30 }), /not on this shop/);
    let r = await syncLabor(q, doug, { from: "2026-01-01", to: "2026-12-31" });
    assert.deepEqual(r, { posted: 1, updated: 0, skippedOwner: 1, missingRate: ["bo"], noJob: 1 });
    let tb = await trialBalance(q, doug);
    assert.equal(tb.find((a) => a.code === "5000")!.balanceCents, 30000, "8 h × $30 × 1.25");
    await q(`update time_segments set hours = 10 where id = $1`, [seg]);
    await saveSettings(q, doug, { ownerTime: "rate", ownerRate: 50 });
    r = await syncLabor(q, doug, { from: "2026-01-01", to: "2026-12-31" });
    assert.equal(r.updated, 1);
    assert.equal(r.posted, 1, "owner time now at $50/h");
    tb = await trialBalance(q, doug);
    assert.equal(tb.find((a) => a.code === "5000")!.balanceCents, 37500 + 10000);
    assert.equal(tb.find((a) => a.code === "2410")!.balanceCents, 47500);
    const again = await syncLabor(q, doug, { from: "2026-01-01", to: "2026-12-31" });
    assert.equal(again.posted + again.updated, 0, "nothing changed, nothing reposted");
    const people = await listLaborPeople(q, doug);
    assert.equal(people.find((p) => p.userId === "ann")!.wage, 30);
    assert.equal(people.find((p) => p.userId === "doug")!.isOwner, true);
  });

  it("P&L and balance sheet: accrual and cash both balance and differ only by unpaid invoices/bills", async () => {
    // A fresh shop for clean numbers.
    const s: AcctViewer = { userId: "sam", shopId: "sam", canEdit: true };
    const p = (await q<{ id: number }>(`insert into projects (user_id, year, seq, number, name, client, status) values ('sam', 2026, 1, 'S-1', 'Barn', 'Farm', 'job') returning id`))[0].id;
    await saveSettings(q, s, { fiscalYearStartMonth: 7 });
    assert.equal((await getSettings(q, s)).basis, "accrual");
    // Invoice 10,000 with 10% retainage in May (prior FY), 4,500 paid in August.
    const inv = await createInvoice(q, s, { customerName: "Farm", projectId: p, invoiceDate: "2026-05-15", amount: 10000, retainagePct: 10 });
    await receivePayment(q, s, { invoiceId: inv, amount: 4500, receivedOn: "2026-08-01" });
    // Sub bill 4,000 in August, half paid in September. A card receipt of 250 in August.
    const bill = await createBill(q, s, { vendorName: "Framer", projectId: p, category: "Subcontract", billDate: "2026-08-10", amount: 4000, retainagePct: 0 });
    await payBill(q, s, { billId: bill, amount: 2000, paidOn: "2026-09-01" });
    const x = (await q<{ id: number }>(`insert into expense_items (user_id, project_id, vendor, amount, spent_on, cost_code) values ('sam', $1, 'Lowes', 250, '2026-08-20', 'Material') returning id`, [p]))[0].id;
    await postExpenseItem(q, s, x);

    const accrualFY = await profitAndLoss(q, s, { from: "2026-07-01", to: "2027-06-30", basis: "accrual" });
    assert.equal(accrualFY.incomeCents, 0, "invoice was in the prior fiscal year");
    assert.equal(accrualFY.jobCostCents, 425000);
    assert.equal(accrualFY.netCents, -425000);
    const cashFY = await profitAndLoss(q, s, { from: "2026-07-01", to: "2027-06-30", basis: "cash" });
    assert.equal(cashFY.incomeCents, 450000, "payment received in August");
    assert.equal(cashFY.jobCostCents, 200000 + 25000, "paid half the bill + card receipt");
    assert.equal(cashFY.netCents, 225000);
    const cashPrior = await profitAndLoss(q, s, { from: "2025-07-01", to: "2026-06-30", basis: "cash" });
    assert.equal(cashPrior.incomeCents, 0);
    const accrualPrior = await profitAndLoss(q, s, { from: "2025-07-01", to: "2026-06-30", basis: "accrual" });
    assert.equal(accrualPrior.incomeCents, 1000000);
    // Default basis follows the shop setting.
    await saveSettings(q, s, { basis: "cash" });
    assert.equal((await profitAndLoss(q, s, { from: "2026-07-01", to: "2027-06-30" })).basis, "cash");

    const bsA = await balanceSheet(q, s, { asOf: "2026-09-30", basis: "accrual" });
    assert.equal(bsA.balanced, true);
    assert.ok(bsA.assets.some((l) => l.subtype === "ar"));
    assert.equal(bsA.equity.find((l) => l.subtype === "retained_calc")!.cents, 1000000);
    assert.equal(bsA.equity.find((l) => l.subtype === "net_income")!.cents, -425000);
    const bsC = await balanceSheet(q, s, { asOf: "2026-09-30", basis: "cash" });
    assert.equal(bsC.balanced, true);
    assert.ok(!bsC.assets.some((l) => l.subtype === "ar" || l.subtype === "retainage_ar"));
    assert.ok(!bsC.liabilities.some((l) => l.subtype === "ap"));
    assert.equal(bsC.equity.find((l) => l.subtype === "net_income")!.cents, 450000 - 200000 - 25000, "cash earnings to date");
    // Cash P&L since inception equals cash-basis earnings.
    assert.equal((await profitAndLoss(q, s, { from: "1900-01-01", to: "2026-09-30", basis: "cash" })).netCents, 225000);
  });
});

describe("server functions", () => {
  it("every phase-2 server function runs authMiddleware and the rights check", () => {
    const src = readFileSync(join(import.meta.dirname, "accounting-books.ts"), "utf8");
    const fns = [...src.matchAll(/export const (\w+) = createServerFn/g)].map((m) => m[1]);
    assert.ok(fns.length >= 10, `found ${fns.length}`);
    for (const fn of fns) {
      const start = src.indexOf(`export const ${fn} = createServerFn`);
      const next = src.indexOf("export const ", start + 10);
      const body = src.slice(start, next < 0 ? undefined : next);
      assert.match(body, /\.middleware\(\[authMiddleware\]\)/, `${fn} needs authMiddleware`);
      assert.match(body, /await (viewerFor|editorFor)\(context\.userId\)/, `${fn} needs the rights check`);
    }
  });
});
