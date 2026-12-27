/**
 * Routing templates and the steps on a work order.
 * Copying a template does not write time. Deleting a template leaves the copied steps.
 */
import type { Query } from "../approvals-settings.ts";
import { closeMfgTodos, leadRecipients, noteMfg } from "./notify.ts";
import { commitMajorStep } from "../auth/mfa-methods-core.ts";
import {
  cleanTemplateName,
  groupImport,
  isRoutingStepStatus,
  parseRoutingImport,
  templateBlock,
  travelerDocument,
  type RoutingStepStatus,
  type TemplateDraft,
  type TravelerDoc,
} from "./routing-core.ts";

export type StepGate = { userId: string; grantId: string; env: Record<string, string | undefined> };

export type RoutingTemplate = {
  id: number;
  discipline: string;
  name: string;
  stepCount: number;
};

export type RoutingTemplateStep = { id: number; stepNo: number; title: string; detail: string };

export type WorkOrderStep = {
  id: number;
  workOrderId: number;
  stepNo: number;
  title: string;
  detail: string;
  status: string;
  templateId: number | null;
};

export type JobRoutingStep = { id: number; workOrderId: number; label: string };

function num(value: string | number | null | undefined): number {
  return Number(value) || 0;
}

async function replaceTemplateSteps(q: Query, shopId: string, templateId: number, steps: TemplateDraft["steps"]): Promise<void> {
  await q(`delete from routing_template_steps where shop_id = $1 and template_id = $2`, [shopId, templateId]);
  let stepNo = 1;
  for (const step of steps) {
    await q(
      `insert into routing_template_steps (shop_id, template_id, step_no, title, detail, sort_order)
       values ($1, $2, $3, $4, $5, $3)`,
      [shopId, templateId, stepNo, step.title.trim(), step.detail.trim()],
    );
    stepNo += 1;
  }
}

export async function listRoutingTemplates(q: Query, shopId: string): Promise<RoutingTemplate[]> {
  const rows = await q<{ id: string | number; discipline: string; name: string; step_count: string | number }>(
    `select t.id, t.discipline, t.name, count(s.id)::int as step_count
       from routing_templates t
       left join routing_template_steps s on s.template_id = t.id
      where t.shop_id = $1 and t.active
      group by t.id
      order by t.discipline, t.name, t.id`,
    [shopId],
  );
  return rows.map((row) => ({
    id: num(row.id),
    discipline: row.discipline,
    name: row.name,
    stepCount: num(row.step_count),
  }));
}

export async function readRoutingTemplate(
  q: Query,
  shopId: string,
  templateId: number,
): Promise<{ template: RoutingTemplate; steps: RoutingTemplateStep[] } | null> {
  const rows = await q<{ id: string | number; discipline: string; name: string }>(
    `select id, discipline, name from routing_templates where shop_id = $1 and id = $2 and active`,
    [shopId, templateId],
  );
  const template = rows[0];
  if (!template) return null;
  const steps = await q<{ id: string | number; step_no: number; title: string; detail: string }>(
    `select id, step_no, title, detail from routing_template_steps
      where shop_id = $1 and template_id = $2 order by step_no`,
    [shopId, templateId],
  );
  return {
    template: { id: num(template.id), discipline: template.discipline, name: template.name, stepCount: steps.length },
    steps: steps.map((step) => ({ id: num(step.id), stepNo: step.step_no, title: step.title, detail: step.detail })),
  };
}

export async function saveRoutingTemplate(
  q: Query,
  shopId: string,
  userId: string,
  draft: TemplateDraft,
  templateId: number | null,
): Promise<RoutingTemplate> {
  const block = templateBlock(draft);
  if (block) throw new Error(block);
  const name = cleanTemplateName(draft.name);
  const discipline = draft.discipline;
  let id = templateId;
  if (id) {
    const own = await q<{ id: number }>(
      `update routing_templates set name = $3, discipline = $4, updated_at = now()
        where shop_id = $1 and id = $2 and active returning id`,
      [shopId, id, name, discipline],
    );
    if (!own[0]) throw new Error("That template was not found.");
  } else {
    const inserted = await q<{ id: string | number }>(
      `insert into routing_templates (shop_id, discipline, name, created_by)
       values ($1, $2, $3, $4) returning id`,
      [shopId, discipline, name, userId],
    );
    id = num(inserted[0]?.id);
  }
  if (!id) throw new Error("That template was not found.");
  await replaceTemplateSteps(q, shopId, id, draft.steps);
  return { id, discipline, name, stepCount: draft.steps.length };
}

