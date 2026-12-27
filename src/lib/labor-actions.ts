/**
 * Shop-scoped labor reads and writes. Another shop's id is refused.
 * bypass on the scope is ignored: this module never reads across shops.
 */
import type { Query } from "./accounting-core.ts";
import { JOB_NOT_IN_SHOP_MESSAGE } from "./job-guard-core.ts";
import { guardFieldJobAccess, type ShopActor } from "./job-shop-actions.ts";
import {
  DEFAULT_CAPACITY,
  LABOR_CAPACITY_ONLY,
  LABOR_CODE_ARCHIVED,
  LABOR_CODE_JOB,
  LABOR_DUPLICATE,
  LABOR_DAYS,
  LABOR_GONE,
  LABOR_PERSON_SHOP,
  LABOR_VIEW_ONLY,
  PERSON_KIND,
  assertRange,
  buildUtilization,
  buildVariance,
  canEditLabor,
  canEditLaborCapacity,
  laborViewFrom,
  viewWindow,
  parseAllocation,
  parseDayHours,
  parseNote,
  parseWeekdays,
  weekdaysText,
  type Capacity,
  type ClockRow,
  type LaborPerson,
  type LaborSpan,
  type UtilModel,
  type VarianceJob,
  type VarianceRow,
} from "./labor-core.ts";

export type LaborScope = { shopId: string; users: readonly string[] };

export type LaborCode = { id: number; fieldJobId: number; code: string; description: string };

export type LaborJob = VarianceJob & { client: string };

export type LaborDesk = {
  ready: boolean;
  canEdit: boolean;
  canEditCapacity: boolean;
  viewerEmployeeId: number | null;
  capacity: Capacity;
  people: LaborPerson[];
  jobs: LaborJob[];
  codes: LaborCode[];
  assignments: LaborSpan[];
};

const EMPTY: LaborDesk = {
  ready: false,
  canEdit: false,
  canEditCapacity: false,
  viewerEmployeeId: null,
  capacity: DEFAULT_CAPACITY,
  people: [],
  jobs: [],
  codes: [],
  assignments: [],
};

async function laborReady(q: Query): Promise<boolean> {
  const rows = await q<{ t: string | null }>(`select to_regclass('resource_assignments')::text as t`);
  return Boolean(rows[0]?.t);
}

export async function readCapacity(q: Query, shopId: string): Promise<Capacity> {
  const cols = await q<{ c: string | null }>(
    `select column_name as c from information_schema.columns
      where table_name = 'time_shop_settings' and column_name = 'labor_day_hours' limit 1`,
  );
  if (!cols[0]?.c) return { ...DEFAULT_CAPACITY, weekdays: [...DEFAULT_CAPACITY.weekdays] };
  const rows = await q<{ hours: string | number | null; days: string | null }>(
    `select labor_day_hours::text as hours, labor_weekdays as days from time_shop_settings where shop_id = $1`,
    [shopId],
  );
  if (!rows[0]) return { ...DEFAULT_CAPACITY, weekdays: [...DEFAULT_CAPACITY.weekdays] };
  return { dayHours: parseDayHours(rows[0].hours), weekdays: parseWeekdays(rows[0].days) };
}

async function loadPeople(q: Query, shopId: string): Promise<LaborPerson[]> {
  const hasRecords = Boolean(
    (await q<{ t: string | null }>(`select to_regclass('employee_records')::text as t`))[0]?.t,
  );
  const hasRoles = Boolean((await q<{ t: string | null }>(`select to_regclass('shop_roles')::text as t`))[0]?.t);
  const title = hasRecords ? `coalesce(er.title, '')` : `''`;
  const label = hasRoles ? `coalesce(nullif(sr.label, ''), e.role)` : `e.role`;
  const joins = [
    hasRoles ? `left join shop_roles sr on sr.shop_id = e.shop_id and sr.slug = e.role` : "",
    hasRecords ? `left join employee_records er on er.employee_id = e.id` : "",
  ]
    .filter(Boolean)
    .join("\n");
  const rows = await q<{
    id: number;
    user_id: string | null;
    name: string;
    role: string;
    role_label: string;
    title: string;
  }>(
    `select e.id, e.user_id, e.name, e.role, ${label} as role_label, ${title} as title
       from employees e
       ${joins}
      where e.shop_id = $1 and e.active = true
      order by e.name, e.id`,
    [shopId],
  );
  return rows.map((r) => ({
    employeeId: Number(r.id),
    userId: r.user_id,
    name: r.name,
    role: r.role,
    roleLabel: r.role_label || r.role,
    title: r.title || "",
  }));
}

