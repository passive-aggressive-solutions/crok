import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { shopAccessFor } from "@/lib/access";
import { authMiddleware } from "@/lib/auth/middleware";
import { catalogOwner } from "@/lib/catalog-owner";
import { getSql } from "@/lib/db";
import { canRenameAssemblyTabs, readAssemblyTabLabels, saveAssemblyTabLabel } from "@/lib/assembly-tabs-core";

const RENAME_DENIED = "Only an owner, a chief estimator, or an estimate admin can rename assembly tabs.";

export const listAssemblyTabLabels = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const me = await shopAccessFor(context.userId);
    const shopId = await catalogOwner(context.userId);
    const sql = await getSql();
    const q = <T>(text: string, params?: unknown[]) => sql.query<T>(text, params);
    return {
      labels: await readAssemblyTabLabels(q, shopId),
      canRename: canRenameAssemblyTabs(me),
    };
  });

export const renameAssemblyTab = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ key: z.string().min(1).max(120), label: z.string().min(1).max(80) }).parse(input))
  .handler(async ({ context, data }) => {
    const me = await shopAccessFor(context.userId);
    if (!canRenameAssemblyTabs(me)) throw new Error(RENAME_DENIED);
    const shopId = await catalogOwner(context.userId);
    const sql = await getSql();
    const q = <T>(text: string, params?: unknown[]) => sql.query<T>(text, params);
    await saveAssemblyTabLabel(q, shopId, data.key, data.label);
    return { labels: await readAssemblyTabLabels(q, shopId) };
  });
