/**
 * Staged points import. Rows live on shop_import_batches (kind bid_points),
 * shop_import_rows, and shop_import_files for that shop. The estimate and
 * the Builder tables are not written.
 */
import { requireCleanUploadRetry } from "./file-scan.ts";
import { assertSpreadsheetZip } from "./spreadsheet-zip.ts";
import {
  BID_POINTS_KIND,
  BidPointsError,
  type BidPointsPreview,
  type ColumnKey,
  type ColumnMap,
  COLUMN_KEYS,
  type PackageSetup,
  type PointSource,
  type SheetLine,
  type StoredSetup,
  assertBidPointsRole,
  MAX_POINT_COLUMNS,
  MAX_POINT_ROWS,
  assertColumnMap,
  assertDraftEstimate,
  assertPackage,
  assertPointsFileSize,
  columnNames,
  combineColumnMap,
  emptyColumnMap,
  extractPoints,
  groupPoints,
  guessColumnMap,
  parseCsvPoints,
  sniffPointsFile,
} from "./bid-points-core.ts";

export type Q = <T>(text: string, params?: unknown[]) => Promise<T[]>;

export type BidPointsActor = {
  userId: string;
  shopId: string;
  role: string;
  isOwner: boolean;
};

type ProjectRow = { id: number | string; number: string; name: string; status: string; bid_state: string | null };

export async function listBidPointDrafts(q: Q, actor: BidPointsActor): Promise<{ id: number; number: string; name: string }[]> {
  assertBidPointsRole(actor);
  const rows = await q<ProjectRow>(
    `select id, number, name, status, bid_state from projects
     where user_id = $1 and status = 'estimate' and coalesce(nullif(bid_state, ''), 'draft') = 'draft'
     order by number
     limit 200`,
    [actor.shopId],
  );
  return rows.map((row) => ({ id: Number(row.id), number: row.number, name: row.name }));
}

export async function startBidPointsBatch(
  q: Q,
  actor: BidPointsActor,
  input: PackageSetup & { projectId: number },
): Promise<{ batchId: number }> {
  assertBidPointsRole(actor);
  assertPackage(input);
  const project = await loadProject(q, actor.shopId, input.projectId);
  if (!project) throw new BidPointsError("Pick a draft estimate.");
  assertDraftEstimate(project.status, project.bid_state);
  await q(
    `update shop_import_batches set status = 'discarded'
     where shop_id = $1 and created_by = $2 and kind = $3 and status = 'staged'`,
    [actor.shopId, actor.userId, BID_POINTS_KIND],
  );
  const options: StoredSetup = {
    projectId: Number(project.id),
    projectNumber: project.number,
    marking: "Internal",
    documents: {
      points: input.documents.points,
      equipment: input.documents.equipment,
      specs: false,
      drawings: false,
    },
    primary: input.primary,
    definitions: {
      area: input.definitions.area.trim(),
      system: input.definitions.system.trim(),
      zone: input.definitions.zone.trim(),
    },
    buildType: input.buildType,
  };
  const inserted = await q<{ id: number | string }>(
    `insert into shop_import_batches
       (shop_id, kind, filename, source_format, status, headers, mapping, options, summary, created_by)
     values ($1, $2, '', 'crok', 'staged', '[]'::jsonb, '{}'::jsonb, $3::jsonb, '{}'::jsonb, $4)
     returning id`,
    [actor.shopId, BID_POINTS_KIND, JSON.stringify(options), actor.userId],
  );
  const batchId = Number(inserted[0]?.id);
  if (!batchId) throw new BidPointsError("Could not stage that import.");
  return { batchId };
}

