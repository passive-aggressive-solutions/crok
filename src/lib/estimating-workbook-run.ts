/**
 * Estimating workbook import.
 *
 * One workbook is parsed on the shop server. PARTLIST, SpecialPricing, and
 * GVOSS All Templates each become their own list when that sheet has a row to
 * insert or update. Commit applies those lists in the same batch (idempotent
 * on resume) so parts, labor hours, and catalog prices do not stay pending.
 * A formula price keeps its cached number. Assemblies, rates, and customer
 * prices commit with the batch. The price screen's midnight cutover still
 * applies a list that was approved there.
 *
 * Commit is chunked. A single transaction around 50k price rows plus every
 * assembly member holds one lock for too long on a shop server, and a timeout
 * would throw the whole import away. Each chunk is its own transaction and
 * writes undo rows in that same transaction. A later call resumes from the
 * cursor. Undo walks those rows backward, so a half-finished commit can be
 * removed. That walk refuses before any delete when a later import still
 * uses parts this batch inserted, or when this batch's lists were retired.
 * Retire only takes those lists off the live picture. It does not delete
 * parts or walk the undo log. Old batch rows can be removed after that.
 *
 * The log line is counts, the batch id, and an error type. Sheet names, cell
 * text, and the file name never go in it. The file name is stored sealed.
 */
import { createHash } from "node:crypto";
import type { Query } from "./accounting-core.ts";
import { choosePartMatch, partMatchKey } from "./part-match.ts";
import { stampPartOffice } from "./part-office.ts";
import { requireCleanUploadRetry } from "./file-scan.ts";
import {
  ESTIMATING_CHUNK_ROWS,
  auditText,
  blockingIssue,
  buildEstimate,
  NAMED_CATALOGS,
  assemblyConflictOf,
  usableAssemblyDescription,
  descriptionMatchesPart,
  emptyMapping,
  lineBlockLimitOf,
  catalogsListingCode,
  gvossAssemblyRows,
  normalizeCatalogs,
  priceListRows,
  suggestMapping,
  type AuditDetail,
  type CatalogRow,
  type EstimateModel,
  type EstimatingMapping,
  type ExistingPart,
  type WorkBook,
  partKey,
  normalizePart,
  storedPartNumber,
  commitPhaseNeedsBook,
  commitBudgetStop,
  commitAfterRates,
  applyListOrder,
} from "./estimating-workbook-core.ts";
import { shopHoursFromTemplate } from "./hour-types-core.ts";
import { savePartTemplateHours } from "./hour-types.ts";
import { APPLY_LIST_CHUNK, applyCatalogPriceChunk, applyCatalogPriceList } from "./price-list-apply.ts";
import { attachPartCatalog } from "./shop-catalog-core.ts";
import { ESTIMATING_REUPLOAD, bookFromSealedExtract } from "./estimating-workbook-extract.ts";
import { reviewFromModel, type EstimatingReview } from "./estimating-workbook-core.ts";
import {
  PREVIEW_CACHE_BYTE_GUARD,
  createPreviewCache,
  previewBatchKey,
  previewCacheKey,
} from "./estimating-preview-cache.ts";
import { parseEstimatingOffThread, reviewEstimatingOffThread } from "./estimating-workbook-parse.ts";
import { publicReadFailure, readFailureDetail, readFailureLine, readFailureRef, uploadFailureText } from "./estimating-read-log.ts";
import { openBuffer, openFileName, sealBuffer, sealFileName } from "./estimating-workbook-seal.ts";
import { GVOSS_CATALOG, ensureGvossAssembly } from "./gvoss-assembly.ts";
import { ImportError, assertImportAdmin, type ImportActor } from "./shared-import-meta.ts";

export type Tx = <T>(fn: (q: Query) => Promise<T>) => Promise<T>;

const KIND = "estimating_workbook";

export const UNDO_BLOCKED = "That import cannot be undone. A later import still uses what it added.";
export const RETIRE_NEEDS_NEWER = "A newer committed import has to be the live one first.";
export const HISTORY_KEEP = "The current import stays.";
export const HISTORY_RETIRE_FIRST = "Retire the old lists before removing this import.";
export const HISTORY_OPEN = "That import is still open.";

const LIVE_LIST_SQL = `('applied', 'pending', 'approved')`;

const HISTORY_REMOVABLE_SQL = `
  b.shop_id = $1 and b.kind = $2
  and (
    b.status in ('discarded', 'undone', 'failed')
    or (
      b.status = 'committed'
      and b.id is distinct from (
        select id from shop_import_batches
        where shop_id = $1 and kind = $2 and status = 'committed'
        order by created_at desc, id desc
        limit 1
      )
      and not exists (
        select 1 from price_lists l
        where l.shop_id = b.shop_id
          and l.import_batch_id = b.id
          and l.status in ${LIVE_LIST_SQL}
      )
    )
  )
`;
const FORMAT = "estimating";
const CHUNKS_PER_CALL = 12;
/** One commit or undo request stops after this and the client calls again. */
const CALL_BUDGET_MS = 20_000;
/**
 * Apply calls return before this. It is under the 20s call budget and under
 * the client's commit timeout, so a large PARTLIST makes progress every call.
 */
export const APPLY_CALL_MS = 12_000;
export const ESTIMATING_PART_CONFLICT = "A part number in this import is already in the shop. Undo or Resume.";

type Cursor = {
  phase: "lists" | "rows" | "parts" | "assemblies" | "gvoss" | "rates" | "customers" | "apply" | "finish";
  offset: number;
  which: "preferred" | "fallback" | "catalog";
  catalogAt: number;
  preferredListId: number | null;
  fallbackListId: number | null;
  catalogListIds: [number | null, number | null, number | null];
  assembliesSkipped: number;
  /** Rows of the current apply list already activated. */
  row: number;
  /** Last price_list_rows id activated for that list. 0 starts at the first row. */
  rowId: number;
};

type PartIndex = {
  byKey: Map<string, ExistingPart>;
  byNumber: Map<string, ExistingPart>;
  byMatch: Map<string, ExistingPart[]>;
};

type BatchMeta = {
  mapping: EstimatingMapping;
  status: string;
  options: Record<string, unknown>;
  sealed: string;
  createdAt: string;
  summary: Record<string, unknown>;
};

const books = new Map<string, WorkBook>();
const BOOK_CACHE = 2;

type CachedPreview = {
  model: EstimateModel;
  review: EstimatingReview;
  reviewBytes: number;
};

const previewHold = createPreviewCache<CachedPreview>({
  bytes: (value) => value.reviewBytes,
});

function bookKey(shopId: string, batchId: number): string {
  return `${shopId}:${batchId}`;
}

function rememberBook(shopId: string, batchId: number, book: WorkBook) {
  const key = bookKey(shopId, batchId);
  if (books.has(key)) books.delete(key);
  books.set(key, book);
  while (books.size > BOOK_CACHE) {
    const first = books.keys().next().value;
    if (first == null) break;
    books.delete(first);
  }
}

function forgetBook(shopId: string, batchId: number) {
  books.delete(bookKey(shopId, batchId));
}

function forgetReview(shopId: string, batchId: number) {
  previewHold.invalidate(previewBatchKey(shopId, batchId));
}

function mappingHash(mapping: EstimatingMapping): string {
  return createHash("sha256").update(JSON.stringify(mapping)).digest("hex").slice(0, 32);
}

async function extractStamp(
  q: Query,
  actor: ImportActor,
  batchId: number,
): Promise<{ hash: string; bytes: number } | null> {
  const rows = await q<{ hash: string | null; bytes: number | null }>(
    `select md5(sealed) as hash, octet_length(sealed)::int as bytes
     from estimating_workbook_extract where batch_id = $1 and shop_id = $2`,
    [batchId, actor.shopId],
  );
  const hash = rows[0]?.hash ? String(rows[0].hash) : "";
  const bytes = Number(rows[0]?.bytes) || 0;
  if (!hash || bytes < 1) return null;
  return { hash, bytes };
}

async function loadExtractGzip(q: Query, actor: ImportActor, batchId: number, secret: string): Promise<Uint8Array> {
  const rows = await q<{ sealed: unknown }>(
    `select sealed from estimating_workbook_extract where batch_id = $1 and shop_id = $2`,
    [batchId, actor.shopId],
  );
  const sealed = asBytes(rows[0]?.sealed);
  if (!sealed?.byteLength) throw new ImportError(ESTIMATING_REUPLOAD);
  try {
    return openBuffer(Buffer.from(sealed), actor.shopId, secret);
  } catch (err) {
    if (err instanceof ImportError) throw err;
    throw new ImportError(ESTIMATING_REUPLOAD);
  }
}

function overlayCounts(base: EstimateModel["counts"], bag: Record<string, number>): EstimateModel["counts"] {
  const next = { ...base };
  for (const key of Object.keys(base) as (keyof EstimateModel["counts"])[]) {
    if (key === "assemblyMiss") continue;
    const value = bag[key];
    if (typeof value === "number" && Number.isFinite(value)) next[key] = value;
  }
  return next;
}

function countBag(value: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [key, item] of Object.entries(asObject(value))) {
    if (typeof item === "number" && Number.isFinite(item)) out[key] = item;
  }
  return out;
}

/** Assemblies stored on the batch summary. This is the committed total. */
function summaryAssemblies(summary: unknown): number {
  const n = Number(asObject(asObject(summary).counts).assemblies);
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.round(n);
}

function countNum(counts: Record<string, unknown>, key: string): number {
  const n = Number(counts[key]);
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.round(n);
}

/** Whole-batch totals. A resumed call reports the same numbers, not the last chunk. */
type CommitResult = {
  done: boolean;
  phase: string;
  status: string;
  assemblies?: number;
  parts?: number;
  lists?: number;
  offset?: number;
  total?: number;
  row?: number;
};

function commitReply(input: {
  done: boolean;
  phase: string;
  status: string;
  counts: Record<string, unknown>;
  lists: number;
  offset: number;
  total: number;
  row?: number;
}): CommitResult {
  const parts = ["preferredNew", "preferredUpdated", "fallbackNew", "fallbackUpdated", "partlistNew", "partlistUpdated", "specialPricingNew", "specialPricingUpdated", "gvossNew", "gvossUpdated"]
    .reduce((sum, key) => sum + countNum(input.counts, key), 0);
  return {
    done: input.done,
    phase: input.phase,
    status: input.status,
    assemblies: countNum(input.counts, "assemblies"),
    parts,
    lists: input.lists,
    offset: input.offset,
    total: Math.max(0, input.total),
    row: Math.max(0, Math.floor(input.row ?? 0)),
  };
}

function asObject(value: unknown): Record<string, unknown> {
  if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
  if (typeof value === "string") {
    try {
      return asObject(JSON.parse(value));
    } catch {
      return {};
    }
  }
  return {};
}

function asBytes(value: unknown): Uint8Array | null {
  if (!value) return null;
  if (value instanceof Uint8Array) return value;
  if (typeof value === "string") {
    if (value.startsWith("\\x")) return Buffer.from(value.slice(2), "hex");
    try {
      return Buffer.from(value, "base64");
    } catch {
      return null;
    }
  }
  if (typeof value === "object" && value && Array.isArray((value as { data?: unknown }).data)) {
    return Uint8Array.from((value as { data: number[] }).data);
  }
  return null;
}

function cursorOf(options: Record<string, unknown>): Cursor {
  const raw = asObject(options.commit);
  const phase = raw.phase;
  const known = ["lists", "rows", "parts", "assemblies", "gvoss", "rates", "customers", "apply", "finish"];
  const ids = Array.isArray(raw.catalogListIds) ? raw.catalogListIds : [];
  const which = raw.which === "fallback" || raw.which === "catalog" ? raw.which : "preferred";
  const catalogAt = Number(raw.catalogAt);
  return {
    phase: known.includes(String(phase)) ? (phase as Cursor["phase"]) : "lists",
    offset: Number(raw.offset) || 0,
    which,
    catalogAt: catalogAt === 1 || catalogAt === 2 ? catalogAt : 0,
    preferredListId: Number(raw.preferredListId) || null,
    fallbackListId: Number(raw.fallbackListId) || null,
    catalogListIds: [Number(ids[0]) || null, Number(ids[1]) || null, Number(ids[2]) || null],
    assembliesSkipped: Number(raw.assembliesSkipped) || 0,
    row: Number(raw.row) > 0 ? Math.floor(Number(raw.row)) : 0,
    rowId: Number(raw.rowId) > 0 ? Math.floor(Number(raw.rowId)) : 0,
  };
}

/** A commit that saved the same apply cursor. Counts and phase only; no sheet text. */
export function commitNoProgressLine(input: { batchId: number; phase: string; offset: number; row: number; reason: string }): string {
  const reason = input.reason.replace(/[^a-z0-9_-]/gi, "").slice(0, 40) || "none";
  const n = (value: number) => String(Math.max(0, Math.floor(Number.isFinite(value) ? value : 0)));
  return `estimating commit batch=${n(input.batchId)} phase=${input.phase.slice(0, 20)} offset=${n(input.offset)} row=${n(input.row)} progress=0 reason=${reason}`;
}

function logNoProgress(batchId: number, cursor: Cursor, reason: string): void {
  console.info(commitNoProgressLine({ batchId, phase: cursor.phase, offset: cursor.offset, row: cursor.row, reason }));
}

function mappingIsSet(mapping: EstimatingMapping): boolean {
  return (
    mapping.preferredSheet != null ||
    mapping.fallbackSheet != null ||
    mapping.summarySheet != null ||
    mapping.ratesSheet != null ||
    mapping.customerSheet != null ||
    normalizeCatalogs(mapping.catalogs).some((slot) => slot.sheet != null)
  );
}

