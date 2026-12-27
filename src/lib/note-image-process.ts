/**
 * Re-encode an upload so the stored file has no EXIF and no side longer than
 * the cap. PNG and JPEG stay in process. WebP is converted with ffmpeg when
 * the host has it, then run through the same scale.
 */
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { deflateSync, inflateSync } from "node:zlib";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { decode as decodeJpeg, encode as encodeJpeg } from "jpeg-js";
import {
  NOTE_BADGE_EDGE,
  NOTE_IMAGE_LONG_EDGE,
  NOTE_IMAGE_THUMB_EDGE,
  type NoteImageType,
  fittedEdge,
} from "./note-image-core.ts";

const execFileAsync = promisify(execFile);

export type Raster = { width: number; height: number; rgba: Uint8Array };

const PNG_SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

function decodePng(buf: Uint8Array): Raster {
  for (let i = 0; i < PNG_SIG.length; i += 1) {
    if (buf[i] !== PNG_SIG[i]) throw new Error("Use a PNG, JPG, or WebP image.");
  }
  let offset = 8;
  let width = 0;
  let height = 0;
  let color = -1;
  let depth = 0;
  const idat: Uint8Array[] = [];
  while (offset + 8 <= buf.length) {
    const length = (buf[offset]! << 24) | (buf[offset + 1]! << 16) | (buf[offset + 2]! << 8) | buf[offset + 3]!;
    const type = String.fromCharCode(buf[offset + 4]!, buf[offset + 5]!, buf[offset + 6]!, buf[offset + 7]!);
    const start = offset + 8;
    const end = start + length;
    if (end + 4 > buf.length) throw new Error("That image could not be read.");
    const data = buf.subarray(start, end);
    if (type === "IHDR") {
      width = (data[0]! << 24) | (data[1]! << 16) | (data[2]! << 8) | data[3]!;
      height = (data[4]! << 24) | (data[5]! << 16) | (data[6]! << 8) | data[7]!;
      depth = data[8]!;
      color = data[9]!;
      if (data[12] !== 0) throw new Error("Save the image without interlacing.");
    } else if (type === "IDAT") {
      idat.push(data);
    } else if (type === "IEND") {
      break;
    }
    offset = end + 4;
  }
  if (!(width > 0) || !(height > 0) || depth !== 8 || color < 0) {
    throw new Error("Save the image as an 8-bit PNG, JPG, or WebP.");
  }
  const channels = color === 6 ? 4 : color === 2 ? 3 : color === 4 ? 2 : color === 0 ? 1 : 0;
  if (!channels) throw new Error("Save the image as an 8-bit PNG, JPG, or WebP.");
  const packed = new Uint8Array(idat.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of idat) {
    packed.set(part, at);
    at += part.length;
  }
  const raw = inflateSync(packed);
  const stride = width * channels;
  const rgba = new Uint8Array(width * height * 4);
  let src = 0;
  let prev = new Uint8Array(stride);
  for (let y = 0; y < height; y += 1) {
    const filter = raw[src] ?? 0;
    src += 1;
    const row = raw.subarray(src, src + stride);
    src += stride;
    const cur = new Uint8Array(stride);
    for (let x = 0; x < stride; x += 1) {
      const left = x >= channels ? cur[x - channels]! : 0;
      const up = prev[x]!;
      const upLeft = x >= channels ? prev[x - channels]! : 0;
      const v = row[x]!;
      let out = v;
      if (filter === 1) out = (v + left) & 255;
      else if (filter === 2) out = (v + up) & 255;
      else if (filter === 3) out = (v + Math.floor((left + up) / 2)) & 255;
      else if (filter === 4) out = (v + paeth(left, up, upLeft)) & 255;
      else if (filter !== 0) throw new Error("That image could not be read.");
      cur[x] = out;
    }
    for (let x = 0; x < width; x += 1) {
      const i = (y * width + x) * 4;
      const o = x * channels;
      if (channels === 4) {
        rgba[i] = cur[o]!;
        rgba[i + 1] = cur[o + 1]!;
        rgba[i + 2] = cur[o + 2]!;
        rgba[i + 3] = cur[o + 3]!;
      } else if (channels === 3) {
        rgba[i] = cur[o]!;
        rgba[i + 1] = cur[o + 1]!;
        rgba[i + 2] = cur[o + 2]!;
        rgba[i + 3] = 255;
      } else if (channels === 2) {
        rgba[i] = rgba[i + 1] = rgba[i + 2] = cur[o]!;
        rgba[i + 3] = cur[o + 1]!;
      } else {
        rgba[i] = rgba[i + 1] = rgba[i + 2] = cur[o]!;
        rgba[i + 3] = 255;
      }
    }
    prev = cur;
  }
  return { width, height, rgba };
}

