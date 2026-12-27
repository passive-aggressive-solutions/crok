import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { assertCanApprove, canApprovePrices, shopAccessFor, shopIdFor } from "@/lib/access";
import { authMiddleware } from "@/lib/auth/middleware";
import { commitMajorStep } from "@/lib/auth/mfa-methods-core";
import { priceSubmitScope } from "@/lib/import-step-scope";
import { inShopTransaction } from "@/lib/shop-tx";
import { applyCatalogPriceList, summarizePriceLists } from "@/lib/price-list-apply";
import { noteChange } from "@/lib/changelog";
import { getSql } from "@/lib/db";
import { nextMidnightEastern } from "@/lib/eastern";
import { catalogOwner } from "@/lib/catalog-owner";
import { CATALOG_PURGED, CATALOG_RETIRED, KEPT_SHOP_CATALOGS, catalogApplyGate } from "@/lib/shop-catalog-core";

export type PriceRowIn = {
  partNumber: string;
  description: string;
  uom: string;
  unitCost: number;
  listPrice: number;
  manufacturer: string;
  mfgPart: string;
  vendor: string;
  notes: string;
};

export type PriceListSummary = {
  id: number;
  catalog: string;
  filename: string;
  status: string;
  createdAt: string;
  applyAfter: string | null;
  appliedAt: string | null;
  rowCount: number;
  insertCount: number;
  updateCount: number;
  issueCount: number;
  canApprove: boolean;
};

export type PriceListDetail = PriceListSummary & {
  rows: Array<PriceRowIn & { action: string; issue: string }>;
};

async function ensureLists() {
  const sql = await getSql();
}

async function catalogsFor(userId: string): Promise<string[]> {
  const sql = await getSql();
  const shopId = await catalogOwner(userId);
  const rows = await sql.query<{ name: string }>(
    `select name from shop_catalogs
     where shop_id = $1 and retired_at is null
       and not exists (
         select 1 from shop_catalog_tombstones t where t.shop_id = shop_catalogs.shop_id and t.name = shop_catalogs.name
       )
     order by name`,
    [shopId],
  );
  const names = rows.map((r) => r.name).filter((name) => name && name !== "Assembly");
  if (names.length) return names;
  return [...KEPT_SHOP_CATALOGS];
}

export const listImportCatalogs = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    await ensureLists();
    return catalogsFor(context.userId);
  });

const rowZ = z.object({
  partNumber: z.string(),
  description: z.string().optional(),
  uom: z.string().optional(),
  unitCost: z.number(),
  listPrice: z.number().optional(),
  manufacturer: z.string().optional(),
  mfgPart: z.string().optional(),
  vendor: z.string().optional(),
  notes: z.string().optional(),
});

