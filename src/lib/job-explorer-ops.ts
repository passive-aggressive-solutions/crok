/**
 * Job files explorer: the server-side moves, copies, renames and deletes.
 * Takes a `sql` handle so tests can run it on PGlite. Callers check the session
 * and the Job edit grant first: job-explorer.ts via editor(), field-jobs.ts via
 * requireJobFileEditor(). This file does not repeat that check.
 *
 * Bytes are never duplicated for stored files: a copy is a new field_files row
 * that points at the same shop_files blob (shelf_id) or file-host drop (body
 * "host:<id>"). Only legacy inline rows (data/body text) carry their bytes.
 */
import { randomUUID } from "node:crypto";
import { isPurgeDue, restoreParent } from "./folder-trash-core.ts";
import type { ShopScope } from "./job-guard-core.ts";
import {
  JobFilesError,
  checkDeleteFolder,
  checkFileTarget,
  checkFolderPaste,
  checkRenameFolder,
  checkoutBlock,
  cleanName,
  uniqueName,
  type FolderNode,
} from "./job-explorer-core.ts";

export type Q = {
  query<T = Record<string, unknown>>(text: string, params?: unknown[]): Promise<T[]>;
};

type FileRow = {
  id: number;
  job_id: number;
  folder_id: number;
  filename: string;
  locked_by: string | null;
  shelf_id: number | null;
};

const fail = (msg: string | null) => {
  if (msg) throw new JobFilesError(msg);
};

async function folder(sql: Q, id: number): Promise<FolderNode | undefined> {
  const rows = await sql.query<{ id: number; job_id: number; parent_id: number | null; locked: boolean; name: string }>(
    `select id, job_id, parent_id, locked, name from field_folders where id = $1 and deleted_at is null`,
    [id],
  );
  const r = rows[0];
  return r
    ? { id: Number(r.id), jobId: Number(r.job_id), parentId: r.parent_id == null ? null : Number(r.parent_id), locked: Boolean(r.locked), name: r.name }
    : undefined;
}

async function filesByIds(sql: Q, ids: number[]): Promise<FileRow[]> {
  if (!ids.length) return [];
  const rows = await sql.query<FileRow>(
    `select id, job_id, folder_id, filename, locked_by, shelf_id from field_files where id = any($1::int[]) and deleted_at is null`,
    [ids],
  );
  if (rows.length !== new Set(ids).size) throw new JobFilesError("Some of those files are gone. Refresh and try again.");
  return rows.map((r) => ({ ...r, id: Number(r.id), job_id: Number(r.job_id), folder_id: Number(r.folder_id) }));
}

async function namesIn(sql: Q, folderId: number): Promise<string[]> {
  const rows = await sql.query<{ filename: string }>(`select distinct filename from field_files where folder_id = $1 and deleted_at is null`, [folderId]);
  return rows.map((r) => r.filename);
}

async function folderNamesIn(sql: Q, jobId: number, parentId: number | null): Promise<string[]> {
  const rows = await sql.query<{ name: string }>(
    `select name from field_folders where job_id = $1 and parent_id is not distinct from $2 and deleted_at is null`,
    [jobId, parentId],
  );
  return rows.map((r) => r.name);
}

/** Group version rows (same name, same folder) so a stack moves together. */
function stacks(files: FileRow[]) {
  const map = new Map<string, FileRow[]>();
  for (const f of files) {
    const key = `${f.folder_id}\u0000${f.filename.toLowerCase()}`;
    map.set(key, [...(map.get(key) ?? []), f]);
  }
  return [...map.values()];
}

/**
 * shop_files.field_job_id makes a blob show up in a job's Correspondence on
 * open (linkLooseShelfFiles). When the last row for a blob leaves a job, point
 * the blob at its new job (move) or at no job (delete) so it does not come back.
 */
async function releaseShelf(
  sql: Q,
  shelfIds: (number | null)[],
  fromJobs: number[],
  toJob: number | null,
  scope?: ShopScope,
) {
  const ids = [...new Set(shelfIds.filter((x): x is number => x != null).map(Number))];
  if (!ids.length) return;
  // No scope (rows that were never stamped): only a null shop_id moves.
  // A caller scope moves that shop, or every shop when bypass is set.
  const bypass = scope?.bypass === true;
  const shopId = scope ? scope.shopId : null;
  for (const jobId of new Set(fromJobs)) {
    if (jobId === toJob) continue;
    await sql.query(
      `update shop_files s set field_job_id = $3
       where s.id = any($1::int[]) and s.field_job_id = $2
         and not exists (select 1 from field_files f where f.shelf_id = s.id and f.job_id = $2)
         and ($4::boolean or s.shop_id is not distinct from $5)`,
      [ids, jobId, toJob, bypass, shopId],
    );
  }
}

