/**
 * Drawing vault store, check-out, check-in, and history.
 * Every call starts at assertEngineeringOpen. A closed module is a 404.
 * Check-out is one UPDATE using the predicate in checkout.ts. It does not read the row first.
 */
import type { Sql } from "../db.ts";
import { UPLOAD_CHUNK_BYTES } from "../file-b64.ts";
import { requireCleanUpload } from "../file-scan.ts";
import {
  getModuleFile,
  keepVolumeFile,
  putDropSlice,
  putModuleFile,
  volumeDropTarget,
} from "../module-volume.ts";
import { cleanObjectId, newObjectId, sha256Hex } from "../module-volume-core.ts";
import { readVolumeShop, rememberVolumeShop } from "./volume-shop.ts";
import { DRAWING_CHECKOUT_WHERE } from "./checkout.ts";
import {
  checkInSizeError,
  checkInTypeError,
  contentDispositionAttachment,
  nextRevisionLabel,
  notYourCheckoutMessage,
  vaultContentType,
  vaultDownloadName,
} from "./checkout-name.ts";
import { acceptPdfHeader, vaultKind, type VaultKind } from "./dwg-header.ts";
import { vaultBlockedExtensions, vaultFileProblem, vaultNameProblem } from "./file-type.ts";
import { PREVIEW_MESSAGE } from "./preview-limits.ts";
import { assertEngineeringOpen, DrawingForbidden, ENGINEERING_NOT_FOUND, type EngineeringNotFound } from "./gate.ts";
import { canChangeDrawings, canEditVaultSettings, canIssueDrawings, canViewDrawings, type DrawingActor } from "./roles.ts";
import { checkedOutByLabel, loadShopPersonNames, modifiedByLabel } from "./shop-person.ts";
import { isUniqueViolation } from "./structure.ts";
import { isDenialAction, noteDenial } from "./denial-audit.ts";
import {
  CHECKOUT_DEFAULT_SECONDS,
  DRAWING_MAX_BYTES_CAP,
  drawingMaxBytes,
} from "./settings.ts";

export type VaultActor = DrawingActor & { shopId: string };

export type DrawingFile = {
  filename: string;
  bytes: Buffer;
  /** Bytes already on the engineering volume. The scan still runs. */
  staged?: { volumeId: number; volumeKey: string };
};

export type StoredDrawing = {
  drawingId: string;
  revisionId: string;
  sha256: string;
  size: number;
};

export type CheckoutResult = { drawingId: string; expiresAt: string | null };

const STILL_OUT = "That drawing is checked out.";
const MISSING = "That drawing was not found.";

function iso(value: string | Date | null): string | null {
  if (value == null) return null;
  if (value instanceof Date) return value.toISOString();
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? String(value) : parsed.toISOString();
}

function num(value: number | string | null | undefined): number {
  if (value == null) return 0;
  return typeof value === "number" ? value : Number(value);
}

function baseName(name: string): string {
  const base = (name.split(/[/\\]/).pop() ?? name).trim();
  return base.slice(0, 180);
}

function assertSize(size: number, maxBytes: number): void {
  const problem = checkInSizeError(size, Math.min(maxBytes, DRAWING_MAX_BYTES_CAP));
  if (problem) throw new Error(problem);
}

async function auditRefusal(sql: Sql, actor: VaultActor, filename: string, err: unknown): Promise<never> {
  const message = err instanceof Error ? err.message : "That file was refused.";
  await recordEvent(sql, actor.shopId, null, null, "upload.refused", actor.userId, `${baseName(filename)}: ${message}`);
  throw err instanceof Error ? err : new Error(message);
}

async function vaultFileOrAudit(sql: Sql, actor: VaultActor, file: DrawingFile, blocked: readonly string[]): Promise<string> {
  try {
    return assertVaultFile(file, blocked);
  } catch (err) {
    return auditRefusal(sql, actor, file.filename, err);
  }
}

async function sizeOrAudit(sql: Sql, actor: VaultActor, filename: string, size: number, maxBytes: number): Promise<void> {
  try {
    assertSize(size, maxBytes);
  } catch (err) {
    return auditRefusal(sql, actor, filename, err);
  }
}

async function vaultNameOrAudit(sql: Sql, actor: VaultActor, name: string, blocked: readonly string[]): Promise<string> {
  try {
    return vaultName(name, blocked);
  } catch (err) {
    return auditRefusal(sql, actor, name, err);
  }
}

/** The name before any bytes arrive. Only the shop blocklist can refuse it here. */
function vaultName(name: string, blocked: readonly string[]): string {
  const base = baseName(name);
  const problem = vaultNameProblem(base, blocked);
  if (problem) throw new Error(problem);
  return base;
}

/**
 * Any file type. The shop blocklist applies, and the contents have to match the extension
 * for every type CROK knows the signature of. The size cap and the malware scan still run.
 */
function assertVaultFile(file: DrawingFile, blocked: readonly string[]): string {
  const name = baseName(file.filename);
  const problem = vaultFileProblem(name, file.bytes, blocked);
  if (problem) throw new Error(problem);
  return name;
}

function assertPlot(file: DrawingFile): string {
  const base = baseName(file.filename);
  if (!base.toLowerCase().endsWith(".pdf")) throw new Error("A plot has to be a PDF.");
  if (!acceptPdfHeader(file.bytes)) throw new Error("That plot is not a PDF.");
  return base;
}

async function opened(sql: Sql): Promise<EngineeringNotFound | null> {
  const gate = await assertEngineeringOpen(sql);
  if (!("open" in gate)) return gate;
  return null;
}

type VaultLimits = { expirySeconds: number | null; maxBytes: number; blocked: string[] };

async function limits(sql: Sql, shopId: string): Promise<VaultLimits> {
  const rows = await sql.query<{
    checkout_expiry_seconds: number | null;
    max_bytes: number | string | null;
    blocked_extensions: string[] | null;
  }>(
    `select checkout_expiry_seconds, max_bytes, blocked_extensions from drawing_vault_settings where shop_id = $1`,
    [shopId],
  );
  const row = rows[0];
  if (!row) return { expirySeconds: CHECKOUT_DEFAULT_SECONDS, maxBytes: drawingMaxBytes(null), blocked: vaultBlockedExtensions(null) };
  return {
    expirySeconds: row.checkout_expiry_seconds == null ? null : num(row.checkout_expiry_seconds),
    maxBytes: drawingMaxBytes(row.max_bytes == null ? null : num(row.max_bytes)),
    blocked: vaultBlockedExtensions(row.blocked_extensions),
  };
}

/** The shop blocklist. Import and the Add batch read it before they store anything. */
export async function vaultBlocklist(sql: Sql, shopId: string): Promise<string[]> {
  return (await limits(sql, shopId)).blocked;
}

