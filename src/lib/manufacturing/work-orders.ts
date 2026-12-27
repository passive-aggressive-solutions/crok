/**
 * Work order store. The module gate is the caller's job.
 * A missing table is ignored so an older database still lists other approvals.
 */
import type { Approver, QueueItem } from "../approvals-core.ts";
import { customLevelRule } from "../approval-levels.ts";
import type { Query } from "../approvals-settings.ts";
import { approvalHref, closeMfgTodos, leadRecipients, noteMfg } from "./notify.ts";
import {
  DEFAULT_DISCIPLINES,
  DEFAULT_POOL_PREFIX,
  cleanPoolPrefix,
  formatWorkOrderNumber,
  isWoType,
  needsReleaseApproval,
  nextWorkOrderStatus,
  planningDisciplinesFromReview,
  releaseBlock,
  resumeStatus,
  reviewWantsPlanning,
  type ReleaseSettings,
  type WoAction,
  type WoKind,
  type WoStatus,
  type WoTreeOrder,
  type WoType,
} from "./work-order-core.ts";
import type { ManufacturingAccess } from "./roles.ts";
import { assertUlReleaseReady } from "./ul.ts";

export type WorkOrderRow = WoTreeOrder & {
  discipline: string;
  amount: number | null;
  approvalStatus: string;
  typeLocked: boolean;
  holdStatus: string | null;
  projectId: number | null;
  shellId: number | null;
  reviewId: number | null;
  parentWoId: number | null;
  createdBy: string;
};

type DbOrder = {
  id: string | number;
  wo_type: string;
  kind: string;
  status: string;
  hold_status: string | null;
  discipline: string;
  title: string;
  number: string | null;
  type_locked: boolean;
  field_job_id: number | null;
  project_id: number | null;
  shell_id: number | null;
  shell_name: string;
  review_id: number | null;
  parent_wo_id: number | null;
  amount: string | number | null;
  approval_status: string;
  created_by: string;
  job_number: string | null;
  job_name: string | null;
};

function missingRelation(err: unknown): boolean {
  const code = err && typeof err === "object" && "code" in err ? String((err as { code?: unknown }).code ?? "") : "";
  if (code === "42P01" || code === "42703") return true;
  const message = err instanceof Error ? err.message : "";
  return /does not exist/i.test(message);
}

