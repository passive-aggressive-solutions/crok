/**
 * Drawing import. Preview does not spend a step-up grant.
 * Start and undo do. Later slices of a started batch do not ask again.
 * A job number is copied only when the CSV names a job that exists.
 */
import { createHash } from "node:crypto";
import path from "node:path";
import type { Sql } from "../db.ts";
import { isDenialAction, noteDenial } from "./denial-audit.ts";
import { requireMajorStepUp, type MajorAction } from "../auth/mfa-methods-core.ts";
import { UPLOAD_CHUNK_BYTES } from "../file-b64.ts";
import { requireCleanUpload } from "../file-scan.ts";
import { deleteModuleFile, getModuleFile, putDropSlice, volumeDropTarget } from "../module-volume.ts";
import { newObjectId } from "../module-volume-core.ts";
import { isDeskAddMapping } from "./add-batch-core.ts";
import { acceptDwgHeader } from "./dwg-header.ts";
import { vaultFileProblem, vaultNameProblem } from "./file-type.ts";
import { assertEngineeringOpen, ENGINEERING_NOT_FOUND, type EngineeringNotFound } from "./gate.ts";
import { applyMapping, detectImportHeaders, parseCsv, suggestImportMapping, type CsvRecord, type HeaderKind } from "./import-csv.ts";
import { importRootsFromEnv, listImportTree, readImportFile, resolveImportRoot, safeRelative } from "./import-path.ts";
import { countPlan, planImport, type ConflictChoice, type PlanCounts, type PlannedFile, type SourceFile, type VaultHit } from "./import-plan.ts";
import {
  DEFAULT_TITLE_TAGS,
  TITLE_BLOCK_UNAVAILABLE,
  fillFromTitleBlock,
  loadTitleSettings,
  materialFromProperties,
  parseTitleBlock,
  publicProperties,
  readImportMeta,
  readTitleDxf,
  type FieldSources,
  type TitleBlockState,
  type TitleDxfRead,
} from "./title-block.ts";
import { readZipEntry, readZipIndex, ZIP_LIMITS, ZipError } from "./import-zip.ts";
import { canImportDrawings } from "./roles.ts";
import { drawingMaxBytes } from "./settings.ts";
import { acceptDrawingBytes, vaultBlocklist, type VaultActor } from "./store.ts";
import {
  addFolder,
  allocateDrawingNumber,
  cleanFolderName,
  ensureVaultStructure,
  isUniqueViolation,
  matchStateName,
  workflowStatusForState,
} from "./structure.ts";

const DENIED = "You cannot do that to a drawing.";
const SLICE = 25;

/**
 * The shop transaction records this after it rolls back.
 * A failed statement aborts that transaction, so the failed status cannot be written there.
 */
export class ImportBatchFailed extends Error {
  readonly batchId: string;
  readonly detail: string;

  constructor(batchId: string, detail: string) {
    super(detail);
    this.name = "ImportBatchFailed";
    this.batchId = batchId;
    this.detail = detail;
  }
}

export async function markImportFailed(sql: Sql, actor: VaultActor, batchId: string, detail: string): Promise<void> {
  await sql.query(
    `update drawing_import_batches
        set status = 'failed', error = $3, lock_until = null, updated_at = now()
      where id = $1 and shop_id = $2`,
    [batchId, actor.shopId, detail.slice(0, 300)],
  );
}

/** True once this connection has an open transaction. Autocommit stays false so a savepoint is not issued. */
async function transactionOpen(sql: Sql): Promise<boolean> {
  const rows = await sql.query<{ in_tx: boolean | string | null }>(
    `select (txid_current_if_assigned() is not null) as in_tx`,
  );
  const flag = rows[0]?.in_tx;
  return flag === true || flag === "t";
}

type Env = Record<string, string | undefined>;

function qOf(sql: Sql) {
  return <T>(text: string, params?: unknown[]) => sql.query<T>(text, params);
}

async function opened(sql: Sql): Promise<EngineeringNotFound | null> {
  const gate = await assertEngineeringOpen(sql);
  if (!("open" in gate)) return gate;
  return null;
}

function guard(actor: VaultActor): void {
  if (!canImportDrawings(actor)) throw new Error(DENIED);
}

function refuseDeskAdd(mapping: string): void {
  if (isDeskAddMapping(mapping)) throw new Error("That batch is an Add drawing upload.");
}

async function stepUp(sql: Sql, actor: VaultActor, action: MajorAction, grantId: string, env: Env, scope: string) {
  await requireMajorStepUp(qOf(sql), actor.userId, action, grantId, env, scope);
}

async function releaseImportZip(sql: Sql, actor: VaultActor, batchId: string, reason: string): Promise<void> {
  const batch = await loadBatch(sql, actor, batchId);
  if (batch.source !== "zip" || batch.volume_id == null || !batch.volume_key) return;
  await deleteModuleFile(sql, {
    moduleId: "engineering",
    volumeId: Number(batch.volume_id),
    shopId: actor.shopId,
    callerShopId: actor.shopId,
    id: batch.volume_key,
    actor: actor.userId,
    reason,
  });
  await sql.query(`update drawing_import_batches set volume_key = null where id = $1 and shop_id = $2`, [
    batch.id,
    actor.shopId,
  ]);
}

async function audit(sql: Sql, actor: VaultActor, action: string, detail: string) {
  await sql.query(
    `insert into drawing_events (shop_id, drawing_id, revision_id, action, actor, detail)
     values ($1, null, null, $2, $3, $4)`,
    [actor.shopId, action, actor.userId, detail.slice(0, 500)],
  );
  if (isDenialAction(action)) noteDenial(sql, { shopId: actor.shopId, drawingId: null, revisionId: null, action, actor: actor.userId, detail });
}

