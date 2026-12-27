/**
 * Assembly tabs in the estimating workbook.
 * Block MISC is read from the formula, not from a cached value.
 * A tab with no part blocks is skipped. A tab that does not match one assembly is flagged.
 */
import { SHEET_INDEX, colIndex, lTypeDescription, normalizePart, parseCleanup, usableAssemblyDescription, type WorkCell } from "./estimating-workbook-core.ts";
import { readXlsxVisit, type FastSheet } from "./estimating-workbook-xlsx.ts";
import { partMatchKey } from "./part-match.ts";
import { BLOCK_MODES, BLOCK_TYPE_SEED, blockTypeMode, blockTypeName, type BlockMode } from "./assembly-block-core.ts";

export type SheetCell = { formula: string | null; value: string | number | boolean | null };

export type SheetGrid = {
  name: string;
  maxRow: number;
  cell(row: number, col: number): SheetCell;
};

export type ParsedBlock = {
  name: string;
  mode: BlockMode | null;
  pct: number | null;
  formula: string | null;
  parts: { partNumber: string; supplied: boolean; normalized?: string }[];
  /** Part cells that are only a dash. */
  blankParts?: number;
};

export type ParsedTab = {
  name: string;
  blocks: ParsedBlock[];
  unknownRates: { block: string; formula: string }[];
  /** Description from A1, or from C7 when A1 is blank or the link letter L. */
  sheetDescription?: string;
};

export type CatalogAssembly = {
  id: number;
  partNumber: string;
  name: string;
  members: { partNumber: string; manual?: boolean }[];
  blocks?: { name: string; locked?: boolean; manual?: boolean }[];
};

export type BlockPlanAssembly = {
  assemblyId: number;
  name: string;
  blocks: {
    name: string;
    mode: BlockMode;
    pct: number | null;
    /** Catalog part numbers that matched this block. */
    parts: string[];
    /** Sheet part numbers in this block that matched no catalog member. */
    unmatchedParts?: string[];
    /** Part cells that are only a dash. They are empty rows, not unmatched parts. */
    blankParts?: number;
  }[];
  unknownParts: string[];
  missingMembers: string[];
  /** Distinct catalog members assigned to a block. */
  matchedCount: number;
  /** Catalog members that no block claimed. */
  unmatchedCount: number;
  /** Manual sub-parts the sheet does not list. Apply leaves them on the assembly. */
  keptManual?: string[];
  /** Locked blocks whose mode and members stay as stored. */
  skippedLocked?: string[];
  /** Blocks added in the catalog. Apply does not overwrite them. */
  skippedManual?: string[];
  /** Sheet tab that matched this catalog assembly. */
  tab?: string;
  /** Description from the assembly tab. Apply writes it when the catalog description is L. */
  sheetDescription?: string;
};

export type BlockPlan = {
  assemblies: BlockPlanAssembly[];
  unmatchedTabs: string[];
  skippedTabs: string[];
  /** One-letter sheet names. They are not assemblies. */
  junkTabs: string[];
  /** Master and template tabs. They are not applied. */
  templateTabs?: string[];
  /** Total and unit roll-ups. The link column is not an assembly name. */
  rollupTabs?: string[];
  /**
   * Catalog descriptions that are one letter.
   * The heading for those rows is the sheet tab.
   */
  singleLetterNames?: number;
  /** Bump when the reader changes so a stored preview is not treated as current. */
  revision?: number;
  /** Type-L part rows. Apply fills a blank, L, or part-number description only. */
  partDescriptions?: SheetPartDescription[];
  unknownRates: { tab: string; block: string; formula: string }[];
};

/** Stored plans from an older reader are not shown and cannot be applied. */
export const ASSEMBLY_BLOCK_PARSER_REVISION = 4;

export type SheetPartDescription = { partNumber: string; description: string };

const COL = { A: 1, B: 2, C: 3, D: 4, H: 8, L: 12, M: 13, N: 14, O: 15, P: 16, U: 21 };

/**
 * Columns a standard block uses. A later block can sit further right, so the
 * reader keeps every column through BL. A price-list sheet is still skipped by size.
 */
export const ASSEMBLY_SHEET_COLUMNS = new Set([COL.A, COL.B, COL.C, COL.D, COL.H, COL.L, COL.M, COL.N, COL.O, COL.P, COL.U]);
const SHEET_COL_LIMIT = 64;

/** A list or cover sheet is not an assembly tab. XML over 3 MB is a price list, not a block sheet. */
const SKIP_SHEET = /^(partlist|specialpricing|special pricing|gvoss all templates|rates|cover)$/;
const SKIP_SHEET_BYTES = 3 * 1024 * 1024;

export function skipAssemblySheet(name: string, uncompSize: number): boolean {
  const folded = name.replace(/\u00a0/g, " ").trim().toLowerCase();
  if (SKIP_SHEET.test(folded)) return true;
  return uncompSize > SKIP_SHEET_BYTES;
}

export function normName(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, " ");
}

function textOf(value: SheetCell["value"]): string {
  if (value == null) return "";
  return String(value).trim();
}

function numberOf(value: SheetCell["value"]): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() && Number.isFinite(Number(value))) return Number(value);
  return null;
}

