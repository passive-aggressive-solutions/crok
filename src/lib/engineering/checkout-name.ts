/**
 * Check-out file names and check-in name rules.
 * The vault number and revision name the download. The uploaded file name is metadata.
 * Check-in matches the checkout row, then the extension for that drawing's type.
 */
import type { VaultKind } from "./dwg-header.ts";
import { DRAWING_MAX_BYTES_CAP } from "./settings.ts";

const VAULT_NUMBER = /^[A-Za-z]{1,20}[-_.][0-9]{1,10}$/;
const REV_SUFFIX = /[_-](?:[A-Za-z]{1,3}|\d{1,3})$/;

export function fileBase(name: string): string {
  const base = (name.split(/[/\\]/).pop() ?? name).trim();
  return base.slice(0, 180);
}

export function stripExtension(name: string): string {
  const base = fileBase(name);
  const dot = base.lastIndexOf(".");
  if (dot <= 0) return base;
  return base.slice(0, dot);
}

export function extensionOf(name: string): string {
  const base = fileBase(name);
  const dot = base.lastIndexOf(".");
  if (dot <= 0 || dot === base.length - 1) return "";
  return base.slice(dot + 1).toLowerCase();
}

export function vaultContentType(filename: string): string {
  const ext = extensionOf(filename);
  if (ext === "pdf") return "application/pdf";
  if (ext === "png") return "image/png";
  if (ext === "jpg" || ext === "jpeg") return "image/jpeg";
  if (ext === "webp") return "image/webp";
  if (ext === "dxf") return "image/vnd.dxf";
  return "application/octet-stream";
}

function safeToken(value: string): string {
  let out = "";
  for (const ch of value.trim()) {
    const code = ch.charCodeAt(0);
    if (code <= 31 || code === 127) continue;
    if ("\\/:*?\"<>|".includes(ch)) continue;
    out += ch === " " || ch === "\t" ? "-" : ch;
  }
  return out.slice(0, 80);
}

/** `<vault number>_<rev>.<ext>`, for example DWG-0001_B.dwg. */
export function vaultDownloadName(input: {
  drawingNumber: string | null | undefined;
  revisionLabel: string | null | undefined;
  originalFilename: string | null | undefined;
  plot?: boolean;
}): string {
  const ext = input.plot ? "pdf" : extensionOf(input.originalFilename || "") || "dwg";
  const number = safeToken(input.drawingNumber || "") || "drawing";
  const rev = safeToken(input.revisionLabel || "");
  const stem = rev ? `${number}_${rev}` : number;
  return `${stem}.${ext}`.slice(0, 180);
}

