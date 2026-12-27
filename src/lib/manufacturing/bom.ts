/**
 * Work-order kit store. The module gate and the step-up grant are the caller's
 * job when they want that check. send, assign, and bulk delete spend the grant
 * before they write.
 */
import { commitMajorStep } from "../auth/mfa-methods-core.ts";
import type { Query } from "../approvals-settings.ts";
import { stockOutBlock } from "./shipping-core.ts";
import { binsForItem, chooseBin, onHandAt, postStockOut, receivingIsOpen } from "./stock-post.ts";
import {
  groupKitDrafts,
  handoffKey,
  handoffKind,
  handoffOutcome,
  handoffStatus,
  kitShortages,
  pickAllowed,
  type HandoffKind,
  type KitDraft,
  type Shortage,
} from "./bom-core.ts";
import { closeMfgTodos, leadRecipients, noteMfg } from "./notify.ts";
import { coveredOnHand, supplyStatusText } from "./supply-core.ts";
import { supplyForLines } from "./supply.ts";
import { ensureDisciplines } from "./work-orders.ts";

export type StepGate = {
  userId: string;
  grantId: string;
  env: Record<string, string | undefined>;
};

export type HandoffSource = "job" | "estimate" | "shell";

export type HandoffRequest = {
  shopId: string;
  userId: string;
  source: HandoffSource;
  projectId: number | null;
  fieldJobId: number | null;
  shellId: number | null;
};

export type HandoffResult = {
  outcome: "work_order" | "planning";
  kind: HandoffKind;
  workOrderIds: number[];
  lineCount: number;
};

export type BomLine = {
  id: number;
  source: string;
  sourceKey: string;
  materialId: number | null;
  partId: number | null;
  stockItemId: number | null;
  binId: number | null;
  partNumber: string;
  description: string;
  qty: number;
  unit: string;
  pickedQty: number;
  onHand: number;
  shortQty: number;
  tone: Shortage["tone"];
  vendor: string;
  supplyRequestId: number | null;
  supplyText: string;
};