export async function pasteFiles(
  sql: Q,
  userId: string,
  input: { fileIds: number[]; targetFolderId: number; mode: "cut" | "copy"; targetJobId?: number; scope?: ShopScope },
) {
  const target = await folder(sql, input.targetFolderId);
  fail(checkFileTarget(target));
  if (input.targetJobId != null && target!.jobId !== input.targetJobId) throw new JobFilesError("That folder is not on this job.");
  const files = await filesByIds(sql, input.fileIds);
  if (input.mode === "cut") fail(checkoutBlock(files, userId));
  const taken = await namesIn(sql, target!.id);
  let count = 0;
  for (const stack of stacks(files)) {
    const src = stack[0];
    if (input.mode === "cut" && src.folder_id === target!.id) continue;
    const name = uniqueName(src.filename, taken, input.mode === "copy" ? "copy" : "move");
    taken.push(name);
    const ids = stack.map((f) => f.id);
    if (input.mode === "cut") {
      await sql.query(`update field_files set job_id = $2, folder_id = $3, filename = $4 where id = any($1::int[])`, [
        ids, target!.jobId, target!.id, name,
      ]);
      await releaseShelf(sql, stack.map((f) => f.shelf_id), stack.map((f) => f.job_id), target!.jobId, input.scope);
    } else {
      await sql.query(
        `insert into field_files (job_id, folder_id, filename, body, size, content_type, data, created_by, shelf_id, created_at)
         select $2, $3, $4, body, size, content_type, data, created_by, shelf_id, created_at
         from field_files where id = any($1::int[]) and deleted_at is null order by created_at, id`,
        [ids, target!.jobId, target!.id, name],
      );
    }
    count += 1;
  }
  return { count, folder: target!.name, jobId: target!.jobId };
}

export async function pasteFolder(
  sql: Q,
  userId: string,
  input: { folderId: number; targetJobId: number; targetFolderId: number | null; mode: "cut" | "copy"; scope?: ShopScope },
) {
  const src = await folder(sql, input.folderId);
  if (!src) throw new JobFilesError("That folder is gone. Refresh and try again.");
  const job = await sql.query<{ id: number }>(`select id from field_jobs where id = $1`, [input.targetJobId]);
  if (!job[0]) throw new JobFilesError("Job not found");
  const target = input.targetFolderId == null ? null : (await folder(sql, input.targetFolderId)) ?? null;
  if (input.targetFolderId != null && !target) throw new JobFilesError("That folder is gone. Refresh and try again.");
  const kids = await sql.query<{ id: number; name: string }>(
    `select id, name from field_folders where parent_id = $1 and deleted_at is null order by id`,
    [src.id],
  );
  fail(checkFolderPaste(src, kids.length > 0, target, input.targetJobId, input.mode));
  const allIds = [src.id, ...kids.map((k) => Number(k.id))];
  const inside = await sql.query<FileRow>(
    `select id, job_id, folder_id, filename, locked_by, shelf_id from field_files where folder_id = any($1::int[]) and deleted_at is null`,
    [allIds],
  );
  const parentId = target ? target.id : null;
  const name = uniqueName(src.name, await folderNamesIn(sql, input.targetJobId, parentId), input.mode === "copy" ? "copy" : "move");
  if (input.mode === "cut") {
    fail(checkoutBlock(inside, userId));
    await sql.query(`update field_folders set job_id = $2, parent_id = $3, name = $4 where id = $1`, [src.id, input.targetJobId, parentId, name]);
    await sql.query(`update field_folders set job_id = $2 where parent_id = $1`, [src.id, input.targetJobId]);
    await sql.query(`update field_files set job_id = $2 where folder_id = any($1::int[])`, [allIds, input.targetJobId]);
    await releaseShelf(sql, inside.map((f) => f.shelf_id), [src.jobId], input.targetJobId, input.scope);
    return { id: src.id, name };
  }
  const copyFiles = async (from: number, to: number) =>
    sql.query(
      `insert into field_files (job_id, folder_id, filename, body, size, content_type, data, created_by, shelf_id, created_at)
       select $2, $3, filename, body, size, content_type, data, created_by, shelf_id, created_at
       from field_files where folder_id = $1 and deleted_at is null order by created_at, id`,
      [from, input.targetJobId, to],
    );
  const made = await sql.query<{ id: number }>(
    `insert into field_folders (job_id, name, locked, parent_id) values ($1, $2, false, $3) returning id`,
    [input.targetJobId, name, parentId],
  );
  const newId = Number(made[0].id);
  await copyFiles(src.id, newId);
  for (const kid of kids) {
    const sub = await sql.query<{ id: number }>(
      `insert into field_folders (job_id, name, locked, parent_id) values ($1, $2, false, $3) returning id`,
      [input.targetJobId, kid.name, newId],
    );
    await copyFiles(Number(kid.id), Number(sub[0].id));
  }
  return { id: newId, name };
}

