import { cfAccessHeaders } from "@/lib/cf-access";
import { crokpitMiddleware } from "@/lib/crokpit";
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { authMiddleware } from "@/lib/auth/middleware";
import { noteChange } from "@/lib/changelog";
import { shopAccessFor } from "@/lib/access";
import { IN_TRASH } from "@/lib/folder-trash-core";
import { VIEW_ONLY_MESSAGE, canEditJobFiles, canViewJobFiles } from "@/lib/job-explorer-core";
import { deleteFolder as trashJobFolder } from "@/lib/job-explorer-ops";
import { getSql, type Sql } from "@/lib/db";
import { guardCallerJobFiles, shopScopeFor, shopUsersFor } from "@/lib/job-guard";
import { allocateJobNumber } from "@/lib/estimate-number";
import { takeNextNumber } from "@/lib/job-guard-core";
import { getFieldJobFiles, listFieldJobsFor, setMyJobFor } from "@/lib/job-shop-actions";
import { sourceEstimateRemoved } from "@/lib/job-source-link";
import type { Query as SeedQuery } from "@/lib/industry-seeds-core";
import type { Query } from "@/lib/accounting-core";
import { FileScanError, requireCleanResponse, requireCleanUpload } from "@/lib/file-scan";
import { classForFolder, isControlled, readShopFile, storeShopFile } from "@/lib/shelf";
import { getModuleFile, volumeDropTarget, volumeTargetForRow } from "@/lib/module-volume";
import { insertUploadedJobFile } from "@/lib/job-file-upload";
import { sha256Hex } from "@/lib/module-volume-core";
import { assertSameShop, volumeRequestHeaders } from "@/lib/module-volume-core";
import { claimShelfOnJob, copyLooseShelfFiles } from "@/lib/shelf-shop";
async function discardDrop(url: string, id: string, headers: Record<string, string>): Promise<void> {
  await fetch(`${url}/drop/${id}`, { method: "DELETE", headers }).catch(() => undefined);
}

/** The pieces are already on the host. Scan the assembled object before the row is saved. */
async function scanAssembledDrop(url: string, id: string, headers: Record<string, string>, total: number): Promise<void> {
  const res = await fetch(`${url}/drop/${id}`, { headers });
  try {
    await requireCleanResponse(res, total);
  } catch (err) {
    await discardDrop(url, id, headers);
    if (err instanceof FileScanError) throw err;
    throw new FileScanError("unavailable", err instanceof Error ? err.message : "Virus scanner unavailable. The file was not saved.");
  }
}

async function jobVolumeTarget(sql: Sql, jobId: number) {
  const rows = await sql.query<{ shop_id: string | null }>(`select shop_id from field_jobs where id = $1`, [jobId]);
  const shopId = (rows[0]?.shop_id || "").trim();
  if (!shopId) throw new Error("That job has no shop.");
  return volumeDropTarget(sql, "job", shopId);
}

export type FieldFile = {
  id: number;
  filename: string;
  size: number;
  at: string;
  contentType: string;
  status: "in" | "out";
  holder: string | null;
  mine: boolean;
  /** First name of whoever added this version. */
  by: string;
};

export type FieldFolder = {
  id: number;
  name: string;
  locked: boolean;
  files: FieldFile[];
  children: { id: number; name: string; locked?: boolean; files: FieldFile[] }[];
};

export type FieldJob = {
  id: number;
  number: string;
  name: string;
  client: string;
  industry: string;
  sourceRef: string;
  sourceRev: number;
  /** The estimate number no longer opens. The header stays text. */
  sourceEstimateRemoved: boolean;
  year: number;
  mine: boolean;
  /** Hidden test-data flag (shown as a small TEST badge). */
  isTest: boolean;
  createdAt: string;
  folders: FieldFolder[];
  officeId: number | null;
  officeName: string;
  officeCode: string;
  officeTimeZone: string;
};

export type FieldJobSummary = {
  id: number;
  number: string;
  name: string;
  client: string;
  industry: string;
  sourceRef: string;
  sourceRev: number;
  sourceEstimateRemoved: boolean;
  year: number;
  mine: boolean;
  isTest: boolean;
  files: string[];
  officeId: number | null;
  officeName: string;
  officeCode: string;
  officeTimeZone: string;
  /** Linked estimate or job status. Blank when this field job has no project. */
  status: string;
  pmEmployeeId: number | null;
  pmName: string;
  /** Job notes from the linked project. Blank when none are stored. */
  notes: string;
  jobStart: string | null;
  jobFinish: string | null;
};

const LOCKED = ["Contract", "Drawings", "Photos", "Correspondence", "Safety", "From storage"];

export const JOB_INDUSTRIES = ["Electrical", "Mechanical", "General"] as const;
export type JobIndustry = (typeof JOB_INDUSTRIES)[number];

export function foldersForIndustry(industry: string): { name: string; locked: boolean }[] {
  const extra = INDUSTRY_EXTRA[industry] ?? [];
  const seen = new Set<string>();
  const out: { name: string; locked: boolean }[] = [];
  for (const name of LOCKED) {
    if (seen.has(name)) continue;
    seen.add(name);
    out.push({ name, locked: true });
  }
  for (const row of extra) {
    if (seen.has(row.name)) continue;
    seen.add(row.name);
    out.push(row);
  }
  return out;
}

const INDUSTRY_EXTRA: Record<string, { name: string; locked: boolean }[]> = {
  Electrical: [
    { name: "Panel schedules", locked: true },
    { name: "One-lines", locked: false },
    { name: "Submittals", locked: false },
  ],
  Mechanical: [
    { name: "Equipment schedules", locked: true },
    { name: "Balancing", locked: false },
    { name: "Startup", locked: false },
  ],
  General: [
    { name: "Daily reports", locked: true },
    { name: "RFIs", locked: false },
    { name: "Closeout", locked: false },
  ],
};

/**
 * Field job tables come from migrations. A request only checks that the
 * catalog has them. It does not create or alter anything, so a second copy
 * of this module cannot lock field_jobs while an accept is open.
 */
export async function ensureFieldJobs(sql: Sql) {
  const rows = await sql.query<{ t: string | null }>(`select to_regclass('public.field_jobs')::text as t`);
  if (!rows[0]?.t) throw new Error("Field jobs are not set up.");
}

async function ensure(sql: Sql) {
  return ensureFieldJobs(sql);
}

function shopYear(d = new Date()) {
  return Number(
    new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", year: "numeric" }).format(d),
  );
}

function person(name: string | null | undefined, email: string | null | undefined) {
  const n = (name || "").trim();
  if (n) return n.split(/\s+/)[0] || n;
  const local = (email || "").split("@")[0];
  return local || "Someone";
}

function asBool(v: unknown) {
  return v === true || v === "t" || v === "true" || v === 1;
}

async function pinJob(sql: Sql, userId: string, jobId: number) {
  await sql.query(
    `insert into field_my_jobs (user_id, job_id) values ($1, $2) on conflict do nothing`,
    [userId, jobId],
  );
}

function extras(industry: string) {
  return INDUSTRY_EXTRA[industry] ?? INDUSTRY_EXTRA.General;
}

async function addFolder(sql: Sql, jobId: number, name: string, locked: boolean, parentId?: number) {
  const rows = await sql.query<{ id: number }>(
    `insert into field_folders (job_id, name, locked, parent_id) values ($1, $2, $3, $4) returning id`,
    [jobId, name, locked, parentId ?? null],
  );
  return Number(rows[0]?.id || 0);
}

