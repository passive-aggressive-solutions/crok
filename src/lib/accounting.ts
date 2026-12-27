import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql } from "@/lib/db";
import { shopAccessFor, shopIdFor } from "@/lib/access";
import { screenByNo } from "@/lib/screens";
import ACCT_SCHEMA_SQL from "../../migrations/0036_accounting.sql?raw";
import ACCT_SETTINGS_SQL from "../../migrations/0037_accounting_settings.sql?raw";
import ACCT_PROGRESS_SQL from "../../migrations/0039_accounting_progress.sql?raw";
import ACCT_TAX_SQL from "../../migrations/0040_accounting_tax.sql?raw";
import ACCT_IMPORT_SQL from "../../migrations/0042_accounting_import.sql?raw";
import { createTaxedInvoice } from "@/lib/accounting-tax-core";

/** Accounting migrations the server may run on demand, each with a table that proves it ran. */
const ACCT_SCHEMAS: [marker: string, sql: string][] = [
  ["acct_invoice_payments", ACCT_SCHEMA_SQL],
  ["acct_labor_rates", ACCT_SETTINGS_SQL],
  ["acct_progress_lines", ACCT_PROGRESS_SQL],
  ["acct_invoice_tax", ACCT_TAX_SQL],
  ["acct_import_rows", ACCT_IMPORT_SQL],
];
import {
  AcctError,
  acctRights,
  billFromDocument,
  createBill,
  customersFromJobs,
  jobCostLines,
  jobSummaries,
  listBills,
  listJobCostCodes,
  listCustomers,
  listInvoices,
  listJournal,
  listVendors,
  overheadLines,
  overview,
  payBill,
  postAccountItem,
  postExpenseItem,
  receivePayment,
  releaseRetainage,
  reverseSource,
  saveVendor,
  setReceiptCostCode,
  syncReceipts,
  trialBalance,
  splitSql,
  schemaRunAllowed,
  TABLES_NOT_READY,
  type AcctViewer,
  type Query,
} from "@/lib/accounting-core";

/**
 * Accounting server functions. Every call is signed in (authMiddleware) and resolves the caller's
 * shop and books rights on the server (viewerFor / editorFor) before accounting-core runs; core
 * filters every statement by shop_id. While S-1000 is stage "new", only the owner and developers
 * get in.
 */

export const ACCOUNT_SCREEN = 1000;

const g = globalThis as typeof globalThis & { __acctSchema__?: Promise<void>; __acctReady__?: boolean };

/**
 * The accounting tables: true when present. Missing tables are not created here
 * (schemaRunAllowed is always false). Run `crok migrate`. Account shows "tables not ready".
 */
async function ensureSchema(sql: Awaited<ReturnType<typeof getSql>>): Promise<boolean> {
  const missing = async () => {
    const out: string[] = [];
    for (const [marker, text] of ACCT_SCHEMAS) {
      const t = (await sql.query<{ t: string | null }>(`select to_regclass($1)::text as t`, [marker]))[0]?.t;
      if (!t) out.push(text);
    }
    return out;
  };
  if (g.__acctReady__) return true;
  let todo = await missing();
  if (!todo.length) return (g.__acctReady__ = true);
  if (!schemaRunAllowed(process.env)) return false;
  g.__acctSchema__ ??= (async () => {
    for (const text of todo) for (const stmt of splitSql(text)) await sql.query(stmt);
  })().catch((err) => {
    g.__acctSchema__ = undefined;
    throw err;
  });
  await g.__acctSchema__;
  g.__acctSchema__ = undefined;
  todo = await missing();
  return (g.__acctReady__ = todo.length === 0);
}

export async function viewerFor(userId: string): Promise<{ v: AcctViewer; q: Query }> {
  const [me, shopId, sql] = await Promise.all([shopAccessFor(userId), shopIdFor(userId), getSql()]);
  const rights = acctRights({
    level: me.access.account ?? "none",
    role: me.role,
    isOwner: me.isOwner,
    isDeveloper: me.isDeveloper,
    stageNew: screenByNo(ACCOUNT_SCREEN)?.stage === "new",
  });
  if (!rights.canView) throw new Error("Accounting is not turned on for your account.");
  if (!(await ensureSchema(sql))) throw new Error(TABLES_NOT_READY);
  const q: Query = (text, params) => sql.query(text, params);
  return { v: { userId, shopId, canEdit: rights.canEdit }, q };
}

