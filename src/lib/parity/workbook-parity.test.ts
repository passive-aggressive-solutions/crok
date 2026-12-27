/**
 * Estimating parity on fully synthetic workbooks (CI).
 *
 * The reference workbook in fixtures/ was generated from a seed and recalculated by LibreOffice
 * on a local machine (scripts/parity-recalc.mjs). This test runs the CROK estimating import on
 * that workbook and fails if any assembly total differs from what the spreadsheet computed by
 * more than the tolerance. It also proves the workbook holds only generated data, and that no
 * other spreadsheet file is in the repository.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { buildEstimate, suggestMapping, type WorkBook } from "../estimating-workbook-core.ts";
import { readEstimatingFile } from "../estimating-workbook-read.ts";
import {
  PARITY_ASSEMBLY_CSV,
  PARITY_ASSEMBLY_FILE,
  SYNTHETIC_PART,
  SYNTHETIC_TAB,
  paritySpec,
  parityWorkbookUncalculated,
  type ParitySpec,
} from "./synthetic-parity-workbook.ts";
import {
  PARITY_HOURS_TOLERANCE,
  PARITY_MONEY_TOLERANCE,
  compareParity,
  parityCsv,
  parityRowsFromBook,
  parseParityCsv,
  type ParityRow,
} from "./workbook-parity-core.ts";

const root = join(import.meta.dirname, "../../..");
const fixtures = join(import.meta.dirname, "fixtures");
const referenceBytes = () => new Uint8Array(readFileSync(join(fixtures, PARITY_ASSEMBLY_FILE)));
const expected = () => parseParityCsv(readFileSync(join(fixtures, PARITY_ASSEMBLY_CSV), "utf8"));

/** Plain arithmetic from the spec: same rules as the sheet formulas, no spreadsheet involved. */
function arithmetic(spec: ParitySpec): ParityRow[] {
  const main = new Map(spec.main.map((p) => [p.part, p]));
  const alt = new Map(spec.alt.map((p) => [p.part, p]));
  return spec.assemblies.map((a) => {
    let material = 0;
    let hours = 0;
    for (const line of a.lines) {
      const hit = line.fallback ? alt.get(line.part) : main.get(line.part) ?? alt.get(line.part);
      assert.ok(hit, line.part);
      if (!line.supplied) material += line.qty * hit.price;
      hours += line.qty * hit.hours;
    }
    return { code: a.code, material, hours };
  });
}

function cellText(book: WorkBook, sheet: string, row: number, col: number): string {
  const ws = book.sheets.find((s) => s.name === sheet);
  const cell = ws?.cell(row, col);
  if (!cell || cell.f) return "";
  const v = cell.v;
  return v == null ? "" : v instanceof Date ? v.toISOString().slice(0, 10) : String(v);
}

