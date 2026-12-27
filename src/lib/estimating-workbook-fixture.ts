/**
 * Synthetic estimating workbook. Part numbers and prices are made up.
 * Nothing in here comes from a shop file.
 */
import * as XLSX from "xlsx";

export const SECRET_FILE = "SECRET_FILE_NAME_XYZ.xlsx";
export const SECRET_TAB = "SECRET_TAB_NAME_XYZ";
export const SECRET_PART = "SECRET_PART_XYZ";
export const SECRET_CELL = "SECRET_CELL_XYZ";

const CLEAN = (row: number) =>
  `TRIM(SUBSTITUTE(SUBSTITUTE(SUBSTITUTE(SUBSTITUTE(C${row}," ",""),"-",""),"/",""),CHAR(160),""))`;
const MATCH_W = (row: number) => `IFERROR(MATCH(U${row},PreferredKey,0),"")`;
const MATCH_V = (row: number) => `IFERROR(MATCH(U${row},FallbackKey,0),"")`;

type Line = {
  row: number;
  qty?: number | null;
  part: string;
  supplied?: boolean;
  special?: boolean;
  forceFallback?: boolean;
  manualPart?: string;
  manualDescription?: string;
};

type ExtraSum = {
  sumRow: number;
  sumStart: number;
  sumEnd: number;
  material: number;
  hours: number;
};

type AssemblySpec = {
  code: string;
  description: string;
  inSummary: boolean;
  lines: Line[];
  material: number;
  hours: number;
  sumRow: number;
  sumStart: number;
  sumEnd: number;
  extraSums?: ExtraSum[];
};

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

function formulas(ws: XLSX.WorkSheet, row: number) {
  put(ws, `U${row}`, { t: "s", f: CLEAN(row), v: "" });
  put(ws, `W${row}`, { t: "s", f: MATCH_W(row), v: "" });
  put(ws, `V${row}`, { t: "s", f: MATCH_V(row), v: "" });
}

function assemblySheet(spec: AssemblySpec): XLSX.WorkSheet {
  const ws = XLSX.utils.aoa_to_sheet([
    ["Assembly", spec.code],
    [],
    ["Qty", "Part", "Description"],
  ]);
  put(ws, "C10", { t: "s", v: "Install labor" });
  put(ws, "A6", { t: "s", v: "Raw material" });
  put(ws, "I6", { t: "n", v: spec.material });
  put(ws, "A16", { t: "s", v: "Engineering Hours" });
  put(ws, "I16", { t: "n", v: 0 });
  put(ws, "A17", { t: "s", v: "Shop Hours" });
  put(ws, "I17", { t: "n", v: spec.hours });
  put(ws, "A18", { t: "s", v: "Field Hours" });
  put(ws, "I18", { t: "n", v: 0 });
  formulas(ws, 53);
  for (const line of spec.lines) {
    formulas(ws, line.row);
    if (line.qty != null) put(ws, `B${line.row}`, { t: "n", v: line.qty });
    put(ws, `C${line.row}`, { t: "s", v: line.part });
    if (line.supplied) put(ws, `D${line.row}`, { t: "s", v: "Y" });
    if (line.special) put(ws, `F${line.row}`, { t: "n", v: 1 });
    if (line.forceFallback) put(ws, `G${line.row}`, { t: "n", v: 1 });
    if (line.manualPart) put(ws, `AD${line.row}`, { t: "s", v: line.manualPart });
    if (line.manualDescription) put(ws, `AE${line.row}`, { t: "s", v: line.manualDescription });
  }
  const sums: ExtraSum[] = [
    { sumRow: spec.sumRow, sumStart: spec.sumStart, sumEnd: spec.sumEnd, material: spec.material, hours: spec.hours },
    ...(spec.extraSums ?? []),
  ];
  for (const sum of sums) {
    put(ws, `M${sum.sumRow}`, { t: "n", f: `SUM(M${sum.sumStart}:M${sum.sumEnd})`, v: sum.hours });
    put(ws, `Q${sum.sumRow}`, { t: "n", f: `SUM(Q${sum.sumStart}:Q${sum.sumEnd})`, v: sum.material });
  }
  return ws;
}

