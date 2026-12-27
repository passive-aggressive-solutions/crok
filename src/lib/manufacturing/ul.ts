/**
 * UL programs, component approvals, SCCR worksheets, sign-off, and label stock.
 * A closed module never reaches this file. The caller already checked the gate.
 * Importing serials, voiding a label, and deleting more than one spend the step-up grant.
 */
import type { Query } from "../approvals-settings.ts";
import { leadRecipients, noteMfg } from "./notify.ts";
import { commitMajorStep } from "../auth/mfa-methods-core.ts";
import { qcReleaseGate } from "./qc.ts";
import {
  UL_508A,
  UL_DEFAULT_CHECKS,
  canSetUlAuthorized,
  cleanPartNumber,
  cleanProgramCode,
  expandSerialRange,
  parseLabelImport,
  sccrResultKa,
  ulReleaseReasons,
  type LabelRange,
  type SccrInput,
} from "./ul-core.ts";

export type StepGate = { userId: string; grantId: string; env: Record<string, string | undefined> };

export type UlProgram = { id: number; code: string; name: string; active: boolean; notes: string };

export type UlCheck = { id: number; programId: number; code: string; label: string; kind: string };

export type UlComponent = {
  id: number;
  programId: number;
  partNumber: string;
  description: string;
  manufacturer: string;
  fileRef: string;
  listingRef: string;
  status: string;
  notes: string;
};

export type UlPerson = { userId: string; name: string; authorized: boolean };

export type UlLabel = {
  id: number;
  serial: string;
  status: string;
  programCode: string;
  workOrderId: number | null;
  panel: string;
  voidReason: string;
};

export type UlOrderPick = { id: number; number: string | null; title: string; woType: string; status: string; programId: number | null };

export type UlDesk = {
  canAuthorize: boolean;
  programs: UlProgram[];
  checks: UlCheck[];
  components: UlComponent[];
  people: UlPerson[];
  labels: UlLabel[];
  orders: UlOrderPick[];
};

export type SccrSheet = SccrInput & {
  workOrderId: number;
  voltage: number | null;
  mainPart: string;
  branchPart: string;
  notes: string;
  resultKa: number | null;
  programCode: string | null;
  number: string | null;
  title: string;
};

function num(value: string | number | null | undefined): number {
  return Number(value) || 0;
}

