/**
 * Background parse for assembly block sheet sync.
 * Finish returns a job id. The workbook is read after that response.
 */
import { randomUUID } from "node:crypto";
import { ESTIMATING_MAX_BYTES } from "./estimating-workbook-core.ts";
import { requireCleanUploadRetry } from "./file-scan.ts";
import { ensureBlockTypes } from "./assembly-block-db.ts";
import {
  ASSEMBLY_BLOCK_PARSER_REVISION,
  parseAssemblyWorkbook,
  planAssemblyBlocks,
  withAssemblySummary,
  type BlockPlan,
  type CatalogAssembly,
} from "./assembly-block-sheet.ts";

type Query = <T>(text: string, params?: unknown[]) => Promise<T[]>;

const EMPTY_PLAN: BlockPlan = {
  assemblies: [],
  unmatchedTabs: [],
  skippedTabs: [],
  junkTabs: [],
  templateTabs: [],
  rollupTabs: [],
  unknownRates: [],
};

const parsingJobs = new Set<string>();

function jobKey(shopId: string, id: string): string {
  return `${shopId}:${id}`;
}

export function assemblyPreviewPlan(value: unknown): BlockPlan | null {
  let parsed = value;
  if (typeof value === "string") {
    try {
      parsed = JSON.parse(value) as unknown;
    } catch {
      return null;
    }
  }
  if (!parsed || typeof parsed !== "object" || !Array.isArray((parsed as BlockPlan).assemblies)) return null;
  return withAssemblySummary(parsed as BlockPlan);
}

function progressOf(value: unknown): { sheetsDone: number; sheetsTotal: number } {
  const row = value && typeof value === "object" ? (value as { sheetsDone?: unknown; sheetsTotal?: unknown }) : {};
  const done = Number(row.sheetsDone);
  const total = Number(row.sheetsTotal);
  return {
    sheetsDone: Number.isFinite(done) && done > 0 ? Math.floor(done) : 0,
    sheetsTotal: Number.isFinite(total) && total > 0 ? Math.floor(total) : 0,
  };
}

export type AssemblyBlockJob =
  | { id: string; state: "running"; sheetsDone: number; sheetsTotal: number }
  | { id: string; state: "ready"; plan: BlockPlan; sheetsDone: number; sheetsTotal: number }
  | { id: string; state: "failed"; message: string };

type JobRecord = {
  id: string;
  status: string;
  plan: unknown;
  error: string | null;
  progress: unknown;
};

function jobFromRow(row: JobRecord): AssemblyBlockJob {
  const progress = progressOf(row.progress);
  if (row.status === "running") return { id: row.id, state: "running", ...progress };
  if (row.status === "failed") {
    return { id: row.id, state: "failed", message: row.error?.trim() || "Could not read that workbook." };
  }
  const plan = assemblyPreviewPlan(row.plan);
  if (!plan || plan.revision !== ASSEMBLY_BLOCK_PARSER_REVISION) {
    return { id: row.id, state: "failed", message: "Upload the workbook again." };
  }
  return { id: row.id, state: "ready", plan, ...progress };
}

function publicJobError(err: unknown): string {
  const message = err instanceof Error ? err.message.trim() : "";
  if (
    message === "That workbook is too large to import." ||
    message === "Could not read that workbook." ||
    message === "Upload the workbook again."
  ) {
    return message;
  }
  if (message.startsWith("Virus") || message.startsWith("This file was rejected")) return message;
  return "Could not read that workbook.";
}

async function catalogAssemblies(query: Query, shopId: string): Promise<CatalogAssembly[]> {
  const rows = await query<{ id: number; part_number: string; description: string }>(
    `select id, part_number, description from parts
      where user_id = $1 and coalesce(is_assembly, false)`,
    [shopId],
  );
  const members = await query<{ assembly_id: number; part_number: string; manual: boolean }>(
    `select m.assembly_id, p.part_number, coalesce(m.manual, false) as manual
       from assembly_members m
       join parts p on p.id = m.component_id
      where m.user_id = $1`,
    [shopId],
  );
  const blockRows = await query<{ assembly_id: number; name: string; locked: boolean; manual: boolean }>(
    `select assembly_id, name, coalesce(locked, false) as locked, coalesce(manual, false) as manual
       from assembly_blocks where user_id = $1`,
    [shopId],
  );
  const byAssembly = new Map<number, { partNumber: string; manual?: boolean }[]>();
  for (const member of members) {
    const id = Number(member.assembly_id);
    const list = byAssembly.get(id) ?? [];
    const manual = member.manual === true || String(member.manual) === "t";
    list.push(manual ? { partNumber: member.part_number, manual: true } : { partNumber: member.part_number });
    byAssembly.set(id, list);
  }
  const blocksOf = new Map<number, { name: string; locked?: boolean; manual?: boolean }[]>();
  for (const block of blockRows) {
    const id = Number(block.assembly_id);
    const list = blocksOf.get(id) ?? [];
    const locked = block.locked === true || String(block.locked) === "t";
    const manual = block.manual === true || String(block.manual) === "t";
    list.push({ name: block.name, locked, manual });
    blocksOf.set(id, list);
  }
  return rows.map((row) => ({
    id: Number(row.id),
    partNumber: row.part_number,
    name: row.description,
    members: byAssembly.get(Number(row.id)) ?? [],
    blocks: blocksOf.get(Number(row.id)) ?? [],
  }));
}