function bodyOf(formula: string): string {
  return formula.trim().replace(/^=/, "").replace(/\$/g, "").replace(/\s/g, "").toUpperCase();
}

type RateHit = { mode: BlockMode; pct: number | null } | { unknown: string };

function fromNumber(n: number): RateHit {
  if (n === 0) return { mode: "zero", pct: null };
  if (n > 0 && n <= 1) return { mode: "rate", pct: n };
  return { unknown: String(n) };
}

function mentionsM4(body: string): boolean {
  return /(?:^|[^A-Z0-9])M4(?:[^0-9]|$)/.test(body);
}

function fromFormula(formula: string, sheet: SheetGrid, depth: number): RateHit {
  const body = bodyOf(formula);
  if (mentionsM4(body) || body.includes("RATES!")) return m4Rate(sheet);
  if (body === "0" || body === "0.0" || body === "0.00") return { mode: "zero", pct: null };
  const n = Number(body);
  if (Number.isFinite(n) && body !== "") return fromNumber(n);
  if (depth > 4) return { unknown: formula };
  const ref = bareRef(formula.trim().replace(/^=/, ""), sheet.name);
  if (!ref) return { unknown: formula };
  return rateAt(sheet, ref.row, ref.col, depth + 1);
}

function rateAt(sheet: SheetGrid, row: number, col: number, depth: number): RateHit {
  const cell = sheet.cell(row, col);
  if (cell.formula) return fromFormula(cell.formula, sheet, depth);
  const n = numberOf(cell.value);
  if (n != null) return fromNumber(n);
  const text = textOf(cell.value);
  if (!text) return { unknown: "" };
  if (/^0(?:\.0+)?$/.test(text)) return { mode: "zero", pct: null };
  return { unknown: text };
}

function m4Rate(sheet: SheetGrid): RateHit {
  const cell = sheet.cell(4, COL.M);
  if (cell.formula) {
    const body = bodyOf(cell.formula);
    if (body.includes("RATES!")) return { mode: "shop", pct: null };
    if (body === "0" || body === "0.0" || body === "0.00") return { mode: "zero", pct: null };
    const n = Number(body);
    if (Number.isFinite(n) && body !== "") return fromNumber(n);
    return { unknown: cell.formula };
  }
  const n = numberOf(cell.value);
  if (n == null && textOf(cell.value) === "") return { unknown: "M4" };
  if (n == null) return { unknown: textOf(cell.value) };
  return fromNumber(n);
}

function headerLabel(value: string): string {
  return value
    .replace(/\u00a0/g, " ")
    .trim()
    .toLowerCase()
    .replace(/[.:]+$/g, "")
    .replace(/\s+/g, " ");
}

function isPartHeader(text: string): boolean {
  return text === "part number" || text === "part no" || text === "part #" || text === "p/n" || text === "catalog number" || text === "catalog no";
}

function isPriceHeader(text: string): boolean {
  return text === "price" || text.startsWith("price ") || text.endsWith(" price");
}

function isMiscHeader(text: string): boolean {
  return text.includes("misc") && (text.includes("mat") || text.includes("%"));
}

type BlockCols = {
  row: number;
  titleCol: number;
  partCol: number;
  suppliedCol: number;
  totalCol: number;
  rateCol: number;
  labelFrom: number;
  labelTo: number;
};

/** A header cluster. Part, price, and misc labels may sit to the right of column C. */
function headerClusters(sheet: SheetGrid): BlockCols[] {
  const found: BlockCols[] = [];
  const lastCol = SHEET_COL_LIMIT;
  for (let row = 1; row <= sheet.maxRow; row += 1) {
    for (let col = 1; col <= lastCol; col += 1) {
      const part = headerLabel(textOf(sheet.cell(row, col).value));
      if (!isPartHeader(part)) continue;
      let priceCol = 0;
      let miscCol = 0;
      const span = Math.min(lastCol, col + 24);
      for (let next = col + 1; next <= span; next += 1) {
        const label = headerLabel(textOf(sheet.cell(row, next).value));
        if (!priceCol && isPriceHeader(label)) priceCol = next;
        else if (priceCol && !miscCol && isMiscHeader(label)) miscCol = next;
      }
      if (!priceCol || !miscCol) continue;
      const shift = col - COL.C;
      found.push({
        row,
        titleCol: Math.max(1, COL.A + shift),
        partCol: col,
        suppliedCol: col + 1,
        totalCol: COL.L + shift,
        rateCol: miscCol + 1,
        labelFrom: Math.max(1, COL.A + shift),
        labelTo: Math.max(COL.L + shift, miscCol),
      });
      col = miscCol;
    }
  }
  return found;
}

function miscRow(sheet: SheetGrid, from: number, to: number, cols: Pick<BlockCols, "labelFrom" | "labelTo">): number | null {
  for (let row = from; row <= to; row += 1) {
    for (let col = cols.labelFrom; col <= cols.labelTo; col += 1) {
      const label = textOf(sheet.cell(row, col).value);
      if (/^misc\.?\s*mat/i.test(label)) return row;
    }
  }
  return null;
}

function spansOverlap(a: BlockCols, b: BlockCols): boolean {
  return a.titleCol <= b.rateCol && b.titleCol <= a.rateCol;
}

