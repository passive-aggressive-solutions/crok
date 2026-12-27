/**
 * QC templates and the checks on a work order.
 * Importing templates, and deleting more than one, spend the step-up grant.
 * A file is sized, counted, and scanned before it is stored.
 */
import type { Query } from "../approvals-settings.ts";
import { leadRecipients, noteMfg } from "./notify.ts";
import { commitMajorStep } from "../auth/mfa-methods-core.ts";
import { requireCleanUpload } from "../file-scan.ts";
import {
  UL_508A_FINAL,
  cleanNote,
  cleanQcLabel,
  cleanQcName,
  isQcResult,
  parseQcImport,
  prepareQcFile,
  templateBlock,
  type QcFileRoom,
  type QcGateRow,
  type QcKind,
  type QcResult,
  type QcTemplateDraft,
} from "./qc-core.ts";

export type StepGate = { userId: string; grantId: string; env: Record<string, string | undefined> };

export type QcTemplateRow = {
  id: number;
  name: string;
  kind: QcKind;
  notes: string;
  requiredForUl: boolean;
  requireUlInspector: boolean;
  itemCount: number;
};

export type QcTemplateItem = { id: number; label: string; detail: string; required: boolean; sort: number };

export type QcCheckRow = {
  id: number;
  workOrderId: number;
  routingStepId: number | null;
  templateId: number | null;
  label: string;
  detail: string;
  required: boolean;
  requireUlInspector: boolean;
  result: QcResult;
  notes: string;
  inspector: string;
  inspectedAt: string | null;
  fileCount: number;
};

export type QcFileRow = { id: number; filename: string; contentType: string; byteSize: number };

function num(value: string | number | null | undefined): number {
  return Number(value) || 0;
}

export async function ensureQcTemplates(q: Query, shopId: string, userId: string): Promise<void> {
  const existing = await q<{ id: number }>(
    `select id from qc_templates where shop_id = $1 and kind = 'ul_508a' limit 1`,
    [shopId],
  );
  if (existing[0]) return;
  const inserted = await q<{ id: number }>(
    `insert into qc_templates (shop_id, name, kind, required_for_ul, require_ul_inspector, created_by)
     values ($1, $2, 'ul_508a', true, true, $3)
     returning id`,
    [shopId, UL_508A_FINAL.name, userId],
  );
  const id = num(inserted[0]?.id);
  let sort = 1;
  for (const label of UL_508A_FINAL.items) {
    await q(
      `insert into qc_template_items (shop_id, template_id, sort_order, label, required)
       values ($1, $2, $3, $4, true)`,
      [shopId, id, sort, label],
    );
    sort += 1;
  }
}

export async function listQcTemplates(q: Query, shopId: string, userId: string): Promise<QcTemplateRow[]> {
  await ensureQcTemplates(q, shopId, userId);
  const rows = await q<{
    id: string | number;
    name: string;
    kind: string;
    notes: string;
    required_for_ul: boolean;
    require_ul_inspector: boolean;
    item_count: string | number;
  }>(
    `select t.id, t.name, t.kind, t.notes, t.required_for_ul, t.require_ul_inspector,
            (select count(*) from qc_template_items i where i.template_id = t.id) as item_count
       from qc_templates t
      where t.shop_id = $1 and t.active
      order by t.kind, t.name, t.id`,
    [shopId],
  );
  return rows.map((row) => ({
    id: num(row.id),
    name: row.name,
    kind: row.kind === "ul_508a" ? "ul_508a" : "general",
    notes: row.notes,
    requiredForUl: row.required_for_ul === true,
    requireUlInspector: row.require_ul_inspector === true,
    itemCount: num(row.item_count),
  }));
}

