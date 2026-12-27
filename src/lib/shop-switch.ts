/**
 * Shop list, add shop, rename shop, and the header switcher.
 * Signed in. The shop id comes from the server, never from a client-supplied
 * current shop. Add spends the same step-up grant as the other major commits.
 */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { shopIdFor, shopSwitchFacts } from "@/lib/access";
import { authMiddleware } from "@/lib/auth/middleware";
import { noteChange } from "@/lib/changelog";
import { getSql } from "@/lib/db";
import { inShopTransaction } from "@/lib/shop-tx";
import { addCompanyShopFor } from "@/lib/shop-switch-add";
import {
  listCompanyShopsFor,
  renameCompanyShopFor,
  setActiveShopFor,
  switcherFor,
  type CompanyShopList,
  type Q,
  type ShopSwitchActor,
  type ShopSwitcherState,
} from "@/lib/shop-switch-core";

function queryOf(sql: { query: Q }): Q {
  return (text, params) => sql.query(text, params ?? []);
}

async function actorFor(userId: string): Promise<ShopSwitchActor> {
  const facts = await shopSwitchFacts(userId);
  return { userId, softwareOwner: facts.softwareOwner, seats: facts.seats };
}

export const getShopSwitcher = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<ShopSwitcherState> => {
    const actor = await actorFor(context.userId);
    const sql = await getSql();
    const current = await shopIdFor(context.userId);
    return switcherFor(queryOf(sql), actor, current);
  });

export const listCompanyShops = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<CompanyShopList> => {
    const actor = await actorFor(context.userId);
    const sql = await getSql();
    const current = await shopIdFor(context.userId);
    return listCompanyShopsFor(queryOf(sql), actor, current);
  });

export const setActiveShop = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .inputValidator(z.object({ shopId: z.string().max(40) }))
  .handler(async ({ context, data }): Promise<ShopSwitcherState> => {
    const actor = await actorFor(context.userId);
    const sql = await getSql();
    const q = queryOf(sql);
    await setActiveShopFor(q, actor, data.shopId);
    const current = await shopIdFor(context.userId);
    await noteChange(context.userId, "company", `{who} switched to shop ${current}.`);
    return switcherFor(q, actor, current);
  });

export const addCompanyShop = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .inputValidator(
    z.object({
      name: z.string().max(80),
      shopId: z.string().max(40),
      grantId: z.string().max(80).optional(),
    }),
  )
  .handler(async ({ context, data }): Promise<CompanyShopList> => {
    const actor = await actorFor(context.userId);
    const added = await inShopTransaction((q) =>
      addCompanyShopFor(q, actor, { name: data.name, shopId: data.shopId }, process.env, data.grantId ?? ""),
    );
    await noteChange(context.userId, "company", `{who} added shop ${added.name}.`);
    const sql = await getSql();
    const current = await shopIdFor(context.userId);
    return listCompanyShopsFor(queryOf(sql), actor, current);
  });

export const renameCompanyShop = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .inputValidator(z.object({ id: z.number().int().positive(), name: z.string().max(80) }))
  .handler(async ({ context, data }): Promise<CompanyShopList> => {
    const actor = await actorFor(context.userId);
    const renamed = await inShopTransaction((q) => renameCompanyShopFor(q, actor, data));
    await noteChange(context.userId, "company", `{who} renamed shop ${renamed.name}.`);
    const sql = await getSql();
    const current = await shopIdFor(context.userId);
    return listCompanyShopsFor(queryOf(sql), actor, current);
  });