function suppliedCell(cell: SheetCell): boolean {
  const text = textOf(cell.value).toUpperCase();
  if (text === "X") return true;
  const n = numberOf(cell.value);
  return n != null && n !== 0;
}

function splitArgs(inner: string): string[] {
  const args: string[] = [];
  let start = 0;
  let depth = 0;
  let quote = false;
  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i];
    if (quote) {
      if (ch === '"') {
        if (inner[i + 1] === '"') i += 1;
        else quote = false;
      }
      continue;
    }
    if (ch === '"') quote = true;
    else if (ch === "(") depth += 1;
    else if (ch === ")") depth -= 1;
    else if (ch === "," && depth === 0) {
      args.push(inner.slice(start, i));
      start = i + 1;
    }
  }
  args.push(inner.slice(start));
  return args;
}

/** The call fills the whole text. Arguments keep their commas and quotes. */
function leadingCall(body: string, name: string): string[] | null {
  const trimmed = body.trim();
  const head = `${name}(`;
  if (trimmed.slice(0, head.length).toUpperCase() !== head) return null;
  const open = trimmed.indexOf("(");
  let depth = 0;
  let quote = false;
  let end = -1;
  for (let i = open; i < trimmed.length; i += 1) {
    const ch = trimmed[i];
    if (quote) {
      if (ch === '"') {
        if (trimmed[i + 1] === '"') i += 1;
        else quote = false;
      }
      continue;
    }
    if (ch === '"') quote = true;
    else if (ch === "(") depth += 1;
    else if (ch === ")") {
      depth -= 1;
      if (depth === 0) {
        end = i;
        break;
      }
    }
  }
  if (end < 0 || end !== trimmed.length - 1) return null;
  return splitArgs(trimmed.slice(open + 1, end));
}

function quotedText(arg: string): string | null {
  const match = /^"((?:[^"]|"")*)"$/.exec(arg.trim());
  if (!match) return null;
  return match[1]!.replace(/""/g, '"');
}

function bareRef(body: string, sheetName: string): { col: number; row: number } | null {
  let rest = body.trim();
  const qualified = /^(?:'([^']+)'|([A-Za-z0-9_ ]+))!/.exec(rest);
  if (qualified) {
    const name = qualified[1] ?? qualified[2] ?? "";
    if (normName(name) !== normName(sheetName)) return null;
    rest = rest.slice(qualified[0].length);
  }
  const match = /^\$?([A-Z]{1,3})\$?(\d+)$/i.exec(rest.replace(/\s/g, ""));
  if (!match) return null;
  const col = colIndex(match[1]!);
  const row = Number(match[2]);
  if (col < 1 || !Number.isInteger(row) || row < 1) return null;
  return { col, row };
}

/**
 * A part cell often stores a formula and no cached text. Follow a same-sheet
 * reference through TRIM, SUBSTITUTE, IFERROR, and IF. The visible number is
 * what the catalog match uses.
 */
function partNumberAt(sheet: SheetGrid, row: number, col: number, depth = 0): string {
  if (depth > 6 || row < 1 || col < 1) return "";
  const cell = sheet.cell(row, col);
  const direct = textOf(cell.value);
  if (direct && !direct.startsWith("#")) return direct;
  if (!cell.formula) return "";
  let body = cell.formula.trim().replace(/^=/, "").trim();
  for (let guard = 0; guard < 8; guard += 1) {
    const quoted = quotedText(body);
    if (quoted != null) return quoted;
    const trim = leadingCall(body, "TRIM");
    if (trim?.length === 1) {
      body = trim[0] ?? "";
      continue;
    }
    const sub = leadingCall(body, "SUBSTITUTE");
    if (sub && sub.length >= 1) {
      body = sub[0] ?? "";
      continue;
    }
    const wrapped = leadingCall(body, "IFERROR") ?? leadingCall(body, "IFNA");
    if (wrapped && wrapped.length >= 1) {
      body = wrapped[0] ?? "";
      continue;
    }
    const branch = leadingCall(body, "IF");
    if (branch && branch.length >= 2) {
      const ref = [...branch].reverse().find((arg) => bareRef(arg, sheet.name));
      body = ref ?? branch[1] ?? "";
      continue;
    }
    break;
  }
  const quoted = quotedText(body);
  if (quoted != null) return quoted;
  const ref = bareRef(body, sheet.name);
  if (!ref || (ref.row === row && ref.col === col)) return "";
  return partNumberAt(sheet, ref.row, ref.col, depth + 1);
}

/**
 * Labor and ratio rows that sit in a part column.
 * "Eng", "Debug", "Eng/Shop ratio", and "Field/Eng ratio" are rates, not parts.
 * A part number with a digit, such as ENG-9, stays.
 */
export function isLaborRateLabel(value: string): boolean {
  const text = value.replace(/\u00a0/g, " ").trim().toLowerCase().replace(/\s+/g, " ");
  if (!text || /\d/.test(text)) return false;
  if (text.includes("ratio")) return true;
  const flat = text.replace(/[^a-z/]/g, "");
  if (/^(eng|engineering|debug|shop|field|sudb|su\/db)$/.test(flat)) return true;
  if (/^(eng|engineering|debug|shop|field)(\/(eng|engineering|debug|shop|field|su))+$/.test(flat)) return true;
  if (/hours$/.test(text) && /^(eng|engineering|debug|shop|field|su)\b/.test(text)) return true;
  if (text === "adjust hours" || text.startsWith("adjust hours ")) return true;
  return false;
}

