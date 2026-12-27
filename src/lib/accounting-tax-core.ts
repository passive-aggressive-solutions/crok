import {
  AcctError,
  cleanDate,
  createInvoice,
  customerIdFor,
  fromCents,
  needEdit,
  shopUserIds,
  toCents,
  type AcctViewer,
  type InvoiceInput,
  type InvoiceTaxLine,
  type Query,
} from "./accounting-core.ts";

/**
 * Sales tax basics. A shop can collect tax on its invoices, track tax it pays on material
 * purchases, or both. Rates are per jurisdiction and apply to the whole invoice, materials only,
 * or labor only, so any mix works. Customers can be exempt with a certificate (number, expiry,
 * scanned document). Tax collected posts to 2300 Sales tax payable, one line per rate.
 */

export type TaxSettings = { collectOnInvoices: boolean; trackOnPurchases: boolean };
export type AppliesTo = "all" | "materials" | "labor";
export type TaxRate = { id: number; name: string; jurisdiction: string; ratePct: number; appliesTo: AppliesTo; isDefault: boolean; active: boolean };

export async function getTaxSettings(q: Query, v: AcctViewer): Promise<TaxSettings> {
  const r = (await q<{ collect_on_invoices: boolean; track_on_purchases: boolean }>(
    `select collect_on_invoices, track_on_purchases from acct_tax_settings where shop_id = $1`, [v.shopId]))[0];
  return { collectOnInvoices: !!r?.collect_on_invoices, trackOnPurchases: !!r?.track_on_purchases };
}

export async function saveTaxSettings(q: Query, v: AcctViewer, s: Partial<TaxSettings>): Promise<TaxSettings> {
  needEdit(v);
  const cur = { ...(await getTaxSettings(q, v)), ...Object.fromEntries(Object.entries(s).filter(([, x]) => typeof x === "boolean")) } as TaxSettings;
  await q(
    `insert into acct_tax_settings (shop_id, collect_on_invoices, track_on_purchases, updated_at) values ($1, $2, $3, now())
     on conflict (shop_id) do update set collect_on_invoices = excluded.collect_on_invoices, track_on_purchases = excluded.track_on_purchases, updated_at = now()`,
    [v.shopId, cur.collectOnInvoices, cur.trackOnPurchases],
  );
  return cur;
}

export async function listTaxRates(q: Query, v: AcctViewer): Promise<TaxRate[]> {
  const rows = await q<{ id: number; name: string; jurisdiction: string; rate: string; applies_to: AppliesTo; is_default: boolean; active: boolean }>(
    `select id, name, jurisdiction, rate::text, applies_to, is_default, active from acct_tax_rates where shop_id = $1 order by active desc, name`, [v.shopId]);
  return rows.map((r) => ({ id: r.id, name: r.name, jurisdiction: r.jurisdiction, ratePct: Number(r.rate), appliesTo: r.applies_to, isDefault: r.is_default, active: r.active }));
}

export type TaxRateInput = { id?: number; name: string; jurisdiction?: string; ratePct: number | string; appliesTo?: AppliesTo; isDefault?: boolean; active?: boolean };

export async function saveTaxRate(q: Query, v: AcctViewer, t: TaxRateInput): Promise<number> {
  needEdit(v);
  const name = String(t.name ?? "").trim().slice(0, 80);
  if (!name) throw new AcctError("Name the tax rate.");
  const rate = Number(t.ratePct);
  if (!Number.isFinite(rate) || rate < 0 || rate > 25) throw new AcctError("A tax rate is 0 to 25 percent.");
  const appliesTo = t.appliesTo ?? "all";
  if (!["all", "materials", "labor"].includes(appliesTo)) throw new AcctError("A rate applies to all, materials or labor.");
  const jurisdiction = String(t.jurisdiction ?? "").trim().slice(0, 80);
  const params = [v.shopId, name, jurisdiction, rate, appliesTo, !!t.isDefault, t.active ?? true];
  if (t.id) {
    const r = await q<{ id: number }>(
      `update acct_tax_rates set name = $2, jurisdiction = $3, rate = $4, applies_to = $5, is_default = $6, active = $7 where id = $8 and shop_id = $1 returning id`,
      [...params, t.id]);
    if (!r[0]) throw new AcctError("Tax rate not found.");
    return t.id;
  }
  const dupe = await q(`select 1 from acct_tax_rates where shop_id = $1 and lower(name) = lower($2)`, [v.shopId, name]);
  if (dupe[0]) throw new AcctError(`A tax rate named ${name} already exists.`);
  return (await q<{ id: number }>(
    `insert into acct_tax_rates (shop_id, name, jurisdiction, rate, applies_to, is_default, active) values ($1, $2, $3, $4, $5, $6, $7) returning id`, params))[0].id;
}

export type Exemption = { taxExempt: boolean; certNo: string; expires: string | null; documentId: number | null; rateIds: number[] };

