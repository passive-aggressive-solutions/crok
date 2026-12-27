/**
 * Drawing workflow, vault settings, and the step-up actions around them.
 * A closed module returns the unknown-path 404 before any change.
 */
import type { Sql } from "../db.ts";
import { isDenialAction, noteDenial } from "./denial-audit.ts";
import { requireMajorStepUp, type MajorAction } from "../auth/mfa-methods-core.ts";
import { assertEngineeringOpen, DrawingForbidden, ENGINEERING_NOT_FOUND, type EngineeringNotFound } from "./gate.ts";
import { canChangeDrawings, canEditVaultSettings, canIssueDrawings, canViewDrawings } from "./roles.ts";
import { drawingStatusFromRevisions } from "./structure.ts";
import { normalizeBlockedExtensions, vaultBlockedExtensions } from "./file-type.ts";
import { vaultShopScope } from "./step-scope.ts";
import {
  CHECKOUT_DEFAULT_SECONDS,
  DRAWING_MAX_BYTES_CAP,
  DRAWING_MAX_BYTES_DEFAULT,
  checkoutExpiryAllowed,
  drawingMaxBytes,
  type RetentionMode,
} from "./settings.ts";
import type { VaultActor } from "./store.ts";

const DENIED = "You cannot do that to a drawing.";
const OWN = "You cannot approve or issue your own revision.";
const HELD = "A legal hold blocks this purge. Nothing was deleted.";
const MISSING = "That drawing was not found.";

type Env = Record<string, string | undefined>;

async function opened(sql: Sql): Promise<EngineeringNotFound | null> {
  const gate = await assertEngineeringOpen(sql);
  if (!("open" in gate)) return gate;
  return null;
}

function qOf(sql: Sql) {
  return <T>(text: string, params?: unknown[]) => sql.query<T>(text, params);
}

async function stepUp(sql: Sql, actor: VaultActor, action: MajorAction, grantId: string, env: Env, scope: string) {
  await requireMajorStepUp(qOf(sql), actor.userId, action, grantId, env, scope);
}

async function record(
  sql: Sql,
  shopId: string,
  drawingId: string | number | null,
  revisionId: string | number | null,
  action: string,
  actor: string,
  detail: string,
) {
  await sql.query(
    `insert into drawing_events (shop_id, drawing_id, revision_id, action, actor, detail)
     values ($1, $2, $3, $4, $5, $6)`,
    [shopId, drawingId, revisionId, action, actor, detail.slice(0, 500)],
  );
  if (isDenialAction(action)) noteDenial(sql, { shopId, drawingId, revisionId, action, actor, detail });
}

async function syncStatus(sql: Sql, shopId: string, drawingId: string | number) {
  const rows = await sql.query<{ revision_status: string }>(
    `select revision_status from drawing_revisions
      where drawing_id = $1 and shop_id = $2 and deleted_at is null`,
    [drawingId, shopId],
  );
  const status = drawingStatusFromRevisions(rows.map((row) => row.revision_status));
  await sql.query(`update drawings set status = $3, updated_at = now() where id = $1 and shop_id = $2`, [
    drawingId,
    shopId,
    status,
  ]);
}

type Rev = { id: string | number; created_by: string; revision_status: string };

async function liveRevision(sql: Sql, actor: VaultActor, revisionId: string | number): Promise<Rev | null> {
  const rows = await sql.query<Rev>(
    `select r.id, r.created_by, r.revision_status
       from drawing_revisions r
       join drawings d on d.id = r.drawing_id and d.shop_id = r.shop_id
      where r.id = $1 and r.shop_id = $2 and r.deleted_at is null and d.deleted_at is null`,
    [revisionId, actor.shopId],
  );
  return rows[0] ?? null;
}

