/**
 * One journal line for a failed estimating read.
 * Counts, an error name, and a short stack. No file name, no cell text.
 */
import { randomBytes } from "node:crypto";
import { FILE_INFECTED, SCANNER_TRY_AGAIN, SCANNER_UNAVAILABLE, SCAN_TIMED_OUT } from "./file-scan.ts";

export type ReadFailure = {
  ref: string;
  phase: string;
  ext: string;
  bytes: number;
  chunks: number;
  elapsedMs: number;
  sheetsDone: number;
  name: string;
  message: string;
  stack: string;
  userId: string;
  companyId: string;
};

export function readFailureRef(): string {
  return randomBytes(4).toString("hex");
}

function plain(value: string, max: number): string {
  return value.replace(/[\r\n\t]+/g, " ").replace(/[^\x20-\x7e]/g, "").slice(0, max);
}

export function readFailureDetail(err: unknown): { name: string; message: string; stack: string } {
  const name = err instanceof Error && err.name ? err.name : "Error";
  const message = err instanceof Error ? err.message : "";
  const raw = err instanceof Error && err.stack ? err.stack : "";
  const frames = raw
    .split("\n")
    .slice(0, 8)
    .map((line) => line.replace(/\/[^\s)]+/g, (path) => path.slice(path.lastIndexOf("/") + 1)));
  return { name: plain(name, 40), message: plain(message, 240), stack: plain(frames.join(" | "), 500) };
}

/** The line the shop log keeps. `ref` is the same token shown on screen. */
export function readFailureLine(row: ReadFailure): string {
  const n = (value: number) => String(Math.max(0, Math.round(Number.isFinite(value) ? value : 0)));
  return [
    "estimating read",
    `ref=${plain(row.ref, 16)}`,
    `phase=${plain(row.phase, 24)}`,
    `ext=${plain(row.ext, 8)}`,
    `bytes=${n(row.bytes)}`,
    `chunks=${n(row.chunks)}`,
    `elapsed=${n(row.elapsedMs)}`,
    `sheets=${n(row.sheetsDone)}`,
    `name=${plain(row.name, 40)}`,
    `message=${plain(row.message, 240)}`,
    `stack=${plain(row.stack, 500)}`,
    `user=${plain(row.userId, 80)}`,
    `company=${plain(row.companyId, 80)}`,
  ].join(" ");
}

const READ_FAIL = "Could not read that workbook.";

const UPLOAD_PUBLIC = new Set([
  READ_FAIL,
  "That workbook is too large to import.",
  "That workbook took too long to read.",
  "Another workbook is being read. Try again in a moment.",
  "That import was not found.",
  "File storage isn't set up.",
  SCAN_TIMED_OUT,
  SCANNER_TRY_AGAIN,
  SCANNER_UNAVAILABLE,
  FILE_INFECTED,
]);

/** A known scan or read sentence. Anything else stays the generic workbook line. */
export function uploadFailureText(err: unknown): string {
  const message = err instanceof Error ? err.message : "";
  const bare = message.replace(/\s*Ref [0-9a-f]{8}\.?/gi, "").trim();
  if (UPLOAD_PUBLIC.has(message)) return message;
  if (UPLOAD_PUBLIC.has(bare)) return bare;
  return READ_FAIL;
}

export function publicReadFailure(message: string, ref: string): string {
  const base = message.replace(/\s*Ref [0-9a-f]{8}\.?/gi, "").trim() || READ_FAIL;
  return `${base} Ref ${ref}.`;
}
