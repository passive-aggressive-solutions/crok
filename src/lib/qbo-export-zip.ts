/**
 * QuickBooks Online "Export data" zip. The shop uploads the zip as-is.
 * CROK picks the CSV whose name matches the import (Customers.csv, and so on).
 * Stored and deflate entries only. No encryption, no zip64.
 */
import { inflateRawSync } from "node:zlib";
import * as XLSX from "xlsx";
import { looksLikeZip } from "./spreadsheet-zip.ts";

/**
 * Caps applied while reading a zip, before the inflated bytes are kept.
 * A 10 MB upload can expand to gigabytes; the declared size is not trusted.
 */
export const ZIP_IMPORT_LIMITS = {
  entries: 200,
  entryBytes: 24 * 1024 * 1024,
  totalBytes: 24 * 1024 * 1024,
};

const ZIP_TOO_LARGE = "That zip is too large to import.";
const ZIP_TOO_MANY = "That zip has too many files.";

export type ZipFile = { name: string; text: string };

/**
 * List workbooks only, matched on the whole file name.
 * "Customer Balance Detail" must not win over "Customers", and the same for vendors.
 */
const QBO_LISTS: Record<string, string[]> = {
  accounts: ["account list", "chart of accounts", "accounts", "account"],
  vendors: ["vendors", "vendor list", "suppliers", "supplier", "vendor"],
  customers: ["customers", "customer list", "customer"],
  open_ar: ["invoices", "invoice list", "open invoices", "invoice"],
  open_ap: ["bills", "bill list", "open bills", "bill"],
  items: ["products and services", "product and service list", "items", "item list", "products"],
  employees: ["employees", "employee list", "employee"],
  crm_companies: ["customers", "customer list", "customer"],
  crm_contacts: ["customers", "customer list", "customer", "contacts", "contact list"],
  estimate_lines: ["estimates", "estimate list", "estimate"],
  takeoff_lines: ["estimates", "estimate list", "estimate"],
  jobs: ["customers", "customer list", "customer", "jobs", "job list", "projects", "project list"],
  expenses: ["expenses", "expense list", "purchases", "bills"],
};

function baseName(name: string): string {
  return name.split("/").pop()?.split("\\").pop() ?? name;
}

/** "Customers.xlsx" and "Customer Balance Detail.xlsx" stay different names. */
function listStem(name: string): string {
  return baseName(name)
    .replace(/\.(csv|xlsx|xls)$/i, "")
    .replace(/[_]+/g, " ")
    .trim()
    .toLowerCase();
}

/**
 * An .xlsx / .xlsm / .ods is itself a zip. The outer Export data zip can be small
 * while a sheet inside inflates to hundreds of megabytes. Same caps as the outer zip:
 * entry count, per-entry uncompressed size, total uncompressed size, and the inflate
 * cutoff when the header lies about that size.
 */
export function assertZipWithinCaps(bytes: Uint8Array, limits: ZipLimits = ZIP_IMPORT_LIMITS): void {
  unzip(bytes, limits, false);
}

function tableText(name: string, bytes: Uint8Array): string {
  if (/\.csv$/i.test(name) && !looksLikeZip(bytes)) return new TextDecoder("utf-8").decode(bytes);
  if (!/\.(xlsx|xlsm|xls|ods)$/i.test(name) && !looksLikeZip(bytes)) return "";
  if (looksLikeZip(bytes) || /\.(xlsx|xlsm|ods)$/i.test(name)) assertZipWithinCaps(bytes);
  const wb = XLSX.read(bytes, { type: "array", cellDates: false });
  const sheetName = wb.SheetNames[0];
  const sheet = sheetName ? wb.Sheets[sheetName] : undefined;
  if (!sheet) return "";
  return XLSX.utils.sheet_to_csv(sheet);
}

/** The CSV text for this kind, or null when the zip has no matching list file. */
export function csvFromQboZip(bytes: Uint8Array, kind: string): string | null {
  const names = QBO_LISTS[kind];
  if (!names) return null;
  const files = unzip(bytes).filter((f) => /\.(csv|xlsx|xls)$/i.test(baseName(f.name)));
  const hit = names
    .map((name) => files.find((f) => listStem(f.name) === name))
    .find((f) => f != null);
  if (!hit) return null;
  const text = tableText(hit.name, hit.bytes);
  return text.trim() ? text : null;
}

export function unzipText(bytes: Uint8Array): ZipFile[] {
  return unzip(bytes).map((f) => ({ name: f.name, text: new TextDecoder("utf-8").decode(f.bytes) }));
}