export async function submitDrawingReview(
  sql: Sql,
  actor: VaultActor,
  revisionId: string | number,
): Promise<EngineeringNotFound | { revisionId: string; status: "review" }> {
  const closed = await opened(sql);
  if (closed) return closed;
  if (!canChangeDrawings(actor)) return ENGINEERING_NOT_FOUND;
  const rev = await liveRevision(sql, actor, revisionId);
  if (!rev) throw new Error(MISSING);
  if (rev.revision_status !== "draft") throw new Error(`That drawing is ${rev.revision_status}; it can't be submitted.`);
  const drawing = await sql.query<{ drawing_id: string | number }>(
    `update drawing_revisions set revision_status = 'review' where id = $1 and shop_id = $2 returning drawing_id`,
    [revisionId, actor.shopId],
  );
  await syncStatus(sql, actor.shopId, drawing[0]!.drawing_id);
  await record(sql, actor.shopId, drawing[0]!.drawing_id, revisionId, "submitted", actor.userId, "");
  return { revisionId: String(revisionId), status: "review" };
}

export async function approveDrawing(
  sql: Sql,
  actor: VaultActor,
  revisionId: string | number,
): Promise<EngineeringNotFound | { revisionId: string; status: "approved" }> {
  const closed = await opened(sql);
  if (closed) return closed;
  if (!canIssueDrawings(actor)) throw new Error(DENIED);
  const rev = await liveRevision(sql, actor, revisionId);
  if (!rev) throw new Error(MISSING);
  if (rev.revision_status !== "review") throw new Error(`That drawing is ${rev.revision_status}; it can't be approved.`);
  if (rev.created_by === actor.userId) throw new Error(OWN);
  const drawing = await sql.query<{ drawing_id: string | number }>(
    `update drawing_revisions set revision_status = 'approved' where id = $1 and shop_id = $2 returning drawing_id`,
    [revisionId, actor.shopId],
  );
  await syncStatus(sql, actor.shopId, drawing[0]!.drawing_id);
  await record(sql, actor.shopId, drawing[0]!.drawing_id, revisionId, "approved", actor.userId, "");
  return { revisionId: String(revisionId), status: "approved" };
}

export async function issueDrawing(
  sql: Sql,
  actor: VaultActor,
  revisionId: string | number,
): Promise<EngineeringNotFound | { revisionId: string; status: "issued" }> {
  const closed = await opened(sql);
  if (closed) return closed;
  if (!canIssueDrawings(actor)) throw new Error(DENIED);
  const rev = await liveRevision(sql, actor, revisionId);
  if (!rev) throw new Error(MISSING);
  if (rev.revision_status !== "approved") throw new Error(`That drawing is ${rev.revision_status}; it can't be issued.`);
  if (rev.created_by === actor.userId) throw new Error(OWN);
  const drawing = await sql.query<{ drawing_id: string | number }>(
    `select drawing_id from drawing_revisions where id = $1 and shop_id = $2`,
    [revisionId, actor.shopId],
  );
  const drawingId = drawing[0]!.drawing_id;
  await sql.query(
    `update drawing_revisions
        set revision_status = 'superseded'
      where drawing_id = $1 and shop_id = $2 and id <> $3 and revision_status = 'issued' and deleted_at is null`,
    [drawingId, actor.shopId, revisionId],
  );
  await sql.query(
    `update drawing_revisions set revision_status = 'issued' where id = $1 and shop_id = $2`,
    [revisionId, actor.shopId],
  );
  await syncStatus(sql, actor.shopId, drawingId);
  await record(sql, actor.shopId, drawingId, revisionId, "issued", actor.userId, "");
  return { revisionId: String(revisionId), status: "issued" };
}

