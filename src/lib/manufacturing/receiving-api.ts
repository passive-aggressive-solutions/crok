/**
 * Signed-in Receiving desk. The module gate runs before a row is returned.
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
import { ReceivingDenied, openReceiving } from "./receiving.ts";
import {
  createReceipt,
  deleteLedger,
  importStock,
  inspectLine,
  moveStock,
  putAwayLine,
  readReceivingDesk,
  requestCycleCount,
  requestStockAdjust,
  returnLineToVendor,
  saveBin,
  saveLocation,
} from "./receiving.ts";

const lineZ = z.object({
  materialId: z.number().int().positive().nullable(),
  partNumber: z.string().max(80),
  description: z.string().max(300),
  unit: z.string().max(20),
  qty: z.number().positive(),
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
    actor: {
      userId,
      role: me.role,
      isOwner: me.isOwner,
      isDeveloper: me.isDeveloper,
      access,
    },
  };
}

async function gate(userId: string, need: ManufacturingAccess) {
  const { actor, shopId } = await actorFor(userId);
  const sql = await getSql();
  const level = await openReceiving(sql, actor, need);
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
    if (err instanceof ReceivingDenied) return MODULE_NOT_FOUND;
    throw err;
  }
}

export const readReceivingDeskFile = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const opened = await gate(context.userId, "view");
    if (opened.closed) return MODULE_NOT_FOUND;
    return inShopTransaction((q) => readReceivingDesk(queryOf(q), opened.actor, opened.shopId), { shopId: opened.shopId, userId: context.userId });
  });

export const createReceiptFile = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({
      kind: z.enum(["po", "blind", "customer", "return"]),
      requestId: z.number().int().positive().nullable(),
      party: z.string().max(120),
      note: z.string().max(500),
      lines: z.array(lineZ).min(1).max(40),
    }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const opened = await gate(context.userId, "edit");
    if (opened.closed) return MODULE_NOT_FOUND;
    return run(() => inShopTransaction((q) => createReceipt(queryOf(q), opened.actor, opened.shopId, data), { shopId: opened.shopId, userId: context.userId }));
  });

export const inspectReceiptLineFile = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({
      lineId: z.number().int().positive(),
      result: z.enum(["pass", "hold"]),
      note: z.string().max(500),
    }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const opened = await gate(context.userId, "admin");
    if (opened.closed) return MODULE_NOT_FOUND;
    return run(() => inShopTransaction((q) => inspectLine(queryOf(q), opened.actor, opened.shopId, data), { shopId: opened.shopId, userId: context.userId }));
  });

export const putAwayLineFile = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({
      lineId: z.number().int().positive(),
      locationId: z.number().int().positive(),
      binId: z.number().int().positive(),
    }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const opened = await gate(context.userId, "admin");
    if (opened.closed) return MODULE_NOT_FOUND;
    return run(() => inShopTransaction((q) => putAwayLine(queryOf(q), opened.actor, opened.shopId, data), { shopId: opened.shopId, userId: context.userId }));
  });

export const returnLineToVendorFile = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({ lineId: z.number().int().positive(), note: z.string().max(500) }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const opened = await gate(context.userId, "admin");
    if (opened.closed) return MODULE_NOT_FOUND;
    return run(() => inShopTransaction((q) => returnLineToVendor(queryOf(q), opened.actor, opened.shopId, data), { shopId: opened.shopId, userId: context.userId }));
  });

export const saveLocationFile = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({ code: z.string().min(1).max(40), name: z.string().min(1).max(120), notes: z.string().max(300) }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const opened = await gate(context.userId, "edit");
    if (opened.closed) return MODULE_NOT_FOUND;
    return run(() => inShopTransaction((q) => saveLocation(queryOf(q), opened.actor, opened.shopId, data), { shopId: opened.shopId, userId: context.userId }));
  });

export const saveBinFile = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({
      locationId: z.number().int().positive(),
      code: z.string().min(1).max(40),
      name: z.string().max(120),
    }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const opened = await gate(context.userId, "edit");
    if (opened.closed) return MODULE_NOT_FOUND;
    return run(() => inShopTransaction((q) => saveBin(queryOf(q), opened.actor, opened.shopId, data), { shopId: opened.shopId, userId: context.userId }));
  });

export const requestStockAdjustFile = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({
      stockItemId: z.number().int().positive(),
      locationId: z.number().int().positive(),
      binId: z.number().int().positive(),
      qty: z.number().refine((n) => n !== 0),
      note: z.string().max(500),
      reason: z.enum(["adjust", "cycle"]),
    }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const opened = await gate(context.userId, data.reason === "cycle" ? "admin" : "edit");
    if (opened.closed) return MODULE_NOT_FOUND;
    return run(() => inShopTransaction((q) => requestStockAdjust(queryOf(q), opened.actor, opened.shopId, data), { shopId: opened.shopId, userId: context.userId }));
  });

export const requestCycleCountFile = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({
      stockItemId: z.number().int().positive(),
      locationId: z.number().int().positive(),
      binId: z.number().int().positive(),
      counted: z.number().min(0),
      note: z.string().max(500),
    }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const opened = await gate(context.userId, "admin");
    if (opened.closed) return MODULE_NOT_FOUND;
    return run(() => inShopTransaction((q) => requestCycleCount(queryOf(q), opened.actor, opened.shopId, data), { shopId: opened.shopId, userId: context.userId }));
  });

export const moveStockFile = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({
      stockItemId: z.number().int().positive(),
      fromLocationId: z.number().int().positive(),
      fromBinId: z.number().int().positive(),
      toLocationId: z.number().int().positive(),
      toBinId: z.number().int().positive(),
      qty: z.number().positive(),
    }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const opened = await gate(context.userId, "edit");
    if (opened.closed) return MODULE_NOT_FOUND;
    return run(() => inShopTransaction((q) => moveStock(queryOf(q), opened.actor, opened.shopId, data), { shopId: opened.shopId, userId: context.userId }));
  });

export const importStockFile = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({ text: z.string().min(1).max(20000), grantId: z.string().max(80).optional() }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const opened = await gate(context.userId, "admin");
    if (opened.closed) return MODULE_NOT_FOUND;
    return run(() =>
      inShopTransaction((q) =>
        importStock(queryOf(q), opened.actor, opened.shopId, data.text, {
          userId: context.userId,
          grantId: data.grantId ?? "",
          env: process.env,
        }),
        { shopId: opened.shopId, userId: context.userId },
      ),
    );
  });

export const deleteLedgerFile = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({
      ids: z.array(z.number().int().positive()).min(1).max(200),
      grantId: z.string().max(80).optional(),
    }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const opened = await gate(context.userId, "admin");
    if (opened.closed) return MODULE_NOT_FOUND;
    return run(() =>
      inShopTransaction((q) =>
        deleteLedger(queryOf(q), opened.actor, opened.shopId, data.ids, {
          userId: context.userId,
          grantId: data.grantId ?? "",
          env: process.env,
        }),
        { shopId: opened.shopId, userId: context.userId },
      ),
    );
  });
