/**
 * Signed-in Shipping desk. The module gate runs before a row is returned.
 * A closed module, or a level that cannot do the action, is not_found.
 * Writes check the level again inside the shop transaction.
 */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { shopAccessFor, shopIdFor } from "@/lib/access";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql } from "@/lib/db";
import { isModuleNotFound, MODULE_NOT_FOUND, type ModuleNotFound } from "@/lib/module-gate";
import { withShopScope } from "@/lib/shop-scope";
import { inShopTransaction } from "@/lib/shop-tx";
import type { Query } from "@/lib/approvals-settings";
import { MANUFACTURING_AREAS, manufacturingLevel, type ManufacturingAccess, type ManufacturingActor } from "./roles.ts";
import { POD_B64_MAX } from "./shipping-core.ts";
import {
  addShipmentLine,
  addShipmentPackage,
  addShipmentPod,
  addShipmentTracking,
  cancelShipment,
  createShipment,
  deleteShipments,
  deliverShipment,
  importShipments,
  listShipmentNotices,
  listShipmentPod,
  packShipment,
  readShipmentPrint,
  openShipping,
  readShippingDesk,
  removeShipmentLine,
  saveShipmentDraft,
  shipShipment,
  ShippingDenied,
} from "./shipping.ts";

const lineZ = z.object({
  description: z.string().max(300),
  qty: z.number().positive(),
  unit: z.string().max(20),
  partNumber: z.string().max(80).optional(),
  stockItemId: z.number().int().positive().nullable().optional(),
  binId: z.number().int().positive().nullable().optional(),
  workOrderId: z.number().int().positive().nullable().optional(),
});

const draftZ = z.object({
  source: z.enum(["wo", "job", "adhoc"]),
  workOrderId: z.number().int().positive().nullable(),
  jobId: z.number().int().positive().nullable(),
  workOrderIds: z.array(z.number().int().positive()).max(40),
  carrier: z.string().max(80),
  service: z.string().max(80),
  shipToKind: z.enum(["job_site", "customer", "free"]),
  shipToName: z.string().max(120),
  shipToLine1: z.string().max(160),
  shipToLine2: z.string().max(160),
  shipToCity: z.string().max(80),
  shipToRegion: z.string().max(40),
  shipToPostal: z.string().max(20),
  note: z.string().max(500),
  lines: z.array(lineZ).max(40),
});

async function actorFor(userId: string): Promise<{ actor: ManufacturingActor; shopId: string }> {
  const [me, shopId] = await Promise.all([shopAccessFor(userId), shopIdFor(userId)]);
  const rows = await withShopScope(shopId, userId, (tx) =>
    tx.query<{ defaults: string }>(
      `select defaults from shop_roles where shop_id = $1 and slug = $2 limit 1`,
      [shopId, me.role],
    ),
  );
  const access: Record<string, string | undefined> = { ...me.access };
  for (const area of MANUFACTURING_AREAS) {
    if (access[area] == null) {
      const fromRole = manufacturingLevel(rows[0]?.defaults, area);
      if (fromRole) access[area] = fromRole;
    }
  }
  return {
    shopId,
    actor: { userId, role: me.role, isOwner: me.isOwner, isDeveloper: me.isDeveloper, access },
  };
}

async function gate(userId: string, need: ManufacturingAccess) {
  const { actor, shopId } = await actorFor(userId);
  const sql = await getSql();
  const level = await openShipping(sql, actor, need);
  if (isModuleNotFound(level)) return { closed: true as const, actor, shopId };
  return { closed: false as const, actor, shopId, level };
}

function queryOf(q: Query): Query {
  return (text, params) => q(text, params);
}

async function run<T>(work: () => Promise<T>): Promise<T | ModuleNotFound> {
  try {
    return await work();
  } catch (err) {
    if (err instanceof ShippingDenied) return MODULE_NOT_FOUND;
    throw err;
  }
}

function step(userId: string, grantId?: string) {
  return { userId, grantId: grantId ?? "", env: process.env };
}

