/**
 * Drawing markup foundation: change requests over a drawing revision.
 * The switch is per shop (drawing_vault_settings.markup_enabled) and is off until a CAD Manager turns it on.
 * Off, a closed module, and no Engineering access all answer with the unknown-path 404.
 * Marks and the apply engine are later changes. Nothing here reads or writes a drawing file.
 *
 * A refusal is a returned value, not a thrown error. The caller commits the transaction,
 * so the markup.denied audit row is kept. A thrown error would roll that row back.
 */
import type { Sql } from "../db.ts";
import { assertEngineeringOpen, ENGINEERING_NOT_FOUND, type EngineeringNotFound } from "./gate.ts";
import { canChangeDrawings, canViewDrawings } from "./roles.ts";
import type { VaultActor } from "./store.ts";
import {
  applyClassFor,
  checkMarkInput,
  MAX_MARKS,
  type ApplyClass,
  type MarkInput,
  type MarkState,
  type MarkView,
} from "./markup-shapes.ts";

export const MARKUP_KINDS = ["change_text", "delete", "move", "note", "cloud", "freehand"] as const;
export type MarkupKind = (typeof MARKUP_KINDS)[number];

export const MARKUP_STATUSES = [
  "draft",
  "submitted",
  "in_review",
  "changes_requested",
  "approved",
  "rejected",
  "applied",
  "withdrawn",
  "conflict",
] as const;
export type MarkupStatus = (typeof MARKUP_STATUSES)[number];

/** A request the author can still take back. */
export const WITHDRAWABLE: readonly MarkupStatus[] = ["draft", "submitted", "changes_requested"];

export const MARKUP_TITLE_MAX = 200;
export const MARKUP_MAX_MARKS = 500;

/** Every audit action this feature writes to drawing_events. */
export const MARKUP_AUDIT = {
  created: "markup.created",
  submitted: "markup.submitted",
  withdrawn: "markup.withdrawn",
  denied: "markup.denied",
} as const;

const MISSING = "That drawing was not found.";
const REQUEST_MISSING = "That change request was not found.";
const ONLY_AUTHOR = "Only the person who made a change request can withdraw it.";

export type MarkupDenied = { ok: false; denied: true; message: string };
export type MarkupRequestRow = {
  id: string;
  drawingId: string;
  baseRevisionId: string;
  title: string;
  status: MarkupStatus;
  createdBy: string;
  createdAt: string;
  mine: boolean;
};

/** Anyone who can view drawings may mark up. A mark is only a request. */
export function canMarkupDrawings(actor: VaultActor): boolean {
  return canViewDrawings(actor);
}

/** Engineering edit and up reviews and applies. The author never does so on their own request. */
export function canReviewMarkup(actor: VaultActor): boolean {
  return canChangeDrawings(actor);
}

async function audit(
  sql: Sql,
  actor: VaultActor,
  drawingId: string | number | null,
  action: string,
  detail: string,
) {
  await sql.query(
    `insert into drawing_events (shop_id, drawing_id, revision_id, action, actor, detail)
     values ($1, $2, null, $3, $4, $5)`,
    [actor.shopId, drawingId, action, actor.userId, detail.slice(0, 500)],
  );
}

async function denied(
  sql: Sql,
  actor: VaultActor,
  drawingId: string | number | null,
  detail: string,
  message: string,
): Promise<MarkupDenied> {
  await audit(sql, actor, drawingId, MARKUP_AUDIT.denied, detail);
  return { ok: false, denied: true, message };
}

/** The shop switch. A shop with no settings row is off. */
export async function markupEnabled(sql: Sql, shopId: string): Promise<boolean> {
  const rows = await sql.query<{ markup_enabled: boolean }>(
    `select markup_enabled from drawing_vault_settings where shop_id = $1`,
    [shopId],
  );
  return rows[0]?.markup_enabled === true;
}

/** Module closed or switch off: the unknown-path answer. Null means go on. */
async function gate(sql: Sql, actor: VaultActor): Promise<EngineeringNotFound | null> {
  const open = await assertEngineeringOpen(sql);
  if (!("open" in open)) return open;
  if (!(await markupEnabled(sql, actor.shopId))) return ENGINEERING_NOT_FOUND;
  return null;
}

