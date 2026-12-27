/**
 * Shared importer. The accounting importer keeps its own tables and commit.
 * Every other module stages through here: preview, one transaction, undo, and a log.
 * Each committed row is stamped with source_format (xero stays out of Local AI).
 */
import { ACCEPTED_ESTIMATE_LOCK, WON_ESTIMATE_LOCK } from "./accepted-estimate-lock.ts";
import { AcctError, type Query } from "./accounting-core.ts";
import { autoMapFields, isReportChrome, mappingFromNames, readTable, splitHeader } from "./accounting-import-core.ts";
import { bomColumnMap, bomPresetForFormat } from "./bom-presets.ts";
import { applyFileMarks, matchImportFile, prepareAttachment, type ScanFn, type StagedFile } from "./shared-import-files.ts";
import { checkRows, writeRow, type CheckedRow } from "./shared-import-modules.ts";
import {
  ImportError,
  SHARED_FIELDS,
  SHARED_KINDS,
  UNREADABLE_TABLE,
  assertImportAdmin,
  sharedSourceFormat,
  type ImportActor,
  type ImportOptions,
  type SharedFormat,
  type SharedKind,
} from "./shared-import-meta.ts";

export { ImportError, assertImportAdmin };
export type { ImportActor, CheckedRow };

const MAX_ROWS = 5000;
const MAX_BYTES = 10 * 1024 * 1024;

export type StageSharedInput = {
  kind: SharedKind;
  filename: string;
  bytes: Uint8Array;
  sourceFormat?: string | null;
  templateId?: number | null;
  options?: ImportOptions;
  /** Resume zip or receipt zip. Scanned before anything is committed. */
  attachment?: { filename: string; bytes: Uint8Array } | null;
  scan?: ScanFn;
};

function asJson<T>(value: unknown, fallback: T): T {
  if (typeof value === "string") {
    try {
      return JSON.parse(value) as T;
    } catch {
      return fallback;
    }
  }
  return (value ?? fallback) as T;
}

type Batch = {
  id: number;
  kind: SharedKind;
  filename: string;
  source_format: string;
  status: string;
  headers: string[];
  mapping: Record<string, number | null>;
  options: ImportOptions;
  row_count: number;
  summary: Record<string, unknown>;
};

async function log(q: Query, actor: ImportActor, batchId: number | null, action: string, detail: string) {
  await q(
    `insert into shop_import_log (shop_id, batch_id, actor_id, action, detail) values ($1, $2, $3, $4, $5)`,
    [actor.shopId, batchId, actor.userId, action, detail.slice(0, 500)],
  );
}

async function loadBatch(q: Query, actor: ImportActor, id: number): Promise<Batch> {
  const rows = await q<Batch>(
    `select id, kind, filename, source_format, status, headers, mapping, options, row_count, summary
     from shop_import_batches where id = $1 and shop_id = $2`,
    [id, actor.shopId],
  );
  const b = rows[0];
  if (!b) throw new ImportError("Import not found.");
  b.headers = asJson(b.headers, []);
  b.mapping = asJson(b.mapping, {});
  b.options = asJson(b.options, {});
  b.summary = asJson(b.summary, {});
  return b;
}

/** Accounting's header finder wants two columns. A roster can be one column. */
function splitOneColumn(rows: string[][]): { headers: string[]; data: { rowNo: number; cells: string[] }[] } {
  try {
    return splitHeader(rows);
  } catch (err) {
    if (!(err instanceof AcctError)) throw err;
    const filled = (r: string[]) => r.filter((c) => String(c).trim() !== "").length;
    const hi = rows.findIndex((r) => filled(r) >= 1 && !isReportChrome(r));
    if (hi < 0) throw err;
    const headers = rows[hi].map((c) => String(c).trim());
    const data: { rowNo: number; cells: string[] }[] = [];
    rows.slice(hi + 1).forEach((cells, i) => {
      if (!filled(cells) || isReportChrome(cells)) return;
      data.push({ rowNo: hi + i + 2, cells: cells.map((c) => String(c).trim()) });
    });
    if (!data.length) throw err;
    return { headers, data };
  }
}

