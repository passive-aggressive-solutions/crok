/**
 * CROK reports: dataset registry, spec validation and the SQL builder.
 *
 * Pure module (no server or alias imports) so it runs under `node --test` and in the
 * browser. Safety rules, all enforced in buildReportQuery:
 *   - every identifier comes from the dataset's column allowlist (never from the client);
 *   - every value is a bound parameter;
 *   - the caller's data scope is always $1 and every dataset's base SQL filters on it.
 */
import { z } from "zod";
import { SCHEDULE_JOB_OFFICE_JOIN } from "./job-office-match.ts";

export type ColumnType = "text" | "number" | "date" | "boolean";
export type ColumnFormat = "money" | "hours" | "percent" | "int";

export type ReportColumn = {
  key: string;
  label: string;
  type: ColumnType;
  /** sum/avg allowed (numbers only). count/min/max follow the type. */
  aggregatable: boolean;
  format?: ColumnFormat;
};

export type ReportDataset = {
  id: DatasetId;
  label: string;
  note: string;
  columns: ReportColumn[];
  /** Column the date range applies to. */
  dateColumn: string;
  defaultSort: { column: string; dir: SortDir };
  /**
   * Base select. `$1` is the caller's scope (text[] of user ids) and MUST be applied.
   * Output column names must match `columns`.
   */
  baseSql: string;
};

export const DATASET_IDS = [
  "accepted_estimates",
  "job_cost",
  "hours",
  "change_orders",
  "schedule_progress",
] as const;
export type DatasetId = (typeof DATASET_IDS)[number];

export const FILTER_OPS = ["eq", "neq", "contains", "gt", "gte", "lt", "lte", "between", "in"] as const;
export type FilterOp = (typeof FILTER_OPS)[number];
export const AGG_FNS = ["sum", "avg", "count", "min", "max"] as const;
export type AggFn = (typeof AGG_FNS)[number];
export type SortDir = "asc" | "desc";

/** Which ops each column type accepts. */
export const OPS_BY_TYPE: Record<ColumnType, readonly FilterOp[]> = {
  text: ["eq", "neq", "contains", "in"],
  number: ["eq", "neq", "gt", "gte", "lt", "lte", "between", "in"],
  date: ["eq", "neq", "gt", "gte", "lt", "lte", "between"],
  boolean: ["eq", "neq"],
};

export const OP_LABELS: Record<FilterOp, string> = {
  eq: "is",
  neq: "is not",
  contains: "contains",
  gt: ">",
  gte: "≥",
  lt: "<",
  lte: "≤",
  between: "between",
  in: "is one of",
};

export function aggFnsFor(col: ReportColumn): AggFn[] {
  if (col.type === "number" && col.aggregatable) return ["sum", "avg", "count", "min", "max"];
  if (col.type === "number" || col.type === "date") return ["count", "min", "max"];
  return ["count"];
}

/** Statuses that mean the customer accepted the estimate (see JOB_STATUSES in sections.ts). */
const ACCEPTED = `('won', 'active', 'closed')`;

const LINE_TOTALS = `
  select project_id,
         sum(qty * unit_cost) as direct_cost,
         sum(case when section = 'Labor' or section like 'Labor %' then qty * unit_cost else 0 end) as labor_cost,
         sum(case when unit = 'hr' and (section = 'Labor' or section like 'Labor %') then qty else 0 end) as labor_hours,
         sum(case when section = 'Material' or section like 'Material %' then qty * unit_cost else 0 end) as material_cost
    from line_items
   group by project_id`;

const CHANGE_TOTALS = `
  select project_id,
         sum(case when status = 'approved' then amount else 0 end) as approved,
         sum(case when status = 'open' then amount else 0 end) as pending,
         count(*) filter (where status = 'approved') as approved_count
    from change_orders
   group by project_id`;

const SELL = `(coalesce(li.direct_cost, 0) * (1 + p.overhead_pct) * (1 + p.profit_pct)
               * (case when p.tax_exempt then 1 else 1 + p.tax_pct end))`;

/**
 * OT hours on one time_segments row (`s`).
 * Same rules as weekPayTotals: marked OT, weekend when the shop's Weekend OT
 * is explicitly on (off when the shop has no row), and straight time past the
 * shop's hours before OT (40 when the shop has no row). The week bucket follows
 * the shop's week start (Monday, or Sunday). The shop is the employee's shop,
 * or the user id when they have no employee row.
 */
const SHOP_OF_SEGMENT = `coalesce(
  (select e.shop_id from employees e
    where e.user_id = s.user_id and coalesce(e.shop_id, '') <> ''
    limit 1),
  s.user_id)`;