function sha256(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

type BatchRow = {
  id: string | number;
  source: "vault" | "pdm" | "folder" | "zip";
  status: string;
  conflict: ConflictChoice;
  target_folder_id: string | number | null;
  source_path: string;
  csv_text: string;
  mapping: string;
  summary: string;
  volume_id: number | null;
  volume_key: string | null;
  total_bytes: string | number;
  next_offset: string | number;
  bytes_written: string | number;
  error: string;
  step_up_at: string | Date | null;
};

async function loadBatch(sql: Sql, actor: VaultActor, batchId: string): Promise<BatchRow> {
  const rows = await sql.query<BatchRow>(
    `select id, source, status, conflict, target_folder_id, source_path, csv_text, mapping, summary,
            volume_id, volume_key, total_bytes, next_offset, bytes_written, error, step_up_at
       from drawing_import_batches where id = $1 and shop_id = $2`,
    [batchId, actor.shopId],
  );
  if (!rows[0]) throw new Error("That import was not found.");
  return rows[0];
}

async function maxFile(sql: Sql, shopId: string): Promise<number> {
  const rows = await sql.query<{ max_bytes: string | number | null }>(
    `select max_bytes from drawing_vault_settings where shop_id = $1`,
    [shopId],
  );
  return drawingMaxBytes(rows[0]?.max_bytes == null ? null : Number(rows[0].max_bytes));
}

export async function openDrawingImport(
  sql: Sql,
  actor: VaultActor,
  input: {
    source: "vault" | "pdm" | "folder" | "zip";
    conflict: ConflictChoice;
    targetFolderId: string | null;
    path?: string;
    filename?: string;
    totalBytes?: number;
  },
  env: Env,
): Promise<EngineeringNotFound | { batchId: string }> {
  const closed = await opened(sql);
  if (closed) return closed;
  guard(actor);
  await ensureVaultStructure(sql, actor.shopId, actor.userId);
  if (input.targetFolderId) {
    const folders = await sql.query<{ id: number }>(
      `select id from drawing_folders where id = $1 and shop_id = $2 and deleted_at is null`,
      [input.targetFolderId, actor.shopId],
    );
    if (!folders[0]) throw new Error("That folder was not found.");
  }
  let sourcePath = "";
  let volumeId: number | null = null;
  let volumeKey: string | null = null;
  let total = 0;
  if (input.source === "zip") {
    total = input.totalBytes ?? 0;
    if (!Number.isInteger(total) || total < 1 || total > ZIP_LIMITS.maxZipBytes) throw new Error("That zip is over the size limit.");
    const target = await volumeDropTarget(sql, "engineering", actor.shopId);
    volumeId = target.volumeId;
    volumeKey = newObjectId("draw");
  } else {
    sourcePath = await resolveImportRoot(importRootsFromEnv(env), input.path ?? "");
  }
  const rows = await sql.query<{ id: string | number }>(
    `insert into drawing_import_batches (
       shop_id, created_by, source, status, conflict, target_folder_id, source_path, volume_id, volume_key, total_bytes
     ) values ($1, $2, $3, 'staged', $4, $5, $6, $7, $8, $9)
     returning id`,
    [actor.shopId, actor.userId, input.source, input.conflict, input.targetFolderId, sourcePath, volumeId, volumeKey, total],
  );
  await audit(sql, actor, "import.open", `${input.source} ${rows[0]!.id}`);
  return { batchId: String(rows[0]!.id) };
}

export async function putDrawingImportChunk(
  sql: Sql,
  actor: VaultActor,
  input: { batchId: string; offset: number; bytes: Buffer },
): Promise<EngineeringNotFound | { received: number; done: boolean }> {
  const closed = await opened(sql);
  if (closed) return closed;
  guard(actor);
  const batch = await loadBatch(sql, actor, input.batchId);
  if (batch.source !== "zip" || batch.volume_key == null || batch.volume_id == null) throw new Error("That import is not a zip.");
  if (batch.status !== "staged" && batch.status !== "preview") throw new Error("That import is already running.");
  const next = Number(batch.next_offset);
  const total = Number(batch.total_bytes);
  if (input.offset !== next) throw new Error("Upload pieces arrived out of order.");
  if (!input.bytes.length || input.bytes.length > UPLOAD_CHUNK_BYTES) throw new Error("Chunk is the wrong size.");
  if (input.offset + input.bytes.length > total) throw new Error("Chunk is past the end of the file.");
  const target = await volumeDropTarget(sql, "engineering", actor.shopId);
  if (target.volumeId !== Number(batch.volume_id)) throw new Error("The engineering volume changed. Start the import again.");
  await putDropSlice(target, batch.volume_key, input.bytes, input.offset);
  const received = input.offset + input.bytes.length;
  await sql.query(
    `update drawing_import_batches set next_offset = $3, status = 'staged', updated_at = now() where id = $1 and shop_id = $2`,
    [batch.id, actor.shopId, received],
  );
  return { received, done: received === total };
}

export async function saveDrawingImportSheet(
  sql: Sql,
  actor: VaultActor,
  input: { batchId: string; csvText: string; mapping: Record<string, string>; conflict: ConflictChoice; targetFolderId: string | null },
): Promise<EngineeringNotFound | { detected: HeaderKind | ""; headers: string[] }> {
  const closed = await opened(sql);
  if (closed) return closed;
  guard(actor);
  const batch = await loadBatch(sql, actor, input.batchId);
  if (batch.status === "running" || batch.status === "undone") throw new Error("That import is already running.");
  if (input.csvText.length > 2_000_000) throw new Error("That CSV is too large.");
  let detected: HeaderKind | "" = "";
  let headers: string[] = [];
  if (input.csvText.trim()) {
    const table = parseCsv(input.csvText);
    headers = table.headers;
    detected = headers.length ? detectImportHeaders(headers) : "";
  }
  if (input.targetFolderId) {
    const folders = await sql.query<{ id: number }>(
      `select id from drawing_folders where id = $1 and shop_id = $2 and deleted_at is null`,
      [input.targetFolderId, actor.shopId],
    );
    if (!folders[0]) throw new Error("That folder was not found.");
  }
  await sql.query(
    `update drawing_import_batches
        set csv_text = $3, mapping = $4, conflict = $5, target_folder_id = $6, status = 'staged', summary = '', updated_at = now()
      where id = $1 and shop_id = $2`,
    [batch.id, actor.shopId, input.csvText, JSON.stringify(input.mapping), input.conflict, input.targetFolderId],
  );
  await sql.query(`delete from drawing_import_files where batch_id = $1 and shop_id = $2`, [batch.id, actor.shopId]);
  if (detected) {
    await sql.query(
      `insert into drawing_import_maps (shop_id, source, mapping) values ($1, $2, $3)
       on conflict (shop_id, source) do update set mapping = excluded.mapping, updated_at = now()`,
      [actor.shopId, batch.source, JSON.stringify(input.mapping)],
    );
  }
  return { detected, headers };
}

export async function rememberedMapping(sql: Sql, actor: VaultActor, source: string): Promise<Record<string, string>> {
  const rows = await sql.query<{ mapping: string }>(
    `select mapping from drawing_import_maps where shop_id = $1 and source = $2`,
    [actor.shopId, source],
  );
  if (!rows[0]) return {};
  try {
    const parsed = JSON.parse(rows[0].mapping) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return parsed as Record<string, string>;
  } catch {
    return {};
  }
}

type Loaded = { relativePath: string; bytes: Buffer | null; size: number; unsupported: boolean; note: string };

async function zipBuffer(sql: Sql, actor: VaultActor, batch: BatchRow): Promise<Buffer> {
  if (batch.volume_id == null || !batch.volume_key) throw new Error("That zip is still uploading.");
  if (Number(batch.next_offset) !== Number(batch.total_bytes) || Number(batch.total_bytes) < 1) {
    throw new Error("That zip is still uploading.");
  }
  const bytes = await getModuleFile(sql, {
    moduleId: "engineering",
    volumeId: Number(batch.volume_id),
    shopId: actor.shopId,
    callerShopId: actor.shopId,
    id: batch.volume_key,
  });
  await requireCleanUpload(bytes, "import.zip");
  return bytes;
}

async function loadZipFiles(bytes: Buffer, cap: number, blocked: readonly string[]): Promise<Loaded[]> {
  let index;
  try {
    index = readZipIndex(bytes);
  } catch (err) {
    if (err instanceof ZipError) throw err;
    throw new ZipError("That zip is not a valid archive.");
  }
  const out: Loaded[] = [];
  for (const meta of index) {
    if (meta.directory || !meta.name) continue;
    const relativePath = safeRelative(meta.name);
    if (!relativePath) throw new ZipError("That file path is not allowed.");
    const refused = vaultNameProblem(relativePath, blocked);
    if (refused) {
      out.push({ relativePath, bytes: null, size: meta.uncompSize, unsupported: true, note: refused });
      continue;
    }
    if (meta.uncompSize > cap || meta.uncompSize < 1) {
      out.push({
        relativePath,
        bytes: null,
        size: meta.uncompSize,
        unsupported: true,
        note: meta.uncompSize < 1 ? "That file is empty." : "That file is over the vault size limit.",
      });
      continue;
    }
    const file = readZipEntry(bytes, meta);
    out.push({ relativePath, bytes: file, size: file.length, unsupported: false, note: "" });
  }
  return out;
}

async function loadFolderFiles(root: string, cap: number, blocked: readonly string[]): Promise<Loaded[]> {
  const tree = await listImportTree(root);
  const out: Loaded[] = [];
  for (const file of tree) {
    const refused = vaultNameProblem(file.relativePath, blocked);
    if (refused) {
      out.push({ relativePath: file.relativePath, bytes: null, size: file.size, unsupported: true, note: refused });
      continue;
    }
    if (file.size > cap || file.size < 1) {
      out.push({
        relativePath: file.relativePath,
        bytes: null,
        size: file.size,
        unsupported: true,
        note: file.size < 1 ? "That file is empty." : "That file is over the vault size limit.",
      });
      continue;
    }
    const bytes = await readImportFile(root, file.abs, cap);
    out.push({ relativePath: file.relativePath, bytes, size: bytes.length, unsupported: false, note: "" });
  }
  return out;
}

function folderOf(relativePath: string): string {
  const parts = relativePath.split("/");
  parts.pop();
  return parts.join("/");
}

function fileNameOf(relativePath: string): string {
  return relativePath.split("/").pop() ?? relativePath;
}

function blankRecord(): CsvRecord {
  return {
    fileName: "",
    folderPath: "",
    revision: "",
    version: "",
    state: "",
    category: "",
    title: "",
    partNumber: "",
    description: "",
    jobNumber: "",
    createdBy: "",
    checkedIn: "",
    extra: {},
  };
}

function buildSources(
  loaded: Loaded[],
  csvText: string,
  mapping: Record<string, string>,
  blocked: readonly string[],
): SourceFile[] {
  const table = csvText.trim() ? parseCsv(csvText) : { headers: [], rows: [] };
  const records = table.rows.map((row) => applyMapping(table.headers, row, mapping));
  const used = new Set<number>();
  const sources: SourceFile[] = [];
  let ordinal = 0;
  for (const file of loaded) {
    const name = fileNameOf(file.relativePath);
    const folder = folderOf(file.relativePath);
    const hit = records.findIndex((record, index) => {
      if (used.has(index) || record.fileName.toLowerCase() !== name.toLowerCase()) return false;
      if (!record.folderPath) return true;
      const wanted = record.folderPath.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "").toLowerCase();
      return wanted === folder.toLowerCase();
    });
    const record = hit >= 0 ? records[hit]! : blankRecord();
    if (hit >= 0) used.add(hit);
    const problem = file.bytes ? vaultFileProblem(name, file.bytes, blocked) : null;
    const headerOk = Boolean(file.bytes) && problem == null;
    sources.push({
      ordinal,
      relativePath: file.relativePath,
      filename: name,
      folderPath: record.folderPath.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "") || folder,
      size: file.size,
      sha256: file.bytes ? sha256(file.bytes) : "",
      revision: record.revision,
      version: record.version,
      state: record.state,
      title: record.title,
      drawingNumber: record.partNumber,
      description: record.description,
      category: record.category,
      jobNumber: record.jobNumber,
      createdBy: record.createdBy,
      checkedIn: record.checkedIn,
      properties: record.extra,
      unsupported: file.unsupported,
      missing: false,
      headerOk: file.unsupported ? false : headerOk,
      detail: file.note || problem || "",
    });
    ordinal += 1;
  }
  records.forEach((record, index) => {
    if (used.has(index)) return;
    const relative = safeRelative(`${record.folderPath}/${record.fileName}`.replace(/\\/g, "/")) ?? record.fileName;
    sources.push({
      ordinal,
      relativePath: relative,
      filename: record.fileName || "missing.dwg",
      folderPath: record.folderPath.replace(/\\/g, "/"),
      size: 0,
      sha256: "",
      revision: record.revision,
      version: record.version,
      state: record.state,
      title: record.title,
      drawingNumber: record.partNumber,
      description: record.description,
      category: record.category,
      jobNumber: record.jobNumber,
      createdBy: record.createdBy,
      checkedIn: record.checkedIn,
      properties: record.extra,
      unsupported: false,
      missing: true,
      headerOk: false,
      detail: "",
    });
    ordinal += 1;
  });
  return sources;
}