export function cleanTitle(raw: unknown): string {
  // eslint-disable-next-line no-control-regex
  return String(raw ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, MARKUP_TITLE_MAX);
}

/** Start a draft request against the newest live revision of a drawing. */
export async function createMarkupRequest(
  sql: Sql,
  actor: VaultActor,
  input: { drawingId: string | number; title?: string },
): Promise<EngineeringNotFound | MarkupDenied | { ok: true; requestId: string; status: "draft" }> {
  const closed = await gate(sql, actor);
  if (closed) return closed;
  if (!canMarkupDrawings(actor)) {
    return denied(sql, actor, null, `create drawing ${String(input.drawingId).slice(0, 20)}: no access`, MISSING);
  }
  const head = await sql.query<{ id: string | number; sha256: string | null }>(
    `select r.id, r.sha256
       from drawing_revisions r
       join drawings d on d.id = r.drawing_id and d.shop_id = r.shop_id
      where d.id = $1 and d.shop_id = $2 and d.deleted_at is null and r.deleted_at is null
      order by r.created_at desc, r.id desc
      limit 1`,
    [input.drawingId, actor.shopId],
  );
  if (!head[0]) {
    return denied(sql, actor, null, `create drawing ${String(input.drawingId).slice(0, 20)}: not found in this shop`, MISSING);
  }
  const rows = await sql.query<{ id: string | number }>(
    `insert into drawing_markup_requests (shop_id, drawing_id, base_revision_id, base_sha256, title, created_by)
     values ($1, $2, $3, $4, $5, $6)
     returning id`,
    [actor.shopId, input.drawingId, head[0].id, head[0].sha256, cleanTitle(input.title), actor.userId],
  );
  const requestId = String(rows[0]!.id);
  await audit(sql, actor, input.drawingId, MARKUP_AUDIT.created, `request ${requestId} on revision ${head[0].id}`);
  return { ok: true, requestId, status: "draft" };
}

/** Requests on one drawing. A draft is private to its author. */
export async function listMarkupRequests(
  sql: Sql,
  actor: VaultActor,
  drawingId: string | number,
): Promise<EngineeringNotFound | MarkupDenied | { ok: true; requests: MarkupRequestRow[] }> {
  const closed = await gate(sql, actor);
  if (closed) return closed;
  if (!canMarkupDrawings(actor)) return denied(sql, actor, null, "list: no access", MISSING);
  const rows = await sql.query<{
    id: string | number;
    drawing_id: string | number;
    base_revision_id: string | number;
    title: string;
    status: MarkupStatus;
    created_by: string;
    created_at: string | Date;
  }>(
    `select id, drawing_id, base_revision_id, title, status, created_by, created_at
       from drawing_markup_requests
      where shop_id = $1 and drawing_id = $2
        and (status <> 'draft' or created_by = $3)
      order by created_at desc, id desc`,
    [actor.shopId, drawingId, actor.userId],
  );
  return {
    ok: true,
    requests: rows.map((row) => ({
      id: String(row.id),
      drawingId: String(row.drawing_id),
      baseRevisionId: String(row.base_revision_id),
      title: row.title,
      status: row.status,
      createdBy: row.created_by,
      createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
      mine: row.created_by === actor.userId,
    })),
  };
}

/** The author takes a request back before anyone decides it. Nothing is deleted. */
export async function withdrawMarkupRequest(
  sql: Sql,
  actor: VaultActor,
  requestId: string | number,
): Promise<EngineeringNotFound | MarkupDenied | { ok: true; requestId: string; status: "withdrawn" }> {
  const closed = await gate(sql, actor);
  if (closed) return closed;
  if (!canMarkupDrawings(actor)) return denied(sql, actor, null, `withdraw ${String(requestId).slice(0, 20)}: no access`, REQUEST_MISSING);
  const found = await sql.query<{ id: string | number; drawing_id: string | number; status: MarkupStatus; created_by: string }>(
    `select id, drawing_id, status, created_by from drawing_markup_requests where id = $1 and shop_id = $2`,
    [requestId, actor.shopId],
  );
  const row = found[0];
  // Another person's draft is invisible, so it answers like a request that does not exist.
  if (!row || (row.status === "draft" && row.created_by !== actor.userId)) {
    return denied(sql, actor, row?.drawing_id ?? null, `withdraw ${String(requestId).slice(0, 20)}: not found`, REQUEST_MISSING);
  }
  if (row.created_by !== actor.userId) {
    return denied(sql, actor, row.drawing_id, `withdraw ${row.id}: not the author`, ONLY_AUTHOR);
  }
  if (!WITHDRAWABLE.includes(row.status)) {
    return { ok: false, denied: true, message: `That request is ${row.status}; it can't be withdrawn.` };
  }
  await sql.query(
    `update drawing_markup_requests set status = 'withdrawn', updated_at = now() where id = $1 and shop_id = $2`,
    [row.id, actor.shopId],
  );
  await audit(sql, actor, row.drawing_id, MARKUP_AUDIT.withdrawn, `request ${row.id}`);
  return { ok: true, requestId: String(row.id), status: "withdrawn" };
}