export async function forceUnlockDrawing(
  sql: Sql,
  actor: VaultActor,
  drawingId: string | number,
  grantId: string,
  env: Env,
): Promise<EngineeringNotFound | { drawingId: string }> {
  const closed = await opened(sql);
  if (closed) return closed;
  if (!canViewDrawings(actor) && !canIssueDrawings(actor)) return ENGINEERING_NOT_FOUND;
  if (!canIssueDrawings(actor)) throw new DrawingForbidden();
  await stepUp(sql, actor, "drawing.force-unlock", grantId, env, String(drawingId));
  const rows = await sql.query<{ id: string | number }>(
    `update drawings
        set checked_out_by = null, checked_out_at = null, checkout_expires_at = null, updated_at = now()
      where id = $1 and shop_id = $2 and deleted_at is null
      returning id`,
    [drawingId, actor.shopId],
  );
  if (!rows[0]) throw new Error(MISSING);
  await record(sql, actor.shopId, drawingId, null, "drawing.force-unlock", actor.userId, "");
  return { drawingId: String(rows[0].id) };
}

export async function softDeleteDrawing(
  sql: Sql,
  actor: VaultActor,
  input: { drawingId?: string | number | null; revisionId?: string | number | null },
  grantId: string,
  env: Env,
): Promise<EngineeringNotFound | { ok: true }> {
  const closed = await opened(sql);
  if (closed) return closed;
  const settings = canEditVaultSettings(actor);
  if (!canViewDrawings(actor) && !settings) return ENGINEERING_NOT_FOUND;
  if (!canChangeDrawings(actor) && !settings) throw new DrawingForbidden();
  const scope = String(input.revisionId ?? input.drawingId ?? "");
  await stepUp(sql, actor, "drawing.delete", grantId, env, scope);
  if (input.revisionId != null) {
    const rows = await sql.query<{ drawing_id: string | number }>(
      `update drawing_revisions
          set deleted_at = now(), deleted_by = $3
        where id = $1 and shop_id = $2 and deleted_at is null
        returning drawing_id`,
      [input.revisionId, actor.shopId, actor.userId],
    );
    if (!rows[0]) throw new Error(MISSING);
    await record(sql, actor.shopId, rows[0].drawing_id, input.revisionId, "deleted", actor.userId, "revision");
    return { ok: true };
  }
  const rows = await sql.query<{ id: string | number }>(
    `update drawings set deleted_at = now(), deleted_by = $3, updated_at = now()
      where id = $1 and shop_id = $2 and deleted_at is null
      returning id`,
    [input.drawingId, actor.shopId, actor.userId],
  );
  if (!rows[0]) throw new Error(MISSING);
  await record(sql, actor.shopId, rows[0].id, null, "deleted", actor.userId, "drawing");
  return { ok: true };
}

export async function restoreDrawing(
  sql: Sql,
  actor: VaultActor,
  input: { drawingId?: string | number | null; revisionId?: string | number | null },
  grantId: string,
  env: Env,
): Promise<EngineeringNotFound | { ok: true }> {
  const closed = await opened(sql);
  if (closed) return closed;
  if (!canViewDrawings(actor) && !canEditVaultSettings(actor)) return ENGINEERING_NOT_FOUND;
  if (!canEditVaultSettings(actor)) throw new DrawingForbidden();
  const scope = String(input.revisionId ?? input.drawingId ?? "");
  await stepUp(sql, actor, "drawing.restore", grantId, env, scope);
  if (input.revisionId != null) {
    const rows = await sql.query<{ drawing_id: string | number }>(
      `update drawing_revisions set deleted_at = null, deleted_by = null
        where id = $1 and shop_id = $2 and deleted_at is not null
        returning drawing_id`,
      [input.revisionId, actor.shopId],
    );
    if (!rows[0]) throw new Error(MISSING);
    await record(sql, actor.shopId, rows[0].drawing_id, input.revisionId, "restored", actor.userId, "revision");
    return { ok: true };
  }
  const rows = await sql.query<{ id: string | number }>(
    `update drawings set deleted_at = null, deleted_by = null, updated_at = now()
      where id = $1 and shop_id = $2 and deleted_at is not null
      returning id`,
    [input.drawingId, actor.shopId],
  );
  if (!rows[0]) throw new Error(MISSING);
  await record(sql, actor.shopId, rows[0].id, null, "restored", actor.userId, "drawing");
  return { ok: true };
}