function preferredSheet(): XLSX.WorkSheet {
  const rows: (string | number)[][] = [
    ["Legacy", "Manufacturer", "Part number", "Description", "", "Price date", "Supplier", "NET", "Hours"],
    ["", "Manufacturer", "Part number", "Description", "", "Price date", "Supplier", "NET", "Hours"],
  ];
  const add = (part: string, price: number, hours: number, date = "2026-03-01", description = "Widget") => {
    rows.push(["", "ACME", part, description, "", date, "North", price, hours]);
  };
  add("PN-100", 10, 1.5);
  add("PN 100", 99, 9, "2026-01-01", "Duplicate of PN-100");
  add("PN-200", 20, 2, "2026-03-01", "Pump");
  add("PN-BOTH", 50, 0.5, "2026-03-01", "Shared");
  add("PN-CS", 30, 1, "2026-03-01", "Supplied");
  add("PN-ZERO", 8, 0.25);
  add(SECRET_PART, 3, 0.1, "2026-03-01", SECRET_CELL);
  rows.push(["SECTION", "", "", "", "", "", "", "", ""]);
  rows.push(["", "Manufacturer", "Part number", "Description", "", "Price date", "Supplier", "NET", "Hours"]);
  for (let i = 1; i <= 30; i += 1) add(`PN-X${String(i).padStart(3, "0")}`, 1, 0.1);
  const ws = XLSX.utils.aoa_to_sheet(rows);
  ws["!merges"] = [{ s: { r: 9, c: 0 }, e: { r: 9, c: 8 } }];
  return ws;
}

function fallbackSheet(): XLSX.WorkSheet {
  const rows: (string | number)[][] = [
    [],
    ["", "Manufacturer", "Part number", "Description", "", "Price date", "Supplier", "NET", "Hours"],
    ["", "ACME", "PN-BOTH", "Shared fallback", "", "2026-03-01", "South", 5, 0.5],
    ["", "ACME", "PN-FALL", "Fallback only", "", "2026-03-01", "South", 12, 3],
    ["", "ACME", "PN-HIDE", "Hidden row", "", "2026-03-01", "South", 7, 0.2],
    ["", "ACME", "PN-FALL", "Fallback duplicate", "", "2026-03-01", "South", 99, 1],
    ["", "ACME", "PN-ONLY", "Fallback extra", "", "2026-03-01", "South", 4, 0.4],
  ];
  const ws = XLSX.utils.aoa_to_sheet(rows);
  ws["!autofilter"] = { ref: "A2:I7" };
  ws["!rows"] = [];
  ws["!rows"][4] = { hidden: true };
  return ws;
}

function ratesSheet(): XLSX.WorkSheet {
  const labels: [string, number][] = [
    ["Shop", 85],
    ["Engineering", 120],
    ["Overtime", 127.5],
    ["PM in-house", 95],
    ["PM field", 140],
    ["Misc percent", 0.08],
    ["Mark-up percent", 0.15],
    ["Rework mark-up", 0.1],
    ["Customer-supplied mark-up", 0.05],
    ["Sales tax", 0.07],
    ["Duties", 0.02],
    ["Multiplier", 1.2],
    ["Subcontract material mark-up", 0.12],
    ["Subcontract labor mark-up", 0.18],
    ["Added PM", 25],
    ["Start-up", 160],
    ["Stand-by", 90],
    ["Night", 110],
    ["Travel", 75],
    ["Per diem", 40],
  ];
  const rows: (string | number)[][] = [["Label", "Value"]];
  for (const [label, value] of labels) rows.push([label, value]);
  return XLSX.utils.aoa_to_sheet(rows);
}

function customerSheet(): XLSX.WorkSheet {
  const ws = XLSX.utils.aoa_to_sheet([["Part"]]);
  put(ws, "C1", { t: "s", v: "Part" });
  put(ws, "AB1", { t: "s", v: "Raw material" });
  put(ws, "AC1", { t: "s", v: "Misc material" });
  put(ws, "AD1", { t: "s", v: "Markup" });
  put(ws, "C2", { t: "s", v: "PN-100" });
  put(ws, "AB2", { t: "n", v: 9 });
  put(ws, "AC2", { t: "n", v: 1 });
  put(ws, "AD2", { t: "n", v: 0.2 });
  return ws;
}

function summarySheet(specs: AssemblySpec[]): XLSX.WorkSheet {
  const rows: string[][] = [["Code", "", "Description"]];
  for (const spec of specs) {
    if (!spec.inSummary) continue;
    rows.push([spec.code, "", spec.description]);
  }
  return XLSX.utils.aoa_to_sheet(rows);
}