async function loadJobs(q: Query, scope: LaborScope): Promise<LaborJob[]> {
  const rows = await q<{ id: number; number: string; name: string; client: string }>(
    `select id, number, name, client
       from field_jobs
      where shop_id = $1 or user_id = any($2::text[])
      order by number, id`,
    [scope.shopId, [...scope.users]],
  );
  return rows.map((r) => ({ id: Number(r.id), number: r.number, name: r.name, client: r.client ?? "" }));
}

async function loadCodes(q: Query, jobIds: number[]): Promise<LaborCode[]> {
  if (!jobIds.length) return [];
  const ready = Boolean((await q<{ t: string | null }>(`select to_regclass('job_cost_codes')::text as t`))[0]?.t);
  if (!ready) return [];
  const rows = await q<{ id: number; field_job_id: number; code: string; description: string }>(
    `select id, field_job_id, code, description
       from job_cost_codes
      where field_job_id = any($1::int[]) and active = true
      order by field_job_id, sort_order, id`,
    [jobIds],
  );
  return rows.map((r) => ({
    id: Number(r.id),
    fieldJobId: Number(r.field_job_id),
    code: r.code,
    description: r.description ?? "",
  }));
}

async function loadSpans(q: Query, shopId: string, start: string, end: string): Promise<LaborSpan[]> {
  const rows = await q<{
    id: number;
    employee_id: number;
    field_job_id: number;
    job_number: string;
    job_name: string;
    cost_code_id: number | null;
    cost_code: string | null;
    cost_active: boolean | null;
    start_date: string;
    end_date: string;
    allocation_pct: number;
    note: string;
    is_test: boolean;
  }>(
    `select a.id, a.employee_id, a.field_job_id, j.number as job_number, j.name as job_name,
            a.cost_code_id, c.code as cost_code, c.active as cost_active,
            to_char(a.start_date, 'YYYY-MM-DD') as start_date,
            to_char(a.end_date, 'YYYY-MM-DD') as end_date,
            a.allocation_pct, a.note, a.is_test
       from resource_assignments a
       join field_jobs j on j.id = a.field_job_id
       left join job_cost_codes c on c.id = a.cost_code_id
      where a.shop_id = $1
        and a.resource_kind = 'person'
        and a.end_date >= $2::date
        and a.start_date <= $3::date
        and (j.shop_id = $1 or j.user_id in (select user_id from employees where shop_id = $1 and user_id is not null))
      order by a.start_date, a.id`,
    [shopId, start, end],
  );
  return rows.map((r) => ({
    id: Number(r.id),
    employeeId: Number(r.employee_id),
    fieldJobId: Number(r.field_job_id),
    jobNumber: r.job_number,
    jobName: r.job_name,
    costCodeId: r.cost_code_id == null ? null : Number(r.cost_code_id),
    costCode: r.cost_code ?? "",
    costCodeActive: r.cost_code_id == null || r.cost_active == null ? true : Boolean(r.cost_active),
    start: String(r.start_date).slice(0, 10),
    end: String(r.end_date).slice(0, 10),
    allocationPct: Number(r.allocation_pct),
    note: r.note ?? "",
    isTest: Boolean(r.is_test),
  }));
}