async function jobInShop(sql: Sql, shopId: string, fieldJobId: number): Promise<boolean> {
  const rows = await sql.query<{ id: number }>(
    `select id from field_jobs where id = $1 and shop_id = $2`,
    [fieldJobId, shopId],
  );
  return Boolean(rows[0]);
}

async function folderInShop(sql: Sql, shopId: string, folderId: string): Promise<boolean> {
  const rows = await sql.query<{ id: string | number }>(
    `select id from drawing_folders where id = $1 and shop_id = $2 and deleted_at is null`,
    [folderId, shopId],
  );
  return Boolean(rows[0]);
}

async function recordEvent(
  sql: Sql,
  shopId: string,
  drawingId: string | number | null,
  revisionId: string | number | null,
  action: string,
  actor: string,
  detail: string,
): Promise<void> {
  await sql.query(
    `insert into drawing_events (shop_id, drawing_id, revision_id, action, actor, detail)
     values ($1, $2, $3, $4, $5, $6)`,
    [shopId, drawingId, revisionId, action, actor, detail.slice(0, 500)],
  );
  if (isDenialAction(action)) noteDenial(sql, { shopId, drawingId, revisionId, action, actor, detail });
}

/**
 * Scan, then store the bytes on the engineering volume.
 * A staged chunk upload was already written with putDropSlice. The scan still runs here,
 * and putModuleFile is the path for a file that is not already on the volume.
 */
export async function acceptDrawingBytes(
  sql: Sql,
  opts: { shopId: string; bytes: Buffer; filename: string; staged?: { volumeId: number; volumeKey: string } },
): Promise<{ volumeId: number; volumeKey: string; sha256: string; size: number }> {
  await requireCleanUpload(opts.bytes, opts.filename);
  if (opts.staged) {
    // Pieces were written with no expiry. Clear any old sidecar before a revision row points at the key.
    await keepVolumeFile(sql, {
      moduleId: "engineering",
      volumeId: opts.staged.volumeId,
      shopId: opts.shopId,
      id: opts.staged.volumeKey,
      bytes: opts.bytes,
    });
    return {
      volumeId: opts.staged.volumeId,
      volumeKey: cleanObjectId(opts.staged.volumeKey),
      sha256: sha256Hex(opts.bytes),
      size: opts.bytes.length,
    };
  }
  const put = await putModuleFile(sql, {
    moduleId: "engineering",
    shopId: opts.shopId,
    bytes: opts.bytes,
    scan: false,
  });
  return { volumeId: put.volumeId, volumeKey: put.id, sha256: put.sha256, size: opts.bytes.length };
}

async function insertRevision(
  sql: Sql,
  opts: {
    shopId: string;
    drawingId: string | number;
    file: { volumeId: number; volumeKey: string; sha256: string; size: number };
    filename: string;
    comment: string;
    userId: string;
    plot?: { volumeId: number; volumeKey: string } | null;
  },
): Promise<string> {
  const rows = await sql.query<{ id: string | number }>(
    `insert into drawing_revisions (
       shop_id, drawing_id, volume_id, volume_key, sha256, size_bytes, original_filename, comment, created_by,
       plot_volume_id, plot_volume_key
     ) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
     returning id`,
    [
      opts.shopId,
      opts.drawingId,
      opts.file.volumeId,
      opts.file.volumeKey,
      opts.file.sha256,
      opts.file.size,
      opts.filename,
      opts.comment.slice(0, 2000),
      opts.userId,
      opts.plot?.volumeId ?? null,
      opts.plot?.volumeKey ?? null,
    ],
  );
  const revisionId = String(rows[0]!.id);
  await rememberVolumeShop(sql, opts.shopId, revisionId);
  return revisionId;
}

export async function storeDrawing(
  sql: Sql,
  actor: VaultActor,
  input: {
    fieldJobId?: number | null;
    folderId?: string | null;
    file: DrawingFile;
    plot?: DrawingFile | null;
    title?: string | null;
    drawingNumber?: string | null;
    discipline?: string | null;
    revisionLabel?: string | null;
    comment?: string | null;
  },
): Promise<EngineeringNotFound | StoredDrawing> {
  const closed = await opened(sql);
  if (closed) return closed;
  if (!canViewDrawings(actor)) return ENGINEERING_NOT_FOUND;
  if (!canChangeDrawings(actor)) {
    await recordEvent(sql, actor.shopId, null, null, "denied", actor.userId, "store");
    throw new DrawingForbidden();
  }
  const { maxBytes: cap, blocked } = await limits(sql, actor.shopId);
  const filename = await vaultFileOrAudit(sql, actor, input.file, blocked);
  await sizeOrAudit(sql, actor, filename, input.file.bytes.length, cap);
  let plotName: string | null = null;
  if (input.plot) {
    plotName = assertPlot(input.plot);
    await sizeOrAudit(sql, actor, plotName, input.plot.bytes.length, cap);
  }
  if (input.fieldJobId != null && !(await jobInShop(sql, actor.shopId, input.fieldJobId))) throw new Error(MISSING);
  if (input.folderId && !(await folderInShop(sql, actor.shopId, input.folderId))) throw new Error(MISSING);
  const stored = await acceptDrawingBytes(sql, {
    shopId: actor.shopId,
    bytes: input.file.bytes,
    filename,
    staged: input.file.staged,
  });
  const plot = input.plot
    ? await acceptDrawingBytes(sql, {
        shopId: actor.shopId,
        bytes: input.plot.bytes,
        filename: plotName!,
        staged: input.plot.staged,
      })
    : null;
  let created: { id: string | number }[];
  const number = input.drawingNumber?.trim().slice(0, 80) || null;
  const title = input.title?.trim().slice(0, 200) || null;
  const discipline = input.discipline?.trim().slice(0, 80) || null;
  const revision = input.revisionLabel?.trim().slice(0, 40) || null;
  try {
    created = input.folderId
      ? await sql.query<{ id: string | number }>(
          `insert into drawings (
             shop_id, field_job_id, folder_id, drawing_number, title, discipline, revision_label, created_by
           ) values ($1, $2, $3::bigint, $4, $5, $6, $7, $8)
           returning id`,
          [actor.shopId, input.fieldJobId ?? null, input.folderId, number, title, discipline, revision, actor.userId],
        )
      : await sql.query<{ id: string | number }>(
          `insert into drawings (
             shop_id, field_job_id, drawing_number, title, discipline, revision_label, created_by
           ) values ($1, $2, $3, $4, $5, $6, $7)
           returning id`,
          [actor.shopId, input.fieldJobId ?? null, number, title, discipline, revision, actor.userId],
        );
  } catch (err) {
    if (isUniqueViolation(err)) throw new Error("That drawing number is already in use.");
    throw err;
  }
  const drawingId = String(created[0]!.id);
  const revisionId = await insertRevision(sql, {
    shopId: actor.shopId,
    drawingId,
    file: stored,
    filename,
    comment: input.comment?.slice(0, 2000) ?? "",
    userId: actor.userId,
    plot,
  });
  await recordEvent(sql, actor.shopId, drawingId, revisionId, "stored", actor.userId, filename);
  return { drawingId, revisionId, sha256: stored.sha256, size: stored.size };
}

