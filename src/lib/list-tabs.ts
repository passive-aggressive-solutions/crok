import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import type { Query } from "@/lib/accounting-core";
import { shopAccessFor, shopIdFor } from "@/lib/access";
import { authMiddleware } from "@/lib/auth/middleware";
import { noteChange } from "@/lib/changelog";
import { getSql } from "@/lib/db";
import { assertCanEditEstimateSetup } from "@/lib/estimate-setup";
import {
  LIST_TAB_RANK_DENIED,
  addListTabPlan,
  canManageListTabs,
  deleteListTabPlan,
  hideListTab,
  listTabsReady,
  readListTabs,
  renameListTabPlan,
  saveListTabLabel,
  visibleListTabs,
  type ListTab,
  type ListTabActor,
} from "@/lib/list-tabs-core";

async function actorFor(userId: string, shopId: string): Promise<ListTabActor> {
  const me = await shopAccessFor(userId);
  const sql = await getSql();
  try {
    const rows = await sql.query<{ label: string | null; rank: number | null }>(
      `select label, rank from shop_roles where shop_id = $1 and slug = $2 limit 1`,
      [shopId, me.role],
    );
    const row = rows[0];
    if (row) {
      return {
        slug: me.role,
        label: row.label || me.role,
        rank: row.rank == null ? null : Number(row.rank),
        stored: true,
      };
    }
  } catch {
    /* shop_roles.rank arrives with migration 0204 */
  }
  return { slug: me.role, label: me.role, rank: null, stored: false };
}

function queryOf(sql: Awaited<ReturnType<typeof getSql>>): Query {
  return (text, params) => sql.query(text, params);
}

async function readyOrThrow(q: Query): Promise<void> {
  if (!(await listTabsReady(q))) throw new Error("List tabs are not ready yet.");
}

export const listShopTabs = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const shopId = await shopIdFor(context.userId);
    const sql = await getSql();
    const q = queryOf(sql);
    const actor = await actorFor(context.userId, shopId);
    const tabs = await readListTabs(q, shopId);
    return {
      tabs,
      canManage: canManageListTabs(actor),
    };
  });

export const addShopTab = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ label: z.string() }).parse(input))
  .handler(async ({ context, data }) => {
    const shopId = await assertCanEditEstimateSetup(context.userId);
    const sql = await getSql();
    const q = queryOf(sql);
    await readyOrThrow(q);
    const tabs = await readListTabs(q, shopId);
    const plan = addListTabPlan({ tabs, label: data.label });
    if (!plan.ok) throw new Error(plan.error);
    const current = tabs.find((tab) => tab.key === plan.key);
    await saveListTabLabel(q, shopId, plan.key, plan.label, current?.custom ?? !plan.restore);
    await noteChange(context.userId, "list", `{who} added the ${plan.label} list tab.`);
    return { ok: true as const, key: plan.key, label: plan.label };
  });

export const renameShopTab = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ key: z.string().min(1).max(40), label: z.string(), confirm: z.string() }).parse(input))
  .handler(async ({ context, data }) => {
    const shopId = await shopIdFor(context.userId);
    const actor = await actorFor(context.userId, shopId);
    if (!canManageListTabs(actor)) throw new Error(LIST_TAB_RANK_DENIED);
    const sql = await getSql();
    const q = queryOf(sql);
    await readyOrThrow(q);
    const tabs = await tabsForPlan(q, shopId);
    const plan = renameListTabPlan({ tabs, key: data.key, label: data.label, confirm: data.confirm });
    if (!plan.ok) throw new Error(plan.error);
    const current = tabs.find((tab) => tab.key === data.key);
    await saveListTabLabel(q, shopId, data.key, plan.label, Boolean(current?.custom));
    await noteChange(context.userId, "list", `{who} renamed the ${current?.label ?? data.key} list tab to ${plan.label}.`);
    return { ok: true as const, key: data.key, label: plan.label };
  });

export const deleteShopTab = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ key: z.string().min(1).max(40), confirm: z.string() }).parse(input))
  .handler(async ({ context, data }) => {
    const shopId = await shopIdFor(context.userId);
    const actor = await actorFor(context.userId, shopId);
    if (!canManageListTabs(actor)) throw new Error(LIST_TAB_RANK_DENIED);
    const sql = await getSql();
    const q = queryOf(sql);
    await readyOrThrow(q);
    const tabs = await tabsForPlan(q, shopId);
    const plan = deleteListTabPlan({ tabs, key: data.key, confirm: data.confirm });
    if (!plan.ok) throw new Error(plan.error);
    const current = tabs.find((tab) => tab.key === data.key);
    await hideListTab(q, shopId, data.key, plan.custom);
    await noteChange(context.userId, "list", `{who} removed the ${current?.label ?? data.key} list tab.`);
    return { ok: true as const, key: data.key };
  });

async function tabsForPlan(q: Query, shopId: string): Promise<ListTab[]> {
  return readListTabs(q, shopId);
}

export { visibleListTabs };