export async function laborDeskFor(
  q: Query,
  me: ShopActor,
  scope: LaborScope,
  viewerEmployeeId: number | null,
  start: string,
  end: string,
  parts: { jobs?: boolean; codes?: boolean } = {},
): Promise<LaborDesk> {
  assertRange(start, end);
  if (!(await laborReady(q))) return { ...EMPTY, canEdit: canEditLabor(me), canEditCapacity: canEditLaborCapacity(me) };
  // The board editor needs every active code. The heat map and the variance
  // do not, and a shop with a long job history makes that list the slow part.
  const wantJobs = parts.jobs !== false;
  const wantCodes = wantJobs && parts.codes !== false;
  const [capacity, people, jobs] = await Promise.all([
    readCapacity(q, scope.shopId),
    loadPeople(q, scope.shopId),
    wantJobs ? loadJobs(q, scope) : Promise.resolve([]),
  ]);
  const [codes, assignments, pto] = await Promise.all([
    wantCodes ? loadCodes(q, jobs.map((j) => j.id)) : Promise.resolve([]),
    loadSpans(q, scope.shopId, start, end),
    loadPtoSpans(q, scope.shopId, start, end),
  ]);
  return {
    ready: true,
    canEdit: canEditLabor(me),
    canEditCapacity: canEditLaborCapacity(me),
    viewerEmployeeId,
    capacity,
    people,
    jobs,
    codes,
    assignments: [...assignments, ...pto],
  };
}

async function loadPtoSpans(q: Query, shopId: string, start: string, end: string): Promise<LaborSpan[]> {
  const ready = await q<{ t: string | null }>(`select to_regclass('public.pto_requests')::text as t`);
  if (!ready[0]?.t) return [];
  const rows = await q<{ id: number; employee_id: number; start_date: string; end_date: string }>(
    `select id, employee_id, start_date::text as start_date, end_date::text as end_date
       from pto_requests
      where shop_id = $1 and status = 'approved'
        and end_date >= $2::date and start_date <= $3::date`,
    [shopId, start, end],
  );
  return rows.map((row) => ({
    id: -Number(row.id),
    employeeId: Number(row.employee_id),
    fieldJobId: 0,
    jobNumber: "PTO",
    jobName: "Vacation",
    costCodeId: null,
    costCode: "",
    costCodeActive: true,
    start: String(row.start_date).slice(0, 10),
    end: String(row.end_date).slice(0, 10),
    allocationPct: 0,
    note: "",
    isTest: false,
    pto: true,
  }));
}

export async function laborUtilFor(
  q: Query,
  me: ShopActor,
  scope: LaborScope,
  today: string,
  choice?: { weeks?: number | null; months?: number | null },
): Promise<{ ready: boolean; capacity: Capacity; canEditCapacity: boolean; model: UtilModel | null }> {
  assertRange(today, today);
  const view = laborViewFrom(choice ?? {});
  const { start, end } = viewWindow(today, view);
  assertRange(start, end);
  const desk = await laborDeskFor(q, me, scope, null, start, end, { jobs: false, codes: false });
  if (!desk.ready) return { ready: false, capacity: desk.capacity, canEditCapacity: desk.canEditCapacity, model: null };
  return {
    ready: true,
    capacity: desk.capacity,
    canEditCapacity: desk.canEditCapacity,
    model: buildUtilization(desk.people, desk.assignments, today, desk.capacity, view),
  };
}

async function loadClocks(q: Query, scope: LaborScope, jobIds: Set<number>, start: string, end: string): Promise<ClockRow[]> {
  const ready = Boolean((await q<{ t: string | null }>(`select to_regclass('time_segments')::text as t`))[0]?.t);
  if (!ready || !scope.users.length) return [];
  const hasField = Boolean(
    (
      await q<{ c: string | null }>(
        `select column_name as c from information_schema.columns
          where table_name = 'time_segments' and column_name = 'field_job_id' limit 1`,
      )
    )[0]?.c,
  );
  const field = hasField ? `field_job_id` : `null::int as field_job_id`;
  const rows = await q<{ user_id: string; field_job_id: number | null; work_date: string; hours: number }>(
    `select user_id, ${field}, to_char(work_date, 'YYYY-MM-DD') as work_date, hours
       from time_segments
      where user_id = any($1::text[])
        and work_date >= $2::date
        and work_date <= $3::date`,
    [[...scope.users], start, end],
  );
  return rows.map((r) => {
    const jobId = r.field_job_id == null ? null : Number(r.field_job_id);
    return {
      userId: r.user_id,
      fieldJobId: jobId != null && jobIds.has(jobId) ? jobId : null,
      workDate: String(r.work_date).slice(0, 10),
      hours: Number(r.hours) || 0,
    };
  });
}