export async function editorFor(userId: string) {
  const out = await viewerFor(userId);
  if (!out.v.canEdit) throw new Error("You can view the books but not change them.");
  return out;
}

export function friendly(err: unknown): never {
  if (err instanceof AcctError) throw new Error(err.message);
  throw err;
}

/**
 * Post an accepted receipt to the ledger right after Expense accepts it. Accepting a receipt is
 * already authorized by Expense, so this posts as the shop (not gated on the books grant). Never
 * throws: a receipt that fails to post shows up as "unposted" on Account and can be synced later.
 */
export async function postReceiptToLedger(userId: string, item: { expenseId?: number; accountItemId?: number }): Promise<void> {
  try {
    const [shopId, sql] = await Promise.all([shopIdFor(userId), getSql()]);
    if (!(await ensureSchema(sql))) return;
    const q: Query = (text, params) => sql.query(text, params);
    const v: AcctViewer = { userId, shopId, canEdit: true };
    if (item.expenseId) await postExpenseItem(q, v, item.expenseId);
    if (item.accountItemId) await postAccountItem(q, v, item.accountItemId);
  } catch (err) {
    console.warn("[accounting] receipt did not post", item, err instanceof Error ? err.message : err);
  }
}

/**
 * Reverse posted source documents (receipts "x:<id>"/"a:<id>", labor "t:<segment id>") when an
 * approved item is reopened or a posted item is rejected. Posts as the shop like
 * postReceiptToLedger; the caller has already checked the reopen right. Returns how many reversed.
 */
export async function reverseLedger(userId: string, sources: { type: "receipt" | "labor"; id: string }[], why: string): Promise<number> {
  if (!sources.length) return 0;
  const [shopId, sql] = await Promise.all([shopIdFor(userId), getSql()]);
  if (!(await ensureSchema(sql))) return 0;
  const q: Query = (text, params) => sql.query(text, params);
  const v: AcctViewer = { userId, shopId, canEdit: true };
  let n = 0;
  for (const s of sources) if (await reverseSource(q, v, s.type, s.id, why)) n++;
  return n;
}

const Id = z.number().int().positive();
const Money = z.union([z.number(), z.string().max(20)]);
const DateStr = z.string().max(10).optional();

export const getBooksRights = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    try {
      const { v } = await viewerFor(context.userId);
      return { canEdit: v.canEdit, ready: true };
    } catch (err) {
      if (err instanceof Error && err.message === TABLES_NOT_READY) return { canEdit: false, ready: false };
      throw err;
    }
  });

export const getOverview = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const { v, q } = await viewerFor(context.userId);
    return overview(q, v).catch(friendly);
  });

export const getChart = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const { v, q } = await viewerFor(context.userId);
    return trialBalance(q, v).catch(friendly);
  });

export const getJournal = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const { v, q } = await viewerFor(context.userId);
    return listJournal(q, v, 200).catch(friendly);
  });

export const getJobCosts = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const { v, q } = await viewerFor(context.userId);
    return jobSummaries(q, v).catch(friendly);
  });

export const getJobCostDetail = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ projectId: Id }).parse(input))
  .handler(async ({ context, data }) => {
    const { v, q } = await viewerFor(context.userId);
    const [lines, codes] = await Promise.all([jobCostLines(q, v, data.projectId), listJobCostCodes(q, v, data.projectId)]).catch(friendly);
    return { lines, codes };
  });

export const getOverhead = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const { v, q } = await viewerFor(context.userId);
    return overheadLines(q, v).catch(friendly);
  });

export const getPayables = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const { v, q } = await viewerFor(context.userId);
    const [bills, vendors] = await Promise.all([listBills(q, v), listVendors(q, v)]).catch(friendly);
    return { bills, vendors };
  });

export const getReceivables = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const { v, q } = await viewerFor(context.userId);
    const [invoices, customers] = await Promise.all([listInvoices(q, v), listCustomers(q, v)]).catch(friendly);
    return { invoices, customers };
  });

