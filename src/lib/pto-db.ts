import { customLevelRule, isLegacySupervisor, loadApprovalLevels } from "./approval-levels.ts";
import { approvalRule, cleanReason, type Approver } from "./approvals-core.ts";
import { shopUserIds, type Query } from "./approvals-settings.ts";
import { MANAGER_REQUIRED } from "./manager-flag.ts";
import { formatPtoHours, ptoAddDays, ptoAvailable, vacationSpan } from "./pto-core.ts";
import { readShopTime } from "./time-shop.ts";

/**
 * Vacation request storage. The server functions in pto.ts sign the caller in
 * and write the change log. These steps take a shop-scoped query.
 */

export type PtoRequestRow = {
  id: number;
  userId: string;
  employeeId: number;
  name: string;
  start: string;
  end: string;
  hours: number;
  status: "pending" | "approved" | "denied";
  note: string;
  denyReason: string;
  createdAt: string;
  canDecide: boolean;
  why: string;
};

export type MyPto = {
  ready: boolean;
  balanceHours: number;
  pendingHours: number;
  availableHours: number;
  dayHours: number;
  managerName: string;
  requests: PtoRequestRow[];
};

export async function ptoReady(q: Query): Promise<boolean> {
  const rows = await q<{ t: string | null }>(`select to_regclass('public.pto_requests')::text as t`);
  return Boolean(rows[0]?.t);
}

type SubjectRow = { user_id: string; sup_user: string | null; sup_name: string | null };

async function subjectOf(q: Query, shopId: string, userId: string): Promise<SubjectRow | null> {
  const rows = await q<SubjectRow>(
    `select e.user_id, s.user_id as sup_user, s.name as sup_name
       from employees e
       left join employees s on s.id = e.supervisor_employee_id and s.shop_id = e.shop_id and s.active and s.user_id is not null
      where e.shop_id = $1 and e.user_id = $2
      limit 1`,
    [shopId, userId],
  );
  return rows[0] ?? null;
}

async function ruleFor(q: Query, a: Approver, subjectUserId: string, hours: number): Promise<{ ok: boolean; reason: string }> {
  const subject = await subjectOf(q, a.shopId, subjectUserId);
  const supervisorUserId = subject?.sup_user && subject.sup_user !== subjectUserId ? subject.sup_user : null;
  const levels = await loadApprovalLevels(q, a.shopId);
  const body = { userId: subjectUserId, supervisorUserId };
  if (isLegacySupervisor(levels.timesheets)) return approvalRule(a, body);
  return customLevelRule(levels.timesheets, hours, a, body, "timesheet");
}

function mapRow(r: {
  id: number;
  user_id: string;
  employee_id: number;
  name: string;
  start_date: string;
  end_date: string;
  hours: number;
  status: string;
  note: string;
  deny_reason: string;
  created_at: string;
}, rule: { ok: boolean; reason: string }): PtoRequestRow {
  const status = r.status === "approved" || r.status === "denied" ? r.status : "pending";
  return {
    id: Number(r.id),
    userId: r.user_id,
    employeeId: Number(r.employee_id),
    name: r.name || "Employee",
    start: String(r.start_date).slice(0, 10),
    end: String(r.end_date).slice(0, 10),
    hours: Number(r.hours) || 0,
    status,
    note: r.note || "",
    denyReason: r.deny_reason || "",
    createdAt: r.created_at || "",
    canDecide: status === "pending" && rule.ok,
    why: rule.reason,
  };
}