/** Attachment header. The ASCII filename and the UTF-8 filename* carry the same vault name. */
export function contentDispositionAttachment(filename: string): string {
  const ascii = filename.replace(/[^\x20-\x7E]/g, "_").replace(/["\\]/g, "_");
  const star = encodeURIComponent(filename).replace(/['()*]/g, (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`);
  return `attachment; filename="${ascii}"; filename*=UTF-8''${star}`;
}

export function filenameFromDisposition(header: string): string {
  const star = /filename\*=UTF-8''([^;]+)/i.exec(header);
  if (star?.[1]) {
    try {
      return decodeURIComponent(star[1]);
    } catch {
      /* The quoted filename is the fallback. */
    }
  }
  const plain = /filename="([^"]*)"/.exec(header);
  return plain?.[1] ?? "";
}

export function vaultDownloadPath(drawingId: string, revisionId: string, plot = false): string {
  const params = new URLSearchParams({ drawingId, revisionId });
  if (plot) params.set("plot", "1");
  return `/api/drawing-file?${params.toString()}`;
}

export function vaultExtensions(kind: VaultKind): readonly string[] {
  if (kind === "dwg") return ["dwg"];
  if (kind === "dxf") return ["dxf"];
  if (kind === "pdf") return ["pdf"];
  if (kind === "image") return ["png", "jpg", "jpeg", "webp"];
  return [];
}

function kindLabel(kind: VaultKind): string {
  if (kind === "dwg") return "DWG";
  if (kind === "dxf") return "DXF";
  if (kind === "pdf") return "PDF";
  if (kind === "image") return "PNG, JPEG, or WEBP";
  return "file of the same type";
}

function extLabel(ext: string): string {
  if (!ext) return "file without an extension";
  return ext.toUpperCase();
}

export function notYourCheckoutMessage(drawingNumber: string | null | undefined): string {
  const number = drawingNumber?.trim();
  if (number) return `You do not have ${number} checked out.`;
  return "You do not have this file checked out.";
}

/**
 * Null when the extension is allowed for this vault file. Otherwise a sentence.
 * DWG, DXF, PDF, and image files keep their type. Any other file checks in with the
 * same extension as the current revision (`currentFilename`), or any extension when it has none.
 */
export function checkInTypeError(
  filename: string,
  kind: VaultKind,
  drawingNumber: string | null | undefined,
  currentFilename?: string | null,
): string | null {
  const ext = extensionOf(filename);
  const number = drawingNumber?.trim() || "This file";
  if (kind === "other") {
    const current = extensionOf(currentFilename ?? "");
    if (!current || current === ext) return null;
    const want = current.toUpperCase();
    return `That file is a ${extLabel(ext)}. ${number} is a ${want} file. Check in a ${want} file.`;
  }
  const allowed = vaultExtensions(kind);
  if (allowed.includes(ext)) return null;
  const want = kindLabel(kind);
  return `That file is a ${extLabel(ext)}. ${number} is a ${want}. Check in a ${want} file.`;
}

export function byteLabel(bytes: number): string {
  const mb = 1024 * 1024;
  if (bytes >= mb && bytes % mb === 0) return `${bytes / mb} MB`;
  if (bytes >= mb) return `${(bytes / mb).toFixed(1)} MB`;
  if (bytes >= 1024 && bytes % 1024 === 0) return `${bytes / 1024} KB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${Math.max(0, Math.round(bytes))} bytes`;
}

/** Null when the size is inside the vault cap. Otherwise a sentence. */
export function checkInSizeError(size: number, maxBytes: number): string | null {
  if (!Number.isFinite(size) || size < 1) return "That file is empty.";
  const limit = Math.min(Math.max(1, maxBytes), DRAWING_MAX_BYTES_CAP);
  if (size > DRAWING_MAX_BYTES_CAP || size > limit) return `That file is over the vault size limit of ${byteLabel(limit)}.`;
  return null;
}

/**
 * The base name, or the base name without a short revision suffix, when it is
 * some other vault drawing number. The current drawing's own number is not foreign.
 */
export function foreignDrawingNumber(
  filename: string,
  drawingNumber: string | null | undefined,
  knownNumbers: readonly string[] = [],
): string | null {
  const base = stripExtension(filename);
  if (!base) return null;
  const stems = [base];
  const shorter = base.replace(REV_SUFFIX, "");
  if (shorter && shorter !== base) stems.push(shorter);
  const self = (drawingNumber ?? "").trim().toLowerCase();
  const known = new Map<string, string>();
  for (const number of knownNumbers) {
    const trimmed = number.trim();
    if (trimmed) known.set(trimmed.toLowerCase(), trimmed);
  }
  for (const stem of stems) {
    const key = stem.trim().toLowerCase();
    if (!key || key === self) continue;
    const listed = known.get(key);
    if (listed) return listed;
    if (VAULT_NUMBER.test(stem.trim())) return stem.trim();
  }
  return null;
}

export function checkInConfirm(filename: string, drawingNumber: string | null | undefined, revisionLabel: string | null | undefined): string {
  const number = drawingNumber?.trim() || "this drawing";
  const rev = revisionLabel?.trim();
  const as = rev ? `${number} Rev ${rev}` : number;
  return `This file is named ${fileBase(filename)}; check it in as ${as}?`;
}

/** A single letter goes to the next letter, and Z becomes AA. A whole number goes up by one. */
export function nextRevisionLabel(label: string | null | undefined): string {
  const text = (label ?? "").trim();
  if (!text) return "A";
  if (/^\d+$/.test(text)) {
    const next = String(Number(text) + 1);
    return next.length >= text.length ? next : next.padStart(text.length, "0");
  }
  if (!/^[A-Za-z]$/.test(text)) return text;
  if (text === "Z" || text === "z") return text === "z" ? "aa" : "AA";
  return String.fromCharCode(text.charCodeAt(0) + 1);
}
