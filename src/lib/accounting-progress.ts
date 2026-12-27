import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { authMiddleware } from "@/lib/auth/middleware";
import { editorFor, friendly, viewerFor } from "@/lib/accounting";
import {
  addSovLine,
  buildSov,
  createProgressBilling,
  getSov,
  listPayApps,
  listTemplates,
  progressDocument,
  saveTemplate,
  setCustomerTemplate,
} from "@/lib/accounting-progress-core";

/**
 * Progress billing server functions. Each is signed in (authMiddleware) and checks books rights
 * on the server (viewerFor / editorFor) before the core runs.
 */

const Id = z.number().int().positive();
const Money = z.union([z.number(), z.string().max(20)]);
const DateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export const getProgress = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ projectId: Id }).parse(input))
  .handler(async ({ context, data }) => {
    const { v, q } = await viewerFor(context.userId);
    const [sov, apps] = await Promise.all([getSov(q, v, data.projectId), listPayApps(q, v, data.projectId)]).catch(friendly);
    return { sov, apps };
  });

export const buildJobSov = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ projectId: Id }).parse(input))
  .handler(async ({ context, data }) => {
    const { v, q } = await editorFor(context.userId);
    return { lines: await buildSov(q, v, data.projectId).catch(friendly) };
  });

export const addJobSovLine = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({ projectId: Id, description: z.string().max(200), amount: Money, source: z.enum(["manual", "change_order"]).optional() }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const { v, q } = await editorFor(context.userId);
    return { id: await addSovLine(q, v, data.projectId, data).catch(friendly) };
  });

export const addPayApp = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({
      projectId: Id,
      periodTo: DateStr,
      invoiceDate: DateStr.optional(),
      retainagePct: Money.optional(),
      materialsInWork: Money.optional(),
      lines: z.array(z.object({ sovId: Id, work: Money, stored: Money.optional() })).max(500),
    }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const { v, q } = await editorFor(context.userId);
    return { invoiceId: await createProgressBilling(q, v, data).catch(friendly) };
  });

export const getPayAppDoc = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ invoiceId: Id }).parse(input))
  .handler(async ({ context, data }) => {
    const { v, q } = await viewerFor(context.userId);
    return progressDocument(q, v, data.invoiceId).catch(friendly);
  });

export const getInvoiceTemplates = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const { v, q } = await viewerFor(context.userId);
    const templates = await listTemplates(q, v).catch(friendly);
    const customers = await q<{ id: number; name: string; template_id: number | null }>(
      `select id, name, template_id from acct_customers where shop_id = $1 and active order by name`,
      [v.shopId],
    );
    return { templates, customers: customers.map((c) => ({ id: c.id, name: c.name, templateId: c.template_id })) };
  });

export const saveInvoiceTemplate = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({
      id: Id.optional(),
      name: z.string().max(80),
      format: z.enum(["g702", "simple", "detailed"]),
      showRetainage: z.boolean().optional(),
      showPrevious: z.boolean().optional(),
      footer: z.string().max(1000).optional(),
      isDefault: z.boolean().optional(),
    }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const { v, q } = await editorFor(context.userId);
    return { id: await saveTemplate(q, v, data).catch(friendly) };
  });

export const setCustomerInvoiceTemplate = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ customerId: Id, templateId: Id.nullable() }).parse(input))
  .handler(async ({ context, data }) => {
    const { v, q } = await editorFor(context.userId);
    await setCustomerTemplate(q, v, data.customerId, data.templateId).catch(friendly);
    return { ok: true };
  });