export async function getCustomerTax(q: Query, v: AcctViewer, customerId: number): Promise<Exemption> {
  const r = (await q<{ tax_exempt: boolean; exempt_cert_no: string; exempt_expires: string | null; exempt_document_id: number | null; tax_rate_ids: number[] }>(
    `select tax_exempt, exempt_cert_no, exempt_expires::text, exempt_document_id, tax_rate_ids from acct_customers where id = $1 and shop_id = $2`,
    [customerId, v.shopId]))[0];
  if (!r) throw new AcctError("Customer not found.");
  return { taxExempt: r.tax_exempt, certNo: r.exempt_cert_no, expires: r.exempt_expires, documentId: r.exempt_document_id, rateIds: (r.tax_rate_ids ?? []).map(Number) };
}

/** Exemption and the customer's rates (empty = shop default rates). The certificate document must be on this shop. */
export async function saveCustomerTax(q: Query, v: AcctViewer, customerId: number, e: Partial<Exemption>): Promise<Exemption> {
  needEdit(v);
  const cur = await getCustomerTax(q, v, customerId);
  const next: Exemption = {
    taxExempt: e.taxExempt ?? cur.taxExempt,
    certNo: String(e.certNo ?? cur.certNo).trim().slice(0, 80),
    expires: e.expires === undefined ? cur.expires : e.expires ? cleanDate(e.expires) : null,
    documentId: e.documentId === undefined ? cur.documentId : e.documentId || null,
    rateIds: e.rateIds ?? cur.rateIds,
  };
  if (next.taxExempt && !next.certNo) throw new AcctError("Enter the exemption certificate number.");
  if (next.documentId) {
    const ok = await q(`select 1 from documents where id = $1 and user_id = any($2::text[])`, [next.documentId, await shopUserIds(q, v)]);
    if (!ok[0]) throw new AcctError("That certificate document is not on this shop.");
  }
  if (next.rateIds.length) {
    const ok = await q<{ n: number }>(`select count(*)::int as n from acct_tax_rates where shop_id = $1 and id = any($2::int[])`, [v.shopId, next.rateIds]);
    if (ok[0].n !== new Set(next.rateIds).size) throw new AcctError("Tax rate not found.");
  }
  await q(
    `update acct_customers set tax_exempt = $3, exempt_cert_no = $4, exempt_expires = $5, exempt_document_id = $6, tax_rate_ids = $7 where id = $1 and shop_id = $2`,
    [customerId, v.shopId, next.taxExempt, next.certNo, next.expires, next.documentId, next.rateIds],
  );
  return next;
}

/** Is the customer exempt on this date? An expired certificate means tax applies. */
export function exemptOn(e: Pick<Exemption, "taxExempt" | "certNo" | "expires">, date: string): { exempt: boolean; reason: "certificate" | "expired" | "none" } {
  if (!e.taxExempt) return { exempt: false, reason: "none" };
  if (e.expires && e.expires < date) return { exempt: false, reason: "expired" };
  return { exempt: true, reason: "certificate" };
}

/**
 * Tax lines for an invoice. Each rate taxes its base: the whole amount, the materials part, or the
 * labor part (amount less materials). Without a materials split, materials-only rates tax nothing
 * and labor-only rates tax the whole amount.
 */
export function computeTax(amountCents: number, materialsCents: number | null, rates: Pick<TaxRate, "id" | "jurisdiction" | "ratePct" | "appliesTo">[]): InvoiceTaxLine[] {
  if (materialsCents !== null && (materialsCents < 0 || materialsCents > amountCents)) throw new AcctError("Materials can't be more than the invoice.");
  const mat = materialsCents ?? 0;
  return rates
    .map((r) => {
      const baseCents = r.appliesTo === "materials" ? mat : r.appliesTo === "labor" ? amountCents - mat : amountCents;
      return { rateId: r.id, jurisdiction: r.jurisdiction, ratePct: r.ratePct, baseCents, taxCents: Math.round((baseCents * r.ratePct) / 100) };
    })
    .filter((t) => t.taxCents > 0);
}

export type TaxedInvoiceInput = InvoiceInput & { rateIds?: number[] };

/**
 * Create an invoice with sales tax when the shop collects it: explicit rates, else the customer's,
 * else the shop defaults. An exempt customer with a current certificate pays none; the certificate
 * number is kept on the invoice.
 */
export async function createTaxedInvoice(q: Query, v: AcctViewer, input: TaxedInvoiceInput): Promise<number> {
  needEdit(v);
  const settings = await getTaxSettings(q, v);
  if (!settings.collectOnInvoices) return createInvoice(q, v, { ...input, taxLines: [] });
  let customerId = input.customerId ?? 0;
  if (!customerId) customerId = await customerIdFor(q, v, input.customerName ?? "");
  const cust = await getCustomerTax(q, v, customerId);
  const date = cleanDate(input.invoiceDate, new Date().toISOString().slice(0, 10));
  const ex = exemptOn(cust, date);
  if (ex.exempt) return createInvoice(q, v, { ...input, customerId, taxLines: [], exemptCert: cust.certNo });
  const all = (await listTaxRates(q, v)).filter((r) => r.active);
  const ids = input.rateIds?.length ? input.rateIds : cust.rateIds;
  const rates = ids.length ? all.filter((r) => ids.includes(r.id)) : all.filter((r) => r.isDefault);
  if (ids.length && rates.length !== new Set(ids).size) throw new AcctError("Tax rate not found.");
  const amount = toCents(input.amount);
  const materials = input.materialsBase === undefined || input.materialsBase === "" ? null : toCents(input.materialsBase);
  if (materials === null && rates.some((r) => r.appliesTo !== "all")) {
    throw new AcctError("Enter the materials part of the invoice; a rate here taxes materials or labor only.");
  }
  return createInvoice(q, v, { ...input, customerId, taxLines: computeTax(amount, materials, rates) });
}