/**
 * Add a revision on a drawing that is already in the vault.
 * Check-in still belongs to the person who checked the drawing out.
 * This path is the Add drawing duplicate choice, and it does not take the lock.
 */
export async function addDrawingRevision(
  sql: Sql,
  actor: VaultActor,
  input: {
    drawingId: string | number;
    file: DrawingFile;
    plot?: DrawingFile | null;
    comment?: string | null;
  },
): Promise<EngineeringNotFound | StoredDrawing> {
  const closed = await opened(sql);
  if (closed) return closed;
  if (!canViewDrawings(actor)) return ENGINEERING_NOT_FOUND;
  if (!canChangeDrawings(actor)) throw new DrawingForbidden();
  const existing = await sql.query<{ id: string | number }>(
    `select id from drawings where id = $1 and shop_id = $2 and deleted_at is null`,
    [input.drawingId, actor.shopId],
  );
  if (!existing[0]) throw new Error(MISSING);
  const { maxBytes: cap, blocked } = await limits(sql, actor.shopId);
  const filename = await vaultFileOrAudit(sql, actor, input.file, blocked);
  await sizeOrAudit(sql, actor, filename, input.file.bytes.length, cap);
  let plotName: string | null = null;
  if (input.plot) {
    plotName = assertPlot(input.plot);
    await sizeOrAudit(sql, actor, plotName, input.plot.bytes.length, cap);
  }
  const stored = await acceptDrawingBytes(sql, {
    shopId: actor.shopId,
    bytes: input.file.bytes,
    filename,
    staged: input.file.staged,
  });
  const plot = input.plot
    ? await acceptDrawingBytes(sql, {
        shopId: actor.shopId,
        bytes: input.plot.bytes,
        filename: plotName!,
        staged: input.plot.staged,
      })
    : null;
  await sql.query(`update drawings set updated_at = now() where id = $1 and shop_id = $2`, [input.drawingId, actor.shopId]);
  const revisionId = await insertRevision(sql, {
    shopId: actor.shopId,
    drawingId: input.drawingId,
    file: stored,
    filename,
    comment: input.comment?.slice(0, 2000) ?? "",
    userId: actor.userId,
    plot,
  });
  await recordEvent(sql, actor.shopId, input.drawingId, revisionId, "revision", actor.userId, filename);
  return { drawingId: String(input.drawingId), revisionId, sha256: stored.sha256, size: stored.size };
}

export async function checkoutDrawing(
  sql: Sql,
  actor: VaultActor,
  drawingId: string | number,
): Promise<EngineeringNotFound | CheckoutResult> {
  const closed = await opened(sql);
  if (closed) return closed;
  if (!canViewDrawings(actor)) return ENGINEERING_NOT_FOUND;
  if (!canChangeDrawings(actor)) throw new DrawingForbidden();
  const { expirySeconds } = await limits(sql, actor.shopId);
  const won = await sql.query<{ id: string | number; checkout_expires_at: string | Date | null }>(
    `update drawings
        set checked_out_by = $2,
            checked_out_at = now(),
            checkout_expires_at = case
              when $3::int is null then null
              else now() + ($3::int * interval '1 second')
            end,
            updated_at = now()
      where shop_id = $4
        and deleted_at is null
        and ${DRAWING_CHECKOUT_WHERE}
      returning id, checkout_expires_at`,
    [drawingId, actor.userId, expirySeconds, actor.shopId],
  );
  const row = won[0];
  if (!row) {
    const held = await sql.query<{ id: string | number }>(
      `select id from drawings
        where id = $1 and shop_id = $2 and deleted_at is null
          and checked_out_by is not null
          and (checkout_expires_at is null or checkout_expires_at >= now())`,
      [drawingId, actor.shopId],
    );
    if (held[0]) throw new Error(STILL_OUT);
    throw new Error(MISSING);
  }
  await recordEvent(sql, actor.shopId, row.id, null, "checked_out", actor.userId, "");
  return { drawingId: String(row.id), expiresAt: iso(row.checkout_expires_at) };
}

type HeldDrawing = {
  id: string | number;
  checked_out_by: string | null;
  checkout_expires_at: string | Date | null;
  drawing_number: string | null;
  revision_label: string | null;
  original_filename: string | null;
};

async function holderRow(sql: Sql, actor: VaultActor, drawingId: string | number) {
  return sql.query<HeldDrawing>(
    `select d.id, d.checked_out_by, d.checkout_expires_at, d.drawing_number, d.revision_label,
            r.original_filename
       from drawings d
       left join lateral (
         select original_filename
           from drawing_revisions
          where drawing_id = d.id and shop_id = d.shop_id and deleted_at is null
          order by created_at desc, id desc
          limit 1
       ) r on true
      where d.id = $1 and d.shop_id = $2 and d.deleted_at is null`,
    [drawingId, actor.shopId],
  );
}

/**
 * Accept the bytes for the drawing this person has checked out.
 * The uploaded name is stored as metadata. It is not compared to the vault number.
 */
function assertCheckInFile(
  file: DrawingFile,
  kind: VaultKind,
  drawingNumber: string | null,
  maxBytes: number,
  blocked: readonly string[],
  currentFilename: string | null,
): string {
  const typeError = checkInTypeError(file.filename, kind, drawingNumber, currentFilename);
  if (typeError) throw new Error(typeError);
  assertSize(file.bytes.length, maxBytes);
  return assertVaultFile(file, blocked);
}

function liveHolder(row: { checked_out_by: string | null; checkout_expires_at: string | Date | null }, userId: string): boolean {
  if (row.checked_out_by !== userId) return false;
  if (row.checkout_expires_at == null) return true;
  return new Date(row.checkout_expires_at).getTime() >= Date.now();
}