async function plantFolders(sql: Sql, userId: string, jobId: number, industry: string, shopId?: string) {
  if (shopId) {
    try {
      const { foldersForShop } = await import("@/lib/industry-seeds-core");
      const q: SeedQuery = (text, params) => sql.query(text, params);
      const custom = await foldersForShop(q, shopId, industry);
      if (custom) {
        for (const folder of custom) await addFolder(sql, jobId, folder.name, folder.locked);
        return;
      }
    } catch (err) {
      console.warn("[field-jobs] folder template skipped", jobId, err instanceof Error ? err.message : err);
    }
  }
  for (const name of LOCKED) await addFolder(sql, jobId, name, true);
  const custom = await sql.query<{ name: string; locked: boolean }>(
    `select name, locked from field_folder_rules where user_id = $1 and industry = $2`,
    [userId, industry],
  );
  const seen = new Set<string>(LOCKED);
  for (const extra of extras(industry)) {
    if (seen.has(extra.name)) continue;
    seen.add(extra.name);
    await addFolder(sql, jobId, extra.name, extra.locked);
  }
  for (const extra of custom) {
    if (seen.has(extra.name)) continue;
    seen.add(extra.name);
    await addFolder(sql, jobId, extra.name, Boolean(extra.locked));
  }
}

/**
 * Seed the industry's standard cost codes and starter documents and lock the industry. Never
 * blocks opening the job: on a deployment without the seed tables it does nothing.
 */
async function seedNewJob(sql: Sql, userId: string, jobId: number, industry: string, shopId?: string) {
  try {
    const { seedJob } = await import("@/lib/industry-seeds-core");
    const q: SeedQuery = (text, params) => sql.query(text, params);
    const shop = await (shopId ?? (await import("@/lib/access")).shopIdFor(userId));
    await seedJob(q, {
      shopId: shop,
      fieldJobId: jobId,
      industry,
      userId,
      placeHostFile: async (file) => {
        const bytes = await getModuleFile(sql, {
          moduleId: "job",
          volumeId: file.volumeId,
          shopId: shop,
          callerShopId: shop,
          id: file.hostId,
        });
        const sum = sha256Hex(Buffer.from(bytes));
        if (sum !== file.sha256 || bytes.length !== file.size) {
          throw new Error("Starter file on the files host does not match the template.");
        }
        await saveUploadedJobFile({
          sql,
          userId,
          jobId,
          folderId: file.folderId,
          folderName: file.folder,
          filename: file.filename,
          contentType: file.contentType,
          bytes: Buffer.from(bytes),
          shopId: shop,
          home: "job template",
        });
      },
    });
  } catch (err) {
    console.warn("[field-jobs] industry seed skipped", jobId, err instanceof Error ? err.message : err);
  }
}

type SummaryRow = {
  id: number;
  number: string;
  name: string;
  client: string;
  industry: string;
  source_ref: string;
  source_rev: number;
  user_id?: string;
  source_project_id?: number | null;
  source_estimate_removed?: boolean;
  year: number | null;
  mine: boolean;
  is_test?: boolean | null;
  file_names: string | null;
  office_id?: number | string | null;
  office_name?: string | null;
  office_code?: string | null;
  office_time_zone?: string | null;
  status?: string | null;
  pm_employee_id?: number | null;
  pm_name?: string | null;
  notes?: string | null;
  job_start?: string | null;
  job_finish?: string | null;
};

async function stampJobOffice(sql: Sql, jobId: number, userId: string, shopId?: string) {
  try {
    const [{ assignDefaultJobOffice }, { shopIdFor }] = await Promise.all([
      import("@/lib/office-locations-core"),
      import("@/lib/access"),
    ]);
    const shop = shopId || (await shopIdFor(userId));
    const q = ((text: string, params?: unknown[]) => sql.query(text, params)) as import("@/lib/accounting-core").Query;
    await assignDefaultJobOffice(q, jobId, shop, userId);
  } catch (err) {
    console.warn("[field-jobs] office default skipped", jobId, err instanceof Error ? err.message : err);
  }
}

async function attachOfficeNames(sql: Sql, rows: SummaryRow[]) {
  const ids = [...new Set(rows.map((r) => Number(r.office_id)).filter((n) => Number.isFinite(n) && n > 0))];
  if (!ids.length) return;
  const reg = await sql.query<{ t: string | null }>(`select to_regclass('public.office_locations') as t`);
  if (!reg[0]?.t) return;
  const labels = await sql.query<{ id: number; name: string; code: string | null; time_zone: string | null }>(
    `select id, name, code, time_zone from office_locations where id = any($1::int[])`,
    [ids],
  );
  const byId = new Map(labels.map((l) => [Number(l.id), l]));
  for (const row of rows) {
    const hit = byId.get(Number(row.office_id));
    row.office_name = hit?.name ?? "";
    row.office_code = hit?.code ?? "";
    row.office_time_zone = hit?.time_zone ?? "";
  }
}

async function attachSourceEstimate(sql: Sql, rows: SummaryRow[]) {
  for (const row of rows) row.source_estimate_removed = false;
  const wanted = rows.filter((row) => (row.source_ref || "").trim());
  if (!wanted.length) return;
  try {
    const cols = await sql.query<{ column_name: string }>(
      `select column_name from information_schema.columns
        where table_schema = 'public' and table_name = 'projects'
          and column_name in ('number', 'source_estimate_id')`,
    );
    const names = new Set(cols.map((col) => col.column_name));
    if (!names.has("number")) return;
    const refs = [...new Set(wanted.map((row) => row.source_ref))];
    const hits = await sql.query<{ id: number; number: string; user_id: string }>(
      `select id, number, user_id from projects where number = any($1::text[])`,
      [refs],
    );
    const links = new Map<number, number | null>();
    if (names.has("source_estimate_id")) {
      const ids = [...new Set(wanted.map((row) => Number(row.source_project_id)).filter((id) => id > 0))];
      if (ids.length) {
        const linked = await sql.query<{ id: number; source_estimate_id: number | null }>(
          `select id, source_estimate_id from projects where id = any($1::int[])`,
          [ids],
        );
        for (const row of linked) links.set(Number(row.id), row.source_estimate_id == null ? null : Number(row.source_estimate_id));
      }
    }
    for (const row of wanted) {
      const print = hits.find((hit) => hit.number === row.source_ref && (!row.user_id || hit.user_id === row.user_id));
      const projectId = Number(row.source_project_id) || 0;
      const linkKnown = names.has("source_estimate_id") && projectId > 0;
      row.source_estimate_removed = sourceEstimateRemoved({
        sourceRef: row.source_ref,
        ...(linkKnown ? { sourceEstimateId: links.has(projectId) ? (links.get(projectId) ?? null) : null } : {}),
        printTargetId: print ? Number(print.id) : null,
      });
    }
  } catch {
    /* A database without the estimate link keeps the header as a link. */
  }
}

function toSummary(j: SummaryRow): FieldJobSummary {
  return {
    id: Number(j.id),
    number: j.number,
    name: j.name,
    client: j.client,
    industry: j.industry,
    sourceRef: j.source_ref,
    sourceRev: Number(j.source_rev),
    sourceEstimateRemoved: Boolean(j.source_estimate_removed),
    year: j.year == null ? shopYear() : Number(j.year),
    mine: asBool(j.mine),
    isTest: asBool(j.is_test),
    files: (j.file_names || "").split("\n").map((name) => name.trim()).filter(Boolean),
    officeId: j.office_id == null || j.office_id === "" ? null : Number(j.office_id),
    officeName: j.office_name || "",
    officeCode: j.office_code || "",
    officeTimeZone: j.office_time_zone || "",
    status: j.status || "",
    pmEmployeeId: j.pm_employee_id == null ? null : Number(j.pm_employee_id),
    pmName: j.pm_name || "",
    notes: j.notes || "",
    jobStart: j.job_start || null,
    jobFinish: j.job_finish || null,
  };
}