function nullable(value: string | number | null | undefined): number | null {
  if (value == null || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function missingUlSchema(err: unknown): boolean {
  const code = err && typeof err === "object" && "code" in err ? String((err as { code?: unknown }).code ?? "") : "";
  if (code === "42P01" || code === "42703") return true;
  const message = err instanceof Error ? err.message : "";
  return /does not exist/i.test(message);
}

async function eventLabel(
  q: Query,
  shopId: string,
  labelId: number | null,
  serial: string,
  action: "receive" | "issue" | "void" | "delete",
  actor: string,
  workOrderId: number | null,
  panel: string,
  reason: string,
): Promise<void> {
  await q(
    `insert into ul_label_events (shop_id, label_id, serial, action, actor, work_order_id, panel, reason)
     values ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [shopId, labelId, serial, action, actor, workOrderId, panel, reason],
  );
}

export async function ensureUlPrograms(q: Query, shopId: string, userId: string): Promise<UlProgram[]> {
  const found = await q<{ id: string | number }>(`select id from ul_programs where shop_id = $1 limit 1`, [shopId]);
  if (!found.length) {
    await q(
      `insert into ul_programs (shop_id, code, name, created_by)
       values ($1, $2, $3, $4)
       on conflict (shop_id, code) do nothing`,
      [shopId, UL_508A.code, UL_508A.name, userId],
    );
  }
  const programs = await listPrograms(q, shopId);
  const first = programs.find((row) => row.code === UL_508A.code);
  if (first) {
    for (const check of UL_DEFAULT_CHECKS) {
      await q(
        `insert into ul_program_checks (shop_id, program_id, code, label, kind, sort_order)
         values ($1, $2, $3, $4, $5, $6)
         on conflict (program_id, code) do nothing`,
        [shopId, first.id, check.code, check.label, check.kind, check.sort],
      );
    }
  }
  return programs;
}

async function listPrograms(q: Query, shopId: string): Promise<UlProgram[]> {
  const rows = await q<{ id: string | number; code: string; name: string; active: boolean; notes: string }>(
    `select id, code, name, active, notes from ul_programs where shop_id = $1 order by code, id`,
    [shopId],
  );
  return rows.map((row) => ({
    id: num(row.id),
    code: row.code,
    name: row.name,
    active: row.active,
    notes: row.notes,
  }));
}

export async function readUlDesk(q: Query, shopId: string, userId: string, role: string): Promise<UlDesk> {
  await ensureUlPrograms(q, shopId, userId);
  const programs = await listPrograms(q, shopId);
  const checks = await q<{ id: string | number; program_id: string | number; code: string; label: string; kind: string }>(
    `select id, program_id, code, label, kind from ul_program_checks where shop_id = $1 order by sort_order, code`,
    [shopId],
  );
  const components = await q<{
    id: string | number;
    program_id: string | number;
    part_number: string;
    description: string;
    manufacturer: string;
    file_ref: string;
    listing_ref: string;
    status: string;
    notes: string;
  }>(
    `select id, program_id, part_number, description, manufacturer, file_ref, listing_ref, status, notes
       from ul_component_approvals where shop_id = $1 order by part_number, id`,
    [shopId],
  );
  const labels = await q<{
    id: string | number;
    serial: string;
    status: string;
    code: string | null;
    work_order_id: string | number | null;
    panel: string;
    void_reason: string;
  }>(
    `select l.id, l.serial, l.status, p.code, l.work_order_id, l.panel, l.void_reason
       from ul_labels l
       left join ul_programs p on p.id = l.program_id
      where l.shop_id = $1
      order by l.serial`,
    [shopId],
  );
  const orders = await q<{
    id: string | number;
    number: string | null;
    title: string;
    wo_type: string;
    status: string;
    ul_program_id: string | number | null;
  }>(
    `select id, number, title, wo_type, status, ul_program_id
       from work_orders where shop_id = $1 order by id desc limit 80`,
    [shopId],
  );
  return {
    canAuthorize: canSetUlAuthorized(role),
    programs,
    checks: checks.map((row) => ({
      id: num(row.id),
      programId: num(row.program_id),
      code: row.code,
      label: row.label,
      kind: row.kind,
    })),
    components: components.map((row) => ({
      id: num(row.id),
      programId: num(row.program_id),
      partNumber: row.part_number,
      description: row.description,
      manufacturer: row.manufacturer,
      fileRef: row.file_ref,
      listingRef: row.listing_ref,
      status: row.status,
      notes: row.notes,
    })),
    people: await listUlPeople(q, shopId),
    labels: labels.map((row) => ({
      id: num(row.id),
      serial: row.serial,
      status: row.status,
      programCode: row.code ?? "",
      workOrderId: row.work_order_id == null ? null : num(row.work_order_id),
      panel: row.panel,
      voidReason: row.void_reason,
    })),
    orders: orders.map((row) => ({
      id: num(row.id),
      number: row.number,
      title: row.title,
      woType: row.wo_type,
      status: row.status,
      programId: row.ul_program_id == null ? null : num(row.ul_program_id),
    })),
  };
}

async function listUlPeople(q: Query, shopId: string): Promise<UlPerson[]> {
  const flags = await q<{ user_id: string; authorized: boolean }>(
    `select user_id, authorized from ul_authorizations where shop_id = $1`,
    [shopId],
  );
  const byUser = new Map(flags.map((row) => [row.user_id, row.authorized]));
  let employees: { user_id: string; name: string }[] = [];
  try {
    employees = await q<{ user_id: string; name: string }>(
      `select user_id, name from employees
        where shop_id = $1 and user_id is not null and btrim(user_id) <> '' and active is not false
        order by name, user_id`,
      [shopId],
    );
  } catch (err) {
    if (!missingUlSchema(err)) throw err;
  }
  const seen = new Set<string>();
  const people: UlPerson[] = [];
  for (const row of employees) {
    seen.add(row.user_id);
    people.push({ userId: row.user_id, name: row.name || row.user_id, authorized: byUser.get(row.user_id) === true });
  }
  for (const row of flags) {
    if (seen.has(row.user_id)) continue;
    people.push({ userId: row.user_id, name: row.user_id, authorized: row.authorized });
  }
  people.sort((a, b) => a.name.localeCompare(b.name) || a.userId.localeCompare(b.userId));
  return people;
}

export async function saveUlProgram(
  q: Query,
  shopId: string,
  userId: string,
  input: { id: number | null; code: string; name: string; notes: string; active: boolean },
): Promise<UlProgram> {
  const code = cleanProgramCode(input.code);
  const name = input.name.trim().slice(0, 80);
  const notes = input.notes.trim().slice(0, 400);
  if (!code || !name) throw new Error("A program needs a code and a name.");
  if (input.id) {
    const rows = await q<{ id: string | number; code: string; name: string; active: boolean; notes: string }>(
      `update ul_programs
          set code = $3, name = $4, notes = $5, active = $6, updated_at = now()
        where shop_id = $1 and id = $2
        returning id, code, name, active, notes`,
      [shopId, input.id, code, name, notes, input.active],
    );
    const row = rows[0];
    if (!row) throw new Error("That program was not found.");
    return { id: num(row.id), code: row.code, name: row.name, active: row.active, notes: row.notes };
  }
  const rows = await q<{ id: string | number; code: string; name: string; active: boolean; notes: string }>(
    `insert into ul_programs (shop_id, code, name, notes, active, created_by)
     values ($1, $2, $3, $4, $5, $6)
     returning id, code, name, active, notes`,
    [shopId, code, name, notes, input.active, userId],
  );
  const row = rows[0];
  if (!row) throw new Error("That program was not stored.");
  return { id: num(row.id), code: row.code, name: row.name, active: row.active, notes: row.notes };
}

export async function saveUlComponent(
  q: Query,
  shopId: string,
  userId: string,
  input: {
    id: number | null;
    programId: number;
    partNumber: string;
    description: string;
    manufacturer: string;
    fileRef: string;
    listingRef: string;
    notes: string;
    status: "approved" | "revoked";
  },
): Promise<UlComponent> {
  const part = cleanPartNumber(input.partNumber);
  if (!part) throw new Error("A component needs a part number.");
  const own = await q<{ id: number }>(`select id from ul_programs where shop_id = $1 and id = $2`, [shopId, input.programId]);
  if (!own[0]) throw new Error("That program was not found.");
  const fields = [
    input.description.trim().slice(0, 160),
    input.manufacturer.trim().slice(0, 80),
    input.fileRef.trim().slice(0, 80),
    input.listingRef.trim().slice(0, 80),
    input.notes.trim().slice(0, 400),
    input.status,
  ];
  if (input.id) {
    const rows = await q<{ id: string | number }>(
      `update ul_component_approvals
          set part_number = $3, description = $4, manufacturer = $5, file_ref = $6, listing_ref = $7,
              notes = $8, status = $9, updated_at = now()
        where shop_id = $1 and id = $2
        returning id`,
      [shopId, input.id, part, ...fields],
    );
    if (!rows[0]) throw new Error("That component was not found.");
    return componentById(q, shopId, num(rows[0].id));
  }
  const existing = await q<{ id: string | number }>(
    `select id from ul_component_approvals where shop_id = $1 and program_id = $2 and part_number = $3`,
    [shopId, input.programId, part],
  );
  if (existing[0]) {
    return saveUlComponent(q, shopId, userId, { ...input, id: num(existing[0].id) });
  }
  const rows = await q<{ id: string | number }>(
    `insert into ul_component_approvals (
       shop_id, program_id, part_number, description, manufacturer, file_ref, listing_ref, notes, status, created_by
     ) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
     returning id`,
    [shopId, input.programId, part, ...fields, userId],
  );
  return componentById(q, shopId, num(rows[0]?.id));
}

async function componentById(q: Query, shopId: string, id: number): Promise<UlComponent> {
  const rows = await q<{
    id: string | number;
    program_id: string | number;
    part_number: string;
    description: string;
    manufacturer: string;
    file_ref: string;
    listing_ref: string;
    status: string;
    notes: string;
  }>(
    `select id, program_id, part_number, description, manufacturer, file_ref, listing_ref, status, notes
       from ul_component_approvals where shop_id = $1 and id = $2`,
    [shopId, id],
  );
  const row = rows[0];
  if (!row) throw new Error("That component was not found.");
  return {
    id: num(row.id),
    programId: num(row.program_id),
    partNumber: row.part_number,
    description: row.description,
    manufacturer: row.manufacturer,
    fileRef: row.file_ref,
    listingRef: row.listing_ref,
    status: row.status,
    notes: row.notes,
  };
}

export async function setWorkOrderProgram(q: Query, shopId: string, workOrderId: number, programId: number | null): Promise<void> {
  const orders = await q<{ wo_type: string; type_locked: boolean }>(
    `select wo_type, type_locked from work_orders where shop_id = $1 and id = $2`,
    [shopId, workOrderId],
  );
  const order = orders[0];
  if (!order) throw new Error("That work order was not found.");
  if (order.wo_type !== "ul") throw new Error("Only a UL work order is tied to a program.");
  if (order.type_locked) throw new Error("The program is locked at release.");
  if (programId != null) {
    const programs = await q<{ id: number; active: boolean }>(
      `select id, active from ul_programs where shop_id = $1 and id = $2`,
      [shopId, programId],
    );
    if (!programs[0]?.active) throw new Error("That program is not active.");
  }
  await q(`update work_orders set ul_program_id = $1, updated_at = now() where shop_id = $2 and id = $3`, [
    programId,
    shopId,
    workOrderId,
  ]);
}

async function loadReleaseInput(q: Query, shopId: string, workOrderId: number) {
  const orders = await q<{ wo_type: string; ul_program_id: string | number | null }>(
    `select wo_type, ul_program_id from work_orders where shop_id = $1 and id = $2`,
    [shopId, workOrderId],
  );
  const order = orders[0];
  if (!order) return null;
  if (order.wo_type !== "ul") {
    return ulReleaseReasons({
      woType: "general",
      programCode: null,
      programActive: false,
      lines: [],
      approvals: [],
      checks: [],
      sccrKa: null,
      signoffs: [],
    });
  }
  await ensureUlPrograms(q, shopId, "");
  let programCode: string | null = null;
  let programActive = false;
  let programId: number | null = order.ul_program_id == null ? null : num(order.ul_program_id);
  if (programId) {
    const programs = await q<{ code: string; active: boolean }>(
      `select code, active from ul_programs where shop_id = $1 and id = $2`,
      [shopId, programId],
    );
    programCode = programs[0]?.code ?? null;
    programActive = programs[0]?.active === true;
    if (!programs[0]) programId = null;
  }
  let lines: { part_number: string; description: string }[] = [];
  try {
    lines = await q<{ part_number: string; description: string }>(
      `select part_number, description from work_order_bom_lines where shop_id = $1 and work_order_id = $2 order by sort_order, id`,
      [shopId, workOrderId],
    );
  } catch (err) {
    if (!missingUlSchema(err)) throw err;
  }
  const approvals = programId
    ? await q<{ part_number: string; status: string }>(
        `select part_number, status from ul_component_approvals where shop_id = $1 and program_id = $2`,
        [shopId, programId],
      )
    : [];
  const checks = programId
    ? await q<{ code: string; label: string; kind: string }>(
        `select code, label, kind from ul_program_checks where shop_id = $1 and program_id = $2 order by sort_order`,
        [shopId, programId],
      )
    : [];
  const sheets = await q<{ result_ka: string | number | null }>(
    `select result_ka from ul_sccr_sheets where shop_id = $1 and work_order_id = $2`,
    [shopId, workOrderId],
  );
  const signoffs = await q<{ code: string; signed_by: string; authorized: boolean | null }>(
    `select s.code, s.signed_by, a.authorized
       from ul_signoffs s
       left join ul_authorizations a on a.shop_id = s.shop_id and a.user_id = s.signed_by
      where s.shop_id = $1 and s.work_order_id = $2`,
    [shopId, workOrderId],
  );
  let qc: { label: string; result: string; required: boolean; requireUlInspector: boolean; inspectorAuthorized: boolean }[] | undefined;
  let qcMissing = false;
  try {
    const gate = await qcReleaseGate(q, shopId, workOrderId);
    qc = gate.rows;
    qcMissing = gate.missing;
  } catch (err) {
    if (!missingUlSchema(err)) throw err;
  }
  return ulReleaseReasons({
    woType: "ul",
    programCode,
    programActive,
    lines: lines.map((line) => ({ partNumber: line.part_number, description: line.description })),
    approvals: approvals.map((row) => ({ partNumber: row.part_number, status: row.status })),
    checks,
    sccrKa: nullable(sheets[0]?.result_ka),
    signoffs: signoffs.map((row) => ({ code: row.code, authorized: row.authorized === true })),
    ...(qc ? { qc, qcMissing } : {}),
  });
}

export async function ulReleaseMessages(q: Query, shopId: string, workOrderId: number): Promise<string[]> {
  const reasons = await loadReleaseInput(q, shopId, workOrderId);
  return reasons ?? [];
}

/** Skip the gate when this database has no UL tables yet. A real block still throws. */
export async function assertUlReleaseReady(q: Query, shopId: string, workOrderId: number, woType: string): Promise<void> {
  if (woType !== "ul") return;
  try {
    const reasons = await ulReleaseMessages(q, shopId, workOrderId);
    if (reasons.length) throw new Error(reasons.join(" "));
  } catch (err) {
    if (missingUlSchema(err)) return;
    throw err;
  }
}

export async function readSccr(q: Query, shopId: string, workOrderId: number): Promise<{ sheet: SccrSheet; reasons: string[] } | null> {
  const orders = await q<{ number: string | null; title: string; wo_type: string; ul_program_id: string | number | null }>(
    `select w.number, w.title, w.wo_type, w.ul_program_id
       from work_orders w where w.shop_id = $1 and w.id = $2`,
    [shopId, workOrderId],
  );
  const order = orders[0];
  if (!order || order.wo_type !== "ul") return null;
  const sheets = await q<{
    voltage: string | number | null;
    available_ka: string | number | null;
    main_ka: string | number | null;
    main_part: string;
    branch_ka: string | number | null;
    branch_part: string;
    let_through_ka: string | number | null;
    result_ka: string | number | null;
    notes: string;
  }>(
    `select voltage, available_ka, main_ka, main_part, branch_ka, branch_part, let_through_ka, result_ka, notes
       from ul_sccr_sheets where shop_id = $1 and work_order_id = $2`,
    [shopId, workOrderId],
  );
  const row = sheets[0];
  let programCode: string | null = null;
  if (order.ul_program_id != null) {
    const programs = await q<{ code: string }>(`select code from ul_programs where shop_id = $1 and id = $2`, [
      shopId,
      num(order.ul_program_id),
    ]);
    programCode = programs[0]?.code ?? null;
  }
  const sheet: SccrSheet = {
    workOrderId,
    voltage: nullable(row?.voltage),
    availableKa: nullable(row?.available_ka),
    mainKa: nullable(row?.main_ka),
    mainPart: row?.main_part ?? "",
    branchKa: nullable(row?.branch_ka),
    branchPart: row?.branch_part ?? "",
    letThroughKa: nullable(row?.let_through_ka),
    notes: row?.notes ?? "",
    resultKa: nullable(row?.result_ka),
    programCode,
    number: order.number,
    title: order.title,
  };
  return { sheet, reasons: await ulReleaseMessages(q, shopId, workOrderId) };
}

export async function saveSccr(
  q: Query,
  shopId: string,
  userId: string,
  workOrderId: number,
  input: SccrInput & { voltage: number | null; mainPart: string; branchPart: string; notes: string },
): Promise<SccrSheet> {
  const orders = await q<{ id: number; wo_type: string; ul_program_id: string | number | null }>(
    `select id, wo_type, ul_program_id from work_orders where shop_id = $1 and id = $2`,
    [shopId, workOrderId],
  );
  if (!orders[0] || orders[0].wo_type !== "ul") throw new Error("SCCR belongs on a UL work order.");
  const result = sccrResultKa(input);
  await q(
    `insert into ul_sccr_sheets (
       shop_id, work_order_id, program_id, voltage, available_ka, main_ka, main_part,
       branch_ka, branch_part, let_through_ka, result_ka, notes, prepared_by
     ) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
     on conflict (work_order_id) do update set
       program_id = excluded.program_id,
       voltage = excluded.voltage,
       available_ka = excluded.available_ka,
       main_ka = excluded.main_ka,
       main_part = excluded.main_part,
       branch_ka = excluded.branch_ka,
       branch_part = excluded.branch_part,
       let_through_ka = excluded.let_through_ka,
       result_ka = excluded.result_ka,
       notes = excluded.notes,
       prepared_by = excluded.prepared_by,
       updated_at = now()`,
    [
      shopId,
      workOrderId,
      orders[0].ul_program_id,
      input.voltage,
      input.availableKa,
      input.mainKa,
      input.mainPart.trim().slice(0, 80),
      input.branchKa,
      input.branchPart.trim().slice(0, 80),
      input.letThroughKa,
      result,
      input.notes.trim().slice(0, 400),
      userId,
    ],
  );
  const saved = await readSccr(q, shopId, workOrderId);
  if (!saved) throw new Error("That work order was not found.");
  return saved.sheet;
}

async function isAuthorized(q: Query, shopId: string, userId: string): Promise<boolean> {
  const rows = await q<{ authorized: boolean }>(
    `select authorized from ul_authorizations where shop_id = $1 and user_id = $2`,
    [shopId, userId],
  );
  return rows[0]?.authorized === true;
}

export async function signUlCheck(
  q: Query,
  shopId: string,
  userId: string,
  workOrderId: number,
  code: string,
  note: string,
): Promise<void> {
  if (!(await isAuthorized(q, shopId, userId))) {
    throw new Error("Only a UL-authorized person can sign this step.");
  }
  const orders = await q<{ ul_program_id: string | number | null; wo_type: string }>(
    `select ul_program_id, wo_type from work_orders where shop_id = $1 and id = $2`,
    [shopId, workOrderId],
  );
  if (!orders[0] || orders[0].wo_type !== "ul") throw new Error("That work order was not found.");
  const clean = code.trim().toLowerCase().replace(/[^a-z0-9-]+/g, "").slice(0, 40);
  if (!clean) throw new Error("That sign-off was not found.");
  if (orders[0].ul_program_id != null) {
    const checks = await q<{ code: string }>(
      `select code from ul_program_checks where shop_id = $1 and program_id = $2 and code = $3 and kind = 'sign'`,
      [shopId, num(orders[0].ul_program_id), clean],
    );
    if (!checks[0] && clean !== "release") throw new Error("That sign-off was not found.");
  } else if (clean !== "release") {
    throw new Error("Tie this work order to an active UL program.");
  }
  await q(
    `insert into ul_signoffs (shop_id, work_order_id, code, signed_by, note)
     values ($1, $2, $3, $4, $5)
     on conflict (work_order_id, code) do update set signed_by = excluded.signed_by, note = excluded.note, signed_at = now()`,
    [shopId, workOrderId, clean, userId, note.trim().slice(0, 200)],
  );
}

export async function setUlAuthorized(
  q: Query,
  shopId: string,
  actor: { userId: string; role: string },
  userId: string,
  authorized: boolean,
  note: string,
): Promise<void> {
  if (!canSetUlAuthorized(actor.role)) throw new Error("Only a Manufacturing Manager can set the UL authorized flag.");
  const person = userId.trim();
  if (!person) throw new Error("Pick a person.");
  try {
    const rows = await q<{ user_id: string }>(
      `select user_id from employees where shop_id = $1 and user_id = $2 and active is not false`,
      [shopId, person],
    );
    if (!rows[0]) throw new Error("That person is not in this shop.");
  } catch (err) {
    if (!missingUlSchema(err)) throw err;
  }
  const text = note.trim().slice(0, 200);
  await q(
    `insert into ul_authorizations (shop_id, user_id, authorized, note, set_by)
     values ($1, $2, $3, $4, $5)
     on conflict (shop_id, user_id) do update
       set authorized = excluded.authorized, note = excluded.note, set_by = excluded.set_by, set_at = now()`,
    [shopId, person, authorized, text, actor.userId],
  );
  await q(
    `insert into ul_authorization_events (shop_id, user_id, authorized, note, actor)
     values ($1, $2, $3, $4, $5)`,
    [shopId, person, authorized, text, actor.userId],
  );
}

async function insertRange(q: Query, shopId: string, userId: string, programId: number, range: LabelRange): Promise<number> {
  const serials = expandSerialRange(range.prefix, range.start, range.end);
  const clash = await q<{ serial: string }>(
    `select serial from ul_labels where shop_id = $1 and serial = any($2::text[]) limit 1`,
    [shopId, serials],
  );
  if (clash[0]) throw new Error(`Serial ${clash[0].serial} is already in stock.`);
  const ranges = await q<{ id: string | number }>(
    `insert into ul_label_ranges (shop_id, program_id, prefix, serial_start, serial_end, received_by)
     values ($1, $2, $3, $4, $5, $6)
     returning id`,
    [shopId, programId, range.prefix, range.start, range.end, userId],
  );
  const rangeId = num(ranges[0]?.id);
  for (const serial of serials) {
    const rows = await q<{ id: string | number }>(
      `insert into ul_labels (shop_id, range_id, program_id, serial, status)
       values ($1, $2, $3, $4, 'stock')
       returning id`,
      [shopId, rangeId, programId, serial],
    );
    await eventLabel(q, shopId, num(rows[0]?.id), serial, "receive", userId, null, "", "");
  }
  return serials.length;
}

export async function receiveLabelRanges(
  q: Query,
  shopId: string,
  userId: string,
  programId: number,
  ranges: LabelRange[],
  step: StepGate,
): Promise<{ labels: number }> {
  if (!ranges.length) throw new Error("The import has no serial ranges.");
  const programs = await q<{ id: number }>(`select id from ul_programs where shop_id = $1 and id = $2 and active`, [
    shopId,
    programId,
  ]);
  if (!programs[0]) throw new Error("That program was not found.");
  const { value } = await commitMajorStep(
    q,
    step.userId,
    "manufacture.ul-label-import",
    step.grantId,
    step.env,
    "ul-labels",
    async () => {
      let labels = 0;
      for (const range of ranges) labels += await insertRange(q, shopId, userId, programId, range);
      return { labels };
    },
  );
  return value;
}

export async function importLabelRanges(
  q: Query,
  shopId: string,
  userId: string,
  programId: number,
  text: string,
  step: StepGate,
): Promise<{ labels: number }> {
  const parsed = parseLabelImport(text);
  if (parsed.error) throw new Error(parsed.error);
  return receiveLabelRanges(q, shopId, userId, programId, parsed.ranges, step);
}

export async function issueUlLabel(
  q: Query,
  shopId: string,
  userId: string,
  labelId: number,
  workOrderId: number,
  panel: string,
): Promise<UlLabel> {
  const name = panel.trim().slice(0, 40);
  if (!name) throw new Error("Name the panel this label goes on.");
  const labels = await q<{ id: string | number; serial: string; status: string; program_id: string | number | null }>(
    `select id, serial, status, program_id from ul_labels where shop_id = $1 and id = $2`,
    [shopId, labelId],
  );
  const label = labels[0];
  if (!label) throw new Error("That label was not found.");
  if (label.status === "issued") throw new Error("That serial is already issued.");
  if (label.status === "void") throw new Error("That serial is void.");
  if (label.status !== "stock") throw new Error("That label was not found.");
  const orders = await q<{ wo_type: string; ul_program_id: string | number | null }>(
    `select wo_type, ul_program_id from work_orders where shop_id = $1 and id = $2`,
    [shopId, workOrderId],
  );
  const order = orders[0];
  if (!order || order.wo_type !== "ul") throw new Error("Labels are issued to a UL work order.");
  if (order.ul_program_id == null || label.program_id == null || num(order.ul_program_id) !== num(label.program_id)) {
    throw new Error("That label is for a different UL program.");
  }
  const taken = await q<{ id: string | number }>(
    `update ul_labels
        set status = 'issued', work_order_id = $3, panel = $4, issued_by = $5, issued_at = now(), updated_at = now()
      where shop_id = $1 and id = $2 and status = 'stock'
      returning id`,
    [shopId, labelId, workOrderId, name, userId],
  );
  if (!taken[0]) throw new Error("That serial is already issued.");
  await eventLabel(q, shopId, labelId, label.serial, "issue", userId, workOrderId, name, "");
  await noteMfg(q, {
    shopId,
    kind: "ul_label_issued",
    subjectKind: "ul_label",
    subjectId: String(labelId),
    actorId: userId,
    title: `Label issued: ${label.serial}`,
    detail: name,
    href: "/manufacture",
    dedupeKey: `ul-issued:${labelId}`,
    recipientIds: await leadRecipients(q, shopId, []),
  });
  return {
    id: labelId,
    serial: label.serial,
    status: "issued",
    programCode: "",
    workOrderId,
    panel: name,
    voidReason: "",
  };
}

async function voidBody(q: Query, shopId: string, userId: string, ids: number[], reason: string): Promise<{ voided: number }> {
  const why = reason.trim().slice(0, 200);
  if (!why) throw new Error("A void needs a reason.");
  let voided = 0;
  for (const id of ids) {
    const rows = await q<{ id: string | number; serial: string; status: string; work_order_id: string | number | null; panel: string }>(
      `select id, serial, status, work_order_id, panel from ul_labels where shop_id = $1 and id = $2`,
      [shopId, id],
    );
    const label = rows[0];
    if (!label) continue;
    if (label.status === "void") throw new Error(`Serial ${label.serial} is already void.`);
    const saved = await q<{ id: number }>(
      `update ul_labels
          set status = 'void', void_reason = $3, voided_by = $4, voided_at = now(), updated_at = now()
        where shop_id = $1 and id = $2 and status <> 'void'
        returning id`,
      [shopId, id, why, userId],
    );
    if (!saved[0]) continue;
    await eventLabel(
      q,
      shopId,
      id,
      label.serial,
      "void",
      userId,
      label.work_order_id == null ? null : num(label.work_order_id),
      label.panel,
      why,
    );
    await noteMfg(q, {
      shopId,
      kind: "ul_label_voided",
      subjectKind: "ul_label",
      subjectId: String(id),
      actorId: userId,
      title: `Label voided: ${label.serial}`,
      detail: why,
      href: "/manufacture",
      dedupeKey: `ul-void:${id}`,
      recipientIds: await leadRecipients(q, shopId, []),
    });
    voided += 1;
  }
  if (!voided) throw new Error("Pick labels to void.");
  return { voided };
}

export async function voidUlLabels(
  q: Query,
  shopId: string,
  userId: string,
  ids: number[],
  reason: string,
  step: StepGate,
): Promise<{ voided: number }> {
  const clean = [...new Set(ids.map((id) => Math.floor(id)).filter((id) => id > 0))];
  const { value } = await commitMajorStep(
    q,
    step.userId,
    "manufacture.ul-label-void",
    step.grantId,
    step.env,
    "ul-labels",
    () => voidBody(q, shopId, userId, clean, reason),
  );
  return value;
}

async function deleteBody(q: Query, shopId: string, userId: string, ids: number[]): Promise<{ deleted: number }> {
  let deleted = 0;
  for (const id of ids) {
    const rows = await q<{ id: string | number; serial: string; status: string }>(
      `select id, serial, status from ul_labels where shop_id = $1 and id = $2`,
      [shopId, id],
    );
    const label = rows[0];
    if (!label) continue;
    if (label.status === "issued") throw new Error(`Serial ${label.serial} is issued. Void it before deleting it.`);
    await eventLabel(q, shopId, id, label.serial, "delete", userId, null, "", label.status);
    const gone = await q<{ id: number }>(`delete from ul_labels where shop_id = $1 and id = $2 and status <> 'issued' returning id`, [
      shopId,
      id,
    ]);
    deleted += gone.length;
  }
  if (!deleted) throw new Error("Pick labels to delete.");
  return { deleted };
}

export async function deleteUlLabels(
  q: Query,
  shopId: string,
  userId: string,
  ids: number[],
  step: StepGate,
  bulk: boolean,
): Promise<{ deleted: number }> {
  const clean = [...new Set(ids.map((id) => Math.floor(id)).filter((id) => id > 0))];
  if (!clean.length) throw new Error("Pick labels to delete.");
  if (bulk || clean.length > 1) {
    const { value } = await commitMajorStep(
      q,
      step.userId,
      "manufacture.ul-label-delete",
      step.grantId,
      step.env,
      "ul-labels",
      () => deleteBody(q, shopId, userId, clean),
    );
    return value;
  }
  return deleteBody(q, shopId, userId, clean);
}