export async function checkInDrawing(
  sql: Sql,
  actor: VaultActor,
  input: {
    drawingId: string | number;
    file: DrawingFile;
    comment: string;
    plot?: DrawingFile | null;
    revisionLabel?: string | null;
  },
): Promise<EngineeringNotFound | StoredDrawing> {
  const closed = await opened(sql);
  if (closed) return closed;
  if (!canViewDrawings(actor)) return ENGINEERING_NOT_FOUND;
  if (!canChangeDrawings(actor)) throw new DrawingForbidden();
  const existing = await holderRow(sql, actor, input.drawingId);
  const drawing = existing[0];
  if (!drawing) throw new Error(MISSING);
  if (!liveHolder(drawing, actor.userId)) throw new Error(notYourCheckoutMessage(drawing.drawing_number));
  const { maxBytes: cap, blocked } = await limits(sql, actor.shopId);
  const kind = vaultKind(drawing.original_filename ?? "");
  let filename: string;
  try {
    filename = assertCheckInFile(input.file, kind, drawing.drawing_number, cap, blocked, drawing.original_filename);
  } catch (err) {
    return auditRefusal(sql, actor, input.file.filename, err);
  }
  let plotName: string | null = null;
  if (input.plot) {
    plotName = assertPlot(input.plot);
    await sizeOrAudit(sql, actor, plotName, input.plot.bytes.length, cap);
  }
  const stored = await acceptDrawingBytes(sql, { shopId: actor.shopId, bytes: input.file.bytes, filename });
  const plot = input.plot
    ? await acceptDrawingBytes(sql, { shopId: actor.shopId, bytes: input.plot.bytes, filename: plotName! })
    : null;
  const explicit = input.revisionLabel?.trim().slice(0, 40) || "";
  const nextLabel = explicit || nextRevisionLabel(drawing.revision_label);
  const released = await sql.query<{ id: string | number }>(
    `update drawings
        set checked_out_by = null,
            checked_out_at = null,
            checkout_expires_at = null,
            revision_label = $3,
            updated_at = now()
      where id = $1
        and shop_id = $2
        and deleted_at is null
        and checked_out_by = $4
        and (checkout_expires_at is null or checkout_expires_at >= now())
      returning id`,
    [input.drawingId, actor.shopId, nextLabel, actor.userId],
  );
  if (!released[0]) throw new Error(notYourCheckoutMessage(drawing.drawing_number));
  const revisionId = await insertRevision(sql, {
    shopId: actor.shopId,
    drawingId: input.drawingId,
    file: stored,
    filename,
    comment: input.comment.slice(0, 2000),
    userId: actor.userId,
    plot,
  });
  await recordEvent(sql, actor.shopId, input.drawingId, revisionId, "checked_in", actor.userId, input.comment.slice(0, 500));
  return { drawingId: String(input.drawingId), revisionId, sha256: stored.sha256, size: stored.size };
}

const NOT_CHECKED_OUT = "This file is not checked out.";

export function checkoutCancelledDetail(actorId: string, holderId: string): string {
  return `actor:${actorId} holder:${holderId}`;
}

export async function cancelCheckout(
  sql: Sql,
  actor: VaultActor,
  drawingId: string | number,
): Promise<EngineeringNotFound | { drawingId: string }> {
  const closed = await opened(sql);
  if (closed) return closed;
  if (!canViewDrawings(actor) && !canIssueDrawings(actor)) return ENGINEERING_NOT_FOUND;
  const found = await sql.query<{
    id: string | number;
    drawing_number: string | null;
    checked_out_by: string | null;
    open: boolean;
  }>(
    `select id, drawing_number, checked_out_by,
            (checked_out_by is not null and (checkout_expires_at is null or checkout_expires_at >= now())) as open
       from drawings
      where id = $1 and shop_id = $2 and deleted_at is null`,
    [drawingId, actor.shopId],
  );
  const row = found[0];
  if (!row) throw new Error(MISSING);
  const holder = (row.checked_out_by ?? "").trim();
  if (!row.open || !holder) throw new Error(NOT_CHECKED_OUT);
  const mine = holder === actor.userId;
  const allowed = (mine && canChangeDrawings(actor)) || canIssueDrawings(actor);
  if (!allowed) {
    await recordEvent(sql, actor.shopId, row.id, null, "denied", actor.userId, "checkout.cancelled");
    throw new DrawingForbidden(mine ? undefined : notYourCheckoutMessage(row.drawing_number));
  }
  const released = await sql.query<{ id: string | number }>(
    `update drawings
        set checked_out_by = null,
            checked_out_at = null,
            checkout_expires_at = null,
            updated_at = now()
      where id = $1
        and shop_id = $2
        and deleted_at is null
        and checked_out_by = $3
        and (checkout_expires_at is null or checkout_expires_at >= now())
      returning id`,
    [drawingId, actor.shopId, holder],
  );
  if (!released[0]) throw new Error(NOT_CHECKED_OUT);
  await recordEvent(
    sql,
    actor.shopId,
    released[0].id,
    null,
    "checkout.cancelled",
    actor.userId,
    checkoutCancelledDetail(actor.userId, holder),
  );
  return { drawingId: String(released[0].id) };
}

export type DrawingHistory = {
  drawingId: string;
  drawingNumber: string;
  title: string;
  status: string;
  fieldJobId: number | null;
  jobNumber: string;
  checkedOutBy: string | null;
  checkedOutByName?: string | null;
  checkoutExpiresAt: string | null;
  revisions: {
    id: string;
    sha256: string;
    size: number;
    filename: string;
    comment: string;
    createdBy: string;
    createdByName?: string | null;
    createdAt: string;
    plot: boolean;
    revisionStatus: string;
  }[];
  events: {
    id: string;
    action: string;
    actor: string;
    actorName?: string | null;
    detail: string;
    createdAt: string;
    revisionId: string | null;
  }[];
};

export type DrawingListItem = {
  id: string;
  fieldJobId: number | null;
  jobNumber: string;
  drawingNumber: string;
  title: string;
  discipline: string;
  status: string;
  checkedOutBy: string | null;
  checkedOutByName?: string | null;
  checkedOutAt: string | null;
  checkoutExpiresAt: string | null;
  legalHold: boolean;
  revisionId: string | null;
  revisionStatus: string | null;
  revisionAuthor: string | null;
  revisionAuthorName?: string | null;
  hasPlot: boolean;
  folderId: string | null;
  /** Current revision label. Empty when the drawing has none. */
  revisionLabel?: string;
  sizeBytes?: number;
  filename?: string;
  modifiedAt?: string | null;
};

export type DrawingRegister = {
  jobs: { id: number; number: string }[];
  folders: { id: string; parentId: string | null; name: string }[];
  drawings: DrawingListItem[];
  actorUserId: string;
  /** Shop id the step-up grant for settings, holds, purge, and empty trash must use. */
  shopId: string;
  canChange: boolean;
  canIssue: boolean;
  canSettings: boolean;
  canView: boolean;
};

