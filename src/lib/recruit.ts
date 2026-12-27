import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { shopAccessFor, shopIdFor } from "@/lib/access";
import { authMiddleware } from "@/lib/auth/middleware";
import { noteChange } from "@/lib/changelog";
import { getSql } from "@/lib/db";
import { readModuleOverrides } from "@/lib/module-status";
import { MODULE_REGISTRY, effectiveStatus, isOpenStatus } from "@/lib/modules";
import {
  DEFAULT_STAGES,
  EMPLOYMENT_TYPES,
  REMOTE_KINDS,
  US_STATE_CODES,
  type RemoteKind,
  JOB_STATUSES,
  canCreateJob,
  canEditJob,
  canManageStages,
  canMoveStatus,
  canSeeJob,
  recruitRole,
  redactForRole,
  validateJob,
  validateStages,
  type EmploymentType,
  type JobStatus,
  type RecruitJob,
  type RecruitRole,
  type RecruitStage,
  type StageKind,
} from "@/lib/recruit-core";

/**
 * Recruit, phase 1 (internal only): jobs and hiring stages. Every call is signed in,
 * scoped to the caller's shop, and filtered by Recruit role (see recruit-core.ts).
 * Until migration 0050 exists reads answer "not ready" and writes refuse.
 */

export const RECRUIT_NOT_READY = "Recruit turns on when this change reaches production.";

type Sql = Awaited<ReturnType<typeof getSql>>;
export type Ctx = { sql: Sql; shopId: string; role: RecruitRole; employeeId: number; ready: boolean; feedAdmin: boolean };

async function tablesReady(sql: Sql): Promise<boolean> {
  const r = await sql.query<{ a: string | null; b: string | null; c: string | null }>(
    `select to_regclass('recruit_job')::text as a, to_regclass('recruit_stage')::text as b,
            to_regclass('recruit_job_interviewer')::text as c`,
  );
  return Boolean(r[0]?.a && r[0]?.b && r[0]?.c);
}

export async function ctx(userId: string): Promise<Ctx> {
  const [me, shopId, sql] = await Promise.all([shopAccessFor(userId), shopIdFor(userId), getSql()]);
  const mod = MODULE_REGISTRY.find((m) => m.id === "recruit")!;
  const status = effectiveStatus(mod, await readModuleOverrides(sql));
  if (!isOpenStatus(status) && !me.isDeveloper) throw new Error("Recruit is turned off for this company.");
  const role = recruitRole(me);
  if (!role) throw new Error("You don't have access to Recruit.");
  return { sql, shopId, role, employeeId: me.employeeId, ready: await tablesReady(sql), feedAdmin: me.installOps === true };
}

export async function writable(userId: string): Promise<Ctx> {
  const c = await ctx(userId);
  if (!c.ready) throw new Error(RECRUIT_NOT_READY);
  return c;
}

/** Make the default stages the first time a company opens Recruit. Idempotent. */
export async function ensureStages(c: Ctx): Promise<void> {
  const r = await c.sql.query<{ n: number }>(`select count(*)::int as n from recruit_stage where shop_id = $1`, [c.shopId]);
  if ((r[0]?.n ?? 0) > 0) return;
  for (const [i, s] of DEFAULT_STAGES.entries()) {
    await c.sql.query(
      `insert into recruit_stage (shop_id, name, sort_order, kind) values ($1, $2, $3, $4) on conflict (shop_id, name) do nothing`,
      [c.shopId, s.name, i, s.kind],
    );
  }
}

export async function readStages(c: Ctx): Promise<RecruitStage[]> {
  const rows = await c.sql.query<{ id: number; name: string; sort_order: number; kind: StageKind }>(
    `select id, name, sort_order, kind from recruit_stage where shop_id = $1 order by sort_order, id`,
    [c.shopId],
  );
  return rows.map((r) => ({ id: r.id, name: r.name, sortOrder: r.sort_order, kind: r.kind }));
}

type JobRow = {
  id: number; title: string; department: string; location: string; state: string; remote: string; employment_type: string;
  pay_min: string | null; pay_max: string | null; show_pay: boolean; description: string; status: string;
  owner_employee_id: number | null; owner_name: string | null; interviewers: number[] | null;
  posted_at: string | null; closes_at: string | null; is_demo: boolean;
};

