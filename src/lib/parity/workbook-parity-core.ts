/**
 * Parity between the CROK estimating import and a spreadsheet program, on synthetic data only.
 *
 * The parity data set is the block totals a spreadsheet program computed and cached in the
 * synthetic reference workbook (material in column Q, hours in column M, on each SUM row).
 * compareParity fails any assembly whose CROK-computed total is off by more than the tolerance.
 */
import { colIndex, type WorkBook } from "../estimating-workbook-core.ts";
import type { ParitySpec } from "./synthetic-parity-workbook.ts";

/** Money: one cent. Hours: a thousandth of an hour. Raising either needs a reviewed change. */
export const PARITY_MONEY_TOLERANCE = 0.01;
export const PARITY_HOURS_TOLERANCE = 0.001;

export type ParityRow = { code: string; material: number; hours: number };
export type ParityMiss = { code: string; field: "material" | "hours" | "missing"; actual: number | null; expected: number | null };

const CSV_HEADER = "assembly,material,hours";

function cached(book: WorkBook, sheetName: string, row: number, col: string): number {
  const sheet = book.sheets.find((s) => s.name === sheetName);
  if (!sheet) throw new Error(`Synthetic tab ${sheetName} is missing.`);
  const v = sheet.cell(row, colIndex(col)).v;
  if (typeof v !== "number" || !Number.isFinite(v)) {
    throw new Error(`${sheetName} ${col}${row} has no computed value. Recalculate with scripts/parity-recalc.mjs.`);
  }
  return v;
}

/** Spreadsheet-computed totals per assembly, read from the cached SUM-row values. */
export function parityRowsFromBook(book: WorkBook, spec: ParitySpec): ParityRow[] {
  return spec.assemblies.map((a) => ({
    code: a.code,
    material: a.sumRows.reduce((sum, r) => sum + cached(book, a.code, r, "Q"), 0),
    hours: a.sumRows.reduce((sum, r) => sum + cached(book, a.code, r, "M"), 0),
  }));
}

/** Fixed-width numbers so the stored CSV diff stays readable and stable. */
export function parityCsv(rows: readonly ParityRow[]): string {
  const lines = rows.map((r) => `${r.code},${r.material.toFixed(6)},${r.hours.toFixed(6)}`);
  return [CSV_HEADER, ...lines].join("\n") + "\n";
}

export function parseParityCsv(text: string): ParityRow[] {
  const lines = text.trim().split(/\r?\n/);
  if (lines[0] !== CSV_HEADER) throw new Error("The parity CSV header changed.");
  return lines.slice(1).map((line) => {
    const [code, material, hours] = line.split(",");
    const row = { code: String(code), material: Number(material), hours: Number(hours) };
    if (!row.code || !Number.isFinite(row.material) || !Number.isFinite(row.hours)) throw new Error(`Bad parity row: ${line}`);
    return row;
  });
}

/** Every expected assembly must be present, and each total within its tolerance. */
export function compareParity(
  actual: readonly ParityRow[],
  expected: readonly ParityRow[],
  tolerance = { money: PARITY_MONEY_TOLERANCE, hours: PARITY_HOURS_TOLERANCE },
): ParityMiss[] {
  const byCode = new Map(actual.map((r) => [r.code, r]));
  const misses: ParityMiss[] = [];
  for (const want of expected) {
    const got = byCode.get(want.code);
    if (!got) {
      misses.push({ code: want.code, field: "missing", actual: null, expected: null });
      continue;
    }
    if (Math.abs(got.material - want.material) > tolerance.money) {
      misses.push({ code: want.code, field: "material", actual: got.material, expected: want.material });
    }
    if (Math.abs(got.hours - want.hours) > tolerance.hours) {
      misses.push({ code: want.code, field: "hours", actual: got.hours, expected: want.hours });
    }
  }
  return misses;
}