export async function drawingHistory(
  sql: Sql,
  actor: VaultActor,
  drawingId: string | number,
): Promise<EngineeringNotFound | DrawingHistory> {
  const closed = await opened(sql);
  if (closed) return closed;
  if (!canViewDrawings(actor)) return ENGINEERING_NOT_FOUND;
  const found = await sql.query<{
    id: string | number;
    drawing_number: string;
    title: string;
    status: string;
    field_job_id: number | null;
    job_number: string;
    checked_out_by: string | null;
    checkout_expires_at: string | Date | null;
  }>(
    `select d.id, d.drawing_number, d.title, d.status, d.field_job_id, coalesce(j.number, '') as job_number,
            d.checked_out_by, d.checkout_expires_at
       from drawings d
       left join field_jobs j on j.id = d.field_job_id and j.shop_id = d.shop_id
      where d.id = $1 and d.shop_id = $2 and d.deleted_at is null`,
    [drawingId, actor.shopId],
  );
  if (!found[0]) throw new Error(MISSING);
  const revisions = await sql.query<{
    id: string | number;
    sha256: string;
    size_bytes: number | string;
    original_filename: string;
    comment: string;
    created_by: string;
    created_at: string | Date;
    plot_volume_key: string | null;
    revision_status: string;
  }>(
    `select id, sha256, size_bytes, original_filename, comment, created_by, created_at, plot_volume_key, revision_status
       from drawing_revisions
      where drawing_id = $1 and shop_id = $2 and deleted_at is null
      order by created_at, id`,
    [drawingId, actor.shopId],
  );
  const events = await sql.query<{
    id: string | number;
    action: string;
    actor: string;
    detail: string;
    created_at: string | Date;
    revision_id: string | number | null;
  }>(
    `select id, action, actor, detail, created_at, revision_id
       from drawing_events
      where drawing_id = $1 and shop_id = $2
      order by created_at, id`,
    [drawingId, actor.shopId],
  );
  const head = found[0];
  const personNames = await loadShopPersonNames(sql, actor.shopId, [
    head.checked_out_by,
    ...revisions.map((row) => row.created_by),
    ...events.map((row) => row.actor),
  ]);
  return {
    drawingId: String(head.id),
    drawingNumber: head.drawing_number,
    title: head.title,
    status: head.status,
    fieldJobId: head.field_job_id == null ? null : Number(head.field_job_id),
    jobNumber: head.job_number,
    checkedOutBy: head.checked_out_by,
    checkedOutByName: checkedOutByLabel(head.checked_out_by, personNames),
    checkoutExpiresAt: iso(head.checkout_expires_at),
    revisions: revisions.map((row) => ({
      id: String(row.id),
      sha256: row.sha256,
      size: num(row.size_bytes),
      filename: row.original_filename,
      comment: row.comment,
      createdBy: row.created_by,
      createdByName: modifiedByLabel(row.created_by, personNames),
      createdAt: iso(row.created_at) ?? "",
      plot: Boolean(row.plot_volume_key),
      revisionStatus: row.revision_status,
    })),
    events: events.map((row) => ({
      id: String(row.id),
      action: row.action,
      actor: row.actor,
      actorName: modifiedByLabel(row.actor, personNames),
      detail: row.detail,
      createdAt: iso(row.created_at) ?? "",
      revisionId: row.revision_id == null ? null : String(row.revision_id),
    })),
  };
}

function searchLike(q: string): string {
  const cleaned = q.trim().slice(0, 80).replace(/[%_\\]/g, "");
  return cleaned ? `%${cleaned}%` : "";
}

export async function listDrawings(
  sql: Sql,
  actor: VaultActor,
  input: {
    fieldJobId?: number | null;
    status?: string | null;
    mine?: boolean;
    checkout?: "any" | "out" | "mine" | string | null;
    q?: string | null;
    trash?: boolean;
  },
): Promise<EngineeringNotFound | DrawingRegister> {
  const closed = await opened(sql);
  if (closed) return closed;
  if (input.trash === true) {
    if (!canViewDrawings(actor) && !canEditVaultSettings(actor)) return ENGINEERING_NOT_FOUND;
    if (!canEditVaultSettings(actor)) throw new DrawingForbidden("You cannot open Trash.");
  }
  if (!canViewDrawings(actor) && input.trash !== true) {
    if (!canEditVaultSettings(actor)) return ENGINEERING_NOT_FOUND;
    return {
      jobs: [],
      drawings: [],
      folders: [],
      actorUserId: actor.userId,
      shopId: actor.shopId,
      canChange: false,
      canIssue: false,
      canSettings: true,
      canView: false,
    };
  }
  const status = (input.status ?? "").trim();
  const like = searchLike(input.q ?? "");
  const checkout =
    input.checkout === "out" || input.checkout === "mine" ? input.checkout : input.mine === true ? "mine" : "any";
  const jobs = await sql.query<{ id: number; number: string }>(
    `select id, number from field_jobs where shop_id = $1 order by number limit 300`,
    [actor.shopId],
  );
  const folders = await sql.query<{ id: string | number; parent_id: string | number | null; name: string }>(
    `select id, parent_id, name from drawing_folders
      where shop_id = $1
        and (
          ($2::boolean = true and deleted_at is not null)
          or ($2::boolean = false and deleted_at is null)
        )
      order by sort_order, name, id`,
    [actor.shopId, input.trash === true],
  );
  const rows = await sql.query<{
    id: string | number;
    folder_id: string | number | null;
    field_job_id: number | null;
    job_number: string;
    drawing_number: string;
    title: string;
    discipline: string;
    status: string;
    checked_out_by: string | null;
    checked_out_at: string | Date | null;
    checkout_expires_at: string | Date | null;
    legal_hold: boolean;
    revision_id: string | number | null;
    revision_status: string | null;
    revision_author: string | null;
    has_plot: boolean;
    revision_label: string | null;
    updated_at: string | Date | null;
    size_bytes: number | string | null;
    original_filename: string | null;
    revision_at: string | Date | null;
  }>(
    `select d.id, d.folder_id, d.field_job_id, coalesce(j.number, '') as job_number, d.drawing_number, d.title, d.discipline, d.status,
            d.checked_out_by, d.checked_out_at, d.checkout_expires_at, d.legal_hold,
            d.revision_label, d.updated_at,
            r.id as revision_id, r.revision_status, r.created_by as revision_author,
            (r.plot_volume_key is not null) as has_plot,
            r.size_bytes, r.original_filename, r.created_at as revision_at
       from drawings d
       left join field_jobs j on j.id = d.field_job_id and j.shop_id = d.shop_id
       left join lateral (
         select id, revision_status, created_by, plot_volume_key, size_bytes, original_filename, created_at
           from drawing_revisions
          where drawing_id = d.id and shop_id = d.shop_id and deleted_at is null
          order by created_at desc, id desc
          limit 1
       ) r on true
      where d.shop_id = $1
        and (
          ($7::boolean = true and d.deleted_at is not null)
          or ($7::boolean = false and d.deleted_at is null)
        )
        and ($2::int is null or d.field_job_id = $2)
        and ($3::text = '' or d.status = $3)
        and (
          $4::text = 'any'
          or (
            $4 = 'out'
            and d.checked_out_by is not null
            and (d.checkout_expires_at is null or d.checkout_expires_at >= now())
          )
          or (
            $4 = 'mine'
            and d.checked_out_by = $5
            and (d.checkout_expires_at is null or d.checkout_expires_at >= now())
          )
        )
        and (
          $6::text = ''
          or d.drawing_number ilike $6
          or d.title ilike $6
          or j.number ilike $6
        )
      order by j.number, d.drawing_number, d.id
      limit 200`,
    [actor.shopId, input.fieldJobId ?? null, status, checkout, actor.userId, like, input.trash === true],
  );
  const personNames = await loadShopPersonNames(sql, actor.shopId, [
    ...rows.map((row) => row.checked_out_by),
    ...rows.map((row) => row.revision_author),
  ]);
  return {
    jobs: jobs.map((row) => ({ id: Number(row.id), number: row.number })),
    folders: folders.map((row) => ({
      id: String(row.id),
      parentId: row.parent_id == null ? null : String(row.parent_id),
      name: row.name,
    })),
    drawings: rows.map((row) => ({
      id: String(row.id),
      folderId: row.folder_id == null ? null : String(row.folder_id),
      fieldJobId: row.field_job_id == null ? null : Number(row.field_job_id),
      jobNumber: row.job_number,
      drawingNumber: row.drawing_number,
      title: row.title,
      discipline: row.discipline,
      status: row.status,
      checkedOutBy: row.checked_out_by,
      checkedOutByName: checkedOutByLabel(row.checked_out_by, personNames),
      checkedOutAt: iso(row.checked_out_at),
      checkoutExpiresAt: iso(row.checkout_expires_at),
      legalHold: Boolean(row.legal_hold),
      revisionId: row.revision_id == null ? null : String(row.revision_id),
      revisionStatus: row.revision_status,
      revisionAuthor: row.revision_author,
      revisionAuthorName: modifiedByLabel(row.revision_author, personNames),
      hasPlot: Boolean(row.has_plot),
      revisionLabel: row.revision_label ?? "",
      sizeBytes: num(row.size_bytes),
      filename: row.original_filename ?? "",
      modifiedAt: iso(row.revision_at) ?? iso(row.updated_at),
    })),
    actorUserId: actor.userId,
    shopId: actor.shopId,
    canChange: canChangeDrawings(actor),
    canIssue: canIssueDrawings(actor),
    canSettings: canEditVaultSettings(actor),
    canView: true,
  };
}

