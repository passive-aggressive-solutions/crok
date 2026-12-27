/**
 * CROK Vault file rules. Any file type may be stored. Three guards stay on:
 * 1. A CAD Manager blocklist of extensions, enforced on the server. Executables and scripts by default.
 * 2. The contents have to match the extension for every type with a known signature.
 *    An EXE renamed to .dwg, or a PDF renamed to .png, is refused.
 * 3. A program (Windows, Linux, or macOS executable) is refused under any extension it does not claim.
 * The size cap and the malware scan run in store.ts for every file, as before.
 */
import { acceptDwgHeader, acceptDxfHeader } from "./dwg-header.ts";

/** Executables and scripts. A CAD Manager may change this list in Vault Settings. */
export const DEFAULT_BLOCKED_EXTENSIONS: readonly string[] = [
  "exe",
  "msi",
  "bat",
  "cmd",
  "com",
  "scr",
  "ps1",
  "vbs",
  "js",
  "jar",
  "sh",
  "dll",
  "app",
  "apk",
];

/** At most this many blocked extensions. The migration stores the same bound. */
export const BLOCKED_EXTENSIONS_MAX = 60;

const EXT_SHAPE = /^[a-z0-9][a-z0-9_+-]{0,15}$/;

/** Lower-case extension of the base name, without the dot. Empty when there is none. */
export function fileExtension(name: string): string {
  const base = (name.split(/[/\\]/).pop() ?? name).trim();
  const dot = base.lastIndexOf(".");
  if (dot <= 0 || dot === base.length - 1) return "";
  return base.slice(dot + 1).toLowerCase();
}

/**
 * A typed list (`exe, .bat sh`) or an array, cleaned: lower case, no dots, no blanks, no repeats.
 * Entries that are not a plain extension are dropped.
 */
export function normalizeBlockedExtensions(raw: readonly string[] | string | null | undefined): string[] {
  const parts = typeof raw === "string" ? raw.split(/[\s,;]+/) : [...(raw ?? [])];
  const out: string[] = [];
  for (const part of parts) {
    const ext = String(part).trim().toLowerCase().replace(/^\*?\.+/, "");
    if (!ext || !EXT_SHAPE.test(ext) || out.includes(ext)) continue;
    out.push(ext);
    if (out.length >= BLOCKED_EXTENSIONS_MAX) break;
  }
  return out;
}

/** The list a shop enforces. A missing row or a null column uses the default list. An empty list blocks nothing. */
export function vaultBlockedExtensions(stored: readonly string[] | null | undefined): string[] {
  if (stored == null) return [...DEFAULT_BLOCKED_EXTENSIONS];
  return normalizeBlockedExtensions(stored);
}

export type SniffedType =
  | "dwg"
  | "pdf"
  | "png"
  | "jpeg"
  | "gif"
  | "webp"
  | "tiff"
  | "bmp"
  | "zip"
  | "ole"
  | "gzip"
  | "7z"
  | "rar"
  | "step"
  | "windows-exe"
  | "elf"
  | "macho"
  | "script";

function startsWith(bytes: Uint8Array, sig: readonly number[], at = 0): boolean {
  if (bytes.length < at + sig.length) return false;
  for (let i = 0; i < sig.length; i += 1) if (bytes[at + i] !== sig[i]) return false;
  return true;
}

function ascii(bytes: Uint8Array, length: number): string {
  let out = "";
  const take = Math.min(bytes.length, length);
  for (let i = 0; i < take; i += 1) out += String.fromCharCode(bytes[i]!);
  return out;
}

/** What the first bytes say the file is. Null when nothing known matches (plain text, most CAD formats). */
export function sniffFileType(bytes: Uint8Array): SniffedType | null {
  if (startsWith(bytes, [0x4d, 0x5a])) return "windows-exe";
  if (startsWith(bytes, [0x7f, 0x45, 0x4c, 0x46])) return "elf";
  if (
    startsWith(bytes, [0xfe, 0xed, 0xfa, 0xce]) ||
    startsWith(bytes, [0xfe, 0xed, 0xfa, 0xcf]) ||
    startsWith(bytes, [0xce, 0xfa, 0xed, 0xfe]) ||
    startsWith(bytes, [0xcf, 0xfa, 0xed, 0xfe])
  ) {
    return "macho";
  }
  if (startsWith(bytes, [0x23, 0x21])) return "script";
  if (acceptDwgHeader(bytes)) return "dwg";
  if (startsWith(bytes, [0x25, 0x50, 0x44, 0x46, 0x2d])) return "pdf";
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "png";
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return "jpeg";
  if (startsWith(bytes, [0x47, 0x49, 0x46, 0x38])) return "gif";
  if (startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) && startsWith(bytes, [0x57, 0x45, 0x42, 0x50], 8)) return "webp";
  if (startsWith(bytes, [0x49, 0x49, 0x2a, 0x00]) || startsWith(bytes, [0x4d, 0x4d, 0x00, 0x2a])) return "tiff";
  if (startsWith(bytes, [0x42, 0x4d]) && bytes.length >= 14) return "bmp";
  if (
    startsWith(bytes, [0x50, 0x4b, 0x03, 0x04]) ||
    startsWith(bytes, [0x50, 0x4b, 0x05, 0x06]) ||
    startsWith(bytes, [0x50, 0x4b, 0x07, 0x08])
  ) {
    return "zip";
  }
  if (startsWith(bytes, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])) return "ole";
  if (startsWith(bytes, [0x1f, 0x8b])) return "gzip";
  if (startsWith(bytes, [0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c])) return "7z";
  if (startsWith(bytes, [0x52, 0x61, 0x72, 0x21, 0x1a, 0x07])) return "rar";
  if (ascii(bytes, 32).replace(/^\uFEFF/, "").trimStart().startsWith("ISO-10303-21")) return "step";
  return null;
}

