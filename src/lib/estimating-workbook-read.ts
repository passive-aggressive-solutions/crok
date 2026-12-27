/**
 * Read an estimating workbook into a sparse grid.
 * .xlsx is read directly. .xlsb is read with SheetJS and, when formulas did not
 * come through, converted with LibreOffice. Cached formula values stay on the
 * cell. Reconciliation and template hours read that number. A quantity still
 * ignores it when the cell has a formula.
 */
import { performance } from "node:perf_hooks";
import { inflateRawSync } from "node:zlib";
import * as XLSX from "xlsx";
import { ESTIMATING_MAX_BYTES, ESTIMATING_MAX_ROWS, ESTIMATING_MAX_SHEETS, SHEET_INDEX, formulaColumnIndex, type WorkBook, type WorkCell, type WorkSheet } from "./estimating-workbook-core.ts";
import { readXlsxFast, type FastMerge, type FastSheet, type SheetTick } from "./estimating-workbook-xlsx.ts";
import { ImportError } from "./shared-import-meta.ts";

const NS = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";

function localName(tag: string): string {
  const i = tag.lastIndexOf("}");
  return i >= 0 ? tag.slice(i + 1) : tag;
}

/** Repair named-style indexes LibreOffice writes past the style list. Number formats stay. */
export function sanitizeStylesXml(xml: string): { xml: string; fixes: number } {
  const start = xml.indexOf("<");
  const body = start > 0 ? xml.slice(start) : xml;
  const doc = new DOMParserShim(body);
  return { xml: doc.sanitize(), fixes: doc.fixes };
}

class DOMParserShim {
  fixes = 0;
  private readonly xml: string;

  constructor(xml: string) {
    this.xml = xml;
  }

  private block(name: string): { open: string; inner: string; start: number; end: number } | null {
    const re = new RegExp(`<(?:[\\w-]+:)?${name}\\b([^>]*)>([\\s\\S]*?)</(?:[\\w-]+:)?${name}>`);
    const m = re.exec(this.xml);
    if (!m) return null;
    return { open: m[1], inner: m[2], start: m.index, end: m.index + m[0].length };
  }

  sanitize(): string {
    let xml = this.xml;
    const countChildren = (inner: string, child: string) => {
      const re = new RegExp(`<(?:[\\w-]+:)?${child}\\b`, "g");
      return [...inner.matchAll(re)].length;
    };
    const fonts = this.block("fonts");
    const fills = this.block("fills");
    const borders = this.block("borders");
    const styleXfs = this.block("cellStyleXfs");
    const nFont = Math.max(1, fonts ? countChildren(fonts.inner, "font") : 1);
    const nFill = Math.max(1, fills ? countChildren(fills.inner, "fill") : 1);
    const nBorder = Math.max(1, borders ? countChildren(borders.inner, "border") : 1);
    const nStyle = Math.max(1, styleXfs ? countChildren(styleXfs.inner, "xf") : 1);
    const lim: Record<string, number> = { fontId: nFont, fillId: nFill, borderId: nBorder };
    const clampXf = (chunk: string, alsoStyle: boolean) =>
      chunk.replace(/<(?:[\w-]+:)?xf\b[^>]*\/?>/g, (tag) => {
        let next = tag;
        for (const [attr, max] of Object.entries(lim)) {
          const m = new RegExp(`${attr}="(-?\\d+)"`).exec(next);
          if (!m) continue;
          const n = Number(m[1]);
          if (!Number.isInteger(n) || n < 0 || n >= max) {
            next = next.replace(`${attr}="${m[1]}"`, `${attr}="0"`);
            this.fixes += 1;
          }
        }
        if (alsoStyle) {
          const id = /xfId="(-?\d+)"/.exec(next);
          if (id) {
            const n = Number(id[1]);
            if (!Number.isInteger(n) || n < 0 || n >= nStyle) {
              next = next.replace(`xfId="${id[1]}"`, `xfId="0"`);
              this.fixes += 1;
            }
          }
        }
        return next;
      });
    for (const name of ["cellStyleXfs", "cellXfs"]) {
      const block = new RegExp(`(<(?:[\\w-]+:)?${name}\\b[^>]*>)([\\s\\S]*?)(</(?:[\\w-]+:)?${name}>)`).exec(xml);
      if (!block) continue;
      const inner = clampXf(block[2], name === "cellXfs");
      if (inner !== block[2]) xml = xml.slice(0, block.index) + block[1] + inner + block[3] + xml.slice(block.index + block[0].length);
    }
    xml = xml.replace(/(<(?:[\w-]+:)?cellStyles\b[^>]*>)([\s\S]*?)(<\/(?:[\w-]+:)?cellStyles>)/, (_all, open: string, inner: string, close: string) => {
      let kept = 0;
      const next = inner.replace(/<(?:[\w-]+:)?cellStyle\b[^>]*\/>/g, (tag) => {
        const id = /xfId="(-?\d+)"/.exec(tag);
        const n = id ? Number(id[1]) : -1;
        if (!Number.isInteger(n) || n < 0 || n >= nStyle) {
          this.fixes += 1;
          return "";
        }
        kept += 1;
        return tag;
      });
      const opened = open.replace(/count="\d+"/, `count="${kept}"`);
      return opened + next + close;
    });
    void NS;
    return xml;
  }
}