export const previewPriceRows = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .inputValidator(
    z.object({
      catalog: z.string().min(1),
      rows: z.array(rowZ).max(8000),
    }),
  )
  .handler(async ({ context, data }) => {
    const sql = await getSql();
    const catalogs = await catalogsFor(context.userId);
    if (!catalogs.includes(data.catalog)) throw new Error("Pick an existing catalog.");
    const numbers = [...new Set(data.rows.map((r) => r.partNumber.trim()).filter(Boolean))];
    const existing = new Set<string>();
    if (numbers.length) {
      const hits = await sql.query<{ part_number: string }>(
        `select part_number from parts
         where user_id = $1 and coalesce(is_assembly,false) = false
           and lower(part_number) = any($2::text[])`,
        [context.userId, numbers.map((n) => n.toLowerCase())],
      );
      for (const h of hits) existing.add(h.part_number.toLowerCase());
    }
    const issues: string[] = [];
    const out = data.rows.map((r, i) => {
      const pn = r.partNumber.trim();
      const desc = (r.description || "").trim();
      const problems: string[] = [];
      if (!pn) problems.push("Missing part number");
      if (!Number.isFinite(r.unitCost)) problems.push("Cost is not a number");
      const isNew = pn ? !existing.has(pn.toLowerCase()) : true;
      if (isNew && !desc) problems.push("New part needs a description");
      if (problems.length) issues.push(`Row ${i + 2}: ${problems.join(". ")}`);
      return {
        partNumber: pn,
        description: desc,
        uom: (r.uom || "ea").trim() || "ea",
        unitCost: r.unitCost,
        listPrice: r.listPrice ?? r.unitCost,
        manufacturer: (r.manufacturer || "").trim(),
        mfgPart: (r.mfgPart || "").trim(),
        vendor: (r.vendor || "").trim(),
        notes: (r.notes || "").trim(),
        action: isNew ? "insert" : "update",
        issue: problems.join(". "),
      };
    });
    const blocking = out.filter((r) => r.issue).length;
    return {
      catalog: data.catalog,
      rows: out,
      insertCount: out.filter((r) => r.action === "insert" && !r.issue).length,
      updateCount: out.filter((r) => r.action === "update" && !r.issue).length,
      issueCount: blocking,
      issues: issues.slice(0, 12),
      ok: blocking === 0 && out.some((r) => !r.issue),
    };
  });

export const submitPriceList = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .inputValidator(
    z.object({
      catalog: z.string().min(1),
      filename: z.string().max(180),
      grantId: z.string().max(80).optional(),
      rows: z.array(rowZ).min(1).max(8000),
    }),
  )
  .handler(async ({ context, data }) => {
    const preview = await previewPriceRows({
      data: { catalog: data.catalog, rows: data.rows },
    });
    if (!preview.ok) {
      throw new Error(
        preview.issues[0] || "The sheet is missing required columns or has bad rows. Fix the map and try again.",
      );
    }
    const sql = await getSql();
    const shopId = await shopIdFor(context.userId);
    const gate = await catalogApplyGate(
      (text, params) => sql.query(text, params),
      shopId,
      data.catalog,
    );
    if (gate === "skip") {
      const retired = await sql.query<{ retired_at: string | null }>(
        `select retired_at from shop_catalogs where shop_id = $1 and name = $2`,
        [shopId, data.catalog],
      );
      throw new Error(retired[0]?.retired_at ? CATALOG_RETIRED : CATALOG_PURGED);
    }
    const scope = await priceSubmitScope({ catalog: data.catalog, filename: data.filename, rows: data.rows });
    const { value, proof } = await inShopTransaction((q) =>
      commitMajorStep(q, context.userId, "pricelist.submit", data.grantId ?? "", process.env, scope, async () => {
        const list = await q<{ id: number }>(
          `insert into price_lists (shop_id, owner_user_id, catalog, filename, status, created_by)
           values ($1, $2, $3, $4, 'pending', $2) returning id`,
          [shopId, context.userId, data.catalog, data.filename.slice(0, 180)],
        );
        const id = Number(list[0].id);
        const good = preview.rows.filter((r) => !r.issue);
        for (let i = 0; i < good.length; i += 80) {
          const chunk = good.slice(i, i + 80);
          const params: unknown[] = [];
          const tuples = chunk.map((r, idx) => {
            const b = idx * 12;
            params.push(
              id,
              r.partNumber,
              r.description,
              r.uom,
              r.unitCost,
              r.listPrice,
              r.manufacturer,
              r.mfgPart,
              r.vendor,
              r.notes,
              r.action,
              r.issue,
            );
            return `($${b + 1},$${b + 2},$${b + 3},$${b + 4},$${b + 5},$${b + 6},$${b + 7},$${b + 8},$${b + 9},$${b + 10},$${b + 11},$${b + 12})`;
          });
          await q(
            `insert into price_list_rows (
               list_id, part_number, description, uom, unit_cost, list_price,
               manufacturer, mfg_part, vendor, notes, action, issue
             ) values ${tuples.join(",")}`,
            params,
          );
        }
        return { id, insertCount: preview.insertCount, updateCount: preview.updateCount };
      }),
    );
    await noteChange(
      context.userId,
      "catalog",
      `{who} submitted a ${data.catalog} price list (${value.insertCount} new, ${value.updateCount} updates).`,
    );
    return { ...value, proof };
  });