/** Extensions with a known signature, and the signatures each one may carry. */
const EXT_SIGNATURE: Record<string, readonly SniffedType[]> = {
  dwg: ["dwg"],
  pdf: ["pdf"],
  png: ["png"],
  jpg: ["jpeg"],
  jpeg: ["jpeg"],
  gif: ["gif"],
  webp: ["webp"],
  tif: ["tiff"],
  tiff: ["tiff"],
  bmp: ["bmp"],
  zip: ["zip"],
  docx: ["zip"],
  xlsx: ["zip"],
  pptx: ["zip"],
  odt: ["zip"],
  ods: ["zip"],
  odp: ["zip"],
  vsdx: ["zip"],
  "3mf": ["zip"],
  kmz: ["zip"],
  jar: ["zip"],
  apk: ["zip"],
  doc: ["ole"],
  xls: ["ole"],
  ppt: ["ole"],
  msg: ["ole"],
  vsd: ["ole"],
  msi: ["ole"],
  gz: ["gzip"],
  tgz: ["gzip"],
  "7z": ["7z"],
  rar: ["rar"],
  step: ["step"],
  stp: ["step"],
  exe: ["windows-exe"],
  dll: ["windows-exe"],
  scr: ["windows-exe"],
  sys: ["windows-exe"],
  ocx: ["windows-exe"],
};

/** Extensions that may hold a program. A program under any other extension is a mismatch. */
const PROGRAM_EXTENSIONS: Record<string, readonly string[]> = {
  "windows-exe": ["exe", "dll", "scr", "sys", "ocx", "com", "efi", "cpl", "drv"],
  elf: ["so", "bin", "elf", "run", "out", "o", "ko"],
  macho: ["dylib", "bundle", "bin", "o"],
};

/** The extensions a sniffed program counts as when the shop blocklist is checked. */
const PROGRAM_BLOCK_AS: Partial<Record<SniffedType, readonly string[]>> = {
  "windows-exe": ["exe", "dll", "scr", "com"],
  elf: ["sh", "exe"],
  macho: ["app", "exe"],
  script: ["sh"],
};

function shownExt(ext: string): string {
  return ext ? `.${ext.toUpperCase()}` : "a file without an extension";
}

/**
 * Null when CROK Vault takes the file. Otherwise one sentence that says why not.
 * `blocked` is the shop list from vaultBlockedExtensions.
 */
export function vaultFileProblem(filename: string, bytes: Uint8Array, blocked: readonly string[]): string | null {
  const base = (filename.split(/[/\\]/).pop() ?? filename).trim();
  if (!base) return "That file has no name.";
  const ext = fileExtension(base);
  const blockSet = new Set(blocked.map((row) => row.toLowerCase()));
  if (ext && blockSet.has(ext)) return `${shownExt(ext)} files are blocked in CROK Vault settings.`;
  if (bytes.length < 1) return "That file is empty.";
  const sniffed = sniffFileType(bytes);
  if (sniffed && (PROGRAM_BLOCK_AS[sniffed] ?? []).some((row) => blockSet.has(row))) {
    if (sniffed === "script") return "That file is a script. Scripts are blocked in CROK Vault settings.";
    if (!(PROGRAM_EXTENSIONS[sniffed] ?? []).includes(ext)) {
      return `That file is a program, not ${ext ? `a ${shownExt(ext)} file` : "a document"}. Its contents do not match its name.`;
    }
    return "That file is a program. Programs are blocked in CROK Vault settings.";
  }
  if (ext === "dxf") {
    return acceptDxfHeader(bytes) ? null : "That file is not a real .DXF. Its contents do not match its name.";
  }
  const expected = EXT_SIGNATURE[ext];
  if (expected) {
    if (sniffed && expected.includes(sniffed)) return null;
    return `That file is not a real ${shownExt(ext)}. Its contents do not match its name.`;
  }
  if (sniffed && sniffed in PROGRAM_EXTENSIONS && !(PROGRAM_EXTENSIONS[sniffed] ?? []).includes(ext)) {
    return `That file is a program, not ${ext ? `a ${shownExt(ext)} file` : "a document"}. Its contents do not match its name.`;
  }
  return null;
}

/** The blocklist check alone, for a name before any bytes arrive (chunk upload start, folder import scan). */
export function vaultNameProblem(filename: string, blocked: readonly string[]): string | null {
  const base = (filename.split(/[/\\]/).pop() ?? filename).trim();
  if (!base) return "That file has no name.";
  const ext = fileExtension(base);
  if (ext && blocked.some((row) => row.toLowerCase() === ext)) return `${shownExt(ext)} files are blocked in CROK Vault settings.`;
  return null;
}

/** Short type label for a file card: DWG, PDF, STEP, or FILE when there is no extension. */
export function vaultTypeLabel(filename: string): string {
  const ext = fileExtension(filename);
  return ext ? ext.toUpperCase() : "FILE";
}
