/**
 * Shop-scoped job reads and writes shared by the server functions and node --test.
 * Owner and admin pass a scope with bypass false, so another shop's job is refused
 * with JOB_NOT_IN_SHOP_MESSAGE. Only a platform-developer scope sets bypass.
 */
import type { Query } from "./accounting-core.ts";
import {
  DEFAULT_COST_CODE,
  isDuplicateCode,
  normalizeCostCode,
  normalizeDescription,
  orderCostCodes,
  type CostCode,
} from "./cost-codes-core.ts";
import {
  bypassesShopFilter,
  canEditJobs,
  canViewJobs,
  fieldJobOnShop,
  JOB_NOT_IN_SHOP_MESSAGE,
  JOB_VIEW_ONLY_MESSAGE,
  type JobCaller,
  type ShopScope,
} from "./job-guard-core.ts";

export type ShopActor = {
  role: string;
  isOwner: boolean;
  isDeveloper: boolean;
  platformDeveloper?: boolean;
  access?: Record<string, string | undefined>;
};

/** Scope for a caller. bypass is true only for the platform developer. */
export function scopeFrom(me: ShopActor, shopId: string, users: readonly string[]): ShopScope {
  return { shopId, users, bypass: bypassesShopFilter(me) };
}

function asCaller(me: ShopActor): JobCaller {
  return { role: me.role, isOwner: me.isOwner, isDeveloper: me.isDeveloper, access: me.access };
}

/** Refuse a field job that is missing or not on this shop. Role is checked first for view/edit. */
export async function guardFieldJobAccess(
  q: Query,
  me: ShopActor,
  scope: ShopScope,
  fieldJobId: number,
  mode: "shop" | "view" | "edit",
): Promise<void> {
  const caller = asCaller(me);
  if (mode !== "shop" && (mode === "edit" ? !canEditJobs(caller) : !canViewJobs(caller))) {
    throw new Error(mode === "edit" ? JOB_VIEW_ONLY_MESSAGE : "Your role cannot see jobs.");
  }
  const r = await q<{ user_id: string; shop_id: string | null }>(
    `select user_id, shop_id from field_jobs where id = $1`,
    [fieldJobId],
  );
  if (!r[0] || !fieldJobOnShop({ userId: r[0].user_id, shopId: r[0].shop_id }, scope)) {
    throw new Error(JOB_NOT_IN_SHOP_MESSAGE);
  }
}

/** Jobs for one year on this shop. A null year is included when the year asked for is the current year. */
export async function listFieldJobsFor<T = Record<string, unknown>>(
  q: Query,
  userId: string,
  scope: ShopScope,
  year: number,
  nowYear: number,
): Promise<T[]> {
  return q<T>(
    `select j.id, j.number, j.name, j.client, j.industry, j.source_ref, j.source_rev, j.user_id, j.source_project_id, coalesce((to_jsonb(j) ->> 'is_test')::boolean, false) as is_test,
            nullif(to_jsonb(j) ->> 'office_id', '')::int as office_id, j.year,
            coalesce(p.status, '') as status,
            (m.job_id is not null) as mine,
            (select coalesce(string_agg(filename, E'\n' order by created_at desc), '')
       from (
         select filename, created_at from field_files where job_id = j.id and deleted_at is null
         order by created_at desc limit 4
       ) recent) as file_names
      from field_jobs j
      left join projects p on p.id = j.source_project_id
      left join field_my_jobs m on m.job_id = j.id and m.user_id = $2
      where (j.year = $1 or (j.year is null and $1 = $4))
        and ($5::boolean or j.user_id = any($3::text[]) or j.shop_id = $6)
      order by j.created_at desc`,
    [year, userId, [...scope.users], nowYear, Boolean(scope.bypass), scope.shopId],
  );
}

/**
 * Job number and file names. The shop check runs before any file row is read.
 * A missing id and a job on another shop both throw "Job not found", so the
 * reply does not say whether that id exists.
 */
export async function getFieldJobFiles(
  q: Query,
  scope: ShopScope,
  jobId: number,
): Promise<{ number: string; files: string[] }> {
  const row = await q<{ user_id: string; shop_id: string | null; number: string }>(
    `select user_id, shop_id, number from field_jobs where id = $1`,
    [jobId],
  );
  if (!row[0] || !fieldJobOnShop({ userId: row[0].user_id, shopId: row[0].shop_id }, scope)) {
    throw new Error("Job not found");
  }
  const files = await q<{ filename: string }>(
    `select filename from field_files where job_id = $1 and deleted_at is null order by created_at desc`,
    [jobId],
  );
  return { number: row[0].number, files: files.map((f) => f.filename) };
}

/** Pin or unpin a job. Either call on another shop is refused. */
export async function setMyJobFor(
  q: Query,
  userId: string,
  scope: ShopScope,
  jobId: number,
  on: boolean,
): Promise<{ ok: true; mine: boolean }> {
  const rows = await q<{ id: number; user_id: string; shop_id: string | null }>(
    `select id, user_id, shop_id from field_jobs where id = $1`,
    [jobId],
  );
  const job = rows[0];
  if (!job) throw new Error("Job not found");
  if (!fieldJobOnShop({ userId: job.user_id, shopId: job.shop_id }, scope)) throw new Error(JOB_NOT_IN_SHOP_MESSAGE);
  if (on) {
    await q(`insert into field_my_jobs (user_id, job_id) values ($1, $2) on conflict do nothing`, [userId, jobId]);
  } else {
    await q(`delete from field_my_jobs where user_id = $1 and job_id = $2`, [userId, jobId]);
  }
  return { ok: true, mine: on };
}