/** The import action key only. No file is read. */
export async function importDrawingsStub(
  sql: Sql,
  actor: VaultActor,
  grantId: string,
  env: Env,
): Promise<EngineeringNotFound | { imported: 0 }> {
  const closed = await opened(sql);
  if (closed) return closed;
  if (!canEditVaultSettings(actor)) throw new Error(DENIED);
  await stepUp(sql, actor, "drawing.import", grantId, env, actor.shopId);
  await record(sql, actor.shopId, null, null, "import_stub", actor.userId, "");
  return { imported: 0 };
}

export type VaultSettingsView = {
  checkoutExpirySeconds: number | null;
  maxBytes: number;
  retentionMode: RetentionMode;
  draftPruneDays: number;
  keepLastN: number;
  yearsAfterClose: number;
  /** Extensions CROK Vault refuses. Defaults to executables and scripts. */
  blockedExtensions: string[];
  /** Drawing markup switch. Off until a CAD Manager turns it on. */
  markupEnabled: boolean;
};

export async function readVaultSettings(sql: Sql, actor: VaultActor): Promise<EngineeringNotFound | VaultSettingsView> {
  const closed = await opened(sql);
  if (closed) return closed;
  if (!canChangeDrawings(actor) && !canEditVaultSettings(actor) && !canIssueDrawings(actor)) {
    const level = actor.access?.engineering;
    if (level !== "view" && level !== "edit" && level !== "admin" && !actor.isOwner) return ENGINEERING_NOT_FOUND;
  }
  const rows = await sql.query<{
    checkout_expiry_seconds: number | null;
    max_bytes: number | string | null;
    retention_mode: RetentionMode;
    draft_prune_days: number;
    keep_last_n: number;
    years_after_close: number;
    blocked_extensions: string[] | null;
    markup_enabled: boolean | null;
  }>(
    `select checkout_expiry_seconds, max_bytes, retention_mode, draft_prune_days, keep_last_n, years_after_close,
            blocked_extensions, markup_enabled
       from drawing_vault_settings where shop_id = $1`,
    [actor.shopId],
  );
  const row = rows[0];
  if (!row) {
    return {
      checkoutExpirySeconds: CHECKOUT_DEFAULT_SECONDS,
      maxBytes: DRAWING_MAX_BYTES_DEFAULT,
      retentionMode: "keep_all",
      draftPruneDays: 90,
      keepLastN: 3,
      yearsAfterClose: 7,
      blockedExtensions: vaultBlockedExtensions(null),
      markupEnabled: false,
    };
  }
  return {
    checkoutExpirySeconds: row.checkout_expiry_seconds,
    maxBytes: drawingMaxBytes(row.max_bytes == null ? null : Number(row.max_bytes)),
    retentionMode: row.retention_mode,
    draftPruneDays: row.draft_prune_days,
    keepLastN: row.keep_last_n,
    yearsAfterClose: row.years_after_close,
    blockedExtensions: vaultBlockedExtensions(row.blocked_extensions),
    markupEnabled: row.markup_enabled === true,
  };
}