function singleLetter(value: string): boolean {
  return /^[a-z]$/i.test(value.trim());
}

/** A section title. A grand total, an insert marker, or a one-letter line id is not one. */
function isBlockHeading(title: string): boolean {
  if (!title || singleLetter(title) || isLaborRateLabel(title)) return false;
  const folded = headerLabel(title);
  if (!folded || folded.startsWith("total") || folded.includes("grand total") || folded.includes("insert new rows")) return false;
  if (isPartHeader(folded)) return false;
  return Boolean(blockTypeMode(title));
}

function looksLikePartNumber(value: string): boolean {
  const text = value.trim();
  if (!text || isPartHeader(headerLabel(text)) || isLaborRateLabel(text)) return false;
  if (text === "-" || text === "—" || text === "–") return false;
  if (/^misc\.?\s*mat/i.test(text) || text.toUpperCase().startsWith("TOTAL")) return false;
  if (blockTypeMode(text)) return false;
  return /\d/.test(text);
}

function titleColumns(titleCol: number): number[] {
  const cols = [titleCol, COL.A, COL.B];
  const seen = new Set<number>();
  const out: number[] = [];
  for (const col of cols) {
    if (col < 1 || seen.has(col)) continue;
    seen.add(col);
    out.push(col);
  }
  return out;
}

function blockTitle(sheet: SheetGrid, headerRow: number, titleCol: number): string {
  const cols = titleColumns(titleCol);
  for (const col of cols) {
    const onHeader = textOf(sheet.cell(headerRow, col).value);
    if (onHeader && blockTypeMode(onHeader) && !isPartHeader(headerLabel(onHeader)) && !isLaborRateLabel(onHeader)) return onHeader;
  }
  let fallback = "";
  for (let row = headerRow - 1; row >= Math.max(1, headerRow - 8); row -= 1) {
    for (const col of cols) {
      const name = textOf(sheet.cell(row, col).value);
      if (!name || isPartHeader(headerLabel(name)) || isLaborRateLabel(name) || singleLetter(name)) continue;
      if (isBlockHeading(name)) return name;
      if (!fallback && !headerLabel(name).includes("grand total") && !headerLabel(name).includes("insert new rows")) fallback = name;
    }
  }
  return fallback;
}

function sectionTitle(sheet: SheetGrid, row: number, titleCol: number): string {
  for (const col of titleColumns(titleCol)) {
    const title = textOf(sheet.cell(row, col).value);
    if (!isBlockHeading(title)) continue;
    return title;
  }
  return "";
}

/** Quoted texts a SUBSTITUTE removes, innermost first. Slashes stay in a plain part key. */
function substituteChars(formula: string | null): string[] {
  if (!formula) return [];
  const chars: string[] = [];
  const upper = formula.toUpperCase();
  let from = 0;
  while (from < formula.length) {
    const at = upper.indexOf("SUBSTITUTE(", from);
    if (at < 0) break;
    const open = formula.indexOf("(", at);
    let depth = 0;
    let quote = false;
    let end = -1;
    for (let i = open; i < formula.length; i += 1) {
      const ch = formula[i];
      if (quote) {
        if (ch === '"') {
          if (formula[i + 1] === '"') i += 1;
          else quote = false;
        }
        continue;
      }
      if (ch === '"') quote = true;
      else if (ch === "(") depth += 1;
      else if (ch === ")") {
        depth -= 1;
        if (depth === 0) {
          end = i;
          break;
        }
      }
    }
    if (end < 0) break;
    const args = splitArgs(formula.slice(open + 1, end));
    const old = quotedText(args[1] ?? "");
    if (old) chars.push(old);
    from = end + 1;
  }
  chars.reverse();
  return chars;
}

function partAt(sheet: SheetGrid, row: number, partCol: number): { partNumber: string; normalized: string } {
  let partNumber = partNumberAt(sheet, row, partCol);
  const cleanupCol = partCol + (COL.U - COL.C);
  if (!partNumber) {
    const cached = textOf(sheet.cell(row, cleanupCol).value);
    if (cached && !cached.startsWith("#")) partNumber = cached;
  }
  const cleaned = partCol === COL.C ? parseCleanup(sheet.cell(row, cleanupCol).formula, row) : null;
  const chars = cleaned?.chars.length ? cleaned.chars : substituteChars(sheet.cell(row, cleanupCol).formula);
  const normalized = chars.length ? normalizePart(partNumber, chars) : partNumber;
  return { partNumber, normalized };
}

/** The labor tail sits after TOTAL or the insert marker. Those rows are not parts. */
function rowEndsBlock(sheet: SheetGrid, row: number, totalCol: number): boolean {
  const marks = [totalCol, COL.A, COL.L].map((col) => textOf(sheet.cell(row, col).value).toUpperCase());
  return marks.some((mark) => mark.startsWith("TOTAL") || mark.includes("INSERT NEW ROWS"));
}