/** Tax paid on a purchase (part of the bill's cost); tracked for reporting. */
export async function setBillTax(q: Query, v: AcctViewer, billId: number, tax: number | string, rateId: number | null): Promise<void> {
  needEdit(v);
  const cents = toCents(tax);
  const b = (await q<{ amount: string }>(`select amount::text from acct_bills where id = $1 and shop_id = $2`, [billId, v.shopId]))[0];
  if (!b) throw new AcctError("Bill not found.");
  if (cents < 0 || cents > toCents(b.amount)) throw new AcctError("Tax can't be more than the bill.");
  if (rateId) {
    const ok = await q(`select 1 from acct_tax_rates where id = $1 and shop_id = $2`, [rateId, v.shopId]);
    if (!ok[0]) throw new AcctError("Tax rate not found.");
  }
  await q(`update acct_bills set tax = $3, tax_rate_id = $4 where id = $1 and shop_id = $2`, [billId, v.shopId, fromCents(cents), rateId]);
}

export type TaxReportLine = { jurisdiction: string; ratePct: number; taxableCents: number; taxCents: number; collectedCents: number };
export type TaxReport = { from: string; to: string; lines: TaxReportLine[]; billedCents: number; collectedCents: number; exemptSalesCents: number; paidOnPurchasesCents: number };

/**
 * Tax by jurisdiction for a period: billed (invoice date) and collected (customer payments in the
 * period, the tax share of each payment). Exempt sales and tax paid on purchases are shown too.
 */
export async function taxReport(q: Query, v: AcctViewer, opts: { from: string; to: string }): Promise<TaxReport> {
  const from = cleanDate(opts.from);
  const to = cleanDate(opts.to);
  if (from > to) throw new AcctError("The start date is after the end date.");
  const billed = await q<{ jurisdiction: string; rate: string; base: string; tax: string }>(
    `select t.jurisdiction, t.rate::text, sum(t.base)::text as base, sum(t.tax)::text as tax
     from acct_invoice_tax t join acct_invoices i on i.id = t.invoice_id
     where t.shop_id = $1 and i.status <> 'void' and i.invoice_date between $2 and $3
     group by t.jurisdiction, t.rate`, [v.shopId, from, to]);
  const collected = await q<{ jurisdiction: string; rate: string; amt: string }>(
    `select t.jurisdiction, t.rate::text, sum(p.amount * t.tax / nullif(i.amount, 0))::text as amt
     from acct_invoice_payments p join acct_invoices i on i.id = p.invoice_id join acct_invoice_tax t on t.invoice_id = i.id
     where p.shop_id = $1 and p.received_on between $2 and $3
     group by t.jurisdiction, t.rate`, [v.shopId, from, to]);
  const key = (j: string, r: string) => `${j}|${Number(r)}`;
  const m = new Map<string, TaxReportLine>();
  for (const b of billed) m.set(key(b.jurisdiction, b.rate), { jurisdiction: b.jurisdiction, ratePct: Number(b.rate), taxableCents: toCents(b.base), taxCents: toCents(b.tax), collectedCents: 0 });
  for (const c of collected) {
    const k = key(c.jurisdiction, c.rate);
    const line = m.get(k) ?? { jurisdiction: c.jurisdiction, ratePct: Number(c.rate), taxableCents: 0, taxCents: 0, collectedCents: 0 };
    line.collectedCents += Math.round(Number(c.amt) * 100);
    m.set(k, line);
  }
  const lines = [...m.values()].sort((a, b) => a.jurisdiction.localeCompare(b.jurisdiction) || a.ratePct - b.ratePct);
  const exempt = (await q<{ s: string }>(
    `select coalesce(sum(amount), 0)::text as s from acct_invoices where shop_id = $1 and status <> 'void' and tax_exempt_cert <> '' and invoice_date between $2 and $3`,
    [v.shopId, from, to]))[0];
  const paid = (await q<{ s: string }>(
    `select coalesce(sum(tax), 0)::text as s from acct_bills where shop_id = $1 and status <> 'void' and bill_date between $2 and $3`, [v.shopId, from, to]))[0];
  return {
    from, to, lines,
    billedCents: lines.reduce((a, l) => a + l.taxCents, 0),
    collectedCents: lines.reduce((a, l) => a + l.collectedCents, 0),
    exemptSalesCents: toCents(exempt?.s ?? 0),
    paidOnPurchasesCents: toCents(paid?.s ?? 0),
  };
}