const SHOP_WEEKEND_OT = `coalesce((
  select ss.weekend_ot from time_shop_settings ss
   where ss.shop_id = ${SHOP_OF_SEGMENT}
 ), false)`;
const SHOP_WEEK_HOURS = `coalesce((
  select case
    when ss.week_hours ~ '^[0-9]+(\\.[0-9]+)?$'
     and ss.week_hours::numeric >= 0.25
     and ss.week_hours::numeric <= 168
    then ss.week_hours::double precision
    else 40::double precision
  end
  from time_shop_settings ss
  where ss.shop_id = ${SHOP_OF_SEGMENT}
), 40::double precision)`;
const SHOP_WEEK_BUCKET = `(case
  when coalesce((
    select ss.week_start from time_shop_settings ss
     where ss.shop_id = ${SHOP_OF_SEGMENT}
  ), 'Monday') = 'Sunday'
  then date_trunc('week', s.work_date::timestamp + interval '1 day') - interval '1 day'
  else date_trunc('week', s.work_date::timestamp)
end)`;
const WEEKEND_OT = `(extract(dow from s.work_date) in (0, 6) and ${SHOP_WEEKEND_OT})`;
const SEGMENT_OT_HOURS = `case
  when s.pay = 'ot' or ${WEEKEND_OT} then s.hours
  else greatest(0::double precision, least(
    s.hours,
    sum(case when s.pay = 'ot' or ${WEEKEND_OT} then 0::double precision else s.hours end)
      over (partition by s.user_id, ${SHOP_WEEK_BUCKET} order by s.work_date, s.id)
    - ${SHOP_WEEK_HOURS}))
end`;