export async function renameFiles(sql: Q, userId: string, input: { fileIds: number[]; name: string }) {
  const name = cleanName(input.name);
  const files = await filesByIds(sql, input.fileIds);
  const groups = stacks(files);
  if (groups.length !== 1) throw new JobFilesError("Rename one file at a time.");
  fail(checkoutBlock(files, userId));
  const src = groups[0][0];
  if (src.filename === name) return { name };
  const others = (await namesIn(sql, src.folder_id)).filter((n) => n.toLowerCase() !== src.filename.toLowerCase());
  if (others.some((n) => n.toLowerCase() === name.toLowerCase())) throw new JobFilesError(`${name} is already in this folder.`);
  await sql.query(`update field_files set filename = $2 where id = any($1::int[])`, [groups[0].map((f) => f.id), name]);
  return { name, from: src.filename };
}

export async function renameFolder(sql: Q, input: { folderId: number; name: string }) {
  if (/[/\\]/.test(input.name)) throw new JobFilesError("Folder names can't have / or \\ in them.");
  const name = cleanName(input.name).slice(0, 200);
  const f = await folder(sql, input.folderId);
  if (!f) throw new JobFilesError("That folder is gone. Refresh and try again.");
  fail(checkRenameFolder(f));
  const others = (await folderNamesIn(sql, f.jobId, f.parentId)).filter((n) => n !== f.name);
  if (others.some((n) => n.toLowerCase() === name.toLowerCase())) throw new JobFilesError(`${name} is already here.`);
  await sql.query(`update field_folders set name = $2 where id = $1`, [f.id, name]);
  return { name, from: f.name, jobId: f.jobId };
}

export async function deleteFiles(sql: Q, userId: string, input: { fileIds: number[] }) {
  const files = await filesByIds(sql, input.fileIds);
  fail(checkoutBlock(files, userId));
  // One trash entry per file stack (all versions of a name in a folder).
  for (const stack of stacks(files)) {
    await sql.query(
      `update field_files set deleted_at = now(), deleted_by = $2, trash_batch = $3, trash_root = true where id = any($1::int[])`,
      [stack.map((f) => f.id), userId, randomUUID()],
    );
  }
  return { count: stacks(files).length, jobIds: [...new Set(files.map((f) => f.job_id))] };
}

export async function deleteFolder(sql: Q, userId: string, input: { folderId: number }) {
  const f = await folder(sql, input.folderId);
  if (!f) throw new JobFilesError("That folder is gone. Refresh and try again.");
  const kids = await sql.query<{ id: number; name: string; locked: boolean }>(
    `select id, name, locked from field_folders where parent_id = $1 and deleted_at is null`,
    [f.id],
  );
  fail(checkDeleteFolder(f, kids.map((k) => ({ name: k.name, locked: Boolean(k.locked) }))));
  const ids = [f.id, ...kids.map((k) => Number(k.id))];
  const inside = await sql.query<FileRow>(
    `select id, job_id, folder_id, filename, locked_by, shelf_id from field_files where folder_id = any($1::int[]) and deleted_at is null`,
    [ids],
  );
  fail(checkoutBlock(inside, userId));
  const batch = randomUUID();
  await sql.query(
    `update field_files set deleted_at = now(), deleted_by = $2, trash_batch = $3, trash_root = false
     where folder_id = any($1::int[]) and deleted_at is null`,
    [ids, userId, batch],
  );
  await sql.query(
    `update field_folders set deleted_at = now(), deleted_by = $2, trash_batch = $3, trash_root = (id = $4)
     where id = any($1::int[]) and deleted_at is null`,
    [ids, userId, batch, f.id],
  );
  return { name: f.name, jobId: f.jobId };
}

