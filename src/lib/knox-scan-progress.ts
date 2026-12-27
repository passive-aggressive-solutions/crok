/** Words on the Sandbox drop meter. The scan time is the server's clock, in seconds. */

export const UPLOAD_STAGE = "Uploading";
export const SCAN_STAGE = "Scanning for viruses";
export const SEAL_STAGE = "Sealing";
export const DONE_STAGE = "Done";

/** Same cap as the desk. Refused before the scan and before the seal. */
export const KNOX_DROP_MAX = 500 * 1024 * 1024;

function seconds(ms: number): string {
  const safe = Number.isFinite(ms) ? Math.max(0, ms) : 0;
  const sec = safe / 1000;
  return sec < 10 ? (Math.round(sec * 10) / 10).toFixed(1) : String(Math.round(sec));
}

/** Live line while the scanner is running. */
export function scanElapsedLabel(ms: number): string {
  return `${SCAN_STAGE} · ${seconds(ms)} s`;
}

/** Finished line, for example "Scanned in 4.2 s". */
export function formatScanDuration(ms: number): string {
  return `Scanned in ${seconds(ms)} s`;
}