export const readShippingDeskFile = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const opened = await gate(context.userId, "view");
    if (opened.closed) return MODULE_NOT_FOUND;
    return inShopTransaction((q) => readShippingDesk(queryOf(q), opened.actor, opened.shopId), { shopId: opened.shopId, userId: context.userId });
  });

export const createShipmentFile = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => draftZ.parse(input))
  .handler(async ({ context, data }) => {
    const opened = await gate(context.userId, "edit");
    if (opened.closed) return MODULE_NOT_FOUND;
    return run(() => inShopTransaction((q) => createShipment(queryOf(q), opened.actor, opened.shopId, data), { shopId: opened.shopId, userId: context.userId }));
  });

export const saveShipmentDraftFile = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => draftZ.omit({ source: true, workOrderId: true, jobId: true, workOrderIds: true, lines: true }).extend({ id: z.number().int().positive() }).parse(input))
  .handler(async ({ context, data }) => {
    const opened = await gate(context.userId, "edit");
    if (opened.closed) return MODULE_NOT_FOUND;
    return run(() => inShopTransaction((q) => saveShipmentDraft(queryOf(q), opened.actor, opened.shopId, data), { shopId: opened.shopId, userId: context.userId }));
  });

export const addShipmentLineFile = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ shipmentId: z.number().int().positive(), line: lineZ }).parse(input))
  .handler(async ({ context, data }) => {
    const opened = await gate(context.userId, "edit");
    if (opened.closed) return MODULE_NOT_FOUND;
    return run(() => inShopTransaction((q) => addShipmentLine(queryOf(q), opened.actor, opened.shopId, data.shipmentId, data.line), { shopId: opened.shopId, userId: context.userId }));
  });

export const removeShipmentLineFile = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ lineId: z.number().int().positive() }).parse(input))
  .handler(async ({ context, data }) => {
    const opened = await gate(context.userId, "edit");
    if (opened.closed) return MODULE_NOT_FOUND;
    return run(() => inShopTransaction((q) => removeShipmentLine(queryOf(q), opened.actor, opened.shopId, data.lineId), { shopId: opened.shopId, userId: context.userId }));
  });

export const addShipmentPackageFile = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({
    shipmentId: z.number().int().positive(),
    label: z.string().max(40),
    weight: z.number().min(0),
    weightUnit: z.enum(["lb", "kg"]),
    length: z.number().min(0),
    width: z.number().min(0),
    height: z.number().min(0),
    dimUnit: z.enum(["in", "cm"]),
  }).parse(input))
  .handler(async ({ context, data }) => {
    const opened = await gate(context.userId, "edit");
    if (opened.closed) return MODULE_NOT_FOUND;
    return run(() => inShopTransaction((q) => addShipmentPackage(queryOf(q), opened.actor, opened.shopId, data), { shopId: opened.shopId, userId: context.userId }));
  });

export const addShipmentTrackingFile = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ shipmentId: z.number().int().positive(), trackingNumber: z.string().max(80) }).parse(input))
  .handler(async ({ context, data }) => {
    const opened = await gate(context.userId, "edit");
    if (opened.closed) return MODULE_NOT_FOUND;
    return run(() => inShopTransaction((q) => addShipmentTracking(queryOf(q), opened.actor, opened.shopId, data.shipmentId, data.trackingNumber), { shopId: opened.shopId, userId: context.userId }));
  });

export const packShipmentFile = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ id: z.number().int().positive() }).parse(input))
  .handler(async ({ context, data }) => {
    const opened = await gate(context.userId, "edit");
    if (opened.closed) return MODULE_NOT_FOUND;
    return run(() => inShopTransaction((q) => packShipment(queryOf(q), opened.actor, opened.shopId, data.id), { shopId: opened.shopId, userId: context.userId }));
  });

export const shipShipmentFile = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({
    id: z.number().int().positive(),
    override: z.boolean().optional(),
    grantId: z.string().max(80).optional(),
  }).parse(input))
  .handler(async ({ context, data }) => {
    const opened = await gate(context.userId, "admin");
    if (opened.closed) return MODULE_NOT_FOUND;
    return run(() => inShopTransaction(
      (q) => shipShipment(queryOf(q), opened.actor, opened.shopId, data.id, data.override === true, step(context.userId, data.grantId)),
      { shopId: opened.shopId, userId: context.userId },
    ));
  });

