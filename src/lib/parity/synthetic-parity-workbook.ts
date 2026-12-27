/**
 * Fully synthetic reference workbook for the estimating parity check.
 *
 * Every part number, description, price, hour value, tab name, and file name here is generated
 * from a fixed seed. Nothing comes from a shop workbook, and no shop workbook is ever read.
 * The layout follows the template shape the estimating import already understands (the same
 * shape as estimating-workbook-fixture.ts): a main price list, an alternate list, an assembly
 * index, shop rates, and one tab per assembly with lines from row 53 and SUM rows.
 *
 * Line extensions and the block totals are real spreadsheet formulas. A spreadsheet program
 * (LibreOffice, headless, on a local machine) computes them; scripts/parity-recalc.mjs stores that
 * recalculated copy and the values it computed. CI then runs the CROK import on that copy and
 * checks that CROK's own totals match the spreadsheet's within the tolerance.
 */
import * as XLSX from "xlsx";

export const PARITY_SEED = 20261217;
export const PARITY_ASSEMBLY_FILE = "synthetic-parity-assemblies.xlsx";
export const PARITY_ASSEMBLY_CSV = "synthetic-parity-assemblies.csv";
export const SYNTHETIC_PART = /^SYN-[PF]\d{3}$/;
export const SYNTHETIC_TAB = /^(Main list|Alt list|Assembly index|Shop rates|SYN-A\d{2})$/;

const MAIN = "Main list";
const ALT = "Alt list";
const MAIN_RANGE = "'Main list'!$C$3:$I$80";
const ALT_RANGE = "'Alt list'!$C$3:$I$40";
const FIRST_LINE = 53;
const BLOCK_ONE_END = 177;
const BLOCK_ONE_SUM = 178;
const BLOCK_TWO_START = 195;

/** mulberry32: small, fixed, and the same on every machine. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export type ParityPart = { part: string; description: string; price: number; hours: number };
export type ParityLine = { row: number; qty: number; part: string; supplied: boolean; fallback: boolean };
export type ParityAssembly = {
  code: string;
  description: string;
  lines: ParityLine[];
  /** Row of each SUM row: block one at 178, block two (when used) right after its last line. */
  sumRows: number[];
};
export type ParitySpec = { main: ParityPart[]; alt: ParityPart[]; assemblies: ParityAssembly[] };

const money = (n: number) => Math.round(n * 100) / 100;

/** The whole synthetic data set, from the seed. Pure: the same call gives the same spec. */
export function paritySpec(seed = PARITY_SEED): ParitySpec {
  const next = rng(seed);
  const between = (lo: number, hi: number) => lo + next() * (hi - lo);
  const pick = <T,>(list: readonly T[]) => list[Math.floor(next() * list.length)]!;
  const main: ParityPart[] = [];
  for (let i = 1; i <= 36; i += 1) {
    main.push({
      part: `SYN-P${String(i).padStart(3, "0")}`,
      description: `Synthetic item ${i}`,
      price: money(between(0.85, 425)),
      hours: money(between(0.05, 3.5)),
    });
  }
  const alt: ParityPart[] = [];
  for (let i = 1; i <= 10; i += 1) {
    alt.push({
      part: `SYN-F${String(i).padStart(3, "0")}`,
      description: `Synthetic alternate ${i}`,
      price: money(between(1.1, 260)),
      hours: money(between(0.1, 2.5)),
    });
  }
  const assemblies: ParityAssembly[] = [];
  for (let a = 1; a <= 12; a += 1) {
    const lines: ParityLine[] = [];
    const count = 3 + Math.floor(next() * 12);
    const used = new Set<string>();
    const addLine = (row: number) => {
      const fromAlt = next() < 0.2;
      let part = fromAlt ? pick(alt).part : pick(main).part;
      while (used.has(part)) part = next() < 0.2 ? pick(alt).part : pick(main).part;
      used.add(part);
      lines.push({
        row,
        qty: 1 + Math.floor(next() * 24),
        part,
        supplied: next() < 0.1,
        fallback: part.startsWith("SYN-F") && next() < 0.5,
      });
    };
    for (let i = 0; i < count; i += 1) addLine(FIRST_LINE + i);
    const sumRows = [BLOCK_ONE_SUM];
    if (a % 3 === 0) {
      const extra = 2 + Math.floor(next() * 4);
      for (let i = 0; i < extra; i += 1) addLine(BLOCK_TWO_START + i);
      sumRows.push(BLOCK_TWO_START + extra);
    }
    assemblies.push({ code: `SYN-A${String(a).padStart(2, "0")}`, description: `Synthetic assembly ${a}`, lines, sumRows });
  }
  return { main, alt, assemblies };
}

function touch(ws: XLSX.WorkSheet, row: number, col: number) {
  const range = XLSX.utils.decode_range(ws["!ref"] || "A1");
  range.s.r = Math.min(range.s.r, row - 1);
  range.s.c = Math.min(range.s.c, col - 1);
  range.e.r = Math.max(range.e.r, row - 1);
  range.e.c = Math.max(range.e.c, col - 1);
  ws["!ref"] = XLSX.utils.encode_range(range);
}

function put(ws: XLSX.WorkSheet, addr: string, cell: XLSX.CellObject) {
  ws[addr] = cell;
  const decoded = XLSX.utils.decode_cell(addr);
  touch(ws, decoded.r + 1, decoded.c + 1);
}

const CLEAN = (row: number) =>
  `TRIM(SUBSTITUTE(SUBSTITUTE(SUBSTITUTE(SUBSTITUTE(C${row}," ",""),"-",""),"/",""),CHAR(160),""))`;