function requireOptions(kind: SharedKind, options: ImportOptions) {
  if (kind === "cost_codes") {
    const name = (options.templateName ?? "").trim();
    const jobId = Number(options.fieldJobId ?? 0);
    const jobNumber = (options.jobNumber ?? "").trim();
    if (!name && !jobId && !jobNumber) throw new ImportError("Pick a job or name a cost-code template.");
    if (name && (jobId || jobNumber)) throw new ImportError("Save the list on a job or as a template, not both.");
  }
  if ((kind === "estimate_lines" || kind === "takeoff_lines") && !(options.projectNumber ?? "").trim()) {
    throw new ImportError("Enter the estimate number these lines belong to.");
  }
  if (kind === "expenses" && !(options.projectNumber ?? "").trim()) {
    throw new ImportError("Enter the job or estimate number these expenses belong to.");
  }
}

export async function stageShared(q: Query, actor: ImportActor, input: StageSharedInput): Promise<number> {
  assertImportAdmin(actor);
  if (!SHARED_KINDS.includes(input.kind)) throw new ImportError("Pick what you are importing.");
  if (input.bytes.byteLength > MAX_BYTES) throw new ImportError("Files up to 10 MB.");
  const options: ImportOptions = {
    fieldJobId: input.options?.fieldJobId ?? null,
    jobNumber: (input.options?.jobNumber ?? "").trim() || null,
    templateName: (input.options?.templateName ?? "").trim() || null,
    projectNumber: (input.options?.projectNumber ?? "").trim() || null,
    recruitJob: (input.options?.recruitJob ?? "").trim() || null,
  };
  requireOptions(input.kind, options);
  if (input.attachment && input.kind !== "candidates" && input.kind !== "expenses") {
    throw new ImportError("Only candidates and expenses take a zip of files.");
  }
  if (input.attachment && input.attachment.bytes.byteLength > MAX_BYTES) throw new ImportError("The zip can be up to 10 MB.");
  let headers: string[];
  let data: { rowNo: number; cells: string[] }[];
  try {
    const rows = readTable(input.filename, input.bytes, input.kind);
    const table = splitOneColumn(rows);
    headers = table.headers;
    data = table.data;
  } catch (err) {
    if (err instanceof AcctError) throw new ImportError(err.message);
    throw err;
  }
  if (!data.length) throw new ImportError("No rows under the header.");
  if (data.length > MAX_ROWS) throw new ImportError(`Up to ${MAX_ROWS} rows per file.`);
  if (tableContainsNul(headers, data)) throw new ImportError(UNREADABLE_TABLE);
  let mapping = autoMapFields(SHARED_FIELDS[input.kind], headers);
  let format = sharedSourceFormat(input.sourceFormat) ?? "crok";
  if (input.kind === "bom") {
    const preset = bomColumnMap(bomPresetForFormat(format), headers);
    for (const [key, idx] of Object.entries(preset)) if (idx != null) mapping[key] = idx;
  }
  if (input.templateId) {
    const t = (await q<{ mapping: Record<string, string | null>; source_format: string; kind: string }>(
      `select mapping, source_format, kind from shop_import_templates where id = $1 and shop_id = $2`,
      [input.templateId, actor.shopId],
    ))[0];
    if (!t || t.kind !== input.kind) throw new ImportError("Template not found.");
    mapping = mappingFromNames(asJson(t.mapping, {}), headers, mapping);
    format = sharedSourceFormat(t.source_format) ?? format;
  }
  const id = (await q<{ id: number }>(
    `insert into shop_import_batches (shop_id, kind, filename, source_format, headers, mapping, options, row_count, created_by)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9) returning id`,
    [actor.shopId, input.kind, input.filename.slice(0, 200), format, JSON.stringify(headers), JSON.stringify(mapping), JSON.stringify(options), data.length, actor.userId],
  ))[0].id;
  for (let i = 0; i < data.length; i += 200) {
    const chunk = data.slice(i, i + 200);
    await q(
      `insert into shop_import_rows (batch_id, shop_id, row_no, raw)
       select $1, $2, r.row_no, r.raw from jsonb_to_recordset($3::jsonb) as r(row_no int, raw jsonb)`,
      [id, actor.shopId, JSON.stringify(chunk.map((r) => ({ row_no: r.rowNo, raw: r.cells })))],
    );
  }
  if (input.attachment && (input.kind === "candidates" || input.kind === "expenses")) {
    const hints = data.map((r) => ({
      rowNo: r.rowNo,
      wanted: cell(r.cells, mapping, input.kind === "candidates" ? "resume" : "receipt"),
      name: cell(r.cells, mapping, input.kind === "candidates" ? "name" : "vendor"),
      email: cell(r.cells, mapping, "email"),
    }));
    const files = await prepareAttachment({
      kind: input.kind,
      filename: input.attachment.filename,
      bytes: input.attachment.bytes,
      rows: hints,
      scan: input.scan,
    });
    for (const file of files) await insertFile(q, actor, Number(id), file);
  }
  await log(q, actor, id, "stage", `${input.kind} ${input.filename} ${format}`);
  return Number(id);
}

