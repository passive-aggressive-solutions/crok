/**
 * Resumes and receipt images staged with an import.
 * A zip is accepted as-is. Each file is matched to a row, then virus-scanned.
 * Infected bytes are not stored. Receipts stay off the global documents queue.
 */
import { unzip } from "./qbo-export-zip.ts";
import { validateResume } from "./recruit-ats-core.ts";
import type { CheckedRow } from "./shared-import-modules.ts";

export type ScanResult = "clean" | "infected" | "error" | null;

export type ScanFn = (bytes: Uint8Array, filename: string) => Promise<ScanResult>;

export type FileRowHint = { rowNo: number; wanted: string; name: string; email: string };

export type StagedFile = {
  filename: string;
  mime: string;
  /** Base64 when the bytes are kept. Empty when the file was infected or refused. */
  base64: string;
  scanStatus: "pending" | "clean" | "infected" | "error";
  matchedRow: number | null;
  /** Set when the file itself cannot be imported. The batch will not commit. */
  problem?: string;
};

const MAX_FILES = 100;
const MAX_FILE = 8 * 1024 * 1024;
const MAX_UNZIPPED = 24 * 1024 * 1024;

function baseName(name: string): string {
  return name.split(/[/\\]/).pop() ?? name;
}

function stem(name: string): string {
  return baseName(name).replace(/\.[^.]+$/, "").toLowerCase();
}

function norm(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]/g, "");
}

/** jpeg, png, gif, webp, or pdf. Anything else is not a receipt. */
export function sniffReceipt(filename: string, head: Uint8Array): string | null {
  const ext = baseName(filename).toLowerCase().split(".").pop() ?? "";
  const jpeg = head.length >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff;
  const png = head.length >= 4 && head[0] === 0x89 && head[1] === 0x50 && head[2] === 0x4e && head[3] === 0x47;
  const gif = head.length >= 3 && head[0] === 0x47 && head[1] === 0x49 && head[2] === 0x46;
  const webp = head.length >= 12 && head[0] === 0x52 && head[1] === 0x49 && head[2] === 0x46 && head[3] === 0x46 && head[8] === 0x57 && head[9] === 0x45 && head[10] === 0x42 && head[11] === 0x50;
  const pdf = head.length >= 5 && head[0] === 0x25 && head[1] === 0x50 && head[2] === 0x44 && head[3] === 0x46 && head[4] === 0x2d;
  if ((ext === "jpg" || ext === "jpeg") && jpeg) return "image/jpeg";
  if (ext === "png" && png) return "image/png";
  if (ext === "gif" && gif) return "image/gif";
  if (ext === "webp" && webp) return "image/webp";
  if (ext === "pdf" && pdf) return "application/pdf";
  return null;
}

/** Match a file to one row: the named column, then the person's email or name, then row-N. */
export function matchImportFile(filename: string, rows: FileRowHint[]): number | null {
  const base = baseName(filename).toLowerCase();
  const fileStem = stem(filename);
  const named = rows.filter((r) => r.wanted && baseName(r.wanted).toLowerCase() === base);
  if (named.length === 1) return named[0].rowNo;
  const byEmail = rows.filter((r) => {
    const email = r.email.trim().toLowerCase();
    if (!email) return false;
    return fileStem === email || fileStem === email.split("@")[0];
  });
  if (byEmail.length === 1) return byEmail[0].rowNo;
  const byName = rows.filter((r) => r.name && norm(fileStem) === norm(r.name));
  if (byName.length === 1) return byName[0].rowNo;
  const rowN = /^row-(\d+)$/.exec(fileStem);
  if (rowN && rows.some((r) => r.rowNo === Number(rowN[1]))) return Number(rowN[1]);
  return null;
}

function entries(filename: string, bytes: Uint8Array): { name: string; bytes: Uint8Array }[] {
  if (!filename.toLowerCase().endsWith(".zip")) return [{ name: baseName(filename) || "file", bytes }];
  return unzip(bytes)
    .map((f) => ({ name: baseName(f.name), bytes: f.bytes }))
    .filter((f) => f.name && !f.name.startsWith(".") && !f.name.startsWith("__MACOSX"));
}