/** Scan, sniff, and stage one spreadsheet onto a batch. Does not touch the estimate. */
export async function acceptBidPointsFile(
  q: Q,
  actor: BidPointsActor,
  input: { batchId: number; filename: string; bytes: Uint8Array },
): Promise<BidPointsPreview> {
  assertBidPointsRole(actor);
  assertPointsFileSize(input.bytes.byteLength);
  await requireCleanUploadRetry(input.bytes, "upload");
  const table = await readPointsSheet(input.filename, input.bytes);
  const batch = await loadBatch(q, actor, input.batchId);
  const setup = setupOf(batch.options);
  const named = await rememberedNames(q, actor);
  const mapping = combineColumnMap(table.headers, named, guessColumnMap(table.headers));
  const filename = input.filename.replace(/[/\\]/g, "").slice(0, 180) || "points.csv";
  await q(`delete from shop_import_rows where batch_id = $1 and shop_id = $2`, [input.batchId, actor.shopId]);
  await q(`delete from shop_import_files where batch_id = $1 and shop_id = $2`, [input.batchId, actor.shopId]);
  await q(
    `insert into shop_import_files (shop_id, batch_id, filename, mime, bytes, scan_status)
     values ($1, $2, $3, $4, $5, 'clean')`,
    [actor.shopId, input.batchId, filename, sniffPointsFile(input.filename, input.bytes).mime, Buffer.from(input.bytes)],
  );
  await insertLines(q, actor.shopId, input.batchId, table.sheet, table.rows);
  await q(
    `update shop_import_batches
     set filename = $3, headers = $4::jsonb, mapping = $5::jsonb, row_count = $6, options = $7::jsonb
     where id = $1 and shop_id = $2 and kind = $8 and status = 'staged'`,
    [
      input.batchId,
      actor.shopId,
      filename,
      JSON.stringify(table.headers),
      JSON.stringify(mapping),
      table.rows.length,
      JSON.stringify({ ...setup, sheet: table.sheet }),
      BID_POINTS_KIND,
    ],
  );
  const preview = await regroup(q, actor, input.batchId, mapping);
  return { ...preview, remembered: named != null && COLUMN_KEYS.some((key) => named[key] && mapping[key] != null && namedHeaderHit(table.headers, named, key)) };
}

export async function saveBidPointsMapping(q: Q, actor: BidPointsActor, batchId: number, mapping: ColumnMap): Promise<BidPointsPreview> {
  assertBidPointsRole(actor);
  const batch = await loadBatch(q, actor, batchId);
  const headers = stringList(batch.headers);
  if (!headers.length) throw new BidPointsError("Upload a spreadsheet first.");
  assertColumnMap(headers, mapping);
  await q(
    `update shop_import_batches set mapping = $3::jsonb where id = $1 and shop_id = $2 and kind = $4 and status = 'staged'`,
    [batchId, actor.shopId, JSON.stringify(mapping), BID_POINTS_KIND],
  );
  await rememberMapping(q, actor, columnNames(headers, mapping));
  return regroup(q, actor, batchId, mapping);
}

export async function readBidPointsPreview(q: Q, actor: BidPointsActor, batchId: number): Promise<BidPointsPreview> {
  assertBidPointsRole(actor);
  const batch = await loadBatch(q, actor, batchId);
  return regroup(q, actor, batchId, mapOf(batch.mapping));
}

async function regroup(q: Q, actor: BidPointsActor, batchId: number, mapping: ColumnMap): Promise<BidPointsPreview> {
  const batch = await loadBatch(q, actor, batchId);
  const setup = setupOf(batch.options);
  const headers = stringList(batch.headers);
  const stored = await q<{ row_no: number | string; raw: unknown }>(
    `select row_no, raw from shop_import_rows where batch_id = $1 and shop_id = $2 order by row_no`,
    [batchId, actor.shopId],
  );
  const sheet = typeof asRecord(batch.options).sheet === "string" ? String(asRecord(batch.options).sheet) : "csv";
  const sources: PointSource[] = stored.map((row) => {
    const raw = asRecord(row.raw);
    const cells = Array.isArray(raw.cells) ? raw.cells.map((cell) => String(cell ?? "")) : [];
    const lineSheet = typeof raw.sheet === "string" && raw.sheet ? raw.sheet : sheet;
    return extractPoints(lineSheet, [{ row: Number(row.row_no), cells }], mapping)[0]!;
  });
  const tree = groupPoints(sources, setup.definitions);
  const issues = new Map<number, { status: string; message: string }>();
  for (const issue of tree.unmapped) issues.set(issue.row, { status: "skipped", message: issue.reason });
  for (const issue of tree.ambiguous) issues.set(issue.row, { status: "flagged", message: issue.reason });
  for (const row of stored) {
    const rowNo = Number(row.row_no);
    const mark = issues.get(rowNo) ?? { status: "staged", message: "" };
    await q(
      `update shop_import_rows set status = $4, message = $5
       where batch_id = $1 and shop_id = $2 and row_no = $3`,
      [batchId, actor.shopId, rowNo, mark.status, mark.message],
    );
  }
  const errorCount = tree.unmapped.length + tree.ambiguous.length;
  await q(
    `update shop_import_batches set summary = $3::jsonb, error_count = $4, mapping = $5::jsonb
     where id = $1 and shop_id = $2 and kind = $6 and status = 'staged'`,
    [batchId, actor.shopId, JSON.stringify(tree), errorCount, JSON.stringify(mapping), BID_POINTS_KIND],
  );
  return {
    batchId,
    filename: batch.filename,
    headers,
    mapping,
    remembered: false,
    setup,
    tree,
    previewOnly: true,
  };
}