// ---- the screen's calls: open a draft, add and edit marks, submit ----

export type MarkupRequestView = { id: string; drawingId: string; baseRevisionId: string; title: string; status: MarkupStatus };
export type MarkupOpened = { ok: true; request: MarkupRequestView; marks: MarkView[] };
export type MarkupFail = MarkupDenied | EngineeringNotFound;

type MarkRow = {
  id: string | number;
  seq: number;
  kind: MarkView["kind"];
  handle: string | null;
  entity_type: string | null;
  entity_layer: string | null;
  fingerprint: string | null;
  geometry: unknown;
  payload: unknown;
  apply_class: ApplyClass;
  state: MarkState;
  review_note: string;
};

const MARK_COLUMNS = `id, seq, kind, handle, entity_type, entity_layer, fingerprint, geometry, payload, apply_class, state, review_note`;

function json<T>(raw: unknown): T {
  if (typeof raw === "string") {
    try {
      return JSON.parse(raw) as T;
    } catch {
      return {} as T;
    }
  }
  return (raw ?? {}) as T;
}

export function markView(row: MarkRow): MarkView {
  return {
    id: String(row.id),
    seq: row.seq,
    kind: row.kind,
    handle: row.handle,
    entityType: row.entity_type,
    entityLayer: row.entity_layer,
    fingerprint: row.fingerprint,
    geometry: json(row.geometry),
    payload: json(row.payload),
    applyClass: row.apply_class,
    state: row.state,
    reviewNote: row.review_note,
  };
}

/** Whether the screen shows the Markup button: module open, switch on, and the person can view drawings. */
export async function markupStatus(sql: Sql, actor: VaultActor): Promise<{ enabled: boolean }> {
  const open = await assertEngineeringOpen(sql);
  if (!("open" in open)) return { enabled: false };
  if (!canMarkupDrawings(actor)) return { enabled: false };
  return { enabled: await markupEnabled(sql, actor.shopId) };
}

/** The request this person may change: their own, still a draft. Anything else answers as not found. */
async function ownDraft(sql: Sql, actor: VaultActor, requestId: string | number, what: string) {
  const rows = await sql.query<{ id: string | number; drawing_id: string | number; status: MarkupStatus; created_by: string }>(
    `select id, drawing_id, status, created_by from drawing_markup_requests where id = $1 and shop_id = $2`,
    [requestId, actor.shopId],
  );
  const row = rows[0];
  if (!row || row.created_by !== actor.userId) {
    return { fail: await denied(sql, actor, row?.drawing_id ?? null, `${what} ${String(requestId).slice(0, 20)}: not found`, REQUEST_MISSING) };
  }
  if (row.status !== "draft") {
    return { fail: { ok: false, denied: true, message: `That request is ${row.status}; its marks can't be changed.` } as MarkupDenied };
  }
  return { row };
}

async function marksOf(sql: Sql, actor: VaultActor, requestId: string | number): Promise<MarkView[]> {
  const rows = await sql.query<MarkRow>(
    `select ${MARK_COLUMNS} from drawing_markup_marks where request_id = $1 and shop_id = $2 order by seq`,
    [requestId, actor.shopId],
  );
  return rows.map(markView);
}

/**
 * The person's draft on the newest revision of a drawing, with its marks. One is made when none exists.
 * Marking is only offered on the newest revision, because the marks are checked against that file.
 */