/** Unpack, check the type, and scan. Infected files come back with no bytes. */
export async function prepareAttachment(opts: {
  kind: "candidates" | "expenses";
  filename: string;
  bytes: Uint8Array;
  rows: FileRowHint[];
  scan?: ScanFn;
}): Promise<StagedFile[]> {
  let packed: { name: string; bytes: Uint8Array }[];
  try {
    packed = entries(opts.filename, opts.bytes);
  } catch (err) {
    const message = err instanceof Error ? err.message : "That file is not a zip.";
    return [{ filename: opts.filename, mime: "", base64: "", scanStatus: "error", matchedRow: null, problem: message }];
  }
  if (!packed.length) {
    return [{ filename: opts.filename, mime: "", base64: "", scanStatus: "error", matchedRow: null, problem: "That zip has no files." }];
  }
  if (packed.length > MAX_FILES) {
    return [{ filename: opts.filename, mime: "", base64: "", scanStatus: "error", matchedRow: null, problem: `Up to ${MAX_FILES} files in one zip.` }];
  }
  let total = 0;
  const out: StagedFile[] = [];
  for (const file of packed) {
    total += file.bytes.byteLength;
    const name = file.name.slice(0, 200);
    const matchedRow = matchImportFile(name, opts.rows);
    if (file.bytes.byteLength === 0 || file.bytes.byteLength > MAX_FILE || total > MAX_UNZIPPED) {
      out.push({ filename: name, mime: "", base64: "", scanStatus: "error", matchedRow, problem: `${name} is empty or too large.` });
      continue;
    }
    const head = file.bytes.subarray(0, 16);
    let mime = "";
    if (opts.kind === "candidates") {
      const ok = validateResume(name, file.bytes.byteLength, head);
      if ("error" in ok) {
        out.push({ filename: name, mime: "", base64: "", scanStatus: "error", matchedRow, problem: `${name}: ${ok.error}` });
        continue;
      }
      mime = ok.kind === "pdf" ? "application/pdf" : "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
    } else {
      mime = sniffReceipt(name, head) ?? "";
      if (!mime) {
        out.push({ filename: name, mime: "", base64: "", scanStatus: "error", matchedRow, problem: `${name} is not a receipt image or PDF.` });
        continue;
      }
    }
    let scan: ScanResult = null;
    try {
      scan = opts.scan ? await opts.scan(file.bytes, name) : null;
    } catch {
      scan = "error";
    }
    if (scan === "infected") {
      out.push({ filename: name, mime, base64: "", scanStatus: "infected", matchedRow, problem: `${name} failed the virus scan.` });
      continue;
    }
    out.push({
      filename: name,
      mime,
      base64: Buffer.from(file.bytes).toString("base64"),
      scanStatus: scan === "clean" ? "clean" : scan === "error" ? "error" : "pending",
      matchedRow,
    });
  }
  return out;
}

/**
 * Fold file results onto the preview rows.
 * An infected file refuses its row. A file that matches nothing refuses the batch.
 * A missing named file is a flag, so the row can still import.
 */
export function applyFileMarks(rows: CheckedRow[], files: StagedFile[]): { rows: CheckedRow[]; problems: string[] } {
  const problems: string[] = [];
  const next = rows.map((r) => ({ ...r, errors: [...r.errors] }));
  for (const file of files) {
    const row = file.matchedRow == null ? undefined : next.find((r) => r.rowNo === file.matchedRow);
    if (file.scanStatus === "infected") {
      if (row) {
        row.errors.push(`${file.filename} failed the virus scan.`);
        row.action = "error";
        row.note = "";
      } else problems.push(`${file.filename} failed the virus scan.`);
      continue;
    }
    if (file.problem) problems.push(file.problem);
    if (file.matchedRow == null && !file.problem) problems.push(`${file.filename} is not named on a row.`);
    if (file.matchedRow != null && !row && !file.problem) problems.push(`${file.filename} does not match a row in this file.`);
    if (!row) continue;
    if (file.scanStatus === "error" && row.action !== "error") {
      row.action = "flag";
      row.note = `Virus scan did not finish for ${file.filename}.`;
    } else if (file.scanStatus === "pending" && row.action === "create" && !row.note) {
      row.note = `Not scanned yet (${file.filename}).`;
    }
  }
  for (const row of next) {
    const wanted = row.values.receipt || row.values.resume;
    if (!wanted || row.action === "error") continue;
    if (!files.some((f) => f.matchedRow === row.rowNo)) {
      row.action = "flag";
      row.note = `No file named ${wanted}.`;
    }
  }
  return { rows: next, problems };
}