type Resolved = {
  projectId: number;
  projectName: string;
  status: string;
  bidState: string;
  fieldJobId: number | null;
  jobLabel: string;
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

async function projectInShop(q: Query, shopId: string, projectId: number, userId: string): Promise<boolean> {
  const jobs = await q<{ id: number }>(
    `select id from field_jobs where source_project_id = $1 and shop_id = $2 limit 1`,
    [projectId, shopId],
  ).catch((err) => {
    if (missingRelation(err)) return [];
    throw err;
  });
  if (jobs[0]) return true;
  const people = await q<{ ok: number }>(
    `select 1 as ok from employees where shop_id = $1 and user_id = $2 limit 1`,
    [shopId, userId],
  ).catch((err) => {
    if (missingRelation(err)) return [{ ok: 1 }];
    throw err;
  });
  return Boolean(people[0]);
}

async function loadProject(q: Query, projectId: number): Promise<{ id: number; name: string; status: string; bid_state: string; user_id: string } | null> {
  const rows = await q<{ id: number; name: string; status: string; bid_state: string; user_id: string }>(
    `select id, coalesce(name, '') as name, coalesce(status, 'estimate') as status,
            coalesce(bid_state, 'draft') as bid_state, coalesce(user_id, '') as user_id
       from projects where id = $1`,
    [projectId],
  ).catch((err) => {
    if (missingRelation(err)) return [];
    throw err;
  });
  return rows[0] ?? null;
}

async function resolveHandoff(q: Query, input: HandoffRequest): Promise<Resolved> {
  let projectId = input.projectId;
  let fieldJobId = input.fieldJobId;
  let jobLabel = "";
  if (input.source === "shell") {
    if (input.shellId == null) throw new Error("Pick a shell.");
    const shells = await q<{ project_id: number; name: string }>(
      `select project_id, coalesce(name, '') as name from estimate_builder_shells where id = $1`,
      [input.shellId],
    );
    if (!shells[0]) throw new Error("That shell was not found.");
    projectId = Number(shells[0].project_id);
  }
  if (input.source === "job") {
    if (input.fieldJobId == null) throw new Error("Pick a job.");
    const jobs = await q<{ id: number; name: string; number: string; source_project_id: number | null }>(
      `select id, coalesce(name, '') as name, coalesce(number, '') as number, source_project_id
         from field_jobs where id = $1 and shop_id = $2`,
      [input.fieldJobId, input.shopId],
    );
    const job = jobs[0];
    if (!job) throw new Error("That job was not found.");
    if (job.source_project_id == null) throw new Error("That job has no estimate.");
    projectId = Number(job.source_project_id);
    fieldJobId = Number(job.id);
    jobLabel = [job.number, job.name].filter(Boolean).join(" ");
  }
  if (projectId == null) throw new Error("Pick an estimate.");
  const project = await loadProject(q, projectId);
  if (!project) throw new Error("That estimate was not found.");
  const allowed = await projectInShop(q, input.shopId, project.id, project.user_id);
  if (!allowed) throw new Error("That estimate was not found.");
  if (fieldJobId == null) {
    const jobs = await q<{ id: number; name: string; number: string }>(
      `select id, coalesce(name, '') as name, coalesce(number, '') as number
         from field_jobs where source_project_id = $1 and shop_id = $2
        order by id desc limit 1`,
      [project.id, input.shopId],
    ).catch((err) => {
      if (missingRelation(err)) return [];
      throw err;
    });
    if (jobs[0]) {
      fieldJobId = Number(jobs[0].id);
      jobLabel = [jobs[0].number, jobs[0].name].filter(Boolean).join(" ");
    }
  }
  return {
    projectId: project.id,
    projectName: project.name || jobLabel || "Estimate",
    status: project.status,
    bidState: project.bid_state,
    fieldJobId,
    jobLabel,
  };
}

async function loadDrafts(q: Query, input: HandoffRequest, resolved: Resolved): Promise<KitDraft[]> {
  const drafts: KitDraft[] = [];
  if (input.source === "job" && resolved.fieldJobId != null) {
    const rows = await q<{
      id: number; part_id: number | null; part_number: string; description: string; unit: string; qty: number; cost_code: string;
    }>(
      `select id, part_id, coalesce(part_number, '') as part_number, description, coalesce(unit, 'ea') as unit,
              qty, coalesce(cost_code, '') as cost_code
         from job_materials where field_job_id = $1 order by id`,
      [resolved.fieldJobId],
    );
    for (const row of rows) {
      drafts.push({
        source: "job",
        sourceKey: String(row.id),
        shellId: null,
        shellName: "",
        text: `${row.cost_code} ${row.description} ${row.part_number}`,
        materialId: Number(row.id),
        partId: row.part_id == null ? null : Number(row.part_id),
        partNumber: row.part_number,
        description: row.description,
        qty: Number(row.qty),
        unit: row.unit,
      });
    }
    return drafts;
  }
  const shellFilter = input.source === "shell" ? input.shellId : null;
  const items = await q<{
    id: number; shell_id: number | null; shell_name: string; shell_type: string;
    part_id: number | null; part_number: string; name: string; qty: number; unit: string;
  }>(
    `select i.id, i.shell_id, coalesce(s.name, '') as shell_name, coalesce(s.shell_type, '') as shell_type,
            i.part_id, coalesce(i.part_number, '') as part_number, coalesce(i.name, '') as name,
            coalesce(i.qty, 1) as qty, coalesce(i.unit, 'ea') as unit
       from estimate_builder_items i
       left join estimate_builder_shells s on s.id = i.shell_id
      where i.project_id = $1 and ($2::int is null or i.shell_id = $2)
      order by i.id`,
    [resolved.projectId, shellFilter],
  ).catch((err) => {
    if (missingRelation(err)) return [];
    throw err;
  });
  for (const row of items) {
    drafts.push({
      source: "shell",
      sourceKey: String(row.id),
      shellId: row.shell_id == null ? null : Number(row.shell_id),
      shellName: row.shell_name,
      text: `${row.shell_type} ${row.shell_name} ${row.name} ${row.part_number}`,
      materialId: null,
      partId: row.part_id == null ? null : Number(row.part_id),
      partNumber: row.part_number,
      description: row.name || row.part_number,
      qty: Number(row.qty),
      unit: row.unit,
    });
  }
  if (input.source === "estimate") {
    const lines = await q<{ id: number; section: string; part_number: string; description: string; qty: number; unit: string }>(
      `select id, coalesce(section, '') as section, coalesce(part_number, '') as part_number,
              description, qty, coalesce(unit, 'ea') as unit
         from line_items
        where project_id = $1 and coalesce(builder_item_id, 0) = 0 and lower(section) <> 'labor'
        order by id`,
      [resolved.projectId],
    ).catch((err) => {
      if (missingRelation(err)) return [];
      throw err;
    });
    for (const row of lines) {
      drafts.push({
        source: "estimate",
        sourceKey: String(row.id),
        shellId: null,
        shellName: "",
        text: `${row.section} ${row.description} ${row.part_number}`,
        materialId: null,
        partId: null,
        partNumber: row.part_number,
        description: row.description,
        qty: Number(row.qty),
        unit: row.unit,
      });
    }
  }
  return drafts;
}

async function upsertOrder(
  q: Query,
  input: { shopId: string; userId: string; projectId: number; fieldJobId: number | null; shellId: number | null; shellName: string; discipline: string; kind: HandoffKind; title: string },
): Promise<number> {
  const key = handoffKey(input.projectId, input.shellId, input.discipline, input.kind);
  const inserted = await q<{ id: number }>(
    `insert into work_orders (
       shop_id, wo_type, kind, status, discipline, title, field_job_id, project_id,
       shell_id, shell_name, handoff_key, created_by
     ) values ($1, 'general', $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
     on conflict (shop_id, handoff_key) where handoff_key is not null do nothing
     returning id`,
    [
      input.shopId,
      input.kind,
      handoffStatus(input.kind),
      input.discipline,
      input.title,
      input.fieldJobId,
      input.projectId,
      input.shellId,
      input.shellName,
      key,
      input.userId,
    ],
  );
  if (inserted[0]) {
    const id = Number(inserted[0].id);
    await q(
      `insert into work_order_events (shop_id, work_order_id, action, from_status, to_status, actor, note)
       values ($1, $2, 'handoff', null, $3, $4, $5)`,
      [input.shopId, id, handoffStatus(input.kind), input.userId, key],
    );
    return id;
  }
  const existing = await q<{ id: number }>(
    `select id from work_orders where shop_id = $1 and handoff_key = $2`,
    [input.shopId, key],
  );
  if (!existing[0]) throw new Error("That work order was not stored.");
  return Number(existing[0].id);
}

async function insertLines(q: Query, shopId: string, userId: string, workOrderId: number, lines: KitDraft[]): Promise<number> {
  let added = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const rows = await q<{ id: number }>(
      `insert into work_order_bom_lines (
         shop_id, work_order_id, source, source_key, material_id, part_id, part_number,
         description, qty, unit, stock_item_id, bin_id, sort_order, created_by
       ) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, null, null, $11, $12)
       on conflict on constraint work_order_bom_lines_source_uq do nothing
       returning id`,
      [
        shopId,
        workOrderId,
        line.source,
        line.sourceKey,
        line.materialId,
        line.partId,
        line.partNumber,
        line.description,
        line.qty,
        line.unit,
        i,
        userId,
      ],
    );
    if (rows[0]) added += 1;
  }
  return added;
}

