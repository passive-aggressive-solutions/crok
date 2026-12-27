/**
 * Browser-safe check for an .xlsx, .xlsm, or .ods before SheetJS reads it.
 * Same caps as the server zip reader: entry count, per-entry and total uncompressed
 * size, and a hard stop when a deflate entry expands past that size.
 * No node:zlib — this file is imported from the workbook screen.
 */

export const SPREADSHEET_ZIP_LIMITS = {
  entries: 200,
  entryBytes: 24 * 1024 * 1024,
  totalBytes: 24 * 1024 * 1024,
};

/** Local header, empty archive, or spanned marker. SheetJS treats these as a workbook even when the name says .xls. */
export function looksLikeZip(bytes: Uint8Array): boolean {
  if (bytes.length < 4 || bytes[0] !== 0x50 || bytes[1] !== 0x4b) return false;
  const kind = bytes[2];
  const sub = bytes[3];
  return (kind === 0x03 && sub === 0x04) || (kind === 0x05 && sub === 0x06) || (kind === 0x07 && sub === 0x08) || (kind === 0x01 && sub === 0x02);
}

/** A direct workbook upload. A zip of receipts or a QuickBooks export keeps the zip wording. */
export const SPREADSHEET_TOO_LARGE = "That spreadsheet is too large to import.";
const TOO_LARGE = SPREADSHEET_TOO_LARGE;
const TOO_MANY = "That zip has too many files.";

type Limits = { entries: number; entryBytes: number; totalBytes: number };

function u16(buf: Uint8Array, off: number): number {
  return buf[off] | (buf[off + 1] << 8);
}

function u32(buf: Uint8Array, off: number): number {
  return (buf[off] | (buf[off + 1] << 8) | (buf[off + 2] << 16) | (buf[off + 3] << 24)) >>> 0;
}

async function inflateCapped(comp: Uint8Array, room: number): Promise<number> {
  if (typeof DecompressionStream !== "function") throw new Error("That zip uses a compression this import cannot read.");
  const part = comp.buffer.slice(comp.byteOffset, comp.byteOffset + comp.byteLength) as ArrayBuffer;
  const stream = new Blob([part]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
  const reader = stream.getReader();
  let total = 0;
  try {
    while (true) {
      const step = await reader.read();
      if (step.done) break;
      total += step.value.byteLength;
      if (total > room) {
        await reader.cancel();
        throw new Error(TOO_LARGE);
      }
    }
  } catch (err) {
    if (err instanceof Error && err.message === TOO_LARGE) throw err;
    throw new Error(TOO_LARGE);
  }
  return total;
}

/** Reject a workbook zip that would expand past the import caps. Discards the inflated bytes. */
export async function assertSpreadsheetZip(bytes: Uint8Array, limits: Limits = SPREADSHEET_ZIP_LIMITS): Promise<void> {
  let eocd = -1;
  const min = Math.max(0, bytes.length - 22 - 65535);
  for (let i = bytes.length - 22; i >= min; i--) {
    if (u32(bytes, i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("That file is not a zip.");
  const count = u16(bytes, eocd + 10);
  if (count > limits.entries) throw new Error(TOO_MANY);
  let ptr = u32(bytes, eocd + 16);
  let total = 0;
  for (let n = 0; n < count; n++) {
    if (ptr + 46 > bytes.length || u32(bytes, ptr) !== 0x02014b50) break;
    const flags = u16(bytes, ptr + 8);
    const method = u16(bytes, ptr + 10);
    const compSize = u32(bytes, ptr + 20);
    const uncompSize = u32(bytes, ptr + 24);
    const nameLen = u16(bytes, ptr + 28);
    const extraLen = u16(bytes, ptr + 30);
    const commentLen = u16(bytes, ptr + 32);
    const localOff = u32(bytes, ptr + 42);
    const name = new TextDecoder().decode(bytes.subarray(ptr + 46, ptr + 46 + nameLen));
    ptr += 46 + nameLen + extraLen + commentLen;
    if (name.endsWith("/") || (flags & 1) !== 0) continue;
    if (compSize === 0xffffffff || uncompSize === 0xffffffff) throw new Error(TOO_LARGE);
    const room = Math.min(limits.entryBytes, limits.totalBytes - total);
    if (room <= 0 || (uncompSize > 0 && (uncompSize > limits.entryBytes || uncompSize > room))) throw new Error(TOO_LARGE);
    if (localOff + 30 > bytes.length) throw new Error("That file is not a zip.");
    const localNameLen = u16(bytes, localOff + 26);
    const localExtra = u16(bytes, localOff + 28);
    const dataOff = localOff + 30 + localNameLen + localExtra;
    const comp = bytes.subarray(dataOff, Math.min(bytes.length, dataOff + compSize));
    let size = 0;
    if (method === 0) {
      if (comp.length > room) throw new Error(TOO_LARGE);
      size = comp.length;
    } else if (method === 8) {
      size = await inflateCapped(comp, room);
    } else throw new Error("That zip uses a compression this import cannot read.");
    if (size > room) throw new Error(TOO_LARGE);
    total += size;
  }
}