async function uploadBytes(query: Query, shopId: string, uploadId: string): Promise<{ bytes: Uint8Array; filename: string }> {
  const chunks = await query<{ seq: number; total: number; bytes: Uint8Array; filename: string }>(
    `select seq, total, bytes, filename from assembly_block_uploads where id = $1 and shop_id = $2 order by seq`,
    [uploadId, shopId],
  );
  if (!chunks.length) throw new Error("Upload the workbook again.");
  const total = Number(chunks[0]?.total);
  if (chunks.length !== total || chunks.some((row, index) => Number(row.seq) !== index)) {
    throw new Error("Upload the workbook again.");
  }
  const parts = chunks.map((row) => (row.bytes instanceof Uint8Array ? row.bytes : new Uint8Array(row.bytes)));
  const size = parts.reduce((sum, row) => sum + row.byteLength, 0);
  if (size > ESTIMATING_MAX_BYTES) throw new Error("That workbook is too large to import.");
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const part of parts) {
    bytes.set(part, offset);
    offset += part.byteLength;
  }
  return { bytes, filename: chunks[0]?.filename || "workbook.xlsx" };
}

/** Insert a running preview. The parse has not started. */
export async function beginAssemblyBlockJob(query: Query, shopId: string, actorId: string, uploadId: string): Promise<void> {
  const counted = await query<{ n: number; total: number }>(
    `select count(*)::int as n, coalesce(max(total), 0)::int as total
       from assembly_block_uploads where id = $1 and shop_id = $2`,
    [uploadId, shopId],
  );
  const count = Number(counted[0]?.n);
  const total = Number(counted[0]?.total);
  if (!count || count !== total) throw new Error("Upload the workbook again.");
  await query(
    `insert into assembly_block_previews (id, shop_id, actor_id, plan, status, error, progress, expires_at)
     values ($1, $2, $3, $4::jsonb, 'running', null, '{"sheetsDone":0,"sheetsTotal":0}'::jsonb, now() + interval '7 days')
     on conflict (id) do update set
       actor_id = excluded.actor_id,
       plan = excluded.plan,
       status = 'running',
       error = null,
       progress = excluded.progress,
       applied_at = null,
       created_at = now(),
       expires_at = excluded.expires_at`,
    [uploadId, shopId, actorId, JSON.stringify(EMPTY_PLAN)],
  );
}

/**
 * Read the stored workbook after the request has returned.
 * `wait` holds the parse so a test can observe the running row.
 */
export async function runAssemblyBlockParse(
  query: Query,
  shopId: string,
  actorId: string,
  uploadId: string,
  opts?: { wait?: Promise<void> },
): Promise<void> {
  void actorId;
  const key = jobKey(shopId, uploadId);
  if (parsingJobs.has(key)) return;
  parsingJobs.add(key);
  const token = randomUUID();
  let keepBytes = false;
  let armedJob = false;
  try {
    const armed = await query<{ id: string }>(
      `update assembly_block_previews set progress = $3::jsonb
        where id = $1 and shop_id = $2 and status = 'running'
        returning id`,
      [uploadId, shopId, JSON.stringify({ token, sheetsDone: 0, sheetsTotal: 0 })],
    );
    if (!armed.length) return;
    armedJob = true;
    if (opts?.wait) await opts.wait;
    const { bytes, filename } = await uploadBytes(query, shopId, uploadId);
    await requireCleanUploadRetry(bytes, filename);
    await ensureBlockTypes(query, shopId);
    const catalog = await catalogAssemblies(query, shopId);
    const parsed = await parseAssemblyWorkbook(bytes, async (done, total) => {
      if (done !== total && done % 10 !== 0) return;
      await query(
        `update assembly_block_previews set progress = $3::jsonb
          where id = $1 and shop_id = $2 and status = 'running' and progress->>'token' = $4`,
        [uploadId, shopId, JSON.stringify({ token, sheetsDone: done, sheetsTotal: total }), token],
      );
    });
    const plan = planAssemblyBlocks(parsed.tabs, parsed.skipped, catalog, {
      rollupTabs: parsed.rollupTabs,
      templateTabs: parsed.templateTabs,
      partDescriptions: parsed.partDescriptions,
    });
    const sheets = parsed.tabs.length + parsed.skipped.length + parsed.rollupTabs.length + parsed.templateTabs.length;
    await query(
      `update assembly_block_previews
          set plan = $3::jsonb, status = 'ready', error = null, progress = $4::jsonb
        where id = $1 and shop_id = $2 and status = 'running' and progress->>'token' = $5`,
      [uploadId, shopId, JSON.stringify(plan), JSON.stringify({ token, sheetsDone: sheets, sheetsTotal: sheets }), token],
    );
  } catch (err) {
    await query(
      `update assembly_block_previews set status = 'failed', error = $3
        where id = $1 and shop_id = $2 and status = 'running' and progress->>'token' = $4`,
      [uploadId, shopId, publicJobError(err), token],
    ).catch(() => undefined);
  } finally {
    parsingJobs.delete(key);
    const still = await query<{ token: string | null }>(
      `select progress->>'token' as token from assembly_block_previews
        where id = $1 and shop_id = $2 and status = 'running'`,
      [uploadId, shopId],
    ).catch(() => []);
    const again = Boolean(still[0] && still[0].token !== token);
    if (again) {
      keepBytes = true;
      void runAssemblyBlockParse(query, shopId, actorId, uploadId).catch(() => undefined);
    }
    if (armedJob && !keepBytes) {
      await query(`delete from assembly_block_uploads where id = $1 and shop_id = $2`, [uploadId, shopId]).catch(() => undefined);
    }
  }
}