export const DATASETS: Record<DatasetId, ReportDataset> = {
  accepted_estimates: {
    id: "accepted_estimates",
    label: "Accepted estimates",
    note: "Estimates marked won, active or closed. Sell total = line items with overhead, profit and tax (Business Multiplier is not included).",
    dateColumn: "created_on",
    defaultSort: { column: "created_on", dir: "desc" },
    columns: [
      { key: "job_number", label: "Job #", type: "text", aggregatable: false },
      { key: "job_name", label: "Job", type: "text", aggregatable: false },
      { key: "client", label: "Client", type: "text", aggregatable: false },
      { key: "status", label: "Status", type: "text", aggregatable: false },
      { key: "pm", label: "PM", type: "text", aggregatable: false },
      { key: "created_on", label: "Created", type: "date", aggregatable: false },
      { key: "start_on", label: "Start", type: "date", aggregatable: false },
      { key: "finish_on", label: "Finish", type: "date", aggregatable: false },
      { key: "direct_cost", label: "Direct cost", type: "number", aggregatable: true, format: "money" },
      { key: "sell_total", label: "Sell total", type: "number", aggregatable: true, format: "money" },
      { key: "approved_changes", label: "Approved COs", type: "number", aggregatable: true, format: "money" },
      { key: "contract_total", label: "Contract total", type: "number", aggregatable: true, format: "money" },
      { key: "tax_exempt", label: "Tax exempt", type: "boolean", aggregatable: false },
    ],
    baseSql: `
      select p.number as job_number, p.name as job_name, p.client, p.status,
             p.pm_owner as pm, p.created_at::date as created_on,
             p.job_start as start_on, p.job_finish as finish_on,
             round(coalesce(li.direct_cost, 0)::numeric, 2)::double precision as direct_cost,
             round(${SELL}::numeric, 2)::double precision as sell_total,
             round(coalesce(co.approved, 0)::numeric, 2)::double precision as approved_changes,
             round((${SELL} + coalesce(co.approved, 0))::numeric, 2)::double precision as contract_total,
             p.tax_exempt
        from projects p
        left join (${LINE_TOTALS}) li on li.project_id = p.id
        left join (${CHANGE_TOTALS}) co on co.project_id = p.id
       where p.user_id = any($1::text[])
         and p.status in ${ACCEPTED}`,
  },
  job_cost: {
    id: "job_cost",
    label: "Job cost",
    note: "Per job: estimate (line items + approved change orders) against actual hours from time. No pay rates are stored, so actual labor cost is priced at the estimate's labor rate.",
    dateColumn: "start_on",
    defaultSort: { column: "job_number", dir: "asc" },
    columns: [
      { key: "job_number", label: "Job #", type: "text", aggregatable: false },
      { key: "job_name", label: "Job", type: "text", aggregatable: false },
      { key: "client", label: "Client", type: "text", aggregatable: false },
      { key: "status", label: "Status", type: "text", aggregatable: false },
      { key: "pm", label: "PM", type: "text", aggregatable: false },
      { key: "start_on", label: "Start", type: "date", aggregatable: false },
      { key: "finish_on", label: "Finish", type: "date", aggregatable: false },
      { key: "est_cost", label: "Est. cost", type: "number", aggregatable: true, format: "money" },
      { key: "est_material", label: "Est. material", type: "number", aggregatable: true, format: "money" },
      { key: "est_labor_cost", label: "Est. labor cost", type: "number", aggregatable: true, format: "money" },
      { key: "est_hours", label: "Est. hours", type: "number", aggregatable: true, format: "hours" },
      { key: "approved_changes", label: "Approved COs", type: "number", aggregatable: true, format: "money" },
      { key: "budget", label: "Budget (est. + COs)", type: "number", aggregatable: true, format: "money" },
      { key: "actual_hours", label: "Actual hours", type: "number", aggregatable: true, format: "hours" },
      { key: "ot_hours", label: "OT hours", type: "number", aggregatable: true, format: "hours" },
      { key: "hours_left", label: "Hours left", type: "number", aggregatable: true, format: "hours" },
      { key: "hours_used_pct", label: "Hours used %", type: "number", aggregatable: false, format: "percent" },
      { key: "labor_rate", label: "Est. labor rate", type: "number", aggregatable: false, format: "money" },
      { key: "actual_labor_cost", label: "Actual labor (at est. rate)", type: "number", aggregatable: true, format: "money" },
      { key: "labor_variance", label: "Labor variance", type: "number", aggregatable: true, format: "money" },
    ],
    baseSql: `
      select job_number, job_name, client, status, pm, start_on, finish_on,
             est_cost, est_material, est_labor_cost, est_hours, approved_changes,
             round((est_cost + approved_changes)::numeric, 2)::double precision as budget,
             actual_hours, ot_hours,
             round((est_hours - actual_hours)::numeric, 2)::double precision as hours_left,
             case when est_hours > 0 then round((100 * actual_hours / est_hours)::numeric, 1)::double precision end as hours_used_pct,
             labor_rate,
             round((actual_hours * coalesce(labor_rate, 0))::numeric, 2)::double precision as actual_labor_cost,
             round((est_labor_cost - actual_hours * coalesce(labor_rate, 0))::numeric, 2)::double precision as labor_variance
        from (
          select p.number as job_number, p.name as job_name, p.client, p.status,
                 p.pm_owner as pm, p.job_start as start_on, p.job_finish as finish_on,
                 round(coalesce(li.direct_cost, 0)::numeric, 2)::double precision as est_cost,
                 round(coalesce(li.material_cost, 0)::numeric, 2)::double precision as est_material,
                 round(coalesce(li.labor_cost, 0)::numeric, 2)::double precision as est_labor_cost,
                 round(coalesce(li.labor_hours, 0)::numeric, 2)::double precision as est_hours,
                 round(coalesce(co.approved, 0)::numeric, 2)::double precision as approved_changes,
                 round(coalesce(ts.hours, 0)::numeric, 2)::double precision as actual_hours,
                 round(coalesce(ts.ot_hours, 0)::numeric, 2)::double precision as ot_hours,
                 case when coalesce(li.labor_hours, 0) > 0
                      then round((li.labor_cost / li.labor_hours)::numeric, 2)::double precision end as labor_rate
            from projects p
            left join (${LINE_TOTALS}) li on li.project_id = p.id
            left join (${CHANGE_TOTALS}) co on co.project_id = p.id
            left join (
              select project_id, sum(hours) as hours, sum(ot_part) as ot_hours
                from (
                  select s.project_id, s.hours, (${SEGMENT_OT_HOURS}) as ot_part
                    from time_segments s
                ) seg
               where project_id is not null
               group by project_id
            ) ts on ts.project_id = p.id
           where p.user_id = any($1::text[])
             and p.status in ${ACCEPTED}
        ) j`,
  },
  hours: {
    id: "hours",
    label: "Hours",
    note: "Time segments by job, employee and time code.",
    dateColumn: "work_date",
    defaultSort: { column: "work_date", dir: "desc" },
    columns: [
      { key: "work_date", label: "Date", type: "date", aggregatable: false },
      { key: "employee", label: "Employee", type: "text", aggregatable: false },
      { key: "job_number", label: "Job #", type: "text", aggregatable: false },
      { key: "job_name", label: "Job", type: "text", aggregatable: false },
      { key: "code", label: "Code", type: "text", aggregatable: false },
      { key: "code_name", label: "Code name", type: "text", aggregatable: false },
      { key: "cost_code", label: "Cost code", type: "text", aggregatable: false },
      { key: "needs_recode", label: "Needs recode", type: "text", aggregatable: false },
      { key: "charge", label: "Charged to", type: "text", aggregatable: false },
      { key: "pay", label: "Pay", type: "text", aggregatable: false },
      { key: "hours", label: "Hours", type: "number", aggregatable: true, format: "hours" },
      { key: "ot_hours", label: "OT hours", type: "number", aggregatable: true, format: "hours" },
      { key: "note", label: "Note", type: "text", aggregatable: false },
    ],
    baseSql: `
      select s.work_date,
             coalesce(nullif(u.name, ''), nullif(u.email, ''), s.user_id) as employee,
             p.number as job_number, p.name as job_name,
             c.code::text as code, c.name as code_name,
             coalesce(to_jsonb(s) ->> 'cost_code', '') as cost_code,
             (case when exists (select 1 from job_cost_codes cc
                                 where cc.id = (to_jsonb(s) ->> 'cost_code_id')::int
                                   and coalesce((to_jsonb(cc) ->> 'is_default')::boolean, false))
                   then 'Yes' else '' end) as needs_recode,
             s.charge, s.pay,
             s.hours::double precision as hours,
             (${SEGMENT_OT_HOURS})::double precision as ot_hours,
             s.note
        from time_segments s
        left join projects p on p.id = s.project_id
        left join time_codes c on c.id = s.code_id
        left join "user" u on u.id = s.user_id
       where s.user_id = any($1::text[])`,
  },
  change_orders: {
    id: "change_orders",
    label: "Change orders",
    note: "Every change order on your jobs, any status.",
    dateColumn: "created_on",
    defaultSort: { column: "created_on", dir: "desc" },
    columns: [
      { key: "job_number", label: "Job #", type: "text", aggregatable: false },
      { key: "job_name", label: "Job", type: "text", aggregatable: false },
      { key: "client", label: "Client", type: "text", aggregatable: false },
      { key: "co_number", label: "CO #", type: "text", aggregatable: false },
      { key: "title", label: "Title", type: "text", aggregatable: false },
      { key: "status", label: "Status", type: "text", aggregatable: false },
      { key: "amount", label: "Amount", type: "number", aggregatable: true, format: "money" },
      { key: "created_on", label: "Created", type: "date", aggregatable: false },
      { key: "notes", label: "Notes", type: "text", aggregatable: false },
    ],
    baseSql: `
      select p.number as job_number, p.name as job_name, p.client,
             c.number as co_number, c.title, c.status,
             c.amount::double precision as amount,
             c.created_at::date as created_on, c.notes
        from change_orders c
        join projects p on p.id = c.project_id
       where p.user_id = any($1::text[])`,
  },
  schedule_progress: {
    id: "schedule_progress",
    label: "Schedule progress",
    note: "Schedule items with % complete against % of time elapsed (as of today). Group by office to split the report. office_zone is that office's IANA name. Dates stay civil dates. Section is the estimate section name, and it is blank on a general row.",
    dateColumn: "finish_on",
    defaultSort: { column: "finish_on", dir: "asc" },
    columns: [
      { key: "job_number", label: "Job #", type: "text", aggregatable: false },
      { key: "job_name", label: "Job", type: "text", aggregatable: false },
      { key: "job_status", label: "Job status", type: "text", aggregatable: false },
      { key: "item", label: "Item", type: "text", aggregatable: false },
      { key: "section", label: "Section", type: "text", aggregatable: false },
      { key: "start_on", label: "Start", type: "date", aggregatable: false },
      { key: "finish_on", label: "Finish", type: "date", aggregatable: false },
      { key: "days", label: "Days", type: "number", aggregatable: true, format: "int" },
      { key: "pct_complete", label: "% complete", type: "number", aggregatable: false, format: "percent" },
      { key: "pct_elapsed", label: "% elapsed", type: "number", aggregatable: false, format: "percent" },
      { key: "pct_behind", label: "Points behind", type: "number", aggregatable: false, format: "percent" },
      { key: "late", label: "Late", type: "boolean", aggregatable: false },
      { key: "office", label: "Office", type: "text", aggregatable: false },
      { key: "office_zone", label: "Office zone", type: "text", aggregatable: false },
    ],
    baseSql: `
      select job_number, job_name, job_status, item, section, start_on, finish_on, days,
             pct_complete, pct_elapsed,
             case when pct_elapsed is null then null
                  else round((pct_elapsed - pct_complete)::numeric, 1)::double precision end as pct_behind,
             (finish_on is not null and finish_on < current_date and pct_complete < 100) as late,
             office, office_zone
        from (
          select p.number as job_number, p.name as job_name, p.status as job_status,
                 si.name as item, coalesce(es.name, '') as section, si.start_on, si.finish_on,
                 case when si.start_on is not null and si.finish_on is not null
                      then (si.finish_on - si.start_on + 1) end::double precision as days,
                 si.pct::double precision as pct_complete,
                 case
                   when si.start_on is null or si.finish_on is null then null
                   when current_date < si.start_on then 0
                   when current_date >= si.finish_on then 100
                   else round((100.0 * (current_date - si.start_on + 1) / (si.finish_on - si.start_on + 1))::numeric, 1)
                 end::double precision as pct_elapsed,
                 coalesce(ol.name, '') as office,
                 coalesce(to_jsonb(ol) ->> 'time_zone', '') as office_zone
            from schedule_items si
            join projects p on p.id = si.project_id
            left join estimate_sections es
              on es.id = si.estimate_section_id
             and es.project_id = si.project_id
             and es.user_id = si.user_id
${SCHEDULE_JOB_OFFICE_JOIN}
           where p.user_id = any($1::text[])
        ) s`,
  },
};

