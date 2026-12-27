import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { shopAccessFor } from "@/lib/access";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql } from "@/lib/db";
import { attachShelfFileToJob, ensureFieldJobs, replaceJobFileFromShelf } from "@/lib/field-jobs";
import { VIEW_ONLY_MESSAGE, canEditJobFiles } from "@/lib/job-explorer-core";
import { guardCallerJobFiles } from "@/lib/job-guard";
import { officeOrigin } from "@/lib/office";
import { storeShopFile } from "@/lib/shelf";

const MAX_BYTES = 100 * 1024 * 1024;

/** OnlyOffice downloadAs URLs are for the integrator, not the browser. */
function officeDownloadUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error("Download link is not a URL");
  }
  let allowed: string;
  try {
    allowed = new URL(officeOrigin()).host;
  } catch {
    throw new Error("Office host is not set");
  }
  if (url.protocol !== "https:") throw new Error("Download link must be https");
  if (url.host !== allowed) throw new Error("Download link is not from the office host");
  if (!url.pathname.startsWith("/cache/files/")) throw new Error("Download link is not an office file");
  if (url.username || url.password) throw new Error("Download link is not an office file");
  return url;
}

export const storeOfficeToJob = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .inputValidator(
    z.object({
      filename: z.string().min(1).max(180),
      contentType: z.string().max(120).optional(),
      sourceUrl: z.string().min(1).max(2000),
      fieldJobId: z.number().int().positive(),
      /** The job folder picked in the file picker. Unset: Correspondence. */
      folderId: z.number().int().positive().optional(),
    }),
  )
  .handler(async ({ context, data }) => {
    if (!canEditJobFiles(await shopAccessFor(context.userId))) throw new Error(VIEW_ONLY_MESSAGE);
    const sql = await getSql();
    await ensureFieldJobs(sql);
    await guardCallerJobFiles(context.userId, sql, { jobId: data.fieldJobId }, { job: "Job not found" });
    const { bytes, contentType } = await fetchOfficeExport(data.sourceUrl, data.contentType);
    const id = await storeShopFile({
      userId: context.userId,
      filename: data.filename,
      contentType,
      bytes,
      docClass: "Record",
      fieldJobId: data.fieldJobId,
      maxBytes: MAX_BYTES,
      home: "office",
    });
    const placed = await attachShelfFileToJob({
      userId: context.userId,
      jobId: data.fieldJobId,
      shelfId: id,
      filename: data.filename,
      size: bytes.length,
      contentType,
      folderId: data.folderId,
    });
    return {
      ok: true as const,
      id,
      fileId: placed.fileId,
      filename: placed.filename,
      folder: placed.folder,
      number: placed.number,
    };
  });

/** The editor's export (downloadAs) of the open file, from the office host only. */
async function fetchOfficeExport(sourceUrl: string, given?: string): Promise<{ bytes: Buffer; contentType: string }> {
  const url = officeDownloadUrl(sourceUrl);
  const res = await fetch(url, {
    redirect: "error",
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw new Error(`office download ${res.status}`);
  const bytes = Buffer.from(await res.arrayBuffer());
  if (bytes.length > MAX_BYTES) throw new Error("That file is over the 100 MB job file limit.");
  const contentType = given || res.headers.get("content-type") || "application/octet-stream";
  return { bytes, contentType };
}

/**
 * Save an office file that was opened from a job back onto that same job file
 * (edit in place). Same checks as Save to job: the Job edit grant, the shop
 * guard, and the virus scan (storeShopFile -> putModuleFile scans every byte
 * before it is kept). A file someone else has checked out is refused.
 */
export const saveOfficeToJobFile = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .inputValidator(
    z.object({
      fileId: z.number().int().positive(),
      sourceUrl: z.string().min(1).max(2000),
      contentType: z.string().max(120).optional(),
    }),
  )
  .handler(async ({ context, data }) => {
    if (!canEditJobFiles(await shopAccessFor(context.userId))) throw new Error(VIEW_ONLY_MESSAGE);
    const sql = await getSql();
    await ensureFieldJobs(sql);
    await guardCallerJobFiles(context.userId, sql, { fileIds: [data.fileId] }, { job: "Job not found" });
    const job = await sql.query<{ job_id: number; filename: string }>(
      `select job_id, filename from field_files where id = $1 and deleted_at is null`,
      [data.fileId],
    );
    if (!job[0]) throw new Error("That job file is gone. Save as to put it back on the job.");
    const { bytes, contentType } = await fetchOfficeExport(data.sourceUrl, data.contentType);
    const shelfId = await storeShopFile({
      userId: context.userId,
      filename: job[0].filename,
      contentType,
      bytes,
      docClass: "Record",
      fieldJobId: Number(job[0].job_id),
      maxBytes: MAX_BYTES,
      home: "office",
    });
    const saved = await replaceJobFileFromShelf({
      userId: context.userId,
      fileId: data.fileId,
      shelfId,
      size: bytes.length,
      contentType,
      sha256: (await import("node:crypto")).createHash("sha256").update(bytes).digest("hex"),
    });
    return { ok: true as const, fileId: data.fileId, ...saved };
  });