async function titleReadAllowed(batch: BatchRow, env: Env): Promise<boolean> {
  if (batch.source === "zip") return true;
  if (!batch.source_path) return false;
  try {
    await resolveImportRoot(importRootsFromEnv(env), batch.source_path);
    return true;
  } catch {
    return false;
  }
}

/**
 * Fill blank CSV fields from the DWG. dwg2dxf sees a temp copy of the bytes, never the vault path.
 * A folder outside CROK_DRAWING_IMPORT_ROOTS does not start the program.
 */
async function applyTitleBlocks(
  sql: Sql,
  actor: VaultActor,
  batch: BatchRow,
  loaded: Loaded[],
  sources: SourceFile[],
  env: Env,
  readDxf: (bytes: Buffer) => Promise<TitleDxfRead>,
): Promise<void> {
  const settings = await loadTitleSettings(sql, actor.shopId);
  const tags = settings.tags ?? [...DEFAULT_TITLE_TAGS];
  const allowed = settings.enabled && (await titleReadAllowed(batch, env));
  const byPath = new Map(loaded.map((file) => [file.relativePath, file]));
  let toolMissing = false;
  for (const source of sources) {
    const file = byPath.get(source.relativePath);
    const csvMaterial = materialFromProperties(source.properties);
    let titleBlock: TitleBlockState = settings.enabled ? "skipped" : "off";
    let attributes: Record<string, string> = {};
    let properties: Record<string, string> = {};
    const readable = Boolean(file?.bytes && source.headerOk && !source.missing && !source.unsupported && acceptDwgHeader(file.bytes));
    if (readable && !settings.enabled) titleBlock = "off";
    else if (readable && !allowed) titleBlock = "unavailable";
    else if (readable && toolMissing) titleBlock = "unavailable";
    else if (readable && file?.bytes) {
      const read = await readDxf(file.bytes);
      if (!read.ok) {
        if (read.missing) toolMissing = true;
        titleBlock = "unavailable";
      } else {
        const parsed = parseTitleBlock(read.dxf);
        attributes = parsed.attributes;
        properties = parsed.properties;
        titleBlock = "ok";
      }
    }
    const filled = fillFromTitleBlock({
      csv: {
        partNumber: source.drawingNumber,
        title: source.title,
        description: source.description,
        revision: source.revision,
        material: csvMaterial,
      },
      attributes,
      properties,
      tags,
      titleBlock,
    });
    source.drawingNumber = filled.drawingNumber;
    source.title = filled.title;
    source.description = filled.description;
    source.revision = filled.revision;
    source.material = filled.material;
    source.fieldSources = filled.sources;
    source.titleBlock = filled.titleBlock;
    if (filled.material && filled.sources.material !== "csv") {
      source.properties = { ...source.properties, Material: filled.material };
    }
  }
}