export function datasetById(id: string): ReportDataset | undefined {
  return (DATASET_IDS as readonly string[]).includes(id) ? DATASETS[id as DatasetId] : undefined;
}

/* ----------------------------------------------------------------------------- spec */

const IDENT = /^[a-z][a-z0-9_]{0,62}$/;
const ident = z.string().trim().regex(IDENT, "Unknown column");
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const isoDate = z
  .string()
  .regex(DATE_RE, "Use YYYY-MM-DD")
  .refine((s) => !Number.isNaN(Date.parse(`${s}T00:00:00Z`)), "Not a real date");

const scalar = z.union([z.string().max(200), z.number().finite(), z.boolean()]);
export const filterSchema = z.object({
  column: ident,
  op: z.enum(FILTER_OPS),
  value: z.union([scalar, z.array(z.union([z.string().max(200), z.number().finite()])).max(50)]),
});

export const reportSpecSchema = z.object({
  dataset: z.enum(DATASET_IDS),
  columns: z.array(ident).max(40).default([]),
  filters: z.array(filterSchema).max(20).default([]),
  dateRange: z
    .object({ from: isoDate.optional(), to: isoDate.optional() })
    .optional(),
  groupBy: z.array(ident).max(6).default([]),
  aggregates: z
    .array(z.object({ column: ident, fn: z.enum(AGG_FNS) }))
    .max(20)
    .default([]),
  sort: z
    .array(z.object({ column: ident, dir: z.enum(["asc", "desc"]) }))
    .max(5)
    .default([]),
  limit: z.number().int().min(1).max(5000).default(1000),
});

