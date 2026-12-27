/**
 * Phone uploads travel as base64 inside one request.
 * The shop server keeps the 8 MB cap. A file larger than the one-request cap
 * is sent in pieces. HEIC and HEIF are always turned into JPEG so the stored
 * file matches its type.
 */
import { LAZY_LOAD_TIMEOUT_MS, loadWithTimeout } from "./chunk-reload.ts";
import { FILE_MAX_BYTES, FUNCTION_BODY_LIMIT, type UploadLimits } from "./upload-limit.ts";

export { FILE_MAX_BYTES, FUNCTION_BODY_LIMIT };

export function fileToBase64(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const s = String(reader.result ?? "");
      const comma = s.indexOf(",");
      resolve(comma >= 0 ? s.slice(comma + 1) : s);
    };
    reader.onerror = () => reject(new Error("Could not read that file"));
    reader.readAsDataURL(file);
  });
}

const POST_OVERHEAD = 2_048;

/** Same piece size the bid packet upload already uses. Base64 stays near 1.6 MB. */
export const UPLOAD_CHUNK_BYTES = 1_200_000;

export function base64Length(bytes: number): number {
  if (bytes <= 0) return 0;
  return Math.ceil(bytes / 3) * 4;
}

/** Approximate request size once the file is base64 inside JSON. */
export function postBodyBytes(binarySize: number): number {
  return base64Length(binarySize) + POST_OVERHEAD;
}

/** A binary whose base64 body stays under one request. */
export function fitsFunctionBody(binarySize: number, requestMax = FILE_MAX_BYTES): boolean {
  return binarySize > 0 && binarySize <= requestMax && postBodyBytes(binarySize) < FUNCTION_BODY_LIMIT;
}

export function uploadChunkCount(size: number): number {
  return Math.max(1, Math.ceil(size / UPLOAD_CHUNK_BYTES));
}

export async function eachUploadChunk(
  file: Blob,
  send: (part: { seq: number; total: number; base64: string }) => Promise<void>,
): Promise<void> {
  const total = uploadChunkCount(file.size);
  for (let seq = 0; seq < total; seq += 1) {
    const end = Math.min(file.size, (seq + 1) * UPLOAD_CHUNK_BYTES);
    const base64 = await fileToBase64(file.slice(seq * UPLOAD_CHUNK_BYTES, end));
    await send({ seq, total, base64 });
  }
}

const PHOTO_EXT = /\.(jpe?g|png|webp|gif|heic|heif|bmp)$/i;

export function isPdfFile(file: { type?: string; name: string }): boolean {
  return file.type === "application/pdf" || /\.pdf$/i.test(file.name);
}

export function isHeicFile(file: { type?: string; name: string }): boolean {
  const type = file.type?.toLowerCase() ?? "";
  if (type === "image/heic" || type === "image/heif" || type === "image/heic-sequence" || type === "image/heif-sequence") {
    return true;
  }
  return /\.hei[cf]s?$/i.test(file.name);
}

export function isPhotoFile(file: { type?: string; name: string }): boolean {
  if (file.type === "image/svg+xml") return false;
  if (file.type?.startsWith("image/")) return true;
  return PHOTO_EXT.test(file.name);
}

export type ShelfPlan = "send" | "shrink" | "chunk" | "reject";

const DEFAULT_LIMITS: UploadLimits = { requestMax: FILE_MAX_BYTES, fileMax: FILE_MAX_BYTES };

/** What to do before posting. HEIC always becomes JPEG. Large PDFs go in pieces. */
export function shelfPostPlan(file: { size: number; type?: string; name: string }, limits: UploadLimits = DEFAULT_LIMITS): ShelfPlan {
  if (file.size <= 0) return "reject";
  if (isHeicFile(file)) return "shrink";
  if (isPhotoFile(file) && file.size > limits.requestMax) return "shrink";
  if (file.size > limits.fileMax) return "reject";
  if (file.size <= limits.requestMax) return "send";
  return "chunk";
}

export function shelfRejectMessage(file: { size: number; type?: string; name: string }, limits: UploadLimits = DEFAULT_LIMITS): string {
  if (file.size <= 0) return `${file.name || "That file"} is empty.`;
  const mb = (file.size / (1024 * 1024)).toFixed(1);
  const cap = Math.round(limits.fileMax / (1024 * 1024));
  if (isPdfFile(file)) {
    return `${file.name} is ${mb} MB. Receipts and shelf files stay under ${cap} MB.`;
  }
  return `${file.name} is ${mb} MB. Files stay under ${cap} MB. Photos are reduced automatically.`;
}

/**
 * JPEG EXIF orientation (1–8). Missing or not a JPEG is 1 (already upright).
 * The tag is the one phones write when the sensor is sideways.
 */