export async function laborVarianceFor(
  q: Query,
  me: ShopActor,
  scope: LaborScope,
  start: string,
  end: string,
): Promise<{ ready: boolean; people: VarianceRow[]; jobs: VarianceRow[] }> {
  assertRange(start, end);
  if (!(await laborReady(q))) return { ready: false, people: [], jobs: [] };
  const desk = await laborDeskFor(q, me, scope, null, start, end, { codes: false });
  const jobIds = new Set(desk.jobs.map((j) => j.id));
  const clocks = await loadClocks(q, scope, jobIds, start, end);
  const model = buildVariance(desk.people, desk.assignments, clocks, desk.jobs, start, end, desk.capacity);
  return { ready: true, ...model };
}

function assertEditor(me: ShopActor) {
  if (!canEditLabor(me)) throw new Error(LABOR_VIEW_ONLY);
}

async function personOnShop(q: Query, scope: LaborScope, employeeId: number): Promise<void> {
  const rows = await q<{ shop_id: string; active: boolean }>(
    `select shop_id, active from employees where id = $1`,
    [employeeId],
  );
  if (!rows[0] || rows[0].shop_id !== scope.shopId || rows[0].active === false) throw new Error(LABOR_PERSON_SHOP);
}

async function codeOnJob(q: Query, fieldJobId: number, costCodeId: number | null, keepId: number | null): Promise<void> {
  if (costCodeId == null) return;
  const rows = await q<{ field_job_id: number; active: boolean | null }>(
    `select field_job_id, active from job_cost_codes where id = $1`,
    [costCodeId],
  );
  if (!rows[0] || Number(rows[0].field_job_id) !== fieldJobId) throw new Error(LABOR_CODE_JOB);
  if (rows[0].active === false && costCodeId !== keepId) throw new Error(LABOR_CODE_ARCHIVED);
}

async function jobIsTest(q: Query, fieldJobId: number): Promise<boolean> {
  const rows = await q<{ is_test: boolean }>(
    `select coalesce((to_jsonb(f) ->> 'is_test')::boolean, false) as is_test from field_jobs f where id = $1`,
    [fieldJobId],
  );
  return Boolean(rows[0]?.is_test);
}

export type SaveAssignment = {
  id?: number;
  employeeId: number;
  fieldJobId: number;
  costCodeId?: number | null;
  start: string;
  end: string;
  allocationPct: number;
  note?: string;
};

