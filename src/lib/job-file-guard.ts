/**
 * Shop ownership for job files. One check for every read, list, download,
 * rename, move, copy, paste, trash, restore, delete, mkdir and upload.
 *
 * A missing id and another shop's id throw the same not-found string, so the
 * answer does not confirm that the row exists. Role rules stay with the caller.
 * Only the platform-developer scope (bypass) may see another shop, the same
 * rule as the rest of the Jobs screen.
 */
import type { Query } from "./accounting-core.ts";
import { fieldJobOnShop, type ShopScope } from "./job-guard-core.ts";

export const JOB_FILE_NOT_FOUND = "File not found";
export const JOB_FOLDER_NOT_FOUND = "Folder not found";
export const JOB_FILE_JOB_NOT_FOUND = "Job not found";
export const JOB_TRASH_NOT_FOUND = "That item is not in the trash any more. Refresh and try again.";

export type JobFileTarget = {
  /** A job the caller named. Missing and another shop are the same answer. */
  jobId?: number;
  fileIds?: number[];
  folderIds?: number[];
  /**
   * Every file and folder must sit on this job. The job itself must be on
   * the caller's shop. Used for upload and mkdir, where the client sends
   * both ids.
   */
  belongsToJob?: number;
  /** Trash batch. Rows are already deleted. */
  batch?: string;
  /**
   * Count trashed rows as present. Read uses this so a file in the caller's
   * own trash can still say so; another shop stays not-found.
   */
  includeDeleted?: boolean;
};

/** Override the not-found text so it matches what that action already says for a missing id. */
export type JobFileNotFound = {
  job?: string;
  file?: string;
  folder?: string;
  batch?: string;
};

type JobRow = { id: number; user_id: string | null; shop_id: string | null };

function uniq(ids: number[] | undefined): number[] {
  return [...new Set((ids ?? []).map((id) => Number(id)))];
}

async function onShopMap(q: Query, scope: ShopScope, jobIds: number[]): Promise<Map<number, boolean>> {
  const ids = uniq(jobIds);
  const map = new Map<number, boolean>();
  if (!ids.length) return map;
  const rows = await q<JobRow>(`select id, user_id, shop_id from field_jobs where id = any($1::int[])`, [ids]);
  const found = new Map(rows.map((r) => [Number(r.id), r]));
  for (const id of ids) {
    const row = found.get(id);
    map.set(id, Boolean(row) && fieldJobOnShop({ userId: row?.user_id, shopId: row?.shop_id }, scope));
  }
  return map;
}

/**
 * Refuse unless every named job is on the caller's shop and every file or
 * folder belongs to a job on that shop (and to `belongsToJob` when set).
 * Selects only ids. Never reads names or bytes.
 */
export async function guardJobFileAccess(
  q: Query,
  scope: ShopScope,
  target: JobFileTarget,
  notFound?: JobFileNotFound,
): Promise<void> {
  const jobMsg = notFound?.job ?? JOB_FILE_JOB_NOT_FOUND;
  const fileMsg = notFound?.file ?? JOB_FILE_NOT_FOUND;
  const folderMsg = notFound?.folder ?? JOB_FOLDER_NOT_FOUND;
  const batchMsg = notFound?.batch ?? JOB_TRASH_NOT_FOUND;
  const liveOnly = !target.includeDeleted;

  const namedJobs = uniq([
    ...(target.jobId != null ? [target.jobId] : []),
    ...(target.belongsToJob != null ? [target.belongsToJob] : []),
  ]);
  if (namedJobs.length) {
    const jobs = await onShopMap(q, scope, namedJobs);
    for (const id of namedJobs) {
      if (!jobs.get(id)) throw new Error(jobMsg);
    }
  }

  const fileIds = uniq(target.fileIds);
  if (fileIds.length) {
    const rows = await q<{ id: number; job_id: number }>(
      `select id, job_id from field_files where id = any($1::int[]) and ($2::boolean or deleted_at is null)`,
      [fileIds, !liveOnly],
    );
    if (rows.length !== fileIds.length) throw new Error(fileMsg);
    const jobs = await onShopMap(q, scope, rows.map((r) => Number(r.job_id)));
    for (const row of rows) {
      const jobId = Number(row.job_id);
      if (target.belongsToJob != null && jobId !== target.belongsToJob) throw new Error(fileMsg);
      if (!jobs.get(jobId)) throw new Error(fileMsg);
    }
  }

  const folderIds = uniq(target.folderIds);
  if (folderIds.length) {
    const rows = await q<{ id: number; job_id: number }>(
      `select id, job_id from field_folders where id = any($1::int[]) and ($2::boolean or deleted_at is null)`,
      [folderIds, !liveOnly],
    );
    if (rows.length !== folderIds.length) throw new Error(folderMsg);
    const jobs = await onShopMap(q, scope, rows.map((r) => Number(r.job_id)));
    for (const row of rows) {
      const jobId = Number(row.job_id);
      if (target.belongsToJob != null && jobId !== target.belongsToJob) throw new Error(folderMsg);
      if (!jobs.get(jobId)) throw new Error(folderMsg);
    }
  }

  if (target.batch != null) {
    const files = await q<{ job_id: number }>(
      `select distinct job_id from field_files where trash_batch = $1 and deleted_at is not null`,
      [target.batch],
    );
    const folders = await q<{ job_id: number }>(
      `select distinct job_id from field_folders where trash_batch = $1 and deleted_at is not null`,
      [target.batch],
    );
    const jobIds = uniq([...files, ...folders].map((r) => Number(r.job_id)));
    if (!jobIds.length) throw new Error(batchMsg);
    const jobs = await onShopMap(q, scope, jobIds);
    for (const id of jobIds) {
      if (!jobs.get(id)) throw new Error(batchMsg);
    }
  }
}