export type HoldSearch = {
  drawings: { id: string; drawingNumber: string; title: string }[];
  jobs: { id: number; number: string; name: string }[];
};

/** Number and title search for a hold. Settings editors only. The register stays hidden. */
export async function searchHoldTargets(sql: Sql, actor: VaultActor, q: string): Promise<EngineeringNotFound | HoldSearch> {
  const closed = await opened(sql);
  if (closed) return closed;
  if (!canEditVaultSettings(actor)) return ENGINEERING_NOT_FOUND;
  const like = searchLike(q);
  const drawings = await sql.query<{ id: string | number; drawing_number: string; title: string }>(
    `select id, coalesce(drawing_number, '') as drawing_number, coalesce(title, '') as title
       from drawings
      where shop_id = $1
        and deleted_at is null
        and ($2::text = '' or drawing_number ilike $2 or title ilike $2)
      order by drawing_number nulls last, id
      limit 8`,
    [actor.shopId, like],
  );
  const jobs = await sql.query<{ id: number; number: string; name: string }>(
    `select id, number, coalesce(name, '') as name
       from field_jobs
      where shop_id = $1
        and ($2::text = '' or number ilike $2 or name ilike $2)
      order by number
      limit 8`,
    [actor.shopId, like],
  );
  return {
    drawings: drawings.map((row) => ({
      id: String(row.id),
      drawingNumber: row.drawing_number,
      title: row.title,
    })),
    jobs: jobs.map((row) => ({ id: Number(row.id), number: row.number, name: row.name })),
  };
}

export async function saveDrawingFields(
  sql: Sql,
  actor: VaultActor,
  input: {
    drawingId: string;
    title?: string;
    drawingNumber?: string;
    discipline?: string;
    folderId?: string | null;
  },
): Promise<EngineeringNotFound | { ok: true }> {
  const closed = await opened(sql);
  if (closed) return closed;
  if (!canViewDrawings(actor)) return ENGINEERING_NOT_FOUND;
  if (!canChangeDrawings(actor)) throw new DrawingForbidden();
  const sets: string[] = [];
  const params: unknown[] = [input.drawingId, actor.shopId];
  if (input.title != null) {
    params.push(input.title.trim().slice(0, 200));
    sets.push(`title = $${params.length}`);
  }
  if (input.drawingNumber != null) {
    params.push(input.drawingNumber.trim().slice(0, 80) || null);
    sets.push(`drawing_number = $${params.length}`);
  }
  if (input.discipline != null) {
    params.push(input.discipline.trim().slice(0, 80));
    sets.push(`discipline = $${params.length}`);
  }
  if (input.folderId !== undefined) {
    if (input.folderId && !(await folderInShop(sql, actor.shopId, input.folderId))) throw new Error(MISSING);
    params.push(input.folderId);
    sets.push(`folder_id = $${params.length}::bigint`);
  }
  if (!sets.length) return { ok: true };
  try {
    const rows = await sql.query<{ id: string | number }>(
      `update drawings set ${sets.join(", ")}, updated_at = now()
        where id = $1 and shop_id = $2 and deleted_at is null
        returning id`,
      params,
    );
    if (!rows[0]) throw new Error(MISSING);
  } catch (err) {
    if (isUniqueViolation(err)) throw new Error("That drawing number is already in use.");
    throw err;
  }
  await recordEvent(sql, actor.shopId, input.drawingId, null, "edited", actor.userId, "");
  return { ok: true };
}

export async function downloadDrawing(
  sql: Sql,
  actor: VaultActor,
  input: { drawingId: string | number; revisionId?: string | number | null; plot?: boolean },
): Promise<
  EngineeringNotFound | {
    filename: string;
    originalFilename: string;
    contentDisposition: string;
    contentType: string;
    bytes: Buffer;
    sha256: string;
    revisionId: string;
  }