async function deleteTemplateBody(q: Query, shopId: string, ids: number[]): Promise<{ deleted: number }> {
  let deleted = 0;
  for (const id of ids) {
    const rows = await q<{ id: number }>(
      `delete from routing_templates where shop_id = $1 and id = $2 returning id`,
      [shopId, id],
    );
    deleted += rows.length;
  }
  return { deleted };
}

export async function deleteRoutingTemplates(
  q: Query,
  shopId: string,
  ids: number[],
  step: StepGate,
  bulk: boolean,
): Promise<{ deleted: number }> {
  const clean = [...new Set(ids.map((id) => Math.floor(id)).filter((id) => id > 0))];
  if (!clean.length) throw new Error("Pick templates to delete.");
  if (bulk || clean.length > 1) {
    const { value } = await commitMajorStep(
      q,
      step.userId,
      "manufacture.routing-delete",
      step.grantId,
      step.env,
      "routing-templates",
      () => deleteTemplateBody(q, shopId, clean),
    );
    return value;
  }
  return deleteTemplateBody(q, shopId, clean);
}

async function importBody(q: Query, shopId: string, userId: string, text: string): Promise<{ templates: number; steps: number }> {
  const parsed = parseRoutingImport(text);
  if (parsed.error) throw new Error(parsed.error);
  const groups = groupImport(parsed.rows);
  let steps = 0;
  for (const draft of groups) {
    const block = templateBlock(draft);
    if (block) throw new Error(block);
    const name = cleanTemplateName(draft.name);
    const existing = await q<{ id: string | number }>(
      `select id from routing_templates where shop_id = $1 and discipline = $2 and name = $3`,
      [shopId, draft.discipline, name],
    );
    await saveRoutingTemplate(q, shopId, userId, draft, existing[0] ? num(existing[0].id) : null);
    steps += draft.steps.length;
  }
  return { templates: groups.length, steps };
}

export async function importRoutingTemplates(
  q: Query,
  shopId: string,
  userId: string,
  text: string,
  step: StepGate,
): Promise<{ templates: number; steps: number }> {
  const { value } = await commitMajorStep(
    q,
    step.userId,
    "manufacture.routing-import",
    step.grantId,
    step.env,
    "routing-import",
    () => importBody(q, shopId, userId, text),
  );
  return value;
}

export async function copyTemplateOntoWorkOrder(
  q: Query,
  shopId: string,
  workOrderId: number,
  templateId: number,
): Promise<{ stepCount: number }> {
  const orders = await q<{ id: number; discipline: string }>(
    `select id, discipline from work_orders where shop_id = $1 and id = $2`,
    [shopId, workOrderId],
  );
  const order = orders[0];
  if (!order) throw new Error("That work order was not found.");
  const templates = await q<{ id: number; discipline: string }>(
    `select id, discipline from routing_templates where shop_id = $1 and id = $2 and active`,
    [shopId, templateId],
  );
  const template = templates[0];
  if (!template) throw new Error("That template was not found.");
  if (template.discipline !== order.discipline) throw new Error("That template is a different discipline.");
  const booked = await q<{ id: number }>(
    `select id from time_segments
      where work_order_id = $1
         or routing_step_id in (select id from work_order_routing_steps where work_order_id = $1)
      limit 1`,
    [workOrderId],
  );
  if (booked[0]) throw new Error("Time is already on these steps.");
  const steps = await q<{ step_no: number; title: string; detail: string }>(
    `select step_no, title, detail from routing_template_steps
      where shop_id = $1 and template_id = $2 order by step_no`,
    [shopId, templateId],
  );
  if (!steps.length) throw new Error("That template has no steps.");
  await q(`delete from work_order_routing_steps where shop_id = $1 and work_order_id = $2`, [shopId, workOrderId]);
  for (const step of steps) {
    await q(
      `insert into work_order_routing_steps
         (shop_id, work_order_id, template_id, step_no, title, detail, sort_order)
       values ($1, $2, $3, $4, $5, $6, $4)`,
      [shopId, workOrderId, templateId, step.step_no, step.title, step.detail],
    );
  }
  return { stepCount: steps.length };
}

