import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { authMiddleware } from "@/lib/auth/middleware";
import { editorFor, friendly, viewerFor } from "@/lib/accounting";
import {
  getTaxSettings,
  listTaxRates,
  saveCustomerTax,
  saveTaxRate,
  saveTaxSettings,
  setBillTax,
  taxReport,
} from "@/lib/accounting-tax-core";

/**
 * Sales tax server functions. Each is signed in (authMiddleware) and checks books rights on the
 * server (viewerFor / editorFor) before the core runs.
 */

const Id = z.number().int().positive();
const Money = z.union([z.number(), z.string().max(20)]);
const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export const getTaxSetup = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const { v, q } = await viewerFor(context.userId);
    const [settings, rates] = await Promise.all([getTaxSettings(q, v), listTaxRates(q, v)]).catch(friendly);
    const customers = await q<{ id: number; name: string; tax_exempt: boolean; exempt_cert_no: string; exempt_expires: string | null; exempt_document_id: number | null; tax_rate_ids: number[] }>(
      `select id, name, tax_exempt, exempt_cert_no, exempt_expires::text, exempt_document_id, tax_rate_ids from acct_customers where shop_id = $1 and active order by name`,
      [v.shopId],
    );
    return {
      settings,
      rates,
      customers: customers.map((c) => ({
        id: c.id, name: c.name, taxExempt: c.tax_exempt, certNo: c.exempt_cert_no, expires: c.exempt_expires,
        documentId: c.exempt_document_id, rateIds: (c.tax_rate_ids ?? []).map(Number),
      })),
    };
  });

export const saveTaxSetup = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ collectOnInvoices: z.boolean().optional(), trackOnPurchases: z.boolean().optional() }).parse(input))
  .handler(async ({ context, data }) => {
    const { v, q } = await editorFor(context.userId);
    return saveTaxSettings(q, v, data).catch(friendly);
  });

export const saveSalesTaxRate = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({
      id: Id.optional(), name: z.string().max(80), jurisdiction: z.string().max(80).optional(), ratePct: Money,
      appliesTo: z.enum(["all", "materials", "labor"]).optional(), isDefault: z.boolean().optional(), active: z.boolean().optional(),
    }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const { v, q } = await editorFor(context.userId);
    return { id: await saveTaxRate(q, v, data).catch(friendly) };
  });

export const saveCustomerExemption = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({
      customerId: Id, taxExempt: z.boolean().optional(), certNo: z.string().max(80).optional(),
      expires: z.union([Day, z.literal("")]).nullable().optional(), documentId: Id.nullable().optional(), rateIds: z.array(Id).max(20).optional(),
    }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const { v, q } = await editorFor(context.userId);
    const { customerId, ...rest } = data;
    return saveCustomerTax(q, v, customerId, rest).catch(friendly);
  });

export const setPurchaseTax = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ billId: Id, tax: Money, rateId: Id.nullable() }).parse(input))
  .handler(async ({ context, data }) => {
    const { v, q } = await editorFor(context.userId);
    await setBillTax(q, v, data.billId, data.tax, data.rateId).catch(friendly);
    return { ok: true };
  });

export const getTaxReport = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ from: Day, to: Day }).parse(input))
  .handler(async ({ context, data }) => {
    const { v, q } = await viewerFor(context.userId);
    return taxReport(q, v, data).catch(friendly);
  });