export async function saveAssignmentFor(
  q: Query,
  me: ShopActor,
  scope: LaborScope,
  userId: string,
  input: SaveAssignment,
): Promise<number> {
  assertEditor(me);
  assertRange(input.start, input.end, 800);
  const pct = parseAllocation(input.allocationPct);
  const note = parseNote(input.note ?? "");
  const costCodeId = input.costCodeId ?? null;
  let keepCode: number | null = null;
  if (input.id) {
    const own = await q<{ id: number; cost_code_id: number | null }>(
      `select id, cost_code_id from resource_assignments where id = $1 and shop_id = $2 and resource_kind = $3`,
      [input.id, scope.shopId, PERSON_KIND],
    );
    if (!own[0]) throw new Error(LABOR_GONE);
    keepCode = own[0].cost_code_id == null ? null : Number(own[0].cost_code_id);
  }
  await personOnShop(q, scope, input.employeeId);
  await guardFieldJobAccess(q, me, { shopId: scope.shopId, users: scope.users, bypass: false }, input.fieldJobId, "shop");
  await codeOnJob(q, input.fieldJobId, costCodeId, keepCode);
  // Same key as resource_assignments_lock_overlap. Held until the caller's
  // transaction ends, so the check and the write cannot both miss each other.
  await q(`select pg_advisory_xact_lock(hashtext($1), hashtext($2))`, [
    `resource_assignments:${scope.shopId}`,
    `${input.employeeId}:${input.fieldJobId}`,
  ]);
  const dupes = await q<{ id: number }>(
    `select id from resource_assignments
      where shop_id = $1
        and resource_kind = 'person'
        and employee_id = $2
        and field_job_id = $3
        and start_date <= $5::date
        and end_date >= $4::date
        and ($6::int is null or id <> $6)
      limit 1`,
    [scope.shopId, input.employeeId, input.fieldJobId, input.start, input.end, input.id ?? null],
  );
  if (dupes[0]) throw new Error(LABOR_DUPLICATE);
  const isTest = await jobIsTest(q, input.fieldJobId);
  try {
    if (input.id) {
      const rows = await q<{ id: number }>(
        `update resource_assignments
            set employee_id = $3, field_job_id = $4, cost_code_id = $5,
                start_date = $6, end_date = $7, allocation_pct = $8, note = $9,
                is_test = $10, updated_by = $11, updated_at = now()
          where id = $1 and shop_id = $2 and resource_kind = 'person'
          returning id`,
        [input.id, scope.shopId, input.employeeId, input.fieldJobId, costCodeId, input.start, input.end, pct, note, isTest, userId],
      );
      if (!rows[0]) throw new Error(LABOR_GONE);
      return Number(rows[0].id);
    }
    const rows = await q<{ id: number }>(
      `insert into resource_assignments (
         shop_id, resource_kind, employee_id, field_job_id, cost_code_id,
         start_date, end_date, allocation_pct, note, is_test, created_by, updated_by
       ) values ($1, 'person', $2, $3, $4, $5, $6, $7, $8, $9, $10, $10)
       returning id`,
      [scope.shopId, input.employeeId, input.fieldJobId, costCodeId, input.start, input.end, pct, note, isTest, userId],
    );
    return Number(rows[0].id);
  } catch (err) {
    if (err instanceof Error && err.message === LABOR_GONE) throw err;
    if (isOverlapConflict(err)) throw new Error(LABOR_DUPLICATE);
    throw err;
  }
}

function isOverlapConflict(err: unknown): boolean {
  const code = err && typeof err === "object" && "code" in err ? String((err as { code?: string }).code ?? "") : "";
  const constraint =
    err && typeof err === "object" && "constraint" in err
      ? String((err as { constraint?: string }).constraint ?? "")
      : "";
  const message = err instanceof Error ? err.message : String(err);
  const blob = `${code} ${constraint} ${message}`;
  return /resource_assignments_overlap|resource_assignments_no_overlap/i.test(blob) || code === "23P01";
}

export async function deleteAssignmentFor(q: Query, me: ShopActor, scope: LaborScope, id: number): Promise<void> {
  assertEditor(me);
  const rows = await q<{ id: number }>(
    `delete from resource_assignments where id = $1 and shop_id = $2 and resource_kind = 'person' returning id`,
    [id, scope.shopId],
  );
  if (!rows[0]) throw new Error(LABOR_GONE);
}

export async function saveCapacityFor(q: Query, me: ShopActor, scope: LaborScope, dayHours: number, weekdays: number[]): Promise<Capacity> {
  if (!canEditLaborCapacity(me)) throw new Error(LABOR_CAPACITY_ONLY);
  const hours = Number(dayHours);
  if (!Number.isFinite(hours) || hours <= 0 || hours > 24) throw new Error("Hours per day must be between 0 and 24.");
  const storedHours = Math.round(hours * 100) / 100;
  const days = [...new Set(weekdays.filter((n) => n >= 1 && n <= 7))].sort((a, b) => a - b);
  if (!days.length) throw new Error(LABOR_DAYS);
  if (!(await q<{ t: string | null }>(`select to_regclass('time_shop_settings')::text as t`))[0]?.t) {
    throw new Error("Labor capacity turns on with the next release.");
  }
  await q(
    `insert into time_shop_settings (shop_id, labor_day_hours, labor_weekdays)
     values ($1, $2, $3)
     on conflict (shop_id) do update
       set labor_day_hours = excluded.labor_day_hours,
           labor_weekdays = excluded.labor_weekdays`,
    [scope.shopId, storedHours, weekdaysText(days)],
  );
  return { dayHours: storedHours, weekdays: days };
}

export { JOB_NOT_IN_SHOP_MESSAGE };