export async function newFolder(sql: Q, input: { jobId: number; parentId: number | null; name: string }) {
  const name = cleanName(input.name).slice(0, 200);
  const job = await sql.query<{ id: number }>(`select id from field_jobs where id = $1`, [input.jobId]);
  if (!job[0]) throw new JobFilesError("Job not found");
  if (input.parentId != null) {
    const p = await folder(sql, input.parentId);
    if (!p || p.jobId !== input.jobId) throw new JobFilesError("That folder is gone. Refresh and try again.");
    if (p.parentId != null) throw new JobFilesError("Subfolders hold files only. Add the folder on a main folder.");
  }
  const finalName = uniqueName(name, await folderNamesIn(sql, input.jobId, input.parentId), "move");
  const rows = await sql.query<{ id: number }>(
    `insert into field_folders (job_id, name, locked, parent_id) values ($1, $2, false, $3) returning id`,
    [input.jobId, finalName, input.parentId],
  );
  return { id: Number(rows[0].id), name: finalName };
}

// ---------- trash ----------
// A delete stamps deleted_at/deleted_by and a trash_batch on every row it takes
// (a folder, its subfolders, the files inside). trash_root marks the row the
// person picked: that is the entry Trash lists. The rows keep their original
// folder_id/parent_id, so Restore knows where they came from.

export type TrashEntry = {
  kind: "file" | "folder";
  /** Any id in the stack (files) or the folder id. */
  id: number;
  batch: string;
  jobId: number;
  name: string;
  /** Where it was: folder name for files, parent folder name for folders ("" = job top). */
  from: string;
  deletedAt: string;
  deletedBy: string;
  files: number;
  size: number;
};

function shopTrashSql(scope: ShopScope | undefined, alias: string): string {
  if (!scope || scope.bypass) return "";
  return ` and exists (select 1 from field_jobs j where j.id = ${alias}.job_id and (j.user_id = any($2::text[]) or j.shop_id = $3))`;
}

export async function listTrash(sql: Q, input: { jobId?: number; scope?: ShopScope } = {}): Promise<TrashEntry[]> {
  const scoped = Boolean(input.scope && !input.scope.bypass);
  const params = scoped ? [input.jobId ?? null, [...input.scope!.users], input.scope!.shopId] : [input.jobId ?? null];
  const files = await sql.query<{ id: number; trash_batch: string; job_id: number; filename: string; folder: string | null; deleted_at: string; deleted_by: string; n: number; size: number }>(
    `select min(f.id)::int as id, f.trash_batch, f.job_id, f.filename, p.name as folder,
            max(f.deleted_at) as deleted_at, max(f.deleted_by) as deleted_by, count(*)::int as n, coalesce(sum(f.size), 0)::int as size
     from field_files f left join field_folders p on p.id = f.folder_id
     where f.deleted_at is not null and f.trash_root and ($1::int is null or f.job_id = $1)${shopTrashSql(input.scope, "f")}
     group by f.trash_batch, f.job_id, f.filename, p.name`,
    params,
  );
  const folders = await sql.query<{ id: number; trash_batch: string; job_id: number; name: string; parent: string | null; deleted_at: string; deleted_by: string; n: number; size: number }>(
    `select d.id, d.trash_batch, d.job_id, d.name, p.name as parent, d.deleted_at, d.deleted_by,
            (select count(*)::int from field_files x where x.trash_batch = d.trash_batch) as n,
            (select coalesce(sum(x.size), 0)::int from field_files x where x.trash_batch = d.trash_batch) as size
     from field_folders d left join field_folders p on p.id = d.parent_id
     where d.deleted_at is not null and d.trash_root and ($1::int is null or d.job_id = $1)${shopTrashSql(input.scope, "d")}`,
    params,
  );
  const out: TrashEntry[] = [
    ...files.map((r) => ({ kind: "file" as const, id: Number(r.id), batch: r.trash_batch, jobId: Number(r.job_id), name: r.filename, from: r.folder ?? "", deletedAt: new Date(r.deleted_at).toISOString(), deletedBy: r.deleted_by ?? "", files: Number(r.n), size: Number(r.size) })),
    ...folders.map((r) => ({ kind: "folder" as const, id: Number(r.id), batch: r.trash_batch, jobId: Number(r.job_id), name: r.name, from: r.parent ?? "", deletedAt: new Date(r.deleted_at).toISOString(), deletedBy: r.deleted_by ?? "", files: Number(r.n), size: Number(r.size) })),
  ];
  return out.sort((a, b) => b.deletedAt.localeCompare(a.deletedAt));
}