type RawZip = { name: string; bytes: Uint8Array };

type ZipLimits = { entries: number; entryBytes: number; totalBytes: number };

export function unzip(bytes: Uint8Array, limits: ZipLimits = ZIP_IMPORT_LIMITS, keep = true): RawZip[] {
  const buf = Buffer.from(bytes);
  let eocd = -1;
  const min = Math.max(0, buf.length - 22 - 65535);
  for (let i = buf.length - 22; i >= min; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("That file is not a zip.");
  const count = buf.readUInt16LE(eocd + 10);
  if (count > limits.entries) throw new Error(ZIP_TOO_MANY);
  let ptr = buf.readUInt32LE(eocd + 16);
  const out: RawZip[] = [];
  let total = 0;
  for (let n = 0; n < count; n++) {
    if (ptr + 46 > buf.length || buf.readUInt32LE(ptr) !== 0x02014b50) break;
    const flags = buf.readUInt16LE(ptr + 8);
    const method = buf.readUInt16LE(ptr + 10);
    const compSize = buf.readUInt32LE(ptr + 20);
    const uncompSize = buf.readUInt32LE(ptr + 24);
    const nameLen = buf.readUInt16LE(ptr + 28);
    const extraLen = buf.readUInt16LE(ptr + 30);
    const commentLen = buf.readUInt16LE(ptr + 32);
    const localOff = buf.readUInt32LE(ptr + 42);
    const name = buf.slice(ptr + 46, ptr + 46 + nameLen).toString("utf8");
    ptr += 46 + nameLen + extraLen + commentLen;
    if (name.endsWith("/") || (flags & 1) !== 0) continue;
    if (compSize === 0xffffffff || uncompSize === 0xffffffff) throw new Error(ZIP_TOO_LARGE);
    const room = Math.min(limits.entryBytes, limits.totalBytes - total);
    if (room <= 0 || (uncompSize > 0 && (uncompSize > limits.entryBytes || uncompSize > room))) {
      throw new Error(ZIP_TOO_LARGE);
    }
    if (localOff + 30 > buf.length) throw new Error("That file is not a zip.");
    const localNameLen = buf.readUInt16LE(localOff + 26);
    const localExtra = buf.readUInt16LE(localOff + 28);
    const dataOff = localOff + 30 + localNameLen + localExtra;
    const comp = buf.subarray(dataOff, Math.min(buf.length, dataOff + compSize));
    let data: Buffer;
    if (method === 0) {
      if (comp.length > room) throw new Error(ZIP_TOO_LARGE);
      data = Buffer.from(comp);
    } else if (method === 8) {
      try {
        data = inflateRawSync(comp, { maxOutputLength: room });
      } catch (err) {
        const code = err && typeof err === "object" && "code" in err ? String((err as { code?: string }).code) : "";
        if (code === "ERR_BUFFER_TOO_LARGE") throw new Error(ZIP_TOO_LARGE);
        throw new Error("That zip uses a compression this import cannot read.");
      }
    } else throw new Error("That zip uses a compression this import cannot read.");
    if (data.length > room) throw new Error(ZIP_TOO_LARGE);
    total += data.length;
    if (keep) out.push({ name, bytes: new Uint8Array(data) });
  }
  return out;
}

/** Test helper: a stored-method zip of UTF-8 files. */
export function zipStore(files: { name: string; text: string }[]): Uint8Array {
  return zipBytes(files.map((f) => ({ name: f.name, bytes: Buffer.from(f.text) })));
}

/** Test helper: a stored-method zip of raw bytes (images, PDFs). */
export function zipBytes(files: { name: string; bytes: Uint8Array }[]): Uint8Array {
  const parts: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const f of files) {
    const name = Buffer.from(f.name);
    const data = Buffer.from(f.bytes);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 8);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    parts.push(local, name, data);
    const cen = Buffer.alloc(46);
    cen.writeUInt32LE(0x02014b50, 0);
    cen.writeUInt16LE(20, 4);
    cen.writeUInt16LE(20, 6);
    cen.writeUInt32LE(data.length, 20);
    cen.writeUInt32LE(data.length, 24);
    cen.writeUInt16LE(name.length, 28);
    cen.writeUInt32LE(offset, 42);
    central.push(cen, name);
    offset += 30 + name.length + data.length;
  }
  const centralBuf = Buffer.concat(central);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...parts, centralBuf, eocd]));
}