function importFileProperties(file: PlannedFile): string {
  const shop: Record<string, string> = {};
  for (const [key, value] of Object.entries(file.properties)) {
    if (!key.startsWith("_") && value) shop[key] = value;
  }
  if (file.createdBy) shop.createdBy = file.createdBy;
  if (file.checkedIn) shop.checkedIn = file.checkedIn;
  if (file.version) shop.version = file.version;
  return JSON.stringify({
    ...shop,
    _sources: file.fieldSources ?? null,
    _titleBlock: file.titleBlock ?? "",
    _material: file.material ?? "",
  });
}

async function quotaRoom(sql: Sql, shopId: string): Promise<number | null> {
  const vols = await sql.query<{ quota_bytes: string | number; used_bytes: string | number | null }>(
    `select v.quota_bytes, v.used_bytes
       from company_module_volume m
       join storage_volume v on v.id = m.volume_id
      where m.module_id = 'engineering' and v.status <> 'retired'
      order by v.id
      limit 1`,
    [],
  );
  const quota = Number(vols[0]?.quota_bytes ?? 0);
  if (!quota) return null;
  if (vols[0]?.used_bytes != null) return Math.max(0, quota - Number(vols[0].used_bytes));
  const sum = await sql.query<{ n: string | number }>(
    `select coalesce(sum(size_bytes), 0) as n from drawing_revisions where shop_id = $1 and deleted_at is null`,
    [shopId],
  );
  return Math.max(0, quota - Number(sum[0]?.n ?? 0));
}

async function importFolders(sql: Sql, shopId: string) {
  const rows = await sql.query<{ id: string | number; parent_id: string | number | null; name: string }>(
    `select id, parent_id, name from drawing_folders where shop_id = $1 and deleted_at is null`,
    [shopId],
  );
  return rows.map((row) => ({
    id: String(row.id),
    parentId: row.parent_id == null ? null : String(row.parent_id),
    name: row.name,
  }));
}

async function existingHits(sql: Sql, shopId: string): Promise<VaultHit[]> {
  const rows = await sql.query<{
    drawing_id: string | number;
    drawing_number: string | null;
    revision: string | null;
    filename: string | null;
    sha256: string | null;
    folder_id: string | number | null;
  }>(
    `select d.id as drawing_id, d.drawing_number, d.folder_id, coalesce(r.source_revision, d.revision_label, '') as revision,
            r.original_filename as filename, r.sha256
       from drawing_revisions r
       join drawings d on d.id = r.drawing_id and d.shop_id = r.shop_id
      where r.shop_id = $1 and r.deleted_at is null and d.deleted_at is null`,
    [shopId],
  );
  return rows.map((row) => ({
    drawingId: String(row.drawing_id),
    drawingNumber: row.drawing_number ?? "",
    revision: row.revision ?? "",
    filename: row.filename ?? "",
    folderId: row.folder_id == null ? null : String(row.folder_id),
    sha256: row.sha256 ?? "",
  }));
}

async function collect(sql: Sql, actor: VaultActor, batch: BatchRow, cap: number, blocked: readonly string[]): Promise<Loaded[]> {
  if (batch.source === "zip") return loadZipFiles(await zipBuffer(sql, actor, batch), cap, blocked);
  return loadFolderFiles(batch.source_path, cap, blocked);
}

function parseMapping(raw: string): Record<string, string> {
  if (!raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return parsed as Record<string, string>;
  } catch {
    return {};
  }
}