export const syncBookReceipts = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const { v, q } = await editorFor(context.userId);
    return syncReceipts(q, v).catch(friendly);
  });

export const setReceiptCode = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ expenseId: Id, costCodeId: Id.nullable() }).parse(input))
  .handler(async ({ context, data }) => {
    const { v, q } = await editorFor(context.userId);
    await setReceiptCostCode(q, v, data.expenseId, data.costCodeId).catch(friendly);
    return { ok: true as const };
  });

export const saveBookVendor = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({ id: Id.optional(), name: z.string().max(200), termsDays: z.number().int().min(0).max(365).optional(), is1099: z.boolean().optional(), email: z.string().max(200).optional(), phone: z.string().max(40).optional() }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const { v, q } = await editorFor(context.userId);
    return { id: await saveVendor(q, v, data).catch(friendly) };
  });

export const addBill = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({
      vendorId: Id.optional(), vendorName: z.string().max(200).optional(), billNo: z.string().max(60).optional(), billDate: z.string().max(10),
      dueDate: DateStr, projectId: Id.nullable().optional(), costCodeId: Id.nullable().optional(), category: z.string().max(40).optional(),
      accountCode: z.string().max(6).optional(), amount: Money, retainage: Money.optional(), memo: z.string().max(300).optional(),
      tax: Money.optional(), taxRateId: Id.nullable().optional(),
    }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const { v, q } = await editorFor(context.userId);
    return { id: await createBill(q, v, data).catch(friendly) };
  });

export const addBillFromScan = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ documentId: Id, category: z.string().max(40).optional(), costCodeId: Id.nullable().optional() }).parse(input))
  .handler(async ({ context, data }) => {
    const { v, q } = await editorFor(context.userId);
    return { id: await billFromDocument(q, v, data).catch(friendly) };
  });

export const addBillPayment = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({ billId: Id, amount: Money, paidOn: DateStr, bankCode: z.string().max(6).optional(), method: z.string().max(20).optional(), reference: z.string().max(60).optional() }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const { v, q } = await editorFor(context.userId);
    return { id: await payBill(q, v, data).catch(friendly) };
  });

export const makeCustomersFromJobs = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const { v, q } = await editorFor(context.userId);
    return { made: await customersFromJobs(q, v).catch(friendly) };
  });

export const addInvoice = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({
      customerId: Id.optional(), customerName: z.string().max(200).optional(), projectId: Id.nullable().optional(), invoiceNo: z.string().max(40).optional(),
      kind: z.enum(["standard", "progress"]).optional(), invoiceDate: z.string().max(10), dueDate: DateStr, amount: Money,
      retainagePct: z.union([z.number(), z.string().max(8)]).optional(), memo: z.string().max(300).optional(),
      materialsBase: Money.optional(), rateIds: z.array(Id).max(20).optional(),
    }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const { v, q } = await editorFor(context.userId);
    return { id: await createTaxedInvoice(q, v, data).catch(friendly) };
  });

export const addInvoicePayment = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({ invoiceId: Id, amount: Money, receivedOn: DateStr, bankCode: z.string().max(6).optional(), reference: z.string().max(60).optional() }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const { v, q } = await editorFor(context.userId);
    return { id: await receivePayment(q, v, data).catch(friendly) };
  });

export const releaseInvoiceRetainage = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ invoiceId: Id, on: DateStr }).parse(input))
  .handler(async ({ context, data }) => {
    const { v, q } = await editorFor(context.userId);
    return { journalId: await releaseRetainage(q, v, data.invoiceId, data.on).catch(friendly) };
  });

export const listBookJobs = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const { v, q } = await viewerFor(context.userId);
    const users = [v.shopId, v.userId];
    return q<{ id: number; number: string; name: string }>(
      `select p.id, p.number, p.name from projects p
       where (p.user_id = any($1::text[]) or p.user_id in (select user_id from employees where shop_id = $2 and user_id is not null))
         and p.status <> 'estimate'
       order by p.number desc limit 500`,
      [users, v.shopId],
    );
  });
