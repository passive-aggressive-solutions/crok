import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { authMiddleware } from "@/lib/auth/middleware";
import { noteChange } from "@/lib/changelog";
import type { Query } from "@/lib/accounting-core";
import { getSql, type Sql } from "@/lib/db";
import { shopAccessFor } from "@/lib/access";
import { shopUsersFor } from "@/lib/job-guard";
import {
  addCostCodeFor,
  archiveCostCodeFor,
  guardFieldJobAccess,
  listCostCodesFor,
  reorderCostCodesFor,
  scopeFrom,
  type ShopActor,
} from "@/lib/job-shop-actions";
import {
  DEFAULT_COST_CODE,
  DEFAULT_COST_DESCRIPTION,
  orderCostCodes,
  type CostCode,
} from "@/lib/cost-codes-core";

export type { CostCode } from "@/lib/cost-codes-core";

/**
 * Cost codes live in migration 0035. Until it has run (previews skip migrations), every
 * read answers "not available" instead of failing, and Time saves without a code.
 */
export async function costCodesReady(sql: Sql): Promise<boolean> {
  const r = await sql.query<{ t: string | null; c: string | null }>(
    `select to_regclass('job_cost_codes')::text as t,
            (select column_name from information_schema.columns
              where table_name = 'time_segments' and column_name = 'cost_code_id' limit 1) as c`,
  );
  return Boolean(r[0]?.t && r[0]?.c);
}

/** Migration 0038 (default TBD code). Missing on a preview until it ships: no default then. */
export async function defaultCodeReady(sql: Sql): Promise<boolean> {
  const r = await sql.query<{ c: string | null }>(
    `select column_name as c from information_schema.columns
      where table_name = 'job_cost_codes' and column_name = 'is_default' limit 1`,
  );
  return Boolean(r[0]?.c);
}

/** Make sure the job has its TBD row (new jobs get it on first look). Returns its id, or null before 0038. */
export async function ensureDefaultCode(sql: Sql, fieldJobId: number): Promise<number | null> {
  if (!(await defaultCodeReady(sql))) return null;
  const found = await sql.query<{ id: number }>(
    `select id from job_cost_codes where field_job_id = $1 and is_default limit 1`,
    [fieldJobId],
  );
  if (found[0]) return Number(found[0].id);
  await sql.query(
    `update job_cost_codes set is_default = true
      where field_job_id = $1 and lower(code) = 'tbd'
        and not exists (select 1 from job_cost_codes d where d.field_job_id = $1 and d.is_default)`,
    [fieldJobId],
  );
  await sql.query(
    `insert into job_cost_codes (field_job_id, code, description, active, sort_order, is_default, is_test, created_by)
     select f.id, $2, $3, true, 1e9, true, coalesce((to_jsonb(f) ->> 'is_test')::boolean, false), 'system'
       from field_jobs f where f.id = $1
     on conflict do nothing`,
    [fieldJobId, DEFAULT_COST_CODE, DEFAULT_COST_DESCRIPTION],
  );
  const again = await sql.query<{ id: number }>(
    `select id from job_cost_codes where field_job_id = $1 and is_default limit 1`,
    [fieldJobId],
  );
  return again[0] ? Number(again[0].id) : null;
}

type Row = { id: number; field_job_id: number; code: string; description: string; active: boolean; sort_order: number; is_test: boolean; is_default: boolean | null };
const toCode = (r: Row): CostCode => ({
  id: Number(r.id),
  fieldJobId: Number(r.field_job_id),
  code: r.code,
  description: r.description,
  active: Boolean(r.active),
  sortOrder: Number(r.sort_order),
  isTest: Boolean(r.is_test),
  isDefault: Boolean(r.is_default),
});

export async function codesForJob(sql: Sql, fieldJobId: number): Promise<CostCode[]> {
  await ensureDefaultCode(sql, fieldJobId);
  const rows = await sql.query<Row>(
    `select c.id, c.field_job_id, c.code, c.description, c.active, c.sort_order, c.is_test,
            coalesce((to_jsonb(c) ->> 'is_default')::boolean, false) as is_default
       from job_cost_codes c where c.field_job_id = $1 order by c.sort_order, c.id`,
    [fieldJobId],
  );
  return orderCostCodes(rows.map(toCode));
}