export type ReportSpec = z.infer<typeof reportSpecSchema>;
export type ReportSpecInput = z.input<typeof reportSpecSchema>;
export type ReportFilter = z.infer<typeof filterSchema>;

export class ReportSpecError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ReportSpecError";
  }
}

/** Data the caller may see. Always computed on the server. */
export type ReportScope = { userIds: string[] };

export type OutputColumn = {
  key: string;
  label: string;
  type: ColumnType;
  format?: ColumnFormat;
  /** Aggregate column (or a summable plain column) that gets a total. */
  total: boolean;
};

export type BuiltReportQuery = {
  text: string;
  params: unknown[];
  totalsText: string;
  totalsParams: unknown[];
  columns: OutputColumn[];
  limit: number;
};

export function aggAlias(fn: AggFn, column: string) {
  return `${fn}_${column}`;
}

function q(key: string) {
  if (!IDENT.test(key)) throw new ReportSpecError("Bad identifier");
  return `d."${key}"`;
}

const CIVIL_MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;

/**
 * A schedule date is a calendar day, not an instant. Postgres `date` values
 * arrive as `YYYY-MM-DD`, or as UTC midnight when a driver parses them.
 * The label uses those calendar fields, so a device west of UTC does not
 * show the previous day.
 */
export function formatCivilDate(value: unknown): string {
  if (value == null || value === "") return "";
  let year: number;
  let month: number;
  let day: number;
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return "";
    year = value.getUTCFullYear();
    month = value.getUTCMonth() + 1;
    day = value.getUTCDate();
  } else {
    const match = /^(\d{4})-(\d{2})-(\d{2})(?:$|T)/.exec(String(value).trim());
    if (!match) return String(value);
    year = Number(match[1]);
    month = Number(match[2]);
    day = Number(match[3]);
  }
  if (month < 1 || month > 12 || day < 1 || day > 31) return String(value);
  const check = new Date(Date.UTC(year, month - 1, day));
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) return String(value);
  return `${CIVIL_MONTHS[month - 1]} ${day}, ${year}`;
}

/** Schedule start and finish are civil dates. The SQL label matches formatCivilDate. */
function civilDateExpr(dataset: ReportDataset, key: string): string | null {
  if (dataset.id !== "schedule_progress") return null;
  const col = dataset.columns.find((c) => c.key === key);
  if (!col || col.type !== "date") return null;
  return `to_char(${q(key)}, 'FMMon FMDD, YYYY')`;
}