/** A NUL in a cell becomes `\\u0000` in jsonb and Postgres rejects the insert. */
export function tableContainsNul(headers: string[], rows: { cells: string[] }[]): boolean {
  return headers.some((h) => h.includes("\0")) || rows.some((r) => r.cells.some((c) => c.includes("\0")));
}

function cell(cells: string[], mapping: Record<string, number | null>, key: string): string {
  const i = mapping[key];
  return typeof i === "number" ? String(cells[i] ?? "").trim() : "";
}

async function insertFile(q: Query, actor: ImportActor, batchId: number, file: StagedFile): Promise<void> {
  await q(
    `insert into shop_import_files (shop_id, batch_id, filename, mime, bytes, scan_status, matched_row)
     values ($1, $2, $3, $4, case when $5::text is null then null else decode($5, 'base64') end, $6, $7)`,
    [actor.shopId, batchId, file.filename, file.mime, file.base64 ? file.base64 : null, file.scanStatus, file.matchedRow],
  );
}

async function checked(q: Query, actor: ImportActor, b: Batch): Promise<CheckedRow[]> {
  const raws = await q<{ row_no: number; raw: string[] }>(
    `select row_no, raw from shop_import_rows where batch_id = $1 and shop_id = $2 order by row_no`,
    [b.id, actor.shopId],
  );
  return checkRows(
    q,
    actor,
    b.kind,
    raws.map((r) => ({ rowNo: r.row_no, cells: asJson<string[]>(r.raw, []) })),
    b.mapping,
    b.options,
  );
}

export type SharedPreview = {
  batch: { id: number; kind: SharedKind; filename: string; sourceFormat: string; status: string; rowCount: number };
  headers: string[];
  mapping: Record<string, number | null>;
  rows: CheckedRow[];
  fileNotes: string[];
  counts: { create: number; skip: number; error: number; flag: number };
};

async function loadFiles(q: Query, actor: ImportActor, batchId: number): Promise<StagedFile[]> {
  const rows = await q<{ filename: string; mime: string; scan_status: StagedFile["scanStatus"]; matched_row: number | null }>(
    `select filename, mime, scan_status, matched_row from shop_import_files where batch_id = $1 and shop_id = $2 order by id`,
    [batchId, actor.shopId],
  );
  return rows.map((r) => ({
    filename: r.filename,
    mime: r.mime ?? "",
    base64: "",
    scanStatus: r.scan_status,
    matchedRow: r.matched_row == null ? null : Number(r.matched_row),
    problem: r.scan_status === "infected" ? `${r.filename} failed the virus scan.` : r.scan_status === "error" && !r.mime ? `${r.filename} could not be read.` : undefined,
  }));
}

