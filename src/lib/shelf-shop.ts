/**
 * Shop ownership for shelf files. List, read, issue, obsolete, link, and the
 * copy that runs when a job opens all go through here.
 *
 * A missing id and another shop's id throw the same not-found string, so the
 * answer does not confirm that the row exists. The role check runs first, so a
 * person who cannot do the action never learns whether the id exists. Only the
 * platform-developer scope (bypass) may see another shop, the same rule as job files.
 */
import type { Query } from "./accounting-core.ts";
import { VIEW_ONLY_MESSAGE } from "./job-explorer-core.ts";
import { fieldJobOnShop, type ShopScope } from "./job-guard-core.ts";

export const SHELF_NOT_FOUND = "File not found";
export const SHELF_JOB_NOT_FOUND = "Job not found";
export const SHELF_VIEW_DENIED = "Your role cannot see job files.";
export const SHELF_NEEDS_SHOP = "This file needs a shop.";

/** Shop id stored on every shelf insert. A blank explicit id uses the resolved shop. */
export function shelfShopId(explicit: string | null | undefined, resolved: string | null | undefined): string {
  const shop = (explicit ?? "").trim() || (resolved ?? "").trim();
  if (!shop) throw new Error(SHELF_NEEDS_SHOP);
  return shop;
}

const CONTROLLED = new Set(["Drawing", "Procedure", "Contract", "Safety", "External"]);

export function isControlled(docClass: string): boolean {
  return CONTROLLED.has(docClass);
}

export type ShelfRights = { canView: boolean; canEdit: boolean };

export function shelfOnShop(shopId: string | null | undefined, scope: ShopScope): boolean {
  if (scope.bypass) return true;
  return shopId != null && shopId !== "" && shopId === scope.shopId;
}

function uniq(ids: number[]): number[] {
  return [...new Set(ids.map((id) => Number(id)))];
}

/** Selects only id and shop_id. Never names or bytes. */
export async function guardShelfFiles(
  q: Query,
  scope: ShopScope,
  ids: number[],
  message = SHELF_NOT_FOUND,
): Promise<void> {
  const want = uniq(ids);
  if (!want.length) return;
  const rows = await q<{ id: number; shop_id: string | null }>(
    `select id, shop_id from shop_files where id = any($1::int[])`,
    [want],
  );
  if (rows.length !== want.length) throw new Error(message);
  for (const row of rows) {
    if (!shelfOnShop(row.shop_id, scope)) throw new Error(message);
  }
}

export type ShelfListRow = {
  id: number;
  filename: string;
  content_type: string;
  size: number;
  doc_class: string;
  rev: number;
  status: string;
  pocket_id: number | null;
  project_id: number | null;
  field_job_id: number | null;
  created_by: string;
  created_at: string;
  locked_by: string | null;
};

export async function listShelfRows(
  q: Query,
  scope: ShopScope,
  rights: Pick<ShelfRights, "canView">,
): Promise<ShelfListRow[]> {
  if (!rights.canView) throw new Error(SHELF_VIEW_DENIED);
  return q<ShelfListRow>(
    `select id, filename, content_type, size, doc_class, rev, status, pocket_id, project_id, field_job_id, created_by, created_at, locked_by
     from shop_files
     where status <> 'obsolete' and ($1::boolean or shop_id = $2)
     order by created_at desc
     limit 400`,
    [Boolean(scope.bypass), scope.shopId],
  );
}

export async function issueShelfFor(
  q: Query,
  scope: ShopScope,
  rights: Pick<ShelfRights, "canEdit">,
  userId: string,
  id: number,
): Promise<{ filename: string; docClass: string; rev: number }> {
  if (!rights.canEdit) throw new Error(VIEW_ONLY_MESSAGE);
  await guardShelfFiles(q, scope, [id]);
  const row = await q<{
    filename: string;
    doc_class: string;
    status: string;
    rev: number;
    supersedes_id: number | null;
  }>(
    `select filename, doc_class, status, rev, supersedes_id
     from shop_files where id = $1 and ($2::boolean or shop_id = $3)`,
    [id, Boolean(scope.bypass), scope.shopId],
  );
  const file = row[0];
  if (!file) throw new Error(SHELF_NOT_FOUND);
  if (!isControlled(file.doc_class)) throw new Error("Records are kept. They are not issued.");
  if (file.status !== "draft") throw new Error("Only a draft can be issued.");
  const updated = await q<{ id: number }>(
    `update shop_files set status = 'issued', issued_by = $2, issued_at = now()
     where id = $1 and status = 'draft' and ($3::boolean or shop_id = $4)
     returning id`,
    [id, userId, Boolean(scope.bypass), scope.shopId],
  );
  if (!updated[0]) throw new Error(SHELF_NOT_FOUND);
  if (file.supersedes_id) {
    await q(
      `update shop_files set status = 'obsolete'
       where id = $1 and status = 'issued' and ($2::boolean or shop_id = $3)`,
      [file.supersedes_id, Boolean(scope.bypass), scope.shopId],
    );
  }
  return { filename: file.filename, docClass: file.doc_class, rev: Number(file.rev) };
}