async function loadProject(q: Q, shopId: string, projectId: number): Promise<ProjectRow | null> {
  const rows = await q<ProjectRow>(
    `select id, number, name, status, bid_state from projects where id = $1 and user_id = $2`,
    [projectId, shopId],
  );
  return rows[0] ?? null;
}

type BatchRow = {
  id: number | string;
  status: string;
  headers: unknown;
  mapping: unknown;
  options: unknown;
  filename: string;
};

async function loadBatch(q: Q, actor: BidPointsActor, batchId: number): Promise<BatchRow> {
  const rows = await q<BatchRow>(
    `select id, status, headers, mapping, options, filename
     from shop_import_batches
     where id = $1 and shop_id = $2 and kind = $3`,
    [batchId, actor.shopId, BID_POINTS_KIND],
  );
  const row = rows[0];
  if (!row) throw new BidPointsError("Import not found.");
  if (row.status !== "staged") throw new BidPointsError("That import is no longer a preview.");
  return row;
}

async function rememberedNames(q: Q, actor: BidPointsActor): Promise<Partial<Record<ColumnKey, string>> | null> {
  const name = actor.userId.slice(0, 80);
  if (!name) return null;
  const rows = await q<{ mapping: unknown }>(
    `select mapping from shop_import_templates
     where shop_id = $1 and kind = $2 and lower(name) = lower($3)`,
    [actor.shopId, BID_POINTS_KIND, name],
  );
  if (!rows[0]) return null;
  const record = asRecord(rows[0].mapping);
  const named: Partial<Record<ColumnKey, string>> = {};
  for (const key of COLUMN_KEYS) {
    if (typeof record[key] === "string" && record[key]) named[key] = String(record[key]);
  }
  return Object.keys(named).length ? named : null;
}

async function rememberMapping(q: Q, actor: BidPointsActor, named: Partial<Record<ColumnKey, string>>): Promise<void> {
  const name = actor.userId.slice(0, 80);
  if (!name) return;
  const existing = await q<{ id: number | string }>(
    `select id from shop_import_templates where shop_id = $1 and kind = $2 and lower(name) = lower($3)`,
    [actor.shopId, BID_POINTS_KIND, name],
  );
  if (existing[0]) {
    await q(`update shop_import_templates set mapping = $2::jsonb, source_format = 'crok' where id = $1`, [
      Number(existing[0].id),
      JSON.stringify(named),
    ]);
    return;
  }
  await q(
    `insert into shop_import_templates (shop_id, kind, name, source_format, mapping, created_by)
     values ($1, $2, $3, 'crok', $4::jsonb, $5)`,
    [actor.shopId, BID_POINTS_KIND, name, JSON.stringify(named), actor.userId],
  );
}

async function insertLines(q: Q, shopId: string, batchId: number, sheet: string, lines: SheetLine[]): Promise<void> {
  for (let i = 0; i < lines.length; i += 80) {
    const slice = lines.slice(i, i + 80);
    const params: unknown[] = [];
    const tuples = slice.map((line, idx) => {
      const base = idx * 4;
      params.push(batchId, shopId, line.row, JSON.stringify({ sheet, cells: line.cells }));
      return `($${base + 1},$${base + 2},$${base + 3},$${base + 4}::jsonb,'staged','')`;
    });
    await q(
      `insert into shop_import_rows (batch_id, shop_id, row_no, raw, status, message) values ${tuples.join(",")}`,
      params,
    );
  }
}