/** Re-match after the column mapping changes. Scan results stay as they were. */
async function rematchFiles(q: Query, actor: ImportActor, b: Batch): Promise<StagedFile[]> {
  if (b.kind !== "candidates" && b.kind !== "expenses") return [];
  const raws = await q<{ row_no: number; raw: string[] }>(
    `select row_no, raw from shop_import_rows where batch_id = $1 and shop_id = $2 order by row_no`,
    [b.id, actor.shopId],
  );
  const hints = raws.map((r) => {
    const cells = asJson<string[]>(r.raw, []);
    return {
      rowNo: Number(r.row_no),
      wanted: cell(cells, b.mapping, b.kind === "candidates" ? "resume" : "receipt"),
      name: cell(cells, b.mapping, b.kind === "candidates" ? "name" : "vendor"),
      email: cell(cells, b.mapping, "email"),
    };
  });
  const files = await q<{ id: number; filename: string }>(
    `select id, filename from shop_import_files where batch_id = $1 and shop_id = $2 order by id`,
    [b.id, actor.shopId],
  );
  for (const file of files) {
    await q(`update shop_import_files set matched_row = $2 where id = $1 and shop_id = $3`, [
      file.id,
      matchImportFile(file.filename, hints),
      actor.shopId,
    ]);
  }
  return loadFiles(q, actor, Number(b.id));
}

async function rowsAndFiles(q: Query, actor: ImportActor, b: Batch): Promise<{ rows: CheckedRow[]; problems: string[] }> {
  const checkedRows = await checked(q, actor, b);
  if (b.kind !== "candidates" && b.kind !== "expenses") return { rows: checkedRows, problems: [] };
  const files = await rematchFiles(q, actor, b);
  const applied = applyFileMarks(checkedRows, files);
  if (b.kind === "candidates" && files.length && !(b.options.recruitJob ?? "").trim()) {
    applied.problems.push("Name the recruit job these resumes belong to.");
  }
  return applied;
}

export async function previewShared(q: Query, actor: ImportActor, batchId: number, limit = 200): Promise<SharedPreview> {
  assertImportAdmin(actor);
  const b = await loadBatch(q, actor, batchId);
  const { rows, problems } = await rowsAndFiles(q, actor, b);
  const counts = { create: 0, skip: 0, error: 0, flag: 0 };
  for (const r of rows) counts[r.action] += 1;
  counts.error += problems.length;
  await q(`update shop_import_batches set error_count = $2 where id = $1 and shop_id = $3`, [b.id, counts.error, actor.shopId]);
  const first = [...rows.filter((r) => r.action === "error" || r.action === "flag"), ...rows.filter((r) => r.action === "create" || r.action === "skip")].slice(0, limit);
  return {
    batch: { id: Number(b.id), kind: b.kind, filename: b.filename, sourceFormat: b.source_format, status: b.status, rowCount: b.row_count },
    headers: b.headers,
    mapping: b.mapping,
    rows: first,
    fileNotes: problems,
    counts,
  };
}

export async function setSharedMapping(q: Query, actor: ImportActor, batchId: number, mapping: Record<string, number | null>): Promise<void> {
  assertImportAdmin(actor);
  const b = await loadBatch(q, actor, batchId);
  if (b.status !== "staged") throw new ImportError("This import is already done.");
  const clean: Record<string, number | null> = {};
  for (const f of SHARED_FIELDS[b.kind]) {
    const i = mapping[f.key];
    clean[f.key] = typeof i === "number" && i >= 0 && i < b.headers.length ? i : null;
  }
  await q(`update shop_import_batches set mapping = $3 where id = $1 and shop_id = $2`, [batchId, actor.shopId, JSON.stringify(clean)]);
  await log(q, actor, batchId, "map", "mapping saved");
}

