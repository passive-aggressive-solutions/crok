import { completeUpload, putChunk, sha256Hex, startUpload, type CubbyFile } from "@/lib/cubby";
import { JOB_COPY_FOLDER } from "@/lib/crok-file-picker-core";
import { readFieldFile } from "@/lib/field-jobs";

/** A job file opened in an office editor: saves go back to this file on the job. */
export type JobLink = {
  fileId: number;
  jobId: number;
  number: string;
  folder: string;
  folderId: number;
  filename: string;
  /** Job view only: the editor opens it, but cannot save back to the job. */
  readOnly?: boolean;
};

export function cleanJobLink(value: unknown): JobLink | undefined {
  if (!value || typeof value !== "object") return undefined;
  const v = value as Record<string, unknown>;
  if (!Number.isInteger(v.fileId) || !Number.isInteger(v.jobId) || typeof v.filename !== "string") return undefined;
  return {
    fileId: Number(v.fileId),
    jobId: Number(v.jobId),
    number: String(v.number ?? "").slice(0, 40),
    folder: String(v.folder ?? "").slice(0, 200),
    folderId: Number.isInteger(v.folderId) ? Number(v.folderId) : 0,
    filename: v.filename.slice(0, 240),
    readOnly: v.readOnly === true ? true : undefined,
  };
}

function fromBase64(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/**
 * Copy a job file into this person's My Files (Office/Job copies) so the office
 * editor can open it. The job desk's own read checks the Job grant and the shop;
 * the office host virus-scans the upload before it keeps it. The tab then saves
 * back onto the job file, and the copy is removed when the tab closes.
 */
export async function copyJobFileForEditing(fileId: number): Promise<CubbyFile> {
  const read = await readFieldFile({ data: { fileId } });
  const bytes = fromBase64(read.base64);
  const up = await startUpload(read.filename, JOB_COPY_FOLDER, bytes.length);
  const chunk = up.chunkSize > 0 ? up.chunkSize : 8 * 1024 * 1024;
  for (let offset = 0; offset < bytes.length; offset += chunk) {
    const part = bytes.slice(offset, Math.min(bytes.length, offset + chunk));
    await putChunk(up.id, offset, new Blob([part]), await sha256Hex(part.buffer));
  }
  return completeUpload(up.id);
}