async function readPointsSheet(filename: string, bytes: Uint8Array): Promise<{ sheet: string; headers: string[]; rows: SheetLine[] }> {
  const sniffed = sniffPointsFile(filename, bytes);
  if (sniffed.kind === "csv") {
    return { sheet: "csv", ...parseCsvPoints(new TextDecoder("utf-8").decode(bytes)) };
  }
  try {
    await assertSpreadsheetZip(bytes);
  } catch (err) {
    throw new BidPointsError(err instanceof Error ? err.message : "That file is not an .xlsx spreadsheet.");
  }
  const XLSX = await import("xlsx");
  const book = XLSX.read(bytes, { type: "array", raw: false });
  const sheetName = book.SheetNames[0];
  const sheet = sheetName ? book.Sheets[sheetName] : undefined;
  if (!sheetName || !sheet?.["!ref"]) throw new BidPointsError("That workbook has no sheet.");
  const range = XLSX.utils.decode_range(sheet["!ref"]);
  const matrix = XLSX.utils.sheet_to_json<(string | number | null)[]>(sheet, {
    header: 1,
    raw: false,
    defval: "",
    blankrows: true,
  });
  const headers = (matrix[0] ?? []).slice(0, MAX_POINT_COLUMNS).map((cell, i) => String(cell ?? "").replace(/\u0000/g, "").trim().slice(0, 500) || `Column ${i + 1}`);
  if (!headers.some((header) => header && !header.startsWith("Column "))) {
    throw new BidPointsError("The first row should be column headers.");
  }
  const rows: SheetLine[] = [];
  for (let i = 1; i < matrix.length; i += 1) {
    const cells = (matrix[i] ?? []).slice(0, headers.length).map((cell) => String(cell ?? "").replace(/\u0000/g, "").trim().slice(0, 500));
    if (!cells.some(Boolean)) continue;
    while (cells.length < headers.length) cells.push("");
    rows.push({ row: range.s.r + 1 + i, cells });
    if (rows.length > MAX_POINT_ROWS) throw new BidPointsError("That sheet has too many rows.");
  }
  return { sheet: sheetName.slice(0, 80), headers, rows };
}

function namedHeaderHit(headers: string[], named: Partial<Record<ColumnKey, string>>, key: ColumnKey): boolean {
  const want = (named[key] ?? "").trim().toLowerCase();
  return Boolean(want) && headers.some((header) => header.trim().toLowerCase() === want);
}

function setupOf(value: unknown): StoredSetup {
  const record = asRecord(value);
  const documents = asRecord(record.documents);
  const definitions = asRecord(record.definitions);
  return {
    projectId: Number(record.projectId) || 0,
    projectNumber: typeof record.projectNumber === "string" ? record.projectNumber : "",
    marking: typeof record.marking === "string" ? record.marking : "",
    documents: {
      points: documents.points === true,
      equipment: documents.equipment === true,
      specs: false,
      drawings: false,
    },
    primary: typeof record.primary === "string" ? record.primary : "",
    definitions: {
      area: typeof definitions.area === "string" ? definitions.area : "",
      system: typeof definitions.system === "string" ? definitions.system : "",
      zone: typeof definitions.zone === "string" ? definitions.zone : "",
    },
    buildType: typeof record.buildType === "string" ? record.buildType : "",
  };
}

function mapOf(value: unknown): ColumnMap {
  const record = asRecord(value);
  const map = emptyColumnMap();
  for (const key of COLUMN_KEYS) {
    const idx = record[key];
    map[key] = typeof idx === "number" && Number.isInteger(idx) ? idx : null;
  }
  return map;
}

function stringList(value: unknown): string[] {
  const list = Array.isArray(value) ? value : typeof value === "string" ? (JSON.parse(value) as unknown[]) : [];
  return list.map((item) => String(item ?? ""));
}

function asRecord(value: unknown): Record<string, unknown> {
  if (typeof value === "string") {
    try {
      return asRecord(JSON.parse(value));
    } catch {
      return {};
    }
  }
  if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
  return {};
}