export async function previewDrawingImport(
  sql: Sql,
  actor: VaultActor,
  batchId: string,
  opts?: { env?: Env; readDxf?: (bytes: Buffer) => Promise<TitleDxfRead> },
): Promise<EngineeringNotFound | { counts: PlanCounts }> {
  const closed = await opened(sql);
  if (closed) return closed;
  guard(actor);
  const batch = await loadBatch(sql, actor, batchId);
  refuseDeskAdd(batch.mapping);
  if (batch.status === "running" || batch.status === "undone") throw new Error("That import is already running.");
  const cap = await maxFile(sql, actor.shopId);
  const blocked = await vaultBlocklist(sql, actor.shopId);
  const loaded = await collect(sql, actor, batch, cap, blocked);
  const mapping = parseMapping(batch.mapping);
  const sources = buildSources(loaded, batch.csv_text, mapping, blocked);
  const env = opts?.env ?? process.env;
  const readDxf = opts?.readDxf ?? ((bytes: Buffer) => readTitleDxf(bytes, { binary: env.CROK_DWG2DXF }));
  await applyTitleBlocks(sql, actor, batch, loaded, sources, env, readDxf);
  const planned = planImport(sources, await existingHits(sql, actor.shopId), batch.conflict, await quotaRoom(sql, actor.shopId), {
    folders: await importFolders(sql, actor.shopId),
    targetFolderId: batch.target_folder_id == null ? null : String(batch.target_folder_id),
  });
  const counts = countPlan(planned);
  await sql.query(`delete from drawing_import_files where batch_id = $1 and shop_id = $2`, [batch.id, actor.shopId]);
  for (let i = 0; i < planned.length; i += 1) {
    const file = planned[i]!;
    const properties = importFileProperties(file);
    await sql.query(
      `insert into drawing_import_files (
         shop_id, batch_id, ordinal, relative_path, filename, folder_path, size_bytes, sha256,
         revision_label, version_label, state_name, drawing_number, title, category, description,
         job_number, properties, plan, result, message
       ) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20)`,
      [
        actor.shopId,
        batch.id,
        i,
        file.relativePath,
        file.filename,
        file.folderPath,
        file.size,
        file.sha256 || null,
        file.revision,
        file.version,
        file.state,
        file.plannedNumber || file.drawingNumber,
        file.title,
        file.category,
        file.description,
        file.jobNumber,
        properties,
        file.action,
        file.action,
        file.message,
      ],
    );
  }
  await sql.query(
    `update drawing_import_batches set status = 'preview', summary = $3, error = '', updated_at = now() where id = $1 and shop_id = $2`,
    [batch.id, actor.shopId, JSON.stringify(counts)],
  );
  await audit(sql, actor, "import.preview", `${counts.files} files`);
  return { counts };
}

type FileRow = {
  id: string | number;
  ordinal: number;
  relative_path: string;
  filename: string;
  folder_path: string;
  size_bytes: string | number;
  sha256: string | null;
  revision_label: string;
  version_label: string;
  state_name: string;
  drawing_number: string;
  title: string;
  category: string;
  description: string;
  job_number: string;
  properties: string;
  plan: string;
};

async function claimFile(sql: Sql, shopId: string, batchId: string | number): Promise<FileRow | null> {
  const rows = await sql.query<FileRow>(
    `update drawing_import_files f
        set result = 'working'
       from (
         select id from drawing_import_files
          where batch_id = $1 and shop_id = $2 and result in ('import', 'revision', 'rename')
          order by ordinal
          limit 1
       ) picked
      where f.id = picked.id and f.result in ('import', 'revision', 'rename')
      returning f.id, f.ordinal, f.relative_path, f.filename, f.folder_path, f.size_bytes, f.sha256,
                f.revision_label, f.version_label, f.state_name, f.drawing_number, f.title, f.category,
                f.description, f.job_number, f.properties, f.plan`,
    [batchId, shopId],
  );
  return rows[0] ?? null;
}

async function ensurePath(sql: Sql, actor: VaultActor, parentId: string | null, folderPath: string): Promise<string | null> {
  const trimmed = folderPath.trim().replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
  if (!trimmed) return parentId;
  const safe = safeRelative(trimmed);
  if (!safe) throw new Error("That file path is not allowed.");
  let parent = parentId;
  for (const part of safe.split("/")) {
    const name = cleanFolderName(part);
    const existing = await sql.query<{ id: string | number }>(
      `select id from drawing_folders
        where shop_id = $1 and deleted_at is null and lower(name) = lower($2)
          and parent_id is not distinct from $3::bigint`,
      [actor.shopId, name, parent],
    );
    if (existing[0]) {
      parent = String(existing[0].id);
      continue;
    }
    const created = await addFolder(sql, actor, { parentId: parent, name });
    if (!created || !("id" in created)) throw new Error(DENIED);
    parent = created.id;
  }
  return parent;
}

async function jobIdFor(sql: Sql, shopId: string, jobNumber: string): Promise<number | null> {
  if (!jobNumber.trim()) return null;
  const rows = await sql.query<{ id: number }>(
    `select id from field_jobs where shop_id = $1 and number = $2 limit 1`,
    [shopId, jobNumber.trim()],
  );
  return rows[0] ? Number(rows[0].id) : null;
}

async function bytesFor(sql: Sql, actor: VaultActor, batch: BatchRow, relativePath: string, zip: Buffer | null, cap: number): Promise<Buffer> {
  if (batch.source === "zip") {
    if (!zip) throw new Error("That zip is still uploading.");
    const meta = readZipIndex(zip).find((entry) => !entry.directory && entry.name.replace(/\\/g, "/") === relativePath);
    if (!meta) throw new Error("That file is not in the zip.");
    return readZipEntry(zip, meta);
  }
  const abs = path.resolve(batch.source_path, relativePath);
  return readImportFile(batch.source_path, abs, cap);
}