/** Drop a preview and its upload. A parse still in flight cannot write it back. */
export async function clearAssemblyBlockPreview(query: Query, shopId: string, uploadId: string): Promise<void> {
  parsingJobs.delete(jobKey(shopId, uploadId));
  await query(`delete from assembly_block_uploads where id = $1 and shop_id = $2`, [uploadId, shopId]);
  await query(
    `delete from assembly_block_previews where id = $1 and shop_id = $2 and applied_at is null`,
    [uploadId, shopId],
  );
}

export function resumeAssemblyBlockParse(query: Query, shopId: string, actorId: string, uploadId: string): void {
  if (parsingJobs.has(jobKey(shopId, uploadId))) return;
  void runAssemblyBlockParse(query, shopId, actorId, uploadId).catch(() => undefined);
}

async function uploadIsComplete(query: Query, shopId: string, uploadId: string): Promise<boolean> {
  const counted = await query<{ n: number; total: number }>(
    `select count(*)::int as n, coalesce(max(total), 0)::int as total
       from assembly_block_uploads where id = $1 and shop_id = $2`,
    [uploadId, shopId],
  );
  const count = Number(counted[0]?.n);
  const total = Number(counted[0]?.total);
  return count > 0 && count === total;
}

/** Mark the job and return. A new upload is parsed again. A stored plan is not reused. */
export async function startAssemblyBlockParse(
  query: Query,
  shopId: string,
  actorId: string,
  uploadId: string,
): Promise<AssemblyBlockJob> {
  const current = await readAssemblyBlockJob(query, shopId, uploadId);
  if (await uploadIsComplete(query, shopId, uploadId)) {
    await beginAssemblyBlockJob(query, shopId, actorId, uploadId);
    void runAssemblyBlockParse(query, shopId, actorId, uploadId).catch(() => undefined);
    return { id: uploadId, state: "running", sheetsDone: 0, sheetsTotal: 0 };
  }
  if (current?.state === "ready" && current.plan.revision === ASSEMBLY_BLOCK_PARSER_REVISION) return current;
  if (current?.state === "running") {
    resumeAssemblyBlockParse(query, shopId, actorId, uploadId);
    return current;
  }
  if (current) return { id: uploadId, state: "failed", message: "Upload the workbook again." };
  throw new Error("Upload the workbook again.");
}

export async function readAssemblyBlockJob(query: Query, shopId: string, uploadId: string): Promise<AssemblyBlockJob | null> {
  const rows = await query<JobRecord>(
    `select id, status, plan, error, progress from assembly_block_previews where id = $1 and shop_id = $2`,
    [uploadId, shopId],
  );
  const row = rows[0];
  if (!row || row.status === "discarded") return null;
  return jobFromRow(row);
}

export async function latestAssemblyBlockJob(query: Query, shopId: string): Promise<AssemblyBlockJob | null> {
  const rows = await query<JobRecord>(
    `select id, status, plan, error, progress from assembly_block_previews
      where shop_id = $1
        and applied_at is null
        and status in ('ready', 'running')
        and (expires_at is null or expires_at > now())
      order by created_at desc
      limit 8`,
    [shopId],
  );
  for (const row of rows) {
    if (row.status === "ready") {
      const plan = assemblyPreviewPlan(row.plan);
      if (!plan || plan.revision !== ASSEMBLY_BLOCK_PARSER_REVISION) continue;
    }
    return jobFromRow(row);
  }
  return null;
}