function num(value: string | number | null | undefined): number | null {
  if (value == null || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function mapOrder(row: DbOrder): WorkOrderRow {
  const woType: WoType = row.wo_type === "ul" ? "ul" : "general";
  const kind = (row.kind === "stock" || row.kind === "planning" ? row.kind : "job") as WoKind;
  const status = row.status as WoStatus;
  const jobLabel = row.field_job_id == null ? "" : [row.job_number, row.job_name].filter(Boolean).join(" ") || "Job";
  return {
    id: Number(row.id),
    title: row.title,
    number: row.number,
    woType,
    kind,
    status,
    fieldJobId: row.field_job_id == null ? null : Number(row.field_job_id),
    jobLabel,
    shellKey: row.shell_id == null ? row.shell_name || "none" : String(row.shell_id),
    shellLabel: row.shell_name || "No shell",
    discipline: row.discipline,
    amount: num(row.amount),
    approvalStatus: row.approval_status,
    typeLocked: row.type_locked === true,
    holdStatus: row.hold_status,
    projectId: row.project_id == null ? null : Number(row.project_id),
    shellId: row.shell_id == null ? null : Number(row.shell_id),
    reviewId: row.review_id == null ? null : Number(row.review_id),
    parentWoId: row.parent_wo_id == null ? null : Number(row.parent_wo_id),
    createdBy: row.created_by,
  };
}

const ORDER_SQL = `
  select w.id, w.wo_type, w.kind, w.status, w.hold_status, w.discipline, w.title, w.number,
         w.type_locked, w.field_job_id, w.project_id, w.shell_id, w.shell_name, w.review_id,
         w.parent_wo_id, w.amount, w.approval_status, w.created_by,
         j.number as job_number, j.name as job_name
    from work_orders w
    left join field_jobs j on j.id = w.field_job_id
`;

export async function ensureDisciplines(q: Query, shopId: string): Promise<{ code: string; label: string }[]> {
  const rows = await q<{ code: string; label: string }>(
    `select code, label from work_order_disciplines where shop_id = $1 and active = true order by sort_order, code`,
    [shopId],
  );
  if (rows.length) return rows;
  for (const row of DEFAULT_DISCIPLINES) {
    await q(
      `insert into work_order_disciplines (shop_id, code, label, sort_order)
       values ($1, $2, $3, $4)
       on conflict (shop_id, code) do nothing`,
      [shopId, row.code, row.label, row.sort],
    );
  }
  return DEFAULT_DISCIPLINES.map((row) => ({ code: row.code, label: row.label }));
}

export async function addDiscipline(q: Query, shopId: string, code: string, label: string): Promise<void> {
  const cleanCode = code.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40);
  const cleanLabel = label.trim().slice(0, 80);
  if (!cleanCode || !cleanLabel) throw new Error("A discipline needs a code and a name.");
  await q(
    `insert into work_order_disciplines (shop_id, code, label, sort_order)
     values ($1, $2, $3, 50)
     on conflict (shop_id, code) do update set label = excluded.label, active = true`,
    [shopId, cleanCode, cleanLabel],
  );
}

export async function readReleaseSettings(q: Query, shopId: string): Promise<ReleaseSettings> {
  const rows = await q<{ release_approval: boolean; release_threshold: string | number | null }>(
    `select release_approval, release_threshold from work_order_settings where shop_id = $1`,
    [shopId],
  ).catch((err) => {
    if (missingRelation(err)) return [];
    throw err;
  });
  const row = rows[0];
  return {
    releaseApproval: row?.release_approval === true,
    releaseThreshold: num(row?.release_threshold ?? null),
  };
}

export async function saveReleaseSettings(
  q: Query,
  shopId: string,
  userId: string,
  settings: ReleaseSettings,
): Promise<ReleaseSettings> {
  const threshold = settings.releaseThreshold == null || !Number.isFinite(settings.releaseThreshold) ? null : Math.round(settings.releaseThreshold * 100) / 100;
  await q(
    `insert into work_order_settings (shop_id, release_approval, release_threshold, updated_by, updated_at)
     values ($1, $2, $3, $4, now())
     on conflict (shop_id) do update set
       release_approval = excluded.release_approval,
       release_threshold = excluded.release_threshold,
       updated_by = excluded.updated_by,
       updated_at = now()`,
    [shopId, settings.releaseApproval, threshold, userId],
  );
  return { releaseApproval: settings.releaseApproval, releaseThreshold: threshold };
}

/**
 * A published contract review can plan work orders before the job exists.
 * Once a job is opened from that estimate, tie those planning orders to it so
 * they can be released. Only orders still in planning or draft are touched,
 * and only a job in the same shop counts.
 */
async function attachPlanningJobs(q: Query, shopId: string): Promise<void> {
  try {
    await q(
      `update work_orders w
          set field_job_id = j.id, updated_at = now()
         from (
           select distinct on (source_project_id) id, source_project_id
             from field_jobs
            where source_project_id is not null
              and coalesce(nullif(btrim(to_jsonb(field_jobs) ->> 'shop_id'), ''), $1) = $1
            order by source_project_id, id desc
         ) j
        where w.shop_id = $1
          and w.kind = 'planning'
          and w.field_job_id is null
          and w.project_id = j.source_project_id
          and w.status in ('planning', 'draft')`,
      [shopId],
    );
  } catch (err) {
    if (missingRelation(err)) return;
    throw err;
  }
}

export async function listWorkOrders(q: Query, shopId: string): Promise<WorkOrderRow[]> {
  await attachPlanningJobs(q, shopId);
  const rows = await q<DbOrder>(`${ORDER_SQL} where w.shop_id = $1 order by w.id`, [shopId]);
  return rows.map(mapOrder);
}

export async function readPoolPrefixes(q: Query, shopId: string): Promise<{ ul: string; general: string }> {
  const rows = await q<{ pool: string; prefix: string }>(
    `select pool, prefix from work_order_pools where shop_id = $1`,
    [shopId],
  ).catch((err) => {
    if (missingRelation(err)) return [];
    throw err;
  });
  return {
    ul: cleanPoolPrefix(rows.find((row) => row.pool === "ul")?.prefix ?? "", DEFAULT_POOL_PREFIX.ul),
    general: cleanPoolPrefix(rows.find((row) => row.pool === "general")?.prefix ?? "", DEFAULT_POOL_PREFIX.general),
  };
}

export async function savePoolPrefixes(q: Query, shopId: string, prefixes: { ul: string; general: string }): Promise<{ ul: string; general: string }> {
  const saved = {
    ul: cleanPoolPrefix(prefixes.ul, DEFAULT_POOL_PREFIX.ul),
    general: cleanPoolPrefix(prefixes.general, DEFAULT_POOL_PREFIX.general),
  };
  for (const pool of ["ul", "general"] as const) {
    await q(
      `insert into work_order_pools (shop_id, pool, prefix, next_no)
       values ($1, $2, $3, 1)
       on conflict (shop_id, pool) do update set prefix = excluded.prefix`,
      [shopId, pool, saved[pool]],
    );
  }
  return saved;
}

async function takeNumber(q: Query, shopId: string, pool: WoType): Promise<string> {
  const fallback = DEFAULT_POOL_PREFIX[pool];
  const rows = await q<{ n: number; prefix: string }>(
    `insert into work_order_pools (shop_id, pool, prefix, next_no)
     values ($1, $2, $3, 2)
     on conflict (shop_id, pool) do update set next_no = work_order_pools.next_no + 1
     returning next_no - 1 as n, work_order_pools.prefix`,
    [shopId, pool, fallback],
  );
  return formatWorkOrderNumber(rows[0]?.prefix ?? fallback, Number(rows[0]?.n) || 1);
}

async function event(q: Query, shopId: string, id: number, action: string, from: string | null, to: string | null, actor: string, note = "") {
  await q(
    `insert into work_order_events (shop_id, work_order_id, action, from_status, to_status, actor, note)
     values ($1, $2, $3, $4, $5, $6, $7)`,
    [shopId, id, action, from, to, actor, note],
  );
}

export async function createWorkOrder(
  q: Query,
  input: {
    shopId: string;
    userId: string;
    title: string;
    woType: WoType;
    discipline: string;
    kind: "job" | "stock";
    fieldJobId: number | null;
    projectId: number | null;
    shellId?: number | null;
    shellName?: string;
    parentWoId?: number | null;
    amount: number | null;
  },
): Promise<WorkOrderRow> {
  const title = input.title.trim().slice(0, 160);
  if (!title) throw new Error("A work order needs a title.");
  const disciplines = await ensureDisciplines(q, input.shopId);
  if (!disciplines.some((row) => row.code === input.discipline)) throw new Error("That discipline is not on this shop.");
  if (input.kind === "job" && input.fieldJobId == null) throw new Error("A job work order needs a job.");
  if (input.kind === "stock" && input.fieldJobId != null) throw new Error("A stock work order has no job.");
  const linked = await resolveShellAndParent(q, input.shopId, input.fieldJobId, input.shellId ?? null, input.parentWoId ?? null, input.shellName ?? "");
  const rows = await q<{ id: number }>(
    `insert into work_orders (
       shop_id, wo_type, kind, status, discipline, title, field_job_id, project_id, shell_id, shell_name, parent_wo_id, amount, created_by
     ) values ($1, $2, $3, 'draft', $4, $5, $6, $7, $8, $9, $10, $11, $12)
     returning id`,
    [
      input.shopId,
      input.woType,
      input.kind,
      input.discipline,
      title,
      input.fieldJobId,
      input.projectId,
      linked.shellId,
      linked.shellName,
      linked.parentWoId,
      input.amount,
      input.userId,
    ],
  );
  const id = Number(rows[0]?.id);
  await event(q, input.shopId, id, "create", null, "draft", input.userId);
  await noteMfg(q, {
    shopId: input.shopId,
    kind: "wo_created",
    subjectKind: "work_order",
    subjectId: String(id),
    actorId: input.userId,
    title: `Work order created: ${title}`,
    detail: input.discipline,
    href: "/manufacture",
    dedupeKey: `wo-created:${id}`,
    recipientIds: await leadRecipients(q, input.shopId, []),
  });
  const listed = await listWorkOrders(q, input.shopId);
  const order = listed.find((row) => row.id === id);
  if (!order) throw new Error("That work order was not stored.");
  return order;
}

async function loadOne(q: Query, shopId: string, id: number): Promise<WorkOrderRow | null> {
  const rows = await q<DbOrder>(`${ORDER_SQL} where w.shop_id = $1 and w.id = $2`, [shopId, id]);
  return rows[0] ? mapOrder(rows[0]) : null;
}

function gateOf(order: WorkOrderRow) {
  return {
    kind: order.kind,
    status: order.status,
    fieldJobId: order.fieldJobId,
    approvalStatus: order.approvalStatus,
    typeLocked: order.typeLocked,
  };
}

export async function setWorkOrderType(q: Query, shopId: string, userId: string, id: number, woType: WoType): Promise<WorkOrderRow> {
  const order = await loadOne(q, shopId, id);
  if (!order) throw new Error("That work order was not found.");
  if (nextWorkOrderStatus(gateOf(order), "set-type") == null && order.status !== "draft" && order.status !== "planning") {
    throw new Error("The type is locked.");
  }
  if (order.typeLocked) throw new Error("The type is locked.");
  if (!isWoType(woType)) throw new Error("Type is UL or General.");
  await q(`update work_orders set wo_type = $1, updated_at = now() where shop_id = $2 and id = $3 and type_locked = false`, [
    woType,
    shopId,
    id,
  ]);
  if (woType === "general") {
    await q(`update work_orders set ul_program_id = null where shop_id = $1 and id = $2`, [shopId, id]).catch((err) => {
      if (!missingRelation(err)) throw err;
    });
  }
  await event(q, shopId, id, "set-type", order.woType, woType, userId);
  const next = await loadOne(q, shopId, id);
  if (!next) throw new Error("That work order was not found.");
  return next;
}

export async function moveWorkOrder(
  q: Query,
  shopId: string,
  userId: string,
  id: number,
  action: Exclude<WoAction, "release" | "set-type">,
): Promise<WorkOrderRow> {
  const order = await loadOne(q, shopId, id);
  if (!order) throw new Error("That work order was not found.");
  const next = action === "resume" ? (order.status === "hold" ? resumeStatus(order.holdStatus) : null) : nextWorkOrderStatus(gateOf(order), action);
  if (!next) throw new Error("That move is not allowed.");
  if (action === "complete") await assertUlReleaseReady(q, shopId, order.id, order.woType);
  const hold = action === "hold" ? order.status : null;
  await q(
    `update work_orders set status = $1, hold_status = $2, updated_at = now() where shop_id = $3 and id = $4`,
    [next, hold, shopId, id],
  );
  await event(q, shopId, id, action, order.status, next, userId);
  if (action === "hold") {
    await noteMfg(q, {
      shopId,
      kind: "wo_held",
      subjectKind: "work_order",
      subjectId: String(id),
      actorId: userId,
      title: `On hold: ${order.title}`,
      detail: order.number || order.discipline,
      href: "/manufacture",
      dedupeKey: `wo-held:${id}:${order.status}:${Date.now()}`,
      recipientIds: await leadRecipients(q, shopId, []),
    });
  }
  if (action === "complete") {
    await noteMfg(q, {
      shopId,
      kind: "wo_completed",
      subjectKind: "work_order",
      subjectId: String(id),
      actorId: userId,
      title: `Complete: ${order.title}`,
      detail: order.number || "",
      href: "/manufacture",
      dedupeKey: `wo-completed:${id}`,
      recipientIds: await leadRecipients(q, shopId, []),
    });
    await closeMfgTodos(q, shopId, "wo_released", "work_order", String(id));
  }
  if (action === "resume") await closeMfgTodos(q, shopId, "wo_held", "work_order", String(id));
  const saved = await loadOne(q, shopId, id);
  if (!saved) throw new Error("That work order was not found.");
  return saved;
}

export async function releaseWorkOrder(q: Query, shopId: string, userId: string, id: number): Promise<WorkOrderRow & { pending: boolean }> {
  await attachPlanningJobs(q, shopId);
  const order = await loadOne(q, shopId, id);
  if (!order) throw new Error("That work order was not found.");
  const block = releaseBlock(gateOf(order));
  if (block) throw new Error(block);
  await assertUlReleaseReady(q, shopId, order.id, order.woType);
  const settings = await readReleaseSettings(q, shopId);
  if (needsReleaseApproval(settings, order.amount)) {
    await q(
      `update work_orders set approval_status = 'pending', updated_at = now() where shop_id = $1 and id = $2`,
      [shopId, id],
    );
    await event(q, shopId, id, "release-ask", order.status, order.status, userId);
    await noteMfg(q, {
      shopId,
      kind: "release_approval_needed",
      subjectKind: "work_order",
      subjectId: String(id),
      actorId: userId,
      title: `Release approval: ${order.title}`,
      detail: order.discipline,
      href: approvalHref("work_order", id),
      dedupeKey: `release-approval:${id}`,
      recipientIds: await leadRecipients(q, shopId, [userId]),
    });
    const saved = await loadOne(q, shopId, id);
    if (!saved) throw new Error("That work order was not found.");
    return { ...saved, pending: true };
  }
  return { ...(await lockRelease(q, shopId, userId, order)), pending: false };
}

async function lockRelease(q: Query, shopId: string, userId: string, order: WorkOrderRow): Promise<WorkOrderRow> {
  await assertUlReleaseReady(q, shopId, order.id, order.woType);
  const number = order.number ?? (await takeNumber(q, shopId, order.woType));
  await q(
    `update work_orders
        set status = 'released', number = $1, type_locked = true, approval_status = 'approved',
            released_by = $2, released_at = now(), hold_status = null, updated_at = now()
      where shop_id = $3 and id = $4`,
    [number, userId, shopId, order.id],
  );
  await event(q, shopId, order.id, "release", order.status, "released", userId, number);
  await noteMfg(q, {
    shopId,
    kind: "wo_released",
    subjectKind: "work_order",
    subjectId: String(order.id),
    actorId: userId,
    title: `Released: ${number}`,
    detail: order.title,
    href: "/manufacture",
    dedupeKey: `wo-released:${order.id}`,
    recipientIds: await leadRecipients(q, shopId, []),
  });
  await closeMfgTodos(q, shopId, "release_approval_needed", "work_order", String(order.id));
  await closeMfgTodos(q, shopId, "wo_created", "work_order", String(order.id));
  const saved = await loadOne(q, shopId, order.id);
  if (!saved) throw new Error("That work order was not found.");
  return saved;
}

function mayApproveRelease(actor: Approver, createdBy: string, amount: number): boolean {
  const rule = customLevelRule(
    [{ from: 0, roles: ["admin", "owner", "manufacturing_manager"], supervisor: false, pm: false }],
    amount,
    actor,
    { userId: createdBy },
    "timesheet",
  );
  return rule.ok;
}

export async function decideWorkOrderRelease(
  q: Query,
  actor: Approver,
  id: number,
  decision: "approved" | "rejected",
  reason = "",
): Promise<{ id: number; label: string; submitter: string; amount: number }> {
  const order = await loadOne(q, actor.shopId, id);
  if (!order || order.approvalStatus !== "pending") throw new Error("That release is not waiting.");
  if (!mayApproveRelease(actor, order.createdBy, order.amount ?? 0)) throw new Error("You cannot approve this release.");
  if (decision === "rejected") {
    await q(
      `update work_orders set approval_status = 'rejected', updated_at = now() where shop_id = $1 and id = $2 and approval_status = 'pending'`,
      [actor.shopId, id],
    );
    await event(q, actor.shopId, id, "release-rejected", order.status, order.status, actor.userId, reason);
  } else {
    await lockRelease(q, actor.shopId, actor.userId, order);
  }
  return { id, label: order.title, submitter: order.createdBy, amount: order.amount ?? 0 };
}

async function resolveShellAndParent(
  q: Query,
  shopId: string,
  fieldJobId: number | null,
  shellId: number | null,
  parentWoId: number | null,
  shellName: string,
): Promise<{ shellId: number | null; shellName: string; parentWoId: number | null }> {
  let linkedShell = shellId;
  let linkedName = shellName.trim().slice(0, 120);
  let parent = parentWoId;
  if (linkedShell != null) {
    try {
      const shells = await q<{ name: string }>(`select name from estimate_builder_shells where id = $1`, [linkedShell]);
      if (!shells[0]) throw new Error("That shell was not found.");
      if (!linkedName) linkedName = shells[0].name;
    } catch (err) {
      if (missingRelation(err)) throw new Error("That shell was not found.");
      throw err;
    }
  }
  if (parent != null) {
    const rows = await q<{ id: number }>(`select id from work_orders where shop_id = $1 and id = $2`, [shopId, parent]);
    if (!rows[0]) throw new Error("That parent work order was not found.");
  }
  if (fieldJobId != null) {
    const job = await q<{ id: number }>(`select id from field_jobs where id = $1`, [fieldJobId]).catch((err) => {
      if (missingRelation(err)) return [] as { id: number }[];
      throw err;
    });
    if (!job[0]) throw new Error("That job was not found.");
  }
  return { shellId: linkedShell, shellName: linkedName, parentWoId: parent };
}

export type WorkOrderJobOption = { id: number; number: string; name: string };
export type WorkOrderShellOption = { id: number; name: string; kind: "shell" | "wo" };

export async function searchWorkOrderJobs(q: Query, shopId: string, query: string, limit = 20): Promise<WorkOrderJobOption[]> {
  const like = `%${query.trim()}%`;
  const rows = await q<{ id: number; number: string; name: string }>(
    `select id, number, coalesce(name, '') as name
       from field_jobs
      where shop_id = $1
        and ($2 = '' or number ilike $3 or coalesce(name, '') ilike $3 or coalesce(client, '') ilike $3)
      order by id desc
      limit $4`,
    [shopId, query.trim(), like, Math.min(Math.max(limit, 1), 40)],
  ).catch((err) => {
    if (missingRelation(err)) return [];
    throw err;
  });
  return rows.map((row) => ({ id: Number(row.id), number: row.number, name: row.name }));
}

export async function listWorkOrderShells(q: Query, shopId: string, fieldJobId: number): Promise<WorkOrderShellOption[]> {
  const job = await q<{ source_project_id: number | null }>(
    `select source_project_id from field_jobs where id = $1 and shop_id = $2`,
    [fieldJobId, shopId],
  ).catch((err) => {
    if (missingRelation(err)) return [];
    throw err;
  });
  const projectId = job[0]?.source_project_id == null ? null : Number(job[0].source_project_id);
  const shells = projectId == null
    ? []
    : await q<{ id: number; name: string }>(
        `select id, name from estimate_builder_shells where project_id = $1 order by sort_order, id`,
        [projectId],
      ).catch((err) => {
        if (missingRelation(err)) return [];
        throw err;
      });
  const parents = await q<{ id: number; title: string; number: string | null }>(
    `select id, title, number from work_orders where shop_id = $1 and field_job_id = $2 order by id`,
    [shopId, fieldJobId],
  ).catch((err) => {
    if (missingRelation(err)) return [];
    throw err;
  });
  return [
    ...shells.map((row) => ({ id: Number(row.id), name: row.name || `Shell ${row.id}`, kind: "shell" as const })),
    ...parents.map((row) => ({ id: Number(row.id), name: row.number || row.title, kind: "wo" as const })),
  ];
}

export async function createWorkOrderShell(
  q: Query,
  input: { shopId: string; fieldJobId: number; name: string },
): Promise<WorkOrderShellOption> {
  const name = input.name.trim().slice(0, 120);
  if (!name) throw new Error("A shell needs a name.");
  const job = await q<{ source_project_id: number | null; user_id: string }>(
    `select source_project_id, user_id from field_jobs where id = $1 and shop_id = $2`,
    [input.fieldJobId, input.shopId],
  );
  const projectId = job[0]?.source_project_id == null ? null : Number(job[0].source_project_id);
  if (!job[0] || projectId == null) throw new Error("That job has no estimate to attach a shell to.");
  const userId = job[0].user_id;
  let zone = await q<{ id: number }>(
    `select id from estimate_builder_zones where project_id = $1 order by sort_order, id limit 1`,
    [projectId],
  );
  if (!zone[0]) {
    let area = await q<{ id: number }>(
      `select id from estimate_builder_areas where project_id = $1 order by sort_order, id limit 1`,
      [projectId],
    );
    if (!area[0]) {
      area = await q<{ id: number }>(
        `insert into estimate_builder_areas (user_id, project_id, name) values ($1, $2, 'Area 1') returning id`,
        [userId, projectId],
      );
    }
    let system = await q<{ id: number }>(
      `select id from estimate_builder_systems where project_id = $1 order by sort_order, id limit 1`,
      [projectId],
    );
    if (!system[0]) {
      system = await q<{ id: number }>(
        `insert into estimate_builder_systems (user_id, project_id, area_id, name) values ($1, $2, $3, 'System 1') returning id`,
        [userId, projectId, area[0]!.id],
      );
    }
    zone = await q<{ id: number }>(
      `insert into estimate_builder_zones (user_id, project_id, system_id, name) values ($1, $2, $3, 'Zone 1') returning id`,
      [userId, projectId, system[0]!.id],
    );
  }
  const inserted = await q<{ id: number; name: string }>(
    `insert into estimate_builder_shells (user_id, project_id, zone_id, name, shell_type, pos_x, pos_y, sort_order)
     values ($1, $2, $3, $4, 'general', 0, 0, 50)
     returning id, name`,
    [userId, projectId, zone[0]!.id, name],
  );
  const row = inserted[0];
  if (!row) throw new Error("The shell was not stored.");
  return { id: Number(row.id), name: row.name, kind: "shell" };
}

export async function updateWorkOrderDetails(
  q: Query,
  input: {
    shopId: string;
    userId: string;
    id: number;
    amount: number | null;
    shellId: number | null;
    parentWoId: number | null;
  },
): Promise<WorkOrderRow> {
  const order = await loadOne(q, input.shopId, input.id);
  if (!order) throw new Error("That work order was not found.");
  if (input.parentWoId === order.id) throw new Error("A work order cannot be its own parent.");
  const linked = await resolveShellAndParent(q, input.shopId, order.fieldJobId, input.shellId, input.parentWoId, "");
  await q(
    `update work_orders
        set amount = $1, shell_id = $2, shell_name = $3, parent_wo_id = $4, updated_at = now()
      where shop_id = $5 and id = $6`,
    [input.amount, linked.shellId, linked.shellName, linked.parentWoId, input.shopId, order.id],
  );
  await event(q, input.shopId, order.id, "details", order.status, order.status, input.userId);
  const saved = await loadOne(q, input.shopId, order.id);
  if (!saved) throw new Error("That work order was not found.");
  return saved;
}

export async function readWorkOrderDue(q: Query, shopId: string, id: number): Promise<string | null> {
  const rows = await q<{ due_on: string | null }>(
    `select due_on::text as due_on from work_orders where shop_id = $1 and id = $2`,
    [shopId, id],
  );
  const raw = rows[0]?.due_on;
  return raw ? String(raw).slice(0, 10) : null;
}

export async function setWorkOrderDue(q: Query, shopId: string, userId: string, id: number, dueOn: string | null): Promise<string | null> {
  const due = dueOn == null || dueOn.trim() === "" ? null : dueOn.trim();
  if (due != null && !/^\d{4}-\d{2}-\d{2}$/.test(due)) throw new Error("Use a due date.");
  const rows = await q<{ id: number }>(
    `update work_orders set due_on = $1::date, updated_at = now() where shop_id = $2 and id = $3 returning id`,
    [due, shopId, id],
  );
  if (!rows[0]) throw new Error("That work order was not found.");
  await event(q, shopId, id, "due", null, due, userId);
  return due;
}

async function disciplineHintsForProject(q: Query, projectId: number): Promise<string[]> {
  const shells = await q<{ name: string; shell_type: string }>(
    `select name, shell_type from estimate_builder_shells where project_id = $1`,
    [projectId],
  ).catch((err) => {
    if (missingRelation(err)) return [];
    throw err;
  });
  return shells.flatMap((row) => [row.shell_type, row.name]);
}

export async function planWorkOrdersFromReview(
  q: Query,
  input: { shopId: string; projectId: number; reviewId: number; projectName: string },
): Promise<number[]> {
  try {
    const rows = await q<{ answers: unknown; project_name: string }>(
      `select answers, project_name from contract_reviews where id = $1 and shop_id = $2`,
      [input.reviewId, input.shopId],
    );
    const raw = rows[0]?.answers;
    const answers = typeof raw === "string"
      ? (JSON.parse(raw) as { shop?: { choice?: string; comment?: string; disciplines?: unknown }; shop_schedule?: { choice?: string } })
      : (raw as { shop?: { choice?: string; comment?: string; disciplines?: unknown }; shop_schedule?: { choice?: string } } | null);
    if (!reviewWantsPlanning(answers)) return [];
    await ensureDisciplines(q, input.shopId);
    const hints = await disciplineHintsForProject(q, input.projectId);
    const disciplines = planningDisciplinesFromReview(answers, hints);
    const job = await q<{ id: number }>(
      `select id from field_jobs where source_project_id = $1 order by id desc limit 1`,
      [input.projectId],
    ).catch(() => [] as { id: number }[]);
    const baseTitle = (rows[0]?.project_name || input.projectName || "Planning").slice(0, 160);
    const ids: number[] = [];
    for (const discipline of disciplines) {
      const title = disciplines.length === 1 ? baseTitle : `${baseTitle} · ${discipline}`.slice(0, 160);
      const inserted = await q<{ id: number }>(
        `insert into work_orders (
           shop_id, wo_type, kind, status, discipline, title, field_job_id, project_id, review_id, created_by
         ) values ($1, 'general', 'planning', 'planning', $2, $3, $4, $5, $6, '')
         on conflict (shop_id, review_id, discipline) where review_id is not null and kind = 'planning' do nothing
         returning id`,
        [input.shopId, discipline, title, job[0]?.id ?? null, input.projectId, input.reviewId],
      );
      if (inserted[0]) {
        const plannedId = Number(inserted[0].id);
        ids.push(plannedId);
        await noteMfg(q, {
          shopId: input.shopId,
          kind: "wo_created",
          subjectKind: "work_order",
          subjectId: String(plannedId),
          actorId: "",
          title: `Work order created: ${title}`,
          detail: discipline,
          href: "/manufacture",
          dedupeKey: `wo-created:${plannedId}`,
          recipientIds: await leadRecipients(q, input.shopId, []),
        });
      }
    }
    if (ids.length) return ids;
    const existing = await q<{ id: number }>(
      `select id from work_orders where shop_id = $1 and review_id = $2 and kind = 'planning' order by id`,
      [input.shopId, input.reviewId],
    );
    return existing.map((row) => Number(row.id));
  } catch (err) {
    if (missingRelation(err)) return [];
    throw err;
  }
}

export async function appendWorkOrderQueue(q: Query, actor: Approver, items: QueueItem[], view: string): Promise<QueueItem[]> {
  if (view !== "pending") return items;
  try {
    const rows = await q<DbOrder>(
      `${ORDER_SQL} where w.shop_id = $1 and w.approval_status = 'pending' order by w.id`,
      [actor.shopId],
    );
    const extra: QueueItem[] = rows.map((row) => {
      const order = mapOrder(row);
      const ok = mayApproveRelease(actor, order.createdBy, order.amount ?? 0);
      return {
        key: `work_order:${order.id}`,
        ref: { kind: "work_order", id: order.id },
        kind: "work_order",
        userId: order.createdBy,
        name: order.createdBy,
        supervisor: "",
        status: "pending",
        title: `Work order ${order.title}`,
        detail: [order.woType === "ul" ? "UL" : "General", order.discipline, order.jobLabel].filter(Boolean).join(" · "),
        amount: order.amount ?? 0,
        hours: 0,
        date: "",
        submittedAt: "",
        rejectReason: "",
        decidedBy: "",
        decidedAt: "",
        canApprove: ok,
        canReopen: false,
        why: ok ? "" : "You cannot approve this release.",
        documentId: null,
        filename: "",
      };
    });
    return [...items, ...extra];
  } catch (err) {
    if (missingRelation(err)) return items;
    throw err;
  }
}

export function actionNeeds(level: ManufacturingAccess, action: WoAction | "new" | "open" | "settings"): boolean {
  if (level === "none") return false;
  if (action === "open") return true;
  if (action === "close" || action === "settings") return level === "admin";
  return level === "edit" || level === "admin";
}