export async function readQcTemplate(
  q: Query,
  shopId: string,
  id: number,
): Promise<{ template: QcTemplateRow; items: QcTemplateItem[] } | null> {
  const rows = await q<{
    id: string | number;
    name: string;
    kind: string;
    notes: string;
    required_for_ul: boolean;
    require_ul_inspector: boolean;
  }>(
    `select id, name, kind, notes, required_for_ul, require_ul_inspector
       from qc_templates where shop_id = $1 and id = $2 and active`,
    [shopId, id],
  );
  const row = rows[0];
  if (!row) return null;
  const items = await q<{ id: string | number; label: string; detail: string; required: boolean; sort_order: number }>(
    `select id, label, detail, required, sort_order from qc_template_items
      where shop_id = $1 and template_id = $2 order by sort_order, id`,
    [shopId, id],
  );
  return {
    template: {
      id: num(row.id),
      name: row.name,
      kind: row.kind === "ul_508a" ? "ul_508a" : "general",
      notes: row.notes,
      requiredForUl: row.required_for_ul === true,
      requireUlInspector: row.require_ul_inspector === true,
      itemCount: items.length,
    },
    items: items.map((item) => ({
      id: num(item.id),
      label: item.label,
      detail: item.detail,
      required: item.required === true,
      sort: item.sort_order,
    })),
  };
}

async function writeTemplate(q: Query, shopId: string, userId: string, draft: QcTemplateDraft, id: number | null): Promise<number> {
  const block = templateBlock(draft);
  if (block) throw new Error(block);
  const name = cleanQcName(draft.name);
  const kind = draft.kind;
  const required = kind === "ul_508a" ? true : draft.requiredForUl;
  const inspector = kind === "ul_508a" ? true : draft.requireUlInspector;
  if (kind === "ul_508a") {
    const other = await q<{ id: string | number }>(
      `select id from qc_templates where shop_id = $1 and kind = 'ul_508a' and ($2::bigint is null or id <> $2)`,
      [shopId, id],
    );
    if (other[0]) throw new Error("This shop already has the UL 508A template.");
  }
  let saved = id;
  if (saved) {
    const updated = await q<{ id: string | number }>(
      `update qc_templates
          set name = $3, notes = $4, kind = $5, required_for_ul = $6, require_ul_inspector = $7, updated_at = now()
        where shop_id = $1 and id = $2 and active
        returning id`,
      [shopId, saved, name, cleanNote(draft.notes, 500), kind, required, inspector],
    );
    if (!updated[0]) throw new Error("That template was not found.");
    await q(`delete from qc_template_items where shop_id = $1 and template_id = $2`, [shopId, saved]);
  } else {
    const inserted = await q<{ id: string | number }>(
      `insert into qc_templates (shop_id, name, notes, kind, required_for_ul, require_ul_inspector, created_by)
       values ($1, $2, $3, $4, $5, $6, $7)
       returning id`,
      [shopId, name, cleanNote(draft.notes, 500), kind, required, inspector, userId],
    );
    saved = num(inserted[0]?.id);
  }
  let sort = 1;
  for (const item of draft.items) {
    await q(
      `insert into qc_template_items (shop_id, template_id, sort_order, label, detail, required)
       values ($1, $2, $3, $4, $5, $6)`,
      [shopId, saved, sort, cleanQcLabel(item.label), cleanNote(item.detail, 300), item.required !== false],
    );
    sort += 1;
  }
  return saved;
}

export async function saveQcTemplate(
  q: Query,
  shopId: string,
  userId: string,
  draft: QcTemplateDraft,
  id: number | null,
): Promise<number> {
  return writeTemplate(q, shopId, userId, draft, id);
}

async function deleteTemplateBody(q: Query, shopId: string, ids: number[]): Promise<{ deleted: number }> {
  const rows = await q<{ id: string | number }>(
    `delete from qc_templates where shop_id = $1 and id = any($2::bigint[]) returning id`,
    [shopId, ids],
  );
  return { deleted: rows.length };
}

export async function deleteQcTemplates(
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
      "manufacture.qc-delete",
      step.grantId,
      step.env,
      "qc-templates",
      () => deleteTemplateBody(q, shopId, clean),
    );
    return value;
  }
  return deleteTemplateBody(q, shopId, clean);
}

async function importBody(q: Query, shopId: string, userId: string, text: string): Promise<{ templates: number; checks: number }> {
  const parsed = parseQcImport(text);
  if (parsed.error) throw new Error(parsed.error);
  let checks = 0;
  for (const draft of parsed.templates) {
    if (draft.kind === "ul_508a") {
      const existing = await q<{ id: string | number }>(
        `select id from qc_templates where shop_id = $1 and kind = 'ul_508a'`,
        [shopId],
      );
      await writeTemplate(q, shopId, userId, draft, existing[0] ? num(existing[0].id) : null);
    } else {
      const existing = await q<{ id: string | number }>(
        `select id from qc_templates where shop_id = $1 and kind = 'general' and name = $2`,
        [shopId, cleanQcName(draft.name)],
      );
      await writeTemplate(q, shopId, userId, draft, existing[0] ? num(existing[0].id) : null);
    }
    checks += draft.items.length;
  }
  return { templates: parsed.templates.length, checks };
}