async function writeHandoff(q: Query, input: HandoffRequest, resolved: Resolved, kind: HandoffKind, workOrderIds: number[]): Promise<number> {
  const rows = await q<{ id: number }>(
    `insert into work_order_handoffs (shop_id, source, project_id, field_job_id, shell_id, outcome, created_by)
     values ($1, $2, $3, $4, $5, $6, $7)
     returning id`,
    [input.shopId, input.source, resolved.projectId, resolved.fieldJobId, input.shellId, handoffOutcome(kind), input.userId],
  );
  const handoffId = Number(rows[0]?.id);
  for (const workOrderId of workOrderIds) {
    await q(
      `insert into work_order_handoff_orders (handoff_id, work_order_id, shop_id) values ($1, $2, $3)
       on conflict do nothing`,
      [handoffId, workOrderId, input.shopId],
    );
  }
  await noteMfg(q, {
    shopId: input.shopId,
    kind: "handoff_sent",
    subjectKind: "handoff",
    subjectId: String(handoffId),
    actorId: input.userId,
    title: "Handoff sent",
    detail: resolved.projectName || input.source,
    href: "/manufacture",
    dedupeKey: `handoff-sent:${handoffId}`,
    recipientIds: await leadRecipients(q, input.shopId, []),
  });
  return handoffId;
}

async function tableReady(q: Query, name: string): Promise<boolean> {
  const rows = await q<{ reg: string | null }>(`select to_regclass($1) as reg`, [name]);
  return Boolean(rows[0]?.reg);
}

