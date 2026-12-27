/**
 * Where logo image bytes live: Postgres (bytea) only. Shared by accreditation logos and
 * letterhead (print) logos.
 *
 * This module never creates a folder or writes a file. Rows saved before bytes moved into
 * Postgres may only have a storage_key; those are still read from the data directory
 * (CROK_DATA_DIR, or data/ under the working directory) if the file is there.
 *
 * No "@/" imports, so tests can load it directly under a read-only cwd.
 */
import { legacyDataDir } from "./attach-dir.ts";
import { byteaToBuffer } from "./accreditation-core.ts";

export type QuerySql = { query: <T = Record<string, unknown>>(text: string, params?: unknown[]) => Promise<T[]> };

export type LegacyFolder = "accreditation" | "logos";

/** Read an old on-disk copy, read-only. Null on a bad key or if the file is missing. */
export async function readLegacyLogo(folder: LegacyFolder, key: string | null | undefined): Promise<Buffer | null> {
  if (!key) return null;
  if (!/^[a-z0-9._-]+$/i.test(key) || key.includes("..")) return null;
  try {
    const { readFile } = await import("node:fs/promises");
    const { join } = await import("node:path");
    return await readFile(join(legacyDataDir(), folder, key));
  } catch {
    return null;
  }
}

/** Bytes for a stored logo row: Postgres first, then the legacy read-only disk copy. */
export async function logoBytes(
  folder: LegacyFolder,
  row: { data?: unknown; storage_key?: string | null },
): Promise<Buffer | null> {
  const buf = byteaToBuffer(row.data) ?? (await readLegacyLogo(folder, row.storage_key));
  return buf && buf.length ? buf : null;
}

/** A version string for image URLs; no file is written. */
export function newLogoKey(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export async function insertAccredLogo(
  sql: QuerySql,
  v: { shopId: string; name: string; contentType: string; sortOrder: number; createdBy: string; buf: Buffer },
): Promise<void> {
  await sql.query(
    `insert into accreditation_logos (shop_id, name, content_type, storage_key, byte_size, sort_order, is_default, created_by, data)
     values ($1, $2, $3, $4, $5, $6, false, $7, $8)`,
    [v.shopId, v.name, v.contentType, newLogoKey(), v.buf.length, v.sortOrder, v.createdBy, v.buf],
  );
}

export async function insertLetterheadLogo(
  sql: QuerySql,
  v: { userId: string; name: string; contentType: string; buf: Buffer },
): Promise<void> {
  await sql.query(
    `insert into print_logos (user_id, name, content_type, storage_key, is_default, data)
     values ($1, $2, $3, $4, false, $5)`,
    [v.userId, v.name, v.contentType, newLogoKey(), v.buf],
  );
}
