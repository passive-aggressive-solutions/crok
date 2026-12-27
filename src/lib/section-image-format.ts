/**
 * Section images accept more than the note library. PNG, JPG, and WebP stay
 * on the note path. GIF uses the first frame. BMP and TIFF are turned into
 * PNG so the proposal prints in a browser. SVG is stored only after the
 * script, event, and external-reference markup is removed.
 */
import { inflateSync } from "node:zlib";
import {
  NOTE_IMAGE_LONG_EDGE,
  NOTE_IMAGE_MAX_BYTES,
  NOTE_IMAGE_MAX_LABEL,
  NOTE_IMAGE_THUMB_EDGE,
  sniffNoteImageType,
} from "./note-image-core.ts";
import { encodeRaster, prepareNoteImage, scaleRaster, type PreparedNoteImage, type Raster } from "./note-image-process.ts";

export type SectionImageKind = "png" | "jpeg" | "webp" | "gif" | "bmp" | "tiff" | "svg";

const FORMAT_ERROR = "Use a PNG, JPG, WebP, GIF, BMP, TIFF, or SVG image.";
const TIFF_SAVE = "Save that TIFF as a PNG.";
const IMAGE_TOO_LARGE = "That image is too large. Use a smaller one.";
const MAX_EDGE = 16_000;
const MAX_PIXELS = 24_000_000;

export type PreparedSectionImage = PreparedNoteImage | {
  contentType: "image/svg+xml" | "image/webp";
  bytes: Buffer;
  thumbType: "image/svg+xml" | "image/webp";
  thumb: Buffer;
  width: number;
  height: number;
};

function u16(buf: Uint8Array, offset: number): number {
  return (buf[offset] ?? 0) | ((buf[offset + 1] ?? 0) << 8);
}

function u32(buf: Uint8Array, offset: number): number {
  return (
    (buf[offset] ?? 0) |
    ((buf[offset + 1] ?? 0) << 8) |
    ((buf[offset + 2] ?? 0) << 16) |
    ((buf[offset + 3] ?? 0) << 24)
  ) >>> 0;
}

function i32(buf: Uint8Array, offset: number): number {
  const value = u32(buf, offset);
  return value > 0x7fffffff ? value - 0x100000000 : value;
}

function assertPixels(width: number, height: number) {
  if (!(width > 0) || !(height > 0) || width > MAX_EDGE || height > MAX_EDGE || width * height > MAX_PIXELS) {
    throw new Error(IMAGE_TOO_LARGE);
  }
}

export function sniffSectionImage(buf: Uint8Array): SectionImageKind | null {
  const note = sniffNoteImageType(buf);
  if (note === "image/png") return "png";
  if (note === "image/jpeg") return "jpeg";
  if (note === "image/webp") return "webp";
  if (buf.length >= 6 && buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x38) return "gif";
  if (buf.length >= 2 && buf[0] === 0x42 && buf[1] === 0x4d) return "bmp";
  if (buf.length >= 4) {
    const le = buf[0] === 0x49 && buf[1] === 0x49 && buf[2] === 42 && buf[3] === 0;
    const be = buf[0] === 0x4d && buf[1] === 0x4d && buf[2] === 0 && buf[3] === 42;
    if (le || be) return "tiff";
  }
  const head = new TextDecoder("utf-8", { fatal: false }).decode(buf.subarray(0, Math.min(buf.length, 240))).trim();
  if (/^(?:<\?xml[\s\S]*?\?>\s*)?<svg[\s>]/i.test(head)) return "svg";
  return null;
}

function rasterOf(kind: SectionImageKind, buf: Uint8Array): Raster {
  if (kind === "gif") return decodeGif(buf);
  if (kind === "bmp") return decodeBmp(buf);
  if (kind === "tiff") return decodeTiff(buf);
  throw new Error(FORMAT_ERROR);
}

