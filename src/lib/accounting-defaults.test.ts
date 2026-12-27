import { before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { createBill, createInvoice, payBill, receivePayment, type AcctViewer, type Query } from "./accounting-core.ts";
import { balanceSheet, profitAndLoss } from "./accounting-books-core.ts";
import { addSovLine, createProgressBilling, getSov } from "./accounting-progress-core.ts";
import { createTaxedInvoice, saveTaxRate, saveTaxSettings, taxReport } from "./accounting-tax-core.ts";

/** Accounting defaults: cash-basis opening AR/AP, cash-basis sales tax payable, stored materials, purchase tax. */

const doug: AcctViewer = { userId: "doug", shopId: "doug", canEdit: true };
const line = (ls: { code: string; cents: number }[], code: string) => ls.find((l) => l.code === code)?.cents ?? 0;

describe("accounting defaults (PGLite)", () => {
  let q: Query;
  let job: number;
  before(async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    const dir = join(import.meta.dirname, "..", "..", "migrations");
    for (const f of readdirSync(dir).filter((n) => n.endsWith(".sql")).sort()) await db.exec(readFileSync(join(dir, f), "utf8"));
    await db.exec(readFileSync(join(dir, "0043_accounting_cash_defaults.sql"), "utf8")); // re-run is a no-op
    await db.exec(`create table if not exists "user" (id text primary key, name text, email text)`);
    q = async <T>(text: string, params: unknown[] = []) => (await db.query<T>(text, params)).rows;
    job = (await q<{ id: number }>(`insert into projects (user_id, year, seq, number, name, client, status, overhead_pct, profit_pct) values ('doug', 2026, 1, '000001-2026', 'Mill roof', 'Acme', 'job', 0, 0) returning id`))[0].id;
  });

  it("cash basis: opening AR/AP counts as revenue/expense when cash moves; accrual leaves it in equity", async () => {
    const ar = await createInvoice(q, doug, { customerName: "Old Customer", invoiceDate: "2025-12-31", amount: 1000, retainagePct: 0, opening: true });
    const ap = await createBill(q, doug, { vendorName: "Old Vendor", billDate: "2025-12-31", amount: 400, retainage: 0, projectId: job, category: "Material", opening: true });
    await receivePayment(q, doug, { invoiceId: ar, amount: 600, receivedOn: "2026-01-15" });
    await payBill(q, doug, { billId: ap, amount: 400, paidOn: "2026-01-20" });
    const cash = await profitAndLoss(q, doug, { from: "2026-01-01", to: "2026-01-31", basis: "cash" });
    assert.equal(line(cash.income, "4000"), 60000, "collected opening AR is revenue");
    assert.equal(line(cash.jobCost, "5100"), 40000, "paid opening AP is a job material cost");
    const accrual = await profitAndLoss(q, doug, { from: "2026-01-01", to: "2026-01-31", basis: "accrual" });
    assert.equal(accrual.netCents, 0, "accrual: already in the old books' earnings");
    const bs = await balanceSheet(q, doug, { asOf: "2026-01-31", basis: "cash" });
    assert.ok(bs.balanced);
    assert.equal(line(bs.equity, "3950"), 0, "opening AR/AP is not equity on a cash basis");
    assert.ok((await balanceSheet(q, doug, { asOf: "2026-01-31", basis: "accrual" })).balanced);
  });

  it("cash basis: sales tax payable shows only tax collected", async () => {
    await saveTaxSettings(q, doug, { collectOnInvoices: true, trackOnPurchases: true });
    await saveTaxRate(q, doug, { name: "State", jurisdiction: "TX", ratePct: 10, isDefault: true });
    const inv = await createTaxedInvoice(q, doug, { customerName: "Tax Co", invoiceDate: "2026-02-01", amount: 1000, retainagePct: 0 });
    let cash = await balanceSheet(q, doug, { asOf: "2026-02-28", basis: "cash" });
    assert.equal(line(cash.liabilities, "2300"), 0, "nothing collected yet");
    assert.equal(line((await balanceSheet(q, doug, { asOf: "2026-02-28", basis: "accrual" })).liabilities, "2300"), 10000, "accrual: billed");
    await receivePayment(q, doug, { invoiceId: inv, amount: 550, receivedOn: "2026-02-10" });
    cash = await balanceSheet(q, doug, { asOf: "2026-02-28", basis: "cash" });
    assert.equal(line(cash.liabilities, "2300"), 5000, "half paid: half the tax");
    assert.ok(cash.balanced);
    const pl = await profitAndLoss(q, doug, { from: "2026-02-01", to: "2026-02-28", basis: "cash" });
    assert.equal(line(pl.income, "4000"), 50000, "revenue excludes tax");
  });

  it("stored materials count as materials for sales tax on a pay application", async () => {
    await saveTaxRate(q, doug, { name: "Materials only", jurisdiction: "TX-M", ratePct: 5, appliesTo: "materials" });
    await addSovLine(q, doug, job, { description: "Roof", amount: 10000 });
    const sov = await getSov(q, doug, job);
    const rates = await q<{ id: number }>(`select id from acct_tax_rates where shop_id = 'doug' and name = 'Materials only'`);
    await q(`update acct_customers set tax_rate_ids = $1 where shop_id = 'doug' and lower(name) = 'acme'`, [[rates[0].id]]);
    await q(`insert into acct_customers (shop_id, name, tax_rate_ids) values ('doug', 'Acme', $1) on conflict do nothing`, [[rates[0].id]]);
    const id = await createProgressBilling(q, doug, { projectId: job, periodTo: "2026-03-31", retainagePct: 0, materialsInWork: 500, lines: [{ sovId: sov[0].id, work: 2000, stored: 1000 }] });
    const t = await q<{ base: string; tax: string }>(`select base::text, tax::text from acct_invoice_tax where invoice_id = $1`, [id]);
    assert.deepEqual(t.map((r) => [Number(r.base), Number(r.tax)]), [[1500, 75]], "stored 1000 + installed 500");
    await assert.rejects(
      createProgressBilling(q, doug, { projectId: job, periodTo: "2026-04-30", materialsInWork: 5000, lines: [{ sovId: sov[0].id, work: 100 }] }),
      /Installed materials/,
    );
  });

  it("purchase tax on a bill posts to the cost account as its own line and shows on the tax report", async () => {
    const id = await createBill(q, doug, { vendorName: "Supply", billDate: "2026-05-02", amount: 1082.5, tax: 82.5, retainage: 0, projectId: job, category: "Material" });
    const lines = await q<{ code: string; debit: string; credit: string; memo: string }>(
      `select a.code, l.debit::text, l.credit::text, l.memo from acct_journal_lines l join acct_accounts a on a.id = l.account_id
       join acct_bills b on b.journal_id = l.journal_id where b.id = $1 order by l.id`, [id]);
    assert.deepEqual(lines.map((l) => [l.code, Number(l.debit), Number(l.credit)]), [["5100", 1000, 0], ["5100", 82.5, 0], ["2000", 0, 1082.5]]);
    assert.equal(lines[1].memo, "Purchase tax");
    assert.equal((await taxReport(q, doug, { from: "2026-05-01", to: "2026-05-31" })).paidOnPurchasesCents, 8250);
    await assert.rejects(createBill(q, doug, { vendorName: "Supply", billDate: "2026-05-02", amount: 10, tax: 10 }), /Purchase tax/);
  });
});