export async function listWorkOrderSteps(q: Query, shopId: string, workOrderId: number): Promise<WorkOrderStep[]> {
  const rows = await q<{
    id: string | number; work_order_id: string | number; step_no: number; title: string; detail: string;
    status: string; template_id: string | number | null;
  }>(
    `select id, work_order_id, step_no, title, detail, status, template_id
       from work_order_routing_steps
      where shop_id = $1 and work_order_id = $2
      order by step_no`,
    [shopId, workOrderId],
  );
  return rows.map((row) => ({
    id: num(row.id),
    workOrderId: num(row.work_order_id),
    stepNo: row.step_no,
    title: row.title,
    detail: row.detail,
    status: row.status,
    templateId: row.template_id == null ? null : num(row.template_id),
  }));
}

export async function setWorkOrderStepStatus(
  q: Query,
  shopId: string,
  stepId: number,
  status: string,
  userId = "",
): Promise<WorkOrderStep> {
  if (!isRoutingStepStatus(status)) throw new Error("That status is not on a step.");
  const rows = await q<{ id: string | number; work_order_id: string | number }>(
    `update work_order_routing_steps set status = $3, updated_at = now()
      where shop_id = $1 and id = $2 returning id, work_order_id`,
    [shopId, stepId, status satisfies RoutingStepStatus],
  );
  const saved = rows[0];
  if (!saved) throw new Error("That step was not found.");
  const listed = await listWorkOrderSteps(q, shopId, num(saved.work_order_id));
  const step = listed.find((row) => row.id === stepId);
  if (!step) throw new Error("That step was not found.");
  if (status === "in_progress" || status === "done") {
    const kind = status === "in_progress" ? "routing_step_started" : "routing_step_done";
    await noteMfg(q, {
      shopId,
      kind,
      subjectKind: "routing_step",
      subjectId: String(stepId),
      actorId: userId,
      title: `${status === "in_progress" ? "Step started" : "Step done"}: ${step.title}`,
      detail: String(step.stepNo),
      href: "/manufacture",
      dedupeKey: `${kind}:${stepId}`,
      recipientIds: await leadRecipients(q, shopId, []),
    });
    if (status === "done") await closeMfgTodos(q, shopId, "routing_step_started", "routing_step", String(stepId));
  }
  return step;
}

export async function listJobRoutingSteps(q: Query, shopId: string, fieldJobId: number): Promise<JobRoutingStep[]> {
  const rows = await q<{ id: string | number; work_order_id: string | number; number: string | null; step_no: number; title: string }>(
    `select s.id, s.work_order_id, w.number, s.step_no, s.title
       from work_order_routing_steps s
       join work_orders w on w.id = s.work_order_id and w.shop_id = s.shop_id
      where s.shop_id = $1 and w.field_job_id = $2 and w.status <> 'closed'
      order by w.id, s.step_no`,
    [shopId, fieldJobId],
  );
  return rows.map((row) => ({
    id: num(row.id),
    workOrderId: num(row.work_order_id),
    label: `${row.number || "Draft"} · ${row.step_no} ${row.title}`,
  }));
}

export async function readTraveler(q: Query, shopId: string, workOrderId: number): Promise<TravelerDoc> {
  const orders = await q<{
    number: string | null; title: string; discipline: string; wo_type: string; job_label: string | null;
  }>(
    `select w.number, w.title, w.discipline, w.wo_type,
            case when w.field_job_id is null then '' else coalesce(f.number, '') || ' ' || coalesce(f.name, '') end as job_label
       from work_orders w
       left join field_jobs f on f.id = w.field_job_id
      where w.shop_id = $1 and w.id = $2`,
    [shopId, workOrderId],
  );
  const order = orders[0];
  if (!order) throw new Error("That work order was not found.");
  const steps = await listWorkOrderSteps(q, shopId, workOrderId);
  const lines = await q<{ part_number: string; description: string; qty: string | number; unit: string; picked_qty: string | number }>(
    `select part_number, description, qty, unit, picked_qty
       from work_order_bom_lines
      where shop_id = $1 and work_order_id = $2
      order by sort_order, id`,
    [shopId, workOrderId],
  );
  return travelerDocument({
    number: order.number,
    title: order.title,
    discipline: order.discipline,
    woType: order.wo_type,
    jobLabel: (order.job_label ?? "").trim(),
    steps: steps.map((step) => ({ stepNo: step.stepNo, title: step.title, detail: step.detail, status: step.status })),
    lines: lines.map((line) => ({
      partNumber: line.part_number,
      description: line.description,
      qty: Number(line.qty),
      unit: line.unit,
      pickedQty: Number(line.picked_qty),
    })),
  });
}