async function fromRaster(raster: Raster): Promise<PreparedNoteImage> {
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

/** Bytes the proposal can print. BMP, TIFF, and GIF become PNG or JPEG. */
export async function prepareSectionImage(buf: Uint8Array): Promise<PreparedSectionImage> {
  if (buf.length === 0) throw new Error("That file is empty.");
  if (buf.length > NOTE_IMAGE_MAX_BYTES) {
    throw new Error(`Image is over ${NOTE_IMAGE_MAX_LABEL}. Use a smaller image.`);
  }
  const kind = sniffSectionImage(buf);
  if (!kind) throw new Error(FORMAT_ERROR);
  if (kind === "svg") {
    const clean = sanitizeSectionSvg(new TextDecoder("utf-8", { fatal: false }).decode(buf));
    const bytes = Buffer.from(clean.svg, "utf8");
    return {
      contentType: "image/svg+xml",
      bytes,
      thumbType: "image/svg+xml",
      thumb: bytes,
      width: clean.width,
      height: clean.height,
    };
  }
  if (kind === "png" || kind === "jpeg") {
    return prepareNoteImage(buf, kind === "jpeg" ? "image/jpeg" : "image/png");
  }
  if (kind === "webp") return prepareWebp(buf);
  return fromRaster(rasterOf(kind, buf));
}

/** Prefer a re-encoded PNG or JPEG. Keep the WebP when the converter is not there. */
async function prepareWebp(buf: Uint8Array): Promise<PreparedSectionImage> {
  try {
    return await prepareNoteImage(buf, "image/webp");
  } catch {
    const size = webpSize(buf);
    if (!size) throw new Error("Save the WebP as a PNG or JPG.");
    const bytes = Buffer.from(buf);
    return {
      contentType: "image/webp",
      bytes,
      thumbType: "image/webp",
      thumb: bytes,
      width: size.width,
      height: size.height,
    };
  }
}

function webpSize(buf: Uint8Array): { width: number; height: number } | null {
  if (buf.length < 16) return null;
  if (String.fromCharCode(buf[0]!, buf[1]!, buf[2]!, buf[3]!) !== "RIFF") return null;
  if (String.fromCharCode(buf[8]!, buf[9]!, buf[10]!, buf[11]!) !== "WEBP") return null;
  let p = 12;
  while (p + 8 <= buf.length) {
    const tag = String.fromCharCode(buf[p]!, buf[p + 1]!, buf[p + 2]!, buf[p + 3]!);
    const size = u32(buf, p + 4);
    const data = p + 8;
    if (tag === "VP8X" && data + 10 <= buf.length) {
      const width = 1 + ((buf[data + 4] ?? 0) | ((buf[data + 5] ?? 0) << 8) | ((buf[data + 6] ?? 0) << 16));
      const height = 1 + ((buf[data + 7] ?? 0) | ((buf[data + 8] ?? 0) << 8) | ((buf[data + 9] ?? 0) << 16));
      return { width, height };
    }
    if (tag === "VP8 " && data + 10 <= buf.length && buf[data + 3] === 0x9d && buf[data + 4] === 0x01 && buf[data + 5] === 0x2a) {
      return {
        width: ((buf[data + 6] ?? 0) | ((buf[data + 7] ?? 0) << 8)) & 0x3fff,
        height: ((buf[data + 8] ?? 0) | ((buf[data + 9] ?? 0) << 8)) & 0x3fff,
      };
    }
    if (tag === "VP8L" && data + 5 <= buf.length && buf[data] === 0x2f) {
      const bits = (buf[data + 1] ?? 0) | ((buf[data + 2] ?? 0) << 8) | ((buf[data + 3] ?? 0) << 16) | ((buf[data + 4] ?? 0) << 24);
      return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
    }
    const step = 8 + size + (size & 1);
    if (step <= 0) break;
    p += step;
  }
  return null;
}

export function sanitizeSectionSvg(source: string): { svg: string; width: number; height: number } {
  let text = source.replace(/^\uFEFF/, "").replace(/<\?xml[\s\S]*?\?>/gi, "").replace(/<!DOCTYPE[\s\S]*?>/gi, "").trim();
  if (!/^<svg[\s>]/i.test(text)) throw new Error(FORMAT_ERROR);
  text = text.replace(/<script\b[\s\S]*?<\/script>/gi, "");
  text = text.replace(/<script\b[^>]*\/?>/gi, "");
  text = text.replace(/<foreignObject\b[\s\S]*?<\/foreignObject>/gi, "");
  text = text.replace(/<foreignObject\b[^>]*\/?>/gi, "");
  text = text.replace(/<iframe\b[\s\S]*?<\/iframe>/gi, "");
  text = text.replace(/<embed\b[^>]*>/gi, "");
  text = text.replace(/<object\b[\s\S]*?<\/object>/gi, "");
  text = text.replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, "");
  text = text.replace(/\s(?:xlink:href|href|src)\s*=\s*("|\')([\s\S]*?)\1/gi, (match, _q: string, url: string) => {
    const value = String(url).trim();
    return value.startsWith("#") && !/javascript/i.test(value) ? match : "";
  });
  text = text.replace(/url\(\s*(['"]?)(?!#)[^)]+\1\s*\)/gi, "none");
  text = text.replace(/javascript\s*:/gi, "");
  if (/<script|<foreignObject|\son[a-z]+\s*=|javascript\s*:/i.test(text)) {
    throw new Error("That SVG could not be made safe.");
  }
  const size = svgSize(text);
  assertPixels(size.width, size.height);
  return { svg: text, width: size.width, height: size.height };
}

function svgSize(svg: string): { width: number; height: number } {
  const box = svg.match(/viewBox\s*=\s*["']\s*[-\d.]+\s+[-\d.]+\s+([-\d.]+)\s+([-\d.]+)/i);
  const widthAttr = svg.match(/\bwidth\s*=\s*["']\s*([\d.]+)/i);
  const heightAttr = svg.match(/\bheight\s*=\s*["']\s*([\d.]+)/i);
  const width = Math.round(Number(widthAttr?.[1] ?? box?.[1] ?? 0));
  const height = Math.round(Number(heightAttr?.[1] ?? box?.[2] ?? 0));
  if (!(width > 0) || !(height > 0)) return { width: 1000, height: 1000 };
  return { width, height };
}

function decodeGif(buf: Uint8Array): Raster {
  if (buf.length < 13 || sniffSectionImage(buf) !== "gif") throw new Error(FORMAT_ERROR);
  const packed = buf[10] ?? 0;
  let p = 13;
  let global: Uint8Array | null = null;
  if (packed & 0x80) {
    const size = 3 * (1 << ((packed & 7) + 1));
    global = buf.subarray(p, p + size);
    p += size;
  }
  while (p < buf.length) {
    const marker = buf[p++] ?? 0;
    if (marker === 0x3b) break;
    if (marker === 0x21) {
      p += 1;
      while (p < buf.length) {
        const n = buf[p++] ?? 0;
        if (!n) break;
        p += n;
      }
      continue;
    }
    if (marker !== 0x2c) throw new Error("That GIF could not be read.");
    const left = u16(buf, p);
    const top = u16(buf, p + 2);
    const width = u16(buf, p + 4);
    const height = u16(buf, p + 6);
    const flags = buf[p + 8] ?? 0;
    p += 9;
    assertPixels(width, height);
    let palette = global;
    if (flags & 0x80) {
      const size = 3 * (1 << ((flags & 7) + 1));
      palette = buf.subarray(p, p + size);
      p += size;
    }
    if (!palette) throw new Error("That GIF could not be read.");
    const minCode = buf[p++] ?? 0;
    const bytes: number[] = [];
    while (p < buf.length) {
      const n = buf[p++] ?? 0;
      if (!n) break;
      for (let i = 0; i < n && p < buf.length; i += 1) bytes.push(buf[p++] ?? 0);
    }
    const indexes = gifLzw(bytes, minCode, width * height);
    const rgba = new Uint8Array(width * height * 4);
    const order = gifRows(height, (flags & 0x40) !== 0);
    for (let i = 0; i < order.length; i += 1) {
      const y = order[i]!;
      for (let x = 0; x < width; x += 1) {
        const color = indexes[i * width + x] ?? 0;
        const at = (color * 3) % palette.length;
        const dest = (y * width + x) * 4;
        rgba[dest] = palette[at] ?? 0;
        rgba[dest + 1] = palette[at + 1] ?? 0;
        rgba[dest + 2] = palette[at + 2] ?? 0;
        rgba[dest + 3] = 255;
      }
    }
    if (left || top) {
      /* The first frame is what prints. Its own box is the picture. */
    }
    return { width, height, rgba };
  }
  throw new Error("That GIF could not be read.");
}

function gifRows(height: number, interlace: boolean): number[] {
  if (!interlace) return Array.from({ length: height }, (_, i) => i);
  const rows: number[] = [];
  for (const [start, step] of [[0, 8], [4, 8], [2, 4], [1, 2]] as const) {
    for (let y = start; y < height; y += step) rows.push(y);
  }
  return rows;
}

function gifLzw(data: number[], minSize: number, expected: number): number[] {
  const out: number[] = [];
  let bit = 0;
  const read = (n: number) => {
    let value = 0;
    for (let i = 0; i < n; i += 1) {
      const byte = data[bit >> 3];
      if (byte == null) return -1;
      value |= ((byte >> (bit & 7)) & 1) << i;
      bit += 1;
    }
    return value;
  };
  const clear = 1 << minSize;
  const eoi = clear + 1;
  let size = minSize + 1;
  let next = eoi + 1;
  let dict: number[][] = [];
  const reset = () => {
    dict = [];
    for (let i = 0; i < clear; i += 1) dict[i] = [i];
    next = eoi + 1;
    size = minSize + 1;
  };
  reset();
  let prev: number[] | null = null;
  while (out.length < expected) {
    const code = read(size);
    if (code < 0 || code === eoi) break;
    if (code === clear) {
      reset();
      prev = null;
      continue;
    }
    let entry = dict[code];
    if (!entry) {
      if (!prev || code !== next) break;
      entry = prev.concat(prev[0] ?? 0);
    }
    for (const value of entry) {
      out.push(value);
      if (out.length >= expected) break;
    }
    if (prev && next < 4096) {
      dict[next] = prev.concat(entry[0] ?? 0);
      next += 1;
      if (next === 1 << size && size < 12) size += 1;
    }
    prev = entry;
  }
  return out;
}

function decodeBmp(buf: Uint8Array): Raster {
  if (buf.length < 54 || buf[0] !== 0x42 || buf[1] !== 0x4d) throw new Error(FORMAT_ERROR);
  const offset = u32(buf, 10);
  const dib = u32(buf, 14);
  if (dib < 40) throw new Error("Save that BMP as a PNG.");
  const width = i32(buf, 18);
  const signedHeight = i32(buf, 22);
  const height = Math.abs(signedHeight);
  const bpp = u16(buf, 28);
  const compression = u32(buf, 30);
  if (!((bpp === 24 || bpp === 32) && (compression === 0 || compression === 3))) {
    throw new Error("Save that BMP as a PNG.");
  }
  assertPixels(width, height);
  const rgba = new Uint8Array(width * height * 4);
  const stride = Math.ceil((width * bpp) / 32) * 4;
  const bytes = bpp / 8;
  for (let y = 0; y < height; y += 1) {
    const srcY = signedHeight > 0 ? height - 1 - y : y;
    const row = offset + srcY * stride;
    for (let x = 0; x < width; x += 1) {
      const i = row + x * bytes;
      const dest = (y * width + x) * 4;
      rgba[dest] = buf[i + 2] ?? 0;
      rgba[dest + 1] = buf[i + 1] ?? 0;
      rgba[dest + 2] = buf[i] ?? 0;
      rgba[dest + 3] = bpp === 32 && compression === 3 ? (buf[i + 3] ?? 255) : 255;
    }
  }
  return { width, height, rgba };
}

function tiffRead(buf: Uint8Array, offset: number, little: boolean, bytes: number): number {
  let value = 0;
  for (let i = 0; i < bytes; i += 1) {
    const shift = little ? i : bytes - 1 - i;
    value |= (buf[offset + i] ?? 0) << (shift * 8);
  }
  return value >>> 0;
}

type TiffTag = { count: number; values: number[] };

function readTiffTags(buf: Uint8Array, little: boolean): Map<number, TiffTag> {
  const ifd = tiffRead(buf, 4, little, 4);
  if (ifd + 2 > buf.length) throw new Error(TIFF_SAVE);
  const count = tiffRead(buf, ifd, little, 2);
  if (count > 512 || ifd + 2 + count * 12 > buf.length) throw new Error(TIFF_SAVE);
  const tags = new Map<number, TiffTag>();
  for (let i = 0; i < count; i += 1) {
    const at = ifd + 2 + i * 12;
    const tag = tiffRead(buf, at, little, 2);
    const type = tiffRead(buf, at + 2, little, 2);
    const n = tiffRead(buf, at + 4, little, 4);
    const unit = type === 3 ? 2 : type === 4 ? 4 : type === 1 || type === 2 ? 1 : 0;
    if (!unit || n === 0) continue;
    const bytes = unit * n;
    const start = bytes <= 4 ? at + 8 : tiffRead(buf, at + 8, little, 4);
    const cap = tag === 273 || tag === 279 ? 20_000 : 8;
    const take = Math.min(n, cap);
    if (start > buf.length || take * unit > buf.length - start) throw new Error(TIFF_SAVE);
    const values: number[] = [];
    for (let v = 0; v < take; v += 1) values.push(tiffRead(buf, start + v * unit, little, unit));
    tags.set(tag, { count: n, values });
  }
  return tags;
}

function decodeTiff(buf: Uint8Array): Raster {
  const little = buf[0] === 0x49 && buf[1] === 0x49;
  const big = buf[0] === 0x4d && buf[1] === 0x4d;
  if ((!little && !big) || buf.length < 8 || tiffRead(buf, 2, little, 2) !== 42) throw new Error(FORMAT_ERROR);
  const tags = readTiffTags(buf, little);
  if (tags.has(322) || tags.has(323) || tags.has(324) || tags.has(325)) throw new Error(TIFF_SAVE);
  const width = tags.get(256)?.values[0] ?? 0;
  const height = tags.get(257)?.values[0] ?? 0;
  const compression = tags.get(259)?.values[0] ?? 1;
  const photo = tags.get(262)?.values[0] ?? 2;
  const samples = tags.get(277)?.values[0] ?? (photo === 2 ? 3 : 1);
  const predictor = tags.get(317)?.values[0] ?? 1;
  const fillOrder = tags.get(266)?.values[0] ?? 1;
  const planar = tags.get(284)?.values[0] ?? 1;
  const bits = tags.get(258)?.values ?? [];
  assertPixels(width, height);
  if (fillOrder !== 1 || planar !== 1) throw new Error(TIFF_SAVE);
  if (samples !== 1 && samples !== 3 && samples !== 4) throw new Error(TIFF_SAVE);
  if (photo !== 0 && photo !== 1 && photo !== 2) throw new Error(TIFF_SAVE);
  if (predictor !== 1 && predictor !== 2) throw new Error(TIFF_SAVE);
  if (bits.length === 0 || bits.some((bit) => bit !== 8)) throw new Error(TIFF_SAVE);
  if (compression !== 1 && compression !== 5 && compression !== 8 && compression !== 32946 && compression !== 32773) {
    throw new Error(TIFF_SAVE);
  }
  const rowsPerStrip = tags.get(278)?.values[0] || height;
  const offsets = tags.get(273)?.values ?? [];
  const counts = tags.get(279)?.values ?? [];
  const stripCount = Math.ceil(height / rowsPerStrip);
  if (stripCount > 20_000 || offsets.length < stripCount || counts.length < stripCount) throw new Error(TIFF_SAVE);
  const rowBytes = width * samples;
  const raw = new Uint8Array(rowBytes * height);
  let y = 0;
  for (let strip = 0; strip < stripCount; strip += 1) {
    const rows = Math.min(rowsPerStrip, height - y);
    const need = rows * rowBytes;
    const off = offsets[strip] ?? 0;
    const len = counts[strip] ?? 0;
    if (off > buf.length || len > buf.length - off) throw new Error(TIFF_SAVE);
    const slice = buf.subarray(off, off + len);
    const decoded = decodeTiffStrip(slice, compression, need, rows);
    raw.set(decoded.subarray(0, need), y * rowBytes);
    y += rows;
  }
  if (predictor === 2) undoHorizontalPredictor(raw, width, height, samples);
  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i += 1) {
    const dest = i * 4;
    if (samples >= 3) {
      const at = i * samples;
      rgba[dest] = raw[at] ?? 0;
      rgba[dest + 1] = raw[at + 1] ?? 0;
      rgba[dest + 2] = raw[at + 2] ?? 0;
      rgba[dest + 3] = samples === 4 ? (raw[at + 3] ?? 255) : 255;
    } else {
      const gray = raw[i] ?? 0;
      const value = photo === 0 ? 255 - gray : gray;
      rgba[dest] = value;
      rgba[dest + 1] = value;
      rgba[dest + 2] = value;
      rgba[dest + 3] = 255;
    }
  }
  return { width, height, rgba };
}

function decodeTiffStrip(slice: Uint8Array, compression: number, need: number, rows: number): Uint8Array {
  if (compression === 1) {
    if (slice.length > need + rows) throw new Error(IMAGE_TOO_LARGE);
    return slice.subarray(0, Math.min(slice.length, need));
  }
  if (compression === 32773) return unpackBits(slice, need);
  if (compression === 5) return lzwDecode(slice, need);
  return inflateTiff(slice, need);
}

/** zlib wrapper used by compression 8 and 32946. Output cannot exceed the strip. */
function inflateTiff(slice: Uint8Array, need: number): Uint8Array {
  try {
    const inflated = inflateSync(slice, { maxOutputLength: need });
    if (inflated.length > need) throw new Error(IMAGE_TOO_LARGE);
    return inflated;
  } catch (error) {
    if (error instanceof Error && error.message === IMAGE_TOO_LARGE) throw error;
    const code = error instanceof Error && "code" in error ? String((error as { code?: string }).code) : "";
    if (code === "ERR_BUFFER_TOO_LARGE") throw new Error(IMAGE_TOO_LARGE);
    throw new Error(TIFF_SAVE);
  }
}

/**
 * TIFF LZW, MSB first. Clear is 256 and end is 257.
 * The next code is 9 bits until 511, 10 until 1023, 11 until 2047, then 12.
 */
function lzwDecode(src: Uint8Array, expected: number): Uint8Array {
  const out = new Uint8Array(expected);
  let outAt = 0;
  const prefix = new Int32Array(4096);
  const suffix = new Uint8Array(4096);
  const first = new Uint8Array(4096);
  const length = new Uint16Array(4096);
  let nextCode = 258;
  let codeSize = 9;
  const reset = () => {
    for (let i = 0; i < 256; i += 1) {
      prefix[i] = -1;
      suffix[i] = i;
      first[i] = i;
      length[i] = 1;
    }
    nextCode = 258;
    codeSize = 9;
  };
  reset();
  let bitPos = 0;
  const readCode = () => {
    let code = 0;
    const width = codeSize;
    for (let i = 0; i < width; i += 1) {
      const at = bitPos;
      bitPos += 1;
      const byte = src[at >> 3] ?? 0;
      code = (code << 1) | ((byte >> (7 - (at & 7))) & 1);
    }
    return code;
  };
  const writeCode = (code: number) => {
    const len = length[code] ?? 0;
    if (len < 1) throw new Error(TIFF_SAVE);
    if (outAt + len > expected) throw new Error(IMAGE_TOO_LARGE);
    let at = outAt + len;
    let link = code;
    for (let n = 0; n < len; n += 1) {
      if (link < 0) throw new Error(TIFF_SAVE);
      at -= 1;
      out[at] = suffix[link] ?? 0;
      link = prefix[link] ?? -1;
    }
    outAt += len;
  };
  const addSeq = (prev: number, value: number) => {
    if (nextCode > 4095) throw new Error(TIFF_SAVE);
    prefix[nextCode] = prev;
    suffix[nextCode] = value & 255;
    first[nextCode] = first[prev] ?? 0;
    length[nextCode] = ((length[prev] ?? 0) + 1) & 0xffff;
    nextCode += 1;
    if (nextCode === 511 || nextCode === 1023 || nextCode === 2047) codeSize += 1;
  };
  let prev = -1;
  while (bitPos + codeSize <= src.length * 8) {
    const code = readCode();
    if (code === 257) break;
    if (code === 256) {
      reset();
      prev = -1;
      continue;
    }
    if (prev < 0) {
      if (code > 255) throw new Error(TIFF_SAVE);
      writeCode(code);
      prev = code;
      continue;
    }
    if (code < nextCode) {
      writeCode(code);
      addSeq(prev, first[code] ?? 0);
    } else if (code === nextCode) {
      addSeq(prev, first[prev] ?? 0);
      writeCode(code);
    } else {
      throw new Error(TIFF_SAVE);
    }
    prev = code;
  }
  return out;
}

function undoHorizontalPredictor(raw: Uint8Array, width: number, height: number, samples: number) {
  const rowBytes = width * samples;
  for (let y = 0; y < height; y += 1) {
    const row = y * rowBytes;
    for (let x = samples; x < rowBytes; x += 1) {
      raw[row + x] = ((raw[row + x] ?? 0) + (raw[row + x - samples] ?? 0)) & 255;
    }
  }
}

function unpackBits(src: Uint8Array, expected: number): Uint8Array {
  const out = new Uint8Array(expected);
  let at = 0;
  let i = 0;
  while (i < src.length && at < expected) {
    const n = src[i] ?? 0;
    i += 1;
    if (n <= 127) {
      const count = n + 1;
      out.set(src.subarray(i, i + count), at);
      i += count;
      at += count;
    } else if (n !== 128) {
      const count = 257 - n;
      const value = src[i] ?? 0;
      i += 1;
      out.fill(value, at, at + count);
      at += count;
    }
  }
  return out;
}