async function attachJobListFacts(sql: Sql, rows: SummaryRow[]) {
  if (!rows.length) return;
  try {
    const facts = await sql.query<{
      id: number;
      pm_employee_id: number | null;
      pm_name: string | null;
      job_start: string | null;
      job_finish: string | null;
      notes: string | null;
      status: string | null;
    }>(
      `select j.id, j.pm_employee_id, coalesce(e.name, '') as pm_name,
              p.job_start::text as job_start, p.job_finish::text as job_finish,
              coalesce(p.pm_notes, '') as notes, coalesce(p.status, '') as status
         from field_jobs j
         left join employees e on e.id = j.pm_employee_id
         left join projects p on p.id = j.source_project_id
        where j.id = any($1::int[])`,
      [rows.map((row) => Number(row.id))],
    );
    const byId = new Map(facts.map((row) => [Number(row.id), row]));
    for (const row of rows) {
      const hit = byId.get(Number(row.id));
      if (!hit) continue;
      row.pm_employee_id = hit.pm_employee_id == null ? null : Number(hit.pm_employee_id);
      row.pm_name = hit.pm_name ?? "";
      row.job_start = hit.job_start;
      row.job_finish = hit.job_finish;
      row.notes = hit.notes ?? "";
      if (!row.status) row.status = hit.status ?? "";
    }
  } catch {
    /* The list still opens when notes or the project manager column is missing. */
  }
}

async function jobDetail(sql: Sql, userId: string, jobId: number, scope: { users: readonly string[]; shopId: string; bypass?: boolean }): Promise<FieldJob | null> {
  const jobs = await sql.query<SummaryRow & { created_at: string }>(
    `select j.id, j.number, j.name, j.client, j.industry, j.source_ref, j.source_rev, j.user_id, j.source_project_id, coalesce((to_jsonb(j) ->> 'is_test')::boolean, false) as is_test,
            nullif(to_jsonb(j) ->> 'office_id', '')::int as office_id, j.created_at, j.year,
            (m.job_id is not null) as mine,
            (select coalesce(string_agg(filename, E'\n' order by created_at desc), '')
        from (
          select filename, created_at from field_files where job_id = j.id and deleted_at is null
          order by created_at desc limit 4
        ) recent) as file_names
     from field_jobs j
     left join field_my_jobs m on m.job_id = j.id and m.user_id = $2
     where j.id = $1 and ($4::boolean or j.user_id = any($3::text[]) or j.shop_id = $5)`,
    [jobId, userId, [...scope.users], Boolean(scope.bypass), scope.shopId],
  );
  const j = jobs[0];
  if (!j) return null;
  await attachOfficeNames(sql, [j]);
  await attachSourceEstimate(sql, [j]);
  await linkLooseShelfFiles(sql, userId, jobId, scope);
  const folders = await sql.query<{
    id: number;
    name: string;
    locked: boolean;
    parent_id: number | null;
  }>(
    `select id, name, locked, parent_id from field_folders where job_id = $1 and deleted_at is null order by locked desc, name`,
    [jobId],
  );
  const files = await sql.query<{
    id: number;
    folder_id: number;
    filename: string;
    size: number;
    locked_by: string | null;
    created_at: string;
    content_type: string | null;
    holder_name: string | null;
    holder_email: string | null;
    by_name: string | null;
    by_email: string | null;
  }>(
    `select f.id, f.folder_id, f.filename, f.size, f.locked_by, f.created_at, f.content_type,
            u.name as holder_name, u.email as holder_email,
            cu.name as by_name, cu.email as by_email
     from field_files f
     left join "user" u on u.id = f.locked_by
     left join "user" cu on cu.id = f.created_by
     where f.job_id = $1 and f.deleted_at is null
     order by lower(f.filename), f.created_at desc`,
    [jobId],
  );
  const filesFor = (folderId: number) =>
    files
      .filter((file) => Number(file.folder_id) === folderId)
      .map((file) => ({
        id: Number(file.id),
        filename: file.filename,
        size: Number(file.size),
        at: String(file.created_at),
        contentType: file.content_type || "application/octet-stream",
        status: (file.locked_by ? "out" : "in") as "in" | "out",
        holder: file.locked_by ? person(file.holder_name, file.holder_email) : null,
        mine: file.locked_by === userId,
        by: file.by_name || file.by_email ? person(file.by_name, file.by_email) : "",
      }));
  return {
    ...toSummary(j),
    createdAt: String(j.created_at),
    folders: folders
      .filter((f) => !f.parent_id)
      .map((f) => ({
        id: Number(f.id),
        name: f.name,
        locked: Boolean(f.locked),
        files: filesFor(Number(f.id)),
        children: folders
          .filter((c) => Number(c.parent_id) === Number(f.id))
          .map((c) => ({
            id: Number(c.id),
            name: c.name,
            locked: Boolean(c.locked),
            files: filesFor(Number(c.id)),
          })),
      })),
  };
}

export async function openFieldJob(input: {
  userId: string;
  sourceRef: string;
  sourceRev: number;
  name: string;
  client: string;
  industry?: string;
  snapshot: unknown;
  /** The estimate record (projects.id) this job opened from. */
  sourceProjectId?: number | null;
  /** Who clicked (for the change note); userId is the shop's data owner. */
  actorUserId?: string;
  /** Run inside the caller's transaction (purchaseRevision), so the job opens with the accept or not at all. */
  tx?: Sql;
  /** Job number already taken for this estimate. A retry must not take another. */
  number?: string;
  /** The shop these numbers belong to. The estimate's data owner id is not a shop. */
  shopId?: string;
  /** Shop people, already loaded on the caller's connection before the transaction. */
  users?: readonly string[];
}) {
  // The caller's transaction when Open job passes one. The check is a catalog
  // read on that same connection.
  const sql = input.tx ?? (await getSql());
  await ensure(sql);
  // Job numbers and the "already opened" check are the shop's, not the clicker's.
  // The transaction path stays on that connection: another lookup would checkout
  // a second connection while this one holds the estimate row.
  let users: string[];
  let shopId: string;
  if (input.tx) {
    shopId = input.shopId?.trim() || "";
    if (!shopId) throw new Error("A shop is required to open this job.");
    users = input.users?.length ? [...input.users] : await shopUsersOn(sql, shopId, input.userId);
  } else {
    const scope = await shopUsersFor(input.userId);
    users = scope.users;
    shopId = input.shopId?.trim() || scope.shopId;
  }
  const opened = async () =>
    (await sql.query<{ id: number; number: string }>(
      `select id, number from field_jobs where (user_id = any($1::text[]) or shop_id = $4) and source_ref = $2 and source_rev = $3 order by id limit 1`,
      [users, input.sourceRef, input.sourceRev, shopId],
    ))[0];
  const existing = await opened();
  if (existing) return existing.number;
  if (input.number) {
    const heldNumber = await sql.query<{ number: string }>(
      `select number from field_jobs
        where number = $2
          and coalesce(nullif(btrim(shop_id), ''), user_id) = $1
        limit 1`,
      [shopId, input.number],
    );
    if (heldNumber[0]) return heldNumber[0].number;
  }
  const year = shopYear();
  const industry = (input.industry || "General").trim() || "General";
  // Race-safe: one shop counter, then the unique indexes (shop_id, number),
  // (shop_id, year, number) and (shop_id, source_ref, source_rev). A number clash
  // takes the next counter value. A revision clash returns the job already opened.
  // "do nothing" (no error) keeps a surrounding transaction usable.
  let already: string | null = null;
  const taken = await takeNextNumber(async () => {
    let candidate = input.number ?? "";
    if (!candidate) {
      const allocated = await allocateJobNumber(shopId, input.actorUserId ?? input.userId, year, input.tx);
      candidate = allocated.number;
      const used = await sql.query<{ id: number }>(
        `select id from field_jobs
          where number = $2
            and coalesce(nullif(btrim(shop_id), ''), user_id) = $1
          limit 1`,
        [shopId, candidate],
      );
      if (used[0]) return null;
    }
    const ins = await sql.query<{ id: number }>(
      `insert into field_jobs (user_id, number, name, client, industry, source_ref, source_rev, snapshot, year, shop_id)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       on conflict do nothing
       returning id`,
      [input.userId, candidate, input.name, input.client, industry, input.sourceRef, input.sourceRev, JSON.stringify(input.snapshot), year, shopId],
    );
    if (ins[0]) return { id: Number(ins[0].id), number: candidate };
    const other = await opened();
    if (other) {
      already = other.number;
      return { id: 0, number: other.number };
    }
    return null;
  });
  if (already) return already;
  const number = taken.number;
  const rows = [{ id: taken.id }];
  const jobId = Number(rows[0]?.id || 0);
  if (jobId) {
    await pinJob(sql, input.userId, jobId);
    await plantFolders(sql, input.userId, jobId, industry, shopId);
    await seedNewJob(sql, input.userId, jobId, industry, shopId);
    await stampJobOffice(sql, jobId, input.userId, shopId);
    // The read-only estimate copy (job material copies from it), once migration 0046 exists.
    const q = ((text: string, params?: unknown[]) => sql.query(text, params)) as unknown as import("@/lib/accounting-core").Query;
    const { materialsReady } = await import("@/lib/job-materials");
    if (await materialsReady(q)) {
      const { seedEstimateLines } = await import("@/lib/job-materials-core");
      await seedEstimateLines(q, jobId, input.sourceProjectId ?? null, users);
    }
  }
  if (!input.tx) {
    await noteChange(
      input.actorUserId ?? input.userId,
      "job",
      `{who} accepted revision ${input.sourceRev} of ${input.sourceRef}. Job ${number} opened as a copy of that estimate.`,
    );
  }
  return number;
}

