/**
 * Sparse cells the estimating model reads. The raw workbook is not stored here.
 * Every sheet is kept, so a later sheet choice still rebuilds.
 */
import { createGzip, gunzipSync } from "node:zlib";
import {
  ESTIMATING_MAX_ROWS,
  ESTIMATING_MAX_SHEETS,
  SHEET_INDEX,
  formulaColumnIndex,
  type WorkBook,
  type WorkCell,
  type WorkSheet,
} from "./estimating-workbook-core.ts";
import { openBuffer } from "./estimating-workbook-seal.ts";
import { ImportError } from "./shared-import-meta.ts";

export const ESTIMATING_REUPLOAD = "Re-upload or Discard.";

type ExtractCell = {
  r: number;
  c: number;
  v?: string | number | boolean | null;
  f?: string | null;
  z?: string | null;
};

type ExtractSheet = {
  name: string;
  maxRow: number;
  maxCol: number;
  hasTable: boolean;
  hiddenRows: number[];
  cells: ExtractCell[];
};

export type WorkbookExtract = {
  version: 1;
  sheets: ExtractSheet[];
};

function cellValue(value: WorkCell["v"]): ExtractCell["v"] {
  if (value instanceof Date) {
    const t = value.getTime();
    return Number.isNaN(t) ? null : value.toISOString();
  }
  if (value == null) return null;
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") return value;
  return null;
}

function listedCells(sheet: WorkSheet): Iterable<[number, WorkCell]> {
  const bag = (sheet as WorkSheet & { cells?: Map<number, WorkCell> }).cells;
  if (bag) return bag.entries();
  const out: [number, WorkCell][] = [];
  const lastRow = Math.min(sheet.maxRow, ESTIMATING_MAX_ROWS);
  const lastCol = Math.max(sheet.maxCol, 1);
  for (let r = 1; r <= lastRow; r += 1) {
    for (let c = 1; c <= lastCol; c += 1) {
      const cell = sheet.cell(r, c);
      if (cell.f || cell.v != null || cell.z) out.push([r * SHEET_INDEX + c, cell]);
    }
  }
  return out;
}

/** Drop the parsed cell map once those cells have been copied into the extract. */
function releaseSheetStorage(sheet: WorkSheet): void {
  const sparse = sheet as WorkSheet & { cells?: Map<number, WorkCell> };
  sparse.cells?.clear();
  delete sparse.cells;
  sheet.cell = () => ({});
  sheet.formulaCols = undefined;
}

export function extractWorkbook(book: WorkBook): WorkbookExtract {
  const sheets: ExtractSheet[] = [];
  for (const sheet of book.sheets) {
    const cells: ExtractCell[] = [];
    for (const [key, cell] of listedCells(sheet)) {
      const row = Math.floor(key / SHEET_INDEX);
      const col = key % SHEET_INDEX;
      if (row < 1 || col < 1) continue;
      const next: ExtractCell = { r: row, c: col };
      if (cell.f) next.f = cell.f;
      if (cell.v != null) next.v = cellValue(cell.v);
      if (cell.z) next.z = cell.z;
      if (next.f || next.v != null || next.z) cells.push(next);
    }
    sheets.push({
      name: sheet.name,
      maxRow: sheet.maxRow,
      maxCol: sheet.maxCol,
      hasTable: sheet.hasTable,
      hiddenRows: [...(sheet.hiddenRows ?? [])].filter((n) => Number.isInteger(n) && n > 0).sort((a, b) => a - b),
      cells,
    });
    releaseSheetStorage(sheet);
  }
  return { version: 1, sheets };
}

/**
 * Gzip the extract one sheet at a time. The same JSON `JSON.stringify` would
 * produce, without holding that string and every sheet at once. Each sheet is
 * dropped after it is written.
 */
export async function gzipExtract(extract: WorkbookExtract): Promise<Buffer> {
  const gzip = createGzip();
  const chunks: Buffer[] = [];
  const done = new Promise<Buffer>((resolve, reject) => {
    gzip.on("data", (chunk: Buffer) => chunks.push(chunk));
    gzip.on("error", reject);
    gzip.on("end", () => resolve(Buffer.concat(chunks)));
  });
  const write = async (chunk: string) => {
    if (gzip.write(chunk)) return;
    await new Promise<void>((resolve) => gzip.once("drain", resolve));
  };
  await write(`{"version":${extract.version},"sheets":[`);
  for (let i = 0; i < extract.sheets.length; i += 1) {
    if (i > 0) await write(",");
    await write(JSON.stringify(extract.sheets[i]));
    delete extract.sheets[i];
  }
  gzip.end("]}");
  return done;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

export function bookFromExtract(value: unknown): WorkBook {
  const root = asRecord(value);
  if (!root || root.version !== 1 || !Array.isArray(root.sheets)) throw new ImportError(ESTIMATING_REUPLOAD);
  if (root.sheets.length > ESTIMATING_MAX_SHEETS) throw new ImportError("That workbook is too large to import.");
  const sheets: WorkSheet[] = root.sheets.map((item) => {
    const row = asRecord(item);
    if (!row || typeof row.name !== "string" || !Array.isArray(row.cells)) throw new ImportError(ESTIMATING_REUPLOAD);
    const cells = new Map<number, WorkCell>();
    const formulas = formulaColumnIndex();
    let maxRow = Number(row.maxRow) || 0;
    let maxCol = Number(row.maxCol) || 0;
    if (maxRow > ESTIMATING_MAX_ROWS) throw new ImportError("That workbook is too large to import.");
    for (const raw of row.cells) {
      const cellRow = asRecord(raw);
      if (!cellRow) continue;
      const r = Number(cellRow.r);
      const c = Number(cellRow.c);
      if (!Number.isInteger(r) || !Number.isInteger(c) || r < 1 || c < 1 || r > ESTIMATING_MAX_ROWS) continue;
      const cell: WorkCell = {};
      if (typeof cellRow.f === "string" && cellRow.f) cell.f = cellRow.f;
      if (typeof cellRow.v === "string" || typeof cellRow.v === "number" || typeof cellRow.v === "boolean" || cellRow.v == null) {
        if (cellRow.v != null) cell.v = cellRow.v;
      }
      if (typeof cellRow.z === "string" && cellRow.z) cell.z = cellRow.z;
      if (cell.f || cell.v != null || cell.z) {
        cells.set(r * SHEET_INDEX + c, cell);
        if (cell.f) formulas.note(r, c);
      }
      if (r > maxRow) maxRow = r;
      if (c > maxCol) maxCol = c;
    }
    const hidden = new Set<number>();
    if (Array.isArray(row.hiddenRows)) {
      for (const n of row.hiddenRows) if (Number.isInteger(n) && Number(n) > 0) hidden.add(Number(n));
    }
    return {
      name: row.name,
      maxRow,
      maxCol,
      hasTable: Boolean(row.hasTable),
      hiddenRows: hidden,
      cells,
      formulaCols: (r) => formulas.cols(r),
      cell(r: number, c: number) {
        return cells.get(r * SHEET_INDEX + c) ?? {};
      },
    };
  });
  return { sheets };
}

export function bookFromSealedExtract(sealed: Uint8Array, shopId: string, secret: string): WorkBook {
  try {
    const plain = openBuffer(Buffer.from(sealed), shopId, secret);
    const json: unknown = JSON.parse(gunzipSync(plain).toString("utf8"));
    return bookFromExtract(json);
  } catch (err) {
    if (err instanceof ImportError) throw err;
    throw new ImportError(ESTIMATING_REUPLOAD);
  }
}
