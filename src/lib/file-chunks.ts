/**
 * Piecewise upload for a receipt or a shelf file.
 * Same shape as the bid packet chunks (start, put, finish): each piece is
 * 1.2 MB so one piece stays a normal request. The server
 * stitches the pieces and stores the file.
 */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { authMiddleware } from "@/lib/auth/middleware";
import { requireModuleEdit } from "@/lib/module-access";
import { getSql } from "@/lib/db";
import { UPLOAD_CHUNK_BYTES } from "@/lib/file-b64";
import { FILE_MAX_BYTES, SHELF_FILE_MAX_BYTES, limitsForEnv } from "@/lib/upload-limit";

/** Receipts stay at 8 pieces. A 100 MB shelf file needs more. */
const EXPENSE_MAX_CHUNKS = 8;
const SHELF_MAX_CHUNKS = Math.ceil(SHELF_FILE_MAX_BYTES / UPLOAD_CHUNK_BYTES);

let tablesReady = false;

async function ensureChunkTables() {
  if (tablesReady) return;
  const sql = await getSql();
  tablesReady = true;
}

function asBuffer(data: unknown): Buffer | null {
  if (!data) return null;
  if (Buffer.isBuffer(data)) return data;
  if (data instanceof Uint8Array) return Buffer.from(data);
  if (typeof data === "string") {
    if (data.startsWith("\\x")) return Buffer.from(data.slice(2), "hex");
    try {
      return Buffer.from(data, "base64");
    } catch {
      return null;
    }
  }
  if (typeof data === "object" && data && Array.isArray((data as { data?: unknown }).data)) {
    return Buffer.from((data as { data: number[] }).data);
  }
  return null;
}

export type AssembledUpload = {
  id: string;
  kind: "expense" | "shelf";
  ref: string;
  filename: string;
  contentType: string;
  buf: Buffer;
};

export const getUploadLimits = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async () => {
    return limitsForEnv();
  });

export const startFileUpload = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        kind: z.enum(["expense", "shelf"]),
        ref: z.string().trim().min(1).max(80),
        filename: z.string().min(1).max(180),
        contentType: z.string().max(120).optional(),
        totalChunks: z.number().int().min(1).max(SHELF_MAX_CHUNKS),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    if (data.kind === "expense") await requireModuleEdit(context.userId, "expense", "Expense");
    await ensureChunkTables();
    const sql = await getSql();
    await sql.query(
      `delete from file_upload_chunks where upload_id in (
         select id from file_upload_sessions where created_at < now() - interval '1 day'
       )`,
    );
    await sql.query(`delete from file_upload_sessions where created_at < now() - interval '1 day'`);
    const chunkCap = data.kind === "shelf" ? SHELF_MAX_CHUNKS : EXPENSE_MAX_CHUNKS;
    if (data.totalChunks > chunkCap) {
      throw new Error(data.kind === "shelf" ? "File is over 100 MB" : "File is over 8 MB");
    }
    const id = `up-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    await sql.query(
      `insert into file_upload_sessions (id, user_id, kind, ref, filename, content_type, total_chunks)
       values ($1, $2, $3, $4, $5, $6, $7)`,
      [
        id,
        context.userId,
        data.kind,
        data.ref.trim(),
        data.filename.replace(/[/\\]/g, "").slice(0, 180) || "file",
        data.contentType || "application/octet-stream",
        data.totalChunks,
      ],
    );
    return { id };
  });

export const putFileChunk = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        id: z.string().min(1).max(80),
        seq: z.number().int().min(0).max(SHELF_MAX_CHUNKS - 1),
        base64: z.string().min(1),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    await ensureChunkTables();
    const sql = await getSql();
    const own = await sql.query<{ id: string; kind: string }>(
      `select id, kind from file_upload_sessions where id = $1 and user_id = $2`,
      [data.id, context.userId],
    );
    if (!own[0]) throw new Error("Upload not found");
    if (own[0].kind === "expense") await requireModuleEdit(context.userId, "expense", "Expense");
    const buf = Buffer.from(data.base64, "base64");
    if (buf.length === 0 || buf.length > UPLOAD_CHUNK_BYTES + 64) throw new Error("Chunk is the wrong size");
    await sql.query(
      `insert into file_upload_chunks (upload_id, seq, data) values ($1, $2, $3)
       on conflict (upload_id, seq) do update set data = excluded.data`,
      [data.id, data.seq, buf],
    );
    return { ok: true as const };
  });

/** Read every piece. The caller stores the file, then discardUpload. */
export async function readOwnedUpload(userId: string, id: string): Promise<AssembledUpload> {
  await ensureChunkTables();
  const sql = await getSql();
  const rows = await sql.query<{
    kind: string;
    ref: string;
    filename: string;
    content_type: string;
    total_chunks: number;
  }>(
    `select kind, ref, filename, content_type, total_chunks
       from file_upload_sessions where id = $1 and user_id = $2`,
    [id, userId],
  );
  const upload = rows[0];
  if (!upload) throw new Error("Upload not found");
  const chunks = await sql.query<{ seq: number; data: unknown }>(
    `select seq, data from file_upload_chunks where upload_id = $1 order by seq`,
    [id],
  );
  if (chunks.length !== Number(upload.total_chunks)) {
    throw new Error(`Got ${chunks.length} of ${upload.total_chunks} pieces for ${upload.filename}`);
  }
  const parts = chunks.map((chunk) => {
    const buf = asBuffer(chunk.data);
    if (!buf) throw new Error(`Missing a piece of ${upload.filename}`);
    return buf;
  });
  const buf = Buffer.concat(parts);
  if (buf.length === 0) throw new Error("That file is empty");
  const kind = upload.kind === "shelf" ? "shelf" : "expense";
  const cap = kind === "shelf" ? SHELF_FILE_MAX_BYTES : FILE_MAX_BYTES;
  if (buf.length > cap) throw new Error(kind === "shelf" ? "File is over 100 MB" : "File is over 8 MB");
  return {
    id,
    kind,
    ref: upload.ref,
    filename: upload.filename,
    contentType: upload.content_type,
    buf,
  };
}

export async function discardUpload(userId: string, id: string): Promise<void> {
  const sql = await getSql();
  await sql.query(`delete from file_upload_chunks where upload_id = $1`, [id]);
  await sql.query(`delete from file_upload_sessions where id = $1 and user_id = $2`, [id, userId]);
}