export const deliverShipmentFile = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ id: z.number().int().positive() }).parse(input))
  .handler(async ({ context, data }) => {
    const opened = await gate(context.userId, "admin");
    if (opened.closed) return MODULE_NOT_FOUND;
    return run(() => inShopTransaction((q) => deliverShipment(queryOf(q), opened.actor, opened.shopId, data.id), { shopId: opened.shopId, userId: context.userId }));
  });

export const cancelShipmentFile = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ id: z.number().int().positive() }).parse(input))
  .handler(async ({ context, data }) => {
    const opened = await gate(context.userId, "admin");
    if (opened.closed) return MODULE_NOT_FOUND;
    return run(() => inShopTransaction((q) => cancelShipment(queryOf(q), opened.actor, opened.shopId, data.id), { shopId: opened.shopId, userId: context.userId }));
  });

export const deleteShipmentsFile = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({
    ids: z.array(z.number().int().positive()).min(1).max(200),
    bulk: z.boolean(),
    grantId: z.string().max(80).optional(),
  }).parse(input))
  .handler(async ({ context, data }) => {
    const opened = await gate(context.userId, data.bulk || data.ids.length > 1 ? "admin" : "edit");
    if (opened.closed) return MODULE_NOT_FOUND;
    return run(() => inShopTransaction(
      (q) => deleteShipments(queryOf(q), opened.actor, opened.shopId, data.ids, data.bulk, step(context.userId, data.grantId)),
      { shopId: opened.shopId, userId: context.userId },
    ));
  });

export const importShipmentsFile = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({
    filename: z.string().max(180),
    bytes: z.string().min(1).max(400_000),
    grantId: z.string().max(80).optional(),
  }).parse(input))
  .handler(async ({ context, data }) => {
    const opened = await gate(context.userId, "admin");
    if (opened.closed) return MODULE_NOT_FOUND;
    const bytes = Buffer.from(data.bytes, "base64");
    return run(() => inShopTransaction(
      (q) => importShipments(queryOf(q), opened.actor, opened.shopId, data.filename, bytes, step(context.userId, data.grantId)),
      { shopId: opened.shopId, userId: context.userId },
    ));
  });

export const addShipmentPodFile = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({
    shipmentId: z.number().int().positive(),
    filename: z.string().min(1).max(180),
    bytes: z.string().min(1).max(POD_B64_MAX),
  }).parse(input))
  .handler(async ({ context, data }) => {
    const opened = await gate(context.userId, "edit");
    if (opened.closed) return MODULE_NOT_FOUND;
    const bytes = Buffer.from(data.bytes, "base64");
    return run(() => inShopTransaction(
      (q) => addShipmentPod(queryOf(q), opened.actor, opened.shopId, data.shipmentId, data.filename, bytes),
      { shopId: opened.shopId, userId: context.userId },
    ));
  });

export const listShipmentPodFile = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ shipmentId: z.number().int().positive() }).parse(input))
  .handler(async ({ context, data }) => {
    const opened = await gate(context.userId, "view");
    if (opened.closed) return MODULE_NOT_FOUND;
    return inShopTransaction((q) => listShipmentPod(queryOf(q), opened.actor, opened.shopId, data.shipmentId), { shopId: opened.shopId, userId: context.userId });
  });

export const readShipmentPrintFile = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ id: z.number().int().positive(), kind: z.enum(["pack", "bol"]) }).parse(input))
  .handler(async ({ context, data }) => {
    const opened = await gate(context.userId, "view");
    if (opened.closed) return MODULE_NOT_FOUND;
    return inShopTransaction((q) => readShipmentPrint(queryOf(q), opened.actor, opened.shopId, data.id, data.kind), { shopId: opened.shopId, userId: context.userId });
  });

export const listShipmentNoticesFile = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const opened = await gate(context.userId, "view");
    if (opened.closed) return MODULE_NOT_FOUND;
    return inShopTransaction((q) => listShipmentNotices(queryOf(q), opened.actor, opened.shopId), { shopId: opened.shopId, userId: context.userId });
  });
