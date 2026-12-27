/**
 * System import reads and writes. Every call runs on a connection that has
 * crok.install_scope = 'on' (withInstallScope), because the tables carry the
 * install policy. Callers pass a signed-in actor from the Diagnostics seat:
 * reading is the desk seat, changes need canWrite (the same rule as the coder desk).
 *
 * Step-up is the caller's job (system-import.ts spends system.import around
 * addFiles). The virus scan happens here, before any byte is stored.
 */
import { createHash, randomUUID } from "node:crypto";
import type { Query } from "./approvals-settings.ts";
import { assertDesk, assertDeskWrite, type DeskActor } from "./coder-desk-core.ts";
import { submitJob } from "./coder-desk-store.ts";
import { requireCleanUpload } from "./file-scan.ts";
import {
  IMPORT_FILE_MAX_BYTES,
  IMPORT_FILES_PER_CALL,
  IMPORT_TOTAL_MAX_BYTES,
  SystemImportError,
  cleanAnswers,
  cleanCategory,
  cleanFilename,
  cleanRisk,
  coderTaskText,
  decompose,
  excerptFor,
  fileKind,
  normalizeModel,
  readTables,
  type BusinessModel,
  type ImportDeskView,
  type ImportDetail,
  type InterviewAnswers,
  type TableView,
  type TaskRecord,
} from "./system-import-core.ts";

export type ImportActor = DeskActor & { userId: string };

const ID = /^[0-9a-f-]{36}$/i;

function iso(v: unknown): string {
  if (v instanceof Date) return v.toISOString();
  return v ? String(v) : "";
}

function arr(v: unknown): string[] {
  return Array.isArray(v) ? v.map(String) : [];
}

function json<T>(v: unknown, fallback: T): T {
  if (v == null) return fallback;
  if (typeof v === "string") {
    try {
      return JSON.parse(v) as T;
    } catch {
      return fallback;
    }
  }
  return v as T;
}

export function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function checkId(raw: string, what: string): string {
  const v = String(raw ?? "").trim();
  if (!ID.test(v)) throw new SystemImportError(404, what + " was not found.");
  return v;
}

export async function importTablesReady(q: Query): Promise<boolean> {
  const rows = await q<{ t: string | null }>(`select to_regclass('public.system_import_tasks')::text as t`);
  return Boolean(rows[0]?.t);
}

async function note(q: Query, importId: string, kind: string, actor: string, detail: string): Promise<void> {
  await q(`insert into system_import_events (import_id, kind, actor, detail) values ($1, $2, $3, $4)`, [importId, kind, actor, detail.slice(0, 500)]);
}

async function touch(q: Query, importId: string, status?: string): Promise<void> {
  if (status) await q(`update system_imports set status = $2, updated_at = now() where id = $1`, [importId, status]);
  else await q(`update system_imports set updated_at = now() where id = $1`, [importId]);
}

async function importRow(q: Query, id: string): Promise<{ id: string; name: string; status: string; synthetic: boolean; answers_json: unknown }> {
  const rows = await q<{ id: string; name: string; status: string; synthetic: boolean; answers_json: unknown }>(
    `select id, name, status, synthetic, answers_json from system_imports where id = $1`,
    [checkId(id, "That import")],
  );
  if (!rows[0]) throw new SystemImportError(404, "That import was not found.");
  return rows[0];
}

export async function readImportDesk(q: Query, actor: ImportActor): Promise<ImportDeskView> {
  assertDesk(actor);
  if (!(await importTablesReady(q))) return { ready: false, imports: [] };
  const rows = await q<{
    id: string; name: string; status: string; synthetic: boolean; created_at: unknown;
    files: number; version: number | null; model_status: string | null; tasks: number;
  }>(`select i.id, i.name, i.status, i.synthetic, i.created_at,
            (select count(*)::int from system_import_files f where f.import_id = i.id) as files,
            m.version, m.status as model_status,
            (select count(*)::int from system_import_tasks t where t.import_id = i.id and t.status <> 'replaced') as tasks
       from system_imports i
       left join lateral (
         select version, status from system_import_models where import_id = i.id and status <> 'replaced'
          order by version desc limit 1
       ) m on true
      order by i.created_at desc
      limit 100`);
  return {
    ready: true,
    imports: rows.map((r) => ({
      id: r.id,
      name: r.name,
      status: r.status,
      synthetic: Boolean(r.synthetic),
      createdAt: iso(r.created_at),
      fileCount: Number(r.files) || 0,
      modelVersion: Number(r.version) || 0,
      modelStatus: r.model_status ?? "",
      taskCount: Number(r.tasks) || 0,
    })),
  };
}

