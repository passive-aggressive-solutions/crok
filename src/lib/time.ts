import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { shopAccessFor, shopIdFor, type MyAccess } from "@/lib/access";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql, type Sql } from "@/lib/db";
import { requireTables } from "@/lib/schema-ready";
import { localCalendarDay } from "@/lib/clock-time";
import { noteChange } from "@/lib/changelog";
import { DECISION_RESET } from "@/lib/approvals-core";
import { timesheetApprovalsOn as approvalsOn, timesheetWeekStatus, type Query } from "@/lib/approvals-settings";
import { complementHours, dropHoursFor, shiftOrder } from "@/lib/shift-hours";
import { codesForJob, costCodesReady } from "@/lib/cost-codes";
import { checkTimeCostCode } from "@/lib/cost-codes-core";
import { bypassesShopFilter, fieldJobOnShop, projectOnShop, JOB_NOT_IN_SHOP_MESSAGE } from "@/lib/job-guard-core";
import { canEditShopTime, readShopTime, weekStartOf, writeShopTime, type ShopTime } from "@/lib/time-shop";
import { deviceDayAllowed, DEVICE_CLOCK_AHEAD, isoDay, weekHasEnded, WEEK_STILL_OPEN, weekPayTotals } from "@/lib/time-week";
import { routingLinkFromInput } from "@/lib/manufacturing/routing-core";
import { assertRoutingBooking, writeRoutingColumns } from "@/lib/manufacturing/time-link";

export type TimeCode = { id: number; code: number; name: string; active: boolean };
export type TimeTarget = {
  key: string;
  id: number;
  number: string;
  name: string;
  client: string;
  kind: "job" | "proposal" | "task";
};
export type TimeHoliday = {
  id: number;
  key: string;
  onDate: string;
  name: string;
  official: boolean;
  note: string;
};
export type TimePerson = { userId: string; name: string };
export type TimeSegment = {
  id: number;
  userId: string;
  workDate: string;
  inMin: number | null;
  outMin: number | null;
  hours: number;
  pay: "straight" | "ot";
  charge: "job" | "proposal" | "task";
  projectId: number | null;
  fieldJobId: number | null;
  taskId: number | null;
  targetKey: string | null;
  projectLabel: string | null;
  codeId: number;
  code: number;
  codeName: string;
  /** Job cost code id and the code text as saved (snapshot); null/"" when none. */
  costCodeId: number | null;
  costCode: string;
  /** On the job's TBD default: must be recoded before the week can be submitted. */
  costCodeIsDefault: boolean;
  note: string;
  /** Set only when this punch was booked on a work-order step. Null leaves payroll alone. */
  workOrderId: number | null;
  routingStepId: number | null;
  routingLabel: string;
};

const SEED_TASKS: { code: number; name: string }[] = [
  { code: 100, name: "General conditions" },
  { code: 110, name: "Mobilization" },
  { code: 120, name: "Layout" },
  { code: 130, name: "Supervision" },
  { code: 140, name: "Field labor" },
  { code: 150, name: "Shop labor" },
  { code: 160, name: "Material handling" },
  { code: 170, name: "Prefab" },
  { code: 180, name: "Cleanup" },
  { code: 190, name: "Punch list" },
  { code: 200, name: "Travel" },
  { code: 210, name: "Safety" },
  { code: 220, name: "Meetings" },
  { code: 230, name: "Training" },
  { code: 240, name: "Warranty" },
  { code: 250, name: "Commissioning" },
  { code: 260, name: "Closeout" },
];

function isoDate(year: number, month: number, day: number) {
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function nthWeekday(year: number, month: number, weekday: number, n: number) {
  const first = new Date(Date.UTC(year, month - 1, 1));
  const delta = (weekday - first.getUTCDay() + 7) % 7;
  return isoDate(year, month, 1 + delta + (n - 1) * 7);
}

function lastWeekday(year: number, month: number, weekday: number) {
  const last = new Date(Date.UTC(year, month, 0));
  const delta = (last.getUTCDay() - weekday + 7) % 7;
  return isoDate(year, month, last.getUTCDate() - delta);
}

function weekdayName(iso: string) {
  return ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"][
    new Date(`${iso}T12:00:00Z`).getUTCDay()
  ];
}

function observe(iso: string) {
  const day = new Date(`${iso}T12:00:00Z`).getUTCDay();
  if (day === 6) return { on: addDays(iso, -1), note: `Observed. Official date is ${weekdayName(iso)}, ${iso}.` };
  if (day === 0) return { on: addDays(iso, 1), note: `Observed. Official date is ${weekdayName(iso)}, ${iso}.` };
  return { on: iso, note: "Official US holiday." };
}

function federalHolidays(year: number) {
  const fixed: { slug: string; name: string; on: string }[] = [
    { slug: "new-year", name: "New Year's Day", on: isoDate(year, 1, 1) },
    { slug: "mlk", name: "Martin Luther King Jr. Day", on: nthWeekday(year, 1, 1, 3) },
    { slug: "presidents", name: "Washington's Birthday", on: nthWeekday(year, 2, 1, 3) },
    { slug: "memorial", name: "Memorial Day", on: lastWeekday(year, 5, 1) },
    { slug: "juneteenth", name: "Juneteenth", on: isoDate(year, 6, 19) },
    { slug: "independence", name: "Independence Day", on: isoDate(year, 7, 4) },
    { slug: "labor", name: "Labor Day", on: nthWeekday(year, 9, 1, 1) },
    { slug: "columbus", name: "Columbus Day", on: nthWeekday(year, 10, 1, 2) },
    { slug: "veterans", name: "Veterans Day", on: isoDate(year, 11, 11) },
    { slug: "thanksgiving", name: "Thanksgiving", on: nthWeekday(year, 11, 4, 4) },
    { slug: "christmas", name: "Christmas Day", on: isoDate(year, 12, 25) },
  ];
  return fixed.map((row) => {
    const seen = observe(row.on);
    return { key: `us-${year}-${row.slug}`, name: row.name, onDate: seen.on, note: seen.note, official: true };
  });
}

