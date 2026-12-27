import { before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { createBill, listInvoices, receivePayment, trialBalance, type AcctViewer, type Query } from "./accounting-core.ts";
import { profitAndLoss } from "./accounting-books-core.ts";
import {
  computeTax,
  createTaxedInvoice,
  exemptOn,
  getCustomerTax,
  listTaxRates,
  saveCustomerTax,
  saveTaxRate,
  saveTaxSettings,
  setBillTax,
  taxReport,
} from "./accounting-tax-core.ts";

const doug: AcctViewer = { userId: "doug", shopId: "doug", canEdit: true };
const reader: AcctViewer = { userId: "rita", shopId: "doug", canEdit: false };
const other: AcctViewer = { userId: "zed", shopId: "zed", canEdit: true };
const R = (id: number, ratePct: number, appliesTo: "all" | "materials" | "labor", jurisdiction = "TX") => ({ id, ratePct, appliesTo, jurisdiction });

describe("tax math", () => {
  it("any mix of invoice, materials and labor rates", () => {
    assert.deepEqual(computeTax(100000, null, [R(1, 6.25, "all"), R(2, 2, "all", "Austin")]).map((t) => t.taxCents), [6250, 2000]);
    assert.deepEqual(computeTax(100000, 40000, [R(1, 8.25, "materials")]).map((t) => [t.baseCents, t.taxCents]), [[40000, 3300]]);
    assert.deepEqual(computeTax(100000, 40000, [R(1, 5, "labor")]).map((t) => t.baseCents), [60000]);
    assert.deepEqual(computeTax(100000, null, [R(1, 8.25, "materials")]), [], "no split: materials-only taxes nothing");
    assert.throws(() => computeTax(100, 200, [R(1, 1, "all")]), /Materials/);
  });
  it("exemption certificates expire", () => {
    assert.deepEqual(exemptOn({ taxExempt: true, certNo: "X1", expires: "2026-12-31" }, "2026-10-01"), { exempt: true, reason: "certificate" });
    assert.deepEqual(exemptOn({ taxExempt: true, certNo: "X1", expires: "2026-06-30" }, "2026-10-01"), { exempt: false, reason: "expired" });
    assert.equal(exemptOn({ taxExempt: false, certNo: "", expires: null }, "2026-10-01").exempt, false);
  });
});

describe("sales tax (PGLite)", () => {
  let q: Query;
  before(async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    const dir = join(import.meta.dirname, "..", "..", "migrations");
    for (const f of readdirSync(dir).filter((n) => n.endsWith(".sql")).sort()) await db.exec(readFileSync(join(dir, f), "utf8"));
    await db.exec(readFileSync(join(dir, "0040_accounting_tax.sql"), "utf8")); // re-run is a no-op
    await db.exec(`create table if not exists "user" (id text primary key, name text, email text)`);
    q = async <T>(text: string, params: unknown[] = []) => (await db.query<T>(text, params)).rows;
  });

  it("no tax until the shop collects it", async () => {
    const id = await createTaxedInvoice(q, doug, { customerName: "Plain Co", invoiceDate: "2026-09-01", amount: 1000 });
    assert.equal((await listInvoices(q, doug)).find((i) => i.id === id)?.amountCents, 100000);
  });

  it("collects by jurisdiction, posts to 2300, keeps retainage off tax, exempts with a current certificate", async () => {
    await assert.rejects(saveTaxSettings(q, reader, { collectOnInvoices: true }), /not change/);
    await saveTaxSettings(q, doug, { collectOnInvoices: true, trackOnPurchases: true });
    const state = await saveTaxRate(q, doug, { name: "Texas", jurisdiction: "TX", ratePct: 6.25, isDefault: true });
    const city = await saveTaxRate(q, doug, { name: "Austin", jurisdiction: "Austin", ratePct: 2, isDefault: true });
    const mat = await saveTaxRate(q, doug, { name: "Materials only", jurisdiction: "TX", ratePct: 8.25, appliesTo: "materials" });
    await assert.rejects(saveTaxRate(q, doug, { name: "Bad", ratePct: 40 }), /0 to 25/);
    await assert.rejects(saveTaxRate(q, doug, { name: "texas", ratePct: 1 }), /already exists/);
    assert.equal((await listTaxRates(q, other)).length, 0);

    const a = await createTaxedInvoice(q, doug, { customerName: "Acme", invoiceDate: "2026-09-10", amount: 1000, retainagePct: 10 });
    const inv = (await listInvoices(q, doug)).find((i) => i.id === a)!;
    assert.equal(inv.amountCents, 108250);
    assert.equal(inv.retainageCents, 10000, "retainage on the work, not the tax");
    let tb = await trialBalance(q, doug);
    assert.equal(tb.find((x) => x.code === "2300")!.balanceCents, 8250);
    assert.equal(tb.find((x) => x.code === "4000")!.balanceCents, 200000, "plus the untaxed invoice");

    await assert.rejects(createTaxedInvoice(q, doug, { customerName: "Acme", invoiceDate: "2026-09-11", amount: 500, rateIds: [mat] }), /materials part/);
    const b = await createTaxedInvoice(q, doug, { customerName: "Acme", invoiceDate: "2026-09-11", amount: 500, rateIds: [mat], materialsBase: 200 });
    assert.equal((await listInvoices(q, doug)).find((i) => i.id === b)!.amountCents, 50000 + 1650);

    const school = (await q<{ id: number }>(`insert into acct_customers (shop_id, name) values ('doug', 'Harbor School') returning id`))[0].id;
    await assert.rejects(saveCustomerTax(q, doug, school, { taxExempt: true }), /certificate number/);
    await assert.rejects(saveCustomerTax(q, doug, school, { taxExempt: true, certNo: "EX-1", documentId: 999 }), /not on this shop/);
    await assert.rejects(saveCustomerTax(q, other, school, { taxExempt: false }), /not found/);
    await saveCustomerTax(q, doug, school, { taxExempt: true, certNo: "EX-1", expires: "2026-09-30" });
    const ex = await createTaxedInvoice(q, doug, { customerId: school, invoiceDate: "2026-09-15", amount: 2000 });
    assert.equal((await listInvoices(q, doug)).find((i) => i.id === ex)!.amountCents, 200000, "exempt");
    const late = await createTaxedInvoice(q, doug, { customerId: school, invoiceDate: "2026-10-05", amount: 100 });
    assert.equal((await listInvoices(q, doug)).find((i) => i.id === late)!.amountCents, 10825, "certificate expired");
    await saveCustomerTax(q, doug, school, { rateIds: [state] });
    assert.deepEqual((await getCustomerTax(q, doug, school)).rateIds, [state]);
    void city;

    // collected: half of invoice a paid
    await receivePayment(q, doug, { invoiceId: a, amount: 487.13, receivedOn: "2026-09-20" });
    const bill = await createBill(q, doug, { vendorName: "Supply", billDate: "2026-09-12", amount: 1082.5, category: "Materials" });
    await setBillTax(q, doug, bill, 82.5, mat);
    await assert.rejects(setBillTax(q, doug, bill, 5000, null), /more than the bill/);
    await assert.rejects(setBillTax(q, other, bill, 1, null), /not found/);

    const r = await taxReport(q, doug, { from: "2026-09-01", to: "2026-09-30" });
    assert.deepEqual(r.lines.map((l) => [l.jurisdiction, l.ratePct, l.taxableCents, l.taxCents]), [["Austin", 2, 100000, 2000], ["TX", 6.25, 100000, 6250], ["TX", 8.25, 20000, 1650]]);
    assert.equal(r.collectedCents, 3713, "tax share of the payment");
    assert.equal(r.exemptSalesCents, 200000);
    assert.equal(r.paidOnPurchasesCents, 8250);

    // cash basis revenue leaves the tax share out
    const pl = await profitAndLoss(q, doug, { from: "2026-09-01", to: "2026-09-30", basis: "cash" });
    assert.equal(pl.incomeCents, 45000);
    tb = await trialBalance(q, doug);
    assert.ok(tb.length > 0);
  });
});

describe("server functions", () => {
  it("every sales tax server function runs authMiddleware and the rights check", () => {
    const src = readFileSync(join(import.meta.dirname, "accounting-tax.ts"), "utf8");
    const fns = [...src.matchAll(/export const (\w+) = createServerFn/g)].map((m) => m[1]);
    assert.ok(fns.length >= 6, `found ${fns.length}`);
    for (const fn of fns) {
      const start = src.indexOf(`export const ${fn} = createServerFn`);
      const next = src.indexOf("export const ", start + 10);
      const body = src.slice(start, next < 0 ? undefined : next);
      assert.match(body, /\.middleware\(\[authMiddleware\]\)/, `${fn} needs authMiddleware`);
      assert.match(body, /await (viewerFor|editorFor)\(context\.userId\)/, `${fn} needs the rights check`);
    }
  });
});