export async function readImport(q: Query, actor: ImportActor, id: string): Promise<ImportDetail> {
  assertDesk(actor);
  const row = await importRow(q, id);
  const files = await q<{ id: string; filename: string; kind: string; byte_size: number; sha256: string; added_at: unknown }>(
    `select id, filename, kind, byte_size, sha256, added_at from system_import_files where import_id = $1 order by added_at, filename`,
    [row.id],
  );
  const models = await q<{ id: string; version: number; source: string; model_name: string; note: string; status: string; model_json: unknown }>(
    `select id, version, source, model_name, note, status, model_json from system_import_models where import_id = $1 and status <> 'replaced' order by version desc limit 1`,
    [row.id],
  );
  const tasks = await q<{
    id: string; seq: number; task_key: string; title: string; goal: string; file_areas: unknown; acceptance: unknown;
    risk: string; autonomy_category: string; approval_required: boolean; depends_on: unknown; status: string; coder_job_id: string;
  }>(
    `select id, seq, task_key, title, goal, file_areas, acceptance, risk, autonomy_category, approval_required, depends_on, status, coder_job_id from system_import_tasks where import_id = $1 and status <> 'replaced' order by seq`,
    [row.id],
  );
  const events = await q<{ kind: string; detail: string; at: unknown }>(
    `select kind, detail, at from system_import_events where import_id = $1 order by id desc limit 40`,
    [row.id],
  );
  const m = models[0];
  return {
    id: row.id,
    name: row.name,
    status: row.status,
    synthetic: Boolean(row.synthetic),
    answers: cleanAnswers(json(row.answers_json, {})),
    files: files.map((f) => ({ id: f.id, filename: f.filename, kind: fileKind(f.filename), byteSize: Number(f.byte_size) || 0, sha256: f.sha256, addedAt: iso(f.added_at) })),
    model: m
      ? {
          id: m.id,
          version: Number(m.version),
          source: m.source === "local-model" ? "local-model" : "rules",
          modelName: m.model_name,
          note: m.note,
          status: m.status,
          model: normalizeModel(json(m.model_json, {})),
        }
      : null,
    tasks: tasks.map((t) => ({
      id: t.id,
      seq: Number(t.seq),
      key: t.task_key,
      title: t.title,
      goal: t.goal,
      fileAreas: arr(t.file_areas),
      acceptance: arr(t.acceptance),
      risk: cleanRisk(t.risk),
      autonomyCategory: cleanCategory(t.autonomy_category),
      approvalRequired: Boolean(t.approval_required),
      dependsOn: arr(t.depends_on),
      status: t.status,
      coderJobId: t.coder_job_id,
    })),
    events: events.map((e) => ({ kind: e.kind, detail: e.detail, at: iso(e.at) })),
  };
}

export async function createImport(q: Query, actor: ImportActor, input: { name: string; shopId?: string; synthetic?: boolean }): Promise<{ id: string }> {
  assertDeskWrite(actor);
  if (!(await importTablesReady(q))) throw new SystemImportError(409, "System import turns on when this change reaches production.");
  const name = String(input.name ?? "").replace(/\s+/g, " ").trim().slice(0, 120);
  if (!name) throw new SystemImportError(400, "Name the import first.");
  const id = randomUUID();
  await q(
    `insert into system_imports (id, shop_id, name, synthetic, created_by) values ($1, $2, $3, $4, $5)`,
    [id, String(input.shopId ?? ""), name, Boolean(input.synthetic), actor.userId],
  );
  await note(q, id, "created", actor.userId, input.synthetic ? "Synthetic sample import." : "");
  return { id };
}

/**
 * Store files on an import. Each one is virus-scanned before anything is written.
 * A file already on this import (same bytes) is skipped. The caller has already
 * spent the system.import grant in the same transaction.
 */
export async function addFiles(
  q: Query,
  actor: ImportActor,
  importId: string,
  files: readonly { filename: string; bytes: Uint8Array }[],
): Promise<{ added: number; skipped: number }> {
  assertDeskWrite(actor);
  const row = await importRow(q, importId);
  if (!files.length) throw new SystemImportError(400, "Pick at least one file.");
  if (files.length > IMPORT_FILES_PER_CALL) throw new SystemImportError(400, "Add at most " + IMPORT_FILES_PER_CALL + " files at a time.");
  const prepared = files.map((f) => {
    const filename = cleanFilename(f.filename);
    if (f.bytes.byteLength > IMPORT_FILE_MAX_BYTES) throw new SystemImportError(400, filename + " is over 10 MB.");
    if (!f.bytes.byteLength) throw new SystemImportError(400, filename + " is empty.");
    return { filename, bytes: f.bytes, sha: sha256Hex(f.bytes) };
  });
  const used = await q<{ n: number }>(`select coalesce(sum(byte_size), 0)::int as n from system_import_files where import_id = $1`, [row.id]);
  const total = (Number(used[0]?.n) || 0) + prepared.reduce((s, f) => s + f.bytes.byteLength, 0);
  if (total > IMPORT_TOTAL_MAX_BYTES) throw new SystemImportError(400, "One import holds at most 40 MB.");
  for (const f of prepared) await requireCleanUpload(f.bytes, f.filename);
  let added = 0;
  let skipped = 0;
  for (const f of prepared) {
    const done = await q<{ id: string }>(
      `insert into system_import_files (id, import_id, filename, kind, byte_size, sha256, scan_result, excerpt, data, added_by)
       values ($1, $2, $3, $4, $5, $6, 'clean', $7, $8, $9)
       on conflict (import_id, sha256) do nothing
       returning id`,
      [randomUUID(), row.id, f.filename, fileKind(f.filename), f.bytes.byteLength, f.sha, excerptFor(f.filename, f.bytes), Buffer.from(f.bytes), actor.userId],
    );
    if (done.length) added++;
    else skipped++;
  }
  await note(q, row.id, "files", actor.userId, "Added " + added + " file(s), scanned clean" + (skipped ? ", " + skipped + " already here" : "") + ".");
  await touch(q, row.id);
  return { added, skipped };
}