function collectParts(
  sheet: SheetGrid,
  from: number,
  to: number,
  labelRow: number | null,
  cols: Pick<BlockCols, "partCol" | "suppliedCol" | "totalCol">,
): { parts: ParsedBlock["parts"]; blankParts: number } {
  const parts: ParsedBlock["parts"] = [];
  const seen = new Set<string>();
  let blankParts = 0;
  for (let partRow = from; partRow < to; partRow += 1) {
    if (rowEndsBlock(sheet, partRow, cols.totalCol)) break;
    if (partRow === labelRow) continue;
    const read = partAt(sheet, partRow, cols.partCol);
    const partNumber = read.partNumber;
    if (!partNumber || isPartHeader(headerLabel(partNumber))) continue;
    if (placeholderPart(partNumber)) {
      blankParts += 1;
      continue;
    }
    if (isLaborRateLabel(partNumber) || singleLetter(partNumber)) continue;
    if (/^misc\.?\s*mat/i.test(partNumber) || partNumber.toUpperCase().startsWith("TOTAL")) continue;
    if (/grand total/i.test(partNumber) || /insert new rows/i.test(partNumber)) continue;
    const key = partMatchKey(read.normalized || partNumber);
    if (key && seen.has(key)) continue;
    if (key) seen.add(key);
    parts.push({
      partNumber,
      normalized: read.normalized === partNumber ? undefined : read.normalized,
      supplied: suppliedCell(sheet.cell(partRow, cols.suppliedCol)),
    });
  }
  return { parts, blankParts };
}

function headerFollows(clusters: readonly BlockCols[], row: number, cols: BlockCols): boolean {
  return clusters.some((cluster) => cluster.row > row && cluster.row <= row + 3 && spansOverlap(cluster, cols));
}

/** The part-number header in this section. Prices and the labor tail are not part columns. */
function pickPartCol(sheet: SheetGrid, from: number, to: number, fallback: number): number {
  const scanTo = Math.min(to, from + 12);
  for (let row = from; row < scanTo; row += 1) {
    for (let col = 1; col <= SHEET_COL_LIMIT; col += 1) {
      if (isPartHeader(headerLabel(textOf(sheet.cell(row, col).value)))) return col;
    }
  }
  return fallback;
}

function localRateCol(sheet: SheetGrid, from: number, to: number, partCol: number, fallback: number): number {
  const scanTo = Math.min(to, from + 8);
  for (let row = from; row < scanTo; row += 1) {
    let price = 0;
    const last = Math.min(SHEET_COL_LIMIT, partCol + 24);
    for (let col = partCol + 1; col <= last; col += 1) {
      const label = headerLabel(textOf(sheet.cell(row, col).value));
      if (!price && isPriceHeader(label)) price = col;
      else if (price && isMiscHeader(label)) return col + 1;
    }
  }
  return fallback;
}

function readBlock(sheet: SheetGrid, start: number, end: number, cols: BlockCols, name: string): ParsedBlock | null {
  if (!name) return null;
  const partCol = pickPartCol(sheet, start, end, cols.partCol);
  const used: BlockCols =
    partCol === cols.partCol
      ? cols
      : { ...cols, partCol, suppliedCol: cols.suppliedCol + (partCol - cols.partCol) };
  const rateCol = localRateCol(sheet, start, end, used.partCol, used.rateCol);
  const labelRow = miscRow(sheet, start + 1, end - 1, used);
  const rateRow = labelRow ?? start;
  const rateCell = sheet.cell(rateRow, rateCol);
  const read = rateAt(sheet, rateRow, rateCol, 0);
  const hit: RateHit = "unknown" in read ? { mode: blockTypeMode(name) ?? "shop", pct: null } : read;
  const collected = collectParts(sheet, start + 1, end, labelRow, used);
  return { name, mode: hit.mode, pct: hit.pct, formula: rateCell.formula, parts: collected.parts, blankParts: collected.blankParts };
}

export function parseAssemblySheet(sheet: SheetGrid): ParsedTab | null {
  const clusters = headerClusters(sheet);
  const blocks: ParsedBlock[] = [];
  const unknownRates: { block: string; formula: string }[] = [];
  for (let index = 0; index < clusters.length; index += 1) {
    const cols = clusters[index]!;
    let end = sheet.maxRow + 1;
    for (let later = index + 1; later < clusters.length; later += 1) {
      const next = clusters[later]!;
      if (next.row > cols.row && spansOverlap(next, cols)) {
        end = next.row;
        break;
      }
    }
    const cuts = [cols.row];
    for (let row = cols.row + 1; row < end; row += 1) {
      const title = sectionTitle(sheet, row, cols.titleCol);
      if (!title) continue;
      const partText = textOf(sheet.cell(row, cols.partCol).value);
      if (partText && partText !== title && looksLikePartNumber(partText)) continue;
      if (headerFollows(clusters, row, cols)) continue;
      cuts.push(row);
    }
    cuts.push(end);
    for (let cut = 0; cut < cuts.length - 1; cut += 1) {
      const start = cuts[cut]!;
      const stop = cuts[cut + 1]!;
      const named = start === cols.row ? blockTitle(sheet, start, cols.titleCol) : sectionTitle(sheet, start, cols.titleCol);
      const name = named || (start === cols.row ? "" : textOf(sheet.cell(start, cols.titleCol).value));
      if (!name || singleLetter(name) || !isBlockHeading(name) && start !== cols.row) {
        if (!name) unknownRates.push({ block: "(unnamed)", formula: "Block name is blank" });
        continue;
      }
      const block = readBlock(sheet, start, stop, cols, name);
      if (block) blocks.push(block);
    }
  }
  if (!blocks.length && !unknownRates.length) return null;
  return { name: sheet.name, blocks, unknownRates, sheetDescription: descriptionFromTab(sheet) };
}