function crc32(buf: Uint8Array): number {
  let c = ~0;
  for (let i = 0; i < buf.length; i += 1) {
    c ^= buf[i]!;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  return ~c >>> 0;
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  out[4] = type.charCodeAt(0);
  out[5] = type.charCodeAt(1);
  out[6] = type.charCodeAt(2);
  out[7] = type.charCodeAt(3);
  out.set(data, 8);
  const crc = crc32(out.subarray(4, 8 + data.length));
  view.setUint32(8 + data.length, crc);
  return out;
}

export function encodePng(raster: Raster): Uint8Array {
  const { width, height, rgba } = raster;
  const raw = new Uint8Array((width * 4 + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const row = y * (width * 4 + 1);
    raw[row] = 0;
    raw.set(rgba.subarray(y * width * 4, (y + 1) * width * 4), row + 1);
  }
  const ihdr = new Uint8Array(13);
  const view = new DataView(ihdr.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const zipped = deflateSync(raw);
  const parts = [
    new Uint8Array(PNG_SIG),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", zipped),
    pngChunk("IEND", new Uint8Array(0)),
  ];
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

export function scaleRaster(src: Raster, maxEdge: number): Raster {
  const fit = fittedEdge(src.width, src.height, maxEdge);
  if (fit.width === src.width && fit.height === src.height) return src;
  const rgba = new Uint8Array(fit.width * fit.height * 4);
  for (let y = 0; y < fit.height; y += 1) {
    const sy = (y + 0.5) * src.height / fit.height - 0.5;
    const y0 = Math.max(0, Math.floor(sy));
    const y1 = Math.min(src.height - 1, y0 + 1);
    const fy = sy - y0;
    for (let x = 0; x < fit.width; x += 1) {
      const sx = (x + 0.5) * src.width / fit.width - 0.5;
      const x0 = Math.max(0, Math.floor(sx));
      const x1 = Math.min(src.width - 1, x0 + 1);
      const fx = sx - x0;
      const i = (y * fit.width + x) * 4;
      for (let c = 0; c < 4; c += 1) {
        const p00 = src.rgba[(y0 * src.width + x0) * 4 + c]!;
        const p10 = src.rgba[(y0 * src.width + x1) * 4 + c]!;
        const p01 = src.rgba[(y1 * src.width + x0) * 4 + c]!;
        const p11 = src.rgba[(y1 * src.width + x1) * 4 + c]!;
        const top = p00 + (p10 - p00) * fx;
        const bot = p01 + (p11 - p01) * fx;
        rgba[i + c] = Math.max(0, Math.min(255, Math.round(top + (bot - top) * fy)));
      }
    }
  }
  return { width: fit.width, height: fit.height, rgba };
}

function hasAlpha(raster: Raster): boolean {
  for (let i = 3; i < raster.rgba.length; i += 4) {
    if (raster.rgba[i]! < 250) return true;
  }
  return false;
}

function encodeJpegRaster(raster: Raster, quality: number): Uint8Array {
  const encoded = encodeJpeg({ data: raster.rgba, width: raster.width, height: raster.height }, quality);
  return encoded.data;
}

export function encodeRaster(raster: Raster, quality = 80): { type: "image/png" | "image/jpeg"; bytes: Uint8Array } {
  if (hasAlpha(raster)) return { type: "image/png", bytes: encodePng(raster) };
  return { type: "image/jpeg", bytes: encodeJpegRaster(raster, quality) };
}

async function webpToPng(buf: Uint8Array): Promise<Uint8Array> {
  const dir = await mkdtemp(join(tmpdir(), "crok-note-"));
  try {
    const src = join(dir, "in.webp");
    const dest = join(dir, "out.png");
    await writeFile(src, buf);
    await execFileAsync("ffmpeg", ["-y", "-i", src, "-frames:v", "1", dest], { timeout: 20_000 });
    return new Uint8Array(await readFile(dest));
  } catch {
    throw new Error("Save the WebP as a PNG or JPG.");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export async function decodeNoteImage(buf: Uint8Array, type: NoteImageType): Promise<Raster> {
  if (type === "image/png") return decodePng(buf);
  if (type === "image/webp") return decodePng(await webpToPng(buf));
  const decoded = decodeJpeg(buf, { useTArray: true, formatAsRGBA: true });
  return { width: decoded.width, height: decoded.height, rgba: decoded.data };
}

export type PreparedNoteImage = {
  contentType: "image/png" | "image/jpeg";
  bytes: Buffer;
  thumbType: "image/png" | "image/jpeg";
  thumb: Buffer;
  width: number;
  height: number;
};

/** Full image at the long-edge cap, plus a thumbnail. Re-encoding drops EXIF. */
export async function prepareNoteImage(buf: Uint8Array, type: NoteImageType): Promise<PreparedNoteImage> {
  const raster = await decodeNoteImage(buf, type);
  const full = scaleRaster(raster, NOTE_IMAGE_LONG_EDGE);
  const thumb = scaleRaster(raster, NOTE_IMAGE_THUMB_EDGE);
  const encoded = encodeRaster(full, 80);
  const small = encodeRaster(thumb, 70);
  return {
    contentType: encoded.type,
    bytes: Buffer.from(encoded.bytes),
    thumbType: small.type,
    thumb: Buffer.from(small.bytes),
    width: full.width,
    height: full.height,
  };
}

/**
 * A footer badge small enough to repeat on every printed page.
 * Falls back to the original bytes when the file cannot be read.
 */
export async function preparePrintBadge(buf: Uint8Array, type: string): Promise<{ contentType: string; bytes: Uint8Array }> {
  const kind = type === "image/png" || type === "image/jpeg" || type === "image/webp" ? type : null;
  if (!kind) return { contentType: type || "application/octet-stream", bytes: buf };
  try {
    const raster = scaleRaster(await decodeNoteImage(buf, kind), NOTE_BADGE_EDGE);
    const encoded = encodeRaster(raster, 62);
    return { contentType: encoded.type, bytes: encoded.bytes };
  } catch {
    return { contentType: type, bytes: buf };
  }
}