export async function saveSharedTemplate(q: Query, actor: ImportActor, input: { batchId: number; name: string }): Promise<number> {
  assertImportAdmin(actor);
  const b = await loadBatch(q, actor, input.batchId);
  const name = input.name.trim().slice(0, 80);
  if (!name) throw new ImportError("Name the template.");
  const byName: Record<string, string | null> = {};
  for (const [k, i] of Object.entries(b.mapping)) byName[k] = typeof i === "number" ? b.headers[i] ?? null : null;
  const id = (await q<{ id: number }>(
    `insert into shop_import_templates (shop_id, kind, name, source_format, mapping, created_by)
     values ($1, $2, $3, $4, $5, $6)
     on conflict (shop_id, kind, lower(name)) do update set mapping = excluded.mapping, source_format = excluded.source_format
     returning id`,
    [actor.shopId, b.kind, name, b.source_format, JSON.stringify(byName), actor.userId],
  ))[0].id;
  return Number(id);
}

async function withTx<T>(q: Query, fn: () => Promise<T>): Promise<T> {
  await q("begin");
  try {
    const out = await fn();
    await q("commit");
    return out;
  } catch (err) {
    await q("rollback").catch(() => undefined);
    throw err;
  }
}

async function stamp(q: Query, actor: ImportActor, table: string, id: string, format: string, batchId: number) {
  await q(
    `insert into import_source_stamps (shop_id, entity_table, entity_id, source_format, batch_id)
     values ($1, $2, $3, $4, $5)
     on conflict (shop_id, entity_table, entity_id) do update
       set source_format = excluded.source_format, batch_id = excluded.batch_id`,
    [actor.shopId, table, id, format, batchId],
  );
}

export type SharedCommit = { imported: number; skipped: number; flagged: number };

async function commitBody(q: Query, actor: ImportActor, batchId: number): Promise<SharedCommit> {
  assertImportAdmin(actor);
  const b = await loadBatch(q, actor, batchId);
  if (b.status !== "staged") throw new ImportError("This import is already done.");
  const { rows, problems } = await rowsAndFiles(q, actor, b);
  const errors = rows.filter((r) => r.action === "error");
  if (errors.length || problems.length) {
    if (!errors.length) throw new ImportError(problems[0] || "Fix the file before importing.");
    const detail = errors[0]?.errors[0] ?? "";
    throw new ImportError(`${errors.length} row${errors.length === 1 ? " has" : "s have"} errors. Fix the file or mapping before importing. ${detail}`.trim());
  }
  const format = sharedSourceFormat(b.source_format);
  const ctx = { batchId: Number(b.id), assemblies: new Map<string, number>(), companies: new Map<string, string>() };
  let imported = 0;
  let skipped = 0;
  let flagged = 0;
  for (const r of rows) {
    if (r.action === "skip") {
      await q(`update shop_import_rows set status = 'skipped', message = $3 where batch_id = $1 and row_no = $2`, [b.id, r.rowNo, r.note.slice(0, 300)]);
      skipped += 1;
      continue;
    }
    const written = await writeRow(q, actor, b.kind, r, format, ctx);
    const stamped = [{ table: written.table, ids: written.ids }, ...(written.extras ?? [])];
    for (const entry of stamped) for (const id of entry.ids) await stamp(q, actor, entry.table, id, format ?? "crok", Number(b.id));
    await q(
      `update shop_import_rows set status = $3, message = $4, entity_table = $5, entity_id = $6, entity_ids = $7
       where batch_id = $1 and row_no = $2`,
      [b.id, r.rowNo, r.action === "flag" ? "flagged" : "imported", r.note.slice(0, 300), written.table, written.ids[0] ?? "", JSON.stringify(written.ids)],
    );
    if (r.action === "flag") flagged += 1;
    else imported += 1;
  }
  const summary = { imported, skipped, flagged };
    await q(`delete from shop_import_files where batch_id = $1 and shop_id = $2`, [b.id, actor.shopId]);
    await q(
      `update shop_import_batches set status = 'committed', committed_at = now(), summary = $3, error_count = 0 where id = $1 and shop_id = $2`,
      [b.id, actor.shopId, JSON.stringify(summary)],
    );
  await log(q, actor, Number(b.id), "commit", JSON.stringify(summary));
  return summary;
}

