/**
 * Pluggable virus-scan hook for resumes. Off until CLAMAV_URL is set; files then stay
 * "not scanned yet" (scan_status 'pending'), as in phase 2.
 *
 * Contract: POST multipart/form-data with the file in field "file". A CLAMAV_URL that
 * ends in /scan is called as /v2/scan (ajilaag/clamav-rest logs /scan as deprecated).
 * Optional auth: CLAMAV_TOKEN (Bearer). The shared CF_ACCESS pair is never sent.
 * CLAMAV_CA_FILE is a PEM used only for this request. The answer is read by parseScanResponse.
 *
 * Shop installs scan through the authenticated HTTPS gateway (CLAMAV_URL, bearer, pinned CA).
 * CLAMD_SOCKET is a unix socket on this same machine and is never a network address.
 * CLAMD_HOST and CLAMD_PORT are refused. New uploads use requireCleanUpload and reject
 * the file when the scanner is missing or down.
 */
import { remoteScannerEngaged, type ScanResult } from "@/lib/careers-core";
import { clamdEndpoint } from "../../scripts/clamd-instream.mjs";
import { scanGatewayBytes } from "../../scripts/scan-gateway.mjs";
import { getSql } from "@/lib/db";
import { requireSealedStore } from "@/lib/module-volume";
import { unseal } from "@/lib/recruit-file-crypto";

const env = (k: string) => process.env[k]?.trim() || undefined;

export function scannerConfigured(): boolean {
  return clamdEndpoint(process.env) != null || remoteScannerEngaged(env("CLAMAV_URL"), env("CLAMAV_TOKEN"));
}

export async function scanBytes(bytes: Buffer, filename: string): Promise<ScanResult | null> {
  if (!scannerConfigured()) return null;
  const row = await scanGatewayBytes(bytes, filename);
  if (row.result === "clean" || row.result === "infected") return row.result;
  return "error";
}

/** Scan one stored resume and record the result. Returns the new status, or null when no scanner. */
export async function scanStoredFile(fileId: number): Promise<ScanResult | null> {
  if (!scannerConfigured()) return null;
  const sql = await getSql();
  const r = await sql.query<{ id: number; shop_id: string; filename: string; data_enc: string | null; volume_key: string | null }>(
    `select id, shop_id, filename, data_enc, volume_key from recruit_file where id = $1`,
    [fileId],
  );
  const f = r[0];
  let cipher = f?.data_enc ?? null;
  if (!cipher && f?.volume_key) {
    const store = await requireSealedStore(sql, "recruit", f.shop_id);
    cipher = await store.get(f.volume_key);
  }
  if (!cipher) return null;
  const result = await scanBytes(await unseal(cipher), f!.filename);
  if (!result) return null;
  await sql.query(`update recruit_file set scan_status = $2, scanned_at = now() where id = $1`, [f.id, result]);
  return result;
}

/** Sweep: scan up to `limit` files still pending (or that errored), oldest first. */
export async function scanPendingFiles(limit = 10): Promise<{ scanned: number; infected: number; errors: number; configured: boolean }> {
  if (!scannerConfigured()) return { scanned: 0, infected: 0, errors: 0, configured: false };
  const sql = await getSql();
  const rows = await sql.query<{ id: number }>(
    `select id from recruit_file where scan_status in ('pending', 'error') and (data_enc is not null or coalesce(volume_key, '') <> '') order by id limit $1`,
    [limit],
  );
  let infected = 0;
  let errors = 0;
  for (const row of rows) {
    const s = await scanStoredFile(row.id);
    if (s === "infected") infected++;
    if (s === "error") errors++;
  }
  return { scanned: rows.length, infected, errors, configured: true };
}
