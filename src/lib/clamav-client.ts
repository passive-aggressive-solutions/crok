/**
 * Remote clamav-rest client. A URL that ends in /scan is posted to /v2/scan.
 * CLAMAV_TOKEN is a bearer. The shared CF_ACCESS pair is never sent.
 * CLAMAV_CA_FILE is a PEM used only on this request. An unreadable CA fails closed.
 */
import { readFileSync, statSync } from "node:fs";
import { postMultipartBytes } from "../../scripts/scan-gateway.mjs";
import { clamavScanUrl, parseScanResponse, scanUrlAllowed, scanUrlRefusal, type ScanResult } from "./careers-core.ts";

/** One deadline for DNS, connect, TLS, and the response. A socket idle timer starts again after connect and can take about twice this. */
export const SCANNER_DEADLINE_MS = 20_000;

const env = (k: string) => process.env[k]?.trim() || undefined;

/** Bearer only. Cloudflare Access headers are not sent to the scanner. */
export function scannerHeaders(_scannerUrl: string): Record<string, string> {
  const headers: Record<string, string> = {};
  const token = env("CLAMAV_TOKEN");
  if (token) headers.authorization = `Bearer ${token}`;
  return headers;
}

/** PEM for the scanner only. Unset means the default trust store. Set but unreadable throws. */
export function readScannerCa(path: string | undefined): string | undefined {
  if (!path) return undefined;
  let pem = "";
  try {
    if (!statSync(path).isFile()) throw new Error("not a file");
    pem = readFileSync(path, "utf8");
  } catch {
    throw new Error(`CLAMAV_CA_FILE cannot be read: ${path}`);
  }
  if (!pem.includes("BEGIN CERTIFICATE")) throw new Error(`CLAMAV_CA_FILE is not a PEM certificate: ${path}`);
  return pem;
}

function postScanner(url: string, bytes: Buffer, filename: string, headers: Record<string, string>, ca: string | undefined, deadlineMs: number): Promise<{ status: number; body: string }> {
  return postMultipartBytes({ url, headers, ca, filename, bytes, deadlineMs });
}

/** POST the file to the remote scanner. Null when the URL is not allowed. Error when the CA or the scan fails. */
export async function scanRemoteBytes(bytes: Buffer, filename: string, deadlineMs = SCANNER_DEADLINE_MS): Promise<ScanResult | null> {
  const url = env("CLAMAV_URL");
  const refusal = scanUrlRefusal(url);
  if (refusal) {
    console.error("[recruit-scan]", refusal);
    return "error";
  }
  if (!scanUrlAllowed(url, { token: env("CLAMAV_TOKEN") })) return null;
  let ca: string | undefined;
  try {
    ca = readScannerCa(env("CLAMAV_CA_FILE"));
  } catch (err) {
    console.error("[recruit-scan]", (err as Error).message);
    return "error";
  }
  try {
    const res = await postScanner(clamavScanUrl(url!), bytes, filename, scannerHeaders(url!), ca, deadlineMs);
    return parseScanResponse(res.status, res.body);
  } catch (err) {
    console.error("[recruit-scan] scanner unreachable:", (err as Error).message);
    return "error";
  }
}