function colOf(ds: ReportDataset, key: string, what: string): ReportColumn {
  const col = ds.columns.find((c) => c.key === key);
  if (!col) throw new ReportSpecError(`${what}: "${key}" is not a column of ${ds.label}.`);
  return col;
}

const CAST: Record<ColumnType, string> = {
  text: "text",
  number: "double precision",
  date: "date",
  boolean: "boolean",
};

function coerce(col: ReportColumn, v: unknown): string | number | boolean {
  switch (col.type) {
    case "number": {
      const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
      if (!Number.isFinite(n)) throw new ReportSpecError(`${col.label} needs a number.`);
      return n;
    }
    case "date": {
      const parsed = isoDate.safeParse(v);
      if (!parsed.success) throw new ReportSpecError(`${col.label} needs a date (YYYY-MM-DD).`);
      return parsed.data;
    }
    case "boolean": {
      if (v === true || v === "true") return true;
      if (v === false || v === "false") return false;
      throw new ReportSpecError(`${col.label} needs yes or no.`);
    }
    default: {
      if (typeof v !== "string" && typeof v !== "number") throw new ReportSpecError(`${col.label} needs text.`);
      return String(v);
    }
  }
}

/** Parse + check a spec against its dataset. Throws ReportSpecError / ZodError. */
export function validateSpec(input: unknown): { spec: ReportSpec; dataset: ReportDataset } {
  const spec = reportSpecSchema.parse(input);
  const dataset = DATASETS[spec.dataset];
  for (const c of spec.columns) colOf(dataset, c, "Column");
  for (const g of spec.groupBy) colOf(dataset, g, "Group by");
  for (const a of spec.aggregates) {
    const col = colOf(dataset, a.column, "Aggregate");
    if (!aggFnsFor(col).includes(a.fn)) {
      throw new ReportSpecError(`Cannot ${a.fn} ${col.label}.`);
    }
  }
  for (const f of spec.filters) {
    const col = colOf(dataset, f.column, "Filter");
    if (!OPS_BY_TYPE[col.type].includes(f.op)) {
      throw new ReportSpecError(`"${OP_LABELS[f.op]}" does not apply to ${col.label}.`);
    }
  }
  if (spec.groupBy.length === 0 && spec.aggregates.length === 0 && spec.columns.length === 0) {
    throw new ReportSpecError("Pick at least one column.");
  }
  if (new Set(spec.columns).size !== spec.columns.length) throw new ReportSpecError("A column is listed twice.");
  if (new Set(spec.groupBy).size !== spec.groupBy.length) throw new ReportSpecError("A group is listed twice.");
  const aggKeys = spec.aggregates.map((a) => aggAlias(a.fn, a.column));
  if (new Set(aggKeys).size !== aggKeys.length) throw new ReportSpecError("An aggregate is listed twice.");
  return { spec, dataset };
}

/** Output columns the spec produces, in order. */
export function outputColumns(spec: ReportSpec, ds: ReportDataset): OutputColumn[] {
  const aggs = spec.aggregates.map((a) => {
    const col = colOf(ds, a.column, "Aggregate");
    const counted = a.fn === "count";
    return {
      key: aggAlias(a.fn, a.column),
      label: `${a.fn === "avg" ? "Avg" : a.fn[0].toUpperCase() + a.fn.slice(1)} of ${col.label}`,
      type: counted ? ("number" as const) : col.type,
      format: counted ? ("int" as const) : col.format,
      total: counted || (col.type === "number" && col.aggregatable),
    };
  });
  const plain = (key: string, total: boolean) => {
    const col = colOf(ds, key, "Column");
    return { key, label: col.label, type: col.type, format: col.format, total };
  };
  if (spec.groupBy.length) return [...spec.groupBy.map((k) => plain(k, false)), ...aggs];
  if (spec.aggregates.length) return aggs;
  return spec.columns.map((k) => {
    const col = colOf(ds, k, "Column");
    return plain(k, col.type === "number" && col.aggregatable);
  });
}

function aggExpr(fn: AggFn, key: string) {
  return fn === "count" ? `count(${q(key)})::int` : `${fn}(${q(key)})`;
}

/**
 * Build the report SQL. `scope` is the server-computed data scope and is always $1;
 * the client never supplies it.
 */