export async function importQcTemplates(
  q: Query,
  shopId: string,
  userId: string,
  text: string,
  step: StepGate,
): Promise<{ templates: number; checks: number }> {
  const { value } = await commitMajorStep(
    q,
    step.userId,
    "manufacture.qc-import",
    step.grantId,
    step.env,
    "qc-import",
    () => importBody(q, shopId, userId, text),
  );
  return value;
}

export async function listWorkOrderChecks(q: Query, shopId: string, workOrderId: number): Promise<QcCheckRow[]> {
  const rows = await q<{
    id: string | number;
    work_order_id: string | number;
    routing_step_id: string | number | null;
    template_id: string | number | null;
    label: string;
    detail: string;
    required: boolean;
    require_ul_inspector: boolean;
    result: string;
    notes: string;
    inspector: string;
    inspected_at: string | null;
    file_count: string | number;
  }>(
    `select c.id, c.work_order_id, c.routing_step_id, c.template_id, c.label, c.detail,
            c.required, c.require_ul_inspector, c.result, c.notes, c.inspector,
            c.inspected_at::text as inspected_at,
            (select count(*) from qc_check_files f where f.check_id = c.id) as file_count
       from qc_checks c
      where c.shop_id = $1 and c.work_order_id = $2
      order by c.id`,
    [shopId, workOrderId],
  );
  return rows.map((row) => ({
    id: num(row.id),
    workOrderId: num(row.work_order_id),
    routingStepId: row.routing_step_id == null ? null : num(row.routing_step_id),
    templateId: row.template_id == null ? null : num(row.template_id),
    label: row.label,
    detail: row.detail,
    required: row.required === true,
    requireUlInspector: row.require_ul_inspector === true,
    result: (isQcResult(row.result) ? row.result : "pending") as QcResult,
    notes: row.notes,
    inspector: row.inspector,
    inspectedAt: row.inspected_at,
    fileCount: num(row.file_count),
  }));
}

export async function attachQcTemplate(
  q: Query,
  shopId: string,
  userId: string,
  workOrderId: number,
  templateId: number,
  routingStepId: number | null,
): Promise<{ checks: number }> {
  const orders = await q<{ id: number }>(`select id from work_orders where shop_id = $1 and id = $2`, [shopId, workOrderId]);
  if (!orders[0]) throw new Error("That work order was not found.");
  if (routingStepId != null) {
    const steps = await q<{ id: number }>(
      `select id from work_order_routing_steps where shop_id = $1 and id = $2 and work_order_id = $3`,
      [shopId, routingStepId, workOrderId],
    );
    if (!steps[0]) throw new Error("That routing step is not on this work order.");
  }
  const template = await readQcTemplate(q, shopId, templateId);
  if (!template) throw new Error("That template was not found.");
  let added = 0;
  for (const item of template.items) {
    const rows = await q<{ id: string | number }>(
      `insert into qc_checks (
         shop_id, work_order_id, routing_step_id, template_id, template_item_id,
         label, detail, required, require_ul_inspector, created_by
       ) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       on conflict (work_order_id, template_item_id) do nothing
       returning id`,
      [
        shopId,
        workOrderId,
        routingStepId,
        templateId,
        item.id,
        item.label,
        item.detail,
        item.required,
        template.template.requireUlInspector,
        userId,
      ],
    );
    if (rows[0]) added += 1;
  }
  return { checks: added };
}