export async function obsoleteShelfFor(
  q: Query,
  scope: ShopScope,
  rights: Pick<ShelfRights, "canEdit">,
  id: number,
): Promise<{ filename: string; docClass: string; rev: number }> {
  if (!rights.canEdit) throw new Error(VIEW_ONLY_MESSAGE);
  await guardShelfFiles(q, scope, [id]);
  const row = await q<{ filename: string; status: string; rev: number; doc_class: string }>(
    `select filename, status, rev, doc_class from shop_files where id = $1 and ($2::boolean or shop_id = $3)`,
    [id, Boolean(scope.bypass), scope.shopId],
  );
  if (!row[0]) throw new Error(SHELF_NOT_FOUND);
  if (row[0].status !== "issued") throw new Error("Only an issued file can be marked obsolete.");
  const updated = await q<{ id: number }>(
    `update shop_files set status = 'obsolete'
     where id = $1 and status = 'issued' and ($2::boolean or shop_id = $3)
     returning id`,
    [id, Boolean(scope.bypass), scope.shopId],
  );
  if (!updated[0]) throw new Error(SHELF_NOT_FOUND);
  return { filename: row[0].filename, docClass: row[0].doc_class, rev: Number(row[0].rev) };
}

export async function linkShelfFor(
  q: Query,
  scope: ShopScope,
  rights: Pick<ShelfRights, "canEdit">,
  id: number,
  fieldJobId: number,
): Promise<{ filename: string; number: string }> {
  if (!rights.canEdit) throw new Error(VIEW_ONLY_MESSAGE);
  const jobs = await q<{ user_id: string | null; shop_id: string | null; number: string }>(
    `select user_id, shop_id, number from field_jobs where id = $1`,
    [fieldJobId],
  );
  const job = jobs[0];
  if (!job || !fieldJobOnShop({ userId: job.user_id, shopId: job.shop_id }, scope)) {
    throw new Error(SHELF_JOB_NOT_FOUND);
  }
  await guardShelfFiles(q, scope, [id]);
  const file = await q<{ filename: string; status: string }>(
    `select filename, status from shop_files where id = $1 and ($2::boolean or shop_id = $3)`,
    [id, Boolean(scope.bypass), scope.shopId],
  );
  if (!file[0]) throw new Error(SHELF_NOT_FOUND);
  if (file[0].status === "obsolete") throw new Error("An obsolete file is not linked forward.");
  const updated = await q<{ id: number }>(
    `update shop_files set field_job_id = $2
     where id = $1 and ($3::boolean or shop_id = $4)
     returning id`,
    [id, fieldJobId, Boolean(scope.bypass), scope.shopId],
  );
  if (!updated[0]) throw new Error(SHELF_NOT_FOUND);
  return { filename: file[0].filename, number: job.number };
}

export async function readShelfFor(
  q: Query,
  scope: ShopScope,
  rights: Pick<ShelfRights, "canView">,
  id: number,
): Promise<{ filename: string; contentType: string; bytes: Buffer }> {
  if (!rights.canView) throw new Error(SHELF_VIEW_DENIED);
  await guardShelfFiles(q, scope, [id]);
  const rows = await q<{ filename: string; content_type: string; data: Uint8Array | Buffer | null }>(
    `select filename, content_type, data from shop_files where id = $1 and ($2::boolean or shop_id = $3)`,
    [id, Boolean(scope.bypass), scope.shopId],
  );
  const row = rows[0];
  if (!row?.data) throw new Error(SHELF_NOT_FOUND);
  return {
    filename: row.filename,
    contentType: row.content_type,
    bytes: Buffer.from(row.data),
  };
}

function safeName(value: string) {
  return value.replace(/[/\\]/g, "").replace(/\0/g, "").trim().slice(0, 240);
}

/**
 * Job open copies shelf rows whose field_job_id is this job into Correspondence.
 * A row from another shop is left out, even when its field_job_id was pointed here.
 */
export async function copyLooseShelfFiles(
  q: Query,
  scope: ShopScope,
  userId: string,
  jobId: number,
): Promise<number> {
  const loose = await q<{
    id: number;
    filename: string;
    size: number;
    content_type: string;
    created_by: string;
  }>(
    `select s.id, s.filename, s.size, s.content_type, s.created_by
     from shop_files s
     where s.field_job_id = $1
       and ($2::boolean or s.shop_id = $3)
       and not exists (select 1 from field_files f where f.shelf_id = s.id and f.job_id = $1)`,
    [jobId, Boolean(scope.bypass), scope.shopId],
  );
  if (!loose.length) return 0;
  const folder = "Correspondence";
  const existing = await q<{ id: number }>(
    `select id from field_folders where job_id = $1 and name = $2 and parent_id is null and deleted_at is null limit 1`,
    [jobId, folder],
  );
  let folderId = existing[0] ? Number(existing[0].id) : 0;
  if (!folderId) {
    const made = await q<{ id: number }>(
      `insert into field_folders (job_id, name, locked, parent_id) values ($1, $2, true, null) returning id`,
      [jobId, folder],
    );
    folderId = Number(made[0]?.id || 0);
  }
  for (const row of loose) {
    const filename = safeName(row.filename) || "file";
    await q(
      `insert into field_files (job_id, folder_id, filename, body, size, content_type, data, created_by, shelf_id)
       values ($1, $2, $3, '', $4, $5, null, $6, $7)`,
      [
        jobId,
        folderId,
        filename,
        Number(row.size) || 0,
        row.content_type || "application/octet-stream",
        row.created_by || userId,
        row.id,
      ],
    );
  }
  return loose.length;
}

/** Attach a shelf row to a job. Another shop's id is not found, and the row is not renamed. */
export async function claimShelfOnJob(
  q: Query,
  scope: ShopScope,
  shelfId: number,
  filename: string,
  jobId: number,
): Promise<void> {
  await guardShelfFiles(q, scope, [shelfId]);
  const updated = await q<{ id: number }>(
    `update shop_files set filename = $2, field_job_id = $3
     where id = $1 and ($4::boolean or shop_id = $5)
     returning id`,
    [shelfId, filename, jobId, Boolean(scope.bypass), scope.shopId],
  );
  if (!updated[0]) throw new Error(SHELF_NOT_FOUND);
}