async function writeOne(
  sql: Sql,
  actor: VaultActor,
  batch: BatchRow,
  file: FileRow,
  zip: Buffer | null,
  cap: number,
  blocked: readonly string[],
): Promise<{ result: string; message: string }> {
  const prior = await sql.query<{ id: string | number; drawing_id: string | number }>(
    `select id, drawing_id from drawing_revisions
      where shop_id = $1 and import_batch_id = $2 and sha256 = $3 and original_filename = $4 and deleted_at is null
      limit 1`,
    [actor.shopId, batch.id, file.sha256, file.filename],
  );
  if (prior[0]) {
    await sql.query(
      `update drawing_import_files set result = 'imported', drawing_id = $3, revision_id = $4 where id = $1 and shop_id = $2`,
      [file.id, actor.shopId, prior[0].drawing_id, prior[0].id],
    );
    return { result: "imported", message: "Already written." };
  }
  const room = await quotaRoom(sql, actor.shopId);
  if (room != null && Number(file.size_bytes) > room) {
    await sql.query(
      `update drawing_import_files
          set result = 'quota', message = 'Stopped before the volume quota.'
        where batch_id = $1 and shop_id = $2 and (id = $3 or result in ('import', 'revision', 'rename'))`,
      [batch.id, actor.shopId, file.id],
    );
    return { result: "quota", message: "Stopped before the volume quota." };
  }
  const bytes = await bytesFor(sql, actor, batch, file.relative_path, zip, cap);
  const digest = sha256(bytes);
  if (file.sha256 && digest !== file.sha256) throw new Error("The file changed after the dry run.");
  const refused = vaultFileProblem(file.filename, bytes, blocked);
  if (refused) {
    await audit(sql, actor, "upload.refused", `${file.filename}: ${refused}`);
    throw new Error(refused);
  }
  let number = file.drawing_number.trim();
  if (!number && file.plan !== "revision") {
    number = await allocateDrawingNumber(sql, actor.shopId, actor.userId);
    await sql.query(
      `update drawing_import_files set drawing_number = $3
        where batch_id = $1 and shop_id = $2 and drawing_number = '' and folder_path = $4 and lower(filename) = lower($5)`,
      [batch.id, actor.shopId, number, file.folder_path, file.filename],
    );
  }
  const states = await sql.query<{ id: string | number; name: string }>(
    `select id, name from drawing_states where shop_id = $1 and deleted_at is null order by sort_order, id`,
    [actor.shopId],
  );
  const matched = matchStateName(
    states.map((state) => ({ id: String(state.id), name: state.name })),
    file.state_name,
  ) ?? (states[0] ? { id: String(states[0].id), name: states[0].name } : null);
  const status = workflowStatusForState(matched?.name ?? "WIP");
  const parent = batch.target_folder_id == null ? null : String(batch.target_folder_id);
  const folderId = await ensurePath(sql, actor, parent, file.folder_path);
  const linkedJob = await jobIdFor(sql, actor.shopId, file.job_number);
  const jobNote = file.job_number.trim() && linkedJob == null ? " Job was not linked." : "";
  const stored = await acceptDrawingBytes(sql, { shopId: actor.shopId, bytes, filename: file.filename });
  let drawingId = "";
  let revising = file.plan === "revision";
  if (revising) {
    const found = number
      ? await sql.query<{ id: string | number }>(
          `select id from drawings
            where shop_id = $1 and deleted_at is null and lower(drawing_number) = lower($2)
              and folder_id is not distinct from $3::bigint
            order by id limit 1`,
          [actor.shopId, number, folderId],
        )
      : await sql.query<{ id: string | number }>(
          `select drawing_id as id from drawing_import_files
            where batch_id = $1 and shop_id = $2 and result in ('imported', 'renamed')
              and folder_path = $3 and lower(filename) = lower($4) and drawing_id is not null
            order by ordinal desc limit 1`,
          [batch.id, actor.shopId, file.folder_path, file.filename],
        );
    if (found[0]) {
      drawingId = String(found[0].id);
      await sql.query(
        `update drawings
            set revision_label = $3::text,
                title = coalesce(nullif($4::text, ''), title),
                discipline = coalesce(nullif($5::text, ''), discipline),
                state_id = coalesce($6::bigint, state_id),
                status = $7,
                field_job_id = coalesce(field_job_id, $8::int),
                updated_at = now()
          where id = $1 and shop_id = $2`,
        [drawingId, actor.shopId, file.revision_label || null, file.title, file.category, matched?.id ?? null, status, linkedJob],
      );
    } else {
      revising = false;
    }
  }
  if (!revising) {
    const created = await sql.query<{ id: string | number }>(
      `insert into drawings (
         shop_id, field_job_id, folder_id, state_id, import_batch_id, drawing_number, title, discipline, revision_label, status, created_by
       ) values ($1, $2::int, $3::bigint, $4::bigint, $5::bigint, $6, $7, $8, $9, $10, $11)
       returning id`,
      [
        actor.shopId,
        linkedJob,
        folderId,
        matched?.id ?? null,
        batch.id,
        number || null,
        file.title || null,
        file.category || null,
        file.revision_label || null,
        status,
        actor.userId,
      ],
    );
    drawingId = String(created[0]!.id);
  }
  const revisions = await sql.query<{ id: string | number }>(
    `insert into drawing_revisions (
       shop_id, drawing_id, volume_id, volume_key, sha256, size_bytes, original_filename, comment, created_by,
       revision_status, import_batch_id, source_revision, source_state, properties
     ) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
     returning id`,
    [
      actor.shopId,
      drawingId,
      stored.volumeId,
      stored.volumeKey,
      stored.sha256,
      stored.size,
      file.filename,
      file.description.slice(0, 2000),
      actor.userId,
      status,
      batch.id,
      file.revision_label,
      file.state_name,
      publicProperties(file.properties || "{}"),
    ],
  );
  const result = file.plan === "rename" ? "renamed" : "imported";
  const message = `${file.plan === "rename" ? "Imported as a new name." : "Imported."}${jobNote}`;
  await sql.query(
    `update drawing_import_files
        set result = $3, message = $4, drawing_id = $5, revision_id = $6, drawing_number = $7
      where id = $1 and shop_id = $2`,
    [file.id, actor.shopId, result, message, drawingId, revisions[0]!.id, number],
  );
  await sql.query(
    `update drawing_import_batches set bytes_written = bytes_written + $3, updated_at = now() where id = $1 and shop_id = $2`,
    [batch.id, actor.shopId, stored.size],
  );
  return { result, message };
}

