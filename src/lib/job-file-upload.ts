/**
 * The field_files row a user upload writes. The bytes stay on the files host.
 * body is empty, data is null, and shelf_id points at the shop_files row
 * whose host_id and sha256 were verified on the way in.
 */
export const UPLOADED_JOB_FILE_INSERT = `insert into field_files (job_id, folder_id, filename, body, size, content_type, data, created_by, shelf_id)
  values ($1, $2, $3, '', $4, $5, null, $6, $7)`;

export type UploadedJobFile = {
  jobId: number;
  folderId: number;
  filename: string;
  size: number;
  contentType: string;
  userId: string;
  shelfId: number;
};

export async function insertUploadedJobFile(
  q: (text: string, params?: unknown[]) => Promise<unknown>,
  file: UploadedJobFile,
): Promise<void> {
  await q(UPLOADED_JOB_FILE_INSERT, [
    file.jobId,
    file.folderId,
    file.filename,
    file.size,
    file.contentType || "application/octet-stream",
    file.userId,
    file.shelfId,
  ]);
}