export function buildReportQuery(input: unknown, scope: ReportScope): BuiltReportQuery {
  if (
    !scope ||
    !Array.isArray(scope.userIds) ||
    scope.userIds.length === 0 ||
    scope.userIds.some((u) => typeof u !== "string" || !u)
  ) {
    throw new ReportSpecError("No data scope for this user.");
  }
  const { spec, dataset } = validateSpec(input);
  const params: unknown[] = [scope.userIds];
  const bind = (v: unknown, cast: string) => {
    params.push(v);
    return `$${params.length}::${cast}`;
  };

  const where: string[] = [];
  for (const f of spec.filters) {
    const col = colOf(dataset, f.column, "Filter");
    const ref = q(col.key);
    const cast = CAST[col.type];
    if (f.op === "in") {
      if (!Array.isArray(f.value) || f.value.length === 0) throw new ReportSpecError(`${col.label}: pick at least one value.`);
      where.push(`${ref} = any(${bind(f.value.map((v) => coerce(col, v)), `${cast}[]`)})`);
      continue;
    }
    if (f.op === "between") {
      if (!Array.isArray(f.value) || f.value.length !== 2) throw new ReportSpecError(`${col.label}: between needs two values.`);
      const [a, b] = f.value.map((v) => coerce(col, v));
      where.push(`${ref} between ${bind(a, cast)} and ${bind(b, cast)}`);
      continue;
    }
    if (Array.isArray(f.value)) throw new ReportSpecError(`${col.label}: one value only.`);
    const v = coerce(col, f.value);
    if (f.op === "contains") {
      where.push(`position(lower(${bind(v, "text")}) in lower(coalesce(${ref}, ''))) > 0`);
      continue;
    }
    const sym = { eq: "=", neq: "is distinct from", gt: ">", gte: ">=", lt: "<", lte: "<=" }[f.op];
    where.push(`${ref} ${sym} ${bind(v, cast)}`);
  }
  if (spec.dateRange?.from) where.push(`${q(dataset.dateColumn)} >= ${bind(spec.dateRange.from, "date")}`);
  if (spec.dateRange?.to) where.push(`${q(dataset.dateColumn)} <= ${bind(spec.dateRange.to, "date")}`);
  const whereSql = where.length ? `where ${where.join("\n   and ")}` : "";
  const from = `from (${dataset.baseSql}\n) d`;

  const columns = outputColumns(spec, dataset);
  const projected = (key: string) => `${civilDateExpr(dataset, key) ?? q(key)} as "${key}"`;
  const select: string[] = [];
  if (spec.groupBy.length) {
    for (const g of spec.groupBy) select.push(projected(g));
  } else if (!spec.aggregates.length) {
    for (const c of spec.columns) select.push(projected(c));
  }
  for (const a of spec.aggregates) select.push(`${aggExpr(a.fn, a.column)} as "${aggAlias(a.fn, a.column)}"`);

  const outKeys = new Set(columns.map((c) => c.key));
  const sort = spec.sort.length
    ? spec.sort
    : outKeys.has(dataset.defaultSort.column)
      ? [dataset.defaultSort]
      : columns.length
        ? [{ column: columns[0].key, dir: "asc" as const }]
        : [];
  for (const s of sort) {
    if (!outKeys.has(s.column)) throw new ReportSpecError(`Sort: "${s.column}" is not in the report.`);
  }
  const orderSql = sort.length
    ? `order by ${sort
        .map((s) => {
          const col = dataset.columns.find((c) => c.key === s.column);
          // A formatted schedule date sorts as text. Order by the civil date itself.
          const expr = col?.type === "date" ? q(s.column) : `"${s.column}"`;
          return `${expr} ${s.dir === "desc" ? "desc" : "asc"} nulls last`;
        })
        .join(", ")}`
    : "";
  const groupSql = spec.groupBy.length ? `group by ${spec.groupBy.map((g) => q(g)).join(", ")}` : "";
  const limitSql = `limit ${bind(spec.limit, "int")}`;

  const text = [`select ${select.join(", ")}`, from, whereSql, groupSql, orderSql, limitSql]
    .filter(Boolean)
    .join("\n");

  // Totals over the whole filtered set (not just the returned page).
  const totalsParams = params.slice(0, params.length - 1);
  const totalSel: string[] = ["count(*)::int as \"__rows\""];
  for (const c of columns) {
    if (!c.total) continue;
    const agg = spec.aggregates.find((a) => aggAlias(a.fn, a.column) === c.key);
    totalSel.push(agg ? `${aggExpr(agg.fn, agg.column)} as "${c.key}"` : `sum(${q(c.key)}) as "${c.key}"`);
  }
  const totalsText = [`select ${totalSel.join(", ")}`, from, whereSql].filter(Boolean).join("\n");

  return { text, params, totalsText, totalsParams, columns, limit: spec.limit };
}

/* ------------------------------------------------------------------ standard reports */

export type StandardReport = { id: string; name: string; description: string; spec: ReportSpecInput };