export function assemblySpecs(): AssemblySpec[] {
  const simple = (n: number, inSummary: boolean): AssemblySpec => ({
    code: `ASM-${String(n).padStart(2, "0")}`,
    description: `Panel ${n}`,
    inSummary,
    lines: [{ row: 53, qty: 1, part: "PN-100" }],
    material: 10,
    hours: 1.5,
    sumRow: 178,
    sumStart: 53,
    sumEnd: 177,
  });
  const specs: AssemblySpec[] = [
    {
      code: "ASM-01",
      description: "Panel 01",
      inSummary: true,
      lines: [
        { row: 53, qty: 2, part: "PN-100" },
        { row: 54, qty: 1, part: "PN-200" },
      ],
      material: 40,
      hours: 5,
      sumRow: 178,
      sumStart: 53,
      sumEnd: 177,
    },
    {
      code: "ASM-02",
      description: "Panel 02",
      inSummary: true,
      lines: [
        { row: 53, qty: null, part: "PN-ZERO" },
        { row: 54, qty: 1, part: "PN-100", special: true },
      ],
      material: 10,
      hours: 1.5,
      sumRow: 178,
      sumStart: 53,
      sumEnd: 177,
    },
    {
      code: "ASM-03",
      description: "Panel 03",
      inSummary: true,
      lines: [{ row: 53, qty: 3, part: "PN-BOTH", forceFallback: true }],
      material: 15,
      hours: 1.5,
      sumRow: 178,
      sumStart: 53,
      sumEnd: 177,
    },
    {
      code: "ASM-04",
      description: "Panel 04",
      inSummary: true,
      lines: [{ row: 53, qty: 2, part: "PN-CS", supplied: true }],
      material: 0,
      hours: 2,
      sumRow: 178,
      sumStart: 53,
      sumEnd: 177,
    },
    {
      code: "ASM-05",
      description: "Panel 05",
      inSummary: true,
      lines: [{ row: 53, qty: 1, part: "NOTINLIST", manualPart: "MANUAL-1", manualDescription: "Manual widget" }],
      material: 0,
      hours: 0,
      sumRow: 178,
      sumStart: 53,
      sumEnd: 177,
    },
    {
      code: "ASM-06",
      description: "Empty panel",
      inSummary: true,
      lines: [],
      material: 0,
      hours: 0,
      sumRow: 178,
      sumStart: 53,
      sumEnd: 177,
    },
    {
      code: "ASM-07",
      description: "Panel 07",
      inSummary: true,
      lines: [
        { row: 195, qty: 4, part: "PN-FALL" },
        { row: 459, qty: 2, part: "PN-100" },
        { row: 485, qty: 1, part: "PN-200" },
      ],
      material: 48,
      hours: 12,
      sumRow: 458,
      sumStart: 195,
      sumEnd: 457,
      extraSums: [{ sumRow: 486, sumStart: 459, sumEnd: 485, material: 40, hours: 5 }],
    },
  ];
  for (let n = 8; n <= 20; n += 1) specs.push(simple(n, n !== 20));
  return specs;
}

/**
 * One assembly whose row-1 DA–DH hours are formulas.
 * DA1 and DD1 have no cached value. DC1 is a SUM of formula cells.
 * The used range still reaches those columns because the cells exist.
 */