export function gridFromFast(sheet: FastSheet): SheetGrid {
  return {
    name: sheet.name,
    maxRow: sheet.maxRow,
    cell(row: number, col: number): SheetCell {
      const work: WorkCell | undefined = sheet.cells.get(row * SHEET_INDEX + col);
      const value = work?.v === undefined ? null : work.v instanceof Date ? null : work.v;
      return { formula: work?.f ? String(work.f) : null, value };
    },
  };
}

export function templateSheetName(name: string): boolean {
  const folded = name.replace(/\u00a0/g, " ").trim().toLowerCase().replace(/\s+/g, " ");
  return folded === "build master" || folded === "master" || /\btemplate\b/.test(folded);
}

/** A total roll-up, not an assembly tab. "Total Pump" stays an assembly. */
export function rollupSheetName(name: string): boolean {
  const folded = name
    .replace(/\u00a0/g, " ")
    .replace(/[_-]+/g, " ")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ");
  if (!folded) return false;
  if (folded === "total" || folded.includes("subtotal") || folded.includes("sub total")) return true;
  return folded.startsWith("total ") && /\b(sub|unit|summary|rollup|roll up)\b/.test(folded);
}

/** Type-L rows. The description sits two columns left of the part, or two columns right on a summary row. */
export function readLPartDescriptions(sheet: SheetGrid): SheetPartDescription[] {
  const out: SheetPartDescription[] = [];
  const seen = new Set<string>();
  const lastRow = Math.min(sheet.maxRow, 8000);
  for (let row = 1; row <= lastRow; row += 1) {
    for (let col = 1; col <= 12; col += 1) {
      const description = lTypeDescription(
        textOf(sheet.cell(row, col).value),
        textOf(sheet.cell(row, col + 1).value),
        col >= 3 ? textOf(sheet.cell(row, col - 2).value) : "",
        textOf(sheet.cell(row, col + 2).value),
        col >= 2 ? textOf(sheet.cell(row, col - 1).value) : "",
      );
      if (!description) continue;
      const partNumber = textOf(sheet.cell(row, col).value).trim();
      const key = partMatchKey(partNumber);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      out.push({ partNumber, description });
    }
  }
  return out;
}

function isRollupGrid(sheet: SheetGrid): boolean {
  const last = Math.min(sheet.maxRow, 40);
  for (let row = 1; row <= last; row += 1) {
    const sheetHeader = headerLabel(textOf(sheet.cell(row, COL.C).value));
    const linkHeader = headerLabel(textOf(sheet.cell(row, COL.D).value));
    if (sheetHeader === "sheet" && (linkHeader === "link" || linkHeader === "links")) return true;
  }
  return false;
}

export async function parseAssemblyWorkbook(
  bytes: Uint8Array,
  onSheet?: (done: number, total: number) => void | Promise<void>,
): Promise<{ tabs: ParsedTab[]; skipped: string[]; rollupTabs: string[]; templateTabs: string[]; partDescriptions: SheetPartDescription[] }> {
  const tabs: ParsedTab[] = [];
  const skipped: string[] = [];
  const rollupTabs: string[] = [];
  const templateTabs: string[] = [];
  const partDescriptions: SheetPartDescription[] = [];
  const seenDesc = new Set<string>();
  const takeDescriptions = (rows: SheetPartDescription[]) => {
    for (const row of rows) {
      const key = partMatchKey(row.partNumber);
      if (!key || seenDesc.has(key)) continue;
      seenDesc.add(key);
      partDescriptions.push(row);
    }
  };
  const read = await readXlsxVisit(
    bytes,
    (sheet) => {
      const grid = gridFromFast(sheet);
      takeDescriptions(readLPartDescriptions(grid));
      if (templateSheetName(sheet.name)) {
        templateTabs.push(sheet.name);
        return;
      }
      if (rollupSheetName(sheet.name) || isRollupGrid(grid)) {
        rollupTabs.push(sheet.name);
        return;
      }
      const parsed = parseAssemblySheet(grid);
      if (!parsed) skipped.push(sheet.name);
      else tabs.push(parsed);
    },
    {
      keepCol: (col) => col >= 1 && col <= SHEET_COL_LIMIT,
      skip: skipAssemblySheet,
      onSheet,
    },
  );
  if (!read) throw new Error("Could not read that workbook.");
  return { tabs, skipped, rollupTabs, templateTabs, partDescriptions };
}

function memberIndex(members: readonly { partNumber: string }[]): Map<string, string> {
  const keys = new Map<string, string>();
  for (const member of members) {
    const key = partMatchKey(member.partNumber);
    if (key && !keys.has(key)) keys.set(key, member.partNumber);
  }
  return keys;
}

function matchMember(keys: Map<string, string>, partNumber: string, normalized?: string): string | null {
  const direct = keys.get(partMatchKey(partNumber));
  if (direct) return direct;
  if (!normalized || normalized === partNumber) return null;
  return keys.get(partMatchKey(normalized)) ?? null;
}

