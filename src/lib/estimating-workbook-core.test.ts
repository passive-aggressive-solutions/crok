import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { deflateRawSync } from "node:zlib";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as XLSX from "xlsx";
import {
  auditText,
  assemblyMissJournal,
  assemblyMissText,
  assemblyDescription,
  assemblyTabDescription,
  lTypeDescription,
  usableAssemblyDescription,
  assemblyShape,
  blockingIssue,
  assemblyConflictOf,
  countAssemblyPartHits,
  commitPhaseNeedsBook,
  committingPreview,
  estimatingBatchActions,
  showEstimatingUndo,
  IMPORT_STOPPED,
  storedPartNumber,
  NAMED_CATALOGS,
  applyTemplate,
  buildEstimate,
  sheetTemplateHours,
  ESTIMATING_PREVIEW_PAGE,
  PREVIEW_BYTE_CAP,
  previewJson,
  previewPage,
  rawMaterialLabel,
  reviewFromModel,
  catalogSheetKey,
  classifyLine,
  colIndex,
  discoverLineBlocks,
  diagnoseAssembly,
  emptyAssemblyMiss,
  emptyMapping,
  formulaColumnIndex,
  excelTrim,
  lineBlockAt,
  lineBlockLimitOf,
  noteAssemblyMiss,
  matchNamedCatalog,
  matchShape,
  normalizePart,
  priceListRows,
  parseCleanup,
  parseSumRange,
  asDate,
  suggestMapping,
  suggestRateKind,
  type EstimatingMapping,
  type ExistingPart,
  type WorkBook,
  type WorkCell,
  type WorkSheet,
} from "./estimating-workbook-core.ts";
import { hourTemplateXlsb, namedCatalogWorkbook, syntheticWorkbook } from "./estimating-workbook-fixture.ts";
import { bookFromExtract, extractWorkbook } from "./estimating-workbook-extract.ts";
import { workbookFromXlsx, replaceStyles, sanitizeStylesXml, readEstimatingFile, xlsbNeedsConversion } from "./estimating-workbook-read.ts";
import { conversionEnv, convertXlsbToXlsx, findSoffice, libreOfficeArgs } from "./estimating-workbook-xlsb.ts";
import { openFileName, sealFileName } from "./estimating-workbook-seal.ts";

const CLEAN = (row: number) =>
  `=TRIM(SUBSTITUTE(SUBSTITUTE(SUBSTITUTE(SUBSTITUTE(C${row}," ",""),"-",""),"/",""),CHAR(160),""))`;