/** All rows or none. `inTx` when the caller already began a transaction (Postgres). */
export async function commitShared(q: Query, actor: ImportActor, batchId: number, opts: { inTx?: boolean } = {}): Promise<SharedCommit> {
  if (opts.inTx) return commitBody(q, actor, batchId);
  return withTx(q, () => commitBody(q, actor, batchId));
}

const UNDO: Record<string, string> = {
  crm_accounts: `delete from crm_accounts where id = $1::uuid and shop_id = $2 and $3::text is not null`,
  crm_contacts: `delete from crm_contacts where id = $1::uuid and shop_id = $2 and $3::text is not null`,
  crm_opportunities: `delete from crm_opportunities where id = $1::uuid and shop_id = $2 and $3::text is not null`,
  field_jobs: `delete from field_jobs where id = $1::int and shop_id = $2 and $3::text is not null`,
  job_cost_codes: `delete from job_cost_codes c using field_jobs j where c.id = $1::int and c.field_job_id = j.id and j.shop_id = $2 and $3::text is not null`,
  cost_code_templates: `delete from cost_code_templates where id = $1::int and shop_id = $2 and $3::text is not null`,
  line_items: `delete from line_items li using projects p
    where li.id = $1::int and li.project_id = p.id
      and (p.user_id = $2 or p.user_id = $3 or p.user_id in (select user_id from employees where shop_id = $2 and user_id is not null))`,
  time_segments: `delete from time_segments where id = $1::int and user_id in (
      select user_id from employees where shop_id = $2 and user_id is not null union select $3)`,
  employees: `delete from employees where id = $1::int and shop_id = $2 and $3::text is not null`,
  parts: `delete from parts where id = $1::int and (user_id = $2 or user_id = $3)`,
  expense_items: `with gone as (
      delete from expense_items e using projects p
      where e.id = $1::int and e.project_id = p.id
        and (p.user_id = $2 or p.user_id = $3 or p.user_id in (select user_id from employees where shop_id = $2 and user_id is not null))
      returning e.document_id
    )
    delete from documents d where d.id in (select document_id from gone where document_id is not null)`,
  recruit_candidate: `delete from recruit_candidate where id = $1::int and shop_id = $2 and $3::text is not null`,
  assembly_members: `delete from assembly_members m using parts a where m.id = $1::int and m.assembly_id = a.id and (a.user_id = $2 or a.user_id = $3)`,
};