export async function saveVaultSettings(
  sql: Sql,
  actor: VaultActor,
  input: VaultSettingsView,
  grantId: string,
  env: Env,
): Promise<EngineeringNotFound | { ok: true }> {
  const closed = await opened(sql);
  if (closed) return closed;
  if (!canEditVaultSettings(actor)) {
    await record(sql, actor.shopId, null, null, "denied", actor.userId, "settings");
    throw new Error(DENIED);
  }
  if (!checkoutExpiryAllowed(input.checkoutExpirySeconds)) throw new Error("Checkout expiry is Off or from 1 hour to 90 days.");
  if (!Number.isInteger(input.maxBytes) || input.maxBytes < 1 || input.maxBytes > DRAWING_MAX_BYTES_CAP) {
    throw new Error("Max file size is from 1 byte to 2 GB.");
  }
  const blocked = normalizeBlockedExtensions(input.blockedExtensions);
  await stepUp(sql, actor, "drawing.settings", grantId, env, vaultShopScope(actor.shopId));
  await sql.query(
    `insert into drawing_vault_settings (
       shop_id, checkout_expiry_seconds, max_bytes, retention_mode, draft_prune_days, keep_last_n, years_after_close,
       blocked_extensions, markup_enabled, updated_at
     ) values ($1, $2, $3, $4, $5, $6, $7, $8::text[], $9, now())
     on conflict (shop_id) do update set
       checkout_expiry_seconds = excluded.checkout_expiry_seconds,
       max_bytes = excluded.max_bytes,
       retention_mode = excluded.retention_mode,
       draft_prune_days = excluded.draft_prune_days,
       keep_last_n = excluded.keep_last_n,
       years_after_close = excluded.years_after_close,
       blocked_extensions = excluded.blocked_extensions,
       markup_enabled = excluded.markup_enabled,
       updated_at = now()`,
    [
      actor.shopId,
      input.checkoutExpirySeconds,
      input.maxBytes,
      input.retentionMode,
      input.draftPruneDays,
      input.keepLastN,
      input.yearsAfterClose,
      blocked,
      input.markupEnabled === true,
    ],
  );
  await record(
    sql,
    actor.shopId,
    null,
    null,
    "settings",
    actor.userId,
    `${input.retentionMode} max ${input.maxBytes} blocked ${blocked.join(",") || "none"} markup ${input.markupEnabled === true ? "on" : "off"}`,
  );
  return { ok: true };
}

export async function setVaultHold(
  sql: Sql,
  actor: VaultActor,
  input: { drawingId?: number | null; fieldJobId?: number | null; on: boolean },
  grantId: string,
  env: Env,
): Promise<EngineeringNotFound | { ok: true }> {
  const closed = await opened(sql);
  if (closed) return closed;
  if (!canEditVaultSettings(actor)) {
    await record(sql, actor.shopId, null, null, "denied", actor.userId, "hold");
    throw new Error(DENIED);
  }
  if ((input.drawingId == null) === (input.fieldJobId == null)) throw new Error(MISSING);
  await stepUp(sql, actor, "drawing.settings", grantId, env, vaultShopScope(actor.shopId));
  if (input.drawingId != null) {
    const rows = await sql.query<{ id: number }>(
      `update drawings set legal_hold = $3, updated_at = now() where id = $1 and shop_id = $2 returning id`,
      [input.drawingId, actor.shopId, input.on],
    );
    if (!rows[0]) throw new Error(MISSING);
    await record(sql, actor.shopId, input.drawingId, null, "legal_hold", actor.userId, input.on ? "on" : "off");
    return { ok: true };
  }
  if (input.on) {
    await sql.query(
      `insert into drawing_holds (shop_id, field_job_id, created_by) values ($1, $2, $3)`,
      [actor.shopId, input.fieldJobId, actor.userId],
    );
  } else {
    await sql.query(
      `update drawing_holds set released_at = now(), released_by = $3
        where shop_id = $1 and field_job_id = $2 and released_at is null`,
      [actor.shopId, input.fieldJobId, actor.userId],
    );
  }
  await record(sql, actor.shopId, null, null, "legal_hold", actor.userId, input.on ? "job on" : "job off");
  return { ok: true };
}

export type PurgeItem = { kind: "revision" | "drawing"; id: string; drawingId: string; reason: string };

type Candidate = {
  drawingId: string;
  revisionId: string;
  status: string;
  ageDays: number;
  legalHold: boolean;
  supersededRank: number | null;
  closedDays: number | null;
  newestIssued: boolean;
};