export async function readJobs(c: Ctx, onlyId?: number): Promise<RecruitJob[]> {
  const rows = await c.sql.query<JobRow>(
    `select j.id, j.title, j.department, j.location, j.state, j.remote, j.employment_type, j.pay_min::text, j.pay_max::text, j.show_pay,
            j.description, j.status, j.owner_employee_id, e.name as owner_name,
            coalesce((select array_agg(i.employee_id order by i.employee_id) from recruit_job_interviewer i where i.job_id = j.id), '{}') as interviewers,
            j.posted_at::text, j.closes_at::text, j.is_demo
       from recruit_job j
       left join employees e on e.id = j.owner_employee_id and e.shop_id = j.shop_id
      where j.shop_id = $1 and ($2::int is null or j.id = $2)
      order by case j.status when 'open' then 0 when 'draft' then 1 else 2 end, j.created_at desc`,
    [c.shopId, onlyId ?? null],
  );
  const jobs: RecruitJob[] = rows.map((r) => ({
    id: r.id,
    title: r.title,
    department: r.department,
    location: r.location,
    state: US_STATE_CODES.includes(r.state) ? r.state : "",
    remote: (REMOTE_KINDS.includes(r.remote as RemoteKind) ? r.remote : "onsite") as RemoteKind,
    employmentType: (EMPLOYMENT_TYPES.includes(r.employment_type as EmploymentType) ? r.employment_type : "full_time") as EmploymentType,
    payMin: r.pay_min == null ? null : Number(r.pay_min),
    payMax: r.pay_max == null ? null : Number(r.pay_max),
    showPay: Boolean(r.show_pay),
    description: r.description,
    status: r.status as JobStatus,
    ownerEmployeeId: r.owner_employee_id,
    ownerName: r.owner_name ?? "",
    interviewerIds: (r.interviewers ?? []).map(Number),
    postedAt: r.posted_at,
    closesAt: r.closes_at,
    isDemo: r.is_demo,
  }));
  return jobs.filter((j) => canSeeJob(c.role, c.employeeId, j)).map((j) => redactForRole(c.role, j));
}

async function people(c: Ctx): Promise<{ id: number; name: string }[]> {
  if (c.role === "interviewer") return [];
  return c.sql.query<{ id: number; name: string }>(
    `select id, name from employees where shop_id = $1 and active = true order by name`,
    [c.shopId],
  );
}

export type RecruitView = {
  ready: boolean;
  role: RecruitRole;
  employeeId: number;
  feedAdmin: boolean;
  jobs: RecruitJob[];
  stages: RecruitStage[];
  people: { id: number; name: string }[];
};

export const getRecruit = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<RecruitView> => {
    const c = await ctx(context.userId);
    if (!c.ready) return { ready: false, role: c.role, employeeId: c.employeeId, feedAdmin: c.feedAdmin, jobs: [], stages: [], people: [] };
    await ensureStages(c);
    const [jobs, stages, ppl] = await Promise.all([readJobs(c), readStages(c), people(c)]);
    return { ready: true, role: c.role, employeeId: c.employeeId, feedAdmin: c.feedAdmin, jobs, stages, people: ppl };
  });

const JobFields = z.object({
  title: z.string().max(160),
  department: z.string().max(120).default(""),
  location: z.string().max(160).default(""),
  state: z.string().max(2).default(""),
  remote: z.enum(REMOTE_KINDS).default("onsite"),
  employmentType: z.enum(EMPLOYMENT_TYPES).default("full_time"),
  payMin: z.number().nullable().default(null),
  payMax: z.number().nullable().default(null),
  showPay: z.boolean().default(false),
  description: z.string().max(20000).default(""),
  closesAt: z.string().max(10).nullable().default(null),
  ownerEmployeeId: z.number().int().positive().nullable().default(null),
  interviewerIds: z.array(z.number().int().positive()).max(50).default([]),
});

async function inShop(c: Ctx, ids: number[]): Promise<boolean> {
  if (ids.length === 0) return true;
  const r = await c.sql.query<{ n: number }>(
    `select count(*)::int as n from employees where shop_id = $1 and id = any($2::int[])`,
    [c.shopId, ids],
  );
  return (r[0]?.n ?? 0) === new Set(ids).size;
}

async function saveInterviewers(c: Ctx, jobId: number, ids: number[]) {
  await c.sql.query(`delete from recruit_job_interviewer where job_id = $1`, [jobId]);
  for (const id of new Set(ids)) {
    await c.sql.query(`insert into recruit_job_interviewer (job_id, employee_id) values ($1, $2) on conflict do nothing`, [jobId, id]);
  }
}