async function undoBody(q: Query, actor: ImportActor, batchId: number): Promise<void> {
  assertImportAdmin(actor);
  const b = await loadBatch(q, actor, batchId);
  if (b.status !== "committed") throw new ImportError("Only a committed import can be undone.");
  const rows = await q<{ entity_table: string; entity_ids: string[] }>(
    `select entity_table, entity_ids from shop_import_rows
     where batch_id = $1 and shop_id = $2 and status in ('imported', 'flagged')
     order by row_no desc`,
    [b.id, actor.shopId],
  );
  const timeIds = rows.flatMap((row) => (row.entity_table === "time_segments" ? asJson<string[]>(row.entity_ids, []) : []));
  if (timeIds.length) {
    const locked = await q<{ week_start: string; status: string }>(
      `select distinct w.week_start::text as week_start, w.status
       from time_segments s
       join time_weeks w on w.user_id = s.user_id
         and s.work_date >= w.week_start and s.work_date < w.week_start + 7
       where s.id = any($1::int[]) and w.status in ('submitted', 'approved')
       order by week_start`,
      [timeIds.map((id) => Number(id))],
    );
    if (locked[0]) {
      const week = String(locked[0].week_start).slice(0, 10);
      throw new ImportError(`Week of ${week} is ${locked[0].status}, so those hours stay.`);
    }
  }
  const undone = new Set<string>();
  for (const row of rows) {
    const sql = UNDO[row.entity_table];
    if (!sql) throw new ImportError("This import cannot be undone.");
    const ids = asJson<string[]>(row.entity_ids, []);
    for (const id of ids) {
      if (row.entity_table === "line_items") {
        const hit = await q<{ bid_state: string; status: string }>(
          `select p.bid_state, p.status from line_items li join projects p on p.id = li.project_id
            where li.id = $1::int and (p.bid_state in ('published', 'accepted') or p.status = 'won') limit 1`,
          [id],
        );
        if (hit[0]?.status === "won") throw new ImportError(WON_ESTIMATE_LOCK);
        if (hit[0]) throw new ImportError(hit[0].bid_state === "published" ? "This revision was submitted. Create a revision to change it." : ACCEPTED_ESTIMATE_LOCK);
      }
      await q(sql, [id, actor.shopId, actor.userId]);
      undone.add(`${row.entity_table}|${id}`);
    }
  }
  const stamped = await q<{ entity_table: string; entity_id: string }>(
    `select entity_table, entity_id from import_source_stamps where shop_id = $1 and batch_id = $2`,
    [actor.shopId, b.id],
  );
  for (const extra of stamped) {
    if (undone.has(`${extra.entity_table}|${extra.entity_id}`)) continue;
    const sql = UNDO[extra.entity_table];
    if (!sql) continue;
    await q(sql, [extra.entity_id, actor.shopId, actor.userId]);
  }
  await q(`delete from shop_import_files where batch_id = $1 and shop_id = $2`, [b.id, actor.shopId]);
  await q(`delete from import_source_stamps where shop_id = $1 and batch_id = $2`, [actor.shopId, b.id]);
  await q(`update shop_import_batches set status = 'undone', undone_at = now() where id = $1 and shop_id = $2`, [b.id, actor.shopId]);
  await log(q, actor, Number(b.id), "undo", `${rows.length} rows`);
}

export async function undoShared(q: Query, actor: ImportActor, batchId: number, opts: { inTx?: boolean } = {}): Promise<void> {
  if (opts.inTx) return undoBody(q, actor, batchId);
  return withTx(q, () => undoBody(q, actor, batchId));
}

export async function discardShared(q: Query, actor: ImportActor, batchId: number): Promise<void> {
  assertImportAdmin(actor);
  const b = await loadBatch(q, actor, batchId);
  if (b.status !== "staged") throw new ImportError("Only an import that hasn't been committed can be discarded.");
  await q(`update shop_import_batches set status = 'discarded' where id = $1 and shop_id = $2`, [b.id, actor.shopId]);
  await q(`delete from shop_import_rows where batch_id = $1 and shop_id = $2`, [b.id, actor.shopId]);
  await q(`delete from shop_import_files where batch_id = $1 and shop_id = $2`, [b.id, actor.shopId]);
  await log(q, actor, Number(b.id), "discard", b.filename);
}

export async function listShared(q: Query, actor: ImportActor) {
  assertImportAdmin(actor);
  const rows = await q<{ id: number; kind: SharedKind; filename: string; source_format: string; status: string; row_count: number; created_at: string; summary: Record<string, unknown> }>(
    `select id, kind, filename, source_format, status, row_count, created_at::text, summary
     from shop_import_batches where shop_id = $1 order by created_at desc, id desc limit 50`,
    [actor.shopId],
  );
  return rows.map((r) => ({
    id: Number(r.id),
    kind: r.kind,
    filename: r.filename,
    sourceFormat: r.source_format,
    status: r.status,
    rowCount: r.row_count,
    createdAt: r.created_at,
    summary: asJson(r.summary, {}),
  }));
}

export async function listSharedLog(q: Query, actor: ImportActor) {
  assertImportAdmin(actor);
  const rows = await q<{ id: number; batch_id: number | null; action: string; detail: string; created_at: string }>(
    `select id, batch_id, action, detail, created_at::text from shop_import_log where shop_id = $1 order by id desc limit 50`,
    [actor.shopId],
  );
  return rows.map((r) => ({ id: Number(r.id), batchId: r.batch_id, action: r.action, detail: r.detail, createdAt: r.created_at }));
}