const MATCH_W = (row: number) => `IFERROR(MATCH(U${row},PreferredKey,0),"")`;
const MATCH_V = (row: number) => `IFERROR(MATCH(U${row},FallbackKey,0),"")`;
const LOOKUP = (row: number, col: number) =>
  `IF(G${row}=1,VLOOKUP(C${row},${ALT_RANGE},${col},0),IFERROR(VLOOKUP(C${row},${MAIN_RANGE},${col},0),VLOOKUP(C${row},${ALT_RANGE},${col},0)))`;
/** Material extension: customer-supplied lines carry no material. */
const MATERIAL = (row: number) => `IF(D${row}="Y",0,B${row}*${LOOKUP(row, 6)})`;
/** Hours extension: every line, supplied or not. */
const HOURS = (row: number) => `B${row}*${LOOKUP(row, 7)}`;

function listSheet(parts: ParityPart[], leadBlank: boolean): XLSX.WorkSheet {
  const header = ["", "Manufacturer", "Part number", "Description", "", "Price date", "Supplier", "NET", "Hours"];
  const rows: (string | number)[][] = leadBlank ? [[], header] : [header, header];
  for (const p of parts) rows.push(["", "Synthetic Mfg", p.part, p.description, "", "2026-01-15", "Synthetic Supply", p.price, p.hours]);
  const ws = XLSX.utils.aoa_to_sheet(rows);
  // The alternate list is a filtered table, which is how the import tells it from the main list.
  if (leadBlank) ws["!autofilter"] = { ref: `A2:I${rows.length}` };
  return ws;
}

function ratesSheet(): XLSX.WorkSheet {
  const labels: [string, number][] = [
    ["Shop", 80], ["Engineering", 110], ["Overtime", 120], ["PM in-house", 90], ["PM field", 130],
    ["Misc percent", 0.05], ["Mark-up percent", 0.12], ["Rework mark-up", 0.1], ["Customer-supplied mark-up", 0.05],
    ["Sales tax", 0.06], ["Duties", 0.01], ["Multiplier", 1.1], ["Subcontract material mark-up", 0.1],
    ["Subcontract labor mark-up", 0.15], ["Added PM", 20], ["Start-up", 150], ["Stand-by", 85], ["Night", 100],
    ["Travel", 70], ["Per diem", 35],
  ];
  return XLSX.utils.aoa_to_sheet([["Label", "Value"], ...labels]);
}

function assemblySheet(spec: ParityAssembly): XLSX.WorkSheet {
  const ws = XLSX.utils.aoa_to_sheet([["Assembly", spec.code], [], ["Qty", "Part", "Description"]]);
  put(ws, "C10", { t: "s", v: "Install labor" });
  put(ws, "A6", { t: "s", v: "Raw material" });
  put(ws, "I6", { t: "n", f: spec.sumRows.map((r) => `Q${r}`).join("+"), v: 0 });
  put(ws, "A16", { t: "s", v: "Engineering Hours" });
  put(ws, "I16", { t: "n", v: 0 });
  put(ws, "A17", { t: "s", v: "Shop Hours" });
  put(ws, "I17", { t: "n", f: spec.sumRows.map((r) => `M${r}`).join("+"), v: 0 });
  put(ws, "A18", { t: "s", v: "Field Hours" });
  put(ws, "I18", { t: "n", v: 0 });
  for (const line of spec.lines) {
    const r = line.row;
    put(ws, `U${r}`, { t: "s", f: CLEAN(r), v: "" });
    put(ws, `W${r}`, { t: "s", f: MATCH_W(r), v: "" });
    put(ws, `V${r}`, { t: "s", f: MATCH_V(r), v: "" });
    put(ws, `B${r}`, { t: "n", v: line.qty });
    put(ws, `C${r}`, { t: "s", v: line.part });
    if (line.supplied) put(ws, `D${r}`, { t: "s", v: "Y" });
    if (line.fallback) put(ws, `G${r}`, { t: "n", v: 1 });
    put(ws, `M${r}`, { t: "n", f: HOURS(r), v: 0 });
    put(ws, `Q${r}`, { t: "n", f: MATERIAL(r), v: 0 });
  }
  const starts = [FIRST_LINE, BLOCK_TWO_START];
  spec.sumRows.forEach((sumRow, index) => {
    const start = starts[index]!;
    const end = index === 0 ? BLOCK_ONE_END : sumRow - 1;
    put(ws, `M${sumRow}`, { t: "n", f: `SUM(M${start}:M${end})`, v: 0 });
    put(ws, `Q${sumRow}`, { t: "n", f: `SUM(Q${start}:Q${end})`, v: 0 });
  });
  return ws;
}

/**
 * The synthetic workbook before any spreadsheet program has calculated it. Formula cells carry
 * a placeholder 0. scripts/parity-recalc.mjs has LibreOffice recalculate it.
 */
export function parityWorkbookUncalculated(spec = paritySpec()): Uint8Array {
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, listSheet(spec.main, false), MAIN);
  XLSX.utils.book_append_sheet(book, listSheet(spec.alt, true), ALT);
  XLSX.utils.book_append_sheet(
    book,
    XLSX.utils.aoa_to_sheet([["Code", "", "Description"], ...spec.assemblies.map((a) => [a.code, "", a.description])]),
    "Assembly index",
  );
  XLSX.utils.book_append_sheet(book, ratesSheet(), "Shop rates");
  for (const a of spec.assemblies) XLSX.utils.book_append_sheet(book, assemblySheet(a), a.code);
  const out = XLSX.write(book, { type: "buffer", bookType: "xlsx" }) as Buffer;
  return new Uint8Array(out);
}