export async function saveAnswers(q: Query, actor: ImportActor, importId: string, raw: unknown): Promise<InterviewAnswers> {
  assertDeskWrite(actor);
  const row = await importRow(q, importId);
  const answers = cleanAnswers(raw);
  await q(`update system_imports set answers_json = $2::jsonb, updated_at = now() where id = $1`, [row.id, JSON.stringify(answers)]);
  await note(q, row.id, "interview", actor.userId, "Interview answers saved.");
  return answers;
}

/** What the analysis reads: the answers, each file's excerpt, and the tables re-read from the stored bytes. */
export async function analysisInput(q: Query, actor: ImportActor, importId: string): Promise<{
  name: string;
  answers: InterviewAnswers;
  files: { filename: string; excerpt: string }[];
  tables: TableView[];
}> {
  assertDeskWrite(actor);
  const row = await importRow(q, importId);
  const files = await q<{ filename: string; excerpt: string; data: Uint8Array }>(
    `select filename, excerpt, data from system_import_files where import_id = $1 order by added_at, filename`,
    [row.id],
  );
  const tables: TableView[] = [];
  for (const f of files) tables.push(...readTables(f.filename, new Uint8Array(f.data)));
  return {
    name: row.name,
    answers: cleanAnswers(json(row.answers_json, {})),
    files: files.map((f) => ({ filename: f.filename, excerpt: f.excerpt })),
    tables,
  };
}

export async function saveModel(
  q: Query,
  actor: ImportActor,
  importId: string,
  input: { model: BusinessModel; source: "local-model" | "rules"; modelName: string; note: string },
): Promise<{ id: string; version: number }> {
  assertDeskWrite(actor);
  const row = await importRow(q, importId);
  const model = normalizeModel(input.model);
  const last = await q<{ v: number }>(`select coalesce(max(version), 0)::int as v from system_import_models where import_id = $1`, [row.id]);
  const version = (Number(last[0]?.v) || 0) + 1;
  await q(`update system_import_models set status = 'replaced' where import_id = $1 and status <> 'replaced'`, [row.id]);
  await q(`update system_import_tasks set status = 'replaced' where import_id = $1 and status in ('draft', 'approved')`, [row.id]);
  const id = randomUUID();
  await q(
    `insert into system_import_models (id, import_id, version, model_json, source, model_name, note, created_by)
     values ($1, $2, $3, $4::jsonb, $5, $6, $7, $8)`,
    [id, row.id, version, JSON.stringify(model), input.source, input.modelName.slice(0, 120), input.note.slice(0, 500), actor.userId],
  );
  await note(q, row.id, "model", actor.userId, "Business model v" + version + " from " + (input.source === "local-model" ? "the local model " + input.modelName : "the rules analysis") + ".");
  await touch(q, row.id, "modelled");
  return { id, version };
}

async function currentModel(q: Query, importId: string): Promise<{ id: string; status: string; version: number; model: BusinessModel } | null> {
  const rows = await q<{ id: string; status: string; version: number; model_json: unknown }>(
    `select id, status, version, model_json from system_import_models where import_id = $1 and status <> 'replaced' order by version desc limit 1`,
    [importId],
  );
  const r = rows[0];
  return r ? { id: r.id, status: r.status, version: Number(r.version), model: normalizeModel(json(r.model_json, {})) } : null;
}

export async function approveModel(q: Query, actor: ImportActor, importId: string, modelId: string): Promise<{ version: number }> {
  assertDeskWrite(actor);
  const row = await importRow(q, importId);
  const m = await currentModel(q, row.id);
  if (!m || m.id !== modelId) throw new SystemImportError(409, "That model was replaced. Review the newest one.");
  if (m.status !== "approved") {
    await q(`update system_import_models set status = 'approved', approved_by = $2, approved_at = now() where id = $1`, [m.id, actor.userId]);
    await note(q, row.id, "approved", actor.userId, "Business model v" + m.version + " approved.");
    await touch(q, row.id, "approved");
  }
  return { version: m.version };
}