export const STANDARD_REPORTS: StandardReport[] = [
  {
    id: "std_accepted_estimates",
    name: "Accepted estimates",
    description: "Won, active and closed jobs with sell and contract totals.",
    spec: {
      dataset: "accepted_estimates",
      columns: ["job_number", "job_name", "client", "status", "created_on", "sell_total", "approved_changes", "contract_total"],
      sort: [{ column: "created_on", dir: "desc" }],
    },
  },
  {
    id: "std_job_cost",
    name: "Job cost",
    description: "Estimate vs. actual per job: budget, hours used, labor variance.",
    spec: {
      dataset: "job_cost",
      columns: ["job_number", "job_name", "status", "budget", "est_hours", "actual_hours", "hours_used_pct", "actual_labor_cost", "labor_variance"],
      sort: [{ column: "job_number", dir: "asc" }],
    },
  },
  {
    id: "std_hours_by_job",
    name: "Hours by job, employee and code",
    description: "Total hours grouped by job, employee and time code.",
    spec: {
      dataset: "hours",
      groupBy: ["job_number", "employee", "code"],
      aggregates: [
        { column: "hours", fn: "sum" },
        { column: "ot_hours", fn: "sum" },
      ],
      sort: [{ column: "job_number", dir: "asc" }],
    },
  },
  {
    id: "std_change_orders",
    name: "Change orders",
    description: "Every change order with status and amount.",
    spec: {
      dataset: "change_orders",
      columns: ["job_number", "job_name", "co_number", "title", "status", "amount", "created_on"],
      sort: [{ column: "created_on", dir: "desc" }],
    },
  },
  {
    id: "std_schedule_progress",
    name: "Schedule progress",
    description: "Schedule items: % complete vs. % elapsed, late items first.",
    spec: {
      dataset: "schedule_progress",
      columns: ["job_number", "item", "start_on", "finish_on", "pct_complete", "pct_elapsed", "pct_behind", "late", "office", "office_zone"],
      sort: [
        { column: "late", dir: "desc" },
        { column: "finish_on", dir: "asc" },
      ],
    },
  },
  {
    id: "std_schedule_by_office",
    name: "Schedule by office",
    description: "Schedule days grouped by office. The zone column is that office's time zone.",
    spec: {
      dataset: "schedule_progress",
      groupBy: ["office", "office_zone"],
      aggregates: [{ column: "days", fn: "sum" }],
      sort: [{ column: "office", dir: "asc" }],
    },
  },
];

export function standardById(id: string) {
  return STANDARD_REPORTS.find((s) => s.id === id);
}

/* ------------------------------------------------------------------------ permissions */

export type ReportDefScope = "user" | "shop";

export type ReportViewer = {
  userId: string;
  shopId: string;
  /** May create, edit and delete shared ('shop') reports. */
  canManageShop: boolean;
};

export type ReportOwnership = { scope: ReportDefScope; ownerUserId: string; shopId: string };

/** Slug of the custom shop role that may manage shared reports (shop_roles.slug; label "Reporting"). */
export const REPORTING_ROLE_SLUG = "reporting";

/**
 * Who manages shop (shared) reports:
 *   - owners (role owner, or an owner email);
 *   - developer seats;
 *   - the custom "Reporting" role (slug `reporting`, or a role labelled "Reporting");
 *   - anyone whose Reports module access is set to admin.
 * The admin role name does not manage shared reports on its own.
 */
export function isReportManager(me: {
  role: string;
  roleLabel?: string | null;
  isOwner: boolean;
  isDeveloper: boolean;
  access: Record<string, string>;
}): boolean {
  if (me.isOwner || me.isDeveloper) return true;
  const role = (me.role || "").trim().toLowerCase();
  if (role === "owner" || role === "developer") return true;
  if (role === REPORTING_ROLE_SLUG) return true;
  if ((me.roleLabel || "").trim().toLowerCase() === "reporting") return true;
  return me.access.report === "admin";
}

export function canSeeReport(viewer: ReportViewer, def: ReportOwnership): boolean {
  if (def.scope === "shop") return def.shopId === viewer.shopId;
  return def.ownerUserId === viewer.userId;
}

export function canWriteReport(viewer: ReportViewer, def: ReportOwnership): boolean {
  if (def.scope === "shop") return viewer.canManageShop && def.shopId === viewer.shopId;
  return def.ownerUserId === viewer.userId;
}

/**
 * Moving a report between My reports and Shop reports (managers only):
 *   to 'shop': your own private report, or a shop report already in your shop;
 *   to 'user': a shop report in your shop; it becomes yours.
 */
export function canMoveReport(viewer: ReportViewer, def: ReportOwnership, to: ReportDefScope): boolean {
  if (!viewer.canManageShop) return false;
  if (to === "shop") {
    return def.scope === "shop" ? def.shopId === viewer.shopId : def.ownerUserId === viewer.userId;
  }
  return def.scope === "shop" && def.shopId === viewer.shopId;
}