function eligible(row: Candidate, mode: RetentionMode, draftDays: number, keepLast: number, years: number): string | null {
  if (row.legalHold) return null;
  if (mode === "keep_all") return null;
  if (mode === "draft_prune") return row.status === "draft" && row.ageDays >= draftDays ? "old draft" : null;
  if (mode === "keep_last_n") {
    return row.status === "superseded" && row.supersededRank != null && row.supersededRank > keepLast ? "past last N" : null;
  }
  if (row.closedDays == null || row.closedDays < years * 365) return null;
  if (row.newestIssued) return null;
  return "after job close";
}

export async function previewVaultPurge(sql: Sql, actor: VaultActor): Promise<EngineeringNotFound | { items: PurgeItem[]; blocked: number }> {
  const closed = await opened(sql);
  if (closed) return closed;
  if (!canEditVaultSettings(actor)) throw new Error(DENIED);
  return loadPurge(sql, actor.shopId);
}

async function loadPurge(sql: Sql, shopId: string): Promise<{ items: PurgeItem[]; blocked: number }> {
  const settings = await sql.query<{
    retention_mode: RetentionMode;
    draft_prune_days: number;
    keep_last_n: number;
    years_after_close: number;
  }>(
    `select retention_mode, draft_prune_days, keep_last_n, years_after_close
       from drawing_vault_settings where shop_id = $1`,
    [shopId],
  );
  const mode = settings[0]?.retention_mode ?? "keep_all";
  const draftDays = settings[0]?.draft_prune_days ?? 90;
  const keepLast = settings[0]?.keep_last_n ?? 3;
  const years = settings[0]?.years_after_close ?? 7;
  const rows = await sql.query<{
    drawing_id: string | number;
    revision_id: string | number;
    revision_status: string;
    age_days: number | string;
    legal_hold: boolean;
    job_hold: boolean;
    closed_days: number | string | null;
    superseded_rank: number | string | null;
    newest_issued: boolean;
  }>(
    `select r.drawing_id, r.id as revision_id, r.revision_status,
            extract(epoch from (now() - r.created_at)) / 86400 as age_days,
            d.legal_hold,
            exists (
              select 1 from drawing_holds h
               where h.shop_id = d.shop_id and h.released_at is null
                 and (h.drawing_id = d.id or h.field_job_id = d.field_job_id)
            ) as job_hold,
            case when j.closed_at is null then null
                 else extract(epoch from (now() - j.closed_at)) / 86400 end as closed_days,
            case when r.revision_status = 'superseded' then
              row_number() over (partition by r.drawing_id order by r.created_at desc)
            end as superseded_rank,
            (r.id = (
              select i.id from drawing_revisions i
               where i.drawing_id = r.drawing_id and i.shop_id = r.shop_id
                 and i.revision_status = 'issued' and i.deleted_at is null
               order by i.created_at desc limit 1
            )) as newest_issued
       from drawing_revisions r
       join drawings d on d.id = r.drawing_id and d.shop_id = r.shop_id
       left join field_jobs j on j.id = d.field_job_id
      where r.shop_id = $1 and r.deleted_at is null and d.deleted_at is null`,
    [shopId],
  );
  const items: PurgeItem[] = [];
  let blocked = 0;
  for (const row of rows) {
    const candidate: Candidate = {
      drawingId: String(row.drawing_id),
      revisionId: String(row.revision_id),
      status: row.revision_status,
      ageDays: Number(row.age_days),
      legalHold: row.legal_hold || row.job_hold,
      supersededRank: row.superseded_rank == null ? null : Number(row.superseded_rank),
      closedDays: row.closed_days == null ? null : Number(row.closed_days),
      newestIssued: row.newest_issued,
    };
    if (candidate.legalHold && mode !== "keep_all") {
      const would = eligible({ ...candidate, legalHold: false }, mode, draftDays, keepLast, years);
      if (would) blocked += 1;
      continue;
    }
    const reason = eligible(candidate, mode, draftDays, keepLast, years);
    if (reason) items.push({ kind: "revision", id: candidate.revisionId, drawingId: candidate.drawingId, reason });
  }
  return { items, blocked };
}