type ZipEntry = { name: string; method: number; data: Buffer };

function u16(buf: Buffer, off: number): number {
  return buf.readUInt16LE(off);
}
function u32(buf: Buffer, off: number): number {
  return buf.readUInt32LE(off);
}

function readZip(bytes: Buffer): ZipEntry[] {
  let eocd = -1;
  const min = Math.max(0, bytes.length - 22 - 65535);
  for (let i = bytes.length - 22; i >= min; i -= 1) {
    if (bytes.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new ImportError("Could not read that workbook.");
  const count = u16(bytes, eocd + 10);
  if (count > 4000) throw new ImportError("That workbook is too large to import.");
  let ptr = u32(bytes, eocd + 16);
  const entries: ZipEntry[] = [];
  let total = 0;
  for (let n = 0; n < count; n += 1) {
    if (ptr + 46 > bytes.length || u32(bytes, ptr) !== 0x02014b50) throw new ImportError("Could not read that workbook.");
    const method = u16(bytes, ptr + 10);
    const compSize = u32(bytes, ptr + 20);
    const nameLen = u16(bytes, ptr + 28);
    const extraLen = u16(bytes, ptr + 30);
    const commentLen = u16(bytes, ptr + 32);
    const localOff = u32(bytes, ptr + 42);
    const name = bytes.subarray(ptr + 46, ptr + 46 + nameLen).toString("utf8");
    ptr += 46 + nameLen + extraLen + commentLen;
    if (name.endsWith("/")) continue;
    if (localOff + 30 > bytes.length) throw new ImportError("Could not read that workbook.");
    const localName = u16(bytes, localOff + 26);
    const localExtra = u16(bytes, localOff + 28);
    const dataOff = localOff + 30 + localName + localExtra;
    const comp = bytes.subarray(dataOff, dataOff + compSize);
    let data: Buffer;
    if (method === 0) data = Buffer.from(comp);
    else if (method === 8) data = Buffer.from(inflateRawSync(comp));
    else throw new ImportError("Could not read that workbook.");
    total += data.length;
    if (data.length > 80 * 1024 * 1024 || total > 400 * 1024 * 1024) throw new ImportError("That workbook is too large to import.");
    entries.push({ name, method, data });
  }
  return entries;
}

function crc32(buf: Buffer): number {
  let c = ~0;
  for (let i = 0; i < buf.length; i += 1) {
    c ^= buf[i];
    for (let k = 0; k < 8; k += 1) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return ~c >>> 0;
}

function writeZip(entries: ZipEntry[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name);
    const crc = crc32(entry.data);
    const local = Buffer.alloc(30 + name.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(entry.data.length, 18);
    local.writeUInt32LE(entry.data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    name.copy(local, 30);
    locals.push(local, entry.data);
    const central = Buffer.alloc(46 + name.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(entry.data.length, 20);
    central.writeUInt32LE(entry.data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    name.copy(central, 46);
    centrals.push(central);
    offset += local.length + entry.data.length;
  }
  const cd = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, eocd]);
}

export function replaceStyles(bytes: Uint8Array): Uint8Array {
  const entries = readZip(Buffer.from(bytes));
  let fixes = 0;
  for (const entry of entries) {
    if (entry.name !== "xl/styles.xml") continue;
    const fixed = sanitizeStylesXml(entry.data.toString("utf8"));
    fixes = fixed.fixes;
    entry.data = Buffer.from(fixed.xml);
  }
  if (!fixes) return bytes;
  return writeZip(entries);
}

type SparseSheet = WorkSheet & { cells: Map<number, WorkCell> };

/**
 * A merge at most this many cells is copied in full, which covers a header
 * band. Larger merges only fill a window from the anchor so a sheet-sized
 * merge does not become millions of cells.
 */
export const MERGE_FILL_CELLS = 512;
export const MERGE_FILL_ROWS = 6;
export const MERGE_FILL_COLS = 48;

export type ReadTiming = { readMs: number; sheetsMs: number; cells: number };

const EXCEL_ERRORS: Record<number, string> = {
  0x00: "#NULL!",
  0x07: "#DIV/0!",
  0x0f: "#VALUE!",
  0x17: "#REF!",
  0x1d: "#NAME?",
  0x24: "#NUM!",
  0x2a: "#N/A",
  0x2b: "#GETTING_DATA",
};

function numericText(value: string): number | null {
  const text = value.trim().replace(/[$,]/g, "");
  if (!text || text.startsWith("#")) return null;
  const n = Number(text);
  return Number.isFinite(n) ? n : null;
}

function cellFromSheetJs(src: XLSX.CellObject): WorkCell | null {
  const cell: WorkCell = {};
  if (typeof src.f === "string" && src.f) cell.f = src.f.startsWith("=") ? src.f : `=${src.f}`;
  if (src.t === "e") {
    cell.t = "e";
    if (typeof src.w === "string" && src.w) cell.v = src.w;
    else if (typeof src.v === "number" && EXCEL_ERRORS[src.v]) cell.v = EXCEL_ERRORS[src.v];
    else if (typeof src.v === "string" && src.v) cell.v = src.v;
  } else if (typeof src.v === "number" || typeof src.v === "string" || typeof src.v === "boolean") cell.v = src.v;
  else if (src.v instanceof Date) cell.v = src.v;
  if (typeof cell.v !== "number" && typeof src.w === "string" && src.t !== "e") {
    const n = numericText(src.w);
    if (n != null) cell.v = n;
  }
  if (typeof src.z === "string" && src.z && src.z !== "General") cell.z = src.z;
  if (!cell.f && cell.v == null && !cell.z) return null;
  return cell;
}

function applyMerges(cells: Map<number, WorkCell>, merges: readonly FastMerge[] | undefined): void {
  if (!merges) return;
  for (const merge of merges) {
    const anchorRow = merge.s.r + 1;
    const anchorCol = merge.s.c + 1;
    const anchor = cells.get(anchorRow * SHEET_INDEX + anchorCol);
    if (!anchor || anchor.v == null || anchor.t === "e") continue;
    const height = merge.e.r - merge.s.r + 1;
    const width = merge.e.c - merge.s.c + 1;
    const bounded = height * width > MERGE_FILL_CELLS;
    const lastR = bounded ? Math.min(merge.e.r, merge.s.r + MERGE_FILL_ROWS - 1) : merge.e.r;
    const lastC = bounded ? Math.min(merge.e.c, merge.s.c + MERGE_FILL_COLS - 1) : merge.e.c;
    for (let r = merge.s.r; r <= lastR; r += 1) {
      for (let c = merge.s.c; c <= lastC; c += 1) {
        const row = r + 1;
        const col = c + 1;
        if (row === anchorRow && col === anchorCol) continue;
        const key = row * SHEET_INDEX + col;
        if (cells.has(key)) continue;
        const copy: WorkCell = { v: anchor.v };
        if (anchor.z) copy.z = anchor.z;
        cells.set(key, copy);
      }
    }
  }
}

function sparseSheet(
  name: string,
  maxRow: number,
  maxCol: number,
  hasTable: boolean,
  hidden: Set<number>,
  cells: Map<number, WorkCell>,
  formulas: { cols(row: number): readonly number[] },
): SparseSheet {
  return {
    name,
    maxRow,
    maxCol,
    hasTable,
    hiddenRows: hidden,
    cells,
    formulaCols: (row) => formulas.cols(row),
    cell(row: number, col: number) {
      return cells.get(row * SHEET_INDEX + col) ?? {};
    },
  };
}

function sheetFromFast(sheet: FastSheet): SparseSheet {
  applyMerges(sheet.cells, sheet.merges);
  return sparseSheet(sheet.name, sheet.maxRow, sheet.maxCol, sheet.hasTable, new Set(), sheet.cells, sheet.formulas);
}

function sheetFromXlsx(ws: XLSX.WorkSheet, name: string): SparseSheet {
  const ref = ws["!ref"];
  const range = ref ? XLSX.utils.decode_range(ref) : { s: { r: 0, c: 0 }, e: { r: 0, c: 0 } };
  const maxRow = ref ? range.e.r + 1 : 0;
  const maxCol = ref ? range.e.c + 1 : 0;
  const cells = new Map<number, WorkCell>();
  const formulas = formulaColumnIndex();
  const hidden = new Set<number>();
  const rows = ws["!rows"] as Array<{ hidden?: boolean } | undefined> | undefined;
  if (rows) {
    rows.forEach((row, i) => {
      if (row?.hidden) hidden.add(i + 1);
    });
  }
  const data = ws["!data"] as Array<Array<XLSX.CellObject | undefined> | undefined> | undefined;
  const put = (row0: number, col0: number, src: XLSX.CellObject) => {
    const cell = cellFromSheetJs(src);
    if (!cell) return;
    const row = row0 + 1;
    const col = col0 + 1;
    cells.set(row * SHEET_INDEX + col, cell);
    if (cell.f) formulas.note(row, col);
  };
  if (data) {
    for (let r = 0; r < data.length; r += 1) {
      const row = data[r];
      if (!row) continue;
      for (let c = 0; c < row.length; c += 1) {
        const src = row[c];
        if (src) put(r, c, src);
      }
    }
  } else {
    for (const key of Object.keys(ws)) {
      if (key.startsWith("!")) continue;
      const addr = XLSX.utils.decode_cell(key);
      put(addr.r, addr.c, ws[key] as XLSX.CellObject);
    }
  }
  applyMerges(cells, ws["!merges"] as FastMerge[] | undefined);
  return sparseSheet(name, maxRow, maxCol, Boolean(ws["!autofilter"]), hidden, cells, formulas);
}

/**
 * .xlsx skips formatted text, HTML, and unused zip parts, and reads one sheet
 * at a time. .xlsb still goes through SheetJS. replaceStyles runs only when
 * that SheetJS read throws, then the file is read once more.
 */
const SHEETJS_XLSX = { type: "array", cellFormula: true, cellDates: false, cellNF: true, cellHTML: false, cellText: false, cellStyles: false, sheetStubs: false, bookVBA: false, bookDeps: false, dense: true } as const;
const SHEETJS_XLSB = { type: "array", cellFormula: true, cellDates: false, cellNF: true, cellText: true, cellStyles: false, bookVBA: false } as const;
const SHEETJS_XLSB_VALUES = { type: "array", cellFormula: false, cellDates: false, cellNF: false, cellText: true, cellStyles: false, bookVBA: false } as const;

function workbookFromSheetJs(bytes: Uint8Array, xlsb: boolean, timing: ReadTiming | undefined, onSheet: SheetTick | undefined): WorkBook {
  const readOptions = xlsb ? SHEETJS_XLSB : SHEETJS_XLSX;
  const started = performance.now();
  let book: XLSX.WorkBook;
  try {
    book = XLSX.read(bytes, readOptions);
  } catch {
    const fixed = replaceStyles(bytes);
    try {
      book = XLSX.read(fixed, readOptions);
    } catch {
      throw new ImportError("Could not read that workbook.");
    }
  }
  const readMs = performance.now() - started;
  if (book.SheetNames.length === 0) throw new ImportError("Could not read that workbook.");
  if (book.SheetNames.length > ESTIMATING_MAX_SHEETS) throw new ImportError("That workbook is too large to import.");
  onSheet?.(0, book.SheetNames.length, 0);
  const built = performance.now();
  const sheets: SparseSheet[] = [];
  let cells = 0;
  for (let i = 0; i < book.SheetNames.length; i += 1) {
    const name = book.SheetNames[i]!;
    const sheet = sheetFromXlsx(book.Sheets[name] ?? {}, name);
    delete book.Sheets[name];
    if (sheet.maxRow > ESTIMATING_MAX_ROWS) throw new ImportError("That workbook is too large to import.");
    cells += sheet.cells.size;
    sheets.push(sheet);
    onSheet?.(i + 1, book.SheetNames.length, cells);
  }
  if (xlsb) fillXlsbCaches(bytes, sheets);
  if (timing) {
    timing.readMs += readMs;
    timing.sheetsMs += performance.now() - built;
    timing.cells = cells;
  }
  return { sheets };
}

/**
 * SheetJS can keep an xlsb formula and drop its cached number.
 * A second read, formulas off, puts that number back on DA–DH and the other cells.
 */
function fillXlsbCaches(bytes: Uint8Array, sheets: SparseSheet[]): void {
  let book: XLSX.WorkBook;
  try {
    book = XLSX.read(bytes, SHEETJS_XLSB_VALUES);
  } catch {
    return;
  }
  for (const sheet of sheets) {
    const ws = book.Sheets[sheet.name];
    if (!ws) continue;
    const data = ws["!data"] as Array<Array<XLSX.CellObject | undefined> | undefined> | undefined;
    const take = (row0: number, col0: number, src: XLSX.CellObject) => {
      const cell = cellFromSheetJs(src);
      const value = cell?.v;
      if (typeof value !== "number") return;
      const row = row0 + 1;
      const col = col0 + 1;
      const key = row * SHEET_INDEX + col;
      const existing = sheet.cells.get(key);
      if (!existing) {
        sheet.cells.set(key, { v: value });
        return;
      }
      // A formula read can keep 0 when the cached number was dropped. The values read is that number.
      if (typeof existing.v !== "number" || (existing.v === 0 && value !== 0)) existing.v = value;
    };
    if (data) {
      for (let r = 0; r < data.length; r += 1) {
        const row = data[r];
        if (!row) continue;
        for (let c = 0; c < row.length; c += 1) {
          const src = row[c];
          if (src) take(r, c, src);
        }
      }
    } else {
      for (const key of Object.keys(ws)) {
        if (key.startsWith("!")) continue;
        const addr = XLSX.utils.decode_cell(key);
        take(addr.r, addr.c, ws[key] as XLSX.CellObject);
      }
    }
  }
}

export function workbookFromXlsx(bytes: Uint8Array, timing?: ReadTiming, onSheet?: SheetTick): WorkBook {
  let fast: ReturnType<typeof readXlsxFast> = null;
  try {
    fast = readXlsxFast(bytes, onSheet);
  } catch (err) {
    if (err instanceof ImportError) throw err;
    fast = null;
  }
  if (!fast) return workbookFromSheetJs(bytes, true, timing, onSheet);
  const built = performance.now();
  const sheets = fast.sheets.map((sheet) => sheetFromFast(sheet));
  let cells = 0;
  for (const sheet of sheets) {
    if (sheet.maxRow > ESTIMATING_MAX_ROWS) throw new ImportError("That workbook is too large to import.");
    cells += sheet.cells.size;
  }
  if (timing) {
    timing.readMs += fast.readMs;
    timing.sheetsMs += performance.now() - built;
    timing.cells = cells;
  }
  return { sheets };
}

/**
 * SheetJS kept no lookup formulas, and a U/V/W cell is an Excel error.
 * The scan covers the line-block range, not only rows 53–60, so a later block
 * still asks for conversion. Any surviving formula means the read is usable.
 */
export function xlsbNeedsConversion(book: WorkBook): boolean {
  let formulas = 0;
  let broken = 0;
  for (const sheet of book.sheets) {
    const last = Math.min(sheet.maxRow, 500);
    for (let row = 1; row <= last; row += 1) {
      for (const col of [21, 22, 23]) {
        const cell = sheet.cell(row, col);
        if (cell.f) formulas += 1;
        else if (typeof cell.v === "string" && cell.v.startsWith("#")) broken += 1;
      }
      if (formulas > 0) return false;
    }
  }
  return broken > 0;
}

let fileReads = 0;

/** How many times this process entered readEstimatingFile. A worker has its own count. */
export function estimatingFileReads(): number {
  return fileReads;
}

export function resetEstimatingFileReads(): void {
  fileReads = 0;
}

export async function readEstimatingFile(bytes: Uint8Array, ext: "xlsx" | "xlsb", timing?: ReadTiming, onSheet?: SheetTick): Promise<WorkBook> {
  fileReads += 1;
  if (bytes.byteLength <= 0 || bytes.byteLength > ESTIMATING_MAX_BYTES) throw new ImportError("That workbook is too large to import.");
  if (bytes[0] !== 0x50 || bytes[1] !== 0x4b) throw new ImportError("Could not read that workbook.");
  if (ext === "xlsx") return workbookFromXlsx(bytes, timing, onSheet);
  const direct = workbookFromSheetJs(bytes, true, timing, onSheet);
  if (!xlsbNeedsConversion(direct)) return direct;
  const { convertXlsbToXlsx } = await import("./estimating-workbook-xlsb.ts");
  const converted = await convertXlsbToXlsx(bytes);
  if (!converted) throw new ImportError("Could not read that workbook.");
  return workbookFromXlsx(converted, timing, onSheet);
}

export function fileExt(name: string): "xlsx" | "xlsb" | null {
  const lower = name.trim().toLowerCase();
  if (lower.endsWith(".xlsx")) return "xlsx";
  if (lower.endsWith(".xlsb")) return "xlsb";
  return null;
}
