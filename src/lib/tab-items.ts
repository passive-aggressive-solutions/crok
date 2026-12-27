import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { authMiddleware } from "@/lib/auth/middleware";
import { BUCKETS } from "@/lib/buckets";
import { isSampleOrDemoShop } from "@/lib/catalog-sample";
import { noteChange } from "@/lib/changelog";
import { getSql } from "@/lib/db";
import { shopAccessFor } from "@/lib/access";
import { assertCanEditEstimateSetup, estimateSetupShop } from "@/lib/estimate-setup";
import { canLockListItems, listLockError, type ListLockActor } from "@/lib/line-hours-core";
import { isUniqueViolation } from "@/lib/job-guard-core";
import { placeholderLaborRate } from "@/lib/sample-labor-rates";
import { hiddenListTabKeys } from "@/lib/list-tabs-core";
import { codePrefix, resolveTabCode } from "@/lib/tab-code";
import type { TabItem } from "@/lib/types";

type Row = {
  id: number;
  section: string;
  code: string;
  name: string;
  description: string;
  uom: string;
  unit_cost: number;
  sort_order: number;
  active: boolean;
  locked?: boolean | null;
};

function mapItem(r: Row): TabItem {
  return {
    id: r.id,
    section: r.section,
    code: r.code,
    name: r.name,
    description: r.description,
    uom: r.uom || "ea",
    unitCost: Number(r.unit_cost) || 0,
    sortOrder: r.sort_order,
    active: r.active !== false,
    locked: Boolean(r.locked),
  };
}

function defaultUom(section: string): string {
  if (section === "Labor" || section === "Supervision") return "hr";
  if (section === "Equipment" || section === "Rental") return "day";
  if (
    section === "Subcontract" ||
    section === "Bond" ||
    section === "Permits & Fees" ||
    section === "Freight"
  ) {
    return "ls";
  }
  return "ea";
}

let tableReady = false;

async function ensureTable() {
  if (tableReady) return;
  const sql = await getSql();
  tableReady = true;
}

async function seedIfEmpty(userId: string) {
  const sql = await getSql();
  const existing = await sql<{ n: number }>`
    select count(*)::int as n from tab_items where user_id = ${userId}
  `;
  if ((existing[0]?.n ?? 0) > 0) return;
  const q = <T>(text: string, params?: unknown[]) => sql.query<T>(text, params);
  const hidden = await hiddenListTabKeys(q, userId);
  for (const [section, names] of Object.entries(BUCKETS)) {
    if (hidden.has(section)) continue;
    const prefix = codePrefix(section);
    const uom = defaultUom(section);
    for (let i = 0; i < names.length; i += 1) {
      const name = names[i];
      const code = `${prefix}-${String(i + 1).padStart(3, "0")}`;
      const unitCost = isSampleOrDemoShop(userId) ? (placeholderLaborRate(name) ?? 85) : 85;
      await sql`
        insert into tab_items (
          user_id, section, code, name, description, uom, unit_cost, sort_order, active
        ) values (
          ${userId}, ${section}, ${code}, ${name}, ${name}, ${uom}, ${unitCost}, ${i + 1}, true
        )
      `;
    }
  }
}

async function prepare(userId: string) {
  await ensureTable();
  await seedIfEmpty(userId);
}

/** Rank row for the signed-in seat. A missing table falls back to the default rank. */
async function readListLockActor(userId: string, shopId: string): Promise<ListLockActor> {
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

export const listItemLockAccess = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const shopId = await estimateSetupShop(context.userId);
    const actor = await readListLockActor(context.userId, shopId);
    return { canLock: canLockListItems(actor) };
  });

export const listTabItems = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({ section: z.string().optional() }).parse(input ?? {}),
  )
  .handler(async ({ context, data }) => {
    const shopId = await estimateSetupShop(context.userId);
    await prepare(shopId);
    const sql = await getSql();
    const section = data.section?.trim() || null;
    const rows = await sql.query<Row>(
      `select id, section, code, name, description, uom, unit_cost, sort_order, active, locked
       from tab_items
       where user_id = $1
         and ($2::text is null or section = $2)
         and active = true
       order by section, sort_order, name`,
      [shopId, section],
    );
    return rows.map(mapItem);
  });