async function shopUsersOn(sql: Sql, shopId: string, userId: string): Promise<string[]> {
  try {
    const rows = await sql.query<{ user_id: string }>(
      `select distinct user_id from employees where shop_id = $1 and coalesce(btrim(user_id), '') <> ''`,
      [shopId],
    );
    return [...new Set([shopId, userId, ...rows.map((row) => row.user_id)])];
  } catch {
    return [...new Set([shopId, userId])];
  }
}

export const listJobYears = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const sql = await getSql();
    await ensure(sql);
    const { users, shopId, bypass } = await shopScopeFor(context.userId);
    const rows = await sql.query<{ year: number }>(
      `select distinct year from field_jobs where year is not null and ($2::boolean or user_id = any($1::text[]) or shop_id = $3) order by year desc`,
      [users, Boolean(bypass), shopId],
    );
    const years = rows.map((r) => Number(r.year)).filter((y) => Number.isFinite(y));
    const now = shopYear();
    if (!years.includes(now)) years.unshift(now);
    return years;
  });

export const listFieldJobs = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ year: z.number().int().min(2000).max(2100) }).parse(input))
  .handler(async ({ context, data }) => {
    const sql = await getSql();
    await ensure(sql);
    const scope = await shopScopeFor(context.userId);
    const now = shopYear();
    const q = ((text: string, params?: unknown[]) => sql.query(text, params)) as import("@/lib/accounting-core").Query;
    const rows = await listFieldJobsFor<SummaryRow>(q, context.userId, scope, data.year, now);
    await attachOfficeNames(sql, rows);
    await attachSourceEstimate(sql, rows);
    await attachJobListFacts(sql, rows);
    return rows.map(toSummary);
  });

export const listMyJobs = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const sql = await getSql();
    await ensure(sql);
    const { users, shopId, bypass } = await shopScopeFor(context.userId);
    const rows = await sql.query<SummaryRow>(
      `select j.id, j.number, j.name, j.client, j.industry, j.source_ref, j.source_rev, j.user_id, j.source_project_id, coalesce((to_jsonb(j) ->> 'is_test')::boolean, false) as is_test,
              nullif(to_jsonb(j) ->> 'office_id', '')::int as office_id, j.year,
              true as mine,
              (select coalesce(string_agg(filename, E'\n' order by created_at desc), '')
        from (
          select filename, created_at from field_files where job_id = j.id and deleted_at is null
          order by created_at desc limit 4
        ) recent) as file_names
       from field_jobs j
       join field_my_jobs m on m.job_id = j.id and m.user_id = $1
       where ($3::boolean or j.user_id = any($2::text[]) or j.shop_id = $4)
       order by j.created_at desc`,
      [context.userId, users, Boolean(bypass), shopId],
    );
    await attachOfficeNames(sql, rows);
    await attachSourceEstimate(sql, rows);
    await attachJobListFacts(sql, rows);
    return rows.map(toSummary);
  });

export const getFieldJob = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ id: z.number() }).parse(input))
  .handler(async ({ context, data }) => {
    const sql = await getSql();
    await ensure(sql);
    const scope = await shopScopeFor(context.userId);
    const q = ((text: string, params?: unknown[]) => sql.query(text, params)) as import("@/lib/accounting-core").Query;
    // Shop check before folders and files. A missing id and another shop's job both throw "Job not found".
    await getFieldJobFiles(q, scope, data.id);
    const job = await jobDetail(sql, context.userId, data.id, scope);
    if (!job) throw new Error("Job not found");
    return job;
  });

export const setMyJob = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ jobId: z.number(), on: z.boolean() }).parse(input))
  .handler(async ({ context, data }) => {
    const sql = await getSql();
    await ensure(sql);
    const scope = await shopScopeFor(context.userId);
    const q = ((text: string, params?: unknown[]) => sql.query(text, params)) as import("@/lib/accounting-core").Query;
    return setMyJobFor(q, context.userId, scope, data.jobId, data.on);
  });

/** View and none can open job files. Edit, admin, the owner, and a developer can change them. */
async function requireJobFileEditor(userId: string) {
  if (!canEditJobFiles(await shopAccessFor(userId))) throw new Error(VIEW_ONLY_MESSAGE);
}

export const addFieldFolder = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        jobId: z.number(),
        name: z.string().min(1).max(200),
        parentId: z.number().optional(),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    await requireJobFileEditor(context.userId);
    const sql = await getSql();
    await ensure(sql);
    await guardCallerJobFiles(
      context.userId,
      sql,
      {
        jobId: data.jobId,
        ...(data.parentId != null ? { folderIds: [data.parentId], belongsToJob: data.jobId } : {}),
      },
      { job: "Job not found", folder: "Folder not found" },
    );
    const job = await sql.query<{ id: number; number: string }>(
      `select id, number from field_jobs where id = $1`,
      [data.jobId],
    );
    if (!job[0]) throw new Error("Job not found");
    let parentName = "";
    if (data.parentId) {
      const parent = await sql.query<{ id: number; parent_id: number | null; name: string }>(
        `select id, parent_id, name from field_folders where id = $1 and job_id = $2 and deleted_at is null`,
        [data.parentId, data.jobId],
      );
      if (!parent[0]) throw new Error("Folder not found");
      if (parent[0].parent_id) throw new Error("A subfolder stays on a main folder.");
      parentName = parent[0].name;
    }
    const folderName = data.name.trim();
    const existing = await sql.query<{ id: number }>(
      `select id from field_folders where job_id = $1 and name = $2 and parent_id is not distinct from $3 and deleted_at is null limit 1`,
      [data.jobId, folderName, data.parentId ?? null],
    );
    const id = existing[0]?.id || await addFolder(sql, data.jobId, folderName, false, data.parentId);
    if (!existing[0]) {
      await noteChange(
        context.userId,
        "job",
        parentName
          ? `{who} added the ${folderName} folder under ${parentName} on job ${job[0].number}.`
          : `{who} added the ${folderName} folder on job ${job[0].number}.`,
      );
    }
    return { ok: true as const, id };
  });

