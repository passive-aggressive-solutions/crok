/**
 * Read an .xlsx one worksheet at a time.
 * Shared strings and styles are read once. Comments, drawings, pivot caches,
 * and external links are never opened. Each worksheet is dropped after its
 * cells are copied, so the heap stays at one sheet plus the string table.
 * Nothing in here is logged.
 */
import { performance } from "node:perf_hooks";
import { inflateRawSync } from "node:zlib";
import { ESTIMATING_MAX_ROWS, ESTIMATING_MAX_SHEETS, SHEET_INDEX, formulaColumnIndex, type WorkCell } from "./estimating-workbook-core.ts";
import { ImportError } from "./shared-import-meta.ts";

const SHEET_XML_CAP = 160 * 1024 * 1024;
const ZIP_ENTRIES_CAP = 20000;

const BUILTIN_FMT: Record<number, string> = {
  0: "General",
  1: "0",
  2: "0.00",
  3: "#,##0",
  4: "#,##0.00",
  9: "0%",
  10: "0.00%",
  11: "0.00E+00",
  12: "# ?/?",
  13: "# ??/??",
  14: "m/d/yy",
  15: "d-mmm-yy",
  16: "d-mmm",
  17: "mmm-yy",
  18: "h:mm AM/PM",
  19: "h:mm:ss AM/PM",
  20: "h:mm",
  21: "h:mm:ss",
  22: "m/d/yy h:mm",
  37: "#,##0 ;(#,##0)",
  38: "#,##0 ;[Red](#,##0)",
  39: "#,##0.00;(#,##0.00)",
  40: "#,##0.00;[Red](#,##0.00)",
  45: "mm:ss",
  46: "[h]:mm:ss",
  47: "mmss.0",
  48: "##0.0E+0",
  49: "@",
};

const DATE_FMT_IDS = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 45, 46, 47]);

/** Excel 1904 serials are 1462 below the 1900 system `asDate` uses. */
const DATE_1904_SHIFT = 1462;