async function assignCode(shopId: string, section: string, code: string | undefined, selfId?: number) {
  const sql = await getSql();
  const taken = await sql<{ id: number; code: string }>`
    select id, code from tab_items where user_id = ${shopId} and section = ${section}
  `;
  const resolved = resolveTabCode({ section, code: code ?? "", taken, selfId });
  if ("error" in resolved) throw new Error(resolved.error);
  return resolved.code;
}

export const upsertTabItem = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        id: z.number().optional(),
        section: z.string().min(1),
        code: z.string().optional(),
        name: z.string().min(1),
        description: z.string().optional(),
        uom: z.string().optional(),
        unitCost: z.number(),
        sortOrder: z.number().optional(),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    const shopId = await assertCanEditEstimateSetup(context.userId);
    await prepare(shopId);
    const sql = await getSql();
    if (data.id) {
      const existing = await sql<{ locked: boolean }>`select locked from tab_items where id = ${data.id} and user_id = ${shopId} limit 1`;
      const me = await readListLockActor(context.userId, shopId);
      const blocked = listLockError({ me, locked: Boolean(existing[0]?.locked), action: "edit" });
      if (blocked) throw new Error(blocked);
    }
    const name = data.name.trim();
    const description = (data.description ?? name).trim() || name;
    const uom = (data.uom ?? defaultUom(data.section)).trim() || "ea";
    const typed = (data.code ?? "").trim();
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const code = await assignCode(shopId, data.section, data.code, data.id);
      try {
        if (data.id) {
          await sql`
            update tab_items
            set section = ${data.section},
                code = ${code},
                name = ${name},
                description = ${description},
                uom = ${uom},
                unit_cost = ${data.unitCost},
                sort_order = ${data.sortOrder ?? 0},
                updated_at = now()
            where id = ${data.id} and user_id = ${shopId}
          `;
          await noteChange(context.userId, "list", `{who} edited ${data.section} item ${name}.`);
          return { ok: true as const, id: data.id };
        }
        const inserted = await sql<{ id: number }>`
          insert into tab_items (
            user_id, section, code, name, description, uom, unit_cost, sort_order, active, updated_at
          ) values (
            ${shopId}, ${data.section}, ${code}, ${name}, ${description},
            ${uom}, ${data.unitCost}, ${data.sortOrder ?? 99}, true, now()
          )
          returning id
        `;
        await noteChange(context.userId, "list", `{who} added ${data.section} item ${name}.`);
        return { ok: true as const, id: inserted[0]?.id ?? 0 };
      } catch (err) {
        if (!isUniqueViolation(err) || typed || attempt === 2) {
          if (isUniqueViolation(err)) throw new Error(`${data.section} already has code ${code}.`);
          throw err;
        }
      }
    }
    throw new Error(`${data.section} needs a different code.`);
  });

export const deleteTabItem = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ id: z.number() }).parse(input))
  .handler(async ({ context, data }) => {
    const shopId = await assertCanEditEstimateSetup(context.userId);
    const sql = await getSql();
    const named = await sql<{ section: string; name: string; locked: boolean }>`
      select section, name, locked from tab_items where id = ${data.id} and user_id = ${shopId} limit 1
    `;
    const me = await readListLockActor(context.userId, shopId);
    const blocked = listLockError({ me, locked: Boolean(named[0]?.locked), action: "delete" });
    if (blocked) throw new Error(blocked);
    await sql`
      delete from tab_items where id = ${data.id} and user_id = ${shopId}
    `;
    if (named[0]) {
      await noteChange(context.userId, "list", `{who} removed ${named[0].section} item ${named[0].name}.`);
    }
    return { ok: true as const };
  });

export const setTabItemLock = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ id: z.number(), locked: z.boolean(), confirm: z.string() }).parse(input))
  .handler(async ({ context, data }) => {
    const shopId = await estimateSetupShop(context.userId);
    const me = await readListLockActor(context.userId, shopId);
    const blocked = listLockError({ me, locked: data.locked, confirm: data.confirm, action: data.locked ? "lock" : "unlock" });
    if (blocked) throw new Error(blocked);
    const sql = await getSql();
    await sql`update tab_items set locked = ${data.locked}, updated_at = now() where id = ${data.id} and user_id = ${shopId}`;
    return { ok: true as const, locked: data.locked };
  });
