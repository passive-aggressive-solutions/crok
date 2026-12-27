import { officeOrigin, type OfficeKind } from "@/lib/office";
import { dropOfficeTicket, officeTicket } from "@/lib/office-docs";

/**
 * My Files (S-420): each user's private cubby on office.crok.us.com (the office container,
 * ZFS knox/cubby, encrypted at rest). The browser talks to the signer directly
 * with the same 5-minute ticket the office apps use; uploads go in 8 MB chunks
 * straight to the signer.
 */
export type CubbyKind = OfficeKind | "file";

export type CubbyFile = {
  id: string;
  kind: CubbyKind;
  name: string;
  ext: string;
  folder: string;
  mime: string;
  version: number;
  size: number;
  createdAt?: string;
  updatedAt?: string;
  deletedAt?: string;
  purgeAt?: string;
};

export type CubbyUsage = {
  used: number;
  quota: number;
  filesBytes: number;
  trashBytes: number;
  uploadBytes: number;
  files: number;
  maxFile: number;
  chunkSize: number;
};

export type CubbyUpload = {
  id: string;
  name: string;
  ext: string;
  folder: string;
  size: number;
  received: number;
  chunkSize: number;
  createdAt?: string;
  updatedAt?: string;
};

export const CUBBY_MAX_FILE = 2 * 1024 * 1024 * 1024;

export class CubbyError extends Error {
  status: number;
  body: Record<string, unknown>;
  constructor(message: string, status: number, body: Record<string, unknown>) {
    super(message);
    this.status = status;
    this.body = body;
  }
}

async function cubbyFetch(
  path: string,
  init?: RequestInit & { query?: Record<string, string> },
): Promise<Response> {
  const origin = officeOrigin();
  const go = async (fresh: boolean) => {
    const qs = new URLSearchParams({ ...(init?.query ?? {}), ticket: await officeTicket(fresh) });
    const { query: _q, ...rest } = init ?? {};
    return fetch(`${origin}/crok/cubby/${path}?${qs.toString()}`, { credentials: "omit", ...rest });
  };
  const res = await go(false);
  if (res.status !== 401) return res;
  dropOfficeTicket();
  return go(true);
}

async function read<T>(res: Response): Promise<T> {
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    const msg = typeof body.error === "string" ? body.error : `My Files ${res.status}`;
    throw new CubbyError(msg, res.status, body);
  }
  return body as T;
}

function postJson(path: string, body: unknown = {}) {
  return cubbyFetch(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

export async function cubbyIndex(): Promise<{
  files: CubbyFile[];
  folders: string[];
  usage: CubbyUsage;
}> {
  return read(await cubbyFetch("index"));
}
/** Creates the cubby if this user has none yet (fired once per browser session after sign-in). */
export async function ensureCubby(): Promise<{ created: boolean; usage: CubbyUsage }> {
  return read(await postJson("ensure"));
}
export async function cubbySearch(q: string): Promise<{ files: CubbyFile[]; folders: string[] }> {
  return read(await cubbyFetch("search", { query: { q } }));
}
export async function cubbyTrash(): Promise<{ files: CubbyFile[]; days: number }> {
  return read(await cubbyFetch("trash"));
}
export async function createFolder(path: string): Promise<{ folder: string }> {
  return read(await postJson("folders/create", { path }));
}
export async function renameFolder(
  from: string,
  to: string,
): Promise<{ folder: string; moved: number }> {
  return read(await postJson("folders/rename", { from, to }));
}
export async function deleteFolder(path: string): Promise<{ trashed: number }> {
  return read(await postJson("folders/delete", { path }));
}
export async function renameFile(id: string, name: string): Promise<{ file: CubbyFile }> {
  return read(await postJson(`files/${id}/rename`, { name }));
}
export async function moveFile(id: string, folder: string): Promise<{ file: CubbyFile }> {
  return read(await postJson(`files/${id}/move`, { folder }));
}
/** A new file in `folder` with the same bytes. The office host checks the quota. */
export async function copyFile(id: string, folder: string): Promise<{ file: CubbyFile }> {
  return read(await postJson(`files/${id}/copy`, { folder }));
}
export async function deleteFile(id: string): Promise<void> {
  await read(await postJson(`files/${id}/delete`));
}
export async function restoreFile(id: string): Promise<{ file: CubbyFile }> {
  return read(await postJson(`trash/${id}/restore`));
}
/** Short-lived signed link (15 min). inline only for types a browser can show safely. */
export async function fileLink(
  id: string,
  mode: "inline" | "download",
): Promise<{ url: string; expiresAt: number; inline: boolean }> {
  return read(await cubbyFetch(`files/${id}/link`, { query: { mode } }));
}
export async function listUploads(): Promise<CubbyUpload[]> {
  return (await read<{ uploads: CubbyUpload[] }>(await cubbyFetch("uploads"))).uploads ?? [];
}
export async function startUpload(
  name: string,
  folder: string,
  size: number,
): Promise<CubbyUpload> {
  return (await read<{ upload: CubbyUpload }>(await postJson("uploads", { name, folder, size })))
    .upload;
}
/** null when the server no longer has this upload (finished, cancelled or expired). */
export async function uploadStatus(id: string): Promise<CubbyUpload | null> {
  const res = await cubbyFetch(`uploads/${id}`);
  if (res.status === 404) return null;
  return (await read<{ upload: CubbyUpload }>(res)).upload;
}
export async function putChunk(
  id: string,
  offset: number,
  chunk: Blob,
  sha256: string,
): Promise<CubbyUpload> {
  const res = await cubbyFetch(`uploads/${id}`, {
    method: "PUT",
    query: { offset: String(offset) },
    headers: { "x-chunk-sha256": sha256, "content-type": "application/octet-stream" },
    body: chunk,
  });
  return (await read<{ upload: CubbyUpload }>(res)).upload;
}
export async function completeUpload(id: string): Promise<CubbyFile> {
  return (await read<{ file: CubbyFile }>(await postJson(`uploads/${id}/complete`))).file;
}
export async function cancelUpload(id: string): Promise<void> {
  await read(await postJson(`uploads/${id}/cancel`));
}

export async function sha256Hex(data: ArrayBuffer): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, "0")).join("");
}

export function displayName(f: { name: string; ext: string }) {
  return f.ext ? `${f.name}.${f.ext}` : f.name;
}

export function officeKindOf(f: CubbyFile): OfficeKind | null {
  return f.kind === "file" ? null : f.kind;
}

export type PreviewKind = "image" | "video" | "audio" | "pdf" | "text" | null;
export function previewKind(f: { ext: string }): PreviewKind {
  const e = f.ext.toLowerCase();
  if (["png", "jpg", "jpeg", "gif", "webp", "bmp"].includes(e)) return "image";
  if (["mp4", "m4v", "webm", "mov"].includes(e)) return "video";
  if (["mp3", "wav", "m4a", "ogg", "flac"].includes(e)) return "audio";
  if (e === "pdf") return "pdf";
  if (e === "txt") return "text";
  return null;
}

export function formatBytes(n: number) {
  if (!Number.isFinite(n) || n <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let i = 0;
  let v = n;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  const n1 = v >= 100 || i === 0 ? String(Math.round(v)) : v.toFixed(1).replace(/\.0$/, "");
  return `${n1} ${units[i]}`;
}

/** Remembers which server upload a local file belongs to, so a retry or reload resumes it. */
export function resumeKey(userId: string, file: File, folder: string) {
  return `crok-cubby-upload:v1:${userId}:${folder}:${file.name}:${file.size}:${file.lastModified}`;
}