function storedZip(files: Array<[string, string]>): Uint8Array {
  const crc32 = (buf: Buffer) => {
    let c = ~0;
    for (let i = 0; i < buf.length; i += 1) {
      c ^= buf[i]!;
      for (let k = 0; k < 8; k += 1) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
    return ~c >>> 0;
  };
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const [name, text] of files) {
    const raw = Buffer.from(text);
    const comp = deflateRawSync(raw);
    const nameBuf = Buffer.from(name);
    const crc = crc32(raw);
    const local = Buffer.alloc(30 + nameBuf.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(comp.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    nameBuf.copy(local, 30);
    locals.push(local, comp);
    const central = Buffer.alloc(46 + nameBuf.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(comp.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    nameBuf.copy(central, 46);
    centrals.push(central);
    offset += local.length + comp.length;
  }
  const cd = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...locals, cd, eocd]));
}

function grid(name: string, cells: Record<string, WorkCell>, extra: Partial<WorkSheet> = {}): WorkSheet {
  const map = new Map<number, WorkCell>();
  let maxRow = 1;
  let maxCol = 1;
  for (const [addr, cell] of Object.entries(cells)) {
    const m = /^([A-Z]+)(\d+)$/.exec(addr);
    if (!m) throw new Error("bad address");
    const col = colIndex(m[1]);
    const row = Number(m[2]);
    maxRow = Math.max(maxRow, row);
    maxCol = Math.max(maxCol, col);
    map.set(row * 20000 + col, cell);
  }
  return {
    name,
    maxRow: extra.maxRow ?? maxRow,
    maxCol: extra.maxCol ?? maxCol,
    hasTable: extra.hasTable ?? false,
    hiddenRows: extra.hiddenRows,
    cell: (row, col) => map.get(row * 20000 + col) ?? {},
  };
}

function line(row: number, part: string, qty: number | null, flags: { g?: number; d?: string } = {}): Record<string, WorkCell> {
  const cells: Record<string, WorkCell> = {
    [`C${row}`]: { v: part },
    [`U${row}`]: { f: CLEAN(row) },
    [`W${row}`]: { f: `=IFERROR(MATCH(U${row},PreferredKey,0),"")` },
    [`V${row}`]: { f: `=MATCH(U${row},FallbackKey,0)` },
  };
  if (qty != null) cells[`B${row}`] = { v: qty };
  if (flags.g != null) cells[`G${row}`] = { v: flags.g };
  if (flags.d) cells[`D${row}`] = { v: flags.d };
  return cells;
}

describe("estimating workbook structure", () => {
  it("reads substitute characters from the formula and trims like Excel", () => {
    const dotted = parseCleanup('=TRIM(SUBSTITUTE(C53,".",""))', 53);
    assert.deepEqual(dotted?.chars, ["."]);
    assert.equal(normalizePart("A.B-C", dotted?.chars ?? []), "AB-C");
    const ordered = parseCleanup('=TRIM(SUBSTITUTE(SUBSTITUTE(C3,"a",""),"ab",""))', 3);
    assert.deepEqual(ordered?.chars, ["a", "ab"]);
    assert.equal(normalizePart("abx", ordered?.chars ?? []), "bx");
    assert.equal(excelTrim("  a   b  "), "a b");
    assert.equal(parseCleanup("=TRIM(C53)", 53), null);
    assert.equal(parseCleanup(CLEAN(4).replace("C4", "D4"), 4), null);
  });

  it("accepts an exact MATCH on column U and a single-column sum", () => {
    assert.equal(matchShape("=IFERROR(MATCH(U10,List,0),\"\")", 10), true);
    assert.equal(matchShape("=MATCH(U10,List)", 10), true);
    assert.equal(matchShape("=MATCH(V10,List,0)", 10), false);
    assert.equal(matchShape("=MATCH(U10,List,1)", 10), false);
    assert.equal(matchShape("=IFERROR(_xlfn.MATCH($U$10,'Price List'!$C:$C,FALSE),\"\")", 10), true);
    assert.equal(matchShape("=IFNA(_xlws.MATCH($U$10,List,FALSE),\"\")", 10), true);
    assert.equal(matchShape("=iferror( match( $u$10 , 'Price List'!$C:$C , false ) , \"\" )", 10), true);
    assert.equal(matchShape("=MATCH(U53,#NAME?,0)", 53), true);
    assert.equal(matchShape("=MATCH($U$53,#REF!,FALSE)", 53), true);
    assert.equal(matchShape("=MATCH(U53,PriceList,0)", 53), true);
    assert.equal(matchShape("=MATCH(U53,PriceList,1)", 53), false);
    assert.equal(matchShape("=MATCH( $U10 , List , false )", 10), true);
    assert.deepEqual(parseCleanup('=IF(C53<>"",SUBSTITUTE(TRIM(C53),"-",""),"")', 53)?.chars, ["-"]);
    assert.deepEqual(parseCleanup('=IF($C$53<>"",SUBSTITUTE(SUBSTITUTE(TRIM($C$53)," ",""),"-",""),"")', 53)?.chars, [" ", "-"]);
    assert.deepEqual(parseCleanup('=if( $c$53 <> "" , substitute( trim( $c$53 ) , "-" , "" ) , "" )', 53)?.chars, ["-"]);
    assert.equal(parseCleanup('=IF(N53<>"",SUBSTITUTE(TRIM(C53),"-",""),"")', 53), null);
    assert.equal(parseCleanup('=IF(C53<>"",SUM(D53+F53)*N53,"")', 53), null);
    assert.equal(matchShape("=MATCH(U10:U40,List,0)", 10), true);
    assert.equal(matchShape("=MATCH(U9:U40,List,0)", 10), false);
    assert.equal(matchShape("=MATCH('Price List'!U10,List,0)", 10), true);
    assert.equal(parseCleanup('=IFERROR(TRIM(SUBSTITUTE($C$53,"-","")),"")', 53)?.chars[0], "-");
    assert.equal(parseCleanup("=TRIM(SUBSTITUTE(C53:C80,\"-\",\"\"))", 53)?.chars[0], "-");
    assert.equal(parseCleanup("=TRIM(SUBSTITUTE(C53:C80,\"-\",\"\"))", 54), null);
    assert.deepEqual(parseSumRange("=SUM(Q53:Q177)"), { col: colIndex("Q"), r1: 53, r2: 177 });
    assert.deepEqual(parseSumRange("=SUBTOTAL(9,M195:M221)"), { col: colIndex("M"), r1: 195, r2: 221 });
    assert.equal(parseSumRange("=SUM(Q53:R177)"), null);
    assert.equal(parseSumRange("=SUM(A1:A2)+SUM(B1:B2)"), null);
    assert.equal(parseSumRange("=SUM(Q177:Q53)"), null);
  });

  it("replaces a link display of L with the assembly tab description", () => {
    assert.equal(usableAssemblyDescription("L"), "");
    assert.equal(usableAssemblyDescription("Part Number"), "");
    assert.equal(usableAssemblyDescription("Dash stand label"), "Dash stand label");
    const fromA = grid("Dash stand", { A1: { f: "=C7", v: "Dash stand label" }, C7: { v: "Part Number" } });
    assert.equal(assemblyTabDescription(fromA), "Dash stand label");
    assert.equal(assemblyDescription("L", fromA), "Dash stand label");
    assert.equal(assemblyDescription("Keep me", fromA), "Keep me");
    const fromC = grid("Bare kit", { A1: { f: '=HYPERLINK("#\'Bare kit\'!A1","L")', v: "L" }, C7: { v: "Bare kit label" } });
    assert.equal(assemblyDescription("L", fromC), "Bare kit label");
    const blank = grid("Empty kit", { C7: { v: "Part Number" } });
    assert.equal(assemblyDescription("L", blank), "L");
    assert.equal(
      lTypeDescription("PS-8A", "L", "Rack with power supply", "2", "#VALUE!"),
      "Rack with power supply",
    );
    assert.equal(
      lTypeDescription("NET-16", "L", "", "Sixteen port switch", ""),
      "Sixteen port switch",
    );
    assert.equal(lTypeDescription("PS-8A", "X", "Rack with power supply", "", ""), "");
    assert.equal(lTypeDescription("PS-8A", "L", "PS-8A", "2", "#VALUE!"), "");
  });

  it("keeps part lines inside the template blocks", () => {
    assert.equal(lineBlockAt(52), null);
    assert.equal(lineBlockAt(53)?.label, "Block 1");
    assert.equal(lineBlockAt(177)?.label, "Block 1");
    assert.equal(lineBlockAt(178), null);
    assert.equal(lineBlockAt(194), null);
    assert.equal(lineBlockAt(195), null);
    assert.equal(emptyMapping().lineBlockLimit, 500);
    const sheet = grid("ASM", {
      ...line(53, "PN-1", 2),
      ...line(54, "PN-1", null),
      ...line(60, "PN-1", 1),
      M60: { f: "=SUM(M53:M177)", v: 1 },
    });
    assert.equal(classifyLine(sheet, 52).kind, "outside");
    assert.equal(classifyLine(sheet, 53).kind, "part");
    assert.equal(classifyLine(sheet, 54).kind, "zero");
    assert.equal(classifyLine(sheet, 60).kind, "subtotal");
    assert.equal(assemblyShape(sheet), "assembly");
    const broken = grid("Variant", { U53: { f: "=NotARealName", v: "#NAME?" }, C53: { v: "ORPHAN" } }, { maxRow: 53 });
    assert.equal(assemblyShape(broken), "unrecognized");
    assert.equal(assemblyShape(grid("Takeoff", { A1: { v: "job" } })), "no");
    const lateOnly = grid("Later", { ...line(210, "PN-1", 1) }, { maxRow: 230 });
    assert.equal(assemblyShape(lateOnly), "assembly");
    const shifted = grid("Shifted", { ...line(40, "PN-1", 1) }, { maxRow: 40 });
    assert.equal(assemblyShape(shifted), "assembly");
    const excelish = grid("ASM", {
      C53: { v: "PN-1" },
      B53: { v: 1 },
      U53: { f: '=IFERROR(TRIM(SUBSTITUTE(SUBSTITUTE($C53,"-","")," ","")),"")' },
      V53: { f: '=IFERROR(MATCH($U53,\'Price List\'!$C:$C,0),"")' },
      W53: { f: "=IFERROR(MATCH(U$53,List,FALSE),\"\")" },
    }, { maxRow: 53 });
    assert.equal(assemblyShape(excelish), "assembly");
    assert.equal(classifyLine(excelish, 53).kind, "part");
    const wrongRow = grid("Later", {
      U54: { f: '=TRIM(SUBSTITUTE(C53,"-",""))' },
      V54: { f: "=MATCH(U54,List,0)" },
      W54: { f: "=MATCH(U54,List,0)" },
    }, { maxRow: 54 });
    assert.equal(diagnoseAssembly(wrongRow).reason, "refRow");
    const otherFn = grid("Sum", {
      U53: { f: "=SUM(C53:C60)" },
      V53: { f: "=MATCH(U53,List,0)" },
      W53: { f: "=MATCH(U53,List,0)" },
    }, { maxRow: 53 });
    assert.equal(diagnoseAssembly(otherFn).reason, "uTemplate");
    assert.deepEqual(diagnoseAssembly(otherFn).sig, ["U:SUM", "V:MATCH", "W:MATCH"]);
    const bare = grid("Bare", { V53: { f: "=1+1" } }, { maxRow: 53 });
    assert.equal(diagnoseAssembly(bare).reason, "uMissing");
    const wrapped = grid("SECRET-TAB", {
      U53: { f: '=TRIM(SUBSTITUTE(C53,"SECRET",""))' },
      V53: { f: "=SUM(A1)" },
      W53: { f: "=SUM(A1)" },
    }, { maxRow: 53 });
    const miss = emptyAssemblyMiss();
    noteAssemblyMiss(miss, wrapped);
    const logged = assemblyMissText(miss);
    assert.equal(logged.includes("SECRET"), false);
    assert.match(logged, /vwMatch=1/);
    assert.match(logged, /sigU_TRIM_SUBSTITUTE=1/);
    assert.match(logged, /sigV_SUM=1/);
    assert.equal(assemblyMissJournal(logged), `estimating parse assemblyMiss ${logged}`);
    assert.equal(assemblyMissJournal(`${logged} sheet=SECRET`), null);
    assert.match(logged, /matchArg=0/);
  });

  it("classifies the real U/V/W shapes and leaves the other formulas unrecognized", () => {
    const lineU = (row: number) => `=IF(C${row}<>"",SUBSTITUTE(TRIM(C${row}),"-",""),"")`;
    const nameV = (row: number) => `=MATCH(U${row},PriceList,0)`;
    const nameW = (row: number) => `=MATCH(U${row},FallbackList,0)`;
    const errV = (row: number) => `=MATCH(U${row},#NAME?,0)`;
    const errW = (row: number) => `=MATCH(U${row},#REF!,0)`;
    const part = (row: number, pn: string, qty: number, u: string, v: string, w: string) => ({
      [`B${row}`]: { v: qty },
      [`C${row}`]: { v: pn },
      [`U${row}`]: { f: u },
      [`V${row}`]: { f: v },
      [`W${row}`]: { f: w },
    });
    const known = grid("Good", {
      ...part(53, "AB-1", 2, lineU(53), nameV(53), nameW(53)),
      ...part(54, "CD-2", 1, lineU(54), nameV(54), nameW(54)),
      ...part(195, "EF-3", 1, lineU(195), nameV(195), nameW(195)),
    }, { maxRow: 195 });
    assert.equal(assemblyShape(known), "assembly");
    assert.equal(classifyLine(known, 53).kind, "part");
    assert.deepEqual(classifyLine(known, 53).chars, ["-"]);
    assert.equal(normalizePart("AB-1", classifyLine(known, 53).chars), "AB1");
    assert.equal(classifyLine(known, 54).kind, "part");
    assert.equal(classifyLine(known, 60).kind, "blank");
    assert.equal(classifyLine(known, 100).kind, "blank");
    const probed = grid("Probe", {
      ...part(53, "AB-1", 1, lineU(53), errV(53), errW(53)),
      ...part(54, "AB-1", 1, lineU(54), errV(54), errW(54)),
      ...part(60, "AB-1", 1, lineU(60), errV(60), errW(60)),
      ...part(100, "AB-1", 1, lineU(100), errV(100), errW(100)),
      C195: { v: "note" },
      B195: { v: 4 },
    }, { maxRow: 195 });
    assert.equal(assemblyShape(probed), "assembly");
    assert.equal(classifyLine(probed, 60).kind, "part");
    assert.equal(classifyLine(probed, 195).kind, "outside");
    const dollars = grid("Dollar", part(53, "AB-1", 1,
      `=IF($C$53<>"",SUBSTITUTE(TRIM($C$53),"-",""),"")`,
      `=MATCH($U$53,PriceList,FALSE)`,
      `=MATCH($U53,'Price List'!$C:$C,0)`,
    ));
    assert.equal(assemblyShape(dollars), "assembly");
    assert.equal(classifyLine(dollars, 53).kind, "part");
    const old = grid("Old", part(53, "AB-1", 1, `=TRIM(SUBSTITUTE(C53,"-",""))`, nameV(53), nameW(53)));
    const nested = grid("Nested", part(53, "AB-1", 1, `=SUBSTITUTE(SUBSTITUTE(TRIM(C53),"-","")," ","")`, nameV(53), nameW(53)));
    const wrapped = grid("Wrapped", part(53, "AB-1", 1, `=IFERROR(IF(C53<>"",SUBSTITUTE(TRIM(C53),"-",""),""),"")`, nameV(53), nameW(53)));
    assert.equal(assemblyShape(old), "assembly");
    assert.equal(assemblyShape(nested), "assembly");
    assert.deepEqual(classifyLine(nested, 53).chars, ["-", " "]);
    assert.equal(assemblyShape(wrapped), "assembly");
    const math = grid("Math", {
      U53: { f: `=IF(N53<>"",SUM(D53+F53)*N53,"")` },
      V53: { f: `=IF(O53<>"",SUM(D53+F53)*O53,"")` },
      W53: { f: `=IF(P53<>"",SUM(D53+F53)*P53,"")` },
    }, { maxRow: 53 });
    const indirect = grid("SECRET-TAB", {
      U53: { f: `=IF(SECRET!B$26=1,ROUND(IF(ISTEXT($C53),INDIRECT("SECRET!A1")*$E53*$F53,0),0),"Widget")` },
      V53: { f: `=IF(SECRET!B$26=1,ROUND(IF(ISTEXT($C53),INDIRECT("SECRET!A1")*$E53*$F53,0),0),"Widget")` },
      W53: { f: `=IF(SECRET!B$26=1,ROUND(IF(ISTEXT($C53),INDIRECT("SECRET!A1")*$E53*$F53,0),0),"Widget")` },
    }, { maxRow: 53 });
    const span = grid("Span", {
      U53: { f: "=SUM(H53:V53)" },
      V53: { f: "=SUM(H53:V53)" },
      W53: { f: "=SUM(H53:V53)" },
    }, { maxRow: 53 });
    const total = grid("Total", { V53: { f: "=SUM(U6:U52)" } }, { maxRow: 53 });
    const arg = grid("Arg", {
      ...part(53, "AB-1", 1, lineU(53), "=MATCH(U53,PriceList,1)", "=MATCH(U53,FallbackList,2)"),
    });
    assert.equal(assemblyShape(math), "unrecognized");
    assert.equal(assemblyShape(indirect), "unrecognized");
    assert.equal(assemblyShape(span), "unrecognized");
    assert.equal(assemblyShape(total), "unrecognized");
    assert.equal(assemblyShape(arg), "unrecognized");
    assert.equal(classifyLine(math, 53).kind, "blank");
    assert.equal(classifyLine(arg, 53).kind, "blank");
    assert.equal(diagnoseAssembly(math).reason, "uTemplate");
    assert.deepEqual(diagnoseAssembly(math).sig, ["U:IF+SUM", "V:IF+SUM", "W:IF+SUM"]);
    assert.equal(diagnoseAssembly(indirect).reason, "uTemplate");
    assert.deepEqual(diagnoseAssembly(indirect).sig, ["U:IF+ROUND", "V:IF+ROUND", "W:IF+ROUND"]);
    assert.equal(diagnoseAssembly(span).reason, "uTemplate");
    assert.equal(diagnoseAssembly(total).reason, "refRow");
    assert.equal(diagnoseAssembly(arg).reason, "vwMatch");
    assert.equal(diagnoseAssembly(arg).matchArg, 2);
    const book: WorkBook = {
      sheets: [
        known, probed, dollars, old, nested, wrapped,
        math, indirect, span, total, arg,
        grid("List", { C2: { v: "Part" }, C3: { v: "PN" } }),
        grid("Notes", { A1: { v: "job" } }),
      ],
    };
    const model = buildEstimate(book, emptyMapping(), []);
    assert.equal(model.counts.assemblies, 6);
    assert.equal(model.counts.unrecognized, 5);
    assert.equal(model.counts.ignored, 2);
    assert.equal(model.counts.assemblyMiss.uMissing, 0);
    assert.equal(model.counts.assemblyMiss.uTemplate, 3);
    assert.equal(model.counts.assemblyMiss.vwMatch, 1);
    assert.equal(model.counts.assemblyMiss.refRow, 1);
    assert.equal(model.counts.assemblyMiss.matchArg, 2);
    assert.ok(model.assemblies.reduce((sum, asm) => sum + asm.unresolved + asm.members.length, 0) > 0);
    const logged = assemblyMissText(model.counts.assemblyMiss);
    assert.equal(logged.includes("SECRET"), false);
    assert.equal(logged.includes("Widget"), false);
    assert.equal(logged.includes("PriceList"), false);
    assert.equal(logged.includes("AB-1"), false);
    assert.match(logged, /uTemplate=3/);
    assert.match(logged, /vwMatch=1/);
    assert.match(logged, /refRow=1/);
    assert.match(logged, /matchArg=2/);
    assert.match(logged, /sigU_IF_SUM=/);
    assert.match(logged, /sigU_IF_ROUND=/);
    assert.equal(assemblyMissJournal(logged), `estimating parse assemblyMiss ${logged}`);
  });

  it("finds each later block from its own SUM row through the saved limit", async () => {
    const sheet = grid("ASM", {
      ...line(53, "PN-1", 1),
      ...line(195, "PN-1", 1),
      ...line(221, "PN-1", 1),
      ...line(459, "PN-2", 2),
      ...line(485, "PN-2", 1),
      M178: { f: "=SUM(M53:M177)", v: 1 },
      Q178: { f: "=SUM(Q53:Q177)", v: 50 },
      M222: { f: "=SUM(M195:M221)", v: 2 },
      Q222: { f: "=SUM(Q195:Q221)", v: 100 },
      M458: { f: "=SUBTOTAL(9,M223:M457)", v: 0 },
      Q458: { f: "=SUM(Q223:Q457)", v: 0 },
      M486: { f: "=SUM(M459:M485)", v: 6 },
      Q486: { f: "=SUM(Q459:Q485)", v: 24 },
    }, { maxRow: 486 });
    const blocks = discoverLineBlocks(sheet, 500);
    assert.equal(lineBlockAt(195, blocks)?.label, "Block 2");
    assert.equal(lineBlockAt(221, blocks)?.end, 221);
    assert.equal(lineBlockAt(222, blocks), null);
    assert.equal(lineBlockAt(223, blocks)?.label, "Block 3");
    assert.equal(lineBlockAt(457, blocks)?.end, 457);
    const last = lineBlockAt(459, blocks);
    assert.equal(last?.start, 459);
    assert.equal(last?.end, 485);
    assert.equal(lineBlockAt(485, blocks)?.label, last?.label);
    assert.equal(lineBlockAt(486, blocks), null);
    assert.equal(blocks.length, 4);
    const limited = discoverLineBlocks(sheet, 400);
    assert.equal(lineBlockAt(195, limited)?.label, "Block 2");
    assert.equal(lineBlockAt(459, limited), null);
    assert.equal(lineBlockAt(485, limited), null);
    assert.equal(lineBlockLimitOf(600), 600);
    assert.equal(lineBlockLimitOf(9000), 2000);
    assert.equal(lineBlockLimitOf("nope"), 500);

    const preferred = grid("Main", {
      C2: { v: "Part number" },
      C3: { v: "PN-1" },
      H3: { v: 50 },
      I3: { v: 1 },
      C4: { v: "PN-2" },
      H4: { v: 8 },
      I4: { v: 2 },
    }, { maxRow: 4 });
    const book: WorkBook = { sheets: [preferred, sheet] };
    const mapping = suggestMapping(book);
    const model = buildEstimate(book, mapping, []);
    const built = model.assemblies[0];
    assert.equal(built?.members.filter((row) => row.partNumber === "PN-2").length, 2);
    assert.equal(built?.members.find((row) => row.partNumber === "PN-2")?.block, "Block 4");
    assert.equal(built?.material, 174);
    assert.equal(built?.hours, 9);
    assert.equal(built?.materialOk, true);
    assert.equal(built?.hoursOk, true);
    const cut = buildEstimate(book, { ...mapping, lineBlockLimit: 400 }, []);
    assert.equal(cut.assemblies[0]?.members.some((row) => row.partNumber === "PN-2"), false);
    assert.equal(cut.assemblies[0]?.members.filter((row) => row.partNumber === "PN-1").length, 3);
    const applied = applyTemplate(book, { lineBlockLimit: 600 });
    assert.equal(applied.lineBlockLimit, 600);
    assert.equal(applyTemplate(book, {}).lineBlockLimit, 500);

    const file = syntheticWorkbook();
    const fixture = await readEstimatingFile(file.bytes, "xlsx");
    const fixtureModel = buildEstimate(fixture, suggestMapping(fixture), []);
    const late = fixtureModel.assemblies.find((row) => row.code === "ASM-07");
    assert.equal(late?.members.find((row) => row.partNumber === "PN-FALL")?.block, "Block 2");
    assert.equal(late?.members.find((row) => row.partNumber === "PN-100")?.block, "Block 3");
    assert.equal(late?.members.find((row) => row.partNumber === "PN-200")?.block, "Block 3");
    assert.equal(lineBlockAt(459, discoverLineBlocks(fixture.sheets.find((row) => row.name === "ASM-07")!, 500))?.end, 485);
    assert.equal(late?.material, 88);
    assert.equal(late?.hours, 17);
    assert.equal(late?.materialOk, true);
    assert.equal(late?.hoursOk, true);
    assert.equal(fixtureModel.mapping.lineBlockLimit, 500);
  });

  it("resolves preferred, then fallback, unless column G forces the fallback", () => {
    const preferred = grid("Main", {
      C2: { v: "Part number" },
      B3: { v: "ACME" },
      C3: { v: "PN-1" },
      D3: { v: "One" },
      F3: { v: "2026-03-01" },
      G3: { v: "North" },
      H3: { v: 50 },
      I3: { v: 1 },
      C4: { v: "PN-1" },
      H4: { v: 99 },
      I4: { v: 9 },
      C5: { v: "PN-2" },
      H5: { v: 8 },
      I5: { v: 2 },
    }, { maxRow: 40 });
    const fallback = grid("Alt", {
      C2: { v: "Part number" },
      C3: { v: "PN-1" },
      H3: { v: 5 },
      I3: { v: 0.5 },
      C4: { v: "PN-3" },
      H4: { v: 4 },
      I4: { v: 1 },
    }, { maxRow: 10, hasTable: true });
    const asm = grid("ASM-1", {
      ...line(53, "PN-1", 2, { g: 1 }),
      ...line(54, "PN-2", 1),
      Q178: { f: "=SUM(Q53:Q177)", v: 18 },
      M178: { f: "=SUM(M53:M177)", v: 3 },
    }, { maxRow: 178 });
    const summary = grid("Index", { A2: { v: "ASM-1" }, C2: { v: "Panel" } }, { maxRow: 2 });
    const book: WorkBook = { sheets: [preferred, fallback, summary, asm] };
    const mapping = suggestMapping(book);
    assert.equal(book.sheets[mapping.preferredSheet ?? -1]?.name, "Main");
    assert.equal(book.sheets[mapping.fallbackSheet ?? -1]?.name, "Alt");
    const model = buildEstimate(book, mapping, []);
    const built = model.assemblies.find((row) => row.code === "ASM-1");
    assert.equal(built?.material, 18);
    assert.equal(built?.hours, 3);
    assert.equal(built?.materialOk, true);
    assert.equal(built?.members[0]?.source, "fallback");
    assert.equal(built?.members[1]?.source, "preferred");
    assert.equal(model.counts.preferredDuplicate, 1);
    assert.equal(model.preferred.find((row) => row.key === "pn1")?.price, 50);
    assert.equal(model.fallback.find((row) => row.key === "pn1")?.action, "superseded");
    const hiddenSheet = grid("Alt", { C2: { v: "Part" }, C3: { v: "PN-H" }, H3: { v: 1 } }, { maxRow: 3, hasTable: true, hiddenRows: new Set([3]) });
    const hiddenModel = buildEstimate({ sheets: [preferred, hiddenSheet] }, { ...mapping, fallbackSheet: 1, summarySheet: null }, []);
    assert.equal(hiddenModel.counts.hiddenRows, 1);
    const off = grid("ASM-1", {
      ...line(53, "PN-2", 1),
      Q178: { f: "=SUM(Q53:Q177)", v: 100 },
    }, { maxRow: 178 });
    const drifted = buildEstimate({ sheets: [preferred, off] }, { ...mapping, fallbackSheet: null, summarySheet: null }, []);
    assert.equal(drifted.assemblies[0]?.materialOk, false);
    assert.equal(suggestRateKind(0.08, null), "percent");
    assert.equal(suggestRateKind(1.2, null), "multiplier");
    assert.equal(suggestRateKind(85, null), "rate");
    assert.equal(suggestRateKind(85, "0%"), "percent");

    const preferredOffset = grid("Offset list", {
      C1: { v: "Part number" },
      C3: { v: "PN-1" },
      H3: { v: 4 },
      I3: { v: 1 },
      C4: { v: "part   number" },
    }, { maxRow: 4 });
    const late = grid("  ASM  09\u00a0", {
      ...line(210, "PN-1", 2),
      Q230: { f: "=SUM(Q195:Q229)", v: 8 },
      M230: { f: "=SUM(M195:M229)", v: 2 },
    }, { maxRow: 230 });
    const foldedSummary = grid("Index", { A4: { v: "asm   09" }, C4: { v: "Folded panel" } }, { maxRow: 4 });
    const folded = buildEstimate(
      { sheets: [preferredOffset, foldedSummary, late] },
      suggestMapping({ sheets: [preferredOffset, foldedSummary, late] }),
      [],
    );
    assert.equal(folded.counts.assemblies, 1);
    assert.equal(folded.assemblies[0]?.code, "ASM  09");
    assert.equal(folded.assemblies[0]?.description, "Folded panel");
    assert.equal(folded.assemblies[0]?.members[0]?.partNumber, "PN-1");
    assert.equal(folded.assemblies[0]?.members[0]?.qty, 2);
    assert.equal(folded.preferred[0]?.partNumber, "PN-1");
    assert.equal(folded.preferred.some((row) => row.partNumber.toLowerCase().includes("part")), false);
  });

  it("keeps PARTLIST, SpecialPricing, and GVOSS All Templates as separate catalogs", async () => {
    assert.equal(matchNamedCatalog("PARTLIST"), "PARTLIST");
    assert.equal(matchNamedCatalog("PARTLIST "), "PARTLIST");
    assert.equal(matchNamedCatalog("PARTLIST\u00a0"), "PARTLIST");
    assert.equal(matchNamedCatalog(" PARTLIST"), null);
    assert.equal(matchNamedCatalog("partlist"), null);
    assert.equal(matchNamedCatalog("GVOSS All Templates "), "GVOSS All Templates");
    assert.equal(catalogSheetKey("SpecialPricing  "), "SpecialPricing");

    const partRow = (part: string, price: number, hours: number) => ({
      C2: { v: "Part number" },
      B3: { v: "ACME" },
      C3: { v: part },
      D3: { v: "Widget" },
      F3: { v: "2026-04-01" },
      H3: { v: price },
      I3: { v: hours },
    });
    const partlist = grid("PARTLIST ", partRow("PN-CAT", 40, 1), { maxRow: 4 });
    const special = grid("SpecialPricing", {
      ...partRow("PN-CAT", 4, 2),
      C4: { v: "PN-ONLY-B" },
      H4: { v: 8 },
      I4: { v: 1 },
    }, { maxRow: 4 });
    const gvoss = grid("GVOSS All Templates", partRow("PN-CAT", 1, 1), { maxRow: 4 });
    const side = grid("Side list", partRow("PN-CAT", 1, 9), { maxRow: 4 });
    const alt = grid("Alt list", partRow("PN-CAT", 7, 3), { maxRow: 4, hasTable: true });
    const asm = grid("ASM-CAT", {
      ...line(53, "PN-CAT", 1),
      ...line(54, "PN-ONLY-B", 2),
      ...line(55, "PN-CAT", 1, { g: 1 }),
      Q178: { f: "=SUM(Q53:Q177)", v: 56 },
      M178: { f: "=SUM(M53:M177)", v: 3 },
    }, { maxRow: 178 });
    const book: WorkBook = { sheets: [partlist, special, gvoss, side, alt, asm] };
    const mapping = suggestMapping(book);
    assert.deepEqual(mapping.catalogs.map((slot) => slot.name), [...NAMED_CATALOGS]);
    assert.equal(book.sheets[mapping.catalogs[0]?.sheet ?? -1]?.name, "PARTLIST ");
    assert.equal(book.sheets[mapping.catalogs[1]?.sheet ?? -1]?.name, "SpecialPricing");
    assert.equal(book.sheets[mapping.catalogs[2]?.sheet ?? -1]?.name, "GVOSS All Templates");
    assert.equal(book.sheets[mapping.preferredSheet ?? -1]?.name, "Side list");
    assert.equal(book.sheets[mapping.fallbackSheet ?? -1]?.name, "Alt list");
    const model = buildEstimate(book, mapping, []);
    assert.equal(model.counts.partlistNew, 1);
    assert.equal(model.counts.specialPricingNew, 2);
    assert.equal(model.counts.gvossNew, 1);
    assert.equal(model.catalogs.find((row) => row.name === "PARTLIST")?.rows[0]?.price, 40);
    assert.equal(model.catalogs.find((row) => row.name === "SpecialPricing")?.rows.find((row) => row.key === "pncat")?.price, 4);
    assert.equal(model.catalogs.find((row) => row.name === "SpecialPricing")?.rows.find((row) => row.key === "pncat")?.action, "insert");
    assert.equal(model.catalogs.find((row) => row.name === "GVOSS All Templates")?.rows[0]?.price, 1);
    assert.equal(model.catalogs.every((catalog) => catalog.rows.every((row) => row.action !== "superseded")), true);
    const built = model.assemblies.find((row) => row.code === "ASM-CAT");
    assert.equal(built?.members[0]?.source, "PARTLIST");
    assert.equal(built?.members[0]?.price, 40);
    assert.equal(built?.members[1]?.source, "SpecialPricing");
    assert.equal(built?.members[1]?.price, 8);
    assert.equal(built?.members[2]?.source, "fallback");
    assert.equal(built?.members[2]?.price, 7);
    assert.equal(model.counts.assemblies, 1);
    assert.equal(model.sheets.find((sheet) => sheet.name === "ASM-CAT")?.role, "assembly");
    assert.equal(model.sheets.find((sheet) => sheet.name === "PARTLIST ")?.role, "catalog");
    assert.equal(blockingIssue(model), null);
    const again = applyTemplate(book, { sheetNames: { catalogs: { PARTLIST: "PARTLIST " } }, lineBlockLimit: 500 });
    assert.equal(book.sheets[again.catalogs[0]?.sheet ?? -1]?.name, "PARTLIST ");

    const file = namedCatalogWorkbook();
    const read = await readEstimatingFile(file.bytes, "xlsx");
    const readMapping = suggestMapping(read);
    assert.equal(read.sheets[readMapping.catalogs[0]?.sheet ?? -1]?.name, "PARTLIST");
    assert.equal(read.sheets[readMapping.catalogs[1]?.sheet ?? -1]?.name, "SpecialPricing");
    assert.equal(read.sheets[readMapping.catalogs[2]?.sheet ?? -1]?.name, "GVOSS All Templates");
    const readModel = buildEstimate(read, readMapping, []);
    assert.equal(readModel.counts.assemblies, 1);
    assert.equal(readModel.assemblies[0]?.members[0]?.source, "PARTLIST");
    assert.equal(readModel.assemblies[0]?.members[0]?.price, 40);
    assert.equal(readModel.assemblies[0]?.material, 56);
    assert.equal(readModel.counts.partlistNew + readModel.counts.specialPricingNew + readModel.counts.gvossNew, 6);
  });

  it("reads a cached formula price on GVOSS All Templates", () => {
    const row = (price: WorkCell, hours: WorkCell) => ({
      C2: { v: "Part number" },
      B3: { v: "ACME" },
      C3: { v: "PN-G" },
      D3: { v: "Widget" },
      F3: { v: "2026-04-01" },
      H3: price,
      I3: hours,
    });
    const book: WorkBook = {
      sheets: [
        grid("PARTLIST", row({ v: 40 }, { v: 1 }), { maxRow: 3 }),
        grid("SpecialPricing", row({ v: 4 }, { v: 1 }), { maxRow: 3 }),
        grid("GVOSS All Templates ", row({ f: "=1+8", v: 9 }, { f: "=1+1", v: 2 }), { maxRow: 3 }),
      ],
    };
    const model = buildEstimate(book, suggestMapping(book), []);
    const gvoss = model.catalogs.find((catalog) => catalog.name === "GVOSS All Templates");
    assert.equal(book.sheets[model.mapping.catalogs[2]?.sheet ?? -1]?.name, "GVOSS All Templates ");
    assert.equal(gvoss?.rows[0]?.price, 9);
    assert.equal(gvoss?.rows[0]?.hours, 2);
    assert.equal(gvoss?.rows[0]?.action, "insert");
    assert.equal(model.counts.gvossNew, 1);
    assert.equal(priceListRows(gvoss?.rows ?? []).length, 1);
    assert.equal(model.missingPrices.some((item) => item.list === "GVOSS All Templates"), false);
    assert.equal(model.catalogs.every((catalog) => catalog.rows.every((item) => item.action !== "superseded")), true);
  });

  it("logs counts and an error type, and seals the file name", () => {
    const text = auditText(4, { sheets: 3, partsNew: 2, errorType: "SECRET_TAB_NAME_XYZ", phase: "finish" });
    assert.equal(text.includes("SECRET"), false);
    assert.match(text, /batch=4/);
    assert.match(text, /phase=finish/);
    assert.equal(auditText(1, { phase: "Bad Phase", errorType: "nope" }).includes("phase="), false);
    const secret = "estimating-test-secret-value";
    const sealed = sealFileName("SECRET_FILE_NAME_XYZ.xlsx", "shop-a", secret);
    assert.equal(sealed.startsWith("v1:"), true);
    assert.equal(sealed.includes("SECRET_FILE_NAME_XYZ"), false);
    assert.equal(openFileName(sealed, "shop-a", secret), "SECRET_FILE_NAME_XYZ.xlsx");
    assert.throws(() => openFileName(sealed, "shop-b", secret));
    const model = buildEstimate({ sheets: [] }, emptyMapping(), []);
    assert.equal(blockingIssue(model), "mapping");
    const priced = buildEstimate({ sheets: [] }, { ...emptyMapping(), preferredSheet: 0, priceDate: "2026-03-01", customerSheet: 1 }, []);
    assert.equal(blockingIssue(priced), "customer");
    const stem = "A".repeat(120);
    const material = {
      id: 1,
      partNumber: "COLL-OLD",
      description: "Old",
      unitCost: 1,
      laborHours: 0,
      manufacturer: "",
      vendor: "",
      isAssembly: false,
    };
    const assembly = { ...material, id: 2, partNumber: "ASM-01", isAssembly: true };
    assert.equal(countAssemblyPartHits(["COLL-OLD", "ASM-01", "COLL-NEW"], [material, assembly], ["COLL-NEW"]), 2);
    assert.equal(countAssemblyPartHits(["coll-old"], [material], []), 0);
    assert.equal(countAssemblyPartHits([`${stem}Z`], [{ ...material, partNumber: stem }], []), 1);
    assert.equal(storedPartNumber(`${stem}Z`), stem);
    assert.equal(countAssemblyPartHits(["ASM-01"], [assembly], ["ASM-01"]), 0);
    assert.equal(assemblyConflictOf("skip"), "promote");
    assert.equal(assemblyConflictOf("promote"), "promote");
    assert.equal(assemblyConflictOf("stop"), "stop");
    assert.equal(assemblyConflictOf(undefined), "promote");
    const open = buildEstimate({ sheets: [] }, { ...emptyMapping(), preferredSheet: 0, priceDate: "2026-03-01" }, []);
    assert.equal(open.mapping.assemblyPartConflict, "promote");
    const legacy = buildEstimate(
      { sheets: [] },
      { ...emptyMapping(), preferredSheet: 0, priceDate: "2026-03-01", assemblyPartConflict: "skip" as never },
      [],
    );
    assert.equal(legacy.mapping.assemblyPartConflict, "promote");
    const stopped = { ...open, counts: { ...open.counts, assemblyPartHits: 2 }, mapping: { ...open.mapping, assemblyPartConflict: "stop" as const } };
    assert.equal(blockingIssue(stopped), "assembly_part");
    assert.equal(blockingIssue({ ...stopped, mapping: { ...stopped.mapping, assemblyPartConflict: "promote" } }), null);
    assert.equal(IMPORT_STOPPED, "Import stopped partway, Undo or Resume");
    assert.equal(commitPhaseNeedsBook("apply", "cust"), false);
    assert.equal(commitPhaseNeedsBook("customers", null), false);
    assert.equal(commitPhaseNeedsBook("customers", ""), false);
    assert.equal(commitPhaseNeedsBook("finish", "cust"), false);
    assert.equal(commitPhaseNeedsBook("customers", "cust"), true);
    assert.equal(commitPhaseNeedsBook("rates", null), true);
    const quiet = committingPreview({ batchId: 13, tab: "Sheets", page: 0, query: "", partFilter: "priced" });
    assert.equal(quiet.status, "committing");
    assert.equal(quiet.state, "committing");
    assert.equal(quiet.view, null);
    assert.equal(quiet.batchId, 13);
    assert.deepEqual(estimatingBatchActions("committing"), { discard: false, undo: true, resume: true, import: false, stopped: true });
    assert.equal(estimatingBatchActions("staged").discard, true);
    assert.equal(estimatingBatchActions("staged").undo, false);
    assert.equal(estimatingBatchActions("committed").undo, true);
    assert.equal(estimatingBatchActions("committed").discard, false);
    assert.equal(showEstimatingUndo("committed", true), true);
    assert.equal(showEstimatingUndo("committed", false), false);
    assert.equal(showEstimatingUndo("staged", true), false);
    assert.equal(showEstimatingUndo("undone", true), false);
    const logged = auditText(9, { assembliesSkipped: 2, errorType: "conflict", phase: "conflict" });
    assert.match(logged, /assemblies_skipped=2/);
    assert.match(logged, /error_type=conflict/);
    assert.equal(logged.includes("COLL"), false);
  });

  it("repairs a LibreOffice stylesheet and keeps the conversion off the network", async () => {
    const xml = `<?xml version="1.0"?>
<styleSheet>
  <numFmts count="1"><numFmt numFmtId="164" formatCode="0.00%"/></numFmts>
  <fonts count="1"><font/></fonts>
  <fills count="1"><fill/></fills>
  <borders count="1"><border/></borders>
  <cellStyleXfs count="1"><xf fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
  <cellXfs count="1"><xf fontId="99" fillId="0" borderId="0" xfId="0"/></cellXfs>
  <cellStyles count="1"><cellStyle name="Bad" xfId="9"/></cellStyles>
</styleSheet>`;
    const fixed = sanitizeStylesXml(xml);
    assert.ok(fixed.fixes >= 2);
    assert.match(fixed.xml, /fontId="0"/);
    assert.equal(fixed.xml.includes('xfId="9"'), false);
    assert.match(fixed.xml, /formatCode="0.00%"/);
    const args = libreOfficeArgs("/usr/bin/soffice", "/dev/shm/profile", "/dev/shm/out", "/dev/shm/in/workbook.xlsb");
    assert.equal(args[args.length - 1], "/dev/shm/in/workbook.xlsb");
    assert.equal(args.some((arg) => arg.includes("SECRET_FILE_NAME_XYZ")), false);
    assert.ok(args.includes("--headless"));
    const env = conversionEnv("/dev/shm/home", "/dev/shm/tmp", {
      PATH: "/usr/bin",
      HTTP_PROXY: "http://evil",
      http_proxy: "http://evil",
      HTTPS_PROXY: "http://evil",
    });
    assert.equal("HTTP_PROXY" in env, false);
    assert.equal("http_proxy" in env, false);
    assert.equal(env.HOME, "/dev/shm/home");
    assert.equal(env.TMPDIR, "/dev/shm/tmp");
    assert.equal(findSoffice({ CROK_SOFFICE: "/no/such/soffice", PATH: "/usr/bin" } as NodeJS.ProcessEnv), null);
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([["a"]]), "One");
    const bytes = new Uint8Array(XLSX.write(book, { type: "buffer", bookType: "xlsx" }) as Buffer);
    const styled = replaceStyles(bytes);
    assert.equal(workbookFromXlsx(styled).sheets[0]?.name, "One");
    const broken = grid("A", { U53: { v: "#NAME?" } }, { maxRow: 60 });
    const healthy = grid("A", { U53: { f: CLEAN(53) } }, { maxRow: 60 });
    const later = grid("A", { U210: { v: "#VALUE!" } }, { maxRow: 210 });
    assert.equal(xlsbNeedsConversion({ sheets: [broken] }), true);
    assert.equal(xlsbNeedsConversion({ sheets: [healthy] }), false);
    assert.equal(xlsbNeedsConversion({ sheets: [later] }), true);
    assert.equal(xlsbNeedsConversion({ sheets: [later, healthy] }), false);
    const ws = XLSX.utils.aoa_to_sheet([
      [],
      ["", "Part number"],
      ["", "", "PN-MERGE", "", "", "", "", 6],
    ]);
    ws["!merges"] = [{ s: { r: 1, c: 1 }, e: { r: 1, c: 2 } }];
    const mergedBook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(mergedBook, ws, "Merged");
    const mergedBytes = new Uint8Array(XLSX.write(mergedBook, { type: "buffer", bookType: "xlsx" }) as Buffer);
    const merged = workbookFromXlsx(mergedBytes).sheets[0];
    assert.equal(merged?.cell(2, 3).v, "Part number");
    const mergedModel = buildEstimate({ sheets: [merged!] }, suggestMapping({ sheets: [merged!] }), []);
    assert.equal(mergedModel.preferred[0]?.partNumber, "PN-MERGE");
    assert.equal(await convertXlsbToXlsx(new Uint8Array([1, 2, 3, 4])), null);
  });

  it("reads an xlsb when SheetJS returns a workbook", async () => {
    const book = XLSX.utils.book_new();
    const ws = XLSX.utils.aoa_to_sheet([["x"]]);
    ws["U53"] = { t: "e", v: 0x2a, w: "#NAME?" };
    XLSX.utils.book_append_sheet(book, ws, "A");
    let buf: Buffer | null = null;
    try {
      buf = XLSX.write(book, { type: "buffer", bookType: "xlsb" }) as Buffer;
    } catch {
      buf = null;
    }
    if (!buf) return;
    const back = XLSX.read(buf, { type: "buffer", cellFormula: true });
    const cell = back.Sheets.A?.U53 as { f?: string; w?: string } | undefined;
    if (cell?.f || (typeof cell?.w === "string" && cell.w.startsWith("#"))) {
      await assert.rejects(readEstimatingFile(new Uint8Array(buf), "xlsb"), /Could not read that workbook/);
      return;
    }
    const read = await readEstimatingFile(new Uint8Array(buf), "xlsb");
    assert.equal(read.sheets.length, 1);
    assert.equal(read.sheets[0]?.cell(53, 21).f, undefined);
  });

  it("keeps the shared importer caps and does not log workbook text from this pipeline", () => {
    const shared = readFileSync(join(import.meta.dirname, "shared-import-core.ts"), "utf8");
    assert.match(shared, /MAX_ROWS = 5000/);
    assert.match(shared, /MAX_BYTES = 10 \* 1024 \* 1024/);
    const run = readFileSync(join(import.meta.dirname, "estimating-workbook-run.ts"), "utf8");
    assert.match(run, /auditText\(/);
    assert.equal(run.includes("readEstimatingFile"), false);
    assert.equal(/insert into shop_import_log[\s\S]{0,240}\$\{/.test(run), false);
    const prices = readFileSync(join(import.meta.dirname, "price-lists.ts"), "utf8");
    assert.match(prices, /8000/);
    const unused: EstimatingMapping["customerId"] = null;
    assert.equal(unused, null);
  });

  it("caps a large merged range and still fills a modest one", () => {
    const huge = XLSX.utils.aoa_to_sheet([["Title"]]);
    huge["!ref"] = "A1:CB200";
    huge["!merges"] = [{ s: { r: 0, c: 0 }, e: { r: 199, c: 79 } }];
    const band = XLSX.utils.aoa_to_sheet([["Band"]]);
    band["!ref"] = "A1:J10";
    band["!merges"] = [{ s: { r: 0, c: 0 }, e: { r: 9, c: 9 } }];
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, huge, "Wide");
    XLSX.utils.book_append_sheet(book, band, "Band");
    const bytes = new Uint8Array(XLSX.write(book, { type: "buffer", bookType: "xlsx" }) as Buffer);
    const parsed = workbookFromXlsx(bytes);
    const wide = parsed.sheets[0]!;
    const filled = (wide as WorkSheet & { cells: Map<number, WorkCell> }).cells.size;
    assert.ok(filled < 512, `filled ${filled}`);
    assert.equal(wide.cell(1, 1).v, "Title");
    assert.equal(wide.cell(1, 48).v, "Title");
    assert.equal(wide.cell(1, 49).v, undefined);
    assert.equal(wide.cell(6, 1).v, "Title");
    assert.equal(wide.cell(7, 1).v, undefined);
    const modest = parsed.sheets[1]!;
    assert.equal(modest.cell(10, 10).v, "Band");
    assert.equal((modest as WorkSheet & { cells: Map<number, WorkCell> }).cells.size, 100);
  });

  it("shifts shared formulas and keeps a percent format", () => {
    const sheet = `<?xml version="1.0" encoding="UTF-8"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><dimension ref="A1:C2"/><sheetData>
<row r="1"><c r="A1"><v>1</v></c><c r="B1"><f t="shared" ref="B1:B2" si="0">A1+1</f><v>2</v></c><c r="C1" s="1"><v>85</v></c><c r="D1" s="2"><v>46082</v></c></row>
<row r="2"><c r="A2"><v>4</v></c><c r="B2"><f t="shared" si="0"/><v>5</v></c></row>
</sheetData></worksheet>`;
    const styles = `<?xml version="1.0" encoding="UTF-8"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><cellXfs count="3"><xf numFmtId="0"/><xf numFmtId="9" applyNumberFormat="1"/><xf numFmtId="14" applyNumberFormat="1"/></cellXfs></styleSheet>`;
    const workbook = `<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Rates" sheetId="1" r:id="rId1"/></sheets></workbook>`;
    const rels = `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`;
    const types = `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/></Types>`;
    const root = `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`;
    const parsed = workbookFromXlsx(storedZip([
      ["[Content_Types].xml", types],
      ["_rels/.rels", root],
      ["xl/workbook.xml", workbook],
      ["xl/_rels/workbook.xml.rels", rels],
      ["xl/styles.xml", styles],
      ["xl/worksheets/sheet1.xml", sheet],
      ["xl/comments1.xml", `<comments>${"note".repeat(1000)}</comments>`],
      ["xl/pivotCache/pivotCacheRecords1.xml", `<pivot>${"x".repeat(1000)}</pivot>`],
    ]));
    const only = parsed.sheets[0]!;
    assert.equal(only.cell(1, 2).f, "=A1+1");
    assert.equal(only.cell(2, 2).f, "=A2+1");
    assert.equal(only.cell(1, 3).v, 85);
    assert.equal(suggestRateKind(85, only.cell(1, 3).z), "percent");
    assert.equal(String(only.cell(1, 3).z).includes("%"), true);
    assert.equal(only.cell(1, 4).v, 46082);
    assert.equal(asDate(only.cell(1, 4)), "2026-03-01");
    const lower = `<?xml version="1.0" encoding="UTF-8"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><dimension ref="B1:B2"/><sheetData>
<row r="1"><c r="B1"><f t="shared" ref="B1:B2" si="0">a1+1</f></c></row>
<row r="2"><c r="B2"><f t="shared" si="0"/></c></row>
</sheetData></worksheet>`;
    const lowerBook = workbookFromXlsx(storedZip([
      ["[Content_Types].xml", types],
      ["_rels/.rels", root],
      ["xl/workbook.xml", workbook],
      ["xl/_rels/workbook.xml.rels", rels],
      ["xl/worksheets/sheet1.xml", lower],
    ]));
    assert.equal(lowerBook.sheets[0]!.cell(2, 2).f, "=a2+1");
  });

  it("treats an Excel shared U/V/W fill as an assembly and matches SheetJS", () => {
    const u = `IFERROR(TRIM(SUBSTITUTE(SUBSTITUTE(C53,"-","")," ","")),"")`;
    const v = `IFERROR(MATCH(U53,'Price List'!$C:$C,0),"")`;
    const w = `IFERROR(_xlfn.MATCH($U53,'Price List'!$C$2:$C$5000,FALSE),"")`;
    const row = (r: number, master: boolean) => {
      const f = (si: number, text: string) => master
        ? `<f t="shared" ref="${["U", "V", "W"][si]}${r}:${["U", "V", "W"][si]}60" si="${si}">${text}</f>`
        : `<f t="shared" si="${si}"/>`;
      return `<row r="${r}"><c r="B${r}"><v>1</v></c><c r="C${r}" t="inlineStr"><is><t>PN</t></is></c><c r="U${r}">${f(0, u)}<v>0</v></c><c r="V${r}">${f(1, v)}<v>0</v></c><c r="W${r}">${f(2, w)}<v>0</v></c></row>`;
    };
    const sheet = `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><dimension ref="B53:W60"/><sheetData>${row(53, true)}${row(54, false)}${row(60, false)}</sheetData></worksheet>`;
    const workbook = `<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="ASM" sheetId="1" r:id="rId1"/></sheets></workbook>`;
    const rels = `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`;
    const types = `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/></Types>`;
    const root = `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`;
    const bytes = storedZip([
      ["[Content_Types].xml", types],
      ["_rels/.rels", root],
      ["xl/workbook.xml", workbook],
      ["xl/_rels/workbook.xml.rels", rels],
      ["xl/worksheets/sheet1.xml", sheet],
    ]);
    const parsed = workbookFromXlsx(bytes);
    const asm = parsed.sheets[0]!;
    const js = XLSX.read(bytes, { type: "array", cellFormula: true, cellHTML: false, cellText: false, cellStyles: false });
    const ws = js.Sheets[js.SheetNames[0]!]!;
    const shown = (f: string | undefined) => (f ? (f.startsWith("=") ? f : `=${f}`) : "");
    for (const addr of ["U53", "U54", "U60", "V54", "W54", "W60"]) {
      assert.equal(asm.cell(Number(addr.slice(1)), colIndex(addr[0]!)).f, shown((ws[addr] as { f?: string } | undefined)?.f), addr);
    }
    assert.equal(assemblyShape(asm), "assembly");
    assert.equal(classifyLine(asm, 54).kind, "part");
    const followersFirst = `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><dimension ref="B53:W60"/><sheetData>${row(54, false)}${row(60, false)}${row(53, true)}</sheetData></worksheet>`;
    const early = workbookFromXlsx(storedZip([
      ["[Content_Types].xml", types],
      ["_rels/.rels", root],
      ["xl/workbook.xml", workbook],
      ["xl/_rels/workbook.xml.rels", rels],
      ["xl/worksheets/sheet1.xml", followersFirst],
    ]));
    assert.equal(early.sheets[0]!.cell(54, colIndex("U")).f, `=${u.replace("C53", "C54")}`);
    assert.equal(assemblyShape(early.sheets[0]!), "assembly");
    const arraySheet = sheet.replaceAll('t="shared" ref="', 't="array" ref="').replaceAll(/<f t="shared" si="\d"\/>/g, "");
    const arrayXml = arraySheet
      .replace("SUBSTITUTE(C53,", "SUBSTITUTE(C53:C60,")
      .replace("MATCH(U53,", "MATCH(U53:U60,")
      .replace("MATCH($U53,", "MATCH($U53:$U60,");
    const arrayBook = workbookFromXlsx(storedZip([
      ["[Content_Types].xml", types],
      ["_rels/.rels", root],
      ["xl/workbook.xml", workbook],
      ["xl/_rels/workbook.xml.rels", rels],
      ["xl/worksheets/sheet1.xml", arrayXml],
    ]));
    assert.equal(assemblyShape(arrayBook.sheets[0]!), "assembly");
    assert.equal(parseCleanup(arrayBook.sheets[0]!.cell(53, colIndex("U")).f, 53)?.chars[0], "-");
    assert.equal(matchShape(arrayBook.sheets[0]!.cell(53, colIndex("W")).f, 53), true);
  });

  it("finds a later-block SUM in a far column without scanning the whole used range", () => {
    const formulas = formulaColumnIndex();
    const map = new Map<number, WorkCell>();
    const put = (addr: string, cell: WorkCell) => {
      const m = /^([A-Z]+)(\d+)$/.exec(addr);
      if (!m) throw new Error("bad address");
      const col = colIndex(m[1]!);
      const row = Number(m[2]);
      map.set(row * 20000 + col, cell);
      if (cell.f) formulas.note(row, col);
    };
    for (const [addr, cell] of Object.entries({ ...line(53, "PN-1", 1), ...line(210, "PN-1", 2) })) put(addr, cell);
    put("CB220", { f: "=SUM(Q195:Q219)", v: 8 });
    let calls = 0;
    const sheet: WorkSheet = {
      name: "ASM-FAR",
      maxRow: 500,
      maxCol: 8000,
      hasTable: false,
      formulaCols: (row) => formulas.cols(row),
      cell(row, col) {
        calls += 1;
        return map.get(row * 20000 + col) ?? {};
      },
    };
    const blocks = discoverLineBlocks(sheet, 500);
    assert.ok(blocks.some((block) => block.start === 195 && block.end === 219));
    const model = buildEstimate({ sheets: [sheet] }, { ...emptyMapping(), preferredSheet: null, lineBlockLimit: 500 }, []);
    assert.equal(model.counts.assemblies, 1);
    assert.equal(classifyLine(sheet, 210, blocks).kind, "part");
    assert.ok(calls < 20000, `cell reads ${calls}`);
  });

  it("reads hundreds of assembly tabs with odd row-1 hours and duplicate part numbers", () => {
    const sheets: WorkSheet[] = [];
    const list: Record<string, WorkCell> = {
      C2: { v: "Part number" },
      B3: { v: "AB" },
      C3: { v: "1756-EN2T" },
      D3: { v: "Bridge" },
      H3: { v: 0 },
      I3: { v: 0 },
      B4: { v: "AB" },
      C4: { v: "1756EN2T" },
      D4: { v: "Bridge" },
      H4: { v: 3631.41 },
      I4: { v: 1 },
    };
    sheets.push(grid("PARTLIST", list, { maxRow: 4 }));
    const count = 120;
    for (let i = 0; i < count; i += 1) {
      const row1: Record<string, WorkCell> = {
        DA1: {},
        DB1: { v: "n/a" },
        DC1: { v: "#N/A" },
        DD1: { f: "=1+0.5", v: 1.5 },
        I18: { v: 1.5 },
      };
      const lines = line(53, i === 0 ? "1756-EN2T" : `PN-${i}`, 1);
      sheets.push(grid(`ASM-${String(i).padStart(3, "0")}`, { ...row1, ...lines }, { maxRow: 177 }));
    }
    const existing = [];
    for (let i = 0; i < 4000; i += 1) {
      existing.push({
        id: i + 1,
        partNumber: i === 0 ? "1756EN2T" : `PN-${i}`,
        description: "part",
        unitCost: i === 0 ? 3631.41 : 2,
        laborHours: 0,
        manufacturer: "AB",
        vendor: "",
        isAssembly: false,
      });
    }
    existing.push({
      id: 90000,
      partNumber: "1756-EN2T",
      description: "zero twin",
      unitCost: 0,
      laborHours: 0,
      manufacturer: "AB",
      vendor: "",
      isAssembly: false,
    });
    const started = Date.now();
    const model = buildEstimate({ sheets }, suggestMapping({ sheets }), existing);
    const elapsed = Date.now() - started;
    assert.equal(model.counts.assemblies, count);
    assert.ok(elapsed < 3000, `model took ${Math.round(elapsed)}ms`);
    const first = model.assemblies[0];
    assert.equal(first?.members[0]?.partId, 1);
    const hours = first?.templateHours ?? [];
    assert.equal(hours.find((row) => row.code === "eng")?.hours, 0);
    assert.equal(hours.find((row) => row.code === "eng_ot")?.hours, 0);
    assert.equal(hours.find((row) => row.code === "shop")?.hours, 0);
    assert.equal(hours.find((row) => row.code === "su_db")?.hours, 1.5);
    assert.equal(model.issues.some((issue) => issue.type === "ambiguous_match"), false);
  });

  it("finds summaries for template names with spaces, dashes, and dots", () => {
    const asm = (name: string, part = "PN-1") =>
      grid(name, {
        DA1: {},
        DB1: { v: "n/a" },
        DC1: { v: "#N/A" },
        DD1: { f: "=1+0.5", v: 1.5 },
        ...line(53, part, 1),
      }, { maxRow: 177 });
    const gvoss = grid("GVOSS All Templates", {
      C2: { v: "Part number" },
      D2: { v: "Description" },
      B3: { v: "AB" },
      C3: { v: "FlexLiftBase-MMA" },
      D3: { v: "Flex lift base" },
      F3: { v: "2026-03-01" },
      H3: { v: 10 },
      A4: { v: "VDL\u201350HP VFD" },
      D4: { v: "Fifty horse drive" },
      H4: { v: 30 },
      C5: { v: "5380 2MB" },
      D5: { v: "Wrong compact" },
      H5: { v: 1 },
      C6: { v: "5380 2.MB" },
      D6: { v: "Compact from list" },
      H6: { v: 2 },
      C7: { v: "SCP100S24XCP" },
      D7: { v: "Obsolete sola" },
      C8: { v: "DT651H27S" },
      D8: { v: "Obsolete hevi" },
      C9: { v: "PN-1" },
      D9: { v: "Widget" },
      H9: { v: 4 },
    }, { maxRow: 9 });
    const summary = grid("Assembly index", {
      A2: { v: "BUILDMASTER" },
      C2: { f: '="Build master"', v: "Build master" },
      A3: { v: "1756EN2T" },
      C3: { v: "Ethernet bridge" },
      A4: { v: "53802.MB" },
      C4: { v: "Compact 2.MB" },
      A5: { v: "120VAC PDP Indicon 4-M22" },
      C5: { v: "120 volt pdp" },
    }, { maxRow: 5 });
    const decoy = grid("Notes", {
      A1: { v: "Shuttle VDL" },
      C1: { v: "Decoy note" },
    }, { maxRow: 1 });
    const sheets = [
      gvoss,
      summary,
      decoy,
      asm("BUILD MASTER"),
      asm("Flex Lift Base-MMA"),
      asm("VDL-50HP VFD"),
      asm("1756-EN2T"),
      asm("5380 2.MB"),
      asm("120VAC PDP Indicon 4-M22"),
      asm("Shuttle VDL"),
      asm("CRW Kit", "SCP100S24XCP"),
    ];
    const mapping = suggestMapping({ sheets });
    assert.equal(sheets[mapping.summarySheet ?? -1]?.name, "Assembly index");
    const model = buildEstimate({ sheets }, mapping, []);
    const desc = (code: string) => model.assemblies.find((row) => row.code === code)?.description;
    assert.equal(desc("BUILD MASTER"), undefined);
    assert.equal(desc("Flex Lift Base-MMA"), "Flex lift base");
    assert.equal(desc("VDL-50HP VFD"), "Fifty horse drive");
    assert.equal(desc("1756-EN2T"), "Ethernet bridge");
    assert.equal(desc("5380 2.MB"), "Compact 2.MB");
    assert.notEqual(desc("5380 2.MB"), "Wrong compact");
    assert.equal(desc("120VAC PDP Indicon 4-M22"), "120 volt pdp");
    assert.equal(desc("Shuttle VDL"), "");
    assert.equal(desc("CRW Kit"), "");
    assert.equal(model.assemblies.some((row) => row.code === "BUILD MASTER"), false);
    assert.equal(model.issues.find((issue) => issue.type === "missing_summary")?.count, 2);
    assert.equal(model.missingPrices.some((row) => row.partNumber === "SCP100S24XCP"), true);
    assert.equal(model.missingPrices.some((row) => row.partNumber === "DT651H27S"), true);
    assert.equal(model.issues.some((issue) => issue.type === "missing_price"), true);
    assert.equal(blockingIssue(model), null);
  });

  it("reads row-1 DA-DH formulas, including a cached xlsx value, and skips a header tab", () => {
    const child = grid("CHILD", {
      DA1: { f: "=2+2.5", v: 4.5 },
      DC1: { v: 3.25 },
      DD1: { f: "=SUM(DD53:DD54)", v: 0 },
      I16: { v: 4.5 },
      I17: { v: 3.25 },
      I18: { v: 1.5 },
      DD53: { v: 1 },
      DD54: { v: 0.5 },
      ...line(53, "PN-1", 1),
    }, { maxRow: 177 });
    const parent = grid("PARENT", {
      C213: { v: "CHILD" },
      DA1: { f: '=IF(ISTEXT($C213),INDIRECT("\'"&$C213&"\'!DA1"),0)' },
      DB1: { v: "Eng OT Hours" },
      DB2: { v: 0.75 },
      DC1: { f: '=IF(ISTEXT($C213),INDIRECT("\'"&$C213&"\'!DC1"),0)', v: 0 },
      I16: { v: 4.5 },
      I17: { v: 3.25 },
      I18: { v: 0 },
      ...line(53, "PN-1", 1),
    }, { maxRow: 213 });
    const header = grid("BUILD MASTER", { ...line(53, "", null) }, { maxRow: 177 });
    const model = buildEstimate({ sheets: [header, child, parent] }, emptyMapping(), []);
    assert.equal(model.assemblies.some((row) => row.code === "BUILD MASTER"), false);
    const hours = (code: string) => model.assemblies.find((row) => row.code === code)?.templateHours ?? [];
    const byCode = (code: string) => Object.fromEntries(hours(code).map((row) => [row.code, row.hours]));
    assert.equal(byCode("CHILD").eng, 4.5);
    assert.equal(byCode("CHILD").shop, 3.25);
    assert.equal(byCode("CHILD").su_db, 1.5);
    assert.equal(byCode("PARENT").eng, 4.5);
    assert.equal(byCode("PARENT").eng_ot, 0);
    assert.equal(byCode("PARENT").shop, 3.25);

    const da = colIndex("DA");
    const dc = colIndex("DC");
    const sheetXml = `<?xml version="1.0" encoding="UTF-8"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><dimension ref="A1:DH177"/><sheetData>
<row r="1"><c r="DA1"><f>IF(ISTEXT($C213),INDIRECT("'"&amp;$C213&amp;"'!DA1"),0)</f><v>6.5</v></c><c r="DC1"><f>1+2.5</f><v>3.5</v></c></row>
<row r="16"><c r="I16"><v>6.5</v></c></row>
<row r="17"><c r="I17"><v>3.5</v></c></row>
<row r="18"><c r="I18"><v>0</v></c></row>
<row r="53"><c r="B53"><v>1</v></c><c r="C53" t="inlineStr"><is><t>PN-1</t></is></c><c r="U53"><f>${CLEAN(53).slice(1)}</f><v>PN1</v></c><c r="V53"><f>MATCH(U53,FallbackKey,0)</f><v>1</v></c><c r="W53"><f>IFERROR(MATCH(U53,PreferredKey,0),"")</f><v>1</v></c></row>
</sheetData></worksheet>`;
    const workbook = `<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="ASM-HOURS" sheetId="1" r:id="rId1"/></sheets></workbook>`;
    const rels = `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`;
    const types = `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/></Types>`;
    const root = `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`;
    const parsed = workbookFromXlsx(storedZip([
      ["[Content_Types].xml", types],
      ["_rels/.rels", root],
      ["xl/workbook.xml", workbook],
      ["xl/_rels/workbook.xml.rels", rels],
      ["xl/worksheets/sheet1.xml", sheetXml],
    ]));
    const read = parsed.sheets[0]!;
    assert.equal(read.cell(1, da).v, 6.5);
    assert.equal(read.cell(1, dc).v, 3.5);
    const fromFile = buildEstimate(parsed, emptyMapping(), []);
    const fileHours = Object.fromEntries((fromFile.assemblies[0]?.templateHours ?? []).map((row) => [row.code, row.hours]));
    assert.equal(fileHours.eng, 6.5);
    assert.equal(fileHours.shop, 3.5);
    assert.equal(fromFile.assemblies.some((row) => row.code === "BUILD MASTER"), false);
  });

  it("reads DA–DH formulas past a short used range, including a cell reference with no cache", async () => {
    const child = grid("CHILD", {
      DA1: { v: 2.4 },
      DC1: { v: 3 },
      ...line(53, "PN-1", 1),
    }, { maxRow: 177 });
    const parent = grid("PARENT", {
      A1: { v: "CHILD" },
      C213: { f: "=A1" },
      DA1: { f: '=IF(ISTEXT($C213),INDIRECT("\'"&$C213&"\'!DA1"),M178)' },
      DC1: { f: "=SUM(M53:M54)" },
      M53: { f: "=1" },
      M54: { v: 2 },
      M178: { v: 9 },
      DD1: { f: "=$M$179" },
      M179: { v: 0.6 },
      I16: { v: 2.4 },
      I17: { v: 3 },
      I18: { v: 0.6 },
      ...line(53, "PN-1", 1),
    }, { maxRow: 213 });
    const linked = buildEstimate({ sheets: [child, parent] }, emptyMapping(), []);
    const parentHours = Object.fromEntries((linked.assemblies.find((row) => row.code === "PARENT")?.templateHours ?? []).map((row) => [row.code, row.hours]));
    assert.equal(parentHours.eng, 2.4);
    assert.equal(parentHours.shop, 3);
    assert.equal(parentHours.su_db, 0.6);

    const da = colIndex("DA");
    const dc = colIndex("DC");
    const dd = colIndex("DD");
    assert.equal(da, 105);
    const sheetXml = `<?xml version="1.0" encoding="UTF-8"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><dimension ref="A1:W200"/><sheetData>
<row r="1" spans="1:23"><c r="M178"><v>2.4</v></c><c r="M179"><v>0.6</v></c><c r="DA1"><f>M178</f></c><c r="DB1"><f>0</f><v>0</v></c><c r="DC1"><f>SUM(M53:M54)</f></c><c r="DD1"><f>$M$179</f></c><c r="DE1" t="n" v="0"/><c r="DF1"><x:f>0</x:f><x:v>0</x:v></c><c r="DG1"><f>0</f><v>0</v></c><c r="DH1"><x:f>Z9</x:f><x:v>2</x:v></c></row>
<row r="16"><c r="I16"><v>2.4</v></c></row>
<row r="17"><c r="I17"><v>3</v></c></row>
<row r="18"><c r="I18"><v>0.6</v></c></row>
<row r="3"><c r="DA3" t="inlineStr"><is><t>Eng Hours</t></is></c><c r="DC3" t="inlineStr"><is><t>Shop Hours</t></is></c></row>
<row r="53"><c r="B53"><v>1</v></c><c r="C53" t="inlineStr"><is><t>PN-1</t></is></c><c r="M53"><f>1</f></c><c r="M54"><v>2</v></c><c r="U53"><f>${CLEAN(53).slice(1)}</f><v>PN1</v></c><c r="V53"><f>MATCH(U53,FallbackKey,0)</f><v>1</v></c><c r="W53"><f>IFERROR(MATCH(U53,PreferredKey,0),"")</f><v>1</v></c></row>
</sheetData></worksheet>`;
    const workbook = `<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="ASM-WIDE" sheetId="1" r:id="rId1"/></sheets></workbook>`;
    const rels = `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`;
    const types = `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/></Types>`;
    const root = `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`;
    const bytes = storedZip([
      ["[Content_Types].xml", types],
      ["_rels/.rels", root],
      ["xl/workbook.xml", workbook],
      ["xl/_rels/workbook.xml.rels", rels],
      ["xl/worksheets/sheet1.xml", sheetXml],
    ]);
    const parsed = workbookFromXlsx(bytes);
    const wide = parsed.sheets[0]!;
    assert.ok(wide.maxCol >= da, `maxCol ${wide.maxCol}`);
    assert.equal(wide.cell(1, da).f?.includes("M178"), true);
    assert.equal(wide.cell(1, da).v, undefined);
    const page = previewPage(buildEstimate(parsed, emptyMapping(), []), "Assemblies", 0);
    const shown = Object.fromEntries((page.view.assemblies[0]?.templateHours ?? []).map((row) => [row.code, row.hours]));
    assert.equal(page.view.assemblies[0]?.code, "ASM-WIDE");
    assert.equal(shown.eng, 2.4);
    assert.equal(shown.shop, 3);
    assert.equal(shown.su_db, 0.6);
    assert.equal(shown.shop_wire, 0);
    assert.notEqual(page.view.assemblies[0]?.hours, shown.eng);
    const restored = buildEstimate(bookFromExtract(extractWorkbook(workbookFromXlsx(bytes))), emptyMapping(), []);
    const again = previewPage(restored, "Assemblies", 0);
    const kept = Object.fromEntries((again.view.assemblies[0]?.templateHours ?? []).map((row) => [row.code, row.hours]));
    assert.equal(kept.eng, 2.4);
    assert.equal(kept.shop, 3);
    assert.equal(wide.cell(1, dc).v, undefined);
    assert.equal(wide.cell(1, dd).v, undefined);
    assert.equal(wide.cell(1, colIndex("DE")).v, 0);
    assert.equal(wide.cell(1, colIndex("DH")).v, 2);

    const xlsb = hourTemplateXlsb();
    assert.ok(xlsb, "SheetJS can write an xlsb");
    const binary = await readEstimatingFile(xlsb, "xlsb");
    const source = binary.sheets[0]!;
    assert.equal(source.cell(1, da).v, 2.4);
    assert.equal(source.cell(1, dc).v, 3);
    const hours = sheetTemplateHours(source, binary);
    const byCode = Object.fromEntries(hours.map((row) => [row.code, row.hours]));
    assert.equal(byCode.eng, 2.4);
    assert.equal(byCode.shop, 3);
    assert.equal(byCode.su_db, 0.6);
    // SheetJS keeps the cached hour and drops the line formula. The preview still
    // reads those hour cells once the sheet is an assembly.
    const u = colIndex("U");
    const v = colIndex("V");
    const w = colIndex("W");
    const withLines: WorkSheet = {
      ...source,
      maxRow: Math.max(source.maxRow, 53),
      cell(row, col) {
        if (row === 53 && col === u) return { f: CLEAN(53) };
        if (row === 53 && col === v) return { f: "MATCH(U53,FallbackKey,0)", v: 1 };
        if (row === 53 && col === w) return { f: `IFERROR(MATCH(U53,PreferredKey,0),"")`, v: 1 };
        if (row === 53 && col === colIndex("B")) return source.cell(row, col).v == null ? { v: 1 } : source.cell(row, col);
        if (row === 53 && col === colIndex("C")) return source.cell(row, col).v == null ? { v: "PN-1" } : source.cell(row, col);
        return source.cell(row, col);
      },
    };
    const binaryPage = previewPage(buildEstimate({ sheets: [withLines] }, emptyMapping(), []), "Assemblies", 0);
    const shownBinary = Object.fromEntries((binaryPage.view.assemblies[0]?.templateHours ?? []).map((row) => [row.code, row.hours]));
    assert.equal(binaryPage.view.assemblies[0]?.code, "HOUR-XLSB");
    assert.equal(shownBinary.eng, 2.4);
    assert.equal(shownBinary.shop, 3);
  });
});

describe("assembly unit price is the raw-material cell", () => {
  it("stores I6 and leaves the add-on rows under it out of the price", () => {
    const prices = grid("Prices", {
      I6: { v: 999 },
      Z9: { v: 999 },
    });
    const main = grid("Main list", {
      C2: { v: "Part number" },
      B3: { v: "ACME" },
      C3: { v: "PN-RAW" },
      D3: { v: "Raw part" },
      H3: { v: 295.15 },
      B4: { v: "ACME" },
      C4: { v: "PN-ADD" },
      D4: { v: "Add-on part" },
      H4: { v: 100.9 },
    }, { maxRow: 4 });
    const field = grid("MMA_PRB Field", {
      H6: { v: "Raw material" },
      I6: { f: "=Z9", v: 295.15 },
      Z9: { v: 1 },
      H7: { v: "Wire" },
      I7: { v: 60.4 },
      H8: { v: "Freight" },
      I8: { v: 40.5 },
      ...line(53, "PN-RAW", 1),
      ...line(54, "PN-ADD", 1),
    }, { maxRow: 177 });
    const other = grid("OTHER", {
      H6: { v: "Raw material" },
      I6: { f: "=$Z$9" },
      Z9: { v: 295.15 },
      H7: { v: "Wire" },
      I7: { v: 100.9 },
      ...line(53, "PN-RAW", 1),
    }, { maxRow: 177 });
    const same = grid("SAME", {
      H6: { v: "Raw material" },
      I6: { v: 295.15 },
      ...line(53, "PN-RAW", 1),
    }, { maxRow: 177 });
    const qualified = grid("QUAL", {
      I6: { f: "='Prices'!I6" },
      ...line(53, "PN-RAW", 1),
    }, { maxRow: 177 });
    const existing: ExistingPart[] = [
      {
        id: 1,
        partNumber: "MMA_PRB Field",
        description: "Field",
        unitCost: 396.05,
        laborHours: 0,
        manufacturer: "Assembly",
        vendor: "Internal",
        isAssembly: true,
      },
      {
        id: 2,
        partNumber: "SAME",
        description: "Same",
        unitCost: 295.15,
        laborHours: 0,
        manufacturer: "Assembly",
        vendor: "Internal",
        isAssembly: true,
      },
    ];
    const model = buildEstimate(
      { sheets: [prices, main, field, other, same, qualified] },
      { ...emptyMapping(), preferredSheet: 1 },
      existing,
    );
    const byCode = (code: string) => model.assemblies.find((row) => row.code === code);
    const mma = byCode("MMA_PRB Field");
    assert.equal(rawMaterialLabel(field), "Raw material");
    assert.ok(Math.abs((mma?.material ?? 0) - 396.05) < 0.001);
    assert.equal(mma?.unitPrice, 295.15);
    assert.equal(60.4 + 40.5, 100.9);
    assert.equal(byCode("OTHER")?.unitPrice, null);
    assert.equal(byCode("OTHER")?.commitSkip, true);
    assert.equal(byCode("SAME")?.unitPrice, 295.15);
    assert.equal(byCode("QUAL")?.unitPrice, null);
    assert.equal(model.counts.priceChanges, 1);
    const page = previewPage(model, "Assemblies", 0);
    assert.equal(page.view.assemblies.find((row) => row.code === "MMA_PRB Field")?.unitPrice, 295.15);
    assert.equal(page.view.counts.priceChanges, 1);
  });
});

describe("cached I6 and I16 to I18", () => {
  it("prices each tab from the cached cells and flags errors", () => {
    const list = grid("PARTLIST", {
      C2: { v: "Part number" },
      I2: { v: "Hours" },
      B3: { v: "ACME" },
      C3: { v: "PN-1" },
      D3: { v: "Widget" },
      H3: { v: 10 },
      I3: { v: 1.77 },
    }, { maxRow: 3 });
    const special = grid("SpecialPricing", {
      C2: { v: "Part number" },
      I2: { v: "Shop hours" },
      B3: { v: "ACME" },
      C3: { v: "PN-2" },
      D3: { v: "Special" },
      H3: { v: 4 },
      I3: { v: 0.5 },
    }, { maxRow: 3 });
    const field = grid("MMA_PRB Field", {
      A16: { v: "Engineering Hours" },
      I16: { v: 1.2 },
      A17: { v: "Shop Hours" },
      I17: { v: 0.85 },
      A18: { v: "Field Hours" },
      I18: { v: 5.17 },
      I6: { v: 295.15 },
      DA1: { v: 9 },
      ...line(53, "PN-1", 1),
    }, { maxRow: 177 });
    const broken = grid("BAD Field", {
      A16: { v: "Engineering Hours" },
      I16: { v: "#VALUE!", t: "e" },
      A17: { v: "Shop Hours" },
      I17: { v: 0.85 },
      A18: { v: "Field Hours" },
      I18: { v: 1 },
      I6: { f: "=Z9", v: "#VALUE!", t: "e" },
      ...line(53, "PN-1", 1),
    }, { maxRow: 177 });
    const model = buildEstimate(
      { sheets: [list, special, field, broken] },
      { ...emptyMapping(), catalogs: [
        { name: "PARTLIST", sheet: 0 },
        { name: "SpecialPricing", sheet: 1 },
        { name: "GVOSS All Templates", sheet: null },
      ] },
      [],
    );
    const good = model.assemblies.find((row) => row.code === "MMA_PRB Field");
    const bad = model.assemblies.find((row) => row.code === "BAD Field");
    const hours = Object.fromEntries((good?.templateHours ?? []).map((row) => [row.code, row.hours]));
    assert.equal(good?.unitPrice, 295.15);
    assert.equal(good?.commitSkip, false);
    assert.equal(hours.eng, 1.2);
    assert.equal(hours.shop, 0.85);
    assert.equal(hours.su_db, 5.17);
    assert.equal(bad?.commitSkip, true);
    assert.equal(bad?.unitPrice, null);
    assert.equal(model.catalogs.find((row) => row.name === "PARTLIST")?.rows.find((row) => row.partNumber === "PN-1")?.hours, 1.77);
    assert.equal(model.catalogs.find((row) => row.name === "SpecialPricing")?.rows.find((row) => row.partNumber === "PN-2")?.hours, 0.5);
    assert.equal(model.issues.some((issue) => issue.type === "I6_mismatch"), true);
    assert.equal(model.issues.some((issue) => issue.type === "Hours_mismatch"), true);
    assert.equal(model.issues.some((issue) => issue.type === "shop_hours_header"), false);
    assert.ok((model.counts.i6Mismatch ?? 0) >= 1);
    assert.ok((model.counts.hoursMismatch ?? 0) >= 1);
  });
});

describe("a large synthetic review stays one page on the client", () => {
  it("sends 100 rows instead of the whole batch and paints only that page", async () => {
    if (typeof global.gc === "function") global.gc();
    const heapOpen = process.memoryUsage().heapUsed;
    const assemblies = 370;
    const parts = 3000;
    const missingPrices = 741;
    const membersEach = 20;
    const withSummary = assemblies - 195;
    const u = colIndex("U");
    const v = colIndex("V");
    const w = colIndex("W");
    const b = colIndex("B");
    const c = colIndex("C");
    const h = colIndex("H");
    const clean = (row: number) => `TRIM(SUBSTITUTE(SUBSTITUTE(SUBSTITUTE(SUBSTITUTE(C${row}," ",""),"-",""),"/",""),CHAR(160),""))`;
    const sheet = (name: string, cells: Map<string, WorkCell>, maxRow: number, maxCol: number): WorkSheet => ({
      name,
      maxRow,
      maxCol,
      hasTable: false,
      formulaCols: () => [u, v, w],
      cell(row, col) {
        return cells.get(`${row}:${col}`) ?? {};
      },
    });
    const list = new Map<string, WorkCell>();
    list.set(`2:${c}`, { v: "Part number" });
    list.set(`2:${b}`, { v: "Manufacturer" });
    list.set(`2:${h}`, { v: "NET" });
    for (let i = 1; i <= parts; i += 1) {
      const row = i + 2;
      const part = i <= 8 ? `SYN-AMB-${i}` : `SYN-P-${String(i).padStart(4, "0")}`;
      list.set(`${row}:${b}`, { v: "ACME" });
      list.set(`${row}:${c}`, { v: part });
      list.set(`${row}:${colIndex("D")}`, { v: `Synthetic part ${i}` });
      if (i > 8 + missingPrices) list.set(`${row}:${h}`, { v: 2 });
      list.set(`${row}:${colIndex("I")}`, { v: 0.2 });
    }
    list.set(`${parts + 3}:${b}`, { v: "ACME" });
    list.set(`${parts + 3}:${c}`, { v: "SYN-P-0009" });
    list.set(`${parts + 3}:${h}`, { v: 3 });
    const summary = new Map<string, WorkCell>();
    for (let n = 1; n <= withSummary; n += 1) {
      const code = `ASM-${String(n).padStart(3, "0")}`;
      summary.set(`${n}:${colIndex("A")}`, { v: code });
      summary.set(`${n}:${c}`, { v: `Synthetic assembly ${n}` });
    }
    const sheets: WorkSheet[] = [
      sheet("Main list", list, parts + 3, 9),
      sheet("Assembly index", summary, withSummary, 3),
    ];
    for (let n = 1; n <= assemblies; n += 1) {
      const cells = new Map<string, WorkCell>();
      for (let line = 0; line < membersEach; line += 1) {
        const row = 53 + line;
        const part = line === 0 && n <= 8 ? `SYN-AMB-${n}` : `SYN-P-${String(((n * membersEach + line) % (parts - 8)) + 9).padStart(4, "0")}`;
        cells.set(`${row}:${b}`, { v: 1 });
        cells.set(`${row}:${c}`, { v: part });
        cells.set(`${row}:${u}`, { f: clean(row) });
        cells.set(`${row}:${w}`, { f: `IFERROR(MATCH(U${row},PreferredKey,0),"")` });
        cells.set(`${row}:${v}`, { f: `IFERROR(MATCH(U${row},FallbackKey,0),"")` });
      }
      cells.set(`1:${colIndex("DA")}`, { v: 6.5, f: "1+5.5" });
      cells.set(`1:${colIndex("DC")}`, { v: 4, f: "1+3" });
      cells.set(`16:${colIndex("I")}`, { v: 6.5 });
      cells.set(`17:${colIndex("I")}`, { v: 4 });
      cells.set(`1:${colIndex("A")}`, { v: "CELLGRID-2800000" });
      sheets.push(sheet(`ASM-${String(n).padStart(3, "0")}`, cells, 72, colIndex("DH")));
    }
    while (sheets.length < 459) {
      const filler = new Map<string, WorkCell>();
      filler.set(`1:${colIndex("A")}`, { v: "CELLGRID-2800000" });
      sheets.push(sheet(`Ignored ${sheets.length}`, filler, 72, colIndex("DH")));
    }
    const existing: ExistingPart[] = [];
    for (let n = 1; n <= 8; n += 1) {
      for (const id of [n, n + 100]) {
        existing.push({
          id,
          partNumber: `SYN-AMB-${n}`,
          description: "Twin",
          unitCost: 4,
          laborHours: 0,
          manufacturer: "ACME",
          vendor: "",
          isAssembly: false,
        });
      }
    }
    const mapping = emptyMapping();
    mapping.preferredSheet = 0;
    mapping.summarySheet = 1;
    mapping.priceDate = "2026-04-01";
    const model = buildEstimate({ sheets }, mapping, existing);
    if (typeof global.gc === "function") global.gc();
    const heapFull = process.memoryUsage().heapUsed;
    const addressable = sheets.reduce((sum, item) => sum + item.maxRow * item.maxCol, 0);
    assert.equal(sheets.length, 459);
    assert.ok(addressable >= 2_800_000, `cells ${addressable}`);
    assert.ok(model.counts.assemblies >= 370, `assemblies ${model.counts.assemblies}`);
    assert.ok(model.counts.missingPrice >= 741, `missing price ${model.counts.missingPrice}`);
    assert.ok(model.issues.some((issue) => issue.type === "missing_summary" && issue.count >= 195), JSON.stringify(model.issues));
    assert.ok(model.ambiguous.length >= 8, `ambiguous ${model.ambiguous.length}`);
    const beforeJson = JSON.stringify(model);
    const beforeBytes = Buffer.byteLength(beforeJson);
    const beforeParsed = performance.now();
    JSON.parse(beforeJson);
    const beforeParseMs = performance.now() - beforeParsed;
    const beforeViewBytes = Buffer.byteLength(JSON.stringify(reviewFromModel(model)));
    const paint = (rows: { code: string; memberCount: number; material: number; hours: number }[]) => {
      const started = performance.now();
      let html = "";
      for (const row of rows) {
        html += `<tr><td>${row.code}</td><td>${row.memberCount}</td><td>${row.material.toFixed(2)}</td><td>${row.hours.toFixed(2)}</td></tr>`;
      }
      return { ms: performance.now() - started, html };
    };
    const allRows = model.assemblies.map((row) => ({ code: row.code, memberCount: row.members.length, material: row.material, hours: row.hours }));
    const beforePaint = paint(allRows);
    const tabs = ["Sheets", "Parts", "Assemblies", "Unresolved", "Rates", "Customer prices", "Reconciliation"] as const;
    const afterBytes: Record<string, number> = {};
    for (const tab of tabs) {
      const paged = previewPage(model, tab, 0);
      const packed = previewJson(paged, `WB-1-${tab}-p1`);
      afterBytes[tab] = packed.bytes;
      assert.ok(packed.bytes <= PREVIEW_BYTE_CAP, `${tab} ${packed.bytes}`);
      assert.ok(paged.view.parts.length <= ESTIMATING_PREVIEW_PAGE);
      assert.ok(paged.view.assemblies.length <= ESTIMATING_PREVIEW_PAGE);
      assert.ok(paged.view.sheets.length <= ESTIMATING_PREVIEW_PAGE);
      assert.ok(paged.view.unresolved.length <= ESTIMATING_PREVIEW_PAGE);
      assert.ok(paged.view.rates.length <= ESTIMATING_PREVIEW_PAGE);
      assert.ok(paged.view.customerPrices.length <= ESTIMATING_PREVIEW_PAGE);
      assert.equal(packed.json.includes("CELLGRID"), false, tab);
      assert.equal(packed.json.includes("\"members\""), false, tab);
    }
    const page = previewPage(model, "Assemblies", 0);
    const partsPage = previewPage(model, "Parts", 0, "", "priced");
    const missingPage = previewPage(model, "Parts", 0, "", "missing");
    const sheetsPage = previewPage(model, "Sheets", 0);
    const afterJson = JSON.stringify(page);
    const afterParsed = performance.now();
    JSON.parse(afterJson);
    const afterParseMs = performance.now() - afterParsed;
    const afterPaint = paint(page.view.assemblies.map((row) => ({ code: row.code, memberCount: row.memberCount, material: row.material, hours: row.hours })));
    assert.equal(page.view.assemblies.length, ESTIMATING_PREVIEW_PAGE);
    assert.equal(page.pageSize, 100);
    assert.equal(page.pageCount, Math.ceil(model.counts.assemblies / 100));
    assert.equal(sheetsPage.view.assemblies.length, 0);
    assert.equal(sheetsPage.view.parts.length, 0);
    assert.equal(partsPage.view.parts.length, ESTIMATING_PREVIEW_PAGE);
    assert.ok(partsPage.view.parts.every((row) => row.partNumber && row.manufacturer && row.description && row.price != null));
    assert.ok(missingPage.matchCount >= 741);
    assert.equal(missingPage.pageCount, Math.ceil(missingPage.matchCount / 100));
    assert.equal(missingPage.view.parts.length, 100);
    assert.ok(missingPage.view.parts.every((row) => row.status === "missing_price"));
    const hours = page.view.assemblies[0]?.templateHours ?? [];
    assert.equal(hours.find((row) => row.column === "DA")?.hours, 6.5);
    assert.equal(hours.find((row) => row.column === "DC")?.hours, 4);
    assert.ok(afterBytes.Parts < beforeBytes / 10, `parts ${afterBytes.Parts} model ${beforeBytes}`);
    assert.ok(afterPaint.ms <= beforePaint.ms + 5);
    const lines = [
      `assemblies ${model.counts.assemblies}`,
      `parts ${model.preferred.length}`,
      `missing_summary ${model.issues.find((issue) => issue.type === "missing_summary")?.count ?? 0}`,
      `missing_price ${model.counts.missingPrice}`,
      `ambiguous ${model.ambiguous.length}`,
      `before_model_bytes ${beforeBytes}`,
      `before_parse_ms ${beforeParseMs.toFixed(2)}`,
      `before_review_bytes ${beforeViewBytes}`,
      `before_render_ms ${beforePaint.ms.toFixed(2)}`,
      `before_render_rows ${allRows.length}`,
      `addressable_cells ${addressable}`,
      `heap_full_book_mb ${((heapFull - heapOpen) / (1024 * 1024)).toFixed(1)}`,
      `heap_tail_mb ${(
        (() => {
          const start = process.memoryUsage().heapUsed;
          committingPreview({ batchId: 13, tab: "Sheets", page: 0, partFilter: "priced" });
          return (process.memoryUsage().heapUsed - start) / (1024 * 1024);
        })()
      ).toFixed(1)}`,
      ...tabs.map((tab) => `after_${tab.replace(/\s+/g, "_")}_bytes ${afterBytes[tab]}`),
      `after_page_bytes ${afterBytes.Assemblies}`,
      `after_parse_ms ${afterParseMs.toFixed(2)}`,
      `after_render_ms ${afterPaint.ms.toFixed(2)}`,
      `after_render_rows ${page.view.assemblies.length}`,
    ];
    console.log(lines.join("\n"));
    const artifacts = "/opt/cursor/artifacts";
    const dir = existsSync(artifacts) ? artifacts : tmpdir();
    const chrome = ["/opt/google/chrome/chrome", "/usr/bin/google-chrome"].find((path) => existsSync(path));
    if (!chrome) return;
    try {
      mkdirSync(dir, { recursive: true });
    } catch {
      return;
    }
    writeFileSync(join(dir, "workbook-review-measure.txt"), `${lines.join("\n")}\n`);
    const hourText = (row: (typeof page.view.assemblies)[number]) => {
      const eng = row.templateHours.find((item) => item.column === "DA");
      const shop = row.templateHours.find((item) => item.column === "DC");
      return `Eng DA ${eng?.hours ?? 0} · Shop DC ${shop?.hours ?? 0}`;
    };
    const rowHtml = (rows: typeof page.view.assemblies) => rows.slice(0, 12).map((row) =>
      `<tr><td>${row.code}</td><td>${row.memberCount}</td><td>${row.material.toFixed(2)}</td><td>${hourText(row)}</td></tr>`,
    ).join("");
    const partHtml = partsPage.view.parts.slice(0, 12).map((row) =>
      `<tr><td>${row.partNumber}</td><td>${row.manufacturer}</td><td>${row.description}</td><td>${row.price?.toFixed(2)}</td><td>${row.status}</td></tr>`,
    ).join("");
    const html = `<!doctype html><html><head><meta charset="utf-8"><style>
      body{margin:0;background:#e7e9ec;font:14px/1.4 sans-serif;color:#16191d}
      .card{width:880px;margin:24px auto;background:#fff;padding:20px;box-shadow:0 8px 24px rgb(0 0 0 / .12)}
      h1{font-size:20px;margin:0 0 8px}
      .tabs{display:flex;gap:6px;margin:12px 0}
      button{height:36px;border:0;border-radius:6px;padding:0 12px;background:#eceff3}
      button[aria-selected="true"]{background:#1f3a5f;color:#fff}
      table{width:100%;border-collapse:collapse;font-size:13px}
      td,th{text-align:left;padding:4px 8px;border-top:1px solid #e3e5e8}
      .note{color:#4a5058;font-size:13px}
    </style></head><body><div class="card">
      <h1>Estimating workbook</h1>
      <p class="note">Synthetic batch · ${model.counts.assemblies} assemblies · ${model.preferred.length} parts · page 1 of ${page.pageCount}</p>
      <div class="tabs" role="tablist">
        <button type="button">Sheets</button>
        <button type="button">Parts</button>
        <button type="button" aria-selected="true">Assemblies</button>
        <button type="button">Unresolved</button>
      </div>
      <p class="note">Showing ${page.view.assemblies.length} of ${page.matchCount}. Member lines stay on the server.</p>
      <table><thead><tr><th>Code</th><th>Members</th><th>Material</th><th>Template hours</th></tr></thead><tbody>${rowHtml(page.view.assemblies)}</tbody></table>
    </div>
    <div class="card">
      <div class="tabs"><button type="button" aria-selected="true">Parts</button></div>
      <p class="note">${partsPage.view.parts.length} of ${partsPage.matchCount} priced rows.</p>
      <table><thead><tr><th>Part</th><th>Mfr</th><th>Description</th><th>Price</th><th>Status</th></tr></thead><tbody>${partHtml}</tbody></table>
    </div></body></html>`;
    writeFileSync(join(dir, "workbook-review-tabs.html"), html);
    const { chromium } = await import("playwright");
    const browser = await chromium.launch({ executablePath: chrome, headless: true });
    try {
      const screen = await browser.newPage({ viewport: { width: 1000, height: 760 } });
      const paintDom = async (rows: number) => screen.evaluate((count) => {
        const started = performance.now();
        const body = document.body;
        const table = document.createElement("table");
        for (let i = 0; i < count; i += 1) {
          const tr = document.createElement("tr");
          for (let cell = 0; cell < 5; cell += 1) {
            const td = document.createElement("td");
            td.textContent = `ASM-${i} member ${cell} synthetic description`;
            tr.appendChild(td);
          }
          table.appendChild(tr);
        }
        body.replaceChildren(table);
        return performance.now() - started;
      }, rows);
      await screen.setContent("<!doctype html><body></body>", { waitUntil: "load" });
      const beforeDomMs = await paintDom(allRows.length * membersEach);
      const afterDomMs = await paintDom(page.view.assemblies.length);
      writeFileSync(join(dir, "workbook-review-measure.txt"), `${lines.join("\n")}\nbefore_dom_ms ${beforeDomMs.toFixed(2)}\nafter_dom_ms ${afterDomMs.toFixed(2)}\n`);
      await screen.setContent(html, { waitUntil: "load" });
      const cards = screen.locator(".card");
      await cards.nth(0).screenshot({ path: join(dir, "workbook-assemblies-tab.png") });
      await cards.nth(1).screenshot({ path: join(dir, "workbook-parts-tab.png") });
    } finally {
      await browser.close();
    }
  });
});