/** Older entry point; same rules as the explorer: edit rights, fixed folders stay, delete goes to Trash. */
export const removeFieldFolder = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ folderId: z.number() }).parse(input))
  .handler(async ({ context, data }) => {
    await requireJobFileEditor(context.userId);
    const sql = await getSql();
    await ensure(sql);
    await guardCallerJobFiles(
      context.userId,
      sql,
      { folderIds: [data.folderId] },
      { folder: "That folder is gone. Refresh and try again." },
    );
    const r = await trashJobFolder(sql, context.userId, { folderId: data.folderId });
    const job = await sql.query<{ number: string }>(`select number from field_jobs where id = $1`, [r.jobId]);
    await noteChange(context.userId, "job", `{who} moved the ${r.name} folder on job ${job[0]?.number ?? r.jobId} to Trash.`);
    return { ok: true as const };
  });

function safeName(value: string) {
  return value.replace(/[/\\]/g, "").replace(/\0/g, "").trim().slice(0, 240);
}


export async function attachShelfFileToJob(opts: {
  userId: string;
  jobId: number;
  shelfId: number;
  filename: string;
  size: number;
  contentType: string;
  /** A folder on this job the person picked (office Save as). Unset: Correspondence. */
  folderId?: number;
}): Promise<{ folder: string; filename: string; number: string; fileId: number }> {
  await requireJobFileEditor(opts.userId);
  const sql = await getSql();
  await ensure(sql);
  const scope = await guardCallerJobFiles(opts.userId, sql, { jobId: opts.jobId }, { job: "Job not found" });
  const job = await sql.query<{ id: number; number: string }>(
    `select id, number from field_jobs where id = $1`,
    [opts.jobId],
  );
  if (!job[0]) throw new Error("Job not found");
  const filename = safeName(opts.filename) || "file";
  const q = ((text: string, params?: unknown[]) => sql.query(text, params)) as Query;
  let folder = "Correspondence";
  let folderId: number;
  if (opts.folderId) {
    // The picked folder must be a live folder on this same job (the guard checks the shop).
    await guardCallerJobFiles(opts.userId, sql, { folderIds: [opts.folderId], belongsToJob: opts.jobId }, { job: "Job not found" });
    const picked = await sql.query<{ id: number; name: string }>(
      `select id, name from field_folders where id = $1 and job_id = $2 and deleted_at is null`,
      [opts.folderId, opts.jobId],
    );
    if (!picked[0]) throw new Error("That folder is gone. Refresh and try again.");
    folder = picked[0].name;
    folderId = Number(picked[0].id);
  } else {
    const existing = await sql.query<{ id: number }>(
      `select id from field_folders where job_id = $1 and name = $2 and parent_id is null and deleted_at is null limit 1`,
      [opts.jobId, folder],
    );
    folderId = existing[0] ? Number(existing[0].id) : await addFolder(sql, opts.jobId, folder, true);
  }
  await claimShelfOnJob(q, scope, opts.shelfId, filename, opts.jobId);
  await pinJob(sql, opts.userId, opts.jobId);
  const already = await sql.query<{ id: number }>(
    `select id from field_files where shelf_id = $1 and job_id = $2 and deleted_at is null limit 1`,
    [opts.shelfId, opts.jobId],
  );
  let fileId: number;
  if (already[0]) {
    fileId = Number(already[0].id);
    await sql.query(`update field_files set filename = $2, folder_id = $3, size = $4 where id = $1`, [
      already[0].id,
      filename,
      folderId,
      opts.size,
    ]);
  } else {
    const inserted = await sql.query<{ id: number }>(
      `insert into field_files (job_id, folder_id, filename, body, size, content_type, data, created_by, shelf_id)
       values ($1, $2, $3, '', $4, $5, null, $6, $7)
       returning id`,
      [opts.jobId, folderId, filename, opts.size, opts.contentType || "application/octet-stream", opts.userId, opts.shelfId],
    );
    fileId = Number(inserted[0]?.id);
  }
  await noteChange(
    opts.userId,
    "job",
    `{who} added ${filename} to ${folder} on job ${job[0].number}.`,
  );
  return { folder, filename, number: job[0].number, fileId };
}

/**
 * Office "edit in place" on a job file: point the job file at new bytes that
 * are already on the shop shelf (stored, and virus-scanned, by storeShopFile).
 * The file keeps its id, name, folder and check-out. A file checked out by
 * someone else is refused. The earlier bytes stay where they were; nothing is
 * deleted here.
 */
export async function replaceJobFileFromShelf(opts: {
  userId: string;
  fileId: number;
  shelfId: number;
  size: number;
  contentType: string;
  sha256?: string | null;
}): Promise<{ filename: string; folder: string; number: string }> {
  await requireJobFileEditor(opts.userId);
  const sql = await getSql();
  await ensure(sql);
  const scope = await guardCallerJobFiles(opts.userId, sql, { fileIds: [opts.fileId] });
  const row = await sql.query<{ job_id: number; filename: string; locked_by: string | null; folder: string; number: string }>(
    `select file.job_id, file.filename, file.locked_by, f.name as folder, j.number
       from field_files file
       join field_folders f on f.id = file.folder_id
       join field_jobs j on j.id = file.job_id
      where file.id = $1 and file.deleted_at is null and f.deleted_at is null`,
    [opts.fileId],
  );
  const file = row[0];
  if (!file) throw new Error("That job file is gone. Save as to put it back on the job.");
  if (file.locked_by && file.locked_by !== opts.userId) throw new Error(JOB_FILE_HELD);
  const q = ((text: string, params?: unknown[]) => sql.query(text, params)) as Query;
  await claimShelfOnJob(q, scope, opts.shelfId, file.filename, Number(file.job_id));
  await sql.query(
    `update field_files
        set shelf_id = $2, body = '', data = null, size = $3, content_type = $4, sha256 = $5,
            volume_id = null, volume_shop = null
      where id = $1 and deleted_at is null`,
    [opts.fileId, opts.shelfId, opts.size, opts.contentType || "application/octet-stream", opts.sha256 ?? null],
  );
  await noteChange(opts.userId, "job", `{who} saved ${file.filename} in ${file.folder} on job ${file.number} from the office editor.`);
  return { filename: file.filename, folder: file.folder, number: file.number };
}

export const JOB_FILE_HELD = "Someone else has this file checked out. Your changes stay in your copy until they check it in.";

async function linkLooseShelfFiles(
  sql: Sql,
  userId: string,
  jobId: number,
  scope: { users: readonly string[]; shopId: string; bypass?: boolean },
) {
  const q = ((text: string, params?: unknown[]) => sql.query(text, params)) as Query;
  await copyLooseShelfFiles(q, scope, userId, jobId);
}