export function hourTemplateWorkbook(): { bytes: Uint8Array; filename: string } {
  const list = XLSX.utils.aoa_to_sheet([
    ["Legacy", "Manufacturer", "Part number", "Description", "", "Price date", "Supplier", "NET", "Hours"],
    ["", "Manufacturer", "Part number", "Description", "", "Price date", "Supplier", "NET", "Hours"],
    ["", "ACME", "HOUR-PN", "Hour part", "", "2026-04-01", "North", 10, 1.5],
  ]);
  const asm = XLSX.utils.aoa_to_sheet([["Assembly", "HOUR-ASM"]]);
  formulas(asm, 53);
  put(asm, "B53", { t: "n", v: 1 });
  put(asm, "C53", { t: "s", v: "HOUR-PN" });
  put(asm, "M53", { t: "n", f: "1" });
  put(asm, "M54", { t: "n", v: 2 });
  put(asm, "M178", { t: "n", v: 2.4 });
  put(asm, "M179", { t: "n", v: 0.6 });
  put(asm, "DA1", { t: "n", f: "M178" });
  put(asm, "DB1", { t: "n", f: "0" });
  put(asm, "DC1", { t: "n", f: "SUM(M53:M54)" });
  put(asm, "DD1", { t: "n", f: "$M$179" });
  put(asm, "DE1", { t: "n", f: "0" });
  put(asm, "DF1", { t: "n", f: "0" });
  put(asm, "DG1", { t: "n", f: "0" });
  put(asm, "DH1", { t: "n", f: "0" });
  put(asm, "DA3", { t: "s", v: "Eng Hours" });
  put(asm, "DC3", { t: "s", v: "Shop Hours" });
  put(asm, "DD3", { t: "s", v: "SU/DB Hours" });
  put(asm, "I6", { t: "n", v: 10 });
  put(asm, "A16", { t: "s", v: "Engineering Hours" });
  put(asm, "I16", { t: "n", v: 2.4 });
  put(asm, "A17", { t: "s", v: "Shop Hours" });
  put(asm, "I17", { t: "n", v: 3 });
  put(asm, "A18", { t: "s", v: "Field Hours" });
  put(asm, "I18", { t: "n", v: 0.6 });
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, list, "Main list");
  XLSX.utils.book_append_sheet(book, asm, "HOUR-ASM");
  const out = XLSX.write(book, { type: "buffer", bookType: "xlsx" }) as Buffer;
  return { bytes: new Uint8Array(out), filename: "hour-template.xlsx" };
}

/** Same hour row with cached formula results, written as .xlsb when SheetJS can. */
export function hourTemplateXlsb(): Uint8Array | null {
  const asm = XLSX.utils.aoa_to_sheet([["Assembly", "HOUR-XLSB"]]);
  formulas(asm, 53);
  put(asm, "B53", { t: "n", v: 1 });
  put(asm, "C53", { t: "s", v: "HOUR-PN" });
  put(asm, "I16", { t: "n", v: 2.4 });
  put(asm, "I17", { t: "n", v: 3 });
  put(asm, "I18", { t: "n", v: 0.6 });
  put(asm, "DA1", { t: "n", f: "1+1.4", v: 2.4 });
  put(asm, "DB1", { t: "n", f: "0", v: 0 });
  put(asm, "DC1", { t: "n", f: "1+2", v: 3 });
  put(asm, "DD1", { t: "n", f: "0.6", v: 0.6 });
  put(asm, "DE1", { t: "n", f: "0", v: 0 });
  put(asm, "DF1", { t: "n", f: "0", v: 0 });
  put(asm, "DG1", { t: "n", f: "0", v: 0 });
  put(asm, "DH1", { t: "n", f: "0", v: 0 });
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, asm, "HOUR-XLSB");
  try {
    return new Uint8Array(XLSX.write(book, { type: "buffer", bookType: "xlsb" }) as Buffer);
  } catch {
    return null;
  }
}

export function syntheticWorkbook(): { bytes: Uint8Array; filename: string } {
  const specs = assemblySpecs();
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, preferredSheet(), "Main list");
  XLSX.utils.book_append_sheet(book, fallbackSheet(), "Alt list");
  XLSX.utils.book_append_sheet(book, summarySheet(specs), "Assembly index");
  XLSX.utils.book_append_sheet(book, ratesSheet(), "Shop rates");
  XLSX.utils.book_append_sheet(book, customerSheet(), "Part templates");
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([[SECRET_CELL, "takeoff"]]), SECRET_TAB);
  const broken = XLSX.utils.aoa_to_sheet([[]]);
  put(broken, "C53", { t: "s", v: "ORPHAN" });
  put(broken, "U53", { t: "s", f: "NotARealName", v: "#NAME?" });
  XLSX.utils.book_append_sheet(book, broken, "Variant");
  for (const spec of specs) XLSX.utils.book_append_sheet(book, assemblySheet(spec), spec.code);
  const out = XLSX.write(book, { type: "buffer", bookType: "xlsx", cellDates: true }) as Buffer;
  return { bytes: new Uint8Array(out), filename: SECRET_FILE };
}

