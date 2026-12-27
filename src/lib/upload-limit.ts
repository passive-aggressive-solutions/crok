/**
 * How big one shelf, receipt, resume, or mail request may be.
 * The shop server accepts an 8 MB file in one request.
 */

/** One chunk's base64 JSON stays under this so a piece is a normal request. */
export const FUNCTION_BODY_LIMIT = 4_500_000;

/** Receipts, resumes, mail, and one request, on every install. */
export const FILE_MAX_BYTES = 8 * 1024 * 1024;

/** Estimate and proposal files. Larger than one request, so they go in pieces. */
export const SHELF_FILE_MAX_BYTES = 100 * 1024 * 1024;

export type UploadLimits = { requestMax: number; fileMax: number };

/** One-request binary cap. */
export function requestMaxBytes(): number {
  return FILE_MAX_BYTES;
}

export function limitsForEnv(): UploadLimits {
  return { requestMax: FILE_MAX_BYTES, fileMax: FILE_MAX_BYTES };
}

/** Shelf file cap is 100 MB. One request stays at the 8 MB cap. */
export function shelfUploadLimits(): UploadLimits {
  return { requestMax: FILE_MAX_BYTES, fileMax: SHELF_FILE_MAX_BYTES };
}

/** Same cap as `requestMaxBytes`, for resumes, mail, and other one-request uploads. */
export function uploadMaxBytes(): number {
  return FILE_MAX_BYTES;
}

export function uploadMaxLabel(): string {
  return "8 MB";
}

/** Content type for a stored filename. HEIC is not a JPEG. */
export function contentTypeForName(name: string): string {
  const ext = name.split(".").pop()?.toLowerCase() || "";
  if (ext === "pdf") return "application/pdf";
  if (ext === "png") return "image/png";
  if (ext === "webp") return "image/webp";
  if (ext === "gif") return "image/gif";
  if (ext === "txt") return "text/plain";
  if (ext === "heic") return "image/heic";
  if (ext === "heif" || ext === "heics") return "image/heif";
  if (ext === "jpg" || ext === "jpeg") return "image/jpeg";
  return "image/jpeg";
}
