/**
 * One virus scan for every file that enters CROK.
 * The shop scanner is the authenticated HTTPS gateway (bearer and pinned CA).
 * A unix socket is only for clamd on this same machine, never a network port.
 * A missing scanner, a refused address, or a failed scan rejects the file.
 */
/**
 * The gateway module imports node:net. A static import here is evaluated by the
 * dev client (the shelf stub pulls this file in) and the page never hydrates.
 * The scan still runs on the server, through the same gateway functions.
 */
export const FILE_INFECTED = "This file was rejected. The virus scan found a threat.";
export const SCANNER_UNAVAILABLE = "Virus scanner unavailable. The file was not saved.";
export const SCAN_TIMED_OUT = "Virus scan timed out. Try again.";
export const SCANNER_TRY_AGAIN = "Virus scanner unavailable, try again";

type ScanRow = { result: "clean" | "infected" | "unavailable"; detail: string; code?: string };

type Gateway = {
  scanGatewayBytes: (bytes: Uint8Array, filename?: string) => Promise<ScanRow>;
  scanGatewayStream: (source: AsyncIterable<Uint8Array>, filename?: string, byteLength?: number) => Promise<ScanRow>;
  scanGatewaySpool: (source: AsyncIterable<Uint8Array>, filename?: string) => Promise<ScanRow>;
};

type HeaderBag = { get(name: string): string | null };

/**
 * Length of the body we will read. A content-encoding means Content-Length is
 * the wire size, and fetch has already decoded a larger body. That length is
 * not the stream. Missing length is not the stream either.
 */
function decodedBodyLength(headers: HeaderBag | undefined): number | null {
  if (!headers) return null;
  const encoding = String(headers.get("content-encoding") || "").trim().toLowerCase();
  if (encoding && encoding !== "identity") return null;
  const raw = headers.get("content-length");
  if (raw == null) return null;
  const text = String(raw).trim();
  if (!/^\d+$/.test(text)) return null;
  const n = Number(text);
  if (!Number.isSafeInteger(n)) return null;
  return n;
}

function loadGateway(): Promise<Gateway> {
  return import("../../scripts/scan-gateway.mjs") as Promise<Gateway>;
}

export class FileScanError extends Error {
  readonly kind: "infected" | "unavailable" | "timeout";
  readonly code: "FileScanInfected" | "FileScanUnavailable" | "FileScanTimeout";
  constructor(kind: "infected" | "unavailable" | "timeout", message: string) {
    super(message);
    this.kind = kind;
    this.code = kind === "timeout" ? "FileScanTimeout" : kind === "infected" ? "FileScanInfected" : "FileScanUnavailable";
    this.name = this.code === "FileScanTimeout" ? "FileScanTimeout" : "FileScanError";
  }
}

type Verdict = "clean" | "infected" | "unavailable";
type Hook = (bytes: Uint8Array) => Promise<Verdict>;

let override: Hook | "live" | null = null;

/** Tests install a hook, force the real socket, or return to the process hook. */
export function installFileScan(next: Hook | "live" | null): void {
  override = next;
}

function processHook(): Hook | null {
  const hooked = (globalThis as { __CROK_FILE_SCAN__?: Hook }).__CROK_FILE_SCAN__;
  return typeof hooked === "function" ? hooked : null;
}

function activeHook(): Hook | null {
  if (override === "live") return null;
  if (override) return override;
  return processHook();
}

function reject(row: ScanRow): void {
  if (row.result === "clean") return;
  if (row.result === "infected") throw new FileScanError("infected", row.detail || FILE_INFECTED);
  if (row.code === "FileScanTimeout" || row.detail === SCAN_TIMED_OUT) {
    throw new FileScanError("timeout", row.detail || SCAN_TIMED_OUT);
  }
  throw new FileScanError("unavailable", row.detail || SCANNER_UNAVAILABLE);
}

/** Scan bytes already in memory. The gateway write uses views of this buffer. */
export async function scanVerdict(bytes: Uint8Array, filename = "upload"): Promise<ScanRow> {
  const hook = activeHook();
  if (hook) {
    const verdict = await hook(bytes);
    if (verdict === "clean") return { result: "clean", detail: "" };
    if (verdict === "infected") return { result: "infected", detail: FILE_INFECTED };
    return { result: "unavailable", detail: SCANNER_UNAVAILABLE };
  }
  const gateway = await loadGateway();
  return gateway.scanGatewayBytes(bytes, filename);
}

export async function requireCleanUpload(bytes: Uint8Array, filename = "upload"): Promise<void> {
  reject(await scanVerdict(bytes, filename));
}

/** A short retry when the scanner is down, then the sentence the shop sees. */
export async function requireCleanUploadRetry(bytes: Uint8Array, filename = "upload", attempts = 3): Promise<void> {
  let last: unknown;
  const tries = Math.max(1, Math.min(3, attempts));
  for (let i = 0; i < tries; i += 1) {
    try {
      await requireCleanUpload(bytes, filename);
      return;
    } catch (err) {
      if (!(err instanceof FileScanError) || err.kind !== "unavailable") throw err;
      last = err;
      if (i < tries - 1) await new Promise((resolve) => setTimeout(resolve, 40));
    }
  }
  if (last instanceof FileScanError) throw new FileScanError("unavailable", SCANNER_TRY_AGAIN);
  throw last;
}

/**
 * Scan a stream of a known length. Production writes each chunk to the gateway
 * as it arrives. A test hook collects the stream, because the hook sees the whole file.
 */
export async function requireCleanStream(source: AsyncIterable<Uint8Array>, byteLength = 0, filename = "upload"): Promise<void> {
  const hook = activeHook();
  if (hook || !byteLength) {
    const parts: Buffer[] = [];
    for await (const chunk of source) parts.push(Buffer.from(chunk));
    await requireCleanUpload(Buffer.concat(parts), filename);
    return;
  }
  const gateway = await loadGateway();
  reject(await gateway.scanGatewayStream(source, filename, byteLength));
}

/**
 * Scan the body of a file-host response. The caller total is not the scan length:
 * a decoded body can be larger than that total or the wire Content-Length.
 * A failed scan is the caller's signal to delete the object.
 */
export async function requireCleanResponse(
  res: { ok: boolean; body: ReadableStream<Uint8Array> | null; headers?: HeaderBag },
  byteLength = 0,
): Promise<void> {
  if (!res.ok || !res.body) throw new FileScanError("unavailable", SCANNER_UNAVAILABLE);
  const source = streamChunks(res.body);
  if (activeHook()) {
    await requireCleanStream(source, byteLength);
    return;
  }
  const known = decodedBodyLength(res.headers);
  if (known != null) {
    await requireCleanStream(source, known);
    return;
  }
  const gateway = await loadGateway();
  try {
    reject(await gateway.scanGatewaySpool(source, "upload"));
  } catch (err) {
    if (err instanceof FileScanError) throw err;
    throw new FileScanError("unavailable", SCANNER_UNAVAILABLE);
  }
}

async function* streamChunks(body: ReadableStream<Uint8Array>): AsyncGenerator<Uint8Array> {
  const reader = body.getReader();
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) return;
      if (next.value?.byteLength) yield next.value;
    }
  } finally {
    reader.releaseLock();
  }
}