export const addFieldFileChunk = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({
      uploadId: z.string().min(8).max(40),
      jobId: z.number(),
      folderId: z.number(),
      filename: z.string().min(1).max(240),
      relativePath: z.string().max(400).optional(),
      contentType: z.string().max(120).optional(),
      index: z.number().int().min(0),
      total: z.number().int().min(1).max(80),
      base64: z.string().min(1),
    }).parse(input),
  )
  .handler(async ({ context, data }) => {
    await requireJobFileEditor(context.userId);
    const sql = await getSql();
    await ensure(sql);
    await guardCallerJobFiles(
      context.userId,
      sql,
      { jobId: data.jobId, folderIds: [data.folderId], belongsToJob: data.jobId },
      { job: "Folder not found", folder: "Folder not found" },
    );
    const piece = Buffer.from(data.base64, "base64");
    if (data.index === 0) {
      await sql.query(
        `insert into field_upload (id, user_id, data, size) values ($1, $2, $3, $4)
         on conflict (id) do update set data = excluded.data, size = excluded.size`,
        [data.uploadId, context.userId, piece, piece.length],
      );
    } else {
      await sql.query(
        `update field_upload set data = data || $1, size = size + $2 where id = $3 and user_id = $4`,
        [piece, piece.length, data.uploadId, context.userId],
      );
    }
    if (data.index + 1 < data.total) return { done: false };
    const row = await sql.query<{ data: Buffer; size: number }>(
      `select data, size from field_upload where id = $1 and user_id = $2`,
      [data.uploadId, context.userId],
    );
    const raw = row[0]?.data ? Buffer.from(row[0].data) : Buffer.alloc(0);
    if (raw.length > 40 * 1024 * 1024) throw new Error("40MB File Size Limit");
    await addFieldFiles({
      data: {
        jobId: data.jobId,
        folderId: data.folderId,
        items: [{
          filename: data.filename,
          relativePath: data.relativePath,
          contentType: data.contentType,
          base64: raw.toString("base64"),
        }],
      },
    });
    await sql.query(`delete from field_upload where id = $1 and user_id = $2`, [data.uploadId, context.userId]);
    return { done: true };
  });


export const addJobFilePiece = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({
      uploadId: z.string().min(8).max(40),
      jobId: z.number(),
      folderId: z.number(),
      filename: z.string().min(1).max(240),
      contentType: z.string().max(120).optional(),
      offset: z.number().int().nonnegative(),
      total: z.number().int().positive(),
      base64: z.string().min(1),
      done: z.boolean(),
    }).parse(input),
  )
  .handler(async ({ context, data }) => {
    await requireJobFileEditor(context.userId);
    const sql = await getSql();
    await ensure(sql);
    await guardCallerJobFiles(
      context.userId,
      sql,
      { jobId: data.jobId, folderIds: [data.folderId], belongsToJob: data.jobId },
      { job: "Folder not found", folder: "Folder not found" },
    );
    if (data.total > 100 * 1024 * 1024) throw new Error("100 MB max per file.");
    const piece = Buffer.from(data.base64, "base64");
    if (!piece.length || piece.length > 1_500_000) throw new Error("Chunk is too large.");
    const target = await jobVolumeTarget(sql, data.jobId);
    const id = data.uploadId.replace(/[^a-zA-Z0-9]/g, "").slice(0, 32);
    const res = await fetch(`${target.url}/drop/${id}`, {
      method: "PUT",
      headers: {
        ...volumeRequestHeaders(target, cfAccessHeaders()),
        "x-drop-offset": String(data.offset),
        "x-retention": "none",
        "content-type": "application/octet-stream",
      },
      body: piece,
    });
    if (!res.ok) throw new Error(`File host refused the piece (${res.status}).`);
    if (!data.done) return { done: false };
    await scanAssembledDrop(target.url, id, volumeRequestHeaders(target, cfAccessHeaders()), data.total);
    const filename = data.filename.split(/[\\/]/).pop()?.slice(0, 240) || "file";
    await sql.query(
      `insert into field_files (job_id, folder_id, filename, body, size, content_type, data, created_by, volume_id, volume_shop)
       values ($1, $2, $3, $4, $5, $6, null, $7, $8, $9)`,
      [data.jobId, data.folderId, filename, `host:${id}`, data.total, data.contentType || "application/octet-stream", context.userId, target.volumeId, target.shopId],
    );
    return { done: true };
  });

/** One user upload: bytes on the files host, field_files row with no inline bytes. */
export async function saveUploadedJobFile(opts: {
  sql: Sql;
  userId: string;
  jobId: number;
  folderId: number;
  folderName: string;
  filename: string;
  contentType: string;
  bytes: Buffer;
  shopId?: string;
  home?: string;
}): Promise<number> {
  await requireJobFileEditor(opts.userId);
  await guardCallerJobFiles(
    opts.userId,
    opts.sql,
    { jobId: opts.jobId, folderIds: [opts.folderId], belongsToJob: opts.jobId },
    { job: "Folder not found", folder: "Folder not found" },
  );
  const shelfId = await storeShopFile({
    sql: opts.sql,
    userId: opts.userId,
    filename: opts.filename,
    contentType: opts.contentType || "application/octet-stream",
    bytes: opts.bytes,
    docClass: classForFolder(opts.folderName),
    fieldJobId: opts.jobId,
    maxBytes: 40 * 1024 * 1024,
    home: opts.home,
    shopId: opts.shopId,
  });
  await insertUploadedJobFile((text, params) => opts.sql.query(text, params), {
    jobId: opts.jobId,
    folderId: opts.folderId,
    filename: opts.filename,
    size: opts.bytes.length,
    contentType: opts.contentType || "application/octet-stream",
    userId: opts.userId,
    shelfId,
  });
  return shelfId;
}

export const addFieldFiles = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        jobId: z.number(),
        folderId: z.number(),
        items: z
          .array(
            z.object({
              filename: z.string().min(1).max(240),
              relativePath: z.string().max(400).optional(),
              contentType: z.string().max(120).optional(),
              base64: z.string().min(1),
            }),
          )
          .min(1)
          .max(12),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    await requireJobFileEditor(context.userId);
    const sql = await getSql();
    await ensure(sql);
    await guardCallerJobFiles(
      context.userId,
      sql,
      { jobId: data.jobId, folderIds: [data.folderId], belongsToJob: data.jobId },
      { job: "Folder not found", folder: "Folder not found" },
    );
    const dest = await sql.query<{ id: number; parent_id: number | null; name: string; number: string }>(
      `select f.id, f.parent_id, f.name, j.number
       from field_folders f
       join field_jobs j on j.id = f.job_id
       where f.id = $1 and f.job_id = $2 and f.deleted_at is null`,
      [data.folderId, data.jobId],
    );
    if (!dest[0]) throw new Error("Folder not found");
    const made = new Set<string>();
    for (const item of data.items) {
      const raw = Buffer.from(item.base64, "base64");
      if (raw.length > 40 * 1024 * 1024) throw new Error("40MB File Size Limit");
      const parts = (item.relativePath || item.filename).replace(/\\/g, "/").split("/").filter(Boolean);
      const dirs = parts.length > 1 ? parts.slice(0, -1) : [];
      if (dirs.length && dest[0].parent_id) {
        throw new Error("A folder goes on a main folder, not inside a subfolder.");
      }
      let target = Number(dest[0].id);
      if (dirs.length) {
        const subName = dirs.join(" / ").slice(0, 200);
        const existing = await sql.query<{ id: number }>(
          `select id from field_folders where job_id = $1 and parent_id = $2 and name = $3 and deleted_at is null limit 1`,
          [data.jobId, dest[0].id, subName],
        );
        target = existing[0]
          ? Number(existing[0].id)
          : await addFolder(sql, data.jobId, subName, false, Number(dest[0].id));
        made.add(subName);
      }
      const filename = safeName(item.filename || parts[parts.length - 1] || "file") || "file";
      const shelfId = await storeShopFile({
        sql,
        userId: context.userId,
        filename,
        contentType: item.contentType || "application/octet-stream",
        bytes: raw,
        docClass: classForFolder(dest[0].name),
        fieldJobId: data.jobId,
        maxBytes: 40 * 1024 * 1024,
        home: `job ${dest[0].number}`,
      });
      await insertUploadedJobFile((text, params) => sql.query(text, params), {
        jobId: data.jobId,
        folderId: target,
        filename,
        size: raw.length,
        contentType: item.contentType || "application/octet-stream",
        userId: context.userId,
        shelfId,
      });
    }
    const nFiles = data.items.length;
    const nFolders = made.size;
    const fileBit =
      nFiles === 1
        ? safeName(data.items[0].filename)
        : `${nFiles} files`;
    const sentence = nFolders
      ? `{who} added ${nFolders === 1 ? `the ${[...made][0]} folder` : `${nFolders} folders`} and ${fileBit} under ${dest[0].name} on job ${dest[0].number}.`
      : `{who} added ${fileBit} to ${dest[0].name} on job ${dest[0].number}.`;
    await noteChange(context.userId, "job", sentence);
    return { ok: true as const, files: nFiles, folders: nFolders };
  });