function placeholderPart(part: string): boolean {
  const text = part.trim();
  return text === "-" || text === "—" || text === "–";
}

function junkTab(name: string): boolean {
  return /^[a-z]$/i.test(name.trim());
}

function catalogIndex(catalog: readonly CatalogAssembly[]): Map<string, CatalogAssembly[]> {
  const byKey = new Map<string, CatalogAssembly[]>();
  for (const row of catalog) {
    const keys = new Set<string>();
    const partKey = normName(row.partNumber);
    const nameKey = normName(row.name);
    if (partKey && !singleLetter(partKey)) keys.add(partKey);
    if (nameKey && !singleLetter(nameKey)) keys.add(nameKey);
    for (const key of keys) {
      const list = byKey.get(key) ?? [];
      list.push(row);
      byKey.set(key, list);
    }
  }
  return byKey;
}

function descriptionFromTab(sheet: SheetGrid): string {
  return (
    usableAssemblyDescription(textOf(sheet.cell(1, COL.A).value)) ||
    usableAssemblyDescription(textOf(sheet.cell(7, COL.C).value))
  );
}

function sheetLabel(tabName: string, catalogName: string, sheetDescription: string): { name: string; letter: boolean } {
  const tab = tabName.trim();
  const catalog = catalogName.trim();
  if (singleLetter(catalog)) {
    if (sheetDescription) return { name: sheetDescription, letter: true };
    if (tab && !singleLetter(tab)) return { name: tab, letter: true };
  }
  return { name: catalog || tab, letter: false };
}

export function planAssemblyBlocks(
  tabs: readonly ParsedTab[],
  skipped: readonly string[],
  catalog: readonly CatalogAssembly[],
  extras?: { rollupTabs?: readonly string[]; templateTabs?: readonly string[]; partDescriptions?: readonly SheetPartDescription[] },
): BlockPlan {
  const unmatchedTabs: string[] = [];
  const junkTabs: string[] = [];
  const templateTabs = [...(extras?.templateTabs ?? [])];
  const rollupTabs = [...(extras?.rollupTabs ?? [])];
  const unknownRates: BlockPlan["unknownRates"] = [];
  const assemblies: BlockPlanAssembly[] = [];
  const seenAssembly = new Set<number>();
  let singleLetterNames = 0;
  const byKey = catalogIndex(catalog);
  for (const tab of tabs) {
    if (junkTab(tab.name)) {
      junkTabs.push(tab.name);
      continue;
    }
    if (templateSheetName(tab.name)) {
      templateTabs.push(tab.name);
      continue;
    }
    if (rollupSheetName(tab.name)) {
      rollupTabs.push(tab.name);
      continue;
    }
    for (const row of tab.unknownRates) unknownRates.push({ tab: tab.name, block: row.block, formula: row.formula });
    const key = normName(tab.name);
    const hits = byKey.get(key) ?? [];
    if (hits.length !== 1) {
      unmatchedTabs.push(tab.name);
      continue;
    }
    const assembly = hits[0]!;
    if (seenAssembly.has(assembly.id)) {
      unmatchedTabs.push(tab.name);
      continue;
    }
    seenAssembly.add(assembly.id);
    const memberKeys = memberIndex(assembly.members);
    const seen = new Set<string>();
    const blocks: BlockPlanAssembly["blocks"] = [];
    const unknownParts: string[] = [];
    for (const block of tab.blocks) {
      if (!block.mode || !BLOCK_MODES.includes(block.mode)) continue;
      const parts: string[] = [];
      const unmatchedParts: string[] = [];
      for (const part of block.parts) {
        const match = matchMember(memberKeys, part.partNumber, part.normalized);
        if (!match) {
          if (!placeholderPart(part.partNumber)) {
            unknownParts.push(part.partNumber);
            unmatchedParts.push(part.partNumber);
          }
          continue;
        }
        const matchedKey = partMatchKey(match);
        if (seen.has(matchedKey) && parts.includes(match)) continue;
        parts.push(match);
        seen.add(matchedKey);
      }
      blocks.push({
        name: block.name,
        mode: block.mode,
        pct: block.pct,
        parts,
        unmatchedParts,
        blankParts: block.blankParts ?? 0,
      });
    }
    const missingMembers = assembly.members
      .filter((member) => member.manual !== true)
      .map((member) => member.partNumber)
      .filter((part) => !seen.has(partMatchKey(part)));
    const keptManual = assembly.members
      .filter((member) => member.manual === true && !seen.has(partMatchKey(member.partNumber)))
      .map((member) => member.partNumber);
    const catalogBlocks = assembly.blocks ?? [];
    const skippedLocked = catalogBlocks.filter((block) => block.locked === true).map((block) => block.name);
    const skippedManual = catalogBlocks
      .filter((block) => block.manual === true && block.locked !== true)
      .map((block) => block.name);
    const sheetDescription = usableAssemblyDescription(tab.sheetDescription ?? "");
    const label = sheetLabel(tab.name, assembly.name, sheetDescription);
    if (label.letter) singleLetterNames += 1;
    assemblies.push({
      assemblyId: assembly.id,
      name: label.name,
      tab: tab.name.trim(),
      sheetDescription: sheetDescription || undefined,
      blocks,
      unknownParts,
      missingMembers,
      matchedCount: seen.size,
      unmatchedCount: missingMembers.length + keptManual.length,
      keptManual,
      skippedLocked,
      skippedManual,
    });
  }
  return {
    assemblies,
    unmatchedTabs,
    skippedTabs: [...skipped],
    junkTabs,
    templateTabs,
    rollupTabs,
    singleLetterNames,
    revision: ASSEMBLY_BLOCK_PARSER_REVISION,
    partDescriptions: [...(extras?.partDescriptions ?? [])],
    unknownRates,
  };
}