export async function openMarkupDraft(
  sql: Sql,
  actor: VaultActor,
  input: { drawingId: string | number; revisionId: string | number },
): Promise<MarkupOpened | MarkupFail> {
  const closed = await gate(sql, actor);
  if (closed) return closed;
  if (!canMarkupDrawings(actor)) return denied(sql, actor, null, "open: no access", MISSING);
  const head = await sql.query<{ id: string | number }>(
    `select r.id from drawing_revisions r
       join drawings d on d.id = r.drawing_id and d.shop_id = r.shop_id
      where d.id = $1 and d.shop_id = $2 and d.deleted_at is null and r.deleted_at is null
      order by r.created_at desc, r.id desc limit 1`,
    [input.drawingId, actor.shopId],
  );
  if (!head[0]) return denied(sql, actor, null, `open drawing ${String(input.drawingId).slice(0, 20)}: not found in this shop`, MISSING);
  if (String(head[0].id) !== String(input.revisionId)) {
    return { ok: false, denied: true, message: "Marking works on the newest revision. Open that revision to mark it up." };
  }
  const found = await sql.query<{ id: string | number; drawing_id: string | number; base_revision_id: string | number; title: string; status: MarkupStatus }>(
    `select id, drawing_id, base_revision_id, title, status from drawing_markup_requests
      where shop_id = $1 and drawing_id = $2 and created_by = $3 and status = 'draft' and base_revision_id = $4
      order by id desc limit 1`,
    [actor.shopId, input.drawingId, actor.userId, head[0].id],
  );
  let row = found[0];
  if (!row) {
    const made = await createMarkupRequest(sql, actor, { drawingId: input.drawingId });
    if (!("ok" in made) || !made.ok) return made as MarkupFail;
    row = {
      id: made.requestId,
      drawing_id: input.drawingId,
      base_revision_id: head[0].id,
      title: "",
      status: "draft",
    };
  }
  return {
    ok: true,
    request: { id: String(row.id), drawingId: String(row.drawing_id), baseRevisionId: String(row.base_revision_id), title: row.title, status: row.status },
    marks: await marksOf(sql, actor, row.id),
  };
}

/** Add a mark to the person's own draft. The apply class is worked out here, not taken from the screen. */
export async function addMark(
  sql: Sql,
  actor: VaultActor,
  requestId: string | number,
  raw: unknown,
): Promise<{ ok: true; mark: MarkView } | MarkupFail> {
  const closed = await gate(sql, actor);
  if (closed) return closed;
  if (!canMarkupDrawings(actor)) return denied(sql, actor, null, `add mark ${String(requestId).slice(0, 20)}: no access`, REQUEST_MISSING);
  const own = await ownDraft(sql, actor, requestId, "add mark");
  if (own.fail) return own.fail;
  const checked = checkMarkInput(raw);
  if (!checked.ok) return { ok: false, denied: true, message: checked.message };
  const count = await sql.query<{ n: number; top: number | null }>(
    `select count(*)::int as n, max(seq) as top from drawing_markup_marks where request_id = $1 and shop_id = $2`,
    [requestId, actor.shopId],
  );
  if ((count[0]?.n ?? 0) >= MAX_MARKS) return { ok: false, denied: true, message: `A request holds up to ${MAX_MARKS} marks.` };
  const m = checked.value;
  const rows = await sql.query<MarkRow>(
    `insert into drawing_markup_marks
       (shop_id, request_id, seq, kind, handle, entity_type, entity_layer, fingerprint, geometry, payload, apply_class, created_by)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10::jsonb, $11, $12)
     returning ${MARK_COLUMNS}`,
    [
      actor.shopId,
      requestId,
      (count[0]?.top ?? 0) + 1,
      m.kind,
      m.handle,
      m.entityType,
      m.entityLayer,
      m.fingerprint,
      JSON.stringify(m.geometry),
      JSON.stringify(m.payload),
      applyClassFor(m.kind, m.entityType, m.payload),
      actor.userId,
    ],
  );
  await sql.query(`update drawing_markup_requests set updated_at = now() where id = $1 and shop_id = $2`, [requestId, actor.shopId]);
  return { ok: true, mark: markView(rows[0]!) };
}