function uniquePartViolation(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const code = "code" in err ? String((err as { code: unknown }).code) : "";
  if (code !== "23505") return false;
  const constraint = "constraint" in err ? String((err as { constraint: unknown }).constraint) : "";
  const message = err instanceof Error ? err.message : "";
  if (constraint === "parts_user_number_idx" || constraint === "parts_user_material_number_idx" || constraint === "parts_user_assembly_number_idx") return true;
  if (message.includes("parts_user_number_idx") || message.includes("parts_user_material_number_idx") || message.includes("parts_user_assembly_number_idx")) return true;
  return message.includes("duplicate key") && message.includes("parts");
}

async function audit(q: Query, actor: ImportActor, batchId: number | null, action: string, detail: AuditDetail) {
  await q(
    `insert into shop_import_log (shop_id, batch_id, actor_id, action, detail) values ($1, $2, $3, $4, $5)`,
    [actor.shopId, batchId, actor.userId, action, auditText(batchId ?? 0, detail)],
  );
}

async function nextSeq(q: Query, batchId: number): Promise<number> {
  const rows = await q<{ n: number }>(`select coalesce(max(seq), 0)::int as n from estimating_import_undo where batch_id = $1`, [batchId]);
  return Number(rows[0]?.n ?? 0);
}

async function remember(
  q: Query,
  actor: ImportActor,
  batchId: number,
  seq: { n: number },
  action: "insert" | "update" | "delete",
  table: string,
  id: string,
  before?: unknown,
) {
  seq.n += 1;
  await q(
    `insert into estimating_import_undo (batch_id, shop_id, seq, action, entity_table, entity_id, before)
     values ($1, $2, $3, $4, $5, $6, $7)`,
    [batchId, actor.shopId, seq.n, action, table, id, before == null ? null : JSON.stringify(before)],
  );
}

function partFromRow(row: {
  id: number;
  part_number: string;
  description: string;
  unit_cost: number;
  labor_hours: number;
  manufacturer: string;
  vendor: string;
  is_assembly: boolean;
}): ExistingPart {
  return {
    id: Number(row.id),
    partNumber: row.part_number,
    description: row.description ?? "",
    unitCost: Number(row.unit_cost) || 0,
    laborHours: Number(row.labor_hours) || 0,
    manufacturer: row.manufacturer ?? "",
    vendor: row.vendor ?? "",
    isAssembly: Boolean(row.is_assembly),
  };
}

async function loadPartIndex(q: Query, shopId: string, chars: readonly string[]): Promise<PartIndex> {
  const rows = await q<{
    id: number;
    part_number: string;
    description: string;
    unit_cost: number;
    labor_hours: number;
    manufacturer: string;
    vendor: string;
    is_assembly: boolean;
  }>(
    `select id, part_number, description, unit_cost, coalesce(labor_hours, 0) as labor_hours,
            manufacturer, vendor, coalesce(is_assembly, false) as is_assembly
     from parts where user_id = $1 order by id`,
    [shopId],
  );
  const byKey = new Map<string, ExistingPart>();
  const byNumber = new Map<string, ExistingPart>();
  const byMatch = new Map<string, ExistingPart[]>();
  for (const row of rows) {
    const part = partFromRow(row);
    const key = partKey(normalizePart(part.partNumber, chars));
    if (key && !byKey.has(key)) byKey.set(key, part);
    const stored = storedPartNumber(part.partNumber);
    if (stored && !byNumber.has(stored)) byNumber.set(stored, part);
    rememberMatch(byMatch, part);
  }
  return { byKey, byNumber, byMatch };
}

function rememberMatch(byMatch: Map<string, ExistingPart[]>, part: ExistingPart) {
  if (part.isAssembly) return;
  const key = partMatchKey(part.partNumber);
  if (!key) return;
  const list = byMatch.get(key) ?? [];
  if (!list.some((row) => row.id === part.id)) list.push(part);
  byMatch.set(key, list);
}

function resolvePlain(index: PartIndex, partNumber: string, manufacturer: string) {
  return choosePartMatch(index.byMatch.get(partMatchKey(partNumber)) ?? [], { partNumber, manufacturer });
}

function notePart(index: PartIndex, key: string, part: ExistingPart) {
  const stored = storedPartNumber(part.partNumber);
  const current = (key && index.byKey.get(key)) || (stored ? index.byNumber.get(stored) : undefined);
  // A GVOSS assembly shares the part number. Member lookup still needs the plain part.
  if (part.isAssembly && current && !current.isAssembly) return;
  if (key) index.byKey.set(key, part);
  if (stored) index.byNumber.set(stored, part);
  rememberMatch(index.byMatch, part);
}

async function loadParts(q: Query, shopId: string, chars: readonly string[]): Promise<Map<string, ExistingPart>> {
  return (await loadPartIndex(q, shopId, chars)).byKey;
}

async function loadMeta(q: Query, actor: ImportActor, batchId: number): Promise<BatchMeta> {
  const rows = await q<{
    status: string;
    mapping: unknown;
    options: unknown;
    filename_sealed: string;
    created_at: string;
    summary: unknown;
  }>(
    `select status, mapping, options, filename_sealed, created_at::text, summary
     from shop_import_batches
     where id = $1 and shop_id = $2 and kind = $3`,
    [batchId, actor.shopId, KIND],
  );
  const row = rows[0];
  if (!row) throw new ImportError("That import was not found.");
  return {
    mapping: { ...emptyMapping(), ...asObject(row.mapping) } as EstimatingMapping,
    status: row.status,
    options: asObject(row.options),
    sealed: row.filename_sealed ?? "",
    createdAt: String(row.created_at ?? ""),
    summary: asObject(row.summary),
  };
}

async function loadPartRows(q: Query, shopId: string): Promise<ExistingPart[]> {
  const rows = await q<{
    id: number;
    part_number: string;
    description: string;
    unit_cost: number;
    labor_hours: number;
    manufacturer: string;
    vendor: string;
    is_assembly: boolean;
  }>(
    `select id, part_number, description, unit_cost, coalesce(labor_hours, 0) as labor_hours,
            manufacturer, vendor, coalesce(is_assembly, false) as is_assembly
     from parts where user_id = $1 order by id`,
    [shopId],
  );
  return rows.map((row) => ({
    id: Number(row.id),
    partNumber: row.part_number,
    description: row.description ?? "",
    unitCost: Number(row.unit_cost) || 0,
    laborHours: Number(row.labor_hours) || 0,
    manufacturer: row.manufacturer ?? "",
    vendor: row.vendor ?? "",
    isAssembly: Boolean(row.is_assembly),
  }));
}

async function bookFor(q: Query, actor: ImportActor, batchId: number, secret: string, retain = true): Promise<WorkBook | null> {
  const key = bookKey(actor.shopId, batchId);
  const hit = books.get(key);
  if (hit) return hit;
  const rows = await q<{ sealed: unknown }>(
    `select sealed from estimating_workbook_extract where batch_id = $1 and shop_id = $2`,
    [batchId, actor.shopId],
  );
  const sealed = asBytes(rows[0]?.sealed);
  if (!sealed?.byteLength) return null;
  const book = bookFromSealedExtract(sealed, actor.shopId, secret);
  if (retain) rememberBook(actor.shopId, batchId, book);
  return book;
}

async function modelFor(
  q: Query,
  actor: ImportActor,
  batchId: number,
  mapping: EstimatingMapping,
  secret: string,
  stable = false,
  retainBook = true,
): Promise<EstimateModel> {
  const book = await bookFor(q, actor, batchId, secret, retainBook);
  if (!book) throw new ImportError(ESTIMATING_REUPLOAD);
  const stored = { ...mapping, catalogs: normalizeCatalogs(mapping.catalogs) };
  const chosen = mappingIsSet(stored) ? stored : suggestMapping(book);
  const probe = buildEstimate(book, chosen, []);
  const existing = await loadParts(q, actor.shopId, probe.substitutes);
  // Parts this commit already inserted stay "new" so a later chunk does not
  // shrink the list and skip the part numbers that have not been written yet.
  if (stable) {
    const inserted = await q<{ entity_id: string }>(
      `select entity_id from estimating_import_undo
       where batch_id = $1 and shop_id = $2 and action = 'insert' and entity_table = 'parts'`,
      [batchId, actor.shopId],
    );
    const ids = new Set(inserted.map((row) => Number(row.entity_id)));
    if (ids.size) {
      for (const [key, part] of existing) {
        if (ids.has(part.id)) existing.delete(key);
      }
    }
  }
  return buildEstimate(book, mappingIsSet(stored) ? stored : probe.mapping, [...existing.values()]);
}

async function dropPrivate(q: Query, actor: ImportActor, batchId: number) {
  await q(`delete from estimating_workbook_hold where batch_id = $1 and shop_id = $2`, [batchId, actor.shopId]);
  await q(`delete from estimating_workbook_extract where batch_id = $1 and shop_id = $2`, [batchId, actor.shopId]);
  forgetBook(actor.shopId, batchId);
  forgetReview(actor.shopId, batchId);
}

async function dropUploads(q: Query, actor: ImportActor, batchId: number) {
  await q(
    `delete from estimating_upload_chunks where upload_id in (
       select id from estimating_upload_sessions where shop_id = $1 and batch_id = $2
     )`,
    [actor.shopId, batchId],
  );
  await q(`delete from estimating_upload_sessions where shop_id = $1 and batch_id = $2`, [actor.shopId, batchId]);
}

function countsDetail(model: EstimateModel, extra: AuditDetail = {}): AuditDetail {
  return {
    sheets: model.counts.sheets,
    assemblies: model.counts.assemblies,
    unrecognized: model.counts.unrecognized,
    partsNew: model.counts.preferredNew + model.counts.fallbackNew + model.counts.partlistNew + model.counts.specialPricingNew + model.counts.gvossNew,
    partsUpdated: model.counts.preferredUpdated + model.counts.fallbackUpdated + model.counts.partlistUpdated + model.counts.specialPricingUpdated + model.counts.gvossUpdated,
    partsUnchanged: model.counts.preferredUnchanged + model.counts.fallbackUnchanged + model.counts.partlistUnchanged + model.counts.specialPricingUnchanged + model.counts.gvossUnchanged,
    unresolved: model.counts.unresolved,
    missingPrice: model.counts.missingPrice,
    duplicates: model.counts.preferredDuplicate + model.counts.fallbackDuplicate + model.counts.partlistDuplicate + model.counts.specialPricingDuplicate + model.counts.gvossDuplicate,
    emptyAssemblies: model.counts.emptyAssemblies,
    rates: model.counts.rates,
    customerPrices: model.counts.customerPrices,
    ...extra,
  };
}