async function batchOf(sql: Q, batch: string) {
  const folders = await sql.query<{ id: number; job_id: number; parent_id: number | null; name: string; trash_root: boolean }>(
    `select id, job_id, parent_id, name, trash_root from field_folders where trash_batch = $1 and deleted_at is not null order by id`,
    [batch],
  );
  const files = await sql.query<FileRow & { trash_root: boolean }>(
    `select id, job_id, folder_id, filename, locked_by, shelf_id, trash_root from field_files where trash_batch = $1 and deleted_at is not null order by id`,
    [batch],
  );
  if (!folders.length && !files.length) throw new JobFilesError("That item is not in the trash any more. Refresh and try again.");
  return { folders, files: files.map((f) => ({ ...f, id: Number(f.id), job_id: Number(f.job_id), folder_id: Number(f.folder_id) })) };
}

/** A live folder of this job to restore into, or null when it is gone or trashed. */
async function liveFolder(sql: Q, id: number | null, jobId: number): Promise<FolderNode | null> {
  if (id == null) return null;
  const f = await folder(sql, Number(id));
  return f && f.jobId === jobId ? f : null;
}

export const RESTORED_FOLDER = "Restored files";

export async function restoreTrash(sql: Q, input: { batch: string }) {
  const { folders, files } = await batchOf(sql, input.batch);
  const root = folders.find((f) => f.trash_root);
  if (root) {
    const jobId = Number(root.job_id);
    const live = await liveFolder(sql, root.parent_id, jobId);
    const parent = restoreParent(live, live != null);
    const parentId = parent ? parent.id : null;
    const name = uniqueName(root.name, await folderNamesIn(sql, jobId, parentId), "move");
    await sql.query(`update field_folders set deleted_at = null, deleted_by = null, trash_batch = null, trash_root = false, parent_id = $3, name = $2 where id = $1`, [root.id, name, parentId]);
    await sql.query(`update field_folders set deleted_at = null, deleted_by = null, trash_batch = null, trash_root = false where trash_batch = $1`, [input.batch]);
    await sql.query(`update field_files set deleted_at = null, deleted_by = null, trash_batch = null, trash_root = false where trash_batch = $1`, [input.batch]);
    return { kind: "folder" as const, name, jobId, into: parent?.name ?? "" };
  }
  // A file stack: back to its folder, or to "Restored files" at the job top when that folder is gone
  // (job files always live in a folder).
  const src = files[0];
  const jobId = src.job_id;
  let target = await liveFolder(sql, src.folder_id, jobId);
  if (!target) {
    const found = await sql.query<{ id: number }>(
      `select id from field_folders where job_id = $1 and parent_id is null and name = $2 and deleted_at is null limit 1`,
      [jobId, RESTORED_FOLDER],
    );
    const id = found[0]
      ? Number(found[0].id)
      : Number((await sql.query<{ id: number }>(`insert into field_folders (job_id, name, locked, parent_id) values ($1, $2, false, null) returning id`, [jobId, RESTORED_FOLDER]))[0].id);
    target = (await folder(sql, id))!;
  }
  const name = uniqueName(src.filename, await namesIn(sql, target.id), "move");
  await sql.query(
    `update field_files set deleted_at = null, deleted_by = null, trash_batch = null, trash_root = false, folder_id = $2, filename = $3 where trash_batch = $1`,
    [input.batch, target.id, name],
  );
  return { kind: "file" as const, name, jobId, into: target.name };
}

/** Gone for good. Callers check canPurgeTrash first. */
export async function purgeTrash(sql: Q, input: { batch: string; scope?: ShopScope }) {
  const { folders, files } = await batchOf(sql, input.batch);
  const folderIds = folders.map((f) => Number(f.id));
  // Files trashed earlier on their own inside these folders go with them.
  const stray = folderIds.length
    ? await sql.query<FileRow>(`select id, job_id, folder_id, filename, locked_by, shelf_id from field_files where folder_id = any($1::int[])`, [folderIds])
    : [];
  const all = [...files, ...stray.map((f) => ({ ...f, id: Number(f.id), job_id: Number(f.job_id) }))];
  await sql.query(`delete from field_files where trash_batch = $1 and deleted_at is not null`, [input.batch]);
  if (folderIds.length) {
    await sql.query(`delete from field_files where folder_id = any($1::int[])`, [folderIds]);
    await sql.query(`delete from field_folders where id = any($1::int[])`, [folderIds]);
  }
  await releaseShelf(sql, all.map((f) => f.shelf_id), all.map((f) => f.job_id), null, input.scope);
  const root = folders.find((f) => f.trash_root) ?? files[0];
  return { name: "name" in root ? root.name : root.filename, jobId: Number(root.job_id) };
}