export async function commitVaultPurge(
  sql: Sql,
  actor: VaultActor,
  grantId: string,
  env: Env,
): Promise<EngineeringNotFound | { removed: number }> {
  const closed = await opened(sql);
  if (closed) return closed;
  if (!canViewDrawings(actor) && !canEditVaultSettings(actor)) return ENGINEERING_NOT_FOUND;
  if (!canEditVaultSettings(actor)) {
    await record(sql, actor.shopId, null, null, "denied", actor.userId, "purge");
    throw new DrawingForbidden();
  }
  await stepUp(sql, actor, "drawing.purge", grantId, env, vaultShopScope(actor.shopId));
  const plan = await loadPurge(sql, actor.shopId);
  if (!plan.items.length) return { removed: 0 };
  const ids = plan.items.map((item) => item.id);
  const held = await sql.query<{ id: string | number }>(
    `select r.id
       from drawing_revisions r
       join drawings d on d.id = r.drawing_id and d.shop_id = r.shop_id
      where r.shop_id = $1 and r.id = any($2::bigint[])
        and (
          d.legal_hold
          or exists (
            select 1 from drawing_holds h
             where h.shop_id = d.shop_id and h.released_at is null
               and (h.drawing_id = d.id or h.field_job_id = d.field_job_id)
          )
        )`,
    [actor.shopId, ids],
  );
  if (held.length) throw new Error(HELD);
  const captured = await sql.query(
    `select r.id, r.drawing_id, r.revision_status, r.sha256, r.original_filename, d.legal_hold
       from drawing_revisions r
       join drawings d on d.id = r.drawing_id
      where r.shop_id = $1 and r.id = any($2::bigint[])`,
    [actor.shopId, ids],
  );
  await sql.query(
    `insert into drawing_purge_capture (shop_id, captured_by, payload) values ($1, $2, $3)`,
    [actor.shopId, actor.userId, JSON.stringify(captured)],
  );
  await sql.query(`delete from drawing_revisions where shop_id = $1 and id = any($2::bigint[])`, [actor.shopId, ids]);
  await sql.query(
    `delete from drawings d
      where d.shop_id = $1
        and not exists (select 1 from drawing_revisions r where r.drawing_id = d.id and r.shop_id = d.shop_id)`,
    [actor.shopId],
  );
  await record(sql, actor.shopId, null, null, "purged", actor.userId, String(plan.items.length));
  return { removed: plan.items.length };
}

export type TrashObject = { volumeId: number; key: string };
export type EmptyTrashResult = { removed: number; folders: number; held: number; objects: TrashObject[] };

const TRASH_DENIED = "You cannot empty Trash.";

/**
 * Empty trash: permanently remove the drawings and folders that are in this shop's Trash now.
 * This is not the retention purge. A live drawing, a live revision, and a live folder are not touched.
 * A drawing under legal hold stays in Trash and is counted as held.
 * The caller removes the returned volume objects after the transaction commits.
 */
