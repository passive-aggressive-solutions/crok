import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { shopAccessFor } from "@/lib/access";
import { authMiddleware } from "@/lib/auth/middleware";
import { commitMajorStep } from "@/lib/auth/mfa-methods-core";
import { STEP_UP_SURE, confirmAccountPassword } from "@/lib/auth/step-up";
import { catalogOwner } from "@/lib/catalog-owner";
import { noteChange } from "@/lib/changelog";
import { getSql } from "@/lib/db";
import { inShopTransaction } from "@/lib/shop-tx";
import { requireTables } from "@/lib/schema-ready";
import {
  CATALOG_ADMIN_ONLY,
  canManageCatalogs,
  catalogNameError,
  duplicateCatalogNoCost,
  duplicateCatalogScope,
  listShopCatalogRows,
  purgeCatalog,
  purgeUnusedCatalogs,
  retireCatalog,
  unretireCatalog,
  type CatalogQuery,
} from "@/lib/shop-catalog-core";

async function ready(userId: string) {
  const sql = await getSql();
  await requireTables(
    (text, params) => sql.query(text, params),
    ["shop_catalogs", "shop_catalog_tombstones", "parts", "part_types", "price_lists"],
    "Catalogs",
  );
  const me = await shopAccessFor(userId);
  const shopId = await catalogOwner(userId);
  const q: CatalogQuery = (text, params) => sql.query(text, params);
  return { sql, q, me, shopId };
}

function assertManager(me: { role: string; isOwner: boolean; isDeveloper: boolean }) {
  if (!canManageCatalogs(me)) throw new Error(CATALOG_ADMIN_ONLY);
}

export const listShopCatalogs = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const { q, shopId } = await ready(context.userId);
    return listShopCatalogRows(q, shopId);
  });

export const retireShopCatalog = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ name: z.string().min(1).max(120), grantId: z.string().max(80).optional() }).parse(input))
  .handler(async ({ context, data }) => {
    const { me, shopId } = await ready(context.userId);
    assertManager(me);
    const name = data.name.trim();
    const { proof } = await inShopTransaction(async (tx) => {
      const { proof: spent } = await commitMajorStep(
        tx,
        context.userId,
        "catalog.retire",
        data.grantId ?? "",
        process.env,
        name,
        () => retireCatalog(tx as CatalogQuery, shopId, context.userId, name),
      );
      return { proof: spent };
    });
    await noteChange(context.userId, "catalog", `{who} retired the ${name} catalog.`);
    const { q: after } = await ready(context.userId);
    return { catalogs: await listShopCatalogRows(after, shopId), proof };
  });

export const unretireShopCatalog = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ name: z.string().min(1).max(120), grantId: z.string().max(80).optional() }).parse(input))
  .handler(async ({ context, data }) => {
    const { me, shopId } = await ready(context.userId);
    assertManager(me);
    const name = data.name.trim();
    const { proof } = await inShopTransaction(async (tx) => {
      const { proof: spent } = await commitMajorStep(
        tx,
        context.userId,
        "catalog.restore",
        data.grantId ?? "",
        process.env,
        name,
        () => unretireCatalog(tx as CatalogQuery, shopId, name),
      );
      return { proof: spent };
    });
    await noteChange(context.userId, "catalog", `{who} brought the ${name} catalog back into use.`);
    const { q: after } = await ready(context.userId);
    return { catalogs: await listShopCatalogRows(after, shopId), proof };
  });

export const purgeShopCatalog = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        name: z.string().min(1).max(120),
        password: z.string().min(1).max(256),
        grantId: z.string().max(80),
        sure: z.boolean(),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    if (!data.sure) throw new Error(STEP_UP_SURE);
    const { q, me, shopId } = await ready(context.userId);
    assertManager(me);
    const step = await confirmAccountPassword(q, context.userId, data.password);
    if (!step.ok) throw new Error(step.message);
    const removed = await inShopTransaction(async (tx) => {
      const { value, proof } = await commitMajorStep(
        tx,
        context.userId,
        "catalog.purge",
        data.grantId,
        process.env,
        data.name.trim(),
        () => purgeCatalog(tx as CatalogQuery, shopId, context.userId, data.name),
      );
      return { ...value, proof };
    });
    await noteChange(
      context.userId,
      "catalog",
      `{who} purged the ${data.name.trim()} catalog (${removed.parts} parts, ${removed.lists} price lists).`,
    );
    const { q: after } = await ready(context.userId);
    return { ...removed, catalogs: await listShopCatalogRows(after, shopId) };
  });

/**
 * New price catalog from an existing one. Every part is stored at zero.
 * Owner or admin, after step-up. Shared part prices are not read or written.
 * This stays above purgeUnusedShopCatalogs. That purge test reads from its
 * export through the end of the file and expects one step-up spend.
 */
export const duplicateShopCatalogNoCost = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        source: z.string().min(1).max(120),
        name: z.string().max(400),
        grantId: z.string().max(80).optional(),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    const { me, shopId } = await ready(context.userId);
    assertManager(me);
    const source = data.source.trim();
    const name = data.name.trim();
    const problem = catalogNameError(name);
    if (problem) throw new Error(problem);
    const scope = duplicateCatalogScope(source, name);
    const result = await inShopTransaction(async (tx) => {
      const { value, proof } = await commitMajorStep(
        tx,
        context.userId,
        "catalog.duplicate-nocost",
        data.grantId ?? "",
        process.env,
        scope,
        () => duplicateCatalogNoCost(tx as CatalogQuery, shopId, source, name),
      );
      return { ...value, proof };
    });
    await noteChange(
      context.userId,
      "catalog",
      `{who} created catalog ${name} from ${source} with ${result.parts} parts at zero cost.`,
    );
    const { q: after } = await ready(context.userId);
    return { name, parts: result.parts, catalogs: await listShopCatalogRows(after, shopId), proof: result.proof };
  });

/**
 * One confirm, the account password, and the default sign-in method for every
 * catalog in this shop that is not PARTLIST, SpecialPricing, or GVOSS All Templates.
 * The set is read here. The client does not choose the names.
 */
export const purgeUnusedShopCatalogs = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        password: z.string().min(1).max(256),
        grantId: z.string().max(80),
        sure: z.boolean(),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    if (!data.sure) throw new Error(STEP_UP_SURE);
    const { q, me, shopId } = await ready(context.userId);
    assertManager(me);
    const step = await confirmAccountPassword(q, context.userId, data.password);
    if (!step.ok) throw new Error(step.message);
    const removed = await inShopTransaction(async (tx) => {
      const { value, proof } = await commitMajorStep(
        tx,
        context.userId,
        "catalog.purge-unused",
        data.grantId,
        process.env,
        "unused",
        () => purgeUnusedCatalogs(tx as CatalogQuery, shopId, context.userId),
      );
      return { ...value, proof };
    });
    if (removed.names.length) {
      const shown = removed.names.slice(0, 12).join(", ");
      const rest = removed.names.length > 12 ? `, and ${removed.names.length - 12} more` : "";
      await noteChange(
        context.userId,
        "catalog",
        `{who} purged ${removed.names.length} unused catalogs (${removed.parts} parts, ${removed.lists} price lists): ${shown}${rest}.`,
      );
    }
    const { q: after } = await ready(context.userId);
    return { ...removed, catalogs: await listShopCatalogRows(after, shopId) };
  });