async function jobNumber(sql: Sql, fieldJobId: number): Promise<string> {
  const job = await sql.query<{ number: string }>(`select number from field_jobs where id = $1`, [fieldJobId]);
  if (!job[0]) throw new Error("Job not found");
  return job[0].number;
}

const jobIdZ = z.number().int().positive();

async function shopActor(userId: string): Promise<{ actor: ShopActor; scope: ReturnType<typeof scopeFrom>; q: Query }> {
  const [me, base, sql] = await Promise.all([shopAccessFor(userId), shopUsersFor(userId), getSql()]);
  const actor: ShopActor = {
    role: me.role,
    isOwner: me.isOwner,
    isDeveloper: me.isDeveloper,
    platformDeveloper: me.platformDeveloper,
    access: me.access,
  };
  const q: Query = (text, params) => sql.query(text, params);
  return { actor, scope: scopeFrom(actor, base.shopId, base.users), q };
}

export const listCostCodes = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ fieldJobId: jobIdZ }).parse(input))
  .handler(async ({ context, data }): Promise<{ available: boolean; codes: CostCode[] }> => {
    // Time and receipts pick codes from here, so any signed-in person on the shop may read them.
    const sql = await getSql();
    const { actor, scope, q } = await shopActor(context.userId);
    // Shop check before any default-code insert, so another shop's job is not written.
    await guardFieldJobAccess(q, actor, scope, data.fieldJobId, "shop");
    if (!(await costCodesReady(sql))) return { available: false, codes: [] };
    await ensureDefaultCode(sql, data.fieldJobId);
    return { available: true, codes: await listCostCodesFor(q, actor, scope, data.fieldJobId) };
  });

export const saveCostCode = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z
      .object({ id: z.number().int().positive().optional(), fieldJobId: jobIdZ, code: z.string().max(40), description: z.string().max(400) })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    const sql = await getSql();
    const { actor, scope, q } = await shopActor(context.userId);
    if (!(await costCodesReady(sql))) {
      await guardFieldJobAccess(q, actor, scope, data.fieldJobId, "edit");
      throw new Error("Cost codes turn on with the next release.");
    }
    const code = await addCostCodeFor(q, actor, scope, context.userId, data);
    const number = await jobNumber(sql, data.fieldJobId);
    await noteChange(context.userId, "job", `{who} ${data.id ? "updated" : "added"} cost code ${code} on job ${number}.`);
    return { ok: true as const, codes: await codesForJob(sql, data.fieldJobId) };
  });

export const setCostCodeActive = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ id: z.number().int().positive(), fieldJobId: jobIdZ, active: z.boolean() }).parse(input))
  .handler(async ({ context, data }) => {
    const sql = await getSql();
    const { actor, scope, q } = await shopActor(context.userId);
    if (!(await costCodesReady(sql))) {
      await guardFieldJobAccess(q, actor, scope, data.fieldJobId, "edit");
      throw new Error("Cost codes turn on with the next release.");
    }
    const code = await archiveCostCodeFor(q, actor, scope, data);
    const number = await jobNumber(sql, data.fieldJobId);
    await noteChange(context.userId, "job", `{who} ${data.active ? "restored" : "archived"} cost code ${code} on job ${number}.`);
    return { ok: true as const, codes: await codesForJob(sql, data.fieldJobId) };
  });

export const reorderCostCodes = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ fieldJobId: jobIdZ, ids: z.array(z.number().int().positive()).max(500) }).parse(input))
  .handler(async ({ context, data }) => {
    const sql = await getSql();
    const { actor, scope, q } = await shopActor(context.userId);
    if (!(await costCodesReady(sql))) {
      await guardFieldJobAccess(q, actor, scope, data.fieldJobId, "edit");
      throw new Error("Cost codes turn on with the next release.");
    }
    await reorderCostCodesFor(q, actor, scope, data);
    return { ok: true as const, codes: await codesForJob(sql, data.fieldJobId) };
  });