> {
  const closed = await opened(sql);
  if (closed) return closed;
  if (!canViewDrawings(actor)) return ENGINEERING_NOT_FOUND;
  const rows = await sql.query<{
    id: string | number;
    sha256: string;
    original_filename: string;
    volume_id: number | null;
    volume_key: string | null;
    plot_volume_id: number | null;
    plot_volume_key: string | null;
    drawing_number: string | null;
    revision_label: string | null;
    is_current: boolean;
  }>(
    input.revisionId == null
      ? `select r.id, r.sha256, r.original_filename, r.volume_id, r.volume_key, r.plot_volume_id, r.plot_volume_key,
                d.drawing_number, d.revision_label, true as is_current
           from drawing_revisions r
           join drawings d on d.id = r.drawing_id and d.shop_id = r.shop_id
          where r.drawing_id = $1 and r.shop_id = $2 and r.deleted_at is null
          order by r.created_at desc, r.id desc
          limit 1`
      : `select r.id, r.sha256, r.original_filename, r.volume_id, r.volume_key, r.plot_volume_id, r.plot_volume_key,
                d.drawing_number, d.revision_label,
                (r.id = (
                  select id from drawing_revisions
                   where drawing_id = r.drawing_id and shop_id = r.shop_id and deleted_at is null
                   order by created_at desc, id desc
                   limit 1
                )) as is_current
           from drawing_revisions r
           join drawings d on d.id = r.drawing_id and d.shop_id = r.shop_id
          where r.id = $3 and r.drawing_id = $1 and r.shop_id = $2 and r.deleted_at is null`,
    input.revisionId == null ? [input.drawingId, actor.shopId] : [input.drawingId, actor.shopId, input.revisionId],
  );
  const row = rows[0];
  if (!row) throw new Error(MISSING);
  const plot = input.plot === true;
  const volumeId = plot ? row.plot_volume_id : row.volume_id;
  const volumeKey = plot ? row.plot_volume_key : row.volume_key;
  if (volumeId == null || !volumeKey) throw new Error(PREVIEW_MESSAGE.missing_file);
  const storedAt = await readVolumeShop(sql, actor.shopId, String(row.id));
  let bytes: Buffer;
  try {
    bytes = await getModuleFile(sql, {
      moduleId: "engineering",
      volumeId: Number(volumeId),
      shopId: actor.shopId,
      storageShopId: storedAt,
      callerShopId: actor.shopId,
      id: volumeKey,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "";
    if (/not on the volume/i.test(message)) throw new Error(PREVIEW_MESSAGE.missing_file);
    throw err;
  }
  const label = row.is_current ? row.revision_label : `${row.revision_label || "r"}-${row.id}`;
  const filename = vaultDownloadName({
    drawingNumber: row.drawing_number,
    revisionLabel: label,
    originalFilename: row.original_filename,
    plot,
  });
  await recordEvent(sql, actor.shopId, input.drawingId, row.id, "downloaded", actor.userId, filename);
  return {
    filename,
    originalFilename: row.original_filename,
    contentDisposition: contentDispositionAttachment(filename),
    contentType: vaultContentType(filename),
    bytes,
    sha256: plot ? sha256Hex(bytes) : row.sha256,
    revisionId: String(row.id),
  };
}

type UploadRow = {
  id: string;
  intent: string;
  kind: string;
  drawing_id: string | number | null;
  field_job_id: number | null;
  filename: string;
  total_bytes: number | string;
  next_offset: number | string;
  volume_id: number;
  volume_key: string;
  comment: string;
  title: string | null;
  drawing_number: string | null;
  discipline: string | null;
  revision_label: string | null;
  ready: boolean;
};

export async function beginDrawingUpload(
  sql: Sql,
  actor: VaultActor,
  input: {
    kind: "dwg" | "plot";
    filename: string;
    totalBytes: number;
    intent?: "store" | "checkin";
    drawingId?: number | null;
    fieldJobId?: number | null;
    comment?: string | null;
    title?: string | null;
    drawingNumber?: string | null;
    discipline?: string | null;
    revisionLabel?: string | null;
  },
): Promise<EngineeringNotFound | { uploadId: string }> {
  const closed = await opened(sql);
  if (closed) return closed;
  if (!canViewDrawings(actor)) return ENGINEERING_NOT_FOUND;
  if (!canChangeDrawings(actor)) throw new DrawingForbidden();
  const { maxBytes: cap, blocked } = await limits(sql, actor.shopId);
  const intent = input.kind === "plot" ? "plot" : input.intent === "checkin" ? "checkin" : "store";
  let filename = input.kind === "plot" ? baseName(input.filename) : "";
  if (intent === "checkin") {
    const existing = await holderRow(sql, actor, input.drawingId ?? 0);
    const drawing = existing[0];
    if (!drawing || !liveHolder(drawing, actor.userId)) throw new Error(notYourCheckoutMessage(drawing?.drawing_number));
    const kind = vaultKind(drawing.original_filename ?? "");
    const typeError = checkInTypeError(input.filename, kind, drawing.drawing_number, drawing.original_filename);
    if (typeError) throw new Error(typeError);
    assertSize(input.totalBytes, cap);
    filename = await vaultNameOrAudit(sql, actor, input.filename, blocked);
  } else {
    assertSize(input.totalBytes, cap);
    filename = input.kind === "plot" ? baseName(input.filename) : await vaultNameOrAudit(sql, actor, input.filename, blocked);
    if (input.kind === "plot" && !filename.toLowerCase().endsWith(".pdf")) throw new Error("A plot has to be a PDF.");
  }
  if (intent === "store" && input.kind === "dwg" && input.fieldJobId != null) {
    if (!(await jobInShop(sql, actor.shopId, input.fieldJobId))) throw new Error(MISSING);
  }
  await sql.query(`delete from drawing_uploads where shop_id = $1 and created_at < now() - interval '1 day'`, [actor.shopId]);
  const target = await volumeDropTarget(sql, "engineering", actor.shopId);
  const uploadId = newObjectId("draw");
  await sql.query(
    `insert into drawing_uploads (
       id, shop_id, user_id, intent, kind, drawing_id, field_job_id, filename, total_bytes, next_offset,
       volume_id, volume_key, comment, title, drawing_number, discipline, revision_label
     ) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, 0, $10, $11, $12, $13, $14, $15, $16)`,
    [
      uploadId,
      actor.shopId,
      actor.userId,
      intent,
      input.kind,
      input.drawingId ?? null,
      input.fieldJobId ?? null,
      filename,
      input.totalBytes,
      target.volumeId,
      uploadId,
      input.comment?.slice(0, 2000) ?? "",
      input.title?.trim().slice(0, 200) || null,
      input.drawingNumber?.trim().slice(0, 80) || null,
      input.discipline?.trim().slice(0, 80) || null,
      input.revisionLabel?.trim().slice(0, 40) || null,
    ],
  );
  return { uploadId };
}

async function commitUpload(
  sql: Sql,
  actor: VaultActor,
  row: UploadRow,
  bytes: Buffer,
  plotUploadId?: string | null,
): Promise<StoredDrawing> {
  const { maxBytes: cap, blocked } = await limits(sql, actor.shopId);
  let filename: string;
  let nextLabel: string | null = row.revision_label;
  let checkoutNumber: string | null = null;
  if (row.intent === "checkin") {
    const existing = await holderRow(sql, actor, row.drawing_id ?? 0);
    const drawing = existing[0];
    if (!drawing || !liveHolder(drawing, actor.userId)) throw new Error(notYourCheckoutMessage(drawing?.drawing_number));
    checkoutNumber = drawing.drawing_number;
    const kind = vaultKind(drawing.original_filename ?? "");
    filename = assertCheckInFile({ filename: row.filename, bytes }, kind, drawing.drawing_number, cap, blocked, drawing.original_filename);
    nextLabel = row.revision_label?.trim() ? row.revision_label.trim().slice(0, 40) : nextRevisionLabel(drawing.revision_label);
  } else {
    try {
      filename = row.kind === "dwg" ? assertVaultFile({ filename: row.filename, bytes }, blocked) : assertPlot({ filename: row.filename, bytes });
      assertSize(bytes.length, cap);
    } catch (err) {
      return auditRefusal(sql, actor, row.filename, err);
    }
  }
  if (bytes.length !== num(row.total_bytes)) throw new Error("Upload is incomplete.");
  let plot: { volumeId: number; volumeKey: string } | null = null;
  if (plotUploadId) {
    const plots = await sql.query<UploadRow>(
      `select id, intent, kind, drawing_id, field_job_id, filename, total_bytes, next_offset, volume_id, volume_key,
              comment, title, drawing_number, discipline, revision_label, ready
         from drawing_uploads
        where id = $1 and shop_id = $2 and user_id = $3 and kind = 'plot' and ready = true`,
      [plotUploadId, actor.shopId, actor.userId],
    );
    const plotRow = plots[0];
    if (!plotRow) throw new Error("That plot upload was not found.");
    plot = { volumeId: Number(plotRow.volume_id), volumeKey: plotRow.volume_key };
    await sql.query(`delete from drawing_uploads where id = $1 and shop_id = $2`, [plotUploadId, actor.shopId]);
  }
  const stored = await acceptDrawingBytes(sql, {
    shopId: actor.shopId,
    bytes,
    filename,
    staged: { volumeId: Number(row.volume_id), volumeKey: row.volume_key },
  });
  if (row.intent === "checkin") {
    const released = await sql.query<{ id: string | number }>(
      `update drawings
          set checked_out_by = null,
              checked_out_at = null,
              checkout_expires_at = null,
              revision_label = $3,
              updated_at = now()
        where id = $1 and shop_id = $2 and deleted_at is null
          and checked_out_by = $4
          and (checkout_expires_at is null or checkout_expires_at >= now())
        returning id`,
      [row.drawing_id, actor.shopId, nextLabel, actor.userId],
    );
    if (!released[0]) throw new Error(notYourCheckoutMessage(checkoutNumber));
    const revisionId = await insertRevision(sql, {
      shopId: actor.shopId,
      drawingId: row.drawing_id!,
      file: stored,
      filename,
      comment: row.comment,
      userId: actor.userId,
      plot,
    });
    await recordEvent(sql, actor.shopId, row.drawing_id!, revisionId, "checked_in", actor.userId, row.comment);
    await sql.query(`delete from drawing_uploads where id = $1 and shop_id = $2`, [row.id, actor.shopId]);
    return { drawingId: String(row.drawing_id), revisionId, sha256: stored.sha256, size: stored.size };
  }
  if (row.field_job_id != null && !(await jobInShop(sql, actor.shopId, Number(row.field_job_id)))) throw new Error(MISSING);
  const created = await sql.query<{ id: string | number }>(
    `insert into drawings (shop_id, field_job_id, drawing_number, title, discipline, revision_label, created_by)
     values ($1, $2, $3, $4, $5, $6, $7)
     returning id`,
    [actor.shopId, row.field_job_id, row.drawing_number, row.title, row.discipline, row.revision_label, actor.userId],
  );
  const drawingId = String(created[0]!.id);
  const revisionId = await insertRevision(sql, {
    shopId: actor.shopId,
    drawingId,
    file: stored,
    filename,
    comment: row.comment,
    userId: actor.userId,
    plot,
  });
  await recordEvent(sql, actor.shopId, drawingId, revisionId, "stored", actor.userId, filename);
  await sql.query(`delete from drawing_uploads where id = $1 and shop_id = $2`, [row.id, actor.shopId]);
  return { drawingId, revisionId, sha256: stored.sha256, size: stored.size };
}

export async function receiveDrawingChunk(
  sql: Sql,
  actor: VaultActor,
  input: { uploadId: string; offset: number; bytes: Buffer; plotUploadId?: string | null },
): Promise<EngineeringNotFound | { done: boolean; received: number; stored?: StoredDrawing }> {
  const closed = await opened(sql);
  if (closed) return closed;
  if (!canViewDrawings(actor)) return ENGINEERING_NOT_FOUND;
  if (!canChangeDrawings(actor)) throw new DrawingForbidden();
  const sessions = await sql.query<UploadRow>(
    `select id, intent, kind, drawing_id, field_job_id, filename, total_bytes, next_offset, volume_id, volume_key,
            comment, title, drawing_number, discipline, revision_label, ready
       from drawing_uploads
      where id = $1 and shop_id = $2 and user_id = $3`,
    [input.uploadId, actor.shopId, actor.userId],
  );
  const row = sessions[0];
  if (!row) throw new Error("Upload not found.");
  const total = num(row.total_bytes);
  const next = num(row.next_offset);
  const cap = (await limits(sql, actor.shopId)).maxBytes;
  assertSize(total, cap);
  if (input.offset !== next) throw new Error("Upload pieces arrived out of order.");
  if (!input.bytes.length || input.bytes.length > UPLOAD_CHUNK_BYTES + 64) throw new Error("Chunk is the wrong size.");
  if (input.offset + input.bytes.length > total) throw new Error("Chunk is past the end of the file.");
  const target = await volumeDropTarget(sql, "engineering", actor.shopId);
  if (target.volumeId !== Number(row.volume_id)) throw new Error("The drawing volume changed. Start the upload again.");
  // No time limit while pieces arrive. acceptDrawingBytes clears any sidecar once the file is whole.
  await putDropSlice(target, row.volume_key, input.bytes, input.offset);
  const received = input.offset + input.bytes.length;
  await sql.query(`update drawing_uploads set next_offset = $2 where id = $1 and shop_id = $3`, [
    row.id,
    received,
    actor.shopId,
  ]);
  if (received < total) return { done: false, received };
  const bytes = await getModuleFile(sql, {
    moduleId: "engineering",
    volumeId: target.volumeId,
    shopId: actor.shopId,
    callerShopId: actor.shopId,
    id: row.volume_key,
  });
  if (row.kind === "plot") {
    assertPlot({ filename: row.filename, bytes });
    await acceptDrawingBytes(sql, {
      shopId: actor.shopId,
      bytes,
      filename: row.filename,
      staged: { volumeId: Number(row.volume_id), volumeKey: row.volume_key },
    });
    await sql.query(`update drawing_uploads set ready = true where id = $1 and shop_id = $2`, [row.id, actor.shopId]);
    return { done: true, received };
  }
  const stored = await commitUpload(sql, actor, row, bytes, input.plotUploadId);
  return { done: true, received, stored };
}
