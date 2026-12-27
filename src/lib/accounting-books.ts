import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { authMiddleware } from "@/lib/auth/middleware";
import { editorFor, friendly, viewerFor } from "@/lib/accounting";
import {
  listOwed,
  listPaymentSources,
  payReimbursement,
  releaseBillRetainage,
  savePaymentSource,
  setReceiptSource,
} from "@/lib/accounting-core";
import {
  balanceSheet,
  fiscalYear,
  getSettings,
  listLaborPeople,
  profitAndLoss,
  saveLaborRate,
  saveSettings,
  setJobRetainage,
  setPartyRetainage,
  syncLabor,
} from "@/lib/accounting-books-core";

/**
 * Accounting phase 2 server functions: settings, payment sources, reimbursements, retainage
 * overrides, labor cost and reports. Each one is signed in (authMiddleware) and checks books
 * rights on the server (viewerFor / editorFor) before the core runs.
 */

const Id = z.number().int().positive();
const Money = z.union([z.number(), z.string().max(20)]);
const DateStr = z.string().max(10).optional();
const Pct = z.number().min(0).max(50).nullable();

export const getBookSettings = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const { v, q } = await viewerFor(context.userId);
    const [settings, sources, people] = await Promise.all([getSettings(q, v), listPaymentSources(q, v), listLaborPeople(q, v)]).catch(friendly);
    return { settings, sources, people };
  });

export const saveBookSettings = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({
      basis: z.enum(["accrual", "cash"]).optional(),
      fiscalYearStartMonth: z.number().int().min(1).max(12).optional(),
      retainageArPct: z.number().min(0).max(50).optional(),
      retainageApPct: z.number().min(0).max(50).optional(),
      laborBurdenPct: z.number().min(0).max(300).optional(),
      ownerTime: z.enum(["exclude", "rate"]).optional(),
      ownerRate: z.number().min(0).max(1000).optional(),
    }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const { v, q } = await editorFor(context.userId);
    return saveSettings(q, v, data).catch(friendly);
  });

export const savePaySource = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({
      id: Id.optional(), name: z.string().max(80), kind: z.enum(["card", "cash", "personal", "bank"]), accountCode: z.string().max(6),
      last4: z.string().max(4).optional(), isDefault: z.boolean().optional(), active: z.boolean().optional(),
    }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const { v, q } = await editorFor(context.userId);
    return { id: await savePaymentSource(q, v, data).catch(friendly) };
  });

export const setReceiptPaidWith = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({ expenseId: Id.optional(), accountItemId: Id.optional(), sourceId: Id, employeeId: Id.nullable().optional() })
      .refine((d) => Boolean(d.expenseId) !== Boolean(d.accountItemId), "Pick one receipt")
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    const { v, q } = await editorFor(context.userId);
    await setReceiptSource(q, v, data).catch(friendly);
    return { ok: true as const };
  });

export const getReimbursements = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const { v, q } = await viewerFor(context.userId);
    return listOwed(q, v).catch(friendly);
  });

export const payBackEmployee = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({ employeeId: Id, amount: Money, paidOn: DateStr, bankCode: z.string().max(6).optional(), reference: z.string().max(60).optional() }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const { v, q } = await editorFor(context.userId);
    return { id: await payReimbursement(q, v, data).catch(friendly) };
  });

export const releaseSubRetainage = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ billId: Id, on: DateStr }).parse(input))
  .handler(async ({ context, data }) => {
    const { v, q } = await editorFor(context.userId);
    return { journalId: await releaseBillRetainage(q, v, data.billId, data.on).catch(friendly) };
  });

export const saveJobRetainage = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ projectId: Id, ar: Pct, ap: Pct }).parse(input))
  .handler(async ({ context, data }) => {
    const { v, q } = await editorFor(context.userId);
    await setJobRetainage(q, v, data.projectId, data.ar, data.ap).catch(friendly);
    return { ok: true as const };
  });

export const savePartyRetainage = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ kind: z.enum(["customer", "vendor"]), id: Id, pct: Pct }).parse(input))
  .handler(async ({ context, data }) => {
    const { v, q } = await editorFor(context.userId);
    await setPartyRetainage(q, v, data.kind, data.id, data.pct).catch(friendly);
    return { ok: true as const };
  });

export const saveLaborWage = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({ userId: z.string().max(80), wage: Money, burdenPct: z.union([z.number(), z.string().max(8)]).nullable().optional(), effectiveFrom: DateStr }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const { v, q } = await editorFor(context.userId);
    await saveLaborRate(q, v, data).catch(friendly);
    return { ok: true as const };
  });

export const postLaborCost = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ from: DateStr, to: DateStr }).parse(input))
  .handler(async ({ context, data }) => {
    const { v, q } = await editorFor(context.userId);
    return syncLabor(q, v, data).catch(friendly);
  });

export const getReports = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({ from: DateStr, to: DateStr, basis: z.enum(["accrual", "cash"]).optional() }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const { v, q } = await viewerFor(context.userId);
    const settings = await getSettings(q, v);
    const today = new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" });
    const fy = fiscalYear(data.to || today, settings.fiscalYearStartMonth);
    const from = data.from || fy.from;
    const to = data.to || today;
    const basis = data.basis ?? settings.basis;
    const [pl, bs] = await Promise.all([profitAndLoss(q, v, { from, to, basis }), balanceSheet(q, v, { asOf: to, basis })]).catch(friendly);
    return { pl, bs, fiscalYear: fy, shopBasis: settings.basis };
  });