async function noteShortLines(q: Query, shopId: string, userId: string, workOrderId: number): Promise<void> {
  const lines = await q<{ id: string | number; material_id: number | null; qty: string | number; part_number: string; description: string }>(
    `select id, material_id, qty, part_number, description from work_order_bom_lines where shop_id = $1 and work_order_id = $2`,
    [shopId, workOrderId],
  );
  const received = new Map<number, number>();
  if (await tableReady(q, "purchase_receipt_lines")) {
    const materialIds = [...new Set(lines.map((row) => row.material_id).filter((id): id is number => id != null))];
    for (const materialId of materialIds) {
      const rows = await q<{ qty: string | number }>(
        `select coalesce(sum(qty), 0) as qty from purchase_receipt_lines where shop_id = $1 and material_id = $2`,
        [shopId, materialId],
      );
      received.set(materialId, Number(rows[0]?.qty) || 0);
    }
  }
  const shortages = kitShortages(
    lines.map((row) => ({ id: Number(row.id), qty: Number(row.qty), materialId: row.material_id })),
    received,
  );
  const leads = await leadRecipients(q, shopId, []);
  for (const line of lines) {
    const id = Number(line.id);
    const short = shortages.get(id);
    if (!short || short.shortQty <= 0) continue;
    await noteMfg(q, {
      shopId,
      kind: "kit_short",
      subjectKind: "bom_line",
      subjectId: String(id),
      actorId: userId,
      title: `Kit short: ${line.part_number || line.description}`,
      detail: `Short ${short.shortQty}`,
      href: "/manufacture",
      dedupeKey: `kit-short:${id}`,
      recipientIds: leads,
    });
  }
}

async function sendBody(q: Query, input: HandoffRequest): Promise<HandoffResult> {
  const resolved = await resolveHandoff(q, input);
  const kind = handoffKind({ status: resolved.status, bidState: resolved.bidState });
  if (kind === "job" && resolved.fieldJobId == null) {
    throw new Error("Open the job on this estimate before sending it to manufacturing.");
  }
  await ensureDisciplines(q, input.shopId);
  const groups = groupKitDrafts(await loadDrafts(q, input, resolved));
  if (!groups.length) throw new Error("Nothing to send.");
  const workOrderIds: number[] = [];
  let lineCount = 0;
  const fallback = resolved.jobLabel || resolved.projectName;
  for (const group of groups) {
    const title = `${group.shellName || fallback} · ${group.discipline}`.slice(0, 160);
    const id = await upsertOrder(q, {
      shopId: input.shopId,
      userId: input.userId,
      projectId: resolved.projectId,
      fieldJobId: resolved.fieldJobId,
      shellId: group.shellId,
      shellName: group.shellName,
      discipline: group.discipline,
      kind,
      title,
    });
    workOrderIds.push(id);
    lineCount += await insertLines(q, input.shopId, input.userId, id, group.lines);
    await noteShortLines(q, input.shopId, input.userId, id);
  }
  const unique = [...new Set(workOrderIds)];
  await writeHandoff(q, input, resolved, kind, unique);
  return { outcome: handoffOutcome(kind), kind, workOrderIds: unique, lineCount };
}

export async function sendToManufacturing(q: Query, input: HandoffRequest, step: StepGate): Promise<HandoffResult> {
  const scope = `send:${input.source}:${input.projectId ?? 0}:${input.fieldJobId ?? 0}:${input.shellId ?? 0}`;
  const { value } = await commitMajorStep(q, step.userId, "manufacture.bom-import", step.grantId, step.env, scope, () => sendBody(q, input));
  return value;
}