const CREF = /(^|[^._A-Za-z0-9])([$]?)([A-Za-z]{1,3})([$]?)([0-9]{1,7})(?![_.(A-Za-z0-9])/g;

type ZipItem = { name: string; method: number; compSize: number; uncompSize: number; dataOff: number };

export type FastMerge = { s: { r: number; c: number }; e: { r: number; c: number } };

export type FastSheet = {
  name: string;
  maxRow: number;
  maxCol: number;
  hasTable: boolean;
  cells: Map<number, WorkCell>;
  formulas: { cols(row: number): readonly number[] };
  merges: FastMerge[];
};

export type FastRead = {
  sheets: FastSheet[];
  readMs: number;
  cells: number;
};

export type SheetTick = (sheetsDone: number, sheetsTotal: number, cells: number) => void;

function u16(buf: Buffer, off: number): number {
  return buf.readUInt16LE(off);
}
function u32(buf: Buffer, off: number): number {
  return buf.readUInt32LE(off);
}

function listZip(bytes: Buffer): Map<string, ZipItem> {
  let eocd = -1;
  const min = Math.max(0, bytes.length - 22 - 65535);
  for (let i = bytes.length - 22; i >= min; i -= 1) {
    if (bytes.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("zip");
  const count = u16(bytes, eocd + 10);
  if (count > ZIP_ENTRIES_CAP) throw new ImportError("That workbook is too large to import.");
  let ptr = u32(bytes, eocd + 16);
  const items = new Map<string, ZipItem>();
  for (let n = 0; n < count; n += 1) {
    if (ptr + 46 > bytes.length || u32(bytes, ptr) !== 0x02014b50) throw new Error("zip");
    const method = u16(bytes, ptr + 10);
    const compSize = u32(bytes, ptr + 20);
    const uncompSize = u32(bytes, ptr + 24);
    const nameLen = u16(bytes, ptr + 28);
    const extraLen = u16(bytes, ptr + 30);
    const commentLen = u16(bytes, ptr + 32);
    const localOff = u32(bytes, ptr + 42);
    const name = bytes.subarray(ptr + 46, ptr + 46 + nameLen).toString("utf8").replace(/\\/g, "/");
    ptr += 46 + nameLen + extraLen + commentLen;
    if (name.endsWith("/")) continue;
    if (compSize === 0xffffffff || uncompSize === 0xffffffff) throw new Error("zip64");
    if (localOff + 30 > bytes.length || u32(bytes, localOff) !== 0x04034b50) throw new Error("zip");
    const localName = u16(bytes, localOff + 26);
    const localExtra = u16(bytes, localOff + 28);
    const dataOff = localOff + 30 + localName + localExtra;
    if (dataOff + compSize > bytes.length) throw new Error("zip");
    items.set(name, { name, method, compSize, uncompSize, dataOff });
  }
  return items;
}

function inflateItem(bytes: Buffer, item: ZipItem): string {
  if (item.uncompSize > SHEET_XML_CAP || item.compSize > SHEET_XML_CAP) throw new ImportError("That workbook is too large to import.");
  const comp = bytes.subarray(item.dataOff, item.dataOff + item.compSize);
  let data: Buffer;
  if (item.method === 0) data = Buffer.from(comp);
  else if (item.method === 8) data = Buffer.from(inflateRawSync(comp, { maxOutputLength: SHEET_XML_CAP }));
  else throw new Error("zip-method");
  if (data.length > SHEET_XML_CAP) throw new ImportError("That workbook is too large to import.");
  return data.toString("utf8");
}

function findItem(items: Map<string, ZipItem>, name: string): ZipItem | null {
  return items.get(name) ?? items.get(name.replace(/^\//, "")) ?? null;
}

function workbookItem(items: Map<string, ZipItem>): ZipItem | null {
  const direct = findItem(items, "xl/workbook.xml");
  if (direct) return direct;
  for (const [name, item] of items) {
    if (name.endsWith("/workbook.xml") && !name.includes("/_rels/")) return item;
  }
  return null;
}

function attr(tag: string, name: string): string | null {
  const key = `${name}="`;
  let from = 0;
  while (from < tag.length) {
    const i = tag.indexOf(key, from);
    if (i < 0) return null;
    const prev = i === 0 ? 32 : tag.charCodeAt(i - 1);
    if (prev === 32 || prev === 9 || prev === 10 || prev === 13 || prev === 60 || prev === 47) {
      const end = tag.indexOf('"', i + key.length);
      if (end < 0) return null;
      return tag.slice(i + key.length, end);
    }
    from = i + 1;
  }
  return null;
}

function unescapeXml(text: string): string {
  let s = text;
  if (s.includes("&")) {
    s = s.replace(/&(?:quot|apos|gt|lt|amp|#x?([\da-fA-F]+));/gi, (all, hex: string | undefined) => {
      if (all[1] === "#") {
        const n = Number.parseInt(hex ?? "", all[2] === "x" || all[2] === "X" ? 16 : 10);
        return Number.isFinite(n) ? String.fromCharCode(n) : all;
      }
      if (all === "&quot;") return '"';
      if (all === "&apos;") return "'";
      if (all === "&gt;") return ">";
      if (all === "&lt;") return "<";
      if (all === "&amp;") return "&";
      return all;
    });
  }
  if (s.includes("_x")) s = s.replace(/_x([\da-fA-F]{4})_/g, (_m, hex: string) => String.fromCharCode(Number.parseInt(hex, 16)));
  if (s.includes("\r")) s = s.replace(/\r\n/g, "\n");
  return s;
}

function tagBoundary(code: number): boolean {
  return code === 32 || code === 62 || code === 47 || code === 9 || code === 10 || code === 13;
}

/** Index of `<name` or `:name` whose next character ends the tag name. Plain tags win, so a miss does not scan for a prefix. */
function findTag(xml: string, from: number, to: number, name: string): number {
  const plain = `<${name}`;
  let i = from;
  while (i < to) {
    const a = xml.indexOf(plain, i);
    if (a < 0 || a >= to) break;
    if (tagBoundary(xml.charCodeAt(a + plain.length) || 0)) return a;
    i = a + plain.length;
  }
  const suffixed = `:${name}`;
  i = from;
  while (i < to) {
    const b = xml.indexOf(suffixed, i);
    if (b < 0 || b >= to) return -1;
    const start = xml.lastIndexOf("<", b);
    if (start >= from && start < b && tagBoundary(xml.charCodeAt(b + suffixed.length) || 0)) return start;
    i = b + suffixed.length;
  }
  return -1;
}

function tagSpan(xml: string, open: number, to: number, name: string): { tagEnd: number; innerEnd: number; next: number } | null {
  const gt = xml.indexOf(">", open);
  if (gt < 0 || gt >= to) return null;
  if (xml.charCodeAt(gt - 1) === 47) return { tagEnd: gt, innerEnd: gt, next: gt + 1 };
  const closePlain = `</${name}>`;
  const end = xml.indexOf(closePlain, gt + 1);
  if (end >= 0 && end < to) return { tagEnd: gt, innerEnd: end, next: end + closePlain.length };
  const closeNs = `:${name}>`;
  let i = gt + 1;
  while (i < to) {
    const b = xml.indexOf(closeNs, i);
    if (b < 0 || b >= to) return null;
    if (xml.charCodeAt(b - 1) === 47) return { tagEnd: gt, innerEnd: b - 1, next: b + closeNs.length };
    i = b + closeNs.length;
  }
  return null;
}

function siText(body: string): string {
  const cleaned = body.includes("rPh") ? body.replace(/<(?:[\w]+:)?rPh\b[^>]*>[\s\S]*?<\/(?:[\w]+:)?rPh>/g, "") : body;
  let out = "";
  let i = 0;
  while (i < cleaned.length) {
    const open = findTag(cleaned, i, cleaned.length, "t");
    if (open < 0) break;
    const span = tagSpan(cleaned, open, cleaned.length, "t");
    if (!span) break;
    if (span.innerEnd > span.tagEnd) out += unescapeXml(cleaned.slice(span.tagEnd + 1, span.innerEnd));
    i = span.next;
  }
  return out;
}

function parseSharedStrings(xml: string): string[] {
  const out: string[] = [];
  let i = 0;
  while (i < xml.length) {
    const open = findTag(xml, i, xml.length, "si");
    if (open < 0) break;
    const span = tagSpan(xml, open, xml.length, "si");
    if (!span) break;
    out.push(span.innerEnd > span.tagEnd ? siText(xml.slice(span.tagEnd + 1, span.innerEnd)) : "");
    i = span.next;
  }
  return out;
}

function isDateFormat(fmt: string | undefined, fmtId: number): boolean {
  if (DATE_FMT_IDS.has(fmtId)) return true;
  if (!fmt) return false;
  for (let i = 0; i < fmt.length; i += 1) {
    const c = fmt.charCodeAt(i);
    if (c === 34) {
      const end = fmt.indexOf('"', i + 1);
      i = end < 0 ? fmt.length : end;
      continue;
    }
    if (c === 92 || c === 95) {
      i += 1;
      continue;
    }
    if (c === 91) {
      const end = fmt.indexOf("]", i + 1);
      i = end < 0 ? fmt.length : end;
      continue;
    }
    if (c === 121 || c === 89 || c === 100 || c === 68 || c === 109 || c === 77 || c === 104 || c === 72 || c === 115 || c === 83) return true;
  }
  return false;
}

function parseFormats(xml: string): { formats: Array<string | undefined>; dates: Uint8Array } {
  const custom = new Map<number, string>();
  const num = /<(?:[\w]+:)?numFmt\b[^>]*>/g;
  for (const tag of xml.matchAll(num)) {
    const id = attr(tag[0], "numFmtId");
    const code = attr(tag[0], "formatCode");
    if (!id || code == null) continue;
    const n = Number(id);
    if (Number.isInteger(n)) custom.set(n, unescapeXml(code));
  }
  const block = /<(?:[\w]+:)?cellXfs\b[^>]*>([\s\S]*?)<\/(?:[\w]+:)?cellXfs>/.exec(xml);
  const formats: Array<string | undefined> = [];
  const dates: number[] = [];
  if (block) {
    const xf = /<(?:[\w]+:)?xf\b[^>]*>/g;
    for (const tag of block[1].matchAll(xf)) {
      const idRaw = attr(tag[0], "numFmtId");
      const id = idRaw == null ? 0 : Number(idRaw);
      const fmt = custom.get(id) ?? BUILTIN_FMT[id];
      formats.push(fmt);
      dates.push(isDateFormat(fmt, id) ? 1 : 0);
    }
  }
  return { formats, dates: new Uint8Array(dates) };
}

function decodeCol(name: string): number {
  let n = 0;
  for (let i = 0; i < name.length; i += 1) {
    const c = name.charCodeAt(i);
    const v = c >= 97 && c <= 122 ? c - 96 : c - 64;
    if (v < 1 || v > 26) break;
    n = n * 26 + v;
  }
  return n - 1;
}

const COL_NAME: string[] = [];
function encodeCol(index: number): string {
  const cached = COL_NAME[index];
  if (cached) return cached;
  let n = index + 1;
  let s = "";
  while (n > 0) {
    const m = (n - 1) % 26;
    s = String.fromCharCode(65 + m) + s;
    n = Math.floor((n - 1) / 26);
  }
  if (index < 512) COL_NAME[index] = s;
  return s;
}

function parseRef(ref: string): { r: number; c: number } | null {
  let c = 0;
  let i = 0;
  let sawCol = false;
  for (; i < ref.length; i += 1) {
    const ch = ref.charCodeAt(i);
    if (ch === 36) continue;
    const v = ch >= 97 && ch <= 122 ? ch - 96 : ch >= 65 && ch <= 90 ? ch - 64 : 0;
    if (!v) break;
    sawCol = true;
    c = c * 26 + v;
  }
  if (!sawCol) return null;
  let row = 0;
  let sawRow = false;
  for (; i < ref.length; i += 1) {
    const ch = ref.charCodeAt(i);
    if (ch === 36) continue;
    if (ch < 48 || ch > 57) return null;
    sawRow = true;
    row = row * 10 + (ch - 48);
  }
  if (!sawRow || row < 1 || c < 1 || c > 16384) return null;
  return { r: row, c };
}

function parseRange(ref: string): FastMerge | null {
  const colon = ref.indexOf(":");
  if (colon < 0) {
    const one = parseRef(ref);
    if (!one) return null;
    return { s: { r: one.r - 1, c: one.c - 1 }, e: { r: one.r - 1, c: one.c - 1 } };
  }
  const a = parseRef(ref.slice(0, colon));
  const b = parseRef(ref.slice(colon + 1));
  if (!a || !b) return null;
  return { s: { r: a.r - 1, c: a.c - 1 }, e: { r: b.r - 1, c: b.c - 1 } };
}

function shiftFormula(formula: string, dRow: number, dCol: number): string {
  if (!dRow && !dCol) return formula;
  return formula.replace(CREF, (_all, pre: string, dolC: string, col: string, dolR: string, row: string) => {
    const shifted = dolC === "$" ? col : encodeCol(decodeCol(col) + dCol);
    const nextCol = col === col.toUpperCase() ? shifted : shifted.toLowerCase();
    const nextRow = dolR === "$" ? row : String(Number(row) + dRow);
    return pre + dolC + nextCol + dolR + nextRow;
  });
}

type SharedFormula = { f: string; r: number; c: number };

function parseWorksheet(
  xml: string,
  strings: string[],
  formats: Array<string | undefined>,
  dateFlags: Uint8Array,
  date1904: boolean,
  keepCol?: (col: number) => boolean,
): { maxRow: number; maxCol: number; hasTable: boolean; cells: Map<number, WorkCell>; formulas: { cols(row: number): readonly number[] }; merges: FastMerge[] } {
  const cells = new Map<number, WorkCell>();
  const formulas = formulaColumnIndex();
  const merges: FastMerge[] = [];
  const mergeRe = /<(?:[\w]+:)?mergeCell\b[^>]*>/g;
  for (const tag of xml.matchAll(mergeRe)) {
    const ref = attr(tag[0], "ref");
    if (!ref) continue;
    const range = parseRange(ref);
    if (range) merges.push(range);
    if (merges.length > 100000) throw new ImportError("That workbook is too large to import.");
  }
  const hasTable = /<(?:[\w]+:)?autoFilter\b/.test(xml);
  let maxRow = 0;
  let maxCol = 0;
  const dim = /<(?:[\w]+:)?dimension\b[^>]*\/>/.exec(xml);
  const dimRef = dim ? attr(dim[0], "ref") : null;
  if (dimRef) {
    const range = parseRange(dimRef);
    if (range) {
      maxRow = range.e.r + 1;
      maxCol = range.e.c + 1;
    }
  }
  if (maxRow > ESTIMATING_MAX_ROWS) throw new ImportError("That workbook is too large to import.");
  const dataOpen = findTag(xml, 0, xml.length, "sheetData");
  const dataSpan = dataOpen >= 0 ? tagSpan(xml, dataOpen, xml.length, "sheetData") : null;
  const shared = new Map<number, SharedFormula>();
  const pending: Array<{ si: number; row: number; col: number; key: number }> = [];
  if (dataSpan && dataSpan.innerEnd > dataSpan.tagEnd) {
    const to = dataSpan.innerEnd;
    let pos = dataSpan.tagEnd + 1;
    let rowNum = 0;
    while (pos < to) {
      const rowAt = findTag(xml, pos, to, "row");
      if (rowAt < 0) break;
      const rowSpan = tagSpan(xml, rowAt, to, "row");
      if (!rowSpan) break;
      const stated = attr(xml.slice(rowAt, rowSpan.tagEnd + 1), "r");
      const statedRow = stated ? Number(stated) : 0;
      rowNum = statedRow > 0 ? statedRow : rowNum + 1;
      const rowEnd = rowSpan.innerEnd;
      let nextCol = 1;
      let cellPos = rowSpan.tagEnd + 1;
      while (cellPos < rowEnd) {
        const cellAt = findTag(xml, cellPos, rowEnd, "c");
        if (cellAt < 0) break;
        const cellSpan = tagSpan(xml, cellAt, rowEnd, "c");
        if (!cellSpan) break;
        const cellTag = xml.slice(cellAt, cellSpan.tagEnd + 1);
        const ref = attr(cellTag, "r");
        const addr = ref ? parseRef(ref) : null;
        const row = addr?.r ?? rowNum;
        const col = addr?.c ?? nextCol;
        nextCol = col + 1;
        if (row > ESTIMATING_MAX_ROWS) throw new ImportError("That workbook is too large to import.");
        if (keepCol && !keepCol(col)) {
          cellPos = cellSpan.next;
          continue;
        }
        if (row >= 1 && col >= 1 && col <= 16384) {
          const inner = cellSpan.innerEnd === cellSpan.tagEnd ? "" : xml.slice(cellSpan.tagEnd + 1, cellSpan.innerEnd);
          const cell = readCell(inner, cellTag, strings, formats, dateFlags, date1904, shared, row, col);
          if (cell) {
            if (cell.pendingSi != null) pending.push({ si: cell.pendingSi, row, col, key: row * SHEET_INDEX + col });
            if (cell.work.f || cell.work.v != null || cell.work.z) {
              cells.set(row * SHEET_INDEX + col, cell.work);
              if (cell.work.f) formulas.note(row, col);
            }
            if (col > maxCol) maxCol = col;
            if (!dimRef && row > maxRow) maxRow = row;
          }
        }
        cellPos = cellSpan.next;
      }
      pos = rowSpan.next;
    }
  }
  for (const item of pending) {
    const master = shared.get(item.si);
    if (!master) continue;
    const existing = cells.get(item.key) ?? {};
    if (existing.f) continue;
    const shifted = shiftFormula(master.f, item.row - 1 - master.r, item.col - 1 - master.c);
    existing.f = shifted.startsWith("=") ? shifted : `=${shifted}`;
    cells.set(item.key, existing);
    formulas.note(item.row, item.col);
  }
  if (!dimRef && maxRow > ESTIMATING_MAX_ROWS) throw new ImportError("That workbook is too large to import.");
  return { maxRow, maxCol, hasTable, cells, formulas, merges };
}

function elementFrom(inner: string, open: number, nameEnd: number): { text: string; attrs: string } | null {
  if (!tagBoundary(inner.charCodeAt(nameEnd) || 0)) return null;
  const gt = inner.indexOf(">", open);
  if (gt < 0) return null;
  const attrs = inner.slice(open, gt + 1);
  if (inner.charCodeAt(gt - 1) === 47) return { text: "", attrs };
  const local = inner.slice(open + 1, nameEnd);
  const colon = local.lastIndexOf(":");
  const name = colon >= 0 ? local.slice(colon + 1) : local;
  const close = inner.indexOf(`</${local}>`, gt + 1);
  const fallback = close < 0 ? inner.indexOf(`</${name}>`, gt + 1) : close;
  if (fallback < 0) return null;
  return { text: inner.slice(gt + 1, fallback), attrs };
}

/** Child text. A prefixed tag such as `<x:v>` counts when the plain tag is absent. */
function elementText(inner: string, name: string): { text: string; attrs: string } | null {
  const plain = `<${name}`;
  let from = 0;
  while (from < inner.length) {
    const open = inner.indexOf(plain, from);
    if (open < 0) break;
    const found = elementFrom(inner, open, open + plain.length);
    if (found) return found;
    from = open + plain.length;
  }
  const marked = `:${name}`;
  from = 0;
  while (from < inner.length) {
    const at = inner.indexOf(marked, from);
    if (at < 0) return null;
    const open = inner.lastIndexOf("<", at);
    if (open >= 0) {
      const found = elementFrom(inner, open, at + marked.length);
      if (found) return found;
    }
    from = at + marked.length;
  }
  return null;
}

function readCell(
  inner: string,
  cellTag: string,
  strings: string[],
  formats: Array<string | undefined>,
  dateFlags: Uint8Array,
  date1904: boolean,
  shared: Map<number, SharedFormula>,
  row: number,
  col: number,
): { work: WorkCell; pendingSi?: number } | null {
  const type = attr(cellTag, "t") ?? "";
  const styleRaw = attr(cellTag, "s");
  const style = styleRaw == null ? -1 : Number(styleRaw);
  const fmt = style >= 0 ? formats[style] : undefined;
  const work: WorkCell = {};
  if (fmt && fmt.includes("%")) work.z = fmt;
  let pendingSi: number | undefined;
  if (inner.includes("<f")) {
    const formula = elementText(inner, "f");
    if (formula) {
      const kind = attr(formula.attrs, "t") ?? "";
      const siRaw = attr(formula.attrs, "si");
      const si = siRaw == null ? -1 : Number(siRaw);
      const text = formula.text ? unescapeXml(formula.text).replace(/_xlfn\./g, "") : "";
      if (kind === "shared" && si >= 0) {
        if (text) {
          const ref = attr(formula.attrs, "ref");
          const origin = ref ? parseRef(ref.slice(0, ref.indexOf(":") >= 0 ? ref.indexOf(":") : ref.length)) : null;
          shared.set(si, { f: text, r: origin ? origin.r - 1 : row - 1, c: origin ? origin.c - 1 : col - 1 });
          work.f = text.startsWith("=") ? text : `=${text}`;
        } else pendingSi = si;
      } else if (text) {
        work.f = text.startsWith("=") ? text : `=${text}`;
      }
    }
  }
  if (type === "inlineStr") {
    const inline = elementText(inner, "is");
    if (inline && inline.text) work.v = siText(inline.text);
    else {
      const value = elementText(inner, "v");
      const raw = value && value.text ? unescapeXml(value.text) : "";
      if (raw) work.v = raw;
    }
  } else {
    const value = elementText(inner, "v");
    const child = value && value.text ? (value.text.includes("&") || value.text.includes("_x") ? unescapeXml(value.text) : value.text) : "";
    const attrV = child ? null : attr(cellTag, "v");
    const raw = child || (attrV ? unescapeXml(attrV) : "");
    if (type === "s") {
      const index = Number(raw);
      if (Number.isInteger(index) && index >= 0 && index < strings.length && strings[index] !== "") work.v = strings[index];
    } else if (type === "b") {
      work.v = raw === "1" || raw === "true";
    } else if (type === "e") {
      work.t = "e";
      if (raw) work.v = raw;
    } else if (type === "str") {
      work.v = raw;
    } else if (type === "d") {
      if (raw) work.v = raw;
    } else if (raw) {
      const numeric = raw.trim().replace(/[$,]/g, "");
      const n = Number(numeric);
      if (numeric && Number.isFinite(n) && !numeric.startsWith("#")) {
        const dateish = style >= 0 && dateFlags[style] === 1;
        work.v = date1904 && dateish ? n + DATE_1904_SHIFT : n;
      } else {
        work.v = raw;
      }
    }
  }
  if (!work.f && work.v == null && !work.z && pendingSi == null) return null;
  return pendingSi == null ? { work } : { work, pendingSi };
}

function relTarget(baseName: string, target: string): string {
  if (target.startsWith("/")) return target.slice(1);
  const dir = baseName.split("/").slice(0, -1);
  for (const part of target.split("/")) {
    if (part === "..") dir.pop();
    else if (part && part !== ".") dir.push(part);
  }
  return dir.join("/");
}

function sheetRecords(workbookXml: string): Array<{ name: string; rel: string }> {
  const out: Array<{ name: string; rel: string }> = [];
  const re = /<(?:[\w]+:)?sheet\b[^>]*>/g;
  for (const tag of workbookXml.matchAll(re)) {
    const name = attr(tag[0], "name");
    const rel = attr(tag[0], "r:id") ?? attr(tag[0], "id");
    if (name == null || !rel) continue;
    out.push({ name: unescapeXml(name), rel });
  }
  return out;
}

function relationships(xml: string): Map<string, { type: string; target: string }> {
  const out = new Map<string, { type: string; target: string }>();
  const re = /<(?:[\w]+:)?Relationship\b[^>]*>/g;
  for (const tag of xml.matchAll(re)) {
    const id = attr(tag[0], "Id");
    const type = attr(tag[0], "Type");
    const target = attr(tag[0], "Target");
    if (id && type && target) out.set(id, { type, target: unescapeXml(target).replace(/\\/g, "/") });
  }
  return out;
}

type XlsxBook = {
  buf: Buffer;
  items: Map<string, ZipItem>;
  workbookName: string;
  records: Array<{ name: string; rel: string }>;
  rels: Map<string, { type: string; target: string }>;
  strings: string[];
  formats: Array<string | undefined>;
  dateFlags: Uint8Array;
  date1904: boolean;
};

function emptySheet(name: string): FastSheet {
  return {
    name,
    maxRow: 0,
    maxCol: 0,
    hasTable: false,
    cells: new Map(),
    formulas: formulaColumnIndex(),
    merges: [],
  };
}

/** Shared strings and styles, once. Null when the zip has no workbook.xml (an .xlsb). */
function openXlsx(bytes: Uint8Array): XlsxBook | null {
  if (bytes.byteLength < 4 || bytes[0] !== 0x50 || bytes[1] !== 0x4b) return null;
  const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let items: Map<string, ZipItem>;
  try {
    items = listZip(buf);
  } catch (err) {
    if (err instanceof ImportError) throw err;
    return null;
  }
  const workbook = workbookItem(items);
  if (!workbook) return null;
  let workbookXml: string;
  try {
    workbookXml = inflateItem(buf, workbook);
  } catch (err) {
    if (err instanceof ImportError) throw err;
    return null;
  }
  const records = sheetRecords(workbookXml);
  if (records.length === 0) throw new Error("no-sheets");
  if (records.length > ESTIMATING_MAX_SHEETS) throw new ImportError("That workbook is too large to import.");
  const date1904 = /<(?:[\w]+:)?workbookPr\b[^>]*date1904="(?:1|true)"/.test(workbookXml);
  const relItem = findItem(items, relTarget(workbook.name, `_rels/${workbook.name.slice(workbook.name.lastIndexOf("/") + 1)}.rels`));
  const rels = relItem ? relationships(inflateItem(buf, relItem)) : new Map<string, { type: string; target: string }>();
  let strings: string[] = [];
  for (const rel of rels.values()) {
    if (!rel.type.endsWith("/sharedStrings")) continue;
    const item = findItem(items, relTarget(workbook.name, rel.target));
    if (item) strings = parseSharedStrings(inflateItem(buf, item));
    break;
  }
  if (strings.length === 0) {
    const sst = findItem(items, "xl/sharedStrings.xml");
    if (sst) strings = parseSharedStrings(inflateItem(buf, sst));
  }
  let formats: Array<string | undefined> = [];
  let dateFlags = new Uint8Array();
  for (const rel of rels.values()) {
    if (!rel.type.endsWith("/styles")) continue;
    const item = findItem(items, relTarget(workbook.name, rel.target));
    if (item) {
      const parsed = parseFormats(inflateItem(buf, item));
      formats = parsed.formats;
      const flags = new Uint8Array(parsed.dates.length);
      flags.set(parsed.dates);
      dateFlags = flags;
    }
    break;
  }
  return { buf, items, workbookName: workbook.name, records, rels, strings, formats, dateFlags, date1904 };
}

function sheetFromRecord(
  book: XlsxBook,
  record: { name: string; rel: string },
  keepCol?: (col: number) => boolean,
  skip?: (name: string, uncompSize: number) => boolean,
): FastSheet {
  const rel = book.rels.get(record.rel);
  const isWorksheet = !rel || rel.type.endsWith("/worksheet");
  if (!isWorksheet || !rel) return emptySheet(record.name);
  const item = findItem(book.items, relTarget(book.workbookName, rel.target));
  if (!item) return emptySheet(record.name);
  if (skip?.(record.name, item.uncompSize)) return emptySheet(record.name);
  const parsed = parseWorksheet(
    inflateItem(book.buf, item),
    book.strings,
    book.formats,
    book.dateFlags,
    book.date1904,
    keepCol,
  );
  return { name: record.name, ...parsed };
}

/**
 * Parse an .xlsx. Returns null when the zip has no workbook.xml (an .xlsb),
 * so the caller can use SheetJS. Throws ImportError when the workbook is over
 * the sheet or row cap.
 */
export function readXlsxFast(bytes: Uint8Array, onSheet?: SheetTick): FastRead | null {
  const started = performance.now();
  const book = openXlsx(bytes);
  if (!book) return null;
  onSheet?.(0, book.records.length, 0);
  const sheets: FastSheet[] = [];
  let cells = 0;
  for (let i = 0; i < book.records.length; i += 1) {
    const sheet = sheetFromRecord(book, book.records[i]!);
    cells += sheet.cells.size;
    sheets.push(sheet);
    onSheet?.(i + 1, book.records.length, cells);
  }
  return { sheets, readMs: performance.now() - started, cells };
}

export type XlsxVisitOptions = {
  /** Cells outside this set are not stored. The worksheet XML is still scanned. */
  keepCol?: (col: number) => boolean;
  /** Skip inflate and the cell parse. The visitor still sees an empty sheet of that name. */
  skip?: (name: string, uncompSize: number) => boolean;
  onSheet?: (done: number, total: number) => void | Promise<void>;
};

/**
 * One worksheet at a time. The sheet is not retained after `visit` returns,
 * and the event loop runs between sheets so a status poll can answer.
 */
export async function readXlsxVisit(
  bytes: Uint8Array,
  visit: (sheet: FastSheet, index: number, total: number) => void,
  options?: XlsxVisitOptions,
): Promise<{ readMs: number; cells: number; sheets: number } | null> {
  const started = performance.now();
  const book = openXlsx(bytes);
  if (!book) return null;
  const total = book.records.length;
  await options?.onSheet?.(0, total);
  let cells = 0;
  for (let i = 0; i < total; i += 1) {
    const sheet = sheetFromRecord(book, book.records[i]!, options?.keepCol, options?.skip);
    cells += sheet.cells.size;
    visit(sheet, i, total);
    await options?.onSheet?.(i + 1, total);
    await new Promise((resolve) => setImmediate(resolve));
  }
  return { readMs: performance.now() - started, cells, sheets: total };
}