export async function myPtoFor(q: Query, userId: string, shopId: string): Promise<MyPto> {
  if (!(await ptoReady(q))) {
    return { ready: false, balanceHours: 0, pendingHours: 0, availableHours: 0, dayHours: 8, managerName: "", requests: [] };
  }
  const shop = await readShopTime(q, shopId);
  const dayHours = Number(shop.dayHours) || 8;
  const who = await q<{ id: number; pto_hours: number; sup_name: string | null; sup_manager: boolean | null }>(
    `select e.id, e.pto_hours, s.name as sup_name, s.is_manager as sup_manager
       from employees e
       left join employees s on s.id = e.supervisor_employee_id and s.shop_id = e.shop_id and s.active
      where e.shop_id = $1 and e.user_id = $2
      limit 1`,
    [shopId, userId],
  );
  const emp = who[0];
  if (!emp) {
    return { ready: true, balanceHours: 0, pendingHours: 0, availableHours: 0, dayHours, managerName: "", requests: [] };
  }
  const pending = await q<{ hours: number }>(
    `select coalesce(sum(hours), 0) as hours from pto_requests where shop_id = $1 and user_id = $2 and status = 'pending'`,
    [shopId, userId],
  );
  const pendingHours = Number(pending[0]?.hours) || 0;
  const balanceHours = Number(emp.pto_hours) || 0;
  const rows = await q<{
    id: number; user_id: string; employee_id: number; name: string; start_date: string; end_date: string;
    hours: number; status: string; note: string; deny_reason: string; created_at: string;
  }>(
    `select r.id, r.user_id, r.employee_id, e.name, r.start_date::text as start_date, r.end_date::text as end_date,
            r.hours, r.status, r.note, r.deny_reason, r.created_at::text as created_at
       from pto_requests r
       join employees e on e.id = r.employee_id and e.shop_id = r.shop_id
      where r.shop_id = $1 and r.user_id = $2
      order by r.created_at desc
      limit 20`,
    [shopId, userId],
  );
  const managerName = emp.sup_manager === true && emp.sup_name ? emp.sup_name : "";
  return {
    ready: true,
    balanceHours,
    pendingHours,
    availableHours: ptoAvailable(balanceHours, pendingHours),
    dayHours,
    managerName,
    requests: rows.map((r) => mapRow(r, { ok: false, reason: "" })),
  };
}

export async function requestPtoFor(
  q: Query,
  userId: string,
  shopId: string,
  input: { start: string; end: string; note: string },
): Promise<{ id: number; hours: number; start: string; end: string }> {
  if (!(await ptoReady(q))) throw new Error("PTO is not set up on this deployment yet.");
  if (input.end < input.start) throw new Error("The end date is before the start date.");
  if (ptoAddDays(input.start, 366) < input.end) throw new Error("Pick a shorter stretch.");
  const shop = await readShopTime(q, shopId);
  const span = vacationSpan(input.start, input.end, Number(shop.dayHours) || 8);
  if (span.days < 1 || span.hours <= 0) throw new Error("Pick at least one weekday. Saturday and Sunday are not vacation days.");
  const note = input.note.replace(/\s+/g, " ").trim().slice(0, 500);
  const emp = (await q<{ id: number; pto_hours: number; name: string }>(
    `select id, pto_hours, name from employees where shop_id = $1 and user_id = $2 and active limit 1`,
    [shopId, userId],
  ))[0];
  if (!emp) throw new Error("You are not on this shop's people list.");
  const pending = await q<{ hours: number }>(
    `select coalesce(sum(hours), 0) as hours from pto_requests where shop_id = $1 and user_id = $2 and status = 'pending'`,
    [shopId, userId],
  );
  const available = ptoAvailable(Number(emp.pto_hours) || 0, Number(pending[0]?.hours) || 0);
  if (span.hours > available + 0.001) {
    throw new Error(`That is ${formatPtoHours(span.hours)} hours. You have ${formatPtoHours(available)} available.`);
  }
  const clash = await q<{ id: number }>(
    `select id from pto_requests
      where shop_id = $1 and user_id = $2 and status in ('pending', 'approved')
        and start_date <= $4::date and end_date >= $3::date
      limit 1`,
    [shopId, userId, input.start, input.end],
  );
  if (clash[0]) throw new Error("Those dates overlap time you already asked for or already have off.");
  const inserted = await q<{ id: number }>(
    `insert into pto_requests (shop_id, user_id, employee_id, start_date, end_date, hours, note)
     values ($1, $2, $3, $4, $5, $6, $7)
     returning id`,
    [shopId, userId, emp.id, input.start, input.end, span.hours, note],
  );
  return { id: Number(inserted[0].id), hours: span.hours, start: input.start, end: input.end };
}