export const readFieldFile = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ fileId: z.number() }).parse(input))
  .handler(async ({ context, data }) => {
    if (!canViewJobFiles(await shopAccessFor(context.userId))) throw new Error("Your role cannot see job files.");
    const sql = await getSql();
    await ensure(sql);
    const scope = await guardCallerJobFiles(context.userId, sql, { fileIds: [data.fileId], includeDeleted: true });
    const row = await sql.query<{
      filename: string;
      content_type: string | null;
      data: Buffer | Uint8Array | null;
      body: string | null;
      locked_by: string | null;
      shelf_id: number | null;
      created_by: string | null;
      deleted_at: string | null;
      volume_id: number | null;
      volume_shop: string | null;
    }>(
      `select filename, content_type, data, body, locked_by, shelf_id, created_by, deleted_at, volume_id, volume_shop from field_files where id = $1`,
      [data.fileId],
    );
    if (!row[0]) throw new Error("File not found");
    if (row[0].deleted_at) throw new Error(IN_TRASH);
    if (typeof row[0].body === "string" && row[0].body.startsWith("host:")) {
      const id = row[0].body.slice(5).replace(/[^a-zA-Z0-9]/g, "");
      const host = (process.env.FILES_HOST_URL || "https://files.crok.us.com").replace(/\/$/, "");
      const token = (process.env.FILES_HOST_TOKEN || "").trim();
      let headers: Record<string, string> = { authorization: `Bearer ${token}`, "x-drop-token": token, ...cfAccessHeaders() };
      if (row[0].volume_id && row[0].volume_shop) {
        assertSameShop(row[0].volume_shop, scope.shopId, scope.bypass === true);
        const target = await volumeTargetForRow(sql, { moduleId: "job", volumeId: Number(row[0].volume_id), shopId: row[0].volume_shop });
        headers = volumeRequestHeaders(target, cfAccessHeaders());
      }
      const res = await fetch(`${host}/drop/${id}`, { headers });
      if (!res.ok) throw new Error("Not on the file host. Add the file again.");
      const bytes = Buffer.from(await res.arrayBuffer());
      return { filename: row[0].filename, contentType: row[0].content_type || "application/octet-stream", base64: bytes.toString("base64") };
    }
    if (row[0].shelf_id) {
      const file = await readShopFile(scope, Number(row[0].shelf_id));
      if (!file) throw new Error("File not found");
      return {
        filename: file.filename,
        contentType: file.contentType,
        base64: file.bytes.toString("base64"),
      };
    }
    const bytes = row[0].data ? Buffer.from(row[0].data) : Buffer.from(row[0].body || "", "utf8");
    return {
      filename: row[0].filename,
      contentType: row[0].content_type || "application/octet-stream",
      base64: bytes.toString("base64"),
    };
  });

export const checkInFieldFile = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        fileId: z.number(),
        filename: z.string().min(1).max(240),
        contentType: z.string().max(120).optional(),
        base64: z.string().min(1),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    await requireJobFileEditor(context.userId);
    const sql = await getSql();
    await ensure(sql);
    await guardCallerJobFiles(context.userId, sql, { fileIds: [data.fileId] });
    const row = await sql.query<{
      locked_by: string | null;
      folder_id: number;
      job_id: number;
      filename: string;
      folder: string;
      number: string;
      shelf_id: number | null;
      created_by: string | null;
    }>(
      `select file.locked_by, file.folder_id, file.job_id, file.filename, file.shelf_id, file.created_by,
              f.name as folder, j.number
       from field_files file
       join field_folders f on f.id = file.folder_id
       join field_jobs j on j.id = file.job_id
       where file.id = $1 and file.deleted_at is null and f.deleted_at is null`,
      [data.fileId],
    );
    if (!row[0]) throw new Error("File not found");
    if (row[0].locked_by !== context.userId) throw new Error("You do not own this checkout.");
    const raw = Buffer.from(data.base64, "base64");
    if (raw.length > 40 * 1024 * 1024) throw new Error("40MB File Size Limit");
    await requireCleanUpload(raw);
    const filename = safeName(data.filename) || row[0].filename;
    const target = await jobVolumeTarget(sql, row[0].job_id);
    const id = `in${Date.now().toString(36)}${Math.random().toString(16).slice(2, 10)}`.replace(/[^a-zA-Z0-9]/g, "").slice(0, 32);
    const res = await fetch(`${target.url}/drop/${id}`, {
      method: "PUT",
      headers: {
        ...volumeRequestHeaders(target, cfAccessHeaders()),
        "x-drop-offset": "0",
        "x-retention": "none",
        "content-type": "application/octet-stream",
      },
      body: raw,
    });
    if (!res.ok) throw new Error(`File host refused the check-in (${res.status}).`);
    await sql.query(
      `insert into field_files (job_id, folder_id, filename, body, size, content_type, data, created_by, volume_id, volume_shop)
       values ($1, $2, $3, $4, $5, $6, null, $7, $8, $9)`,
      [
        row[0].job_id,
        row[0].folder_id,
        filename,
        `host:${id}`,
        raw.length,
        data.contentType || "application/octet-stream",
        context.userId,
        target.volumeId,
        target.shopId,
      ],
    );
    await sql.query(`update field_files set locked_by = null, locked_at = null where id = $1`, [data.fileId]);
    await noteChange(
      context.userId,
      "job",
      `{who} checked ${filename} into ${row[0].folder} on job ${row[0].number}. The issued revision stays until the new one is issued.`,
    );
    return { ok: true as const };
  });

export const checkInFieldFilePiece = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({
      fileId: z.number(),
      uploadId: z.string().min(8).max(40),
      filename: z.string().min(1).max(240),
      contentType: z.string().max(120).optional(),
      offset: z.number().int().nonnegative(),
      total: z.number().int().positive(),
      base64: z.string().min(1),
      done: z.boolean(),
    }).parse(input),
  )
  .handler(async ({ context, data }) => {
    await requireJobFileEditor(context.userId);
    const sql = await getSql();
    await ensure(sql);
    await guardCallerJobFiles(context.userId, sql, { fileIds: [data.fileId] });
    const row = await sql.query<{ locked_by: string | null; folder_id: number; job_id: number; filename: string; folder: string; number: string }>(
      `select file.locked_by, file.folder_id, file.job_id, file.filename, f.name as folder, j.number
       from field_files file
       join field_folders f on f.id = file.folder_id
       join field_jobs j on j.id = file.job_id
       where file.id = $1 and file.deleted_at is null and f.deleted_at is null`,
      [data.fileId],
    );
    if (!row[0]) throw new Error("File not found");
    if (row[0].locked_by !== context.userId) throw new Error("You do not own this checkout.");
    if (data.total > 100 * 1024 * 1024) throw new Error("100 MB max per file.");
    const piece = Buffer.from(data.base64, "base64");
    if (!piece.length || piece.length > 1_500_000) throw new Error("Chunk is too large.");
    const target = await jobVolumeTarget(sql, row[0].job_id);
    const id = data.uploadId.replace(/[^a-zA-Z0-9]/g, "").slice(0, 32);
    const res = await fetch(`${target.url}/drop/${id}`, {
      method: "PUT",
      headers: {
        ...volumeRequestHeaders(target, cfAccessHeaders()),
        "x-drop-offset": String(data.offset),
        "x-retention": "none",
        "content-type": "application/octet-stream",
      },
      body: piece,
    });
    if (!res.ok) throw new Error(`File host refused the check-in (${res.status}).`);
    if (!data.done) return { done: false };
    await scanAssembledDrop(target.url, id, volumeRequestHeaders(target, cfAccessHeaders()), data.total);
    const filename = safeName(data.filename) || row[0].filename;
    await sql.query(
      `insert into field_files (job_id, folder_id, filename, body, size, content_type, data, created_by, volume_id, volume_shop)
       values ($1, $2, $3, $4, $5, $6, null, $7, $8, $9)`,
      [row[0].job_id, row[0].folder_id, filename, `host:${id}`, data.total, data.contentType || "application/octet-stream", context.userId, target.volumeId, target.shopId],
    );
    await sql.query(`update field_files set locked_by = null, locked_at = null where id = $1`, [data.fileId]);
    await noteChange(context.userId, "job", `{who} checked ${filename} into ${row[0].folder} on job ${row[0].number}.`);
    return { done: true };
  });