/** Auto-purge: trash older than `days`. With a shop scope, only that shop is purged. */
export async function purgeExpired(sql: Q, days: number, now = new Date(), scope?: ShopScope) {
  const scoped = Boolean(scope && !scope.bypass);
  const roots = await sql.query<{ trash_batch: string; deleted_at: string }>(
    scoped
      ? `select trash_batch, max(deleted_at) as deleted_at from (
           select f.trash_batch, f.deleted_at from field_files f
            where f.deleted_at is not null and f.trash_root
              and exists (select 1 from field_jobs j where j.id = f.job_id and (j.user_id = any($1::text[]) or j.shop_id = $2))
           union all
           select d.trash_batch, d.deleted_at from field_folders d
            where d.deleted_at is not null and d.trash_root
              and exists (select 1 from field_jobs j where j.id = d.job_id and (j.user_id = any($1::text[]) or j.shop_id = $2))
         ) t group by trash_batch`
      : `select trash_batch, max(deleted_at) as deleted_at from (
           select trash_batch, deleted_at from field_files where deleted_at is not null and trash_root
           union all select trash_batch, deleted_at from field_folders where deleted_at is not null and trash_root
         ) t group by trash_batch`,
    scoped ? [[...scope!.users], scope!.shopId] : [],
  );
  let n = 0;
  for (const r of roots) {
    if (!isPurgeDue(r.deleted_at, now, days)) continue;
    const label = await trashPurgeLabel(sql, r.trash_batch, scope);
    await purgeTrash(sql, { batch: r.trash_batch });
    await writeRetentionAudit(sql, { batch: r.trash_batch, days, ...label });
    n += 1;
  }
  return n;
}

export async function shopTrashDays(sql: Q, shopId: string, fallback: number): Promise<number> {
  const reg = await sql.query<{ t: string | null }>(`select to_regclass('public.job_trash_policy')::text as t`);
  if (!reg[0]?.t || !shopId) return fallback;
  const rows = await sql.query<{ days: number }>(`select days from job_trash_policy where shop_id = $1`, [shopId]);
  const days = Number(rows[0]?.days);
  return Number.isInteger(days) && days >= 1 && days <= 3650 ? days : fallback;
}

async function trashPurgeLabel(sql: Q, batch: string, scope?: ShopScope): Promise<{ shopId: string; name: string; jobLabel: string }> {
  const shopId = scope && !scope.bypass ? scope.shopId : "";
  try {
    const rows = await sql.query<{ name: string; job_id: number }>(
      `select filename as name, job_id from field_files where trash_batch = $1 and trash_root
       union all
       select name, job_id from field_folders where trash_batch = $1 and trash_root
       limit 1`,
      [batch],
    );
    const name = rows[0]?.name ?? "";
    const jobId = rows[0] ? Number(rows[0].job_id) : 0;
    if (!jobId) return { shopId, name, jobLabel: "" };
    const docs = await sql.query<{ doc: Record<string, unknown> | null }>(
      `select to_jsonb(j) as doc from field_jobs j where j.id = $1`,
      [jobId],
    );
    const doc = docs[0]?.doc ?? {};
    const fromJob = typeof doc.shop_id === "string" ? doc.shop_id : "";
    const jobLabel = typeof doc.number === "string" ? doc.number : "";
    return { shopId: shopId || fromJob, name, jobLabel };
  } catch {
    return { shopId, name: "", jobLabel: "" };
  }
}

async function writeRetentionAudit(
  sql: Q,
  row: { batch: string; days: number; shopId: string; name: string; jobLabel: string },
) {
  try {
    const reg = await sql.query<{ t: string | null }>(`select to_regclass('public.job_trash_purge_audit')::text as t`);
    if (!reg[0]?.t) return;
    await sql.query(
      `insert into job_trash_purge_audit (shop_id, batch, name, job_label, days) values ($1, $2, $3, $4, $5)`,
      [row.shopId, row.batch, row.name, row.jobLabel, row.days],
    );
  } catch (err) {
    console.error("[trash-retention]", err instanceof Error ? err.message : err);
  }
}