/** Older previews stored no counts. Empty part lists count as nothing matched. */
export function withAssemblySummary(plan: BlockPlan): BlockPlan {
  return {
    ...plan,
    assemblies: (plan.assemblies ?? []).map((row) => {
      const matchedCount = Number.isInteger(row.matchedCount)
        ? row.matchedCount
        : row.blocks.reduce((sum, block) => sum + block.parts.length, 0);
      const unmatchedCount = Number.isInteger(row.unmatchedCount) ? row.unmatchedCount : (row.missingMembers ?? []).length;
      return {
        ...row,
        unknownParts: row.unknownParts ?? [],
        missingMembers: row.missingMembers ?? [],
        blocks: (row.blocks ?? []).map((block) => ({
          ...block,
          unmatchedParts: block.unmatchedParts ?? [],
          blankParts: block.blankParts ?? 0,
        })),
        matchedCount,
        unmatchedCount,
        keptManual: row.keptManual ?? [],
        skippedLocked: row.skippedLocked ?? [],
        skippedManual: row.skippedManual ?? [],
      };
    }),
    unmatchedTabs: plan.unmatchedTabs ?? [],
    skippedTabs: plan.skippedTabs ?? [],
    junkTabs: plan.junkTabs ?? [],
    templateTabs: plan.templateTabs ?? [],
    rollupTabs: plan.rollupTabs ?? [],
    singleLetterNames: plan.singleLetterNames ?? 0,
    revision: plan.revision,
    partDescriptions: plan.partDescriptions ?? [],
    unknownRates: plan.unknownRates ?? [],
  };
}

export type BlockTypeMatch = { typeName: string; matched: number; unmatched: number; blank: number };

/** Match counts by block type. Name variants such as Mimic Panel and Mimic Bus add into Mimic. */
export function blockTypeMatchSummary(plan: BlockPlan): BlockTypeMatch[] {
  const totals = new Map<string, BlockTypeMatch>();
  for (const assembly of plan.assemblies ?? []) {
    for (const block of assembly.blocks ?? []) {
      const typeName = blockTypeName(block.name) ?? block.name.trim();
      if (!typeName) continue;
      const row = totals.get(typeName) ?? { typeName, matched: 0, unmatched: 0, blank: 0 };
      row.matched += block.parts?.length ?? 0;
      row.unmatched += block.unmatchedParts?.length ?? 0;
      row.blank += block.blankParts ?? 0;
      totals.set(typeName, row);
    }
  }
  const order = new Map(BLOCK_TYPE_SEED.map((row, index) => [row.name, index]));
  return [...totals.values()].sort((a, b) => {
    const ia = order.get(a.typeName);
    const ib = order.get(b.typeName);
    if (ia != null && ib != null) return ia - ib;
    if (ia != null) return -1;
    if (ib != null) return 1;
    return a.typeName.localeCompare(b.typeName);
  });
}

/** A dash-only section is empty on the sheet. It is not a failed match. */
export function blockTypeCountText(row: BlockTypeMatch): string {
  if (row.matched === 0 && row.unmatched === 0 && row.blank > 0) {
    return `${row.typeName}: no parts on the sheet (all rows are -)`;
  }
  const blank = row.blank > 0 ? `, ${row.blank} blank` : "";
  return `${row.typeName}: ${row.matched} matched, ${row.unmatched} unmatched${blank}`;
}

export type EmptyAssemblyGroups = { dashes: string[]; noMembers: string[]; noMatch: string[] };

/** Why an assembly matched nothing. Dashes are empty rows. A template is not in this list. */
export function emptyAssemblyGroups(plan: BlockPlan): EmptyAssemblyGroups {
  const dashes: string[] = [];
  const noMembers: string[] = [];
  const noMatch: string[] = [];
  for (const row of plan.assemblies ?? []) {
    if ((row.matchedCount ?? 0) > 0) continue;
    const real = (row.blocks ?? []).reduce((sum, block) => sum + block.parts.length + (block.unmatchedParts?.length ?? 0), 0);
    const blank = (row.blocks ?? []).reduce((sum, block) => sum + (block.blankParts ?? 0), 0);
    const members = (row.missingMembers?.length ?? 0) + (row.keptManual?.length ?? 0);
    if (real === 0 && blank > 0) dashes.push(row.name);
    else if (members === 0) noMembers.push(row.name);
    else noMatch.push(row.name);
  }
  return { dashes, noMembers, noMatch };
}

export function nameList(names: readonly string[], cap = 8): string {
  if (names.length <= cap) return names.join(", ");
  return `${names.slice(0, cap).join(", ")}, and ${names.length - cap} more`;
}
