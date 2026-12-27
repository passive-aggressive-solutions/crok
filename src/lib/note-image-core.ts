/**
 * Shop image library limits. Size and count follow the accreditation logo
 * library (8 MB, 24 images). These notes accept PNG, JPG, and WebP only.
 */
import { ACCRED_MAX_LOGOS } from "./accreditation-core.ts";
import { uploadMaxBytes, uploadMaxLabel } from "./upload-limit.ts";

export type NoteImageSize = "small" | "medium" | "full";

export const NOTE_IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp"] as const;
export type NoteImageType = (typeof NOTE_IMAGE_TYPES)[number];

export const NOTE_IMAGE_MAX_BYTES = uploadMaxBytes();
export const NOTE_IMAGE_MAX_LABEL = uploadMaxLabel();
export const NOTE_IMAGE_LIBRARY_MAX = ACCRED_MAX_LOGOS;
export const NOTE_IMAGE_ESTIMATE_MAX = ACCRED_MAX_LOGOS;
/** Estimate-only uploads, four libraries' worth of the same cap. */
export const NOTE_IMAGE_ONE_OFF_MAX = ACCRED_MAX_LOGOS * 4;
export const NOTE_IMAGE_LONG_EDGE = 2000;
export const NOTE_IMAGE_THUMB_EDGE = 320;
/** Printed badge box is 48px. Two times that keeps the mark sharp and small. */
export const NOTE_BADGE_EDGE = 192;

export const NOTE_IMAGE_NAME_MAX = 80;
export const NOTE_IMAGE_TAGS_MAX = 120;
export const NOTE_IMAGE_CAPTION_MAX = 200;

export function sniffNoteImageType(buf: Uint8Array): NoteImageType | null {
  if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return "image/png";
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "image/jpeg";
  if (
    buf.length >= 12 &&
    buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46 &&
    buf[8] === 0x57 && buf[9] === 0x45 && buf[10] === 0x42 && buf[11] === 0x50
  ) {
    return "image/webp";
  }
  return null;
}

/** Server check. The browser-sent type is not trusted. */
export function validateNoteImageUpload(buf: Uint8Array): NoteImageType {
  if (buf.length === 0) throw new Error("That file is empty.");
  if (buf.length > NOTE_IMAGE_MAX_BYTES) {
    throw new Error(`Image is over ${NOTE_IMAGE_MAX_LABEL}. Use a smaller image.`);
  }
  const type = sniffNoteImageType(buf);
  if (!type) throw new Error("Use a PNG, JPG, or WebP image.");
  return type;
}

export function noteImageCountOk(count: number, max: number): boolean {
  return count < max;
}

export function cleanNoteImageName(raw: string): string {
  const base = String(raw ?? "")
    .replace(/[/\\]/g, "")
    .replace(/\.[a-z0-9]{2,5}$/i, "")
    .replace(/[\u0000-\u001f]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, NOTE_IMAGE_NAME_MAX);
  return base || "Image";
}

export function cleanNoteImageTags(raw: string): string {
  return String(raw ?? "")
    .replace(/[\u0000-\u001f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, NOTE_IMAGE_TAGS_MAX);
}

export function cleanNoteImageCaption(raw: string): string {
  return String(raw ?? "")
    .replace(/[\u0000-\u001f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, NOTE_IMAGE_CAPTION_MAX);
}

/** Library search matches the name or any tag. Blank shows the whole library. */
export function noteImageMatches(image: { name: string; tags: string }, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  const hay = `${image.name} ${image.tags}`.toLowerCase();
  return q.split(/\s+/).every((word) => hay.includes(word));
}

export function noteImageUrl(id: number, kind: "full" | "thumb" = "full"): string {
  return `/api/note-image?id=${id}&kind=${kind}`;
}

/** Longest side after a downscale. Never enlarges. */
export function fittedEdge(width: number, height: number, maxEdge: number): { width: number; height: number } {
  const w = Math.max(1, Math.floor(width));
  const h = Math.max(1, Math.floor(height));
  const edge = Math.max(w, h);
  if (!(maxEdge > 0) || edge <= maxEdge) return { width: w, height: h };
  const scale = maxEdge / edge;
  return {
    width: Math.max(1, Math.round(w * scale)),
    height: Math.max(1, Math.round(h * scale)),
  };
}