describe("synthetic estimating parity", () => {
  it("holds only generated synthetic data in the reference workbook", async () => {
    const spec = paritySpec();
    const [reference, generated] = await Promise.all([
      readEstimatingFile(referenceBytes(), "xlsx"),
      readEstimatingFile(parityWorkbookUncalculated(spec), "xlsx"),
    ]);
    assert.deepEqual(reference.sheets.map((s) => s.name), generated.sheets.map((s) => s.name));
    for (const sheet of reference.sheets) assert.match(sheet.name, SYNTHETIC_TAB);
    for (const p of [...spec.main, ...spec.alt]) assert.match(p.part, SYNTHETIC_PART);
    for (const sheet of generated.sheets) {
      for (let r = 1; r <= sheet.maxRow; r += 1) {
        for (let c = 1; c <= sheet.maxCol; c += 1) {
          assert.equal(cellText(reference, sheet.name, r, c), cellText(generated, sheet.name, r, c), `${sheet.name} r${r} c${c}`);
        }
      }
    }
    const ref = reference.sheets;
    for (const sheet of ref) {
      const gen = generated.sheets.find((s) => s.name === sheet.name)!;
      for (let r = 1; r <= sheet.maxRow; r += 1) {
        for (let c = 1; c <= sheet.maxCol; c += 1) {
          if (r <= gen.maxRow && c <= gen.maxCol) continue;
          assert.equal(cellText(reference, sheet.name, r, c), "", `extra value in ${sheet.name} r${r} c${c}`);
        }
      }
    }
  });

  it("stores exactly the totals the spreadsheet computed", async () => {
    const book = await readEstimatingFile(referenceBytes(), "xlsx");
    const rows = parityRowsFromBook(book, paritySpec());
    assert.equal(parityCsv(rows), readFileSync(join(fixtures, PARITY_ASSEMBLY_CSV), "utf8"));
    assert.ok(rows.every((r) => r.material > 0 && r.hours > 0));
  });

  it("agrees with plain arithmetic on the generated inputs", () => {
    assert.deepEqual(compareParity(arithmetic(paritySpec()), expected()), []);
  });

  it("matches the CROK estimating import to the spreadsheet within the tolerance", async () => {
    const book = await readEstimatingFile(referenceBytes(), "xlsx");
    const model = buildEstimate(book, suggestMapping(book), []);
    const spec = paritySpec();
    const converted = model.assemblies.map((a) => ({ code: a.code, material: a.material, hours: a.hours }));
    assert.deepEqual(compareParity(converted, expected()), []);
    for (const a of spec.assemblies) {
      const built = model.assemblies.find((row) => row.code === a.code);
      assert.ok(built, a.code);
      assert.equal(built.unresolved, 0, a.code);
      assert.equal(built.members.length, a.lines.length, a.code);
      assert.equal(built.materialOk, true, a.code);
      assert.equal(built.hoursOk, true, a.code);
    }
  });

  it("fails a total that is off by more than the tolerance, and passes one inside it", () => {
    const want = expected();
    const nudged = (field: "material" | "hours", by: number) =>
      want.map((r, i) => (i === 3 ? { ...r, [field]: r[field] + by } : r));
    assert.deepEqual(compareParity(nudged("material", PARITY_MONEY_TOLERANCE / 2), want), []);
    assert.deepEqual(compareParity(nudged("hours", PARITY_HOURS_TOLERANCE / 2), want), []);
    const money = compareParity(nudged("material", PARITY_MONEY_TOLERANCE * 3), want);
    assert.deepEqual(money.map((m) => [m.code, m.field]), [[want[3]!.code, "material"]]);
    const hours = compareParity(nudged("hours", PARITY_HOURS_TOLERANCE * 3), want);
    assert.deepEqual(hours.map((m) => [m.code, m.field]), [[want[3]!.code, "hours"]]);
    assert.deepEqual(compareParity(want.slice(1), want).map((m) => m.field), ["missing"]);
  });

  it("keeps every spreadsheet file in the repository synthetic", () => {
    let files: string[] = [];
    try {
      files = execFileSync("git", ["ls-files", "-z"], { cwd: root, encoding: "utf8" }).split("\0").filter(Boolean);
    } catch {
      return; // No git checkout (an unpacked release). The .gitignore rule still applies upstream.
    }
    const sheets = files.filter((f) => /\.(xlsx|xlsb|xlsm|xls|ods|numbers)$/i.test(f));
    for (const f of sheets) assert.match(f, /^src\/lib\/parity\/fixtures\/synthetic-[a-z0-9-]+\.xlsx$/, f);
    const ignore = readFileSync(join(root, ".gitignore"), "utf8");
    assert.match(ignore, /^\*\.xlsb$/m);
    assert.match(ignore, /^!src\/lib\/parity\/fixtures\/synthetic-\*\.xlsx$/m);
  });

  it("recalculates with LibreOffice when asked (local only)", { skip: process.env.CROK_PARITY_RECALC !== "1" }, async () => {
    const { recalcWithLibreOffice } = await import("../../../scripts/parity-recalc.mjs");
    const book = await readEstimatingFile(recalcWithLibreOffice(parityWorkbookUncalculated()), "xlsx");
    assert.deepEqual(compareParity(parityRowsFromBook(book, paritySpec()), expected()), []);
  });
});