export const saveRecruitJob = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .inputValidator(JobFields.extend({ id: z.number().int().positive().nullable().default(null) }))
  .handler(async ({ context, data }): Promise<RecruitJob> => {
    const c = await writable(context.userId);
    const bad = validateJob(data);
    if (bad) throw new Error(bad);
    // Hiring managers always own the jobs they make; only admins pick another owner.
    let owner = c.role === "admin" ? data.ownerEmployeeId : c.employeeId || null;
    if (!(await inShop(c, [...(owner ? [owner] : []), ...data.interviewerIds]))) throw new Error("Pick people from this company.");
    let id = data.id;
    if (id) {
      const [cur] = await readJobs(c, id);
      if (!cur || !canEditJob(c.role, c.employeeId, cur)) throw new Error("You can't change that job.");
      if (c.role !== "admin") owner = cur.ownerEmployeeId;
      await c.sql.query(
        `update recruit_job set title=$3, department=$4, location=$5, employment_type=$6, pay_min=$7, pay_max=$8,
                description=$9, closes_at=$10, owner_employee_id=$11, show_pay=$12, state=$13, remote=$14, updated_at=now()
          where id=$1 and shop_id=$2`,
        [id, c.shopId, data.title.trim(), data.department.trim(), data.location.trim(), data.employmentType,
          data.payMin, data.payMax, data.description, data.closesAt || null, owner, data.showPay, data.state, data.remote],
      );
    } else {
      if (!canCreateJob(c.role)) throw new Error("Only Recruit Admins and Hiring Managers can add jobs.");
      const r = await c.sql.query<{ id: number }>(
        `insert into recruit_job (shop_id, title, department, location, employment_type, pay_min, pay_max, description, closes_at, owner_employee_id, created_by, show_pay, state, remote)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) returning id`,
        [c.shopId, data.title.trim(), data.department.trim(), data.location.trim(), data.employmentType,
          data.payMin, data.payMax, data.description, data.closesAt || null, owner, context.userId, data.showPay, data.state, data.remote],
      );
      id = r[0]!.id;
    }
    await saveInterviewers(c, id, data.interviewerIds);
    await noteChange(context.userId, "recruit", `{who} ${data.id ? "updated" : "added"} the job ${data.title.trim()}.`);
    const [out] = await readJobs(c, id);
    if (!out) throw new Error("Saved, but you can no longer see that job.");
    return out;
  });

export const setRecruitJobStatus = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .inputValidator(z.object({ id: z.number().int().positive(), status: z.enum(JOB_STATUSES) }))
  .handler(async ({ context, data }): Promise<RecruitJob> => {
    const c = await writable(context.userId);
    const [cur] = await readJobs(c, data.id);
    if (!cur || !canEditJob(c.role, c.employeeId, cur)) throw new Error("You can't change that job.");
    if (!canMoveStatus(cur.status, data.status)) throw new Error(`A ${cur.status} job can't go back to ${data.status}.`);
    await c.sql.query(
      `update recruit_job set status=$3, updated_at=now(),
              posted_at = case when $3 = 'open' and posted_at is null then now() else posted_at end,
              closed_at = case when $3 = 'closed' then now() else null end
        where id=$1 and shop_id=$2`,
      [data.id, c.shopId, data.status],
    );
    await noteChange(context.userId, "recruit", `{who} set ${cur.title} to ${data.status}.`);
    const [out] = await readJobs(c, data.id);
    return out!;
  });

export const deleteRecruitJob = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .inputValidator(z.object({ id: z.number().int().positive() }))
  .handler(async ({ context, data }): Promise<{ ok: true }> => {
    const c = await writable(context.userId);
    const [cur] = await readJobs(c, data.id);
    if (!cur || !canEditJob(c.role, c.employeeId, cur)) throw new Error("You can't delete that job.");
    if (cur.status !== "draft") throw new Error("Only draft jobs can be deleted. Close it instead.");
    await c.sql.query(`delete from recruit_job where id=$1 and shop_id=$2 and status='draft'`, [data.id, c.shopId]);
    await noteChange(context.userId, "recruit", `{who} deleted the draft job ${cur.title}.`);
    return { ok: true };
  });

export const saveRecruitStages = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .inputValidator(
    z.object({
      stages: z.array(z.object({ id: z.number().int().positive().nullable(), name: z.string().max(60), kind: z.enum(["active", "hired", "rejected"]) })).max(20),
    }),
  )
  .handler(async ({ context, data }): Promise<RecruitStage[]> => {
    const c = await writable(context.userId);
    if (!canManageStages(c.role)) throw new Error("Only a Recruit Admin can change hiring stages.");
    const bad = validateStages(data.stages);
    if (bad) throw new Error(bad);
    // Validate first, then write in an order that never leaves a company without its stages
    // (add/rename, then drop the removed ones).
    // Park names first so renames that swap two names don't trip the unique key.
    await c.sql.query(`update recruit_stage set name = '~' || id::text where shop_id=$1`, [c.shopId]);
    const ids: number[] = [];
    for (const [i, s] of data.stages.entries()) {
      if (s.id) {
        await c.sql.query(`update recruit_stage set name=$3, sort_order=$4, kind=$5 where id=$1 and shop_id=$2`, [s.id, c.shopId, s.name.trim(), i, s.kind]);
        ids.push(s.id);
      } else {
        const r = await c.sql.query<{ id: number }>(
          `insert into recruit_stage (shop_id, name, sort_order, kind) values ($1,$2,$3,$4) returning id`,
          [c.shopId, s.name.trim(), i, s.kind],
        );
        ids.push(r[0]!.id);
      }
    }
    await c.sql.query(`delete from recruit_stage where shop_id=$1 and not (id = any($2::int[]))`, [c.shopId, ids]);
    await noteChange(context.userId, "recruit", `{who} updated the hiring stages.`);
    return readStages(c);
  });
