/**
 * One zip entry at a time. Declared sizes are checked before inflate.
 * A link, a `..` path, too many entries, or a ratio past the cap is refused.
 */
import { inflateRawSync } from "node:zlib";
import { safeRelative } from "./import-path.ts";

export class ZipError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ZipError";
  }
}

export type ZipLimits = {
  maxZipBytes: number;
  maxEntries: number;
  maxUncompressed: number;
  maxEntry: number;
  maxRatio: number;
};

export const ZIP_LIMITS: ZipLimits = {
  maxZipBytes: 200 * 1024 * 1024,
  maxEntries: 2000,
  maxUncompressed: 1024 * 1024 * 1024,
  maxEntry: 512 * 1024 * 1024,
  maxRatio: 100,
};

export type ZipMeta = {
  name: string;
  method: number;
  compSize: number;
  uncompSize: number;
  localOffset: number;
  directory: boolean;
};

const LOCAL = 0x04034b50;
const CENTRAL = 0x02014b50;
const EOCD = 0x06054b50;

function need(bytes: Buffer, offset: number, length: number): void {
  if (offset < 0 || length < 0 || offset + length > bytes.length) throw new ZipError("That zip is not a valid archive.");
}

function findEocd(bytes: Buffer): number {
  const min = Math.max(0, bytes.length - 22 - 65535);
  for (let i = bytes.length - 22; i >= min; i -= 1) {
    if (bytes.readUInt32LE(i) === EOCD) return i;
  }
  throw new ZipError("That zip is not a valid archive.");
}

function ratioTooHigh(uncomp: number, comp: number, maxRatio: number): boolean {
  if (uncomp <= 0) return false;
  if (comp <= 0) return true;
  return uncomp / comp > maxRatio;
}

/** Names, sizes, and methods. File bytes stay compressed until readZipEntry. */
export function readZipIndex(bytes: Buffer, limits: ZipLimits = ZIP_LIMITS): ZipMeta[] {
  if (bytes.length > limits.maxZipBytes) throw new ZipError("That zip is over the size limit.");
  if (bytes.length < 22) throw new ZipError("That zip is not a valid archive.");
  const eocd = findEocd(bytes);
  need(bytes, eocd, 22);
  const entries = bytes.readUInt16LE(eocd + 10);
  const cdSize = bytes.readUInt32LE(eocd + 12);
  const cdOffset = bytes.readUInt32LE(eocd + 16);
  if (entries === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    throw new ZipError("That zip is too large to import.");
  }
  if (entries > limits.maxEntries) throw new ZipError("That zip has too many files.");
  need(bytes, cdOffset, cdSize);
  const found: ZipMeta[] = [];
  let cursor = cdOffset;
  const end = cdOffset + cdSize;
  let declared = 0;
  while (cursor + 46 <= end) {
    if (bytes.readUInt32LE(cursor) !== CENTRAL) throw new ZipError("That zip is not a valid archive.");
    const madeBy = bytes.readUInt16LE(cursor + 4);
    const flags = bytes.readUInt16LE(cursor + 8);
    const method = bytes.readUInt16LE(cursor + 10);
    const compSize = bytes.readUInt32LE(cursor + 20);
    const uncompSize = bytes.readUInt32LE(cursor + 24);
    const nameLen = bytes.readUInt16LE(cursor + 28);
    const extraLen = bytes.readUInt16LE(cursor + 30);
    const commentLen = bytes.readUInt16LE(cursor + 32);
    const external = bytes.readUInt32LE(cursor + 38);
    const localOffset = bytes.readUInt32LE(cursor + 42);
    if (compSize === 0xffffffff || uncompSize === 0xffffffff) throw new ZipError("That zip is too large to import.");
    need(bytes, cursor + 46, nameLen);
    const rawName = bytes.subarray(cursor + 46, cursor + 46 + nameLen).toString("utf8");
    if ((flags & 1) !== 0) throw new ZipError("That zip is encrypted. Export it without a password.");
    if (method !== 0 && method !== 8) throw new ZipError("That zip uses a compression this import does not read.");
    const unix = madeBy >> 8 === 3;
    const mode = (external >>> 16) & 0xffff;
    if (unix && (mode & 0o170000) === 0o120000) throw new ZipError("That zip contains a link. Links are not imported.");
    const directory = rawName.endsWith("/") || rawName.endsWith("\\");
    const name = directory ? rawName.replace(/[/\\]+$/, "") : rawName;
    if (name && !safeRelative(name)) throw new ZipError("That file path is not allowed.");
    if (!directory) {
      if (uncompSize > limits.maxEntry) throw new ZipError("That zip expands too far.");
      if (ratioTooHigh(uncompSize, compSize, limits.maxRatio)) throw new ZipError("That zip expands too far.");
      declared += uncompSize;
      if (declared > limits.maxUncompressed) throw new ZipError("That zip expands too far.");
    }
    found.push({ name: directory ? `${name}/` : name, method, compSize, uncompSize, localOffset, directory });
    cursor += 46 + nameLen + extraLen + commentLen;
  }
  if (found.length > limits.maxEntries) throw new ZipError("That zip has too many files.");
  return found;
}

/** Inflate one entry. The cap is the declared size, so a lying header cannot grow past it. */
export function readZipEntry(bytes: Buffer, meta: ZipMeta, limits: ZipLimits = ZIP_LIMITS): Buffer {
  if (meta.directory) return Buffer.alloc(0);
  need(bytes, meta.localOffset, 30);
  if (bytes.readUInt32LE(meta.localOffset) !== LOCAL) throw new ZipError("That zip is not a valid archive.");
  const nameLen = bytes.readUInt16LE(meta.localOffset + 26);
  const extraLen = bytes.readUInt16LE(meta.localOffset + 28);
  const start = meta.localOffset + 30 + nameLen + extraLen;
  need(bytes, start, meta.compSize);
  const data = bytes.subarray(start, start + meta.compSize);
  if (meta.method === 0) {
    if (meta.uncompSize > data.length) throw new ZipError("That zip expands too far.");
    return Buffer.from(data);
  }
  const cap = Math.min(meta.uncompSize + 1, limits.maxEntry + 1);
  let out: Buffer;
  try {
    out = inflateRawSync(data, { maxOutputLength: cap });
  } catch {
    throw new ZipError("That zip expands too far.");
  }
  if (out.length > meta.uncompSize || out.length > limits.maxEntry) throw new ZipError("That zip expands too far.");
  if (ratioTooHigh(out.length, data.length, limits.maxRatio)) throw new ZipError("That zip expands too far.");
  return out;
}