/** Change the text, note, or tag of a mark in the person's own draft. The target does not change. */
export async function updateMark(
  sql: Sql,
  actor: VaultActor,
  requestId: string | number,
  markId: string | number,
  raw: unknown,
): Promise<{ ok: true; mark: MarkView } | MarkupFail> {
  const closed = await gate(sql, actor);
  if (closed) return closed;
  if (!canMarkupDrawings(actor)) return denied(sql, actor, null, `edit mark ${String(markId).slice(0, 20)}: no access`, REQUEST_MISSING);
  const own = await ownDraft(sql, actor, requestId, "edit mark");
  if (own.fail) return own.fail;
  const found = await sql.query<MarkRow>(
    `select ${MARK_COLUMNS} from drawing_markup_marks where id = $1 and request_id = $2 and shop_id = $3`,
    [markId, requestId, actor.shopId],
  );
  if (!found[0]) return denied(sql, actor, own.row.drawing_id, `edit mark ${String(markId).slice(0, 20)}: not found`, "That mark was not found.");
  const before = markView(found[0]);
  const merged: MarkInput = {
    kind: before.kind,
    handle: before.handle,
    entityType: before.entityType,
    entityLayer: before.entityLayer,
    fingerprint: before.fingerprint,
    geometry: before.geometry,
    payload: { ...before.payload, ...(((raw ?? {}) as { payload?: object }).payload ?? {}) },
  };
  const checked = checkMarkInput(merged);
  if (!checked.ok) return { ok: false, denied: true, message: checked.message };
  const m = checked.value;
  const rows = await sql.query<MarkRow>(
    `update drawing_markup_marks set payload = $4::jsonb, apply_class = $5, updated_at = now()
      where id = $1 and request_id = $2 and shop_id = $3
      returning ${MARK_COLUMNS}`,
    [markId, requestId, actor.shopId, JSON.stringify(m.payload), applyClassFor(m.kind, m.entityType, m.payload)],
  );
  return { ok: true, mark: markView(rows[0]!) };
}

/** Take a mark off the person's own draft. A draft mark is not drawing data, so nothing else is touched. */
export async function removeMark(
  sql: Sql,
  actor: VaultActor,
  requestId: string | number,
  markId: string | number,
): Promise<{ ok: true; markId: string } | MarkupFail> {
  const closed = await gate(sql, actor);
  if (closed) return closed;
  if (!canMarkupDrawings(actor)) return denied(sql, actor, null, `remove mark ${String(markId).slice(0, 20)}: no access`, REQUEST_MISSING);
  const own = await ownDraft(sql, actor, requestId, "remove mark");
  if (own.fail) return own.fail;
  const gone = await sql.query<{ id: string | number }>(
    `delete from drawing_markup_marks where id = $1 and request_id = $2 and shop_id = $3 returning id`,
    [markId, requestId, actor.shopId],
  );
  if (!gone[0]) return denied(sql, actor, own.row.drawing_id, `remove mark ${String(markId).slice(0, 20)}: not found`, "That mark was not found.");
  return { ok: true, markId: String(gone[0].id) };
}

/** Send the draft to the CAD group. The marks lock. Reviewing and applying are later changes. */
export async function submitMarkupRequest(
  sql: Sql,
  actor: VaultActor,
  requestId: string | number,
  title: string,
): Promise<{ ok: true; requestId: string; status: "submitted"; marks: number } | MarkupFail> {
  const closed = await gate(sql, actor);
  if (closed) return closed;
  if (!canMarkupDrawings(actor)) return denied(sql, actor, null, `submit ${String(requestId).slice(0, 20)}: no access`, REQUEST_MISSING);
  const own = await ownDraft(sql, actor, requestId, "submit");
  if (own.fail) return own.fail;
  const count = await sql.query<{ n: number }>(
    `select count(*)::int as n from drawing_markup_marks where request_id = $1 and shop_id = $2`,
    [requestId, actor.shopId],
  );
  const n = count[0]?.n ?? 0;
  if (n < 1) return { ok: false, denied: true, message: "Add at least one mark before you submit." };
  await sql.query(
    `update drawing_markup_requests
        set status = 'submitted', title = $3, submitted_at = now(), updated_at = now()
      where id = $1 and shop_id = $2`,
    [requestId, actor.shopId, cleanTitle(title)],
  );
  await audit(sql, actor, own.row.drawing_id, MARKUP_AUDIT.submitted, `request ${requestId}, ${n} mark${n === 1 ? "" : "s"}`);
  return { ok: true, requestId: String(requestId), status: "submitted", marks: n };
}