/** Turn the approved model into task records. Records from an earlier build that were not queued are replaced. */
export async function buildTasks(q: Query, actor: ImportActor, importId: string): Promise<{ count: number }> {
  assertDeskWrite(actor);
  const row = await importRow(q, importId);
  const m = await currentModel(q, row.id);
  if (!m || m.status !== "approved") throw new SystemImportError(409, "Approve the business model first.");
  const records: TaskRecord[] = decompose(m.model);
  if (!records.length) throw new SystemImportError(409, "The model has nothing to build yet.");
  await q(`update system_import_tasks set status = 'replaced' where import_id = $1 and status in ('draft', 'approved')`, [row.id]);
  const queued = new Set(
    (await q<{ task_key: string }>(`select task_key from system_import_tasks where model_id = $1 and status = 'queued'`, [m.id])).map((r) => r.task_key),
  );
  let count = 0;
  for (const t of records) {
    if (queued.has(t.key)) continue;
    await q(
      `insert into system_import_tasks
         (id, import_id, model_id, seq, task_key, title, goal, file_areas, acceptance, risk, autonomy_category, approval_required, depends_on, model_refs)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14::jsonb)
       on conflict (model_id, task_key) do update set
         status = 'draft', seq = excluded.seq, title = excluded.title, goal = excluded.goal, file_areas = excluded.file_areas,
         acceptance = excluded.acceptance, risk = excluded.risk, autonomy_category = excluded.autonomy_category,
         approval_required = excluded.approval_required, depends_on = excluded.depends_on, model_refs = excluded.model_refs,
         approved_by = '', approved_at = null`,
      [randomUUID(), row.id, m.id, t.seq, t.key, t.title, t.goal, t.fileAreas, t.acceptance, t.risk, t.autonomyCategory, t.approvalRequired, t.dependsOn, JSON.stringify(t.modelRefs)],
    );
    count++;
  }
  await note(q, row.id, "tasks", actor.userId, count + " task record(s) built from model v" + m.version + ".");
  await touch(q, row.id, "tasked");
  return { count };
}

async function taskRow(q: Query, taskId: string) {
  const rows = await q<{
    id: string; import_id: string; model_id: string; seq: number; task_key: string; title: string; goal: string; file_areas: unknown;
    acceptance: unknown; risk: string; autonomy_category: string; approval_required: boolean; depends_on: unknown; status: string;
  }>(`select * from system_import_tasks where id = $1`, [checkId(taskId, "That task")]);
  if (!rows[0] || rows[0].status === "replaced") throw new SystemImportError(404, "That task was not found.");
  return rows[0];
}

export async function approveTask(q: Query, actor: ImportActor, taskId: string): Promise<{ status: string }> {
  assertDeskWrite(actor);
  const t = await taskRow(q, taskId);
  if (t.status === "draft") {
    await q(`update system_import_tasks set status = 'approved', approved_by = $2, approved_at = now() where id = $1`, [t.id, actor.userId]);
    await note(q, t.import_id, "task-approved", actor.userId, "Task " + t.task_key + " approved.");
    return { status: "approved" };
  }
  return { status: t.status };
}

/** Put one approved task record on the coder desk queue, as a normal coder job. */
export async function queueTask(q: Query, actor: ImportActor, taskId: string, tier?: string): Promise<{ jobId: string; branch: string }> {
  assertDeskWrite(actor);
  const t = await taskRow(q, taskId);
  if (t.status === "queued") throw new SystemImportError(409, "That task is already on the coder desk.");
  if (t.status !== "approved") throw new SystemImportError(409, "Approve the task first.");
  const row = await importRow(q, t.import_id);
  const record: TaskRecord = {
    key: t.task_key,
    seq: Number(t.seq),
    title: t.title,
    goal: t.goal,
    fileAreas: arr(t.file_areas),
    acceptance: arr(t.acceptance),
    risk: cleanRisk(t.risk),
    autonomyCategory: cleanCategory(t.autonomy_category),
    approvalRequired: Boolean(t.approval_required),
    dependsOn: arr(t.depends_on),
    modelRefs: {},
  };
  const job = await submitJob(q, actor, { task: coderTaskText(record, row.name), skills: [], tier: tier ?? "fast" });
  await q(`update system_import_tasks set status = 'queued', coder_job_id = $2 where id = $1`, [t.id, job.id]);
  await note(q, row.id, "queued", actor.userId, "Task " + t.task_key + " queued as coder job " + job.id.slice(0, 8) + " on " + job.branch + ".");
  return { jobId: job.id, branch: job.branch };
}