export async function advanceDrawingImport(
  sql: Sql,
  actor: VaultActor,
  batchId: string,
): Promise<EngineeringNotFound | { status: string; busy: boolean; processed: number }> {
  const closed = await opened(sql);
  if (closed) return closed;
  guard(actor);
  const locked = await sql.query<{ id: string | number }>(
    `update drawing_import_batches
        set lock_until = now() + interval '2 minutes', status = 'running', updated_at = now()
      where id = $1 and shop_id = $2
        and status in ('running', 'paused')
        and step_up_at is not null
        and (lock_until is null or lock_until < now())
      returning id`,
    [batchId, actor.shopId],
  );
  if (!locked[0]) {
    const batch = await loadBatch(sql, actor, batchId);
    refuseDeskAdd(batch.mapping);
    if (batch.step_up_at == null) throw new Error("Confirm with your sign-in method first. Nothing was changed.");
    if (batch.status === "done" || batch.status === "canceled" || batch.status === "failed" || batch.status === "undone") {
      return { status: batch.status, busy: false, processed: 0 };
    }
    return { status: batch.status, busy: true, processed: 0 };
  }
  let processed = 0;
  try {
    await sql.query(
      `update drawing_import_files set result = plan
        where batch_id = $1 and shop_id = $2 and result = 'working' and plan in ('import', 'revision', 'rename')`,
      [batchId, actor.shopId],
    );
    const batch = await loadBatch(sql, actor, batchId);
    refuseDeskAdd(batch.mapping);
    const cap = await maxFile(sql, actor.shopId);
    const blocked = await vaultBlocklist(sql, actor.shopId);
    const zip = batch.source === "zip" ? await zipBuffer(sql, actor, batch) : null;
    const inTx = await transactionOpen(sql);
    for (let n = 0; n < SLICE; n += 1) {
      const file = await claimFile(sql, actor.shopId, batch.id);
      if (!file) break;
      if (inTx) await sql.query(`savepoint crok_import_file`);
      try {
        const outcome = await writeOne(sql, actor, batch, file, zip, cap, blocked);
        if (inTx) await sql.query(`release savepoint crok_import_file`);
        processed += 1;
        if (outcome.result === "quota") break;
      } catch (err) {
        if (inTx) await sql.query(`rollback to savepoint crok_import_file`);
        const message = isUniqueViolation(err)
          ? "That drawing number is already in the vault."
          : err instanceof Error
            ? err.message
            : "That file was not imported.";
        await sql.query(
          `update drawing_import_files set result = 'failed', message = $3 where id = $1 and shop_id = $2`,
          [file.id, actor.shopId, message.slice(0, 300)],
        );
        processed += 1;
      }
    }
    const left = await sql.query<{ n: number }>(
      `select count(*)::int as n from drawing_import_files
        where batch_id = $1 and shop_id = $2 and result in ('import', 'revision', 'rename', 'working')`,
      [batch.id, actor.shopId],
    );
    const status = Number(left[0]?.n ?? 0) === 0 ? "done" : "running";
    await sql.query(
      `update drawing_import_batches set status = $3, lock_until = null, updated_at = now()
        where id = $1 and shop_id = $2 and status = 'running'`,
      [batch.id, actor.shopId, status],
    );
    if (status === "done") {
      await audit(sql, actor, "import.done", String(batch.id));
      await releaseImportZip(sql, actor, batchId, "import-committed");
    }
    const now = await loadBatch(sql, actor, batchId);
    return { status: now.status, busy: false, processed };
  } catch (err) {
    if (err instanceof ImportBatchFailed) throw err;
    const detail = err instanceof Error ? err.message : "The import stopped.";
    try {
      await markImportFailed(sql, actor, batchId, detail);
    } catch {
      /* The shop transaction is aborted. The handler writes the failed status after rollback. */
    }
    throw new ImportBatchFailed(String(batchId), detail);
  }
}

export async function beginDrawingImport(
  sql: Sql,
  actor: VaultActor,
  batchId: string,
  grantId: string,
  env: Env,
): Promise<EngineeringNotFound | { status: string; busy: boolean; processed: number }> {
  const closed = await opened(sql);
  if (closed) return closed;
  guard(actor);
  const batch = await loadBatch(sql, actor, batchId);
  refuseDeskAdd(batch.mapping);
  if (batch.status !== "preview") throw new Error("Run the dry run before importing.");
  await stepUp(sql, actor, "drawing.import", grantId, env, batchId);
  await sql.query(
    `update drawing_import_batches set status = 'running', step_up_at = now(), error = '', updated_at = now()
      where id = $1 and shop_id = $2 and status = 'preview'`,
    [batch.id, actor.shopId],
  );
  await audit(sql, actor, "import.start", String(batch.id));
  return advanceDrawingImport(sql, actor, batchId);
}

export async function pauseDrawingImport(
  sql: Sql,
  actor: VaultActor,
  batchId: string,
): Promise<EngineeringNotFound | { ok: true }> {
  const closed = await opened(sql);
  if (closed) return closed;
  guard(actor);
  await sql.query(
    `update drawing_import_batches set status = 'paused', lock_until = null, updated_at = now()
      where id = $1 and shop_id = $2 and status = 'running'`,
    [batchId, actor.shopId],
  );
  await audit(sql, actor, "import.pause", batchId);
  return { ok: true };
}

export async function cancelDrawingImport(
  sql: Sql,
  actor: VaultActor,
  batchId: string,
): Promise<EngineeringNotFound | { ok: true }> {
  const closed = await opened(sql);
  if (closed) return closed;
  guard(actor);
  await sql.query(
    `update drawing_import_files set result = 'canceled', message = 'Canceled.'
      where batch_id = $1 and shop_id = $2 and result in ('import', 'revision', 'rename', 'working')`,
    [batchId, actor.shopId],
  );
  await sql.query(
    `update drawing_import_batches set status = 'canceled', lock_until = null, updated_at = now()
      where id = $1 and shop_id = $2 and status in ('running', 'paused', 'preview', 'staged')`,
    [batchId, actor.shopId],
  );
  await audit(sql, actor, "import.cancel", batchId);
  await releaseImportZip(sql, actor, batchId, "import-cancelled");
  return { ok: true };
}

