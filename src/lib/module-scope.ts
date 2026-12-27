import { isFamilySampleShopId } from "@/lib/family-samples/ids";
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { shopAccessFor, shopIdFor } from "@/lib/access";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql } from "@/lib/db";
import { MODULE_REGISTRY, moduleTitle } from "@/lib/modules";
import {
  canSetModuleScope,
  commitModuleScope,
  editorScope,
  isOpenScope,
  resolveModuleScope,
  type ModuleScope,
} from "@/lib/module-scope-core";
import type { Q } from "@/lib/auth/mfa-methods-core";
import { cachedColumnExists } from "@/lib/schema-probe";
import { isOwnerEmail } from "@/lib/shop";
import { withShopScope } from "@/lib/shop-scope";

const MODULE_IDS = MODULE_REGISTRY.map((mod) => mod.id);

async function callerEmail(userId: string): Promise<string> {
  const sql = await getSql();
  const rows = await sql.query<{ email: string }>(`select email from "user" where id = $1`, [userId]);
  return rows[0]?.email ?? "";
}

export async function moduleScopeFor(userId: string, moduleId: string): Promise<ModuleScope> {
  const shopId = await shopIdFor(userId);
  return withShopScope(shopId, userId, async (tx) => {
    const q = <T>(text: string, params?: unknown[]) => tx.query<T>(text, params);
    const officeId = await homeOfficeId(q, userId, shopId);
    return resolveModuleScope(q, { shopId, moduleId, officeId });
  });
}

async function homeOfficeId(q: Q, userId: string, shopId: string): Promise<number | null> {
  const ready = await q<{ n: number }>(
    `select 1 as n from information_schema.columns
      where table_schema = 'public' and table_name = 'employees' and column_name = 'home_office_id'`,
  );
  if (!ready[0]) return null;
  const rows = await q<{ home_office_id: number | null }>(
    `select e.home_office_id
       from employees e
       join office_locations o on o.id = e.home_office_id and o.shop_id = e.shop_id
      where e.user_id = $1 and e.shop_id = $2
      order by e.id
      limit 1`,
    [userId, shopId],
  );
  const id = rows[0]?.home_office_id;
  return id == null ? null : Number(id);
}

export type ScopeDesk = {
  canEdit: boolean;
  shopId: string;
  shopName: string;
  locations: { id: number; name: string }[];
  companies: { shopId: string; name: string; offices: { id: number; name: string }[] }[];
  modules: { id: string; label: string; locationIds: number[] | null; shares: { shopId: string; moduleId: string; locationId: number }[] }[];
};

export const getModuleScope = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<ScopeDesk> => {
    const me = await shopAccessFor(context.userId);
    const email = await callerEmail(context.userId);
    const canEdit = canSetModuleScope({ role: me.role, softwareOwner: isOwnerEmail(email) });
    const shopId = await shopIdFor(context.userId);
    if (!canEdit) {
      return { canEdit: false, shopId, shopName: "", locations: [], companies: [], modules: [] };
    }
    const sql = await getSql();
    const q: Q = (text, params) => sql.query(text, params ?? []);
    return withShopScope(shopId, context.userId, async (tx) => {
      const tq: Q = (text, params) => tx.query(text, params);
      const company = await tq<{ name: string }>(
        `select name from company where btrim(shop_id) = $1 order by id limit 1`,
        [shopId],
      );
      const offices = (await cachedColumnExists(q, "office_locations", "id"))
        ? await tq<{ id: number; name: string }>(
            `select id, name from office_locations
              where shop_id = $1 and coalesce(active, true) = true
              order by sort_order, name, id`,
            [shopId],
          )
        : [];
      const companyRows = await tq<{ shop_id: string; name: string }>(
        `select btrim(shop_id) as shop_id, name from company
          where btrim(shop_id) <> '' and btrim(shop_id) <> $1
          order by name, id`,
        [shopId],
      );
      const companies = companyRows.filter((row) => isOwnerEmail(email) || !isFamilySampleShopId(row.shop_id));
      const otherIds = companies.map((row) => row.shop_id);
      const otherOffices = otherIds.length
        ? await tq<{ id: number; shop_id: string; name: string }>(
            `select id, shop_id, name from office_locations
              where shop_id = any($1::text[]) and coalesce(active, true) = true
              order by sort_order, name, id`,
            [otherIds],
          )
        : [];
      const modules = [];
      for (const mod of MODULE_REGISTRY) {
        const scope = await editorScope(tq, shopId, mod.id);
        modules.push({
          id: mod.id,
          label: moduleTitle(mod),
          locationIds: scope.locationIds,
          shares: scope.shares,
        });
      }
      return {
        canEdit: true,
        shopId,
        shopName: company[0]?.name ?? "",
        locations: offices.map((row) => ({ id: Number(row.id), name: row.name })),
        companies: companies.map((row) => ({
          shopId: row.shop_id,
          name: row.name || row.shop_id,
          offices: otherOffices
            .filter((office) => office.shop_id === row.shop_id)
            .map((office) => ({ id: Number(office.id), name: office.name })),
        })),
        modules,
      };
    });
  });

const saveInput = z.object({
  moduleId: z.string().min(1).max(40),
  locationIds: z.array(z.number().int().positive()).max(200),
  shares: z
    .array(
      z.object({
        shopId: z.string().min(1).max(40),
        moduleId: z.string().min(1).max(40),
        locationId: z.number().int().positive(),
      }),
    )
    .max(400),
  grantId: z.string().max(80),
});

export const saveModuleScope = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => saveInput.parse(input))
  .handler(async ({ context, data }) => {
    const me = await shopAccessFor(context.userId);
    const email = await callerEmail(context.userId);
    const shopId = await shopIdFor(context.userId);
    const actor = {
      userId: context.userId,
      shopId,
      role: me.role,
      softwareOwner: isOwnerEmail(email),
    };
    await withShopScope(shopId, context.userId, (tx) =>
      commitModuleScope(
        (text, params) => tx.query(text, params),
        actor,
        data.grantId,
        process.env,
        { moduleId: data.moduleId, locationIds: data.locationIds, shares: data.shares },
        MODULE_IDS,
      ),
    );
    return { ok: true as const, moduleId: data.moduleId };
  });

export type SharedPartList = {
  id: number;
  name: string;
  projectNumber: string;
  shopId: string;
  company: string;
};

export const listSharedPartLists = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<SharedPartList[]> => {
    const scope = await moduleScopeFor(context.userId, "estimate");
    if (isOpenScope(scope) || scope.sharedPartListShopIds.length === 0) return [];
    const sql = await getSql();
    if (!(await cachedColumnExists(sql.query, "projects", "shop_id"))) return [];
    if (!(await cachedColumnExists(sql.query, "part_lists", "id"))) return [];
    const rows = await sql.query<{
      id: number;
      name: string;
      number: string;
      shop_id: string;
      company: string;
    }>(
      `select pl.id, pl.name, p.number, p.shop_id, coalesce(nullif(btrim(c.name), ''), p.shop_id) as company
         from part_lists pl
         join projects p on p.id = pl.project_id
         left join company c on btrim(c.shop_id) = btrim(p.shop_id)
        where btrim(p.shop_id) = any($1::text[])
        order by company, p.number, pl.name
        limit 40`,
      [scope.sharedPartListShopIds],
    );
    return rows.map((row) => ({
      id: Number(row.id),
      name: row.name,
      projectNumber: row.number || "",
      shopId: row.shop_id,
      company: row.company || row.shop_id,
    }));
  });