export async function emptyVaultTrash(
  sql: Sql,
  actor: VaultActor,
  grantId: string,
  env: Env,
): Promise<EngineeringNotFound | EmptyTrashResult> {
  const closed = await opened(sql);
  if (closed) return closed;
  if (!canViewDrawings(actor) && !canEditVaultSettings(actor)) return ENGINEERING_NOT_FOUND;
  if (!canEditVaultSettings(actor)) {
    await record(sql, actor.shopId, null, null, "denied", actor.userId, "empty trash");
    throw new DrawingForbidden(TRASH_DENIED);
  }
  await stepUp(sql, actor, "drawing.purge", grantId, env, vaultShopScope(actor.shopId));
  const trashed = await sql.query<{ id: string | number; held: boolean }>(
    `select d.id,
            (d.legal_hold or exists (
               select 1 from drawing_holds h
                where h.shop_id = d.shop_id and h.released_at is null
                  and (h.drawing_id = d.id or (d.field_job_id is not null and h.field_job_id = d.field_job_id))
            )) as held
       from drawings d
      where d.shop_id = $1 and d.deleted_at is not null
      for update of d`,
    [actor.shopId],
  );
  const held = trashed.filter((row) => row.held).length;
  const ids = trashed.filter((row) => !row.held).map((row) => String(row.id));
  let objects: TrashObject[] = [];
  if (ids.length) {
    const revisions = await sql.query<{
      id: string | number;
      drawing_id: string | number;
      revision_status: string;
      sha256: string | null;
      original_filename: string | null;
      volume_id: number | null;
      volume_key: string | null;
      plot_volume_id: number | null;
      plot_volume_key: string | null;
      preview_volume_id: number | null;
      preview_volume_key: string | null;
    }>(
      `select r.id, r.drawing_id, r.revision_status, r.sha256, r.original_filename,
              r.volume_id, r.volume_key, r.plot_volume_id, r.plot_volume_key, r.preview_volume_id, r.preview_volume_key
         from drawing_revisions r
        where r.shop_id = $1 and r.drawing_id = any($2::bigint[])`,
      [actor.shopId, ids],
    );
    await sql.query(`insert into drawing_purge_capture (shop_id, captured_by, payload) values ($1, $2, $3)`, [
      actor.shopId,
      actor.userId,
      JSON.stringify({
        kind: "empty_trash",
        drawings: ids,
        revisions: revisions.map((row) => ({
          id: row.id,
          drawing_id: row.drawing_id,
          revision_status: row.revision_status,
          sha256: row.sha256,
          original_filename: row.original_filename,
        })),
      }),
    ]);
    // Revisions and the drawing's own history rows go with the drawing (on delete cascade).
    await sql.query(`delete from drawings where shop_id = $1 and deleted_at is not null and id = any($2::bigint[])`, [actor.shopId, ids]);
    const candidates: TrashObject[] = [];
    for (const row of revisions) {
      if (row.volume_id != null && row.volume_key) candidates.push({ volumeId: Number(row.volume_id), key: row.volume_key });
      if (row.plot_volume_id != null && row.plot_volume_key) candidates.push({ volumeId: Number(row.plot_volume_id), key: row.plot_volume_key });
      if (row.preview_volume_id != null && row.preview_volume_key) candidates.push({ volumeId: Number(row.preview_volume_id), key: row.preview_volume_key });
    }
    if (candidates.length) {
      // An object another revision still points at stays on the volume.
      const keys = [...new Set(candidates.map((item) => item.key))];
      const kept = await sql.query<{ key: string }>(
        `select k as key from unnest($2::text[]) k
          where exists (
            select 1 from drawing_revisions r
             where r.shop_id = $1 and (r.volume_key = k or r.plot_volume_key = k or r.preview_volume_key = k)
          )`,
        [actor.shopId, keys],
      );
      const keep = new Set(kept.map((row) => row.key));
      const seen = new Set<string>();
      objects = candidates.filter((item) => {
        if (keep.has(item.key) || seen.has(item.key)) return false;
        seen.add(item.key);
        return true;
      });
    }
  }
  // Trashed folders go once nothing live or held is left inside them. Leaves first.
  let folders = 0;
  for (let pass = 0; pass < 64; pass += 1) {
    const gone = await sql.query<{ id: string | number }>(
      `delete from drawing_folders f
        where f.shop_id = $1 and f.deleted_at is not null
          and not exists (select 1 from drawings d where d.folder_id = f.id)
          and not exists (select 1 from drawing_folders c where c.parent_id = f.id)
        returning f.id`,
      [actor.shopId],
    );
    folders += gone.length;
    if (!gone.length) break;
  }
  await record(
    sql,
    actor.shopId,
    null,
    null,
    "trash.emptied",
    actor.userId,
    `drawings ${ids.length}; folders ${folders}; held ${held}; files ${objects.length}`,
  );
  return { removed: ids.length, folders, held, objects };
}