async function summarize(
  shopId: string,
  canApprove: boolean,
): Promise<PriceListSummary[]> {
  const sql = await getSql();
  const q = <T>(text: string, params?: unknown[]) => sql.query<T>(text, params);
  const rows = await summarizePriceLists(q, shopId);
  return rows.map((r) => ({ ...r, canApprove }));
}

export async function applyDuePriceLists() {
  await ensureLists();
  const sql = await getSql();
  const due = await sql.query<{ id: number }>(
    `select id from price_lists where status = 'approved' and apply_after is not null and apply_after <= now()`,
  );
  let applied = 0;
  for (const d of due) {
    await applyOne(Number(d.id));
    applied += 1;
  }
  return { applied };
}

async function applyOne(listId: number) {
  const sql = await getSql();
  const q = <T>(text: string, params?: unknown[]) => sql.query<T>(text, params);
  const applied = await applyCatalogPriceList(q, listId);
  if (!applied) return;
  await noteChange(applied.ownerUserId, "catalog", `The ${applied.catalog} price list is on the catalog.`);
}

export const listPriceLists = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    await ensureLists();
    await applyDuePriceLists();
    const shopId = await shopIdFor(context.userId);
    const me = await shopAccessFor(context.userId);
    return summarize(shopId, canApprovePrices(me));
  });

export const decidePriceList = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .inputValidator(z.object({ id: z.number().int().positive(), approve: z.boolean(), grantId: z.string().max(80).optional() }))
  .handler(async ({ context, data }) => {
    await assertCanApprove(context.userId);
    const sql = await getSql();
    const shopId = await shopIdFor(context.userId);
    const row = await sql.query<{ id: number; status: string; catalog: string }>(
      `select id, status, catalog from price_lists where id = $1 and shop_id = $2`,
      [data.id, shopId],
    );
    if (!row[0]) throw new Error("Price list not found.");
    if (row[0].status === "applied") throw new Error("Already on the catalog.");
    if (data.approve) {
      const gate = await catalogApplyGate((text, params) => sql.query(text, params), shopId, row[0].catalog);
      if (gate === "skip") throw new Error(CATALOG_RETIRED);
    }
    const catalog = row[0].catalog;
    const { proof } = await inShopTransaction((q) =>
      commitMajorStep(q, context.userId, "pricelist.decide", data.grantId ?? "", process.env, String(data.id), async () => {
        if (data.approve) {
          const when = nextMidnightEastern();
          const updated = await q<{ id: number }>(
            `update price_lists
             set status = 'approved', approved_by = $1, approved_at = now(), apply_after = $2, rejected_by = null
             where id = $3 and shop_id = $4 and status <> 'applied'
             returning id`,
            [context.userId, when.toISOString(), data.id, shopId],
          );
          if (!updated.length) throw new Error("That price list changed. Nothing was changed.");
          return;
        }
        const updated = await q<{ id: number }>(
          `update price_lists
           set status = 'rejected', rejected_by = $1, approved_by = null, approved_at = null, apply_after = null
           where id = $2 and shop_id = $3 and status <> 'applied'
           returning id`,
          [context.userId, data.id, shopId],
        );
        if (!updated.length) throw new Error("That price list changed. Nothing was changed.");
      }),
    );
    await noteChange(
      context.userId,
      "catalog",
      `{who} ${data.approve ? "approved" : "rejected"} the ${catalog} price list.`,
    );
    const me = await shopAccessFor(context.userId);
    return { lists: await summarize(shopId, canApprovePrices(me)), proof };
  });
