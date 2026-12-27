import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { shopAccessFor, shopIdFor } from "@/lib/access";
import { authMiddleware } from "@/lib/auth/middleware";
import { noteChange } from "@/lib/changelog";
import { shopScopedQuery } from "@/lib/shop-scope";
import type { Query } from "@/lib/approvals-settings";
import { ApprovalError } from "@/lib/approvals-core";
import { approverWithLabel } from "@/lib/approval-actor";
import { canPurchase, type Actor } from "@/lib/job-materials-core";
import {
  addQuote,
  claimOrder,
  closeOrder,
  fulfillmentReady,
  listFulfillment,
  pickQuote,
  placeOrder,
  readDocument,
  receiveLines,
  storeDocument,
  type FulfillmentOrder,
} from "@/lib/purchasing-core";

/**
 * Purchasing screen. Signed in, shop scoped. Purchasing fulfills approved orders.
 * Approve and reject stay on Approvals, not here.
 */

const Id = z.number().int().positive();
const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

async function ctx(userId: string): Promise<{ q: Query; a: Actor; ready: boolean }> {
  const [me, shopId] = await Promise.all([shopAccessFor(userId), shopIdFor(userId)]);
  // Shortage links (0257) are forced to the shop. Each statement carries crok.shop_id.
  const q: Query = shopScopedQuery(shopId, userId);
  const a: Actor = await approverWithLabel(q, userId, shopId, me);
  return { q, a, ready: await fulfillmentReady(q) };
}

function friendly(err: unknown): never {
  if (err instanceof ApprovalError) throw new Error(err.message);
  throw err;
}

export const getPurchaseOrders = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ tab: z.enum(["open", "closed"]).default("open") }).parse(input ?? {}))
  .handler(async ({ context, data }): Promise<{ ready: boolean; canWork: boolean; orders: FulfillmentOrder[] }> => {
    const { q, a, ready } = await ctx(context.userId);
    if (!ready) return { ready, canWork: canPurchase(a), orders: [] };
    return { ready, canWork: canPurchase(a), orders: await listFulfillment(q, a, data.tab) };
  });

export const claimPurchaseOrder = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ id: Id }).parse(input))
  .handler(async ({ context, data }) => {
    const { q, a, ready } = await ctx(context.userId);
    if (!ready) throw new Error("Purchasing is not set up on this deployment yet.");
    await claimOrder(q, a, data.id).catch(friendly);
    await noteChange(context.userId, "purchasing", `{who} took purchase order #${data.id}.`);
    return { ok: true as const };
  });

export const addPurchaseQuote = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({
      id: Id,
      vendor: z.string().max(200),
      amount: z.number().min(0).max(1e12),
      note: z.string().max(500).optional(),
      expectedOn: Day.optional(),
    }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const { q, a, ready } = await ctx(context.userId);
    if (!ready) throw new Error("Purchasing is not set up on this deployment yet.");
    const quoteId = await addQuote(q, a, data.id, data).catch(friendly);
    await noteChange(context.userId, "purchasing", `{who} recorded a ${data.vendor} quote on purchase order #${data.id}.`);
    return { id: quoteId };
  });

export const pickPurchaseQuote = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ id: Id, quoteId: Id }).parse(input))
  .handler(async ({ context, data }) => {
    const { q, a, ready } = await ctx(context.userId);
    if (!ready) throw new Error("Purchasing is not set up on this deployment yet.");
    await pickQuote(q, a, data.id, data.quoteId).catch(friendly);
    await noteChange(context.userId, "purchasing", `{who} picked a vendor quote on purchase order #${data.id}.`);
    return { ok: true as const };
  });

export const placePurchaseOrder = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({
      id: Id,
      orderRef: z.string().max(80),
      expectedOn: Day.optional(),
      cost: z.number().min(0).max(1e12).optional(),
    }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const { q, a, ready } = await ctx(context.userId);
    if (!ready) throw new Error("Purchasing is not set up on this deployment yet.");
    await placeOrder(q, a, data.id, data).catch(friendly);
    await noteChange(context.userId, "purchasing", `{who} placed purchase order #${data.id} (${data.orderRef}).`);
    return { ok: true as const };
  });

export const receivePurchase = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({
      id: Id,
      note: z.string().max(500).optional(),
      lines: z.array(z.object({ materialId: Id, qty: z.number().positive() })).min(1).max(200),
    }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const { q, a, ready } = await ctx(context.userId);
    if (!ready) throw new Error("Purchasing is not set up on this deployment yet.");
    const status = await receiveLines(q, a, data.id, data.lines, data.note ?? "").catch(friendly);
    await noteChange(context.userId, "purchasing", `{who} received goods on purchase order #${data.id} (${status}).`);
    return { status };
  });

export const storePurchaseDocument = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({
      id: Id,
      filename: z.string().max(300),
      note: z.string().max(500).optional(),
      contentBase64: z.string().max(2_200_000).optional(),
    }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const { q, a, ready } = await ctx(context.userId);
    if (!ready) throw new Error("Purchasing is not set up on this deployment yet.");
    const content = data.contentBase64 ? Buffer.from(data.contentBase64, "base64") : null;
    const docId = await storeDocument(q, a, data.id, { filename: data.filename, note: data.note, content }).catch(friendly);
    await noteChange(context.userId, "purchasing", `{who} stored ${data.filename} on purchase order #${data.id}.`);
    return { id: docId };
  });

export const closePurchaseOrder = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ id: Id }).parse(input))
  .handler(async ({ context, data }) => {
    const { q, a, ready } = await ctx(context.userId);
    if (!ready) throw new Error("Purchasing is not set up on this deployment yet.");
    await closeOrder(q, a, data.id).catch(friendly);
    await noteChange(context.userId, "purchasing", `{who} closed purchase order #${data.id}.`);
    return { ok: true as const };
  });

export const getPurchaseDocument = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ id: Id }).parse(input))
  .handler(async ({ context, data }): Promise<{ filename: string; contentBase64: string }> => {
    const { q, a, ready } = await ctx(context.userId);
    if (!ready) throw new Error("Purchasing is not set up on this deployment yet.");
    const doc = await readDocument(q, a, data.id).catch(friendly);
    return { filename: doc.filename, contentBase64: doc.content ? Buffer.from(doc.content).toString("base64") : "" };
  });