export function workbookBytesHash(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/** A staged batch for this shop whose file is the same bytes. Null when none. */
async function reuseStagedBatch(q: Query, actor: ImportActor, hash: string): Promise<number | null> {
  const tagged = await q<{ id: number }>(
    `select id from shop_import_batches
     where shop_id = $1 and kind = $2 and status = 'staged'
       and options->>'contentHash' = $3
     order by id desc
     limit 1`,
    [actor.shopId, KIND, hash],
  );
  if (tagged[0]) return Number(tagged[0].id);
  const holds = await q<{ batch_id: number; bytes: unknown }>(
    `select h.batch_id, h.bytes
     from estimating_workbook_hold h
     join shop_import_batches b on b.id = h.batch_id and b.shop_id = h.shop_id
     where h.shop_id = $1 and b.kind = $2 and b.status = 'staged'
       and coalesce(b.options->>'contentHash', '') = ''
     order by b.id desc
     limit 8`,
    [actor.shopId, KIND],
  );
  for (const row of holds) {
    const held = asBytes(row.bytes);
    if (!held || workbookBytesHash(held) !== hash) continue;
    await q(
      `update shop_import_batches
       set options = coalesce(options, '{}'::jsonb) || jsonb_build_object('contentHash', $3::text)
       where id = $1 and shop_id = $2 and status = 'staged'
         and coalesce(options->>'contentHash', '') = ''`,
      [Number(row.batch_id), actor.shopId, hash],
    );
    return Number(row.batch_id);
  }
  return null;
}

export async function stageEstimating(
  q: Query,
  tx: Tx,
  actor: ImportActor,
  input: { filename: string; bytes: Uint8Array; ext: "xlsx" | "xlsb"; secret: string },
): Promise<number> {
  assertImportAdmin(actor);
  if (input.ext !== "xlsx" && input.ext !== "xlsb") throw new ImportError("Could not read that workbook.");
  const contentHash = workbookBytesHash(input.bytes);
  const already = await reuseStagedBatch(q, actor, contentHash);
  if (already) return already;
  // The scan finishes before the parse worker starts, so the parse stall and
  // hard caps do not run while the gateway is still reading the file.
  await requireCleanUploadRetry(input.bytes);
  const templates = await q<{ mapping: unknown }>(
    `select mapping from shop_import_templates where shop_id = $1 and kind = $2 order by id desc limit 1`,
    [actor.shopId, KIND],
  );
  const saved = templates[0] ? (asObject(templates[0].mapping) as Partial<EstimatingMapping>) : null;
  const existing = await loadPartRows(q, actor.shopId);
  const parsed = await parseEstimatingOffThread({
    bytes: input.bytes,
    ext: input.ext,
    saved,
    existing,
  });
  const model = parsed.model;
  const sealed = sealFileName(input.filename.slice(0, 180), actor.shopId, input.secret);
  const extractSealed = sealBuffer(Buffer.from(parsed.gz), actor.shopId, input.secret);
  const summary = { counts: model.counts, issues: model.issues };
  const stagedId = await tx(async (qtx) => {
    await qtx(`select pg_advisory_xact_lock(hashtext($1)::bigint)`, [`${actor.shopId}:${contentHash}`]);
    const again = await reuseStagedBatch(qtx, actor, contentHash);
    if (again) return again;
    const inserted = await qtx<{ id: number }>(
      `insert into shop_import_batches
         (shop_id, kind, filename, filename_sealed, source_format, status, headers, mapping, options, row_count, summary, created_by)
       values ($1, $2, '', $3, $4, 'staged', '[]', $5, $6, $7, $8, $9)
       returning id`,
      [
        actor.shopId,
        KIND,
        sealed,
        FORMAT,
        JSON.stringify(model.mapping),
        JSON.stringify({ priceDate: model.mapping.priceDate, contentHash }),
        model.counts.sheets,
        JSON.stringify(summary),
        actor.userId,
      ],
    );
    const id = Number(inserted[0].id);
    await qtx(`insert into estimating_workbook_hold (batch_id, shop_id, ext, bytes) values ($1, $2, $3, $4)`, [
      id,
      actor.shopId,
      input.ext,
      Buffer.from(input.bytes),
    ]);
    await qtx(`insert into estimating_workbook_extract (batch_id, shop_id, sealed) values ($1, $2, $3)`, [
      id,
      actor.shopId,
      extractSealed,
    ]);
    await audit(qtx, actor, id, "staged", countsDetail(model));
    return id;
  });
  forgetReview(actor.shopId, stagedId);
  return stagedId;
}

export type EstimatingPreview = {
  batchId: number;
  status: string;
  createdAt: string;
  fileName: string;
  needsReupload: boolean;
  model: EstimateModel;
  customers: { id: string; name: string }[];
  templates: { id: number; name: string }[];
};

async function previewFrame(
  q: Query,
  actor: ImportActor,
  batchId: number,
  meta: BatchMeta,
  secret: string,
  needsReupload: boolean,
  lists = !needsReupload,
): Promise<Omit<EstimatingPreview, "model">> {
  let fileName = "";
  if (meta.sealed) {
    try {
      fileName = openFileName(meta.sealed, actor.shopId, secret);
    } catch {
      fileName = "";
    }
  }
  const customers = lists
    ? await q<{ id: string; name: string }>(
        `select id::text, name from crm_accounts where shop_id = $1 and kind = 'customer' order by name`,
        [actor.shopId],
      )
    : [];
  const templates = lists
    ? await q<{ id: number; name: string }>(
        `select id, name from shop_import_templates where shop_id = $1 and kind = $2 order by name`,
        [actor.shopId, KIND],
      )
    : [];
  return {
    batchId,
    status: meta.status,
    createdAt: meta.createdAt,
    fileName,
    needsReupload,
    customers: customers.map((row) => ({ id: row.id, name: row.name })),
    templates: templates.map((row) => ({ id: Number(row.id), name: row.name })),
  };
}

function emptyPreviewModel(meta: BatchMeta): EstimateModel {
  const shell = buildEstimate({ sheets: [] }, meta.mapping, []);
  shell.counts = overlayCounts(shell.counts, countBag(meta.summary.counts));
  return shell;
}

export async function previewEstimating(q: Query, actor: ImportActor, batchId: number, secret: string): Promise<EstimatingPreview> {
  assertImportAdmin(actor);
  const meta = await loadMeta(q, actor, batchId);
  const stamp = await extractStamp(q, actor, batchId);
  if (!stamp) {
    return {
      ...(await previewFrame(q, actor, batchId, meta, secret, meta.status === "staged" || meta.status === "committing")),
      model: emptyPreviewModel(meta),
    };
  }
  const key = previewCacheKey(actor.shopId, batchId, stamp.hash, mappingHash(meta.mapping));
  const batchKey = previewBatchKey(actor.shopId, batchId);
  const cached = previewHold.peek(key);
  if (cached) {
    return { ...(await previewFrame(q, actor, batchId, meta, secret, false)), model: cached.model };
  }
  try {
    const built = await previewHold.load({
      key,
      batchKey,
      parse: async () => {
        const gz = await loadExtractGzip(q, actor, batchId, secret);
        const parts = await loadPartRows(q, actor.shopId);
        const parsed = await reviewEstimatingOffThread({ gz, mapping: meta.mapping, existing: parts });
        let reviewBytes = PREVIEW_CACHE_BYTE_GUARD + 1;
        try {
          reviewBytes = Buffer.byteLength(JSON.stringify(parsed.review));
        } catch {
          reviewBytes = PREVIEW_CACHE_BYTE_GUARD + 1;
        }
        return { model: parsed.model, review: parsed.review, reviewBytes };
      },
    });
    // The cell grid is not kept. Later pages read the cached review.
    forgetBook(actor.shopId, batchId);
    return { ...(await previewFrame(q, actor, batchId, meta, secret, false)), model: built.model };
  } catch (err) {
    if (err instanceof ImportError && err.message === ESTIMATING_REUPLOAD) {
      return {
        ...(await previewFrame(q, actor, batchId, meta, secret, meta.status === "staged" || meta.status === "committing")),
        model: emptyPreviewModel(meta),
      };
    }
    throw err;
  }
}

/** Header-only review for the screen. A later page reads the cache instead of the workbook. */
export async function previewForScreen(
  q: Query,
  actor: ImportActor,
  batchId: number,
  secret: string,
): Promise<{ preview: Omit<EstimatingPreview, "model">; review: EstimatingReview | null }> {
  const meta = await loadMeta(q, actor, batchId);
  if (meta.status === "committing") {
    return { preview: await previewFrame(q, actor, batchId, meta, secret, false, false), review: null };
  }
  const stamp = await extractStamp(q, actor, batchId);
  if (stamp) {
    const key = previewCacheKey(actor.shopId, batchId, stamp.hash, mappingHash(meta.mapping));
    const cached = previewHold.peek(key);
    if (cached) return { preview: await previewFrame(q, actor, batchId, meta, secret, false), review: cached.review };
  }
  const preview = await previewEstimating(q, actor, batchId, secret);
  const { model, ...rest } = preview;
  if (!stamp || rest.needsReupload) return { preview: rest, review: null };
  const key = previewCacheKey(actor.shopId, batchId, stamp.hash, mappingHash(meta.mapping));
  return { preview: rest, review: previewHold.peek(key)?.review ?? reviewFromModel(model) };
}

export async function saveEstimatingMapping(
  q: Query,
  actor: ImportActor,
  batchId: number,
  mapping: EstimatingMapping,
  templateName: string | null,
  secret: string,
) {
  assertImportAdmin(actor);
  const meta = await loadMeta(q, actor, batchId);
  if (meta.status !== "staged") throw new ImportError("That import was not found.");
  const names = mapping.sheetNames ?? {};
  const clean: EstimatingMapping = {
    ...emptyMapping(),
    ...mapping,
    catalogs: normalizeCatalogs(mapping.catalogs),
    fallbackColumns: { ...emptyMapping().fallbackColumns, ...mapping.fallbackColumns },
    rateKinds: mapping.rateKinds ?? {},
    unresolved: mapping.unresolved ?? {},
    sheetNames: names,
    lineBlockLimit: lineBlockLimitOf(mapping.lineBlockLimit),
    assemblyPartConflict: assemblyConflictOf(mapping.assemblyPartConflict),
    customerId: mapping.customerId || null,
    priceDate: mapping.priceDate || null,
  };
  forgetReview(actor.shopId, batchId);
  const model = await modelFor(q, actor, batchId, clean, secret);
  await q(
    `update shop_import_batches set mapping = $3, options = $4, summary = $5 where id = $1 and shop_id = $2 and status = 'staged'`,
    [
      batchId,
      actor.shopId,
      JSON.stringify(model.mapping),
      JSON.stringify({ ...meta.options, priceDate: model.mapping.priceDate }),
      JSON.stringify({ counts: model.counts, issues: model.issues }),
    ],
  );
  const name = (templateName ?? "").trim().slice(0, 80);
  if (name) {
    const found = await q<{ id: number }>(
      `select id from shop_import_templates where shop_id = $1 and kind = $2 and lower(name) = lower($3)`,
      [actor.shopId, KIND, name],
    );
    if (found[0]) {
      await q(`update shop_import_templates set mapping = $2, source_format = $3 where id = $1 and shop_id = $4`, [
        found[0].id,
        JSON.stringify(model.mapping),
        FORMAT,
        actor.shopId,
      ]);
    } else {
      await q(
        `insert into shop_import_templates (shop_id, kind, name, source_format, mapping, created_by) values ($1, $2, $3, $4, $5, $6)`,
        [actor.shopId, KIND, name, FORMAT, JSON.stringify(model.mapping), actor.userId],
      );
    }
  }
  await audit(q, actor, batchId, "mapping", { phase: "mapping" });
}

type Shell = {
  key: string;
  partNumber: string;
  description: string;
  manufacturer: string;
  vendor: string;
  price: number;
  hours: number;
  catalogs: string[];
};

function shellsOf(model: EstimateModel): Shell[] {
  const out: Shell[] = [];
  const seenKey = new Set<string>();
  const seenNumber = new Set<string>();
  const membership = new Map<string, string[]>();
  for (const catalog of model.catalogs) {
    for (const row of catalog.rows) {
      if (row.action !== "insert") continue;
      const names = membership.get(row.key) ?? [];
      if (!names.includes(catalog.name)) names.push(catalog.name);
      membership.set(row.key, names);
    }
  }
  const add = (row: Shell) => {
    const stored = storedPartNumber(row.partNumber);
    if (!row.key || !stored || seenKey.has(row.key) || seenNumber.has(stored)) return;
    seenKey.add(row.key);
    seenNumber.add(stored);
    const catalogs = membership.get(row.key) ?? row.catalogs;
    out.push({ ...row, partNumber: stored, catalogs });
  };
  for (const catalog of model.catalogs) {
    for (const row of catalog.rows) {
      if (row.action !== "insert") continue;
      add({
        key: row.key,
        partNumber: row.partNumber,
        description: row.description || row.partNumber,
        manufacturer: row.manufacturer,
        vendor: row.vendor,
        price: row.price ?? 0,
        hours: row.hours ?? 0,
        catalogs: membership.get(row.key) ?? [catalog.name],
      });
    }
  }
  for (const row of [...model.preferred, ...model.fallback]) {
    if (row.action !== "insert") continue;
    add({
      key: row.key,
      partNumber: row.partNumber,
      description: row.description || row.partNumber,
      manufacturer: row.manufacturer,
      vendor: row.vendor,
      price: row.price ?? 0,
      hours: row.hours ?? 0,
      catalogs: [],
    });
  }
  for (const asm of model.assemblies) {
    for (const member of asm.members) {
      if (member.source !== "manual") continue;
      add({
        key: member.key,
        partNumber: member.partNumber,
        description: member.description || member.partNumber,
        manufacturer: "",
        vendor: "",
        price: 0,
        hours: 0,
        catalogs: [],
      });
    }
  }
  return out;
}

function listIdsOf(cursor: Cursor): number[] {
  return applyListOrder(cursor);
}

/** Apply one import list. A second call after status=applied does nothing. Undo restores the part rows recorded here. */
async function activateImportList(
  q: Query,
  actor: ImportActor,
  batchId: number,
  seq: { n: number },
  listId: number,
): Promise<void> {
  const head = await q<{ status: string }>(
    `select status from price_lists where id = $1 and shop_id = $2`,
    [listId, actor.shopId],
  );
  if (!head[0] || head[0].status === "applied" || head[0].status === "rejected" || head[0].status === "retired") return;
  const touched = await q<{
    id: number;
    description: string;
    unit_cost: number;
    list_price: number;
    labor_hours: number;
    is_assembly: boolean;
    catalogs: string;
  }>(
    `select p.id, p.description, p.unit_cost, p.list_price, coalesce(p.labor_hours, 0) as labor_hours,
            coalesce(p.is_assembly, false) as is_assembly, coalesce(p.catalogs, '[]') as catalogs
     from parts p
     join price_list_rows r on lower(p.part_number) = lower(btrim(r.part_number))
     where p.user_id = $1 and r.list_id = $2 and btrim(r.part_number) <> ''
       and coalesce(p.is_assembly, false) = false`,
    [actor.shopId, listId],
  );
  for (const part of touched) {
    await remember(q, actor, batchId, seq, "update", "parts", String(part.id), part);
  }
  await applyCatalogPriceList(q, listId);
  for (const part of touched) {
    const before = part.catalogs;
    if (before && before !== "[]" && before !== "") {
      await q(`update parts set catalogs = $3 where id = $1 and user_id = $2`, [part.id, actor.shopId, before]);
    }
  }
}

type ListedPart = {
  id: number;
  description: string;
  unit_cost: number;
  list_price: number;
  labor_hours: number;
  is_assembly: boolean;
  catalogs: string;
};

/** One slice of the current list. Undo is recorded once per part, before the first price write. */
async function activateImportChunk(
  q: Query,
  actor: ImportActor,
  batchId: number,
  seq: { n: number },
  listId: number,
  afterId: number,
  limit: number,
): Promise<{ lastId: number; count: number; finished: boolean }> {
  const preview = await q<{ id: number; part_number: string }>(
    `select id, part_number from price_list_rows where list_id = $1 and id > $2 order by id limit $3`,
    [listId, afterId, Math.max(1, limit) + 1],
  );
  const numbers = [...new Set(preview.slice(0, limit).map((row) => row.part_number.trim()).filter(Boolean))];
  if (numbers.length) {
    const params: unknown[] = [actor.shopId];
    const slots = numbers.map((part) => {
      params.push(part);
      return `$${params.length}`;
    });
    const touched = await q<ListedPart>(
      `select p.id, p.description, p.unit_cost, p.list_price, coalesce(p.labor_hours, 0) as labor_hours,
              coalesce(p.is_assembly, false) as is_assembly, coalesce(p.catalogs, '[]') as catalogs
       from parts p
       where p.user_id = $1 and coalesce(p.is_assembly, false) = false
         and lower(p.part_number) in (${slots.map((slot) => `lower(${slot})`).join(",")})`,
      params,
    );
    for (const part of touched) {
      const prior = await q<{ n: number }>(
        `select 1 as n from estimating_import_undo
         where batch_id = $1 and shop_id = $2 and entity_table = 'parts' and entity_id = $3
         limit 1`,
        [batchId, actor.shopId, String(part.id)],
      );
      if (!prior[0]) await remember(q, actor, batchId, seq, "update", "parts", String(part.id), part);
    }
    const chunk = await applyCatalogPriceChunk(q, listId, afterId, limit);
    for (const part of touched) {
      const before = part.catalogs;
      if (before && before !== "[]" && before !== "") {
        await q(`update parts set catalogs = $3 where id = $1 and user_id = $2`, [part.id, actor.shopId, before]);
      }
    }
    if (!chunk) return { lastId: afterId, count: 0, finished: true };
    return { lastId: chunk.lastId, count: chunk.count, finished: chunk.finished };
  }
  const chunk = await applyCatalogPriceChunk(q, listId, afterId, limit);
  if (!chunk) return { lastId: afterId, count: 0, finished: true };
  return { lastId: chunk.lastId, count: chunk.count, finished: chunk.finished };
}

async function saveCursor(q: Query, actor: ImportActor, batchId: number, options: Record<string, unknown>, cursor: Cursor) {
  await q(`update shop_import_batches set status = 'committing', options = $3 where id = $1 and shop_id = $2`, [
    batchId,
    actor.shopId,
    JSON.stringify({ ...options, commit: cursor }),
  ]);
}

async function insertPriceRows(q: Query, listId: number, rows: CatalogRow[]) {
  if (!rows.length) return;
  const params: unknown[] = [];
  const tuples = rows.map((row, i) => {
    const b = i * 13;
    params.push(
      listId,
      row.partNumber.slice(0, 120),
      (row.description || row.partNumber).slice(0, 500),
      "ea",
      row.price ?? 0,
      row.price ?? 0,
      row.manufacturer.slice(0, 200),
      "",
      row.vendor.slice(0, 200),
      "",
      row.action === "update" ? "update" : row.action === "unchanged" ? "unchanged" : "insert",
      "",
      row.hours,
    );
    return `($${b + 1},$${b + 2},$${b + 3},$${b + 4},$${b + 5},$${b + 6},$${b + 7},$${b + 8},$${b + 9},$${b + 10},$${b + 11},$${b + 12},$${b + 13})`;
  });
  await q(
    `insert into price_list_rows (
       list_id, part_number, description, uom, unit_cost, list_price, manufacturer, mfg_part, vendor, notes, action, issue, labor_hours
     ) values ${tuples.join(",")}`,
    params,
  );
}

/** Customer step or finish, and no customer was chosen. The workbook stays on disk. */
async function finishWithoutBook(
  tx: Tx,
  actor: ImportActor,
  batchId: number,
  meta: BatchMeta,
): Promise<CommitResult> {
  const next = await tx(async (qtx) => {
    const locked = await qtx<{ options: unknown; status: string; summary: unknown }>(
      `select options, status, summary from shop_import_batches where id = $1 and shop_id = $2 and kind = $3 for update`,
      [batchId, actor.shopId, KIND],
    );
    if (!locked[0]) throw new ImportError("That import was not found.");
    if (locked[0].status === "committed") {
      return { done: true, phase: "committed", status: "committed", assemblies: summaryAssemblies(locked[0].summary) };
    }
    const options = asObject(locked[0].options);
    let step = cursorOf(options);
    if (commitPhaseNeedsBook(step.phase, meta.mapping.customerId)) {
      throw new ImportError("That import was not found.");
    }
    if (step.phase === "apply") throw new ImportError("That import was not found.");
    if (step.phase === "customers") step = { ...step, phase: "finish", offset: 0 };
    const codes = await qtx<{ part_number: string }>(
      `select p.part_number
       from estimating_import_undo u
       join parts p on p.user_id = u.shop_id and p.id::text = u.entity_id
       where u.batch_id = $1 and u.shop_id = $2 and u.action = 'insert' and u.entity_table = 'parts'
         and coalesce(p.is_assembly, false)`,
      [batchId, actor.shopId],
    );
    await fillImportedEngHours(qtx, actor.shopId, codes.map((row) => row.part_number));
    await dropPrivate(qtx, actor, batchId);
    const summary = asObject(locked[0].summary);
    const counts = asObject(summary.counts);
    const issues = Array.isArray(summary.issues) ? summary.issues : [];
    await qtx(
      `update shop_import_batches
       set status = 'committed', committed_at = now(), summary = $3, options = $4, error_count = 0
       where id = $1 and shop_id = $2`,
      [batchId, actor.shopId, JSON.stringify({ counts, issues }), JSON.stringify({ ...options, commit: step })],
    );
    await audit(qtx, actor, batchId, "committed", { phase: "finish", assembliesSkipped: step.assembliesSkipped, ...countBag(counts) });
    return { done: true, phase: "finish", status: "committed", assemblies: summaryAssemblies({ counts }) };
  });
  return next;
}

type CommitLimits = {
  /** Return before activating this apply index when that list has not started. */
  stallApplyAt?: number;
  /** Runs at the start of one list apply. Index 2 is PARTLIST when three named lists are present. */
  beforeApply?: (index: number) => Promise<void> | void;
  /** Rows of the current list per slice. Defaults to APPLY_LIST_CHUNK. */
  maxApplyRows?: number;
  /** Slices per call. Defaults to the normal chunk cap, and still stops at APPLY_CALL_MS. */
  maxApplyChunks?: number;
};

async function advanceApply(
  q: Query,
  actor: ImportActor,
  batchId: number,
  seq: { n: number },
  cursor: Cursor,
  limit: number,
  beforeApply?: (index: number) => Promise<void> | void,
): Promise<{ cursor: Cursor; moved: boolean; reason: string }> {
  const order = applyListOrder(cursor);
  if (cursor.offset >= order.length) {
    return { cursor: { ...cursor, phase: "finish", offset: 0, row: 0, rowId: 0 }, moved: true, reason: "finish" };
  }
  const listId = order[cursor.offset];
  if (!listId) {
    const next = cursor.offset + 1;
    const done = next >= order.length;
    return {
      cursor: { ...cursor, phase: done ? "finish" : "apply", offset: done ? 0 : next, row: 0, rowId: 0 },
      moved: true,
      reason: "no-list",
    };
  }
  if (beforeApply) await beforeApply(cursor.offset);
  const chunk = await activateImportChunk(q, actor, batchId, seq, listId, cursor.rowId, limit);
  if (!chunk.count && chunk.lastId === cursor.rowId && !chunk.finished) {
    return { cursor, moved: false, reason: "empty" };
  }
  if (chunk.finished) {
    const next = cursor.offset + 1;
    const done = next >= order.length;
    return {
      cursor: { ...cursor, phase: done ? "finish" : "apply", offset: done ? 0 : next, row: 0, rowId: 0 },
      moved: true,
      reason: "list",
    };
  }
  return {
    cursor: { ...cursor, row: cursor.row + chunk.count, rowId: chunk.lastId },
    moved: chunk.lastId !== cursor.rowId || chunk.count > 0,
    reason: "rows",
  };
}

async function finishApplyBatch(
  q: Query,
  actor: ImportActor,
  batchId: number,
  options: Record<string, unknown>,
  cursor: Cursor,
  summary: Record<string, unknown>,
): Promise<void> {
  const counts = asObject(summary.counts);
  const issues = Array.isArray(summary.issues) ? summary.issues : [];
  const codes = await q<{ part_number: string }>(
    `select p.part_number
     from estimating_import_undo u
     join parts p on p.user_id = u.shop_id and p.id::text = u.entity_id
     where u.batch_id = $1 and u.shop_id = $2 and u.action = 'insert' and u.entity_table = 'parts'
       and coalesce(p.is_assembly, false)`,
    [batchId, actor.shopId],
  );
  await fillImportedEngHours(q, actor.shopId, codes.map((row) => row.part_number));
  await dropPrivate(q, actor, batchId);
  await q(
    `update shop_import_batches
     set status = 'committed', committed_at = now(), summary = $3, options = $4, error_count = 0
     where id = $1 and shop_id = $2`,
    [batchId, actor.shopId, JSON.stringify({ counts, issues }), JSON.stringify({ ...options, commit: cursor })],
  );
  await audit(q, actor, batchId, "committed", { phase: "finish", assembliesSkipped: cursor.assembliesSkipped, ...countBag(counts) });
}

/** Apply price lists from rows already stored. Does not open the workbook. */
async function applyEstimatingLists(
  q: Query,
  tx: Tx,
  actor: ImportActor,
  batchId: number,
  meta: BatchMeta,
  limits: CommitLimits | undefined,
): Promise<CommitResult> {
  const started = Date.now();
  const startedCursor = cursorOf(meta.options);
  let cursor = startedCursor;
  let options = meta.options;
  const summary = asObject(meta.summary);
  const counts = asObject(summary.counts);
  const limit = limits?.maxApplyRows ?? APPLY_LIST_CHUNK;
  const maxChunks = limits?.maxApplyChunks ?? CHUNKS_PER_CALL;
  let idleReason = "";
  for (let step = 0; step < maxChunks && cursor.phase === "apply"; step += 1) {
    if (limits?.stallApplyAt != null && cursor.offset === limits.stallApplyAt && cursor.rowId === 0) {
      idleReason = "stall";
      break;
    }
    if (step > 0 && Date.now() - started >= APPLY_CALL_MS) {
      idleReason = "budget";
      break;
    }
    const before = `${cursor.offset}:${cursor.rowId}`;
    cursor = await tx(async (qtx) => {
      const locked = await qtx<{ options: unknown; status: string }>(
        `select options, status from shop_import_batches where id = $1 and shop_id = $2 and kind = $3 for update`,
        [batchId, actor.shopId, KIND],
      );
      if (!locked[0]) throw new ImportError("That import was not found.");
      if (locked[0].status === "committed") return { ...cursorOf(asObject(locked[0].options)), phase: "finish" as const };
      options = asObject(locked[0].options);
      let current = cursorOf(options);
      if (current.phase !== "apply") return current;
      const seq = { n: await nextSeq(qtx, batchId) };
      const stepped = await advanceApply(qtx, actor, batchId, seq, current, limit, limits?.beforeApply);
      if (!stepped.moved) idleReason = stepped.reason;
      current = stepped.cursor;
      if (current.phase === "finish") await finishApplyBatch(qtx, actor, batchId, options, current, summary);
      else await saveCursor(qtx, actor, batchId, options, current);
      return current;
    });
    if (cursor.phase === "finish") {
      return commitReply({
        done: true,
        phase: "finish",
        status: "committed",
        counts,
        lists: listIdsOf(cursor).length,
        offset: 1,
        total: 1,
        row: 0,
      });
    }
    if (`${cursor.offset}:${cursor.rowId}` === before) break;
  }
  if (
    idleReason &&
    cursor.offset === startedCursor.offset &&
    cursor.rowId === startedCursor.rowId &&
    cursor.phase === startedCursor.phase
  ) {
    logNoProgress(batchId, cursor, idleReason);
  }
  return commitReply({
    done: false,
    phase: cursor.phase,
    status: "committing",
    counts,
    lists: Math.max(1, listIdsOf(cursor).length),
    offset: cursor.offset,
    total: Math.max(1, listIdsOf(cursor).length),
    row: cursor.row,
  });
}

export async function commitEstimating(
  q: Query,
  tx: Tx,
  actor: ImportActor,
  batchId: number,
  secret: string,
  limits?: CommitLimits,
): Promise<CommitResult> {
  assertImportAdmin(actor);
  forgetReview(actor.shopId, batchId);
  const meta = await loadMeta(q, actor, batchId);
  if (meta.status === "committed" || meta.status === "undone" || meta.status === "discarded") {
    return {
      done: true,
      phase: meta.status === "committed" ? "committed" : meta.status,
      status: meta.status,
      assemblies: meta.status === "committed" ? summaryAssemblies(meta.summary) : 0,
    };
  }
  if (meta.status !== "staged" && meta.status !== "committing") throw new ImportError("That import was not found.");
  const ahead = cursorOf(meta.options);
  if (ahead.phase === "apply") return applyEstimatingLists(q, tx, actor, batchId, meta, limits);
  if (!commitPhaseNeedsBook(ahead.phase, meta.mapping.customerId)) {
    return finishWithoutBook(tx, actor, batchId, meta);
  }
  const model = await modelFor(q, actor, batchId, meta.mapping, secret, true);
  const block = blockingIssue(model);
  if (block && meta.status === "staged") throw new ImportError("The import needs a choice before it can be saved.");
  if (model.mapping.customerId) {
    const ok = await q<{ id: string }>(
      `select id::text from crm_accounts where id = $1 and shop_id = $2 and kind = 'customer'`,
      [model.mapping.customerId, actor.shopId],
    );
    if (!ok[0] && meta.status === "staged") throw new ImportError("The import needs a choice before it can be saved.");
  }
  const preferredRows = priceListRows(model.preferred);
  const fallbackRows = priceListRows(model.fallback);
  const catalogRows = NAMED_CATALOGS.map((name) => model.catalogs.find((catalog) => catalog.name === name)?.rows ?? []);
  const catalogPacks = catalogRows.map((rows) => priceListRows(rows));
  /** A mapped catalog with a new or changed row gets its own list, even when the price cell is blank. */
  const catalogOpen = catalogRows.map((rows) => rows.some((row) => row.action === "insert" || row.action === "update"));
  const shells = shellsOf(model);
  const assemblyNumbers = new Set<string>();
  for (const asm of model.assemblies) {
    const stored = storedPartNumber(asm.code);
    if (stored) assemblyNumbers.add(stored);
  }
  let cursor = cursorOf(meta.options);
  let options = meta.options;
  const started = Date.now();
  for (let step = 0; step < CHUNKS_PER_CALL && cursor.phase !== "finish"; step += 1) {
    if (commitBudgetStop(cursor.phase, step, Date.now() - started, CALL_BUDGET_MS)) break;
    if (cursor.phase === "apply" && step > 0 && Date.now() - started >= APPLY_CALL_MS) break;
    // which=preferred and catalogAt=0 are the handoff. They do not mean apply is done.
    // Stop before a list a test is holding, and only when that list has not started.
    if (limits?.stallApplyAt != null && cursor.phase === "apply" && cursor.offset === limits.stallApplyAt && cursor.rowId === 0) break;
    let next: Cursor;
    try {
      next = await tx(async (qtx) => {
      const locked = await qtx<{ options: unknown; status: string }>(
        `select options, status from shop_import_batches where id = $1 and shop_id = $2 and kind = $3 for update`,
        [batchId, actor.shopId, KIND],
      );
      if (!locked[0]) throw new ImportError("That import was not found.");
      options = asObject(locked[0].options);
      cursor = cursorOf(options);
      const seq = { n: await nextSeq(qtx, batchId) };
      const make = async (catalog: string, filename: string) => {
        const rows = await qtx<{ id: number }>(
          `insert into price_lists (shop_id, owner_user_id, catalog, filename, status, created_by, price_date, import_batch_id)
           values ($1, $1, $2, $3, 'pending', $4, $5, $6) returning id`,
          [actor.shopId, catalog, filename, actor.userId, model.mapping.priceDate, batchId],
        );
        const id = Number(rows[0].id);
        await remember(qtx, actor, batchId, seq, "insert", "price_lists", String(id));
        return id;
      };
      if (cursor.phase === "lists") {
        if (!cursor.preferredListId && preferredRows.length) cursor.preferredListId = await make("Material", "Preferred parts");
        if (!cursor.fallbackListId && fallbackRows.length) cursor.fallbackListId = await make("Material", "Fallback parts");
        const catalogListIds = [...cursor.catalogListIds] as [number | null, number | null, number | null];
        for (let i = 0; i < NAMED_CATALOGS.length; i += 1) {
          const name = NAMED_CATALOGS[i]!;
          if (!catalogListIds[i] && catalogOpen[i]) catalogListIds[i] = await make(name, name);
        }
        cursor = { ...cursor, catalogListIds, phase: "rows", which: "preferred", offset: 0 };
      } else if (cursor.phase === "rows") {
        const pack = cursor.which === "preferred"
          ? preferredRows
          : cursor.which === "fallback"
            ? fallbackRows
            : catalogPacks[cursor.catalogAt] ?? [];
        let listId = cursor.which === "preferred"
          ? cursor.preferredListId
          : cursor.which === "fallback"
            ? cursor.fallbackListId
            : cursor.catalogListIds[cursor.catalogAt] ?? null;
        if (cursor.which === "catalog" && !listId && catalogOpen[cursor.catalogAt]) {
          const name = NAMED_CATALOGS[cursor.catalogAt]!;
          const ids = [...cursor.catalogListIds] as [number | null, number | null, number | null];
          ids[cursor.catalogAt] = await make(name, name);
          cursor = { ...cursor, catalogListIds: ids };
          listId = ids[cursor.catalogAt];
        }
        const slice = pack.slice(cursor.offset, cursor.offset + ESTIMATING_CHUNK_ROWS);
        if (listId && slice.length) await insertPriceRows(qtx, listId, slice);
        const offset = cursor.offset + slice.length;
        if (offset >= pack.length) {
          cursor = cursor.which === "preferred"
            ? { ...cursor, which: "fallback", offset: 0 }
            : cursor.which === "fallback"
              ? { ...cursor, which: "catalog", catalogAt: 0, offset: 0 }
              : cursor.catalogAt < NAMED_CATALOGS.length - 1
                ? { ...cursor, catalogAt: cursor.catalogAt + 1, offset: 0 }
                : { ...cursor, phase: "parts", offset: 0 };
        } else cursor = { ...cursor, offset };
      } else if (cursor.phase === "parts") {
        const slice = shells.slice(cursor.offset, cursor.offset + 200);
        const index = await loadPartIndex(qtx, actor.shopId, model.substitutes);
        for (const shell of slice) {
          const stored = storedPartNumber(shell.partNumber);
          if (!stored || index.byNumber.has(stored) || index.byKey.has(shell.key)) continue;
          const matched = resolvePlain(index, stored, shell.manufacturer);
          if (matched.status !== "none") continue;
          const inserted = await qtx<{ id: number }>(
            `insert into parts (
               user_id, part_number, description, part_type, section, manufacturer, vendor, uom, unit,
               unit_cost, list_price, notes, active, is_assembly, labor_hours, price_updated_at, source_format, catalogs
             ) values (
               $1, $2, $3, crok_guess_part_type($2, $3, $4, ''), crok_guess_part_type($2, $3, $4, ''), $4, $5, 'ea', 'ea',
               $6, $6, '', true, false, $7, $8, $9, $10
             ) returning id`,
            [
              actor.shopId,
              stored,
              shell.description.slice(0, 500),
              shell.manufacturer.slice(0, 200),
              shell.vendor.slice(0, 200),
              shell.price,
              shell.hours,
              model.mapping.priceDate ? `${model.mapping.priceDate}T12:00:00.000Z` : null,
              FORMAT,
              JSON.stringify(shell.catalogs.filter((name) => (NAMED_CATALOGS as readonly string[]).includes(name))),
            ],
          );
          const id = Number(inserted[0].id);
          await stampPartOffice(qtx, id, actor.shopId, actor.userId);
          await remember(qtx, actor, batchId, seq, "insert", "parts", String(id));
          notePart(index, shell.key, {
            id,
            partNumber: stored,
            description: shell.description,
            unitCost: shell.price,
            laborHours: shell.hours,
            manufacturer: shell.manufacturer,
            vendor: shell.vendor,
            isAssembly: false,
          });
        }
        const offset = cursor.offset + slice.length;
        cursor = offset >= shells.length ? { ...cursor, phase: "assemblies", offset: 0 } : { ...cursor, offset };
      } else if (cursor.phase === "assemblies") {
        const slice = model.assemblies.slice(cursor.offset, cursor.offset + 8);
        const index = await loadPartIndex(qtx, actor.shopId, model.substitutes);
        let skipped = 0;
        const promote = assemblyConflictOf(model.mapping.assemblyPartConflict) === "promote";
        for (const asm of slice) {
          if (asm.commitSkip || asm.unitPrice == null) {
            skipped += 1;
            continue;
          }
          const shopHours = shopHoursFromTemplate(asm.templateHours ?? []);
          const stored = storedPartNumber(asm.code);
          const existing = stored ? index.byNumber.get(stored) : undefined;
          const listed = stored ? catalogsListingCode(model, stored) : [];
          // A number on PARTLIST, SpecialPricing, or GVOSS stays a plain part.
          // The assembly is a second row. Promote still folds a stray collision.
          const keepMaterial = Boolean(existing && !existing.isAssembly && listed.length > 0);
          if (!stored || (existing && !existing.isAssembly && !promote && !keepMaterial)) {
            skipped += 1;
            continue;
          }
          const convert = Boolean(existing && !existing.isAssembly && promote && !keepMaterial);
          let assemblyId = existing && (existing.isAssembly || convert) ? existing.id : 0;
          if (assemblyId) {
            const before = await qtx<Record<string, unknown>>(
              `select description, unit_cost, list_price, labor_hours, coalesce(is_assembly, false) as is_assembly, catalogs
               from parts where id = $1 and user_id = $2`,
              [assemblyId, actor.shopId],
            );
            const members = await qtx<Record<string, unknown>>(
              `select id, user_id, assembly_id, component_id, qty, source_format, customer_supplied, group_label
               from assembly_members where assembly_id = $1 and user_id = $2`,
              [assemblyId, actor.shopId],
            );
            for (const member of members) {
              await remember(qtx, actor, batchId, seq, "delete", "assembly_members", String(member.id), member);
            }
            if (members.length) {
              await qtx(`delete from assembly_members where assembly_id = $1 and user_id = $2`, [assemblyId, actor.shopId]);
            }
            await remember(qtx, actor, batchId, seq, "update", "parts", String(assemblyId), before[0] ?? {});
            const prior = String(before[0]?.description ?? "");
            const fromSheet = (asm.description || asm.code).slice(0, 500);
            const description =
              fromSheet.trim() === "L" && usableAssemblyDescription(prior) ? usableAssemblyDescription(prior) : fromSheet;
            await qtx(
              `update parts set description = $3, unit_cost = $4, list_price = $4, labor_hours = $5, is_assembly = true, source_format = $6
               where id = $1 and user_id = $2`,
              [assemblyId, actor.shopId, description, asm.unitPrice, shopHours, FORMAT],
            );
            if (existing) existing.isAssembly = true;
          } else {
            const inserted = await qtx<{ id: number }>(
              `insert into parts (
                 user_id, part_number, description, part_type, section, manufacturer, vendor, uom, unit,
                 unit_cost, list_price, notes, active, is_assembly, labor_hours, source_format, catalogs
               ) values (
                 $1, $2, $3, 'Assembly', 'Assembly', 'Assembly', 'Internal', 'ea', 'ea',
                 $4, $4, '', true, true, $5, $6, '[]'
               ) returning id`,
              [actor.shopId, stored, (asm.description || asm.code).slice(0, 500), asm.unitPrice, shopHours, FORMAT],
            );
            assemblyId = Number(inserted[0].id);
            await stampPartOffice(qtx, assemblyId, actor.shopId, actor.userId);
            await remember(qtx, actor, batchId, seq, "insert", "parts", String(assemblyId));
            notePart(index, partKey(normalizePart(stored, model.substitutes)), {
              id: assemblyId,
              partNumber: stored,
              description: (asm.description || asm.code).slice(0, 500),
              unitCost: asm.unitPrice,
              laborHours: shopHours,
              manufacturer: "Assembly",
              vendor: "Internal",
              isAssembly: true,
            });
          }
          for (const member of asm.members) {
            const memberStored = storedPartNumber(member.partNumber);
            // Kits hold parts. A member that is itself an assembly stays its own assembly.
            if (memberStored && assemblyNumbers.has(memberStored)) continue;
            const resolved = memberStored ? resolvePlain(index, memberStored, member.manufacturer) : { status: "none" as const };
            if (resolved.status === "ambiguous") continue;
            let component =
              (resolved.status === "one" ? resolved.part : undefined) ??
              index.byKey.get(member.key) ??
              (memberStored ? index.byNumber.get(memberStored) : undefined) ??
              (await loadParts(qtx, actor.shopId, model.substitutes)).get(member.key);
            if (component?.isAssembly && memberStored) {
              const plain = await qtx<{
                id: number;
                part_number: string;
                description: string;
                unit_cost: number;
                labor_hours: number;
                manufacturer: string;
                vendor: string;
              }>(
                `select id, part_number, description, unit_cost, coalesce(labor_hours, 0) as labor_hours, manufacturer, vendor
                 from parts
                 where user_id = $1 and part_number = $2 and coalesce(is_assembly, false) = false
                 limit 1`,
                [actor.shopId, memberStored],
              );
              component = plain[0]
                ? {
                    id: Number(plain[0].id),
                    partNumber: plain[0].part_number,
                    description: plain[0].description ?? "",
                    unitCost: Number(plain[0].unit_cost) || 0,
                    laborHours: Number(plain[0].labor_hours) || 0,
                    manufacturer: plain[0].manufacturer ?? "",
                    vendor: plain[0].vendor ?? "",
                    isAssembly: false,
                  }
                : undefined;
            }
            if (!component || component.isAssembly || component.id === assemblyId) continue;
            const sheetText = usableAssemblyDescription(member.sheetDescription ?? "");
            if (sheetText) {
              const prior = await qtx<{ description: string }>(
                `select description from parts
                  where id = $1 and user_id = $2 and coalesce(is_assembly, false) = false`,
                [component.id, actor.shopId],
              );
              const stored = prior[0]?.description ?? "";
              const blank = !stored.trim() || stored.trim() === "L" || descriptionMatchesPart(stored, member.partNumber);
              if (prior[0] && blank && stored.trim() !== sheetText) {
                await remember(qtx, actor, batchId, seq, "update", "parts", String(component.id), { description: stored });
                await qtx(
                  `update parts set description = $3
                    where id = $1 and user_id = $2 and coalesce(is_assembly, false) = false
                      and (
                        btrim(description) = ''
                        or btrim(description) = 'L'
                        or lower(regexp_replace(btrim(description), '[[:space:]_]+', '', 'g'))
                           = lower(regexp_replace(btrim(part_number), '[[:space:]_]+', '', 'g'))
                      )`,
                  [component.id, actor.shopId, sheetText],
                );
              }
            }
            const row = await qtx<{ id: number }>(
              `insert into assembly_members (user_id, assembly_id, component_id, qty, source_format, customer_supplied, group_label)
               values ($1, $2, $3, $4, $5, $6, $7) returning id`,
              [actor.shopId, assemblyId, component.id, member.qty, FORMAT, member.customerSupplied, member.block.slice(0, 40)],
            );
            await remember(qtx, actor, batchId, seq, "insert", "assembly_members", String(row[0].id));
          }
          if (assemblyId) {
            await savePartTemplateHours(qtx, actor.shopId, assemblyId, asm.templateHours ?? []);
            const names = new Set(listed);
            if (model.catalogs.some((slot) => slot.name === GVOSS_CATALOG && slot.sheet != null)) names.add(GVOSS_CATALOG);
            for (const name of names) {
              await attachPartCatalog(qtx, actor.shopId, assemblyId, name, asm.unitPrice, asm.unitPrice);
            }
            const gvossAt = NAMED_CATALOGS.indexOf(GVOSS_CATALOG);
            const gvossListId = gvossAt >= 0 ? cursor.catalogListIds[gvossAt] : null;
            if (gvossListId) {
              const have = await qtx<{ n: number }>(
                `select count(*)::int as n from price_list_rows where list_id = $1 and lower(part_number) = lower($2)`,
                [gvossListId, stored],
              );
              if (!Number(have[0]?.n)) {
                await insertPriceRows(qtx, gvossListId, [{
                  key: partKey(normalizePart(stored, model.substitutes)),
                  partNumber: stored,
                  description: asm.description || asm.code,
                  manufacturer: "Assembly",
                  vendor: "Internal",
                  price: asm.unitPrice,
                  hours: shopHours,
                  priceDate: model.mapping.priceDate,
                  action: "unchanged",
                  list: GVOSS_CATALOG,
                  hidden: false,
                }]);
              }
            }
          }
        }
        const offset = cursor.offset + slice.length;
        cursor = {
          ...cursor,
          assembliesSkipped: cursor.assembliesSkipped + skipped,
          phase: offset >= model.assemblies.length ? "gvoss" : "assemblies",
          offset: offset >= model.assemblies.length ? 0 : offset,
        };
      } else if (cursor.phase === "gvoss") {
        const rows = gvossAssemblyRows(model);
        const slice = rows.slice(cursor.offset, cursor.offset + 200);
        for (const row of slice) {
          await ensureGvossAssembly(
            qtx,
            actor.shopId,
            {
              partNumber: row.partNumber,
              description: row.description,
              price: row.price ?? 0,
              hours: row.hours ?? 0,
              manufacturer: row.manufacturer,
              vendor: row.vendor,
            },
            async (action, table, id, before) => {
              await remember(qtx, actor, batchId, seq, action, table, id, before);
            },
          );
        }
        const offset = cursor.offset + slice.length;
        cursor = offset >= rows.length ? { ...cursor, phase: "rates", offset: 0 } : { ...cursor, offset };
      } else if (cursor.phase === "rates") {
        const when = model.mapping.priceDate;
        if (when) {
          for (const rate of model.rates) {
            const prior = await qtx<{ id: number; label: string; kind: string; value: string }>(
              `select id, label, kind, value::text from estimating_rates where shop_id = $1 and effective_date = $2 and sort_order = $3`,
              [actor.shopId, when, rate.row],
            );
            if (prior[0]) {
              await remember(qtx, actor, batchId, seq, "update", "estimating_rates", String(prior[0].id), prior[0]);
              await qtx(
                `update estimating_rates set label = $2, kind = $3, value = $4, batch_id = $5, updated_at = now() where id = $1 and shop_id = $6`,
                [prior[0].id, rate.label.slice(0, 120), rate.kind, rate.value, batchId, actor.shopId],
              );
            } else {
              const inserted = await qtx<{ id: number }>(
                `insert into estimating_rates (shop_id, label, kind, value, effective_date, sort_order, batch_id)
                 values ($1, $2, $3, $4, $5, $6, $7) returning id`,
                [actor.shopId, rate.label.slice(0, 120), rate.kind, rate.value, when, rate.row, batchId],
              );
              await remember(qtx, actor, batchId, seq, "insert", "estimating_rates", String(inserted[0].id));
            }
          }
        }
        cursor = { ...cursor, ...commitAfterRates() };
        if (!model.mapping.customerId || model.customerPrices.length === 0) {
          cursor = { ...cursor, phase: "apply", offset: 0, row: 0, rowId: 0 };
        }
      } else if (cursor.phase === "customers") {
        const customerId = model.mapping.customerId;
        if (customerId) {
          const slice = model.customerPrices.slice(cursor.offset, cursor.offset + ESTIMATING_CHUNK_ROWS);
          const have = await loadParts(qtx, actor.shopId, model.substitutes);
          for (const price of slice) {
            const part = have.get(price.key);
            const prior = await qtx<{ id: number; raw_cost: number; misc_cost: number; markup: number; part_id: number | null; price_date: string | null }>(
              `select id, raw_cost, misc_cost, markup, part_id, price_date::text
               from customer_part_prices where shop_id = $1 and customer_id = $2 and lower(part_key) = lower($3)`,
              [actor.shopId, customerId, price.partNumber.slice(0, 120)],
            );
            if (prior[0]) {
              await remember(qtx, actor, batchId, seq, "update", "customer_part_prices", String(prior[0].id), prior[0]);
              await qtx(
                `update customer_part_prices
                 set part_id = $2, raw_cost = $3, misc_cost = $4, markup = $5, price_date = $6, batch_id = $7, updated_at = now()
                 where id = $1 and shop_id = $8`,
                [prior[0].id, part && !part.isAssembly ? part.id : null, price.raw, price.misc, price.markup, model.mapping.priceDate, batchId, actor.shopId],
              );
            } else {
              const inserted = await qtx<{ id: number }>(
                `insert into customer_part_prices (shop_id, customer_id, part_id, part_key, raw_cost, misc_cost, markup, price_date, batch_id)
                 values ($1, $2, $3, $4, $5, $6, $7, $8, $9) returning id`,
                [
                  actor.shopId,
                  customerId,
                  part && !part.isAssembly ? part.id : null,
                  price.partNumber.slice(0, 120),
                  price.raw,
                  price.misc,
                  price.markup,
                  model.mapping.priceDate,
                  batchId,
                ],
              );
              await remember(qtx, actor, batchId, seq, "insert", "customer_part_prices", String(inserted[0].id));
            }
          }
          const offset = cursor.offset + slice.length;
          cursor = offset >= model.customerPrices.length ? { ...cursor, phase: "apply", which: "preferred", offset: 0, row: 0, rowId: 0 } : { ...cursor, offset };
        } else cursor = { ...cursor, phase: "apply", which: "preferred", offset: 0, row: 0, rowId: 0 };
      } else if (cursor.phase === "apply") {
        // Same chunked apply as a resume. which and catalogAt stay at the handoff.
        const stepped = await advanceApply(
          qtx,
          actor,
          batchId,
          seq,
          cursor,
          limits?.maxApplyRows ?? APPLY_LIST_CHUNK,
          limits?.beforeApply,
        );
        cursor = stepped.cursor;
      }
      if (cursor.phase === "finish") {
        await fillImportedEngHours(qtx, actor.shopId, model.assemblies.map((asm) => asm.code));
        await dropPrivate(qtx, actor, batchId);
        await qtx(
          `update shop_import_batches
           set status = 'committed', committed_at = now(), summary = $3, options = $4, error_count = 0
           where id = $1 and shop_id = $2`,
          [batchId, actor.shopId, JSON.stringify({ counts: model.counts, issues: model.issues }), JSON.stringify({ ...options, commit: cursor })],
        );
        await audit(qtx, actor, batchId, "committed", countsDetail(model, { phase: "finish", assembliesSkipped: cursor.assembliesSkipped }));
      } else {
        await saveCursor(qtx, actor, batchId, options, cursor);
      }
      return cursor;
    });
    } catch (err) {
      if (!uniquePartViolation(err)) throw err;
      await audit(
        q,
        actor,
        batchId,
        "failed",
        countsDetail(model, { phase: "conflict", errorType: "conflict", assembliesSkipped: cursor.assembliesSkipped }),
      ).catch(() => undefined);
      throw new ImportError(ESTIMATING_PART_CONFLICT);
    }
    cursor = next;
    if (cursor.phase === "finish") {
      return commitReply({
        done: true,
        phase: "finish",
        status: "committed",
        counts: model.counts,
        lists: listIdsOf(cursor).length,
        offset: 1,
        total: 1,
        row: 0,
      });
    }
  }
  let total = 1;
  if (cursor.phase === "parts") total = shells.length;
  else if (cursor.phase === "assemblies") total = model.assemblies.length;
  else if (cursor.phase === "gvoss") total = gvossAssemblyRows(model).length;
  else if (cursor.phase === "customers") total = model.customerPrices.length;
  else if (cursor.phase === "apply") total = Math.max(1, listIdsOf(cursor).length);
  else if (cursor.phase === "rows") {
    const pack = cursor.which === "preferred" ? preferredRows : cursor.which === "fallback" ? fallbackRows : catalogPacks[cursor.catalogAt] ?? [];
    total = pack.length;
  }
  return commitReply({
    done: false,
    phase: cursor.phase,
    status: "committing",
    counts: model.counts,
    lists: listIdsOf(cursor).length,
    offset: cursor.offset,
    total,
    row: cursor.row,
  });
}

async function restoreRow(q: Query, actor: ImportActor, table: string, id: string, before: Record<string, unknown>) {
  if (table === "parts") {
    const flag = Object.prototype.hasOwnProperty.call(before, "is_assembly") ? Boolean(before.is_assembly) : null;
    if (flag == null) {
      await q(
        `update parts set description = $3, unit_cost = $4, list_price = $5, labor_hours = $6 where id = $1 and user_id = $2`,
        [id, actor.shopId, before.description ?? "", Number(before.unit_cost) || 0, Number(before.list_price) || 0, Number(before.labor_hours) || 0],
      );
    } else {
      await q(
        `update parts set description = $3, unit_cost = $4, list_price = $5, labor_hours = $6, is_assembly = $7 where id = $1 and user_id = $2`,
        [id, actor.shopId, before.description ?? "", Number(before.unit_cost) || 0, Number(before.list_price) || 0, Number(before.labor_hours) || 0, flag],
      );
    }
    if (typeof before.catalogs === "string") {
      await q(`update parts set catalogs = $3 where id = $1 and user_id = $2`, [id, actor.shopId, before.catalogs]);
      await q(
        `delete from catalog_prices
         where shop_id = $2 and part_id = $1
           and not (catalog_name = any(crok_catalog_names($3)))`,
        [id, actor.shopId, before.catalogs],
      );
    }
  } else if (table === "assembly_members") {
    await q(
      `insert into assembly_members (id, user_id, assembly_id, component_id, qty, source_format, customer_supplied, group_label)
       values ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        id,
        actor.shopId,
        before.assembly_id,
        before.component_id,
        Number(before.qty) || 0,
        before.source_format ?? FORMAT,
        Boolean(before.customer_supplied),
        String(before.group_label ?? "").slice(0, 40),
      ],
    );
  } else if (table === "estimating_rates") {
    await q(`update estimating_rates set label = $3, kind = $4, value = $5 where id = $1 and shop_id = $2`, [
      id,
      actor.shopId,
      before.label,
      before.kind,
      before.value,
    ]);
  } else if (table === "customer_part_prices") {
    await q(
      `update customer_part_prices set raw_cost = $3, misc_cost = $4, markup = $5, part_id = $6, price_date = $7 where id = $1 and shop_id = $2`,
      [id, actor.shopId, Number(before.raw_cost) || 0, Number(before.misc_cost) || 0, Number(before.markup) || 0, before.part_id, before.price_date],
    );
  }
}

async function blockedUndoIds(q: Query, shopId: string, ids: number[]): Promise<Set<number>> {
  if (!ids.length) return new Set();
  const rows = await q<{ id: number }>(
    `select b.id
     from shop_import_batches b
     where b.shop_id = $1 and b.kind = $2 and b.id = any($3::bigint[])
       and (
         exists (
           select 1 from price_lists l
           where l.shop_id = b.shop_id and l.import_batch_id = b.id and l.status = 'retired'
         )
         or exists (
           select 1
           from estimating_import_undo mine
           join assembly_members m
             on m.user_id = mine.shop_id
            and (m.component_id::text = mine.entity_id or m.assembly_id::text = mine.entity_id)
           where mine.batch_id = b.id
             and mine.shop_id = b.shop_id
             and mine.action = 'insert'
             and mine.entity_table = 'parts'
             and not exists (
               select 1 from estimating_import_undo own
               where own.batch_id = mine.batch_id
                 and own.shop_id = mine.shop_id
                 and own.action = 'insert'
                 and own.entity_table = 'assembly_members'
                 and own.entity_id = m.id::text
             )
         )
         or exists (
           select 1
           from estimating_import_undo mine
           join estimating_import_undo later
             on later.shop_id = mine.shop_id
            and later.batch_id <> mine.batch_id
            and later.entity_table = 'parts'
            and later.entity_id = mine.entity_id
            and later.action = 'update'
           join shop_import_batches lb
             on lb.id = later.batch_id
            and lb.shop_id = mine.shop_id
            and lb.kind = b.kind
            and lb.status in ('committed', 'committing')
            and (lb.created_at, lb.id) > (b.created_at, b.id)
           where mine.batch_id = b.id
             and mine.shop_id = b.shop_id
             and mine.action = 'insert'
             and mine.entity_table = 'parts'
         )
       )`,
    [shopId, KIND, ids],
  );
  return new Set(rows.map((row) => Number(row.id)));
}

async function newestCommittedId(q: Query, shopId: string): Promise<number | null> {
  const rows = await q<{ id: number }>(
    `select id from shop_import_batches
     where shop_id = $1 and kind = $2 and status = 'committed'
     order by created_at desc, id desc
     limit 1`,
    [shopId, KIND],
  );
  return rows[0] ? Number(rows[0].id) : null;
}

async function removableHistoryIds(q: Query, shopId: string): Promise<number[]> {
  const rows = await q<{ id: number }>(
    `select b.id from shop_import_batches b where ${HISTORY_REMOVABLE_SQL} order by b.id`,
    [shopId, KIND],
  );
  return rows.map((row) => Number(row.id));
}

async function historyBlockMessage(q: Query, actor: ImportActor, batchId: number, status: string): Promise<string> {
  if (status === "staged" || status === "committing") return HISTORY_OPEN;
  if (status !== "committed") return "That import was not found.";
  if ((await newestCommittedId(q, actor.shopId)) === batchId) return HISTORY_KEEP;
  const live = await q<{ n: number }>(
    `select 1 as n from price_lists
     where shop_id = $1 and import_batch_id = $2 and status in ${LIVE_LIST_SQL}
     limit 1`,
    [actor.shopId, batchId],
  );
  if (live[0]) return HISTORY_RETIRE_FIRST;
  return "That import was not found.";
}

/** Batch history only. Parts, lists, members, catalog prices, and hours stay. */
async function deleteEstimatingHistory(q: Query, actor: ImportActor, ids: number[]): Promise<number> {
  if (!ids.length) return 0;
  await q(
    `delete from estimating_upload_chunks
     where upload_id in (
       select id from estimating_upload_sessions where shop_id = $1 and batch_id = any($2::bigint[])
     )`,
    [actor.shopId, ids],
  );
  await q(
    `delete from estimating_upload_sessions where shop_id = $1 and batch_id = any($2::bigint[])`,
    [actor.shopId, ids],
  );
  await q(`delete from shop_import_log where shop_id = $1 and batch_id = any($2::bigint[])`, [actor.shopId, ids]);
  const gone = await q<{ id: number }>(
    `delete from shop_import_batches
     where shop_id = $1 and kind = $2 and id = any($3::bigint[])
     returning id`,
    [actor.shopId, KIND, ids],
  );
  return gone.length;
}

/**
 * Older committed import, after a newer committed import is the live one.
 * Applied, pending, and approved lists on that older batch leave the live picture.
 * Parts, hours, catalog prices, members, and the undo log stay where they are.
 */
export async function retireStaleEstimatingLists(
  _q: Query,
  tx: Tx,
  actor: ImportActor,
  batchId: number,
): Promise<{ retired: number }> {
  assertImportAdmin(actor);
  return tx(async (qtx) => {
    const locked = await qtx<{ status: string }>(
      `select status from shop_import_batches where id = $1 and shop_id = $2 and kind = $3 for update`,
      [batchId, actor.shopId, KIND],
    );
    if (!locked[0] || locked[0].status !== "committed") throw new ImportError("That import was not found.");
    const newer = await qtx<{ id: number }>(
      `select id from shop_import_batches
       where shop_id = $1 and kind = $2 and status = 'committed'
         and (created_at, id) > (
           select created_at, id from shop_import_batches where id = $3 and shop_id = $1
         )
       limit 1`,
      [actor.shopId, KIND, batchId],
    );
    if (!newer[0]) throw new ImportError(RETIRE_NEEDS_NEWER);
    const updated = await qtx<{ id: number }>(
      `update price_lists
       set status = 'retired'
       where shop_id = $1 and import_batch_id = $2 and status in ${LIVE_LIST_SQL}
       returning id`,
      [actor.shopId, batchId],
    );
    if (updated.length) await audit(qtx, actor, batchId, "retired", { phase: "retire" });
    return { retired: updated.length };
  });
}

/** One discarded, undone, failed, or already-retired older batch. Not the live import. */
export async function removeEstimatingHistory(_q: Query, tx: Tx, actor: ImportActor, batchId: number): Promise<void> {
  assertImportAdmin(actor);
  await tx(async (qtx) => {
    const locked = await qtx<{ status: string }>(
      `select status from shop_import_batches where id = $1 and shop_id = $2 and kind = $3 for update`,
      [batchId, actor.shopId, KIND],
    );
    if (!locked[0]) throw new ImportError("That import was not found.");
    const allowed = await removableHistoryIds(qtx, actor.shopId);
    if (!allowed.includes(batchId)) throw new ImportError(await historyBlockMessage(qtx, actor, batchId, locked[0].status));
    await deleteEstimatingHistory(qtx, actor, [batchId]);
    await audit(qtx, actor, batchId, "removed", { phase: "remove" });
  });
}

/** Every batch the desk is allowed to drop. The live committed import stays. */
export async function clearEstimatingHistory(_q: Query, tx: Tx, actor: ImportActor): Promise<{ removed: number }> {
  assertImportAdmin(actor);
  return tx(async (qtx) => {
    const ids = await removableHistoryIds(qtx, actor.shopId);
    if (!ids.length) return { removed: 0 };
    await qtx(`select id from shop_import_batches where shop_id = $1 and id = any($2::bigint[]) for update`, [actor.shopId, ids]);
    const again = new Set(await removableHistoryIds(qtx, actor.shopId));
    const pick = ids.filter((id) => again.has(id));
    const removed = await deleteEstimatingHistory(qtx, actor, pick);
    if (removed) await audit(qtx, actor, null, "removed", { phase: "remove" });
    return { removed };
  });
}

async function deleteRow(q: Query, actor: ImportActor, table: string, id: string) {
  if (table === "price_lists") await q(`delete from price_lists where id = $1 and shop_id = $2`, [id, actor.shopId]);
  else if (table === "parts") await q(`delete from parts where id = $1 and user_id = $2`, [id, actor.shopId]);
  else if (table === "assembly_members") await q(`delete from assembly_members where id = $1 and user_id = $2`, [id, actor.shopId]);
  else if (table === "estimating_rates") await q(`delete from estimating_rates where id = $1 and shop_id = $2`, [id, actor.shopId]);
  else if (table === "customer_part_prices") await q(`delete from customer_part_prices where id = $1 and shop_id = $2`, [id, actor.shopId]);
}

export async function undoEstimating(q: Query, tx: Tx, actor: ImportActor, batchId: number): Promise<{ done: boolean }> {
  assertImportAdmin(actor);
  const meta = await loadMeta(q, actor, batchId);
  if (meta.status === "undone" || meta.status === "discarded") return { done: true };
  if (meta.status !== "committed" && meta.status !== "committing") throw new ImportError("That import was not found.");
  let done = false;
  const started = Date.now();
  for (let step = 0; step < CHUNKS_PER_CALL; step += 1) {
    if (step > 0 && Date.now() - started >= CALL_BUDGET_MS) break;
    done = await tx(async (qtx) => {
      const locked = await qtx<{ status: string }>(
        `select status from shop_import_batches where id = $1 and shop_id = $2 and kind = $3 for update`,
        [batchId, actor.shopId, KIND],
      );
      if (!locked[0]) throw new ImportError("That import was not found.");
      if (locked[0].status === "undone" || locked[0].status === "discarded") return true;
      if (locked[0].status !== "committed" && locked[0].status !== "committing") {
        throw new ImportError("That import was not found.");
      }
      // Refuse before any delete. A thrown error rolls this chunk back, and the loop stops.
      if ((await blockedUndoIds(qtx, actor.shopId, [batchId])).has(batchId)) throw new ImportError(UNDO_BLOCKED);
      const rows = await qtx<{ id: number; action: string; entity_table: string; entity_id: string; before: unknown }>(
        `select id, action, entity_table, entity_id, before
         from estimating_import_undo where batch_id = $1 and shop_id = $2
         order by seq desc limit 200`,
        [batchId, actor.shopId],
      );
      if (!rows.length) {
        await dropPrivate(qtx, actor, batchId);
        await qtx(
          `update shop_import_batches set status = 'undone', undone_at = now() where id = $1 and shop_id = $2`,
          [batchId, actor.shopId],
        );
        await audit(qtx, actor, batchId, "undone", { phase: "undo" });
        return true;
      }
      for (const row of rows) {
        const before = asObject(row.before);
        if (row.action === "insert") await deleteRow(qtx, actor, row.entity_table, row.entity_id);
        else if (row.action === "delete") await restoreRow(qtx, actor, row.entity_table, row.entity_id, before);
        else await restoreRow(qtx, actor, row.entity_table, row.entity_id, before);
      }
      await qtx(`delete from estimating_import_undo where id = any($1::bigint[])`, [rows.map((row) => Number(row.id))]);
      return false;
    });
    if (done) return { done: true };
  }
  return { done: false };
}

export async function discardEstimating(q: Query, actor: ImportActor, batchId: number) {
  assertImportAdmin(actor);
  const rows = await q<{ status: string }>(
    `select status from shop_import_batches where id = $1 and shop_id = $2 and kind = $3`,
    [batchId, actor.shopId, KIND],
  );
  if (!rows[0]) throw new ImportError("That import was not found.");
  if (rows[0].status === "discarded") return;
  if (rows[0].status !== "staged") throw new ImportError("That import was not found.");
  await dropPrivate(q, actor, batchId);
  await dropUploads(q, actor, batchId);
  const updated = await q<{ id: number }>(
    `update shop_import_batches set status = 'discarded'
     where id = $1 and shop_id = $2 and status = 'staged'
     returning id`,
    [batchId, actor.shopId],
  );
  if (!updated[0]) return;
  await audit(q, actor, batchId, "discarded", { phase: "discard" });
}

export async function listEstimating(q: Query, actor: ImportActor) {
  assertImportAdmin(actor);
  // The desk calls this on every open. Resuming a parse here staged a second
  // copy of the same file and kept the screen asking for this list.
  const batches = await q<{ id: number; status: string; created_at: string; summary: unknown }>(
    `select id, status, created_at::text, summary from shop_import_batches
     where shop_id = $1 and kind = $2 order by created_at desc, id desc limit 20`,
    [actor.shopId, KIND],
  );
  const batchIds = batches.map((row) => Number(row.id));
  const [liveId, blocked, liveLists, historyRow] = await Promise.all([
    newestCommittedId(q, actor.shopId),
    blockedUndoIds(q, actor.shopId, batchIds),
    batchIds.length
      ? q<{ import_batch_id: number; n: number }>(
          `select import_batch_id, count(*)::int as n
           from price_lists
           where shop_id = $1 and import_batch_id = any($2::bigint[]) and status in ${LIVE_LIST_SQL}
           group by import_batch_id`,
          [actor.shopId, batchIds],
        )
      : Promise.resolve([] as { import_batch_id: number; n: number }[]),
    q<{ n: number }>(`select 1 as n from shop_import_batches b where ${HISTORY_REMOVABLE_SQL} limit 1`, [actor.shopId, KIND]),
  ]);
  const liveByBatch = new Map(liveLists.map((row) => [Number(row.import_batch_id), Number(row.n)]));
  const customers = await q<{ id: string; name: string }>(
    `select id::text, name from crm_accounts where shop_id = $1 and kind = 'customer' order by name`,
    [actor.shopId],
  );
  const uploads = await q<{ id: string; created_at: string; phase: string; chunks: number }>(
    `select s.id, s.created_at::text, s.phase,
            (select count(*)::int from estimating_upload_chunks c where c.upload_id = s.id) as chunks
     from estimating_upload_sessions s
     where s.shop_id = $1
     order by s.created_at desc
     limit 20`,
    [actor.shopId],
  );
  return {
    batches: batches.map((row) => {
      const id = Number(row.id);
      const liveCount = liveByBatch.get(id) ?? 0;
      const isLive = liveId === id;
      return {
        id,
        status: row.status,
        createdAt: String(row.created_at),
        counts: countBag(asObject(row.summary).counts),
        note: typeof asObject(row.summary).error === "string" ? String(asObject(row.summary).error) : "",
        undoSafe: !blocked.has(id),
        retireLists: row.status === "committed" && !isLive && liveId != null && liveCount > 0,
        remove:
          row.status === "discarded" ||
          row.status === "undone" ||
          row.status === "failed" ||
          (row.status === "committed" && !isLive && liveCount === 0),
      };
    }),
    historyReady: Boolean(historyRow[0]),
    customers: customers.map((row) => ({ id: row.id, name: row.name })),
    uploads: uploads.map((row) => ({
      id: row.id,
      createdAt: String(row.created_at),
      phase: row.phase === "parsing" ? "parsing" : "receiving",
      chunks: Number(row.chunks) || 0,
    })),
  };
}

export const UPLOAD_CHUNK_BYTES = 1_200_000;
export const UPLOAD_MAX_CHUNKS = 180;

export async function startEstimatingUpload(
  q: Query,
  actor: ImportActor,
  input: { filename: string; ext: "xlsx" | "xlsb"; totalChunks: number; secret: string },
): Promise<{ id: string }> {
  assertImportAdmin(actor);
  if (input.ext !== "xlsx" && input.ext !== "xlsb") throw new ImportError("Could not read that workbook.");
  if (input.totalChunks < 1 || input.totalChunks > UPLOAD_MAX_CHUNKS) throw new ImportError("That workbook is too large to import.");
  await sweepAbandonedEstimatingUploads(q);
  const id = `est-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  const sealed = sealFileName(input.filename.slice(0, 180), actor.shopId, input.secret);
  await q(
    `insert into estimating_upload_sessions (id, shop_id, user_id, filename_sealed, ext, total_chunks) values ($1, $2, $3, $4, $5, $6)`,
    [id, actor.shopId, actor.userId, sealed, input.ext, input.totalChunks],
  );
  return { id };
}

export async function putEstimatingChunk(q: Query, actor: ImportActor, input: { id: string; seq: number; bytes: Uint8Array }) {
  assertImportAdmin(actor);
  if (input.bytes.byteLength <= 0 || input.bytes.byteLength > UPLOAD_CHUNK_BYTES + 64) throw new ImportError("Could not read that workbook.");
  const own = await q<{ id: string; phase: string }>(
    `select id, phase from estimating_upload_sessions where id = $1 and shop_id = $2 and user_id = $3`,
    [input.id, actor.shopId, actor.userId],
  );
  if (!own[0]) throw new ImportError("That import was not found.");
  if (own[0].phase === "parsing") throw new ImportError("Another workbook is being read. Try again in a moment.");
  await q(
    `insert into estimating_upload_chunks (upload_id, seq, data) values ($1, $2, $3)
     on conflict (upload_id, seq) do update set data = excluded.data`,
    [input.id, input.seq, Buffer.from(input.bytes)],
  );
}

const UPLOAD_FAIL = "Could not read that workbook.";

type UploadOutcome =
  | { state: "ready"; batchId: number; at: number }
  | { state: "failed"; message: string; at: number };

const uploadOutcomes = new Map<string, UploadOutcome>();
const parsingUploads = new Set<string>();
let uploadSweepStarted = false;
let uploadSweepTimer: ReturnType<typeof setInterval> | null = null;

function uploadKey(shopId: string, userId: string, uploadId: string): string {
  return `${shopId}\n${userId}\n${uploadId}`;
}

function safeUploadMessage(err: unknown): string {
  return uploadFailureText(err);
}

async function deleteUploadSession(q: Query, uploadId: string, shopId?: string): Promise<void> {
  await q(`delete from estimating_upload_chunks where upload_id = $1`, [uploadId]);
  if (shopId) await q(`delete from estimating_upload_sessions where id = $1 and shop_id = $2`, [uploadId, shopId]);
  else await q(`delete from estimating_upload_sessions where id = $1`, [uploadId]);
}

async function stageStoredUpload(q: Query, tx: Tx, actor: ImportActor, uploadId: string, secret: string): Promise<number> {
  const sessions = await q<{ filename_sealed: string; ext: string; total_chunks: number; user_id: string }>(
    `select filename_sealed, ext, total_chunks, user_id from estimating_upload_sessions where id = $1 and shop_id = $2`,
    [uploadId, actor.shopId],
  );
  const session = sessions[0];
  if (!session || session.user_id !== actor.userId) throw new ImportError("That import was not found.");
  const chunks = await q<{ seq: number; data: unknown }>(
    `select seq, data from estimating_upload_chunks where upload_id = $1 order by seq`,
    [uploadId],
  );
  if (chunks.length !== Number(session.total_chunks)) throw new ImportError(UPLOAD_FAIL);
  const parts = chunks.map((chunk) => {
    const bytes = asBytes(chunk.data);
    if (!bytes) throw new ImportError(UPLOAD_FAIL);
    return Buffer.from(bytes);
  });
  const bytes = Buffer.concat(parts);
  const ext = session.ext === "xlsb" ? "xlsb" : "xlsx";
  let plain = "workbook";
  try {
    plain = openFileName(session.filename_sealed, actor.shopId, secret);
  } catch {
    plain = "workbook";
  }
  return stageEstimating(q, tx, actor, { filename: plain, bytes, ext, secret });
}

async function runUploadParse(q: Query, tx: Tx, actor: ImportActor, uploadId: string, secret: string, stallMs: number): Promise<void> {
  // Held for the scan and the parse. The hourly sweep skips an id in this set,
  // so a long scan counts as activity and is not dropped as abandoned.
  parsingUploads.add(uploadId);
  const key = uploadKey(actor.shopId, actor.userId, uploadId);
  const started = Date.now();
  let outcome: UploadOutcome = { state: "failed", message: UPLOAD_FAIL, at: Date.now() };
  try {
    if (stallMs > 0) await new Promise((resolve) => setTimeout(resolve, Math.min(stallMs, 30_000)));
    const batchId = await stageStoredUpload(q, tx, actor, uploadId, secret);
    outcome = { state: "ready", batchId, at: Date.now() };
  } catch (err) {
    const ref = err instanceof ImportError && err.ref ? err.ref : readFailureRef();
    const detail = err instanceof ImportError && err.detail ? err.detail : readFailureDetail(err);
    const meta = await q<{ ext: string; chunks: number; bytes: number }>(
      `select s.ext, count(c.seq)::int as chunks, coalesce(sum(octet_length(c.data)), 0)::int as bytes
       from estimating_upload_sessions s
       left join estimating_upload_chunks c on c.upload_id = s.id
       where s.id = $1 and s.shop_id = $2
       group by s.ext`,
      [uploadId, actor.shopId],
    ).catch(() => [] as { ext: string; chunks: number; bytes: number }[]);
    console.error(
      readFailureLine({
        ref,
        phase: "upload",
        ext: meta[0]?.ext || "",
        bytes: Number(meta[0]?.bytes) || 0,
        chunks: Number(meta[0]?.chunks) || 0,
        elapsedMs: Date.now() - started,
        sheetsDone: 0,
        name: detail.name,
        message: detail.message,
        stack: detail.stack,
        userId: actor.userId,
        companyId: actor.shopId,
      }),
    );
    const base = safeUploadMessage(err);
    const shown = err instanceof ImportError && err.message.includes(`Ref ${ref}`) ? err.message : publicReadFailure(base, ref);
    outcome = { state: "failed", message: shown, at: Date.now() };
    await recordFailedRead(q, actor, shown).catch(() => undefined);
  } finally {
    uploadOutcomes.set(key, outcome);
    let removed = false;
    try {
      await deleteUploadSession(q, uploadId, actor.shopId);
      removed = true;
    } catch {
      /* the hourly sweep retries; the claim stays so this process does not stage it again */
    }
    if (removed) parsingUploads.delete(uploadId);
  }
}

export type EstimatingUploadStatus =
  | { state: "staging" }
  | { state: "ready"; batchId: number }
  | { state: "failed"; message: string };

/**
 * Mark the upload parsing and return. The workbook is read after this returns.
 * stallMs is for tests. The server function does not accept it from the client.
 */
export async function finishEstimatingUpload(
  q: Query,
  tx: Tx,
  actor: ImportActor,
  uploadId: string,
  secret: string,
  stallMs = 0,
): Promise<{ id: string }> {
  assertImportAdmin(actor);
  const sessions = await q<{ user_id: string; total_chunks: number; phase: string }>(
    `select user_id, total_chunks, phase from estimating_upload_sessions where id = $1 and shop_id = $2`,
    [uploadId, actor.shopId],
  );
  const session = sessions[0];
  if (!session || session.user_id !== actor.userId) throw new ImportError("That import was not found.");
  if (session.phase === "parsing") return { id: uploadId };
  const counted = await q<{ n: number }>(
    `select count(*)::int as n from estimating_upload_chunks where upload_id = $1`,
    [uploadId],
  );
  if (Number(counted[0]?.n) !== Number(session.total_chunks)) throw new ImportError(UPLOAD_FAIL);
  const marked = await q<{ id: string }>(
    `update estimating_upload_sessions set phase = 'parsing' where id = $1 and shop_id = $2 and phase = 'receiving' returning id`,
    [uploadId, actor.shopId],
  );
  if (!marked[0]) return { id: uploadId };
  void runUploadParse(q, tx, actor, uploadId, secret, stallMs).catch(() => undefined);
  return { id: uploadId };
}

export async function estimatingUploadStatus(q: Query, actor: ImportActor, uploadId: string): Promise<EstimatingUploadStatus> {
  assertImportAdmin(actor);
  const remembered = uploadOutcomes.get(uploadKey(actor.shopId, actor.userId, uploadId));
  if (remembered?.state === "ready") return { state: "ready", batchId: remembered.batchId };
  if (remembered?.state === "failed") return { state: "failed", message: remembered.message };
  const rows = await q<{ phase: string }>(
    `select phase from estimating_upload_sessions where id = $1 and shop_id = $2 and user_id = $3`,
    [uploadId, actor.shopId, actor.userId],
  );
  if (rows[0]) return { state: "staging" };
  return { state: "failed", message: "That import was not found." };
}

/** Drop sessions older than an hour that are not being parsed in this process. */
export async function sweepAbandonedEstimatingUploads(q: Query): Promise<{ sessions: number; chunks: number }> {
  const stale = await q<{ id: string }>(
    `select id from estimating_upload_sessions where created_at < now() - interval '1 hour'`,
  );
  let sessions = 0;
  let chunks = 0;
  for (const row of stale) {
    if (parsingUploads.has(row.id)) continue;
    const counted = await q<{ n: number }>(`select count(*)::int as n from estimating_upload_chunks where upload_id = $1`, [row.id]);
    chunks += Number(counted[0]?.n) || 0;
    await deleteUploadSession(q, row.id);
    sessions += 1;
  }
  const cutoff = Date.now() - 60 * 60 * 1000;
  for (const [key, outcome] of uploadOutcomes) {
    if (outcome.at < cutoff) uploadOutcomes.delete(key);
  }
  return { sessions, chunks };
}

/**
 * A restart used to delete a parse that was still marked parsing.
 * The bytes are still on the server, so the read is started again.
 * It ends staged or failed. It is not dropped.
 */
export async function sweepInterruptedEstimatingUploads(q: Query): Promise<{ sessions: number; chunks: number }> {
  await resumeEstimatingUploads(q, await secretFromEnv());
  return { sessions: 0, chunks: 0 };
}

async function secretFromEnv(): Promise<string> {
  try {
    const { estimatingSecret } = await import("./estimating-workbook-seal.ts");
    return estimatingSecret();
  } catch {
    return "";
  }
}

/** Start any parse this process is not already running. A missing secret leaves the session in place. */
export async function resumeEstimatingUploads(q: Query, secret: string): Promise<void> {
  if (!secret) return;
  const rows = await q<{ id: string; shop_id: string; user_id: string }>(
    `select id, shop_id, user_id from estimating_upload_sessions where phase = 'parsing' order by created_at`,
  );
  const tx: Tx = (fn) => fn(q);
  for (const row of rows) {
    if (parsingUploads.has(row.id)) continue;
    parsingUploads.add(row.id);
    const actor: ImportActor = { userId: row.user_id, shopId: row.shop_id, role: "owner", isOwner: true };
    void runUploadParse(q, tx, actor, row.id, secret, 0).catch(() => undefined);
  }
}

async function recordFailedRead(q: Query, actor: ImportActor, message: string): Promise<void> {
  await q(
    `insert into shop_import_batches
       (shop_id, kind, filename, source_format, status, headers, mapping, options, row_count, error_count, summary, created_by)
     values ($1, $2, '', 'estimating', 'failed', '[]', '{}', '{}', 0, 1, $3, $4)`,
    [actor.shopId, KIND, JSON.stringify({ error: message, counts: { assemblies: 0 } }), actor.userId],
  );
}

/** Same fill as migration 0194, limited to part numbers this import wrote. */
async function fillImportedEngHours(q: Query, shopId: string, partNumbers: readonly string[]): Promise<void> {
  const wanted = [...new Set(partNumbers.map((part) => part.trim().toLowerCase()).filter(Boolean))];
  if (!wanted.length) return;
  await q(
    `update line_items li
     set eng_hours = picked.hours
     from (
       select distinct on (li2.id)
         li2.id,
         coalesce(
           nullif((
             select ph.hours
             from part_hours ph
             join hour_types ht on ht.id = ph.hour_type_id
               and (lower(btrim(ht.code)) = 'eng' or upper(btrim(ht.source_column)) = 'DA')
             where ph.part_id = p.id
               and (ph.company_id = p.user_id or ht.company_id = p.user_id)
             order by case when lower(btrim(ht.code)) = 'eng' then 0 else 1 end, ph.id
             limit 1
           ), 0),
           (
             select coalesce(sum(m.qty * coalesce(child_eng.hours, 0)), 0)
             from assembly_members m
             join parts child on child.id = m.component_id
             left join lateral (
               select ph.hours
               from part_hours ph
               join hour_types ht on ht.id = ph.hour_type_id
                 and (lower(btrim(ht.code)) = 'eng' or upper(btrim(ht.source_column)) = 'DA')
               where ph.part_id = child.id
                 and (ph.company_id = child.user_id or ht.company_id = child.user_id)
               order by case when lower(btrim(ht.code)) = 'eng' then 0 else 1 end, ph.id
               limit 1
             ) child_eng on true
             where m.user_id = p.user_id and m.assembly_id = p.id
           ),
           0
         ) as hours
       from line_items li2
       join parts p
         on p.user_id = li2.user_id
        and btrim(coalesce(li2.part_number, '')) <> ''
        and lower(p.part_number) = lower(btrim(li2.part_number))
       where li2.user_id = $1
         and coalesce(li2.eng_hours, 0) = 0
         and lower(btrim(li2.part_number)) = any($2::text[])
       order by li2.id, coalesce(p.is_assembly, false) desc, p.id
     ) picked
     where li.id = picked.id
       and coalesce(li.eng_hours, 0) = 0
       and picked.hours > 0`,
    [shopId, wanted],
  );
}

/** Stop the hourly upload sweep so it cannot open a pool during shutdown. */
export function stopEstimatingUploadSweep(): void {
  if (uploadSweepTimer) clearInterval(uploadSweepTimer);
  uploadSweepTimer = null;
}

/** Hourly, and once when the database opens. Does not wait for the next upload. */
export function startEstimatingUploadSweep(): void {
  if (uploadSweepStarted) return;
  uploadSweepStarted = true;
  const run = () => {
    void (async () => {
      const { getSql } = await import("./db.ts");
      const sql = await getSql();
      const q: Query = (text, params) => sql.query(text, params);
      await sweepInterruptedEstimatingUploads(q);
      await sweepAbandonedEstimatingUploads(q);
    })().catch(() => undefined);
  };
  run();
  uploadSweepTimer = setInterval(run, 60 * 60 * 1000);
  if (typeof uploadSweepTimer.unref === "function") uploadSweepTimer.unref();
}

export async function clearEstimatingUpload(q: Query, actor: ImportActor, uploadId: string): Promise<{ chunks: number }> {
  assertImportAdmin(actor);
  const rows = await q<{ id: string }>(
    `select id from estimating_upload_sessions where id = $1 and shop_id = $2`,
    [uploadId, actor.shopId],
  );
  if (!rows[0]) throw new ImportError("That import was not found.");
  const counted = await q<{ n: number }>(`select count(*)::int as n from estimating_upload_chunks where upload_id = $1`, [uploadId]);
  const chunks = Number(counted[0]?.n) || 0;
  parsingUploads.delete(uploadId);
  await deleteUploadSession(q, uploadId, actor.shopId);
  uploadOutcomes.delete(uploadKey(actor.shopId, actor.userId, uploadId));
  return { chunks };
}