async function assignBody(q: Query, shopId: string, userId: string, workOrderId: number, shellId: number): Promise<{ lineCount: number }> {
  const orders = await q<{ id: number; discipline: string; kind: string; project_id: number | null; field_job_id: number | null }>(
    `select id, discipline, kind, project_id, field_job_id from work_orders where shop_id = $1 and id = $2`,
    [shopId, workOrderId],
  );
  const order = orders[0];
  if (!order) throw new Error("That work order was not found.");
  const shells = await q<{ project_id: number; name: string; shell_type: string }>(
    `select project_id, coalesce(name, '') as name, coalesce(shell_type, '') as shell_type
       from estimate_builder_shells where id = $1`,
    [shellId],
  );
  const shell = shells[0];
  if (!shell) throw new Error("That shell was not found.");
  let projectId = order.project_id == null ? null : Number(order.project_id);
  if (projectId == null && order.field_job_id != null) {
    const jobs = await q<{ source_project_id: number | null }>(
      `select source_project_id from field_jobs where id = $1 and shop_id = $2`,
      [order.field_job_id, shopId],
    );
    projectId = jobs[0]?.source_project_id == null ? null : Number(jobs[0].source_project_id);
  }
  if (projectId == null || projectId !== Number(shell.project_id)) throw new Error("That shell is not on this work order's estimate.");
  const drafts = await loadDrafts(
    q,
    { shopId, userId, source: "shell", projectId, fieldJobId: order.field_job_id, shellId },
    {
      projectId,
      projectName: shell.name,
      status: "estimate",
      bidState: "draft",
      fieldJobId: order.field_job_id,
      jobLabel: "",
    },
  );
  const group = groupKitDrafts(drafts).find((row) => row.discipline === order.discipline);
  if (!group) throw new Error("That shell has no kit lines for this discipline.");
  const lineCount = await insertLines(q, shopId, userId, workOrderId, group.lines);
  await noteShortLines(q, shopId, userId, workOrderId);
  const kind: HandoffKind = order.kind === "job" ? "job" : "planning";
  await writeHandoff(
    q,
    { shopId, userId, source: "shell", projectId, fieldJobId: order.field_job_id, shellId },
    { projectId, projectName: shell.name, status: "estimate", bidState: "draft", fieldJobId: order.field_job_id, jobLabel: "" },
    kind,
    [workOrderId],
  );
  return { lineCount };
}

export async function assignShellToWorkOrder(
  q: Query,
  shopId: string,
  workOrderId: number,
  shellId: number,
  step: StepGate,
): Promise<{ lineCount: number }> {
  const scope = `shell:${workOrderId}:${shellId}`;
  const { value } = await commitMajorStep(q, step.userId, "manufacture.bom-import", step.grantId, step.env, scope, () =>
    assignBody(q, shopId, step.userId, workOrderId, shellId),
  );
  return value;
}

async function receivedByMaterial(q: Query, shopId: string, materialIds: number[]): Promise<Map<number, number>> {
  const out = new Map<number, number>();
  for (const id of materialIds) {
    const rows = await q<{ qty: string | number }>(
      `select coalesce(sum(qty), 0) as qty from purchase_receipt_lines where shop_id = $1 and material_id = $2`,
      [shopId, id],
    ).catch((err) => {
      if (missingRelation(err)) return [];
      throw err;
    });
    out.set(id, Number(rows[0]?.qty) || 0);
  }
  return out;
}

export async function listBomLines(q: Query, shopId: string, workOrderId: number): Promise<BomLine[]> {
  const rows = await q<{
    id: string | number; source: string; source_key: string; material_id: number | null; part_id: number | null;
    stock_item_id: string | number | null; bin_id: string | number | null; part_number: string; description: string;
    qty: string | number; unit: string; picked_qty: string | number;
  }>(
    `select id, source, source_key, material_id, part_id, stock_item_id, bin_id, part_number, description, qty, unit, picked_qty
       from work_order_bom_lines
      where shop_id = $1 and work_order_id = $2
      order by sort_order, id`,
    [shopId, workOrderId],
  );
  const materialIds = [...new Set(rows.map((row) => row.material_id).filter((id): id is number => id != null))];
  const received = await receivedByMaterial(q, shopId, materialIds);
  const shortages = kitShortages(
    rows.map((row) => ({ id: Number(row.id), qty: Number(row.qty), materialId: row.material_id == null ? null : Number(row.material_id) })),
    received,
  );
  const supply = await supplyForLines(
    q,
    shopId,
    rows.map((row) => ({
      id: Number(row.id),
      partId: row.part_id == null ? null : Number(row.part_id),
      partNumber: row.part_number,
      description: row.description,
      stockItemId: num(row.stock_item_id),
    })),
  );
  return rows.map((row) => {
    const id = Number(row.id);
    const qty = Number(row.qty);
    const pickedQty = Number(row.picked_qty);
    const shortage = shortages.get(id) ?? { onHand: 0, shortQty: qty, tone: "danger" as const };
    const extra = supply.get(id);
    const onHand = coveredOnHand(qty, [shortage.onHand, extra?.received ?? 0, extra?.stock ?? 0]);
    const shortQty = Math.round(Math.max(0, qty - onHand) * 1000) / 1000;
    const tone = shortQty === 0 ? "ok" as const : onHand > 0 ? "warn" as const : "danger" as const;
    const ready = shortQty === 0 && pickedQty + 0.0005 < qty && extra?.requestId != null;
    return {
      id,
      source: row.source,
      sourceKey: row.source_key,
      materialId: row.material_id == null ? null : Number(row.material_id),
      partId: row.part_id == null ? null : Number(row.part_id),
      stockItemId: num(row.stock_item_id),
      binId: num(row.bin_id),
      partNumber: row.part_number,
      description: row.description,
      qty,
      unit: row.unit,
      pickedQty,
      onHand,
      shortQty,
      tone,
      vendor: extra?.vendor ?? "",
      supplyRequestId: extra?.requestId ?? null,
      supplyText: supplyStatusText(extra?.status ?? "", extra?.orderRef ?? "", ready),
    };
  });
}