function catalogList(parts: Array<[string, number, number]>, hoursHeader = "Hours"): XLSX.WorkSheet {
  const rows: (string | number)[][] = [
    ["", "Manufacturer", "Part number", "Description", "", "Price date", "Supplier", "NET", hoursHeader],
    ["", "Manufacturer", "Part number", "Description", "", "Price date", "Supplier", "NET", hoursHeader],
  ];
  for (const [part, price, hours] of parts) rows.push(["", "ACME", part, "Widget", "", "2026-04-01", "North", price, hours]);
  return XLSX.utils.aoa_to_sheet(rows);
}

/**
 * Three named price lists plus one assembly tab and a small side list.
 * PN-CAT is on every named list at a different price. The assembly uses the
 * PARTLIST price, not the lower ones.
 */
export function namedCatalogWorkbook(): { bytes: Uint8Array; filename: string } {
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, catalogList([["PN-CAT", 40, 1], ["PN-ONLY-A", 3, 0.5]]), "PARTLIST");
  XLSX.utils.book_append_sheet(book, catalogList([["PN-CAT", 4, 2], ["PN-ONLY-B", 8, 1]], "Shop hours"), "SpecialPricing");
  XLSX.utils.book_append_sheet(book, catalogList([["PN-CAT", 1, 1], ["PN-ONLY-C", 6, 1]]), "GVOSS All Templates");
  XLSX.utils.book_append_sheet(book, catalogList([["PN-PREF", 2, 1]]), "Side list");
  const spec: AssemblySpec = {
    code: "ASM-CAT",
    description: "Catalog panel",
    inSummary: false,
    lines: [
      { row: 53, qty: 1, part: "PN-CAT" },
      { row: 54, qty: 2, part: "PN-ONLY-B" },
    ],
    material: 56,
    hours: 3,
    sumRow: 178,
    sumStart: 53,
    sumEnd: 177,
  };
  XLSX.utils.book_append_sheet(book, assemblySheet(spec), spec.code);
  const out = XLSX.write(book, { type: "buffer", bookType: "xlsx", cellDates: true }) as Buffer;
  return { bytes: new Uint8Array(out), filename: "catalogs.xlsx" };
}

/**
 * Same three tabs. GVOSS prices and hours are formulas with a cached number.
 * The cache is the price the sheet shows. The formula text is not a shop value.
 */
export function formulaCatalogWorkbook(): { bytes: Uint8Array; filename: string } {
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, catalogList([["PN-CAT", 40, 1], ["PN-ONLY-A", 3, 0.5]]), "PARTLIST");
  XLSX.utils.book_append_sheet(book, catalogList([["PN-CAT", 4, 2], ["PN-ONLY-B", 8, 1]], "Shop hours"), "SpecialPricing");
  const gvoss = catalogList([["PN-CAT", 1, 1], ["PN-ONLY-C", 6, 1]]);
  gvoss.H3 = { t: "n", f: "1+0", v: 1 };
  gvoss.I3 = { t: "n", f: "1+0", v: 1 };
  gvoss.H4 = { t: "n", f: "6+0", v: 6 };
  gvoss.I4 = { t: "n", f: "1+0", v: 1 };
  XLSX.utils.book_append_sheet(book, gvoss, "GVOSS All Templates");
  const out = XLSX.write(book, { type: "buffer", bookType: "xlsx", cellDates: true }) as Buffer;
  return { bytes: new Uint8Array(out), filename: "formula-catalogs.xlsx" };
}

/** GVOSS has a part row and no price. The other two lists have prices. */
export function blankGvossCatalogWorkbook(): { bytes: Uint8Array; filename: string } {
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, catalogList([["PN-A", 40, 1]]), "PARTLIST");
  XLSX.utils.book_append_sheet(book, catalogList([["PN-B", 4, 1]], "Shop hours"), "SpecialPricing");
  const rows: (string | number)[][] = [
    ["", "Manufacturer", "Part number", "Description", "", "Price date", "Supplier", "NET", "Hours"],
    ["", "Manufacturer", "Part number", "Description", "", "Price date", "Supplier", "NET", "Hours"],
    ["", "ACME", "PN-G", "Widget", "", "2026-04-01", "North", "", ""],
  ];
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(rows), "GVOSS All Templates");
  const out = XLSX.write(book, { type: "buffer", bookType: "xlsx", cellDates: true }) as Buffer;
  return { bytes: new Uint8Array(out), filename: "blank-gvoss.xlsx" };
}