type CodeRow = {
  id: number;
  field_job_id: number;
  code: string;
  description: string;
  active: boolean;
  sort_order: number;
  is_test: boolean;
  is_default: boolean;
};

function toCode(r: CodeRow): CostCode {
  return {
    id: Number(r.id),
    fieldJobId: Number(r.field_job_id),
    code: r.code,
    description: r.description,
    active: Boolean(r.active),
    sortOrder: Number(r.sort_order),
    isTest: Boolean(r.is_test),
    isDefault: Boolean(r.is_default),
  };
}

const CODE_SELECT = `select c.id, c.field_job_id, c.code, c.description, c.active, c.sort_order,
       coalesce(c.is_test, false) as is_test,
       coalesce((to_jsonb(c) ->> 'is_default')::boolean, false) as is_default
  from job_cost_codes c where c.field_job_id = $1 order by c.sort_order, c.id`;

/** List cost codes. Any signed-in person on the shop may read; another shop is refused. */
export async function listCostCodesFor(q: Query, me: ShopActor, scope: ShopScope, fieldJobId: number): Promise<CostCode[]> {
  await guardFieldJobAccess(q, me, scope, fieldJobId, "shop");
  const rows = await q<CodeRow>(CODE_SELECT, [fieldJobId]);
  return orderCostCodes(rows.map(toCode));
}

/** Add a cost code, or update one when id is set. Edit access and this shop only. */
export async function addCostCodeFor(
  q: Query,
  me: ShopActor,
  scope: ShopScope,
  userId: string,
  input: { id?: number; fieldJobId: number; code: string; description: string },
): Promise<string> {
  await guardFieldJobAccess(q, me, scope, input.fieldJobId, "edit");
  const code = normalizeCostCode(input.code);
  const description = normalizeDescription(input.description);
  const existing = (await q<CodeRow>(CODE_SELECT, [input.fieldJobId])).map(toCode);
  if (isDuplicateCode(existing, code, input.id)) throw new Error(`${code} is already a cost code on this job.`);
  if (input.id) {
    if (existing.find((c) => c.id === input.id)?.isDefault) throw new Error(`${DEFAULT_COST_CODE} is built in and cannot be changed.`);
    const r = await q<{ id: number }>(
      `update job_cost_codes set code = $3, description = $4, updated_at = now()
        where id = $1 and field_job_id = $2 returning id`,
      [input.id, input.fieldJobId, code, description],
    );
    if (!r[0]) throw new Error("That cost code is gone.");
  } else {
    const next = existing.filter((c) => !c.isDefault).reduce((m, c) => Math.max(m, c.sortOrder), 0) + 1;
    await q(
      `insert into job_cost_codes (field_job_id, code, description, sort_order, created_by) values ($1, $2, $3, $4, $5)`,
      [input.fieldJobId, code, description, next, userId],
    );
  }
  return code;
}

/** Archive (active false) or restore a cost code. The built-in default cannot be archived. */
export async function archiveCostCodeFor(
  q: Query,
  me: ShopActor,
  scope: ShopScope,
  input: { id: number; fieldJobId: number; active: boolean },
): Promise<string> {
  await guardFieldJobAccess(q, me, scope, input.fieldJobId, "edit");
  const existing = (await q<CodeRow>(CODE_SELECT, [input.fieldJobId])).map(toCode);
  if (existing.find((c) => c.id === input.id)?.isDefault) throw new Error(`${DEFAULT_COST_CODE} is built in and cannot be changed.`);
  const r = await q<{ code: string }>(
    `update job_cost_codes set active = $3, updated_at = now() where id = $1 and field_job_id = $2 returning code`,
    [input.id, input.fieldJobId, input.active],
  );
  if (!r[0]) throw new Error("That cost code is gone.");
  return r[0].code;
}

/** Reorder cost codes. The built-in default stays pinned and is not moved. */
export async function reorderCostCodesFor(
  q: Query,
  me: ShopActor,
  scope: ShopScope,
  input: { fieldJobId: number; ids: number[] },
): Promise<void> {
  await guardFieldJobAccess(q, me, scope, input.fieldJobId, "edit");
  const existing = (await q<CodeRow>(CODE_SELECT, [input.fieldJobId])).map(toCode);
  const ids = input.ids.filter((id) => !existing.find((c) => c.id === id)?.isDefault);
  for (let i = 0; i < ids.length; i++) {
    await q(`update job_cost_codes set sort_order = $3 where id = $1 and field_job_id = $2`, [ids[i], input.fieldJobId, i + 1]);
  }
}

/**
 * A receipt's field-job number. In-shop returns the number. Another shop throws.
 * No matching field job returns null so the caller can keep its "pick a job" message.
 */
export async function resolveExpenseJob(
  q: Query,
  scope: ShopScope,
  ref: string,
): Promise<{ number: string } | null> {
  const trimmed = ref.trim();
  if (!trimmed) return null;
  const rows = await q<{ number: string; user_id: string; shop_id: string | null }>(
    `select number, user_id, shop_id from field_jobs where number = $1 limit 1`,
    [trimmed],
  );
  if (!rows[0]) return null;
  if (!fieldJobOnShop({ userId: rows[0].user_id, shopId: rows[0].shop_id }, scope)) {
    throw new Error(JOB_NOT_IN_SHOP_MESSAGE);
  }
  return { number: rows[0].number };
}