export function jpegOrientation(bytes: Uint8Array): number {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return 1;
  let i = 2;
  while (i + 4 < bytes.length) {
    if (bytes[i] !== 0xff) return 1;
    const marker = bytes[i + 1];
    if (marker === 0xd9) return 1;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      i += 2;
      continue;
    }
    const len = (bytes[i + 2] << 8) | bytes[i + 3];
    if (len < 2 || i + 2 + len > bytes.length) return 1;
    if (marker === 0xe1) {
      const found = exifOrientation(bytes.subarray(i + 4, i + 2 + len));
      if (found) return found;
    }
    i += 2 + len;
  }
  return 1;
}

function exifOrientation(app1: Uint8Array): number | null {
  if (app1.length < 14) return null;
  if (app1[0] !== 0x45 || app1[1] !== 0x78 || app1[2] !== 0x69 || app1[3] !== 0x66 || app1[4] !== 0 || app1[5] !== 0) {
    return null;
  }
  const tiff = app1.subarray(6);
  const le = tiff[0] === 0x49 && tiff[1] === 0x49;
  const be = tiff[0] === 0x4d && tiff[1] === 0x4d;
  if (!le && !be) return null;
  const u16 = (o: number) => (le ? tiff[o] | (tiff[o + 1] << 8) : (tiff[o] << 8) | tiff[o + 1]);
  const u32 = (o: number) =>
    le
      ? (tiff[o] | (tiff[o + 1] << 8) | (tiff[o + 2] << 16) | (tiff[o + 3] << 24)) >>> 0
      : ((tiff[o] << 24) | (tiff[o + 1] << 16) | (tiff[o + 2] << 8) | tiff[o + 3]) >>> 0;
  if (u16(2) !== 42) return null;
  let offset = u32(4);
  for (let guard = 0; guard < 8 && offset + 2 <= tiff.length; guard += 1) {
    const count = u16(offset);
    offset += 2;
    for (let n = 0; n < count; n += 1) {
      const entry = offset + n * 12;
      if (entry + 12 > tiff.length) return null;
      if (u16(entry) !== 0x0112) continue;
      const value = u16(entry + 8);
      return value >= 1 && value <= 8 ? value : 1;
    }
    offset += count * 12;
    if (offset + 4 > tiff.length) return null;
    const next = u32(offset);
    if (!next) return null;
    offset = next;
  }
  return null;
}

export type OrientedDraw = {
  width: number;
  height: number;
  drawWidth: number;
  drawHeight: number;
  /** ctx.setTransform(a, b, c, d, e, f) before drawImage of the raw pixels. */
  transform: [number, number, number, number, number, number];
};

/**
 * Canvas size and transform that bakes EXIF orientation into the pixels
 * and keeps the long edge at or under maxEdge. Orientation 1 is upright.
 * 5–8 swap width and height (phone portrait is usually 6).
 */
export function orientedDraw(orientation: number, srcW: number, srcH: number, maxEdge: number): OrientedDraw {
  const o = orientation >= 2 && orientation <= 8 ? orientation : 1;
  const swap = o >= 5;
  const rawW = Math.max(1, srcW);
  const rawH = Math.max(1, srcH);
  const boxW = swap ? rawH : rawW;
  const boxH = swap ? rawW : rawH;
  const scale = Math.min(1, maxEdge / Math.max(boxW, boxH));
  const width = Math.max(1, Math.round(boxW * scale));
  const height = Math.max(1, Math.round(boxH * scale));
  const drawWidth = Math.max(1, Math.round(rawW * scale));
  const drawHeight = Math.max(1, Math.round(rawH * scale));
  return { width, height, drawWidth, drawHeight, transform: orientTransform(o, width, height) };
}

function orientTransform(o: number, width: number, height: number): OrientedDraw["transform"] {
  switch (o) {
    case 2:
      return [-1, 0, 0, 1, width, 0];
    case 3:
      return [-1, 0, 0, -1, width, height];
    case 4:
      return [1, 0, 0, -1, 0, height];
    case 5:
      return [0, 1, 1, 0, 0, 0];
    case 6:
      return [0, 1, -1, 0, height, 0];
    case 7:
      return [0, -1, -1, 0, height, width];
    case 8:
      return [0, -1, 1, 0, 0, width];
    default:
      return [1, 0, 0, 1, 0, 0];
  }
}

const SHRINK_STEPS = [
  { edge: 2400, quality: 0.82 },
  { edge: 2000, quality: 0.75 },
  { edge: 1600, quality: 0.68 },
  { edge: 1280, quality: 0.62 },
];

