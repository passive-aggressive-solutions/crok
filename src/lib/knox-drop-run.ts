/**
 * Browser order for a Sandbox drop: scan the plaintext, then seal, then upload.
 * An infected file or a scan error never reaches the seal.
 */
import { passwordMismatch } from "./auth/password-match.ts";
import { bytesToBase64, sealDrop, splitChunks, DROP_CHUNK } from "./file-crypto.ts";
import {
  DONE_STAGE,
  KNOX_DROP_MAX,
  SEAL_STAGE,
  UPLOAD_STAGE,
  formatScanDuration,
  scanElapsedLabel,
} from "./knox-scan-progress.ts";

export type DropMeter = { label: string; pct: number; failed?: boolean };

export type DropFile = {
  size: number;
  slice: (start: number, end: number) => { arrayBuffer: () => Promise<ArrayBuffer> };
};

export type ScanChunkCall = {
  id: string;
  offset: number;
  total: number;
  base64: string;
  done: boolean;
};

export type PutChunkCall = {
  id: string;
  label: string;
  days: number;
  offset: number;
  total: number;
  base64: string;
  ticket: string;
  sha256: string;
};

export type FinishCall = {
  id: string;
  label: string;
  days: number;
  total: number;
  ticket: string;
  sha256: string;
};

function newId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function mb(n: number): string {
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * Scan, seal, upload, then show the server's scan time.
 * `chunkSize` is for tests. The desk uses the shared upload piece size.
 */
export async function runKnoxDrop<T extends DropFile>(args: {
  file: T;
  password: string;
  confirm: string;
  about: string;
  days: number;
  onMeter: (meter: DropMeter) => void;
  scanChunk: (data: ScanChunkCall) => Promise<{ ok?: boolean; ticket?: string; sha256?: string; scanMs?: number }>;
  putChunk: (data: PutChunkCall) => Promise<{ ok?: boolean }>;
  finish: (data: FinishCall) => Promise<{ ok?: boolean }>;
  seal?: (file: T, password: string) => Promise<Uint8Array>;
  chunkSize?: number;
  now?: () => number;
}): Promise<{ about: string; size: number }> {
  const file = args.file;
  const clock = args.now ?? (() => performance.now());
  const mismatch = passwordMismatch(args.password, args.confirm);
  if (mismatch) throw new Error(mismatch);
  if (args.password.trim().length < 8) throw new Error("Password must be 8 characters or more.");
  if (file.size > KNOX_DROP_MAX) {
    args.onMeter({ label: `Failed. ${mb(file.size)} is over 500 MB. Nothing was sealed.`, pct: 100, failed: true });
    throw new Error("500 MB max per drop.");
  }
  if (file.size <= 0) throw new Error("That file is empty. Nothing was sealed.");
  const started = clock();
  let scanPct = 8;
  args.onMeter({ label: scanElapsedLabel(0), pct: scanPct });
  const timer = setInterval(() => {
    args.onMeter({ label: scanElapsedLabel(clock() - started), pct: scanPct });
  }, 200);
  let ticket = "";
  let sha256 = "";
  let scanMs = 0;
  try {
    const scanId = newId();
    const piece = args.chunkSize && args.chunkSize > 0 ? args.chunkSize : DROP_CHUNK;
    let offset = 0;
    while (offset < file.size) {
      const end = Math.min(file.size, offset + piece);
      const raw = new Uint8Array(await file.slice(offset, end).arrayBuffer());
      scanPct = 8 + Math.round((offset / file.size) * 28);
      args.onMeter({ label: scanElapsedLabel(clock() - started), pct: scanPct });
      const out = await args.scanChunk({
        id: scanId,
        offset,
        total: file.size,
        base64: bytesToBase64(raw),
        done: end === file.size,
      });
      if (!out?.ok) throw new Error("The virus scan did not finish. Nothing was sealed.");
      if (out.ticket && out.sha256) {
        ticket = out.ticket;
        sha256 = out.sha256;
        scanMs = out.scanMs ?? 0;
      }
      offset = end;
    }
  } finally {
    clearInterval(timer);
  }
  if (!ticket || !sha256) throw new Error("The virus scan did not finish. Nothing was sealed.");
  args.onMeter({ label: SEAL_STAGE, pct: 42 });
  const seal = args.seal ?? ((next, password) => sealDrop(next as unknown as File, password));
  const sealed = await seal(file, args.password);
  const dropId = newId();
  const chunks = splitChunks(sealed);
  let at = 0;
  for (let i = 0; i < chunks.length; i += 1) {
    const chunk = chunks[i]!;
    const pct = 55 + Math.round((at / Math.max(sealed.length, 1)) * 35);
    args.onMeter({ label: `${UPLOAD_STAGE} · ${mb(at)} of ${mb(sealed.length)}`, pct });
    const out = await args.putChunk({
      id: dropId,
      label: args.about,
      days: args.days,
      offset: at,
      total: file.size,
      base64: bytesToBase64(chunk),
      ticket,
      sha256,
    });
    if (!out?.ok) throw new Error("Knox did not take the drop");
    at += chunk.length;
  }
  const kept = await args.finish({
    id: dropId,
    label: args.about,
    days: args.days,
    total: file.size,
    ticket,
    sha256,
  });
  if (!kept?.ok) throw new Error("Knox did not keep the drop");
  args.onMeter({ label: `${DONE_STAGE} · ${formatScanDuration(scanMs)}`, pct: 100 });
  return { about: args.about.trim(), size: file.size };
}