/** About `tabs` sheets in the same shape as the small fixture. Names are made up. */
export function manyTabWorkbook(tabs: number): Uint8Array {
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, preferredSheet(), "Main list");
  const assemblies = Math.max(0, tabs - 1);
  for (let n = 1; n <= assemblies; n += 1) {
    const spec: AssemblySpec = {
      code: `T-${String(n).padStart(3, "0")}`,
      description: `Panel ${n}`,
      inSummary: false,
      lines: [{ row: 53, qty: 1, part: "PN-100" }],
      material: 10,
      hours: 1.5,
      sumRow: 178,
      sumStart: 53,
      sumEnd: 177,
    };
    XLSX.utils.book_append_sheet(book, assemblySheet(spec), spec.code);
  }
  return new Uint8Array(XLSX.write(book, { type: "buffer", bookType: "xlsx" }) as Buffer);
}

/**
 * Synthetic collisions. COLL-OLD matches a material part that already exists.
 * COLL-NEW matches a part this workbook inserts and is priced on each named
 * catalog. COLL-BIT is only a material part, so it can be a member. COLL-OLD
 * also lists COLL-NEW, which is an assembly and must not become a member.
 * Two list rows share a stored part number after the 120-character cut, and
 * COLL-DUP is repeated.
 */
export function collisionWorkbook(): Uint8Array {
  const stem = "A".repeat(120);
  const rows: (string | number)[][] = [
    ["Legacy", "Manufacturer", "Part number", "Description", "", "Price date", "Supplier", "NET", "Hours"],
    ["", "Manufacturer", "Part number", "Description", "", "Price date", "Supplier", "NET", "Hours"],
    ["", "ACME", "COLL-NEW", "New material", "", "2026-05-01", "North", 4, 0.4],
    ["", "ACME", "COLL-BIT", "Bit", "", "2026-05-01", "North", 4, 0.4],
    ["", "ACME", "COLL-DUP", "First", "", "2026-05-01", "North", 2, 0.2],
    ["", "ACME", "COLL-DUP", "Second", "", "2026-05-01", "North", 9, 0.9],
    ["", "ACME", `${stem}X`, "Long", "", "2026-05-01", "North", 1, 0.1],
    ["", "ACME", `${stem}Y`, "Long twin", "", "2026-05-01", "North", 3, 0.3],
  ];
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(rows), "Main list");
  XLSX.utils.book_append_sheet(book, catalogList([["COLL-NEW", 11, 0.4]]), "PARTLIST");
  XLSX.utils.book_append_sheet(book, catalogList([["COLL-NEW", 7, 0.4]]), "SpecialPricing");
  XLSX.utils.book_append_sheet(book, catalogList([["COLL-NEW", 3, 0.4]]), "GVOSS All Templates");
  const asm = (code: string, parts: string[], material: number, hours: number): AssemblySpec => ({
    code,
    description: code,
    inSummary: false,
    lines: parts.map((part, i) => ({ row: 53 + i, qty: 1, part })),
    material,
    hours,
    sumRow: 178,
    sumStart: 53,
    sumEnd: 177,
  });
  XLSX.utils.book_append_sheet(book, assemblySheet(asm("COLL-OLD", ["COLL-BIT", "COLL-NEW"], 15, 0.8)), "COLL-OLD");
  XLSX.utils.book_append_sheet(book, assemblySheet(asm("COLL-NEW", ["COLL-BIT"], 4, 0.4)), "COLL-NEW");
  XLSX.utils.book_append_sheet(book, assemblySheet(asm("COLL-OK", ["COLL-BIT"], 4, 0.4)), "COLL-OK");
  return new Uint8Array(XLSX.write(book, { type: "buffer", bookType: "xlsx" }) as Buffer);
}

/** A preferred list longer than the shared importer's 5,000-row cap. */
export function wideListWorkbook(count: number): Uint8Array {
  const rows: (string | number)[][] = [
    [],
    ["", "Manufacturer", "Part number", "Description", "", "Price date", "Supplier", "NET", "Hours"],
  ];
  for (let i = 1; i <= count; i += 1) {
    rows.push(["", "ACME", `WIDE-${i}`, "Wide", "", "2026-04-02", "North", 2, 0.2]);
  }
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(rows), "Main list");
  return new Uint8Array(XLSX.write(book, { type: "buffer", bookType: "xlsx" }) as Buffer);
}