const SEED_CODES: { code: number; name: string }[] = [
  { code: 10, name: "Shop" },
  { code: 20, name: "Estimating" },
  { code: 30, name: "Engineering" },
  { code: 40, name: "Field" },
  { code: 50, name: "Supervision" },
  { code: 60, name: "Travel" },
  { code: 70, name: "Safety" },
  { code: 80, name: "Training" },
];

const TZ = "America/New_York";

export function todayIso(now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: TZ,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

export function nowMinutes(now = new Date()): number {
  const bag = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone: TZ,
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(now)
      .map((p) => [p.type, p.value]),
  );
  return Number(bag.hour) * 60 + Number(bag.minute);
}

export function mondayOf(iso: string): string {
  return weekStartOf(iso, "Monday");
}

export function addDays(iso: string, n: number): string {
  const [y, m, d] = iso.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + n));
  return dt.toISOString().slice(0, 10);
}

export function snapQuarter(min: number): number {
  const snapped = Math.round(min / 15) * 15;
  if (snapped >= 24 * 60) return 24 * 60 - 15;
  if (snapped < 0) return 0;
  return snapped;
}

export function quarterHours(): { value: string; label: string }[] {
  const out: { value: string; label: string }[] = [];
  for (let min = 0; min < 24 * 60; min += 15) {
    const h = Math.floor(min / 60);
    const m = min % 60;
    const value = `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
    const h12 = h % 12 === 0 ? 12 : h % 12;
    out.push({ value, label: `${h12}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}` });
  }
  return out;
}

export function formatMin(min: number | null): string {
  if (min == null) return "";
  const h = Math.floor(min / 60);
  const m = min % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

export function parseMin(value: string): number | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(value.trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 23 || min > 59) return null;
  return h * 60 + min;
}

let ready = false;

async function ensure(sql: Sql) {
  if (ready) return;
  await requireTables(
    (text, params) => sql.query(text, params),
    ["time_codes", "time_segments", "time_tasks", "time_holidays", "time_weeks", "time_prefs", "time_shop_settings"],
    "Time",
  );
  const n = await sql.query<{ n: number }>(`select count(*)::int as n from time_codes`);
  if (Number(n[0]?.n ?? 0) === 0) {
    for (let i = 0; i < SEED_CODES.length; i++) {
      const row = SEED_CODES[i];
      await sql.query(
        `insert into time_codes (code, name, sort_order) values ($1, $2, $3) on conflict (code) do nothing`,
        [row.code, row.name, (i + 1) * 10],
      );
    }
  }
  const tasks = await sql.query<{ n: number }>(`select count(*)::int as n from time_tasks`);
  if (Number(tasks[0]?.n ?? 0) === 0) {
    for (let i = 0; i < SEED_TASKS.length; i++) {
      const row = SEED_TASKS[i];
      await sql.query(
        `insert into time_tasks (code, name, sort_order) values ($1, $2, $3) on conflict (code) do nothing`,
        [row.code, row.name, row.code],
      );
    }
  }
  const thisYear = Number(todayIso().slice(0, 4));
  for (let year = thisYear - 1; year <= thisYear + 2; year++) {
    for (const holiday of federalHolidays(year)) {
      await sql.query(
        `insert into time_holidays (holiday_key, on_date, name, official, note)
         values ($1, $2, $3, true, $4)
         on conflict (holiday_key) do nothing`,
        [holiday.key, holiday.onDate, holiday.name, holiday.note],
      );
    }
  }
  ready = true;
}

function canRun(me: MyAccess) {
  return me.isOwner || me.isDeveloper || (me.access.time ?? "none") !== "none";
}

function canAdmin(me: MyAccess) {
  return me.isOwner || me.isDeveloper || me.access.time === "admin";
}

type WeekState = { submittedAt: string | null; status: "" | "submitted" | "approved" | "rejected"; rejectReason: string };

/** The week's approval state. A rejected week is open again (not submitted) until it is resubmitted. */
async function shopWeek(sql: Sql, userId: string, anyDate: string) {
  const q: Query = (text, params) => sql.query(text, params);
  const rules = await readShopTime(q, await shopIdFor(userId));
  return { q, rules, start: weekStartOf(anyDate, rules.weekStart) };
}

async function weekState(sql: Sql, userId: string, anyDate: string): Promise<WeekState> {
  const { start, q } = await shopWeek(sql, userId, anyDate);
  if (!(await approvalsOn(q, await shopIdFor(userId)))) {
    const rows = await sql.query<{ submitted_at: string }>(
      `select submitted_at::text as submitted_at from time_weeks where user_id = $1 and week_start = $2`,
      [userId, start],
    );
    return { submittedAt: rows[0]?.submitted_at ?? null, status: rows[0] ? "submitted" : "", rejectReason: "" };
  }
  const rows = await sql.query<{ submitted_at: string; status: string; reject_reason: string }>(
    `select submitted_at::text as submitted_at, status, reject_reason from time_weeks where user_id = $1 and week_start = $2`,
    [userId, start],
  );
  const r = rows[0];
  if (!r) return { submittedAt: null, status: "", rejectReason: "" };
  const status = r.status === "approved" || r.status === "rejected" ? r.status : "submitted";
  return { submittedAt: status === "rejected" ? null : r.submitted_at, status, rejectReason: r.reject_reason || "" };
}

async function weekStamp(sql: Sql, userId: string, anyDate: string) {
  return (await weekState(sql, userId, anyDate)).submittedAt;
}

function readOnly(me: MyAccess) {
  return !me.isOwner && !me.isDeveloper && me.access.time === "view";
}

async function resolveUser(actor: string, requested?: string) {
  const me = await shopAccessFor(actor);
  if (!canRun(me)) throw new Error("Time is off for you.");
  const target = requested && requested !== actor ? requested : actor;
  if (target !== actor && !canAdmin(me)) throw new Error("You can only enter your own time.");
  if (target !== actor) {
    // A time admin works on their own shop's people only.
    const { shopUsersFor } = await import("@/lib/job-guard");
    const { users } = await shopUsersFor(actor);
    if (!users.includes(target)) throw new Error("That person is not on this shop.");
  }
  return { me, userId: target, admin: canAdmin(me), locked: readOnly(me) };
}

const dateZ = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export const getTimeDesk = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({ week: dateZ.optional(), userId: z.string().max(80).optional() }).parse(input ?? {}),
  )
  .handler(async ({ context, data }) => {
    const sql = await getSql();
    await ensure(sql);
    const { me, userId, admin, locked } = await resolveUser(context.userId, data.userId);
    const { start: weekStart } = await shopWeek(sql, userId, data.week || todayIso());
    const weekEnd = addDays(weekStart, 6);
    const codes = await sql.query<{ id: number; code: number; name: string; active: boolean }>(
      `select id, code, name, active from time_codes order by sort_order, code`,
    );
    const taskRows = await sql.query<{ id: number; code: number; name: string; active: boolean }>(
      `select id, code, name, active from time_tasks order by sort_order, code`,
    );
    // Job pick lists are this shop's jobs (user id or shop_id). Only the platform developer
    // skips the filter. Projects have no shop_id, so that bypass is what keeps their proposals.
    const { shopUsersFor } = await import("@/lib/job-guard");
    const { users: shopUsers, shopId } = await shopUsersFor(context.userId);
    const bypass = bypassesShopFilter(me);
    const projects = await sql.query<{ id: number; number: string; name: string; client: string; status: string }>(
      `select id, number, name, client, status from projects where ($1::boolean or user_id = any($2::text[])) order by id desc limit 500`,
      [bypass, shopUsers],
    );
    const fieldExists = await sql.query<{ name: string | null }>(`select to_regclass('public.field_jobs') as name`);
    const codesReadyForDesk = await costCodesReady(sql);
    const fieldJobs = fieldExists[0]?.name
      ? await sql.query<{ id: number; number: string; name: string; client: string }>(
          `select id, number, name, client from field_jobs where ($1::boolean or user_id = any($2::text[]) or shop_id = $3) order by id desc limit 500`,
          [bypass, shopUsers, shopId],
        )
      : [];
    const yearA = Number(weekStart.slice(0, 4));
    const yearB = Number(addDays(weekStart, 6).slice(0, 4));
    const yearStart = `${yearA - 1}-12-15`;
    const yearEnd = `${yearB + 1}-01-15`;
    const holidays = await sql.query<{
      id: number;
      holiday_key: string;
      on_date: string;
      name: string;
      official: boolean;
      note: string;
    }>(
      `select id, holiday_key, on_date::text, name, official, note
       from time_holidays
       where on_date between $1 and $2
       order by on_date, name`,
      [yearStart, yearEnd],
    );
    const segments = await sql.query<{
      id: number;
      user_id: string;
      work_date: string;
      in_min: number | null;
      out_min: number | null;
      hours: number;
      pay: string;
      charge: string;
      project_id: number | null;
      field_job_id: number | null;
      task_id: number | null;
      code_id: number;
      note: string;
      code: number;
      code_name: string;
      number: string | null;
      pname: string | null;
      fnumber: string | null;
      fname: string | null;
      tcode: number | null;
      tname: string | null;
      cost_code_id: number | null;
      cost_code: string;
      cost_code_default: boolean;
      work_order_id: string | number | null;
      routing_step_id: string | number | null;
      routing_label: string | null;
    }>(
      `select s.id, s.user_id, s.work_date::text, s.in_min, s.out_min, s.hours, s.pay, s.charge,
              s.project_id, s.field_job_id, s.task_id, s.code_id, s.note, c.code, c.name as code_name,
              p.number, p.name as pname, ${fieldExists[0]?.name ? "f.number as fnumber, f.name as fname" : "null::text as fnumber, null::text as fname"},
              t.code as tcode, t.name as tname,
              (to_jsonb(s) ->> 'cost_code_id')::int as cost_code_id, coalesce(to_jsonb(s) ->> 'cost_code', '') as cost_code,
              ${codesReadyForDesk ? `coalesce((select (to_jsonb(cc) ->> 'is_default')::boolean from job_cost_codes cc where cc.id = (to_jsonb(s) ->> 'cost_code_id')::int), false)` : "false"} as cost_code_default,
              (to_jsonb(s) ->> 'work_order_id')::bigint as work_order_id,
              (to_jsonb(s) ->> 'routing_step_id')::bigint as routing_step_id,
              (select coalesce(w.number, 'Draft') || ' · ' || rs.step_no::text || ' ' || rs.title
                 from work_order_routing_steps rs
                 join work_orders w on w.id = rs.work_order_id
                where rs.id = (to_jsonb(s) ->> 'routing_step_id')::bigint) as routing_label
       from time_segments s
       left join time_codes c on c.id = s.code_id
       left join projects p on p.id = s.project_id
       ${fieldExists[0]?.name ? "left join field_jobs f on f.id = s.field_job_id" : ""}
       left join time_tasks t on t.id = s.task_id
       where s.user_id = $1 and s.work_date between $2 and $3
       order by s.work_date, s.in_min nulls last, s.id`,
      [userId, weekStart, weekEnd],
    );
    let people: TimePerson[] = [];
    if (admin) {
      const rows = await sql.query<{ user_id: string | null; name: string }>(
        `select user_id, name from employees where active = true and user_id is not null order by name`,
      );
      people = rows
        .filter((r) => r.user_id)
        .map((r) => ({ userId: r.user_id as string, name: r.name || "Unnamed" }));
      if (!people.some((p) => p.userId === context.userId)) {
        people.unshift({ userId: context.userId, name: me.role === "owner" ? "You" : "You" });
      }
    }
    return {
      weekStart,
      today: todayIso(),
      viewerUserId: userId,
      canAdmin: admin,
      readOnly: locked,
      ...(await (async () => {
        const w = await weekState(sql, userId, weekStart);
        return { submittedAt: w.submittedAt, weekStatus: w.status, rejectReason: w.rejectReason };
      })()),
      people,
      codes: codes.map((c) => ({ id: Number(c.id), code: Number(c.code), name: c.name, active: c.active })),
      tasks: taskRows.map((t) => ({ id: Number(t.id), code: Number(t.code), name: t.name, active: t.active })),
      holidays: holidays.map((h) => ({
        id: Number(h.id),
        key: h.holiday_key,
        onDate: String(h.on_date).slice(0, 10),
        name: h.name,
        official: Boolean(h.official),
        note: h.note || "",
      })),
      targets: [
        ...fieldJobs.map((j) => ({
          key: `field:${Number(j.id)}`,
          id: Number(j.id),
          number: j.number,
          name: j.name,
          client: j.client || "",
          kind: "job" as const,
        })),
        ...projects
          .filter((p) => p.status !== "estimate")
          .map((p) => ({
            key: `project:${Number(p.id)}`,
            id: Number(p.id),
            number: p.number,
            name: p.name,
            client: p.client || "",
            kind: "job" as const,
          })),
        ...projects
          .filter((p) => (p.status || "estimate") === "estimate")
          .map((p) => ({
            key: `project:${Number(p.id)}`,
            id: Number(p.id),
            number: p.number,
            name: p.name,
            client: p.client || "",
            kind: "proposal" as const,
          })),
        ...taskRows
          .filter((t) => t.active)
          .map((t) => ({
            key: `task:${Number(t.id)}`,
            id: Number(t.id),
            number: String(t.code),
            name: t.name,
            client: "",
            kind: "task" as const,
          })),
      ],
      segments: segments.map((s) => {
        const fieldJobId = s.field_job_id == null ? null : Number(s.field_job_id);
        const taskId = s.task_id == null ? null : Number(s.task_id);
        const projectId = s.project_id == null ? null : Number(s.project_id);
        const targetKey = taskId ? `task:${taskId}` : fieldJobId ? `field:${fieldJobId}` : projectId ? `project:${projectId}` : null;
        const projectLabel = taskId
          ? `${s.tcode ?? ""} · ${s.tname || ""}`.trim()
          : fieldJobId
            ? `${s.fnumber || ""} · ${s.fname || ""}`.trim()
            : s.number
              ? `${s.number} · ${s.pname || ""}`.trim()
              : null;
        return {
          id: Number(s.id),
          userId: s.user_id,
          workDate: String(s.work_date).slice(0, 10),
          inMin: s.in_min == null ? null : Number(s.in_min),
          outMin: s.out_min == null ? null : Number(s.out_min),
          hours: Number(s.hours),
          pay: s.pay === "ot" ? ("ot" as const) : ("straight" as const),
          charge: (s.charge === "job" || s.charge === "proposal" ? s.charge : "task") as TimeSegment["charge"],
          projectId,
          fieldJobId,
          taskId,
          targetKey,
          projectLabel,
          codeId: s.code_id == null ? 0 : Number(s.code_id),
          code: s.code == null ? 0 : Number(s.code),
          codeName: s.code_name || "",
          costCodeId: s.cost_code_id == null ? null : Number(s.cost_code_id),
          costCode: s.cost_code || "",
          costCodeIsDefault: Boolean(s.cost_code_default),
          note: s.note || "",
          workOrderId: s.work_order_id == null ? null : Number(s.work_order_id),
          routingStepId: s.routing_step_id == null ? null : Number(s.routing_step_id),
          routingLabel: s.routing_label || "",
        };
      }),
    };
  });

const segmentZ = z.object({
  id: z.number().int().positive().optional(),
  userId: z.string().max(80).optional(),
  workDate: dateZ,
  inMin: z.number().int().min(0).max(1439).nullable(),
  outMin: z.number().int().min(0).max(1439).nullable(),
  hours: z.number().min(0).max(24),
  pay: z.enum(["straight", "ot"]),
  charge: z.enum(["job", "proposal", "task"]),
  targetKey: z.string().regex(/^(project|field|task):\d+$/),
  codeId: z.number().int().positive().optional(),
  /** Job cost code; null or omitted = none. */
  costCodeId: z.number().int().positive().nullable().optional(),
  /** Explicit TBD pick: only accepted on a job with no real cost codes. */
  allowTbd: z.boolean().optional(),
  note: z.string().max(200).optional(),
  /** Optional. Omit both to leave an existing link alone. */
  workOrderId: z.number().int().positive().nullable().optional(),
  routingStepId: z.number().int().positive().nullable().optional(),
});

export const saveTimeSegment = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => segmentZ.parse(input))
  .handler(async ({ context, data }) => {
    const sql = await getSql();
    await ensure(sql);
    const { me, userId, locked } = await resolveUser(context.userId, data.userId);
    if (locked) throw new Error("Your time is view only.");
    if (await weekStamp(sql, userId, data.workDate)) throw new Error("That week is already submitted.");
    let hours = Math.round(data.hours * 100) / 100;
    const inMin = data.inMin;
    const outMin = data.outMin;
    if (inMin != null && outMin != null) {
      if (outMin <= inMin) throw new Error("Out is before in. Split it at midnight.");
      hours = Math.round(((outMin - inMin) / 60) * 100) / 100;
    } else if (inMin != null && outMin == null) {
      hours = 0;
    } else if (inMin == null && outMin != null) {
      throw new Error("Out needs an in.");
    } else if (!(hours > 0)) {
      throw new Error("Enter a punch or hours.");
    }
    if (hours > 16 && inMin == null) throw new Error("One block is 16 hours. Split the rest.");
    let codeId: number | null = null;
    if (data.charge !== "task") {
      if (!data.codeId) throw new Error("Pick a category number.");
      const code = await sql.query<{ id: number; active: boolean }>(
        `select id, active from time_codes where id = $1`,
        [data.codeId],
      );
      if (!code[0] || !code[0].active) throw new Error("That category is not active.");
      codeId = data.codeId;
    }
    const { shopUsersFor } = await import("@/lib/job-guard");
    const { users: shopUsers, shopId } = await shopUsersFor(context.userId);
    const scope = { users: shopUsers, shopId, bypass: bypassesShopFilter(me) };
    const [source, rawId] = data.targetKey.split(":");
    const targetId = Number(rawId);
    let projectId: number | null = null;
    let fieldJobId: number | null = null;
    let taskId: number | null = null;
    if (data.charge === "task") {
      if (source !== "task") throw new Error("Pick a task.");
      const task = await sql.query<{ id: number; active: boolean }>(
        `select id, active from time_tasks where id = $1`,
        [targetId],
      );
      if (!task[0] || !task[0].active) throw new Error("That task is not active.");
      taskId = targetId;
    } else if (data.charge === "proposal") {
      if (source !== "project") throw new Error("Pick a proposal.");
      const project = await sql.query<{ id: number; status: string; user_id: string }>(
        `select id, status, user_id from projects where id = $1`,
        [targetId],
      );
      if (!project[0]) throw new Error("That proposal is gone.");
      if (!projectOnShop(project[0].user_id, scope)) throw new Error(JOB_NOT_IN_SHOP_MESSAGE);
      if (project[0].status !== "estimate") throw new Error("That one is already a job.");
      projectId = targetId;
    } else if (source === "field") {
      const job = await sql.query<{ id: number; user_id: string; shop_id: string | null }>(
        `select id, user_id, shop_id from field_jobs where id = $1`,
        [targetId],
      );
      if (!job[0]) throw new Error("That job is gone.");
      if (!fieldJobOnShop({ userId: job[0].user_id, shopId: job[0].shop_id }, scope)) throw new Error(JOB_NOT_IN_SHOP_MESSAGE);
      fieldJobId = targetId;
    } else if (source === "project") {
      const project = await sql.query<{ id: number; status: string; user_id: string }>(
        `select id, status, user_id from projects where id = $1`,
        [targetId],
      );
      if (!project[0]) throw new Error("That job is gone.");
      if (!projectOnShop(project[0].user_id, scope)) throw new Error(JOB_NOT_IN_SHOP_MESSAGE);
      if (project[0].status === "estimate") throw new Error("That one is still a proposal.");
      projectId = targetId;
    } else {
      throw new Error("Pick a job.");
    }
    const existing = await sql.query<{ id: number; in_min: number | null; out_min: number | null }>(
      `select id, in_min, out_min from time_segments where user_id = $1 and work_date = $2`,
      [userId, data.workDate],
    );
    if (inMin != null) {
      const end = outMin ?? 1440;
      for (const row of existing) {
        if (data.id && Number(row.id) === data.id) continue;
        if (row.in_min == null) continue;
        const otherEnd = row.out_min ?? 1440;
        if (inMin < otherEnd && Number(row.in_min) < end) throw new Error("That punch overlaps another one.");
      }
      const open = existing.find((row) => row.out_min == null && row.in_min != null && Number(row.id) !== data.id);
      if (outMin == null && open) throw new Error("Close the open punch first.");
    }
    const day = await sql.query<{ hours: number }>(
      `select coalesce(sum(hours), 0)::float as hours from time_segments
       where user_id = $1 and work_date = $2 and ($3::int is null or id <> $3)`,
      [userId, data.workDate, data.id ?? null],
    );
    if (Number(day[0]?.hours ?? 0) + hours > 24) throw new Error("That day is already 24 hours.");
    const note = (data.note || "").trim();
    // Cost code: only on a Job-screen job, only that job's codes; keep the code text as a snapshot.
    let costCodeId: number | null = null;
    let costCode = "";
    const codesOn = await costCodesReady(sql);
    if (data.costCodeId && !codesOn) throw new Error("Cost codes turn on with the next release.");
    if (data.costCodeId && fieldJobId == null) throw new Error("Cost codes are for Job screen jobs.");
    if (codesOn && fieldJobId != null && (!data.id || data.costCodeId)) {
      // Every new entry on a job needs a cost code. TBD only when the job has no real codes and the user chose it.
      const list = await codesForJob(sql, fieldJobId);
      const prior = data.id && data.costCodeId
        ? await sql.query<{ cost_code_id: number | null }>(`select cost_code_id from time_segments where id = $1`, [data.id])
        : [];
      const hit = data.costCodeId ? list.find((c) => c.id === data.costCodeId) : undefined;
      if (hit && !hit.active && Number(prior[0]?.cost_code_id) !== hit.id) throw new Error("That cost code is archived.");
      const check = checkTimeCostCode(list.map((c) => (hit && c.id === hit.id ? { ...c, active: true } : c)), data.costCodeId ?? null, Boolean(data.allowTbd));
      if (!check.ok) throw new Error(check.error);
      const use = check.useDefault ? list.find((c) => c.isDefault) : hit;
      // Before the TBD row exists (pre-0038), an explicit no-code pick saves with no code.
      if (use) {
        costCodeId = use.id;
        costCode = use.isDefault ? "TBD" : use.code;
      }
    }
    const link = routingLinkFromInput({ workOrderId: data.workOrderId, routingStepId: data.routingStepId });
    if (link.kind === "set") {
      await assertRoutingBooking(sql, {
        userId: context.userId,
        role: me.role,
        isOwner: me.isOwner,
        isDeveloper: me.isDeveloper,
        access: me.access,
      }, {
        shopId,
        fieldJobId,
        workOrderId: link.workOrderId,
        routingStepId: link.routingStepId,
      });
    }
    let savedId = data.id ?? 0;
    if (data.id) {
      const own = await sql.query<{ user_id: string }>(`select user_id from time_segments where id = $1`, [data.id]);
      if (!own[0] || own[0].user_id !== userId) throw new Error("That segment is not yours.");
      await sql.query(
        `update time_segments
         set work_date = $2, in_min = $3, out_min = $4, hours = $5, pay = $6, charge = $7,
             project_id = $8, field_job_id = $9, task_id = $10, code_id = $11, note = $12
         where id = $1`,
        [data.id, data.workDate, inMin, outMin, hours, data.pay, data.charge, projectId, fieldJobId, taskId, codeId, note],
      );
      if (codesOn) {
        await sql.query(`update time_segments set cost_code_id = $2, cost_code = $3 where id = $1`, [data.id, costCodeId, costCode]);
      }
    } else {
      const inserted = await sql.query<{ id: number }>(
        `insert into time_segments
           (user_id, work_date, in_min, out_min, hours, pay, charge, project_id, field_job_id, task_id, code_id, note)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) returning id`,
        [userId, data.workDate, inMin, outMin, hours, data.pay, data.charge, projectId, fieldJobId, taskId, codeId, note],
      );
      savedId = Number(inserted[0]?.id ?? 0);
      if (!savedId) throw new Error("Could not save time.");
      if (codesOn && costCodeId) {
        await sql.query(`update time_segments set cost_code_id = $2, cost_code = $3 where id = $1`, [savedId, costCodeId, costCode]);
      }
    }
    if (link.kind === "set") {
      await writeRoutingColumns(sql, savedId, userId, link.workOrderId, link.routingStepId);
    } else if (link.kind === "clear") {
      await writeRoutingColumns(sql, savedId, userId, null, null);
    }
    await noteChange(context.userId, "time", `{who} saved time on ${data.workDate}.`);
    return { ok: true };
  });

export const deleteTimeSegment = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ id: z.number().int().positive() }).parse(input))
  .handler(async ({ context, data }) => {
    const sql = await getSql();
    await ensure(sql);
    const row = await sql.query<{ user_id: string; work_date: string }>(
      `select user_id, work_date::text from time_segments where id = $1`,
      [data.id],
    );
    if (!row[0]) return { ok: true };
    const { locked } = await resolveUser(context.userId, row[0].user_id);
    if (locked) throw new Error("Your time is view only.");
    if (await weekStamp(sql, row[0].user_id, String(row[0].work_date).slice(0, 10))) {
      throw new Error("That week is already submitted.");
    }
    await sql.query(`delete from time_segments where id = $1`, [data.id]);
    await noteChange(
      context.userId,
      "time",
      `{who} removed time on ${String(row[0].work_date).slice(0, 10)}.`,
    );
    return { ok: true };
  });

export const submitTimeWeek = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ week: dateZ, deviceDay: dateZ }).parse(input))
  .handler(async ({ context, data }) => {
    const sql = await getSql();
    await ensure(sql);
    const { userId, locked } = await resolveUser(context.userId);
    if (locked) throw new Error("Your time is view only.");
    const serverDay = localCalendarDay(new Date());
    if (!deviceDayAllowed(data.deviceDay, serverDay)) throw new Error(DEVICE_CLOCK_AHEAD);
    const { rules, start: weekStart } = await shopWeek(sql, userId, data.week);
    if (!weekHasEnded(weekStart, data.deviceDay)) throw new Error(WEEK_STILL_OPEN);
    const weekEnd = addDays(weekStart, 6);
    if (await weekStamp(sql, userId, weekStart)) throw new Error("That week is already submitted.");
    const rows = await sql.query<{
      work_date: string;
      in_min: number | null;
      out_min: number | null;
      hours: number;
      pay: string;
      charge: string;
    }>(
      `select work_date::text, in_min, out_min, hours, pay, charge
       from time_segments
       where user_id = $1 and work_date between $2 and $3
       order by work_date, in_min nulls last, id`,
      [userId, weekStart, weekEnd],
    );
    if (!rows.length) throw new Error("Enter time before you submit the week.");
    if (await costCodesReady(sql)) {
      const tbd = await sql.query<{ work_date: string; in_min: number | null; out_min: number | null; hours: number }>(
        `select s.work_date::text, s.in_min, s.out_min, s.hours
           from time_segments s join job_cost_codes c on c.id = s.cost_code_id
          where s.user_id = $1 and s.work_date between $2 and $3
            and coalesce((to_jsonb(c) ->> 'is_default')::boolean, false)
          order by s.work_date, s.in_min nulls last`,
        [userId, weekStart, weekEnd],
      );
      if (tbd.length) {
        const when = tbd.map((t) => {
          const day = new Date(`${String(t.work_date).slice(0, 10)}T12:00:00`).toLocaleDateString("en-US", { weekday: "short" });
          const span = t.in_min != null && t.out_min != null ? ` ${formatMin(t.in_min)}–${formatMin(t.out_min)}` : ` ${Number(t.hours)}h`;
          return day + span;
        });
        throw new Error(`Recode ${tbd.length === 1 ? "1 entry" : `${tbd.length} entries`} on TBD before you submit: ${when.join(", ")}.`);
      }
    }
    if (rows.some((row) => row.in_min != null && row.out_min == null)) {
      throw new Error("Close the open punch before you submit the week.");
    }
    const { straight, ot } = weekPayTotals(
      rows.map((row) => ({
        workDate: isoDay(row.work_date),
        hours: Number(row.hours),
        pay: row.pay,
      })),
      {
        weekStart,
        weekHours: Number(rules.weekHours),
        dayHours: Number(rules.dayHours),
        weekendOt: rules.weekendOt,
      },
    );
    const shopId = await shopIdFor(userId);
    const timesheetsWait = await approvalsOn((text, params) => sql.query(text, params), shopId);
    const weekStatus = timesheetWeekStatus(timesheetsWait);
    if (timesheetsWait) {
      // A rejected week is sent again in place. The old approve and reject are wiped and the
      // sequence moves, so a tap that was already on the way cannot approve this submission.
      await sql.query(
        `insert into time_weeks (user_id, week_start, straight, ot, lines, status)
         values ($1, $2, $3, $4, $5, $6)
         on conflict (user_id, week_start) do update set
           straight = excluded.straight, ot = excluded.ot, lines = excluded.lines, submitted_at = now(), status = $6,
           submit_seq = coalesce(time_weeks.submit_seq, 1) + 1, ${DECISION_RESET}
         where time_weeks.status = 'rejected'`,
        [userId, weekStart, straight, ot, JSON.stringify(rows), weekStatus],
      );
    } else {
      // Approval is off for this shop: store the week approved so it does not sit in a hidden queue.
      // A week that had been rejected is released with nobody's name on it, and the sequence still
      // moves, so a supervisor's earlier Approve cannot attach their name to this send.
      await sql.query(
        `insert into time_weeks (user_id, week_start, straight, ot, lines, status)
         values ($1, $2, $3, $4, $5, $6)
         on conflict (user_id, week_start) do update set
           straight = excluded.straight, ot = excluded.ot, lines = excluded.lines, submitted_at = now(), status = $6,
           submit_seq = coalesce(time_weeks.submit_seq, 1) + 1,
           approved_by = case when time_weeks.status = 'rejected' then null else time_weeks.approved_by end,
           approved_at = case when time_weeks.status = 'rejected' then null else time_weeks.approved_at end,
           rejected_by = null, rejected_at = null, reject_reason = ''`,
        [userId, weekStart, straight, ot, JSON.stringify(rows), weekStatus],
      );
    }
    await noteChange(context.userId, "time", `{who} submitted the week of ${weekStart}.`);
    if (timesheetsWait) {
      const { fanoutApproval } = await import("@/lib/approval-notify");
      await fanoutApproval({
        shopId,
        kind: "timesheet",
        phase: "request",
        title: `Week of ${weekStart}`,
        detail: `ST ${straight} h · OT ${ot} h`,
        amount: straight + ot,
        subjectUserId: userId,
        weekStart,
      });
    }
    return { ok: true as const, weekStart };
  });

export const saveTimeCode = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        id: z.number().int().positive().optional(),
        code: z.number().int().min(1).max(9999),
        name: z.string().trim().min(1).max(40),
        active: z.boolean(),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    const sql = await getSql();
    await ensure(sql);
    const { admin } = await resolveUser(context.userId);
    if (!admin) throw new Error("Only an admin can change categories.");
    const clash = await sql.query<{ id: number }>(
      `select id from time_codes where code = $1 and ($2::int is null or id <> $2)`,
      [data.code, data.id ?? null],
    );
    if (clash[0]) throw new Error("That number is already a category.");
    if (data.id) {
      await sql.query(`update time_codes set code = $2, name = $3, active = $4 where id = $1`, [
        data.id,
        data.code,
        data.name,
        data.active,
      ]);
      return { ok: true as const, id: data.id };
    }
    const inserted = await sql.query<{ id: number }>(
      `insert into time_codes (code, name, active, sort_order) values ($1, $2, $3, $1) returning id`,
      [data.code, data.name, data.active],
    );
    return { ok: true as const, id: Number(inserted[0].id) };
  });

export const saveTimeTask = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        id: z.number().int().positive().optional(),
        code: z.number().int().min(1).max(9999),
        name: z.string().trim().min(1).max(40),
        active: z.boolean(),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    const sql = await getSql();
    await ensure(sql);
    const { admin } = await resolveUser(context.userId);
    if (!admin) throw new Error("Only an admin can change tasks.");
    const clash = await sql.query<{ id: number }>(
      `select id from time_tasks where code = $1 and ($2::int is null or id <> $2)`,
      [data.code, data.id ?? null],
    );
    if (clash[0]) throw new Error("That number is already a task.");
    if (data.id) {
      await sql.query(`update time_tasks set code = $2, name = $3, active = $4 where id = $1`, [
        data.id,
        data.code,
        data.name,
        data.active,
      ]);
    } else {
      await sql.query(`insert into time_tasks (code, name, active, sort_order) values ($1, $2, true, $1)`, [
        data.code,
        data.name,
      ]);
    }
    return { ok: true };
  });

export const saveHoliday = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        id: z.number().int().positive().optional(),
        onDate: dateZ,
        name: z.string().trim().min(1).max(60),
        note: z.string().max(120).optional(),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    const sql = await getSql();
    await ensure(sql);
    const { admin } = await resolveUser(context.userId);
    if (!admin) throw new Error("Only an admin can change holidays.");
    const note = (data.note || "").trim();
    if (data.id) {
      await sql.query(`update time_holidays set on_date = $2, name = $3, note = $4 where id = $1`, [
        data.id,
        data.onDate,
        data.name,
        note,
      ]);
    } else {
      const key = `shop-${data.onDate}-${data.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 24)}`;
      await sql.query(
        `insert into time_holidays (holiday_key, on_date, name, official, note) values ($1, $2, $3, false, $4)`,
        [key, data.onDate, data.name, note],
      );
    }
    return { ok: true };
  });

export const deleteHoliday = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ id: z.number().int().positive() }).parse(input))
  .handler(async ({ context, data }) => {
    const sql = await getSql();
    await ensure(sql);
    const { admin } = await resolveUser(context.userId);
    if (!admin) throw new Error("Only an admin can change holidays.");
    await sql.query(`delete from time_holidays where id = $1`, [data.id]);
    return { ok: true };
  });

export type TimePrefs = {
  weekStart: ShopTime["weekStart"];
  dayHours: string;
  weekHours: string;
  weekendOt: boolean;
  clockStyle: ShopTime["clockStyle"];
  dropMode: "day" | "night" | "all";
  daySet: number[];
  nightSet: number[];
  dropHours: number[];
};

export type ShopTimeView = ShopTime & { canEdit: boolean };

function prefsFrom(rules: ShopTime, sets: Pick<TimePrefs, "dropMode" | "daySet" | "nightSet" | "dropHours">): TimePrefs {
  return {
    weekStart: rules.weekStart,
    dayHours: rules.dayHours,
    weekHours: rules.weekHours,
    weekendOt: rules.weekendOt,
    clockStyle: rules.clockStyle,
    ...sets,
  };
}

const DEFAULT_DROP = [6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17];


export function readSets(parsed: unknown): { dropMode: "day" | "night" | "all"; daySet: number[]; nightSet: number[]; dropHours: number[] } {
  // Day and Night are independent. Older saves held only Day (a bare array) or a Night that
  // the UI derived as Day's complement; a missing Night becomes that complement so nothing moves.
  if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
    const row = parsed as { mode?: string; day?: unknown; night?: unknown };
    const daySet = shiftOrder(cleanHours(row.day));
    const nightSet = Array.isArray(row.night) && cleanHours(row.night, []).length ? shiftOrder(cleanHours(row.night)) : complementHours(daySet);
    const dropMode = row.mode === "night" || row.mode === "all" ? row.mode : "day";
    return { dropMode, daySet, nightSet, dropHours: dropHoursFor(dropMode, daySet, nightSet) };
  }
  const daySet = shiftOrder(cleanHours(parsed));
  return { dropMode: "day", daySet, nightSet: complementHours(daySet), dropHours: daySet };
}

function cleanHours(value: unknown, fallback: number[] = DEFAULT_DROP): number[] {
  if (!Array.isArray(value)) return fallback;
  const hours = value.map(Number).filter((n) => Number.isInteger(n) && n >= 0 && n < 24);
  return hours.length ? [...new Set(hours)].sort((a, b) => a - b) : fallback;
}

export const getShopTime = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<ShopTimeView> => {
    const sql = await getSql();
    await ensure(sql);
    const q: Query = (text, params) => sql.query(text, params);
    const me = await shopAccessFor(context.userId);
    const rules = await readShopTime(q, await shopIdFor(context.userId));
    return { ...rules, canEdit: canEditShopTime(me) };
  });

export const saveShopTime = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({
      weekStart: z.string(),
      dayHours: z.string(),
      weekHours: z.string(),
      weekendOt: z.boolean(),
      clockStyle: z.enum(["ampm", "military"]),
    }).parse(input),
  )
  .handler(async ({ context, data }): Promise<ShopTimeView> => {
    const sql = await getSql();
    await ensure(sql);
    const q: Query = (text, params) => sql.query(text, params);
    const me = await shopAccessFor(context.userId);
    const rules = await writeShopTime(q, me, await shopIdFor(context.userId), data);
    return { ...rules, canEdit: true };
  });

export const getTimePrefs = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<TimePrefs> => {
    const sql = await getSql();
    await ensure(sql);
    const q: Query = (text, params) => sql.query(text, params);
    const rules = await readShopTime(q, await shopIdFor(context.userId));
    const rows = await sql.query<{ drop_hours: string }>(
      `select drop_hours from time_prefs where user_id = $1`,
      [context.userId],
    );
    const row = rows[0];
    if (!row) {
      return prefsFrom(rules, {
        dropMode: "day",
        daySet: DEFAULT_DROP,
        nightSet: [18, 19, 20, 21, 22, 23, 0, 1, 2, 3, 4, 5],
        dropHours: DEFAULT_DROP,
      });
    }
    let parsed: unknown = DEFAULT_DROP;
    try { parsed = JSON.parse(row.drop_hours); } catch { parsed = DEFAULT_DROP; }
    return prefsFrom(rules, readSets(parsed));
  });

export const saveTimePrefs = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({
      dropMode: z.enum(["day", "night", "all"]),
      daySet: z.array(z.number()),
      nightSet: z.array(z.number()),
      dropHours: z.array(z.number()),
    }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const sql = await getSql();
    await ensure(sql);
    const q: Query = (text, params) => sql.query(text, params);
    const daySet = shiftOrder(cleanHours(data.daySet));
    const nightSet = shiftOrder(cleanHours(data.nightSet));
    const dropHours = dropHoursFor(data.dropMode, daySet, nightSet);
    // Drop hours stay on the person. Week, overtime and the clock are the shop's.
    await sql.query(
      `insert into time_prefs (user_id, drop_hours) values ($1, $2)
       on conflict (user_id) do update set drop_hours = excluded.drop_hours`,
      [context.userId, JSON.stringify({ mode: data.dropMode, day: daySet, night: nightSet })],
    );
    const rules = await readShopTime(q, await shopIdFor(context.userId));
    return prefsFrom(rules, { dropMode: data.dropMode, daySet, nightSet, dropHours });
  });

/** Recode one entry to a real cost code (the fix for TBD entries before submit). */
export const recodeTimeSegment = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ id: z.number().int().positive(), costCodeId: z.number().int().positive() }).parse(input))
  .handler(async ({ context, data }) => {
    const sql = await getSql();
    await ensure(sql);
    if (!(await costCodesReady(sql))) throw new Error("Cost codes turn on with the next release.");
    const row = await sql.query<{ user_id: string; work_date: string; field_job_id: number | null }>(
      `select user_id, work_date::text, field_job_id from time_segments where id = $1`,
      [data.id],
    );
    if (!row[0]) throw new Error("That entry is gone.");
    const { locked } = await resolveUser(context.userId, row[0].user_id);
    if (locked) throw new Error("Your time is view only.");
    if (await weekStamp(sql, row[0].user_id, String(row[0].work_date).slice(0, 10))) throw new Error("That week is already submitted.");
    const cc = await sql.query<{ id: number; code: string; active: boolean; is_default: boolean }>(
      `select id, code, active, coalesce((to_jsonb(c) ->> 'is_default')::boolean, false) as is_default
         from job_cost_codes c where id = $1 and field_job_id = $2`,
      [data.costCodeId, row[0].field_job_id],
    );
    if (!cc[0]) throw new Error("That cost code is not on this job.");
    if (!cc[0].active) throw new Error("That cost code is archived.");
    if (cc[0].is_default) throw new Error("Pick a real cost code.");
    await sql.query(`update time_segments set cost_code_id = $2, cost_code = $3 where id = $1`, [data.id, cc[0].id, cc[0].code]);
    await noteChange(context.userId, "time", `{who} recoded time on ${String(row[0].work_date).slice(0, 10)} to ${cc[0].code}.`);
    return { ok: true };
  });
