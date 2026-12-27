/**
 * Signed-in manufacturing notices. A closed module is a 404.
 * Writes re-check the level. A person only changes their own subscription.
 */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { shopAccessFor, shopIdFor } from "@/lib/access";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql } from "@/lib/db";
import { isModuleNotFound, MODULE_NOT_FOUND } from "@/lib/module-gate";
import { withShopScope } from "@/lib/shop-scope";
import type { Query } from "@/lib/approvals-settings";
import { inShopTransaction } from "@/lib/shop-tx";
import { acceptHandoff } from "./bom.ts";
import {
  listMfgBell,
  listMfgEvents,
  manufactureNoticeGate,
  markMfgRead,
  readMfgSubscriptionView,
  saveMfgBrowserOptIn,
  saveMfgSubscriptions,
} from "./notify.ts";
import { isMfgEventKind } from "./notify-core.ts";
import { MANUFACTURING_AREAS, manufacturingLevel, type ManufacturingActor } from "./roles.ts";

async function actorFor(userId: string): Promise<ManufacturingActor> {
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
  return { userId, role: me.role, isOwner: me.isOwner, isDeveloper: me.isDeveloper, access };
}

async function opened(userId: string) {
  const actor = await actorFor(userId);
  const shopId = await shopIdFor(userId);
  const sql = await getSql();
  const gate = await manufactureNoticeGate(sql, actor);
  if (isModuleNotFound(gate)) return { closed: true as const };
  return { closed: false as const, actor, shopId, sql, level: gate.level };
}

function queryOf(sql: { query: Query }): Query {
  return (text, params) => sql.query(text, params);
}

export const readMfgBellFile = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const desk = await opened(context.userId);
    if (desk.closed) return MODULE_NOT_FOUND;
    const q = queryOf(desk.sql);
    const items = await listMfgBell(q, desk.shopId, context.userId);
    const prefs = await q<{ browser_opt_in: boolean }>(
      `select browser_opt_in from mfg_notify_prefs where shop_id = $1 and user_id = $2`,
      [desk.shopId, context.userId],
    ).catch(() => [] as { browser_opt_in: boolean }[]);
    return { unread: items.filter((item) => !item.read).length, browser: Boolean(prefs[0]?.browser_opt_in), items };
  });

export const markMfgReadFile = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ id: z.number().int().positive() }).parse(input))
  .handler(async ({ context, data }) => {
    const desk = await opened(context.userId);
    if (desk.closed) return MODULE_NOT_FOUND;
    await markMfgRead(queryOf(desk.sql), desk.shopId, context.userId, data.id);
    return { ok: true as const };
  });

export const listMfgEventsFile = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const desk = await opened(context.userId);
    if (desk.closed) return MODULE_NOT_FOUND;
    return { level: desk.level, events: await listMfgEvents(queryOf(desk.sql), desk.shopId) };
  });

export const readMfgNotifySettingsFile = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const desk = await opened(context.userId);
    if (desk.closed) return MODULE_NOT_FOUND;
    const view = await readMfgSubscriptionView(queryOf(desk.sql), desk.shopId, context.userId, desk.actor.role);
    return view;
  });

export const saveMfgNotifySettingsFile = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        rows: z.array(z.object({ kind: z.string(), on: z.boolean(), email: z.boolean() })).max(40),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    const desk = await opened(context.userId);
    if (desk.closed) return MODULE_NOT_FOUND;
    const rows = data.rows.filter((row) => isMfgEventKind(row.kind));
    await inShopTransaction((q) => saveMfgSubscriptions(q, desk.shopId, context.userId, rows), { shopId: desk.shopId, userId: context.userId });
    return readMfgSubscriptionView(queryOf(desk.sql), desk.shopId, context.userId, desk.actor.role);
  });

export const saveMfgBrowserFile = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ on: z.boolean() }).parse(input))
  .handler(async ({ context, data }) => {
    const desk = await opened(context.userId);
    if (desk.closed) return MODULE_NOT_FOUND;
    await saveMfgBrowserOptIn(queryOf(desk.sql), desk.shopId, context.userId, data.on);
    return { browserOptIn: data.on };
  });

export const acceptMfgHandoffFile = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ handoffId: z.number().int().positive() }).parse(input))
  .handler(async ({ context, data }) => {
    const desk = await opened(context.userId);
    if (desk.closed || (desk.level !== "edit" && desk.level !== "admin")) return MODULE_NOT_FOUND;
    return inShopTransaction((q) => acceptHandoff(q, desk.shopId, context.userId, data.handoffId), { shopId: desk.shopId, userId: context.userId });
  });
