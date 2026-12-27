import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { crc32, deflateRawSync } from "node:zlib";
import * as XLSX from "xlsx";
import { prepareAttachment } from "./shared-import-files.ts";
import { readTable } from "./accounting-import-core.ts";
import { parseWorkbook } from "./parse-sheet.ts";
import { ZIP_IMPORT_LIMITS, assertZipWithinCaps, unzip, zipBytes, zipStore } from "./qbo-export-zip.ts";
import { SPREADSHEET_ZIP_LIMITS, assertSpreadsheetZip } from "./spreadsheet-zip.ts";

const tiny = { entries: 4, entryBytes: 64, totalBytes: 80 };

function zipDeflate(files: { name: string; text: string; declared?: number }[]): Uint8Array {
  const parts: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const file of files) {
    const name = Buffer.from(file.name);
    const raw = Buffer.from(file.text);
    const data = deflateRawSync(raw);
    const declared = file.declared ?? raw.length;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(crc32(raw), 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(declared, 22);
    local.writeUInt16LE(name.length, 26);
    parts.push(local, name, data);
    const cen = Buffer.alloc(46);
    cen.writeUInt32LE(0x02014b50, 0);
    cen.writeUInt16LE(20, 4);
    cen.writeUInt16LE(20, 6);
    cen.writeUInt16LE(8, 10);
    cen.writeUInt32LE(crc32(raw), 16);
    cen.writeUInt32LE(data.length, 20);
    cen.writeUInt32LE(declared, 24);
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

describe("import zip limits", () => {
  it("reads a small deflated file and the production caps stay in place", () => {
    const zip = zipDeflate([{ name: "Customers.csv", text: "Customer\nZip Co\n" }]);
    const files = unzip(zip, tiny);
    assert.equal(files.length, 1);
    assert.match(Buffer.from(files[0].bytes).toString("utf8"), /Zip Co/);
    assert.equal(ZIP_IMPORT_LIMITS.entries, 200);
    assert.equal(ZIP_IMPORT_LIMITS.entryBytes, 24 * 1024 * 1024);
    assert.equal(ZIP_IMPORT_LIMITS.totalBytes, 24 * 1024 * 1024);
  });

  it("refuses a declared bomb before inflating it", () => {
    const zip = zipDeflate([{ name: "Customers.csv", text: "hi", declared: 200 * 1024 * 1024 }]);
    assert.throws(() => unzip(zip), /That zip is too large to import/);
  });

  it("stops a deflate bomb whose header lies about the size", () => {
    const zip = zipDeflate([{ name: "note.txt", text: "A".repeat(400), declared: 1 }]);
    assert.throws(() => unzip(zip, tiny), /That zip is too large to import/);
    const hidden = zipDeflate([{ name: "note.txt", text: "B".repeat(400), declared: 0 }]);
    assert.throws(() => unzip(hidden, tiny), /That zip is too large to import/);
  });

  it("caps how many files a zip may hold and the total expanded size", () => {
    const many = zipStore([
      { name: "a.txt", text: "a" },
      { name: "b.txt", text: "b" },
      { name: "c.txt", text: "c" },
    ]);
    assert.throws(() => unzip(many, { ...tiny, entries: 2 }), /That zip has too many files/);
    const wide = zipStore([
      { name: "a.txt", text: "x".repeat(50) },
      { name: "b.txt", text: "y".repeat(50) },
    ]);
    assert.throws(() => unzip(wide, tiny), /That zip is too large to import/);
  });

  it("refuses a resume or receipt zip with the same message", async () => {
    const receipts = zipDeflate([{ name: "evil.pdf", text: "hi", declared: 200 * 1024 * 1024 }]);
    const staged = await prepareAttachment({ kind: "expenses", filename: "receipts.zip", bytes: receipts, rows: [] });
    assert.equal(staged[0]?.problem, "That zip is too large to import.");
    const resumes = await prepareAttachment({
      kind: "candidates",
      filename: "resumes.zip",
      bytes: zipDeflate([{ name: "Ada.pdf", text: "hi", declared: 0xffffffff }]),
      rows: [],
    });
    assert.equal(resumes[0]?.problem, "That zip is too large to import.");
  });

  it("refuses an xlsx whose inner part declares a huge uncompressed size", async () => {
    assert.equal(SPREADSHEET_ZIP_LIMITS.entryBytes, ZIP_IMPORT_LIMITS.entryBytes);
    assert.equal(SPREADSHEET_ZIP_LIMITS.totalBytes, ZIP_IMPORT_LIMITS.totalBytes);
    assert.equal(SPREADSHEET_ZIP_LIMITS.entries, ZIP_IMPORT_LIMITS.entries);
    const inner = zipDeflate([{ name: "xl/sharedStrings.xml", text: "hi", declared: 300 * 1024 * 1024 }]);
    assert.throws(() => assertZipWithinCaps(inner), /That zip is too large to import/);
    assert.throws(() => readTable("Customers.xlsx", inner, "customers"), /That spreadsheet is too large to import/);
    assert.throws(() => readTable("Customers.xlsm", inner, "customers"), /That spreadsheet is too large to import/);
    assert.throws(() => readTable("Customers.xls", inner, "customers"), /This file isn't a readable spreadsheet or CSV/);
    assert.throws(() => readTable("Customers.ods", inner, "customers"), /That spreadsheet is too large to import/);
    const namedXls = zipBytes([{ name: "QuickBooks Online Export_Acme/Customers.xls", bytes: inner }]);
    assert.throws(() => readTable("Export data.zip", namedXls, "customers"), /That zip is too large to import/);
    const outer = zipBytes([{ name: "QuickBooks Online Export_Acme/Customers.xlsx", bytes: inner }]);
    assert.throws(() => readTable("Export data.zip", outer, "customers"), /That zip is too large to import/);
    const lying = zipDeflate([{ name: "xl/sharedStrings.xml", text: "A".repeat(400), declared: 1 }]);
    assert.throws(() => assertZipWithinCaps(lying, tiny), /That zip is too large to import/);
    await assert.rejects(assertSpreadsheetZip(lying, tiny), /That spreadsheet is too large to import/);
    const part = (bytes: Uint8Array) => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
    await assert.rejects(parseWorkbook(new File([part(inner)], "Customers.xlsx")), /That spreadsheet is too large to import/);
    await assert.rejects(parseWorkbook(new File([part(inner)], "Customers.xls")), /That spreadsheet is too large to import/);
    await assert.rejects(parseWorkbook(new File([part(inner)], "Customers.ods")), /That spreadsheet is too large to import/);
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([["Customer"], ["Zip Co"]]), "Customers");
    const ok = new Uint8Array(XLSX.write(book, { type: "buffer", bookType: "xlsx" }) as Buffer);
    assert.equal(readTable("Customers.xlsx", ok, "customers")[1][0], "Zip Co");
    assert.equal((await parseWorkbook(new File([part(ok)], "Customers.xlsx"))).rows[0][0], "Zip Co");
    const biff = new Uint8Array(XLSX.write(book, { type: "buffer", bookType: "xls" }) as Buffer);
    assert.equal(biff[0], 0xd0);
    assert.equal(readTable("Customers.xls", biff, "customers")[1][0], "Zip Co");
    assert.equal((await parseWorkbook(new File([part(biff)], "Customers.xls"))).rows[0][0], "Zip Co");
  });
});