export async function listPtoForApprover(q: Query, a: Approver, view: "pending" | "approved" | "denied"): Promise<PtoRequestRow[]> {
  if (!(await ptoReady(q))) return [];
  const users = await shopUserIds(q, { userId: a.userId, shopId: a.shopId, canEdit: false });
  const status = view === "pending" ? "pending" : view === "approved" ? "approved" : "denied";
  const rows = await q<{
    id: number; user_id: string; employee_id: number; name: string; start_date: string; end_date: string;
    hours: number; status: string; note: string; deny_reason: string; created_at: string;
  }>(
    `select r.id, r.user_id, r.employee_id, e.name, r.start_date::text as start_date, r.end_date::text as end_date,
            r.hours, r.status, r.note, r.deny_reason, r.created_at::text as created_at
       from pto_requests r
       join employees e on e.id = r.employee_id and e.shop_id = r.shop_id
      where r.shop_id = $1 and r.user_id = any($2::text[]) and r.status = $3
      order by r.created_at asc
      limit 100`,
    [a.shopId, users, status],
  );
  const out: PtoRequestRow[] = [];
  for (const row of rows) {
    const rule = row.status === "pending" ? await ruleFor(q, a, row.user_id, Number(row.hours) || 0) : { ok: false, reason: "" };
    const item = mapRow(row, rule);
    if (view === "pending" && !item.canDecide) continue;
    out.push(item);
  }
  return out;
}

export async function decidePtoFor(
  q: Query,
  a: Approver,
  id: number,
  decision: "approved" | "denied",
  reason: string,
): Promise<{ name: string; start: string; end: string; hours: number; userId: string }> {
  if (!(await ptoReady(q))) throw new Error("PTO is not set up on this deployment yet.");
  const users = await shopUserIds(q, { userId: a.userId, shopId: a.shopId, canEdit: false });
  const row = (await q<{
    id: number; user_id: string; employee_id: number; name: string; start_date: string; end_date: string;
    hours: number; status: string;
  }>(
    `select r.id, r.user_id, r.employee_id, e.name, r.start_date::text as start_date, r.end_date::text as end_date, r.hours, r.status
       from pto_requests r
       join employees e on e.id = r.employee_id and e.shop_id = r.shop_id
      where r.id = $1 and r.shop_id = $2 and r.user_id = any($3::text[])
      limit 1`,
    [id, a.shopId, users],
  ))[0];
  if (!row) throw new Error("That request is not on this shop.");
  if (row.status !== "pending") throw new Error("That request was already decided.");
  const hours = Number(row.hours) || 0;
  const rule = await ruleFor(q, a, row.user_id, hours);
  if (!rule.ok) throw new Error(rule.reason || MANAGER_REQUIRED);
  if (decision === "denied") {
    const why = cleanReason(reason, "a reason for the denial");
    const updated = await q<{ id: number }>(
      `update pto_requests
          set status = 'denied', decided_by = $2, decided_at = now(), deny_reason = $3
        where id = $1 and shop_id = $4 and status = 'pending'
        returning id`,
      [id, a.userId, why, a.shopId],
    );
    if (!updated[0]) throw new Error("That request was already decided.");
  } else {
    const took = await q<{ id: number }>(
      `update employees set pto_hours = pto_hours - $1
        where id = $2 and shop_id = $3 and pto_hours >= $1
        returning id`,
      [hours, row.employee_id, a.shopId],
    );
    if (!took[0]) throw new Error("Not enough PTO hours left to approve this.");
    const updated = await q<{ id: number }>(
      `update pto_requests
          set status = 'approved', decided_by = $2, decided_at = now(), deny_reason = ''
        where id = $1 and shop_id = $3 and status = 'pending'
        returning id`,
      [id, a.userId, a.shopId],
    );
    if (!updated[0]) throw new Error("That request was already decided.");
  }
  return {
    name: row.name || "Employee",
    start: String(row.start_date).slice(0, 10),
    end: String(row.end_date).slice(0, 10),
    hours,
    userId: row.user_id,
  };
}

export async function countPtoPending(q: Query, a: Approver): Promise<number> {
  return (await listPtoForApprover(q, a, "pending").catch(() => [])).length;
}