export const moveFieldFile = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ fileId: z.number(), take: z.boolean() }).parse(input))
  .handler(async ({ context, data }) => {
    await requireJobFileEditor(context.userId);
    const sql = await getSql();
    await ensure(sql);
    await guardCallerJobFiles(context.userId, sql, { fileIds: [data.fileId] });
    const row = await sql.query<{
      locked_by: string | null;
      filename: string;
      folder: string;
      number: string;
    }>(
      `select file.locked_by, file.filename, f.name as folder, j.number
       from field_files file
       join field_folders f on f.id = file.folder_id
       join field_jobs j on j.id = file.job_id
       where file.id = $1 and file.deleted_at is null and f.deleted_at is null`,
      [data.fileId],
    );
    if (!row[0]) throw new Error("File not found");
    if (data.take) {
      if (row[0].locked_by && row[0].locked_by !== context.userId) {
        throw new Error("Someone else has this checked out.");
      }
      await sql.query(
        `update field_files set locked_by = $2, locked_at = now() where id = $1`,
        [data.fileId, context.userId],
      );
      await noteChange(
        context.userId,
        "job",
        `{who} checked out ${row[0].filename} from ${row[0].folder} on job ${row[0].number}.`,
      );
    } else {
      throw new Error("Check a file in by choosing the copy. The old one stays.");
    }
    return { ok: true as const };
  });

export const saveVaultToJob = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({ vaultId: z.number(), jobId: z.number() }).parse(input),
  )
  .handler(async ({ context, data }) => {
    await requireJobFileEditor(context.userId);
    const sql = await getSql();
    await ensure(sql);
    await guardCallerJobFiles(context.userId, sql, { jobId: data.jobId }, { job: "File or job not found" });
    const file = await sql.query<{ filename: string; size: number }>(
      `select filename, size from vault_files where id = $1 and (created_by = $2 or user_id = $2)`,
      [data.vaultId, context.userId],
    );
    const folder = await sql.query<{ id: number; number: string }>(
      `select f.id, j.number from field_folders f
       join field_jobs j on j.id = f.job_id
       where j.id = $1 and f.name = 'From storage' and f.parent_id is null and f.deleted_at is null
       limit 1`,
      [data.jobId],
    );
    if (!file[0] || !folder[0]) throw new Error("File or job not found");
    await sql.query(
      `update vault_files set job_ref = $2, updated_by = $3, updated_at = now()
       where id = $1 and (created_by = $3 or user_id = $3)`,
      [data.vaultId, folder[0].number, context.userId],
    );
    await noteChange(
      context.userId,
      "file",
      `{who} linked ${file[0].filename} to job ${folder[0].number}. Same file, not a copy.`,
    );
    return { ok: true as const };
  });

export const addIndustryFolder = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        industry: z.enum(["Electrical", "Mechanical", "General"]),
        name: z.string().min(1).max(200),
        locked: z.boolean(),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    const sql = await getSql();
    await ensure(sql);
    await sql.query(
      `insert into field_folder_rules (user_id, industry, name, locked) values ($1, $2, $3, $4)`,
      [context.userId, data.industry, data.name.trim(), data.locked],
    );
    await noteChange(
      context.userId,
      "job",
      `{who} added the ${data.name.trim()} folder to new ${data.industry} jobs.`,
    );
    return { ok: true as const };
  });

export const listFieldIndustries = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const sql = await getSql();
    await ensure(sql);
    const n = await sql.query<{ n: number }>(
      `select count(*)::int as n from field_industries where user_id = $1`,
      [context.userId],
    );
    if (Number(n[0]?.n || 0) === 0) {
      const samples: [string, boolean][] = [
        ["Electrical", true],
        ["Mechanical", true],
        ["Plumbing", true],
        ["HVAC", true],
        ["Fire Protection", true],
        ["Industrial Controls", false],
        ["Low Voltage", false],
        ["Civil / Site", false],
        ["Concrete", false],
        ["General", true],
      ];
      let sort = 0;
      for (const [name, locked] of samples) {
        sort += 1;
        await sql.query(
          `insert into field_industries (user_id, name, locked, sort_order) values ($1, $2, $3, $4)
           on conflict (user_id, name) do nothing`,
          [context.userId, name, locked, sort],
        );
      }
    }
    const rows = await sql.query<{ id: number; name: string; locked: boolean }>(
      `select id, name, locked from field_industries where user_id = $1 order by sort_order, name`,
      [context.userId],
    );
    return rows.map((row) => ({
      id: Number(row.id),
      name: row.name,
      locked: asBool(row.locked),
    }));
  });

export const saveFieldIndustry = createServerFn({ method: "POST" })
  .middleware([crokpitMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        id: z.number().int().positive().optional(),
        name: z.string().trim().min(1).max(200),
        locked: z.boolean(),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    const sql = await getSql();
    await ensure(sql);
    const name = data.name.trim();
    if (data.id) {
      const clash = await sql.query<{ id: number }>(
        `select id from field_industries where user_id = $1 and lower(name) = lower($2) and id <> $3`,
        [context.userId, name, data.id],
      );
      if (clash[0]) throw new Error("That industry is already on the list.");
      await sql.query(
        `update field_industries set name = $1, locked = $2 where id = $3 and user_id = $4`,
        [name, data.locked, data.id, context.userId],
      );
      await noteChange(context.userId, "job", `{who} updated the ${name} industry rule.`);
      return { id: data.id, name, locked: data.locked };
    }
    const clash = await sql.query<{ id: number }>(
      `select id from field_industries where user_id = $1 and lower(name) = lower($2)`,
      [context.userId, name],
    );
    if (clash[0]) throw new Error("That industry is already on the list.");
    const order = await sql.query<{ n: number }>(
      `select coalesce(max(sort_order), 0)::int as n from field_industries where user_id = $1`,
      [context.userId],
    );
    const inserted = await sql.query<{ id: number }>(
      `insert into field_industries (user_id, name, locked, sort_order) values ($1, $2, $3, $4) returning id`,
      [context.userId, name, data.locked, Number(order[0]?.n || 0) + 1],
    );
    const id = Number(inserted[0]?.id || 0);
    if (!id) throw new Error("Could not save the industry.");
    await noteChange(context.userId, "job", `{who} added the ${name} industry rule.`);
    return { id, name, locked: data.locked };
  });

export const listFieldRules = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async () => {
    return Object.entries(INDUSTRY_EXTRA).map(([industry, folders]) => ({
      industry,
      locked: [...LOCKED],
      extra: folders,
    }));
  });