export async function prepareShelfUpload(
  file: File,
  limits: UploadLimits = DEFAULT_LIMITS,
): Promise<{ mode: "post" | "chunk"; file: File }> {
  const plan = shelfPostPlan(file, limits);
  if (plan === "reject") throw new Error(shelfRejectMessage(file, limits));
  if (plan === "chunk") return { mode: "chunk", file };
  if (plan === "send") return { mode: "post", file };
  const jpeg = await shrinkImage(file, limits.requestMax);
  if (jpeg.size > limits.requestMax) {
    throw new Error(`${file.name} is still too large after it was reduced. Take the photo again a little farther back.`);
  }
  return { mode: "post", file: jpeg };
}

export async function fileForShelfPost(file: File, limits?: UploadLimits): Promise<File> {
  const ready = await prepareShelfUpload(file, limits);
  if (ready.mode === "chunk") throw new Error(shelfRejectMessage(file, limits));
  return ready.file;
}

async function shrinkImage(file: File, requestMax: number): Promise<File> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const decoded = await loadOriented(file, bytes);
  try {
    for (const step of SHRINK_STEPS) {
      const plan = orientedDraw(decoded.orientation, decoded.width, decoded.height, step.edge);
      const blob = await paintJpeg(decoded.source, plan, step.quality);
      if (blob && blob.size > 0 && blob.size <= requestMax) {
        const name = file.name.replace(/\.[^.]+$/, "") + ".jpg";
        return new File([blob], name, { type: "image/jpeg" });
      }
    }
  } finally {
    decoded.close?.();
  }
  const heic = isHeicFile(file) ? " Export it as a JPEG and try again." : "";
  throw new Error(`${file.name} could not be reduced under the upload limit.${heic}`);
}

type Loaded = {
  source: CanvasImageSource;
  width: number;
  height: number;
  /** 1 when the decoder already applied EXIF. Otherwise the tag we still have to bake in. */
  orientation: number;
  close?: () => void;
};

/** Browser HEIC/HEIF has no decoder in Chromium. Try an open converter before refusing. */
async function heicToJpeg(file: File): Promise<File | null> {
  if (typeof window === "undefined" || !isHeicFile(file)) return null;
  try {
    const { default: heic2any } = await loadWithTimeout(import("heic2any"), LAZY_LOAD_TIMEOUT_MS, "HEIC");
    const out = await heic2any({ blob: file, toType: "image/jpeg", quality: 0.92 });
    const blob = Array.isArray(out) ? out[0] : out;
    if (!(blob instanceof Blob) || blob.size <= 0) return null;
    const name = file.name.replace(/\.[^.]+$/i, "") + ".jpg";
    return new File([blob], name, { type: "image/jpeg", lastModified: file.lastModified });
  } catch {
    return null;
  }
}

async function loadOriented(file: File, bytes: Uint8Array): Promise<Loaded> {
  let source: File = file;
  if (isHeicFile(file)) {
    const jpeg = await heicToJpeg(file);
    if (jpeg) {
      source = jpeg;
      bytes = new Uint8Array(await jpeg.arrayBuffer());
    }
  }
  if (typeof createImageBitmap !== "function") {
    throw new Error(`${file.name} could not be reduced in this browser. Export a smaller JPEG.`);
  }
  try {
    const bitmap = await createImageBitmap(source, { imageOrientation: "from-image" });
    return { source: bitmap, width: bitmap.width, height: bitmap.height, orientation: 1, close: () => bitmap.close() };
  } catch {
    /* Decoder ignored the orientation option, or the first call failed on the option itself. */
  }
  try {
    const bitmap = await createImageBitmap(source, { imageOrientation: "none" });
    return {
      source: bitmap,
      width: bitmap.width,
      height: bitmap.height,
      orientation: jpegOrientation(bytes),
      close: () => bitmap.close(),
    };
  } catch {
    const stillHeic = isHeicFile(source);
    const heic = stillHeic ? " This HEIC photo could not be converted in this browser. Export a JPEG and try again." : "";
    throw new Error(`${file.name} is not a photo the shop can reduce.${heic || " Export a JPEG or PNG."}`);
  }
}

function paintJpeg(source: CanvasImageSource, plan: OrientedDraw, quality: number): Promise<Blob | null> {
  const canvas = document.createElement("canvas");
  canvas.width = plan.width;
  canvas.height = plan.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return Promise.resolve(null);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  const [a, b, c, d, e, f] = plan.transform;
  ctx.setTransform(a, b, c, d, e, f);
  ctx.drawImage(source, 0, 0, plan.drawWidth, plan.drawHeight);
  return new Promise((resolve) => {
    canvas.toBlob((blob) => resolve(blob), "image/jpeg", quality);
  });
}