export async function undoDrawingImport(
  sql: Sql,
  actor: VaultActor,
  batchId: string,
  grantId: string,
  env: Env,
): Promise<EngineeringNotFound | { ok: true }> {
  const closed = await opened(sql);
  if (closed) return closed;
  guard(actor);
  const batch = await loadBatch(sql, actor, batchId);
  refuseDeskAdd(batch.mapping);
  if (batch.status === "running") throw new Error("Cancel the import before undoing it.");
  await stepUp(sql, actor, "drawing.import-undo", grantId, env, batchId);
  await sql.query(
    `update drawing_revisions set deleted_at = now(), deleted_by = $3
      where shop_id = $1 and import_batch_id = $2 and deleted_at is null`,
    [actor.shopId, batch.id, actor.userId],
  );
  await sql.query(
    `update drawings d
        set deleted_at = now(), deleted_by = $3, updated_at = now()
      where d.shop_id = $1 and d.import_batch_id = $2 and d.deleted_at is null
        and not exists (
          select 1 from drawing_revisions r
           where r.drawing_id = d.id and r.shop_id = d.shop_id and r.deleted_at is null
        )`,
    [actor.shopId, batch.id, actor.userId],
  );
  await sql.query(
    `update drawings d
        set revision_label = sub.source_revision,
            status = sub.revision_status,
            updated_at = now()
       from (
         select distinct on (drawing_id) drawing_id, source_revision, revision_status
           from drawing_revisions
          where shop_id = $1 and deleted_at is null
            and drawing_id in (select drawing_id from drawing_revisions where shop_id = $1 and import_batch_id = $2)
          order by drawing_id, id desc
       ) sub
      where d.id = sub.drawing_id and d.shop_id = $1 and d.deleted_at is null`,
    [actor.shopId, batch.id],
  );
  await sql.query(
    `update drawing_import_batches
        set status = 'undone', undone_at = now(), undone_by = $3, lock_until = null, updated_at = now()
      where id = $1 and shop_id = $2`,
    [batch.id, actor.shopId, actor.userId],
  );
  await audit(sql, actor, "import.undo", String(batch.id));
  return { ok: true };
}

export type ImportView = {
  id: string;
  source: string;
  status: string;
  conflict: ConflictChoice;
  targetFolderId: string | null;
  error: string;
  counts: PlanCounts;
  processed: number;
  total: number;
  headers: string[];
  detected: HeaderKind | "";
  mapping: Record<string, string>;
  rows: {
    path: string;
    plan: string;
    result: string;
    message: string;
    size: number;
    drawingNumber: string;
    title: string;
    description: string;
    revision: string;
    material: string;
    sources: FieldSources;
    titleBlock: TitleBlockState;
    titleNote: string;
  }[];
};

const EMPTY_COUNTS: PlanCounts = {
  files: 0,
  drawings: 0,
  revisions: 0,
  bytes: 0,
  conflicts: 0,
  duplicates: 0,
  unsupported: 0,
  missing: 0,
  quota: 0,
};

export async function readDrawingImport(sql: Sql, actor: VaultActor, batchId: string): Promise<EngineeringNotFound | ImportView> {
  const closed = await opened(sql);
  if (closed) return closed;
  guard(actor);
  const batch = await loadBatch(sql, actor, batchId);
  refuseDeskAdd(batch.mapping);
  const files = await sql.query<{
    relative_path: string;
    plan: string;
    result: string;
    message: string;
    size_bytes: string | number;
    drawing_number: string;
    title: string;
    description: string;
    revision_label: string;
    properties: string;
  }>(
    `select relative_path, plan, result, message, size_bytes, drawing_number, title, description, revision_label, properties
       from drawing_import_files where batch_id = $1 and shop_id = $2
       order by ordinal limit 40`,
    [batch.id, actor.shopId],
  );
  const totals = await sql.query<{ n: number; done: number }>(
    `select count(*)::int as n,
            count(*) filter (where result not in ('import', 'revision', 'rename', 'working'))::int as done
       from drawing_import_files where batch_id = $1 and shop_id = $2`,
    [batch.id, actor.shopId],
  );
  let counts = EMPTY_COUNTS;
  if (batch.summary.trim()) {
    try {
      counts = { ...EMPTY_COUNTS, ...(JSON.parse(batch.summary) as PlanCounts) };
    } catch {
      counts = EMPTY_COUNTS;
    }
  }
  const table = batch.csv_text.trim() ? parseCsv(batch.csv_text) : { headers: [], rows: [] };
  return {
    id: String(batch.id),
    source: batch.source,
    status: batch.status,
    conflict: batch.conflict,
    targetFolderId: batch.target_folder_id == null ? null : String(batch.target_folder_id),
    error: batch.error,
    counts,
    processed: Number(totals[0]?.done ?? 0),
    total: Number(totals[0]?.n ?? 0),
    headers: table.headers,
    detected: table.headers.length ? detectImportHeaders(table.headers) : "",
    mapping: parseMapping(batch.mapping),
    rows: files.map((row) => {
      const meta = readImportMeta(row.properties);
      return {
        path: row.relative_path,
        plan: row.plan,
        result: row.result,
        message: row.message,
        size: Number(row.size_bytes),
        drawingNumber: row.drawing_number,
        title: row.title,
        description: row.description,
        revision: row.revision_label,
        material: meta.material,
        sources: meta.sources,
        titleBlock: meta.titleBlock,
        titleNote: meta.titleBlock === "unavailable" ? TITLE_BLOCK_UNAVAILABLE : "",
      };
    }),
  };
}

function csvCell(value: string): string {
  if (/[",\n]/.test(value)) return `"${value.replace(/"/g, '""')}"`;
  return value;
}

export async function drawingImportLog(sql: Sql, actor: VaultActor, batchId: string): Promise<EngineeringNotFound | { filename: string; text: string }> {
  const closed = await opened(sql);
  if (closed) return closed;
  guard(actor);
  const batch = await loadBatch(sql, actor, batchId);
  refuseDeskAdd(batch.mapping);
  const rows = await sql.query<{
    relative_path: string;
    result: string;
    message: string;
    sha256: string | null;
    size_bytes: string | number;
    drawing_number: string;
    revision_label: string;
  }>(
    `select relative_path, result, message, sha256, size_bytes, drawing_number, revision_label
       from drawing_import_files where batch_id = $1 and shop_id = $2 order by ordinal`,
    [batch.id, actor.shopId],
  );
  const header = "Path,Result,Message,SHA256,Bytes,Drawing number,Revision";
  const lines = rows.map((row) =>
    [row.relative_path, row.result, row.message, row.sha256 ?? "", String(row.size_bytes), row.drawing_number, row.revision_label]
      .map((value) => csvCell(String(value)))
      .join(","),
  );
  return { filename: `drawing-import-${batch.id}.csv`, text: [header, ...lines].join("\n") };
}

export async function suggestSheet(sql: Sql, actor: VaultActor, source: "vault" | "pdm" | "folder" | "zip", csvText: string) {
  const closed = await opened(sql);
  if (closed) return closed;
  guard(actor);
  const table = parseCsv(csvText);
  const detected = table.headers.length ? detectImportHeaders(table.headers) : "custom";
  const saved = await rememberedMapping(sql, actor, source);
  const detectedMapping = suggestImportMapping(table.headers, detected);
  return {
    detected,
    headers: table.headers,
    suggested: Object.keys(saved).length ? saved : detectedMapping,
  };
}