async function postKitPick(
  q: Query,
  shopId: string,
  userId: string,
  line: { id: number; stock_item_id: string | number | null; bin_id: string | number | null; part_number: string },
  take: number,
  place?: PickPlace,
): Promise<{ locationId: number; binId: number; ledgerId: number } | null> {
  if (!(await receivingIsOpen(q))) return null;
  let stockItemId = line.stock_item_id == null ? 0 : Number(line.stock_item_id);
  if (!stockItemId && line.part_number.trim()) {
    const found = await q<{ id: string | number }>(
      `select id from stock_items where shop_id = $1 and part_number = $2 order by id limit 2`,
      [shopId, line.part_number.trim()],
    ).catch((err) => {
      if (missingRelation(err)) return [];
      throw err;
    });
    if (found.length === 1) stockItemId = Number(found[0]?.id) || 0;
  }
  if (!stockItemId) return null;
  const chosen = await chooseBin(
    q,
    shopId,
    stockItemId,
    place?.binId != null && place.binId > 0 ? place.binId : null,
    line.bin_id == null ? null : Number(line.bin_id),
  );
  if (!chosen) throw new Error("Choose a bin for this pick.");
  const have = await onHandAt(q, shopId, stockItemId, chosen.locationId, chosen.binId);
  const short = stockOutBlock(have, take, false);
  if (short && !place?.override) throw new Error(short);
  const run = () => postStockOut(q, {
    shopId,
    userId,
    stockItemId,
    locationId: chosen.locationId,
    binId: chosen.binId,
    qty: take,
    kind: "kit_pick",
    note: `kit pick ${line.id}`,
    override: Boolean(short && place?.override),
    source: "kit_pick",
    sourceId: String(line.id),
  });
  const posted = short && place?.override
    ? (await commitMajorStep(
        q,
        place.step?.userId || userId,
        "stock.negative-override",
        place.step?.grantId ?? "",
        place.step?.env ?? {},
        `kit:${line.id}`,
        run,
      )).value
    : await run();
  if (!line.stock_item_id) {
    await q(`update work_order_bom_lines set stock_item_id = $1 where shop_id = $2 and id = $3`, [stockItemId, shopId, line.id]);
  }
  return { locationId: chosen.locationId, binId: chosen.binId, ledgerId: posted.ledgerId };
}

export type PickPlace = {
  locationId?: number | null;
  binId?: number | null;
  override?: boolean;
  step?: StepGate;
};

export async function listPickBins(q: Query, shopId: string, lineId: number): Promise<{
  stockLive: boolean;
  suggestedBinId: number | null;
  bins: { locationId: number; binId: number; locationCode: string; binCode: string; qty: number }[];
}> {
  const rows = await q<{ stock_item_id: string | number | null; bin_id: string | number | null; part_number: string }>(
    `select stock_item_id, bin_id, part_number from work_order_bom_lines where shop_id = $1 and id = $2`,
    [shopId, lineId],
  );
  const line = rows[0];
  if (!line || !(await receivingIsOpen(q))) return { stockLive: false, suggestedBinId: null, bins: [] };
  let stockItemId = line.stock_item_id == null ? 0 : Number(line.stock_item_id);
  if (!stockItemId && line.part_number.trim()) {
    const found = await q<{ id: string | number }>(
      `select id from stock_items where shop_id = $1 and part_number = $2 order by id limit 2`,
      [shopId, line.part_number.trim()],
    ).catch(() => [] as { id: string | number }[]);
    if (found.length === 1) stockItemId = Number(found[0]?.id) || 0;
  }
  if (!stockItemId) return { stockLive: true, suggestedBinId: null, bins: [] };
  const bins = await binsForItem(q, shopId, stockItemId);
  const preferred = line.bin_id == null ? null : Number(line.bin_id);
  const suggested = bins.find((bin) => bin.binId === preferred && bin.qty > 0) ?? bins.find((bin) => bin.qty > 0) ?? bins[0];
  return { stockLive: true, suggestedBinId: suggested?.binId ?? null, bins };
}