export async function recordQcCheck(
  q: Query,
  shopId: string,
  userId: string,
  checkId: number,
  result: QcResult,
  notes: string,
): Promise<QcCheckRow> {
  if (!isQcResult(result) || result === "pending") throw new Error("Record pass, fail, or N/A.");
  const rows = await q<{ id: string | number; work_order_id: string | number }>(
    `update qc_checks
        set result = $3, notes = $4, inspector = $5, inspected_at = now(), updated_at = now()
      where shop_id = $1 and id = $2
      returning id, work_order_id`,
    [shopId, checkId, result, cleanNote(notes, 500), userId],
  );
  if (!rows[0]) throw new Error("That check was not found.");
  const listed = await listWorkOrderChecks(q, shopId, num(rows[0].work_order_id));
  const saved = listed.find((row) => row.id === checkId);
  if (!saved) throw new Error("That check was not found.");
  if (result === "fail") {
    await noteMfg(q, {
      shopId,
      kind: "qc_check_failed",
      subjectKind: "qc_check",
      subjectId: String(checkId),
      actorId: userId,
      title: `Check failed: ${saved.label}`,
      detail: notes.slice(0, 200),
      href: "/manufacture",
      dedupeKey: `qc-fail:${checkId}:${saved.inspectedAt || Date.now()}`,
      recipientIds: await leadRecipients(q, shopId, []),
    });
  }
  return saved;
}

async function fileRoom(q: Query, shopId: string, checkId: number): Promise<QcFileRoom> {
  const rows = await q<{ n: string | number; bytes: string | number }>(
    `select count(*)::int as n, coalesce(sum(byte_size), 0)::int as bytes
       from qc_check_files where shop_id = $1 and check_id = $2`,
    [shopId, checkId],
  );
  return { count: num(rows[0]?.n), bytes: num(rows[0]?.bytes) };
}

export async function addQcCheckFile(
  q: Query,
  shopId: string,
  userId: string,
  checkId: number,
  filename: string,
  bytes: Uint8Array,
): Promise<QcFileRow> {
  const checks = await q<{ id: number }>(`select id from qc_checks where shop_id = $1 and id = $2`, [shopId, checkId]);
  if (!checks[0]) throw new Error("That check was not found.");
  const prepared = prepareQcFile(filename, bytes, await fileRoom(q, shopId, checkId));
  await requireCleanUpload(bytes, prepared.filename);
  const rows = await q<{ id: string | number }>(
    `insert into qc_check_files (shop_id, check_id, filename, content_type, byte_size, data, created_by)
     values ($1, $2, $3, $4, $5, $6, $7)
     returning id`,
    [shopId, checkId, prepared.filename, prepared.contentType, bytes.byteLength, Buffer.from(bytes), userId],
  );
  return {
    id: num(rows[0]?.id),
    filename: prepared.filename,
    contentType: prepared.contentType,
    byteSize: bytes.byteLength,
  };
}

export async function listQcCheckFiles(q: Query, shopId: string, checkId: number): Promise<QcFileRow[]> {
  const rows = await q<{ id: string | number; filename: string; content_type: string; byte_size: number }>(
    `select id, filename, content_type, byte_size from qc_check_files
      where shop_id = $1 and check_id = $2 order by id`,
    [shopId, checkId],
  );
  return rows.map((row) => ({
    id: num(row.id),
    filename: row.filename,
    contentType: row.content_type,
    byteSize: Number(row.byte_size) || 0,
  }));
}

export async function qcReleaseGate(
  q: Query,
  shopId: string,
  workOrderId: number,
): Promise<{ rows: QcGateRow[]; missing: boolean }> {
  await ensureQcTemplates(q, shopId, "");
  const missingRows = await q<{ id: number }>(
    `select i.id
       from qc_template_items i
       join qc_templates t on t.id = i.template_id
      where t.shop_id = $1 and t.active and t.required_for_ul and i.required
        and not exists (
          select 1 from qc_checks c
           where c.shop_id = t.shop_id and c.work_order_id = $2 and c.template_item_id = i.id
        )`,
    [shopId, workOrderId],
  );
  const rows = await q<{
    label: string;
    result: string;
    required: boolean;
    require_ul_inspector: boolean;
    authorized: boolean | null;
  }>(
    `select c.label, c.result, c.required, c.require_ul_inspector, a.authorized
       from qc_checks c
       left join ul_authorizations a on a.shop_id = c.shop_id and a.user_id = c.inspector
      where c.shop_id = $1 and c.work_order_id = $2
      order by c.id`,
    [shopId, workOrderId],
  );
  return {
    missing: missingRows.length > 0,
    rows: rows.map((row) => ({
      label: row.label,
      result: row.result,
      required: row.required === true,
      requireUlInspector: row.require_ul_inspector === true,
      inspectorAuthorized: row.authorized === true,
    })),
  };
}