export async function pickBomLine(
  q: Query,
  shopId: string,
  userId: string,
  lineId: number,
  qty: number,
  place?: PickPlace,
): Promise<BomLine> {
  const rows = await q<{
    id: number;
    work_order_id: number;
    qty: string | number;
    picked_qty: string | number;
    stock_item_id: string | number | null;
    bin_id: string | number | null;
    part_number: string;
  }>(
    `select id, work_order_id, qty, picked_qty, stock_item_id, bin_id, part_number
       from work_order_bom_lines where shop_id = $1 and id = $2`,
    [shopId, lineId],
  );
  const line = rows[0];
  if (!line) throw new Error("That kit line was not found.");
  const block = pickAllowed(Number(line.qty), Number(line.picked_qty), qty);
  if (block) throw new Error(block);
  const take = Math.round(qty * 1000) / 1000;
  const posted = await postKitPick(q, shopId, userId, line, take, place);
  await q(
    `update work_order_bom_lines set picked_qty = picked_qty + $1, updated_at = now() where shop_id = $2 and id = $3`,
    [take, shopId, lineId],
  );
  const picks = posted
    ? await q<{ id: string | number }>(
        `insert into work_order_bom_picks (shop_id, line_id, qty, actor, location_id, bin_id, ledger_id)
         values ($1, $2, $3, $4, $5, $6, $7) returning id`,
        [shopId, lineId, take, userId, posted.locationId, posted.binId, posted.ledgerId],
      )
    : await q<{ id: string | number }>(
        `insert into work_order_bom_picks (shop_id, line_id, qty, actor) values ($1, $2, $3, $4) returning id`,
        [shopId, lineId, take, userId],
      );
  const listed = await listBomLines(q, shopId, Number(line.work_order_id));
  const savedEarly = listed.find((row) => row.id === lineId);
  await noteMfg(q, {
    shopId,
    kind: "kit_picked",
    subjectKind: "bom_line",
    subjectId: String(lineId),
    actorId: userId,
    title: `Kit picked: ${savedEarly?.partNumber || savedEarly?.description || "line"}`,
    detail: String(take),
    href: "/manufacture",
    dedupeKey: `kit-picked:${picks[0]?.id ?? lineId}`,
    recipientIds: await leadRecipients(q, shopId, []),
  });
  if (savedEarly && savedEarly.shortQty <= 0) await closeMfgTodos(q, shopId, "kit_short", "bom_line", String(lineId));
  const saved = listed.find((row) => row.id === lineId);
  if (!saved) throw new Error("That kit line was not found.");
  return saved;
}

async function deleteBody(q: Query, shopId: string, workOrderId: number, lineIds: number[]): Promise<{ deleted: number }> {
  let deleted = 0;
  for (const id of lineIds) {
    const rows = await q<{ id: number }>(
      `delete from work_order_bom_lines where shop_id = $1 and work_order_id = $2 and id = $3 returning id`,
      [shopId, workOrderId, id],
    );
    deleted += rows.length;
  }
  return { deleted };
}

export async function deleteBomLines(
  q: Query,
  shopId: string,
  workOrderId: number,
  lineIds: number[],
  step: StepGate,
  bulk: boolean,
): Promise<{ deleted: number }> {
  const ids = [...new Set(lineIds.map((id) => Math.floor(id)).filter((id) => id > 0))];
  if (!ids.length) throw new Error("Pick kit lines to delete.");
  if (bulk || ids.length > 1) {
    const { value } = await commitMajorStep(
      q,
      step.userId,
      "manufacture.bom-delete",
      step.grantId,
      step.env,
      `kit:${workOrderId}`,
      () => deleteBody(q, shopId, workOrderId, ids),
    );
    return value;
  }
  return deleteBody(q, shopId, workOrderId, ids);
}

export async function listKitShells(
  q: Query,
  shopId: string,
  projectId: number,
): Promise<{ id: number; name: string }[]> {
  const project = await loadProject(q, projectId);
  if (!project) return [];
  const allowed = await projectInShop(q, shopId, project.id, project.user_id);
  if (!allowed) return [];
  const rows = await q<{ id: number; name: string }>(
    `select id, coalesce(nullif(btrim(name), ''), 'Shell ' || id::text) as name
       from estimate_builder_shells where project_id = $1 order by id`,
    [projectId],
  ).catch((err) => {
    if (missingRelation(err)) return [];
    throw err;
  });
  return rows.map((row) => ({ id: Number(row.id), name: row.name }));
}

export type HandoffTarget = { id: number; label: string; projectId: number | null; fieldJobId: number | null; shellId: number | null };

export async function searchHandoffTargets(q: Query, shopId: string, source: HandoffSource, query: string): Promise<HandoffTarget[]> {
  const like = `%${query.trim()}%`;
  const blank = query.trim();
  if (source === "job") {
    const rows = await q<{ id: number; number: string; name: string; source_project_id: number | null }>(
      `select id, coalesce(number, '') as number, coalesce(name, '') as name, source_project_id
         from field_jobs
        where shop_id = $1 and ($2 = '' or number ilike $3 or coalesce(name, '') ilike $3)
        order by id desc limit 8`,
      [shopId, blank, like],
    ).catch((err) => {
      if (missingRelation(err)) return [];
      throw err;
    });
    return rows.map((row) => ({
      id: Number(row.id),
      label: [row.number, row.name].filter(Boolean).join(" ") || `Job ${row.id}`,
      projectId: row.source_project_id == null ? null : Number(row.source_project_id),
      fieldJobId: Number(row.id),
      shellId: null,
    }));
  }
  if (source === "shell") {
    const rows = await q<{ id: number; name: string; project_id: number; project_name: string }>(
      `select s.id, coalesce(nullif(btrim(s.name), ''), 'Shell ' || s.id::text) as name, s.project_id,
              coalesce(p.name, '') as project_name
         from estimate_builder_shells s
         join projects p on p.id = s.project_id
        where (
              exists (select 1 from field_jobs j where j.source_project_id = p.id and j.shop_id = $1)
           or exists (select 1 from employees e where e.user_id = p.user_id and e.shop_id = $1)
        )
          and ($2 = '' or s.name ilike $3 or coalesce(p.name, '') ilike $3)
        order by s.id desc limit 8`,
      [shopId, blank, like],
    ).catch((err) => {
      if (missingRelation(err)) return [];
      throw err;
    });
    return rows.map((row) => ({
      id: Number(row.id),
      label: row.project_name ? `${row.name} · ${row.project_name}` : row.name,
      projectId: Number(row.project_id),
      fieldJobId: null,
      shellId: Number(row.id),
    }));
  }
  const rows = await q<{ id: number; number: string; name: string }>(
    `select distinct p.id, coalesce(p.number, '') as number, coalesce(p.name, '') as name
       from projects p
       join employees e on e.user_id = p.user_id and e.shop_id = $1
      where $2 = '' or p.number ilike $3 or p.name ilike $3
      order by p.id desc limit 8`,
    [shopId, blank, like],
  ).catch((err) => {
    if (missingRelation(err)) return [];
    throw err;
  });
  return rows.map((row) => ({
    id: Number(row.id),
    label: [row.number, row.name].filter(Boolean).join(" ") || `Estimate ${row.id}`,
    projectId: Number(row.id),
    fieldJobId: null,
    shellId: null,
  }));
}

export async function acceptHandoff(q: Query, shopId: string, userId: string, handoffId: number): Promise<{ id: number }> {
  const rows = await q<{ id: string | number; created_by: string }>(
    `update work_order_handoffs
        set accepted_by = $3, accepted_at = now()
      where shop_id = $1 and id = $2 and accepted_at is null
      returning id, created_by`,
    [shopId, handoffId, userId],
  );
  const row = rows[0];
  if (!row) throw new Error("That handoff was not found.");
  await noteMfg(q, {
    shopId,
    kind: "handoff_accepted",
    subjectKind: "handoff",
    subjectId: String(handoffId),
    actorId: userId,
    title: "Handoff accepted",
    detail: "",
    href: "/manufacture",
    dedupeKey: `handoff-accepted:${handoffId}`,
    recipientIds: row.created_by ? [row.created_by] : await leadRecipients(q, shopId, []),
  });
  await closeMfgTodos(q, shopId, "handoff_sent", "handoff", String(handoffId));
  return { id: Number(row.id) };
}
