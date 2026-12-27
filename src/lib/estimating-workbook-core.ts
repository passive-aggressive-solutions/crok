/**
 * Estimating workbook rules. No database, no filesystem, no network.
 * Tab identity is chosen by the mapping. These functions only suggest a role
 * from the sheet's shape, then resolve parts the way the workbook does.
 *
 * Cached formula results are not used, except a numeric subtotal cached on a
 * SUM row (reconciliation only), a numeric list price or hour, and a text
 * summary. A cached number is not a summary, so a row-1 hour stays an hour.
 */
import { stripWrappingQuotes } from "./imported-quotes.ts";
import { STANDARD_HOUR_TYPES, hoursFromCell, type TemplateHours } from "./hour-types-core.ts";
import { chooseIndexedMatch, partMatchIndex, partMatchKey, type PartCandidate } from "./part-match.ts";

export const ESTIMATING_MAX_BYTES = 200 * 1024 * 1024;
export const ESTIMATING_MAX_SHEETS = 2000;
export const ESTIMATING_MAX_ROWS = 120_000;
export const ESTIMATING_CHUNK_ROWS = 400;
/** Rows sent to the browser for one preview tab. */
export const ESTIMATING_PREVIEW_PAGE = 100;
/** A preview response larger than this is refused. The browser never receives it. */
export const PREVIEW_BYTE_CAP = 1_000_000;
/**
 * Sparse sheet index. Column is `key % SHEET_INDEX`, row is `floor(key / SHEET_INDEX)`.
 * Excel's last column is 16384, so a column never collides with the next row.
 */
export const SHEET_INDEX = 20000;

export const FIRST_LINE_ROW = 53;
/** Assembly unit price. Column I, row 6. The label sits in H6. Rows under it are add-ons and are not part of the price. */
export const RAW_MATERIAL_ROW = 6;
export const RAW_MATERIAL_COL = "I";
export const FIRST_BLOCK_END = 177;
export const EXTRA_BLOCK_ORIGIN = 195;
/** How far past row 195 to keep looking for the next SUM row. Saved on the mapping. */
export const DEFAULT_LINE_BLOCK_LIMIT = 500;
export const MAX_LINE_BLOCK_LIMIT = 2000;

export const MONEY_TOLERANCE = 0.05;
export const HOURS_TOLERANCE = 0.01;
export const RELATIVE_TOLERANCE = 0.001;

export const RATE_FIRST_ROW = 2;
export const RATE_LAST_ROW = 21;

export type RateKind = "rate" | "percent" | "multiplier";
export type SheetRole =
  | "preferred"
  | "fallback"
  | "catalog"
  | "summary"
  | "rates"
  | "customer"
  | "assembly"
  | "unrecognized"
  | "ignored";
export type UnresolvedDecision = "skip" | "create";
/**
 * Baseline price lists. Match is the sheet name with trailing spaces removed.
 * The rest of the name is exact, including case.
 */
export const NAMED_CATALOGS = ["PARTLIST", "SpecialPricing", "GVOSS All Templates"] as const;
export type NamedCatalogName = (typeof NAMED_CATALOGS)[number];
export type ListName = "preferred" | "fallback" | NamedCatalogName;
export type PartAction = "insert" | "update" | "unchanged" | "duplicate" | "superseded";

export type CatalogSlot = {
  name: NamedCatalogName;
  sheet: number | null;
};

export type CellValue = string | number | boolean | Date | null;

export type WorkCell = {
  v?: CellValue;
  f?: string | null;
  z?: string | null;
  /** Excel cell type. "e" is a cached error such as #VALUE!. */
  t?: string | null;
};

export type WorkSheet = {
  name: string;
  maxRow: number;
  maxCol: number;
  hasTable: boolean;
  hiddenRows?: ReadonlySet<number>;
  cell(row: number, col: number): WorkCell;
  /**
   * Formula columns on this row, ascending. When present, a SUM scan uses it
   * and does not walk empty columns out to maxCol.
   */
  formulaCols?(row: number): readonly number[];
};

const NO_FORMULA_COLS: readonly number[] = [];

/** Column index for formula cells. Lookups stay in ascending column order. */
export function formulaColumnIndex(): { note(row: number, col: number): void; cols(row: number): readonly number[] } {
  const map = new Map<number, number[]>();
  return {
    note(row: number, col: number) {
      const list = map.get(row);
      if (!list) {
        map.set(row, [col]);
        return;
      }
      let i = 0;
      while (i < list.length && list[i]! < col) i += 1;
      if (list[i] === col) return;
      list.splice(i, 0, col);
    },
    cols(row: number) {
      return map.get(row) ?? NO_FORMULA_COLS;
    },
  };
}

export type WorkBook = { sheets: WorkSheet[] };

export type ListColumns = {
  manufacturer: string;
  partNumber: string;
  description: string;
  priceDate: string;
  supplier: string;
  price: string;
  hours: string;
};

export const PREFERRED_COLUMNS: ListColumns = {
  manufacturer: "B",
  partNumber: "C",
  description: "D",
  priceDate: "F",
  supplier: "G",
  price: "H",
  hours: "I",
};

export type AssemblyPartConflict = "promote" | "stop";

/**
 * Promote imports the assembly. Stop refuses the import.
 * Anything else, including a saved "skip", is promote.
 */
export function assemblyConflictOf(value: unknown): AssemblyPartConflict {
  return value === "stop" ? "stop" : "promote";
}

export type EstimatingMapping = {
  preferredSheet: number | null;
  fallbackSheet: number | null;
  summarySheet: number | null;
  ratesSheet: number | null;
  customerSheet: number | null;
  customerId: string | null;
  priceDate: string | null;
  fallbackColumns: ListColumns;
  customerPartColumn: string;
  customerHeaderRow: number;
  rateKinds: Record<string, RateKind>;
  unresolved: Record<string, UnresolvedDecision>;
  /** Last row examined for part-line blocks after row 194. */
  lineBlockLimit: number;
  /**
   * An assembly code that matches a material part number.
   * Promote turns that part into an assembly and keeps its member lines.
   * Catalog price lists stay as they are. Stop refuses the import.
   * A saved "skip" is promote: skip used to drop the BOM.
   */
  assemblyPartConflict: AssemblyPartConflict;
  /** One slot per named catalog, in NAMED_CATALOGS order. */
  catalogs: CatalogSlot[];
  sheetNames: {
    preferred?: string;
    fallback?: string;
    summary?: string;
    rates?: string;
    customer?: string;
    catalogs?: Partial<Record<NamedCatalogName, string>>;
  };
};

export type ExistingPart = {
  id: number;
  partNumber: string;
  description: string;
  unitCost: number;
  laborHours: number;
  manufacturer: string;
  vendor: string;
  isAssembly: boolean;
};

export type CatalogRow = {
  key: string;
  partNumber: string;
  description: string;
  manufacturer: string;
  vendor: string;
  price: number | null;
  hours: number | null;
  priceDate: string | null;
  action: PartAction;
  list: ListName;
  hidden: boolean;
};

export type MemberLine = {
  key: string;
  partNumber: string;
  qty: number;
  customerSupplied: boolean;
  forceFallback: boolean;
  specialPricing: boolean;
  block: string;
  source: "preferred" | "fallback" | "manual" | NamedCatalogName;
  price: number;
  hours: number;
  description: string;
  manufacturer: string;
  vendor: string;
  partId: number | null;
  /** Description from a type-L sheet row. Absent when the row is not type L. */
  sheetDescription?: string;
};

export type AssemblyBuild = {
  sheetIndex: number;
  code: string;
  description: string;
  members: MemberLine[];
  listedZero: number;
  unresolved: number;
  empty: boolean;
  material: number;
  hours: number;
  bookMaterial: number | null;
  bookHours: number | null;
  materialDiff: number | null;
  hoursDiff: number | null;
  materialOk: boolean | null;
  hoursOk: boolean | null;
  /**
   * Price stored on the assembly. Cached I6 only. An error or a missing cache
   * leaves this null and commitSkip set. Add-on rows under I6 are not included.
   */
  unitPrice: number | null;
  /** Cached I6 or I16–I18 is an error or missing. Commit does not write this tab. */
  commitSkip: boolean;
  /** I16 Engineering, I17 Shop, I18 Field (Field is SU/DB). Row 1 DA–DH is a review check. */
  templateHours: TemplateHours[];
};

export type UnresolvedItem = {
  key: string;
  partNumber: string;
  sheets: number;
  manualPart: string;
  manualDescription: string;
  decision: UnresolvedDecision;
};

export type RateRow = {
  row: number;
  label: string;
  value: number;
  suggested: RateKind;
  kind: RateKind;
};

export type CustomerPriceRow = {
  key: string;
  partNumber: string;
  raw: number;
  misc: number;
  markup: number;
};

export type SheetCount = {
  index: number;
  name: string;
  role: SheetRole;
  /** Set when this sheet is one of the named price-list catalogs. */
  catalog?: NamedCatalogName;
  rows: number;
  cols: number;
  hasTable: boolean;
  hiddenRows: number;
};

export type NamedCatalog = {
  name: NamedCatalogName;
  sheet: number | null;
  rows: CatalogRow[];
};

export type EstimateIssue = { type: string; count: number };

export type EstimateModel = {
  mapping: EstimatingMapping;
  substitutes: string[];
  sheets: SheetCount[];
  preferred: CatalogRow[];
  fallback: CatalogRow[];
  /** Named catalogs. Each list keeps its own price. Nothing here is superseded by another list. */
  catalogs: NamedCatalog[];
  assemblies: AssemblyBuild[];
  unrecognized: number[];
  rates: RateRow[];
  customerPrices: CustomerPriceRow[];
  unresolved: UnresolvedItem[];
  duplicates: { list: ListName; key: string; count: number }[];
  missingPrices: { list: ListName; key: string; partNumber: string }[];
  /** Same normalized part number on more than one priced row. Nothing is created for these. */
  ambiguous: { partNumber: string; key: string }[];
  issues: EstimateIssue[];
  counts: {
    sheets: number;
    assemblies: number;
    unrecognized: number;
    ignored: number;
    preferredNew: number;
    preferredUpdated: number;
    preferredUnchanged: number;
    preferredDuplicate: number;
    fallbackNew: number;
    fallbackUpdated: number;
    fallbackUnchanged: number;
    fallbackDuplicate: number;
    fallbackSuperseded: number;
    partlistNew: number;
    partlistUpdated: number;
    partlistUnchanged: number;
    partlistDuplicate: number;
    specialPricingNew: number;
    specialPricingUpdated: number;
    specialPricingUnchanged: number;
    specialPricingDuplicate: number;
    gvossNew: number;
    gvossUpdated: number;
    gvossUnchanged: number;
    gvossDuplicate: number;
    unresolved: number;
    missingPrice: number;
    emptyAssemblies: number;
    listedZero: number;
    specialPricing: number;
    customerSupplied: number;
    customerPrices: number;
    rates: number;
    hiddenRows: number;
    /** Assembly codes whose stored part number is already a material part. */
    assemblyPartHits: number;
    /** Assemblies whose new unit price differs from the price already stored. */
    priceChanges: number;
    /** Cached I6 differs from the member-price sum. */
    i6Mismatch: number;
    /** I16–I18 differ from the member-hour sum or from row 1 DA/DC/DD, or the hour label is wrong. */
    hoursMismatch: number;
    assemblyMiss: AssemblyMiss;
  };
};

/** Why an unrecognized tab failed the U/V/W template. Counts only. */
export type AssemblyMiss = {
  uMissing: number;
  uTemplate: number;
  vwMatch: number;
  refRow: number;
  /** V/W cells whose MATCH third argument is present and not an exact 0 or FALSE. */
  matchArg: number;
  /** Keys are `U:IF+SUBSTITUTE` style. Function names only. */
  sig: Record<string, number>;
};

const EMPTY: WorkCell = {};

export function emptyMapping(): EstimatingMapping {
  return {
    preferredSheet: null,
    fallbackSheet: null,
    summarySheet: null,
    ratesSheet: null,
    customerSheet: null,
    customerId: null,
    priceDate: null,
    fallbackColumns: { ...PREFERRED_COLUMNS },
    customerPartColumn: "C",
    customerHeaderRow: 1,
    rateKinds: {},
    unresolved: {},
    lineBlockLimit: DEFAULT_LINE_BLOCK_LIMIT,
    assemblyPartConflict: "promote",
    catalogs: NAMED_CATALOGS.map((name) => ({ name, sheet: null })),
    sheetNames: {},
  };
}

export function isNamedCatalog(name: string): name is NamedCatalogName {
  return (NAMED_CATALOGS as readonly string[]).includes(name);
}

/** Sheet-name key for a named catalog. Trailing spaces are ignored. The remaining characters stay exact. */
export function catalogSheetKey(name: string): string {
  return name.replace(/[ \u00a0]+$/g, "");
}

export function matchNamedCatalog(sheetName: string): NamedCatalogName | null {
  const key = catalogSheetKey(sheetName);
  for (const name of NAMED_CATALOGS) if (key === name) return name;
  return null;
}

/** Always the three named slots, in NAMED_CATALOGS order. Unknown entries are dropped. */
export function normalizeCatalogs(raw: unknown): CatalogSlot[] {
  const sheets = new Map<NamedCatalogName, number | null>();
  for (const name of NAMED_CATALOGS) sheets.set(name, null);
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (!item || typeof item !== "object") continue;
      const name = (item as { name?: unknown }).name;
      if (typeof name !== "string" || !isNamedCatalog(name)) continue;
      const sheet = (item as { sheet?: unknown }).sheet;
      const index = typeof sheet === "number" && Number.isInteger(sheet) && sheet >= 0 && sheet < ESTIMATING_MAX_SHEETS ? sheet : null;
      sheets.set(name, index);
    }
  }
  return NAMED_CATALOGS.map((name) => ({ name, sheet: sheets.get(name) ?? null }));
}

export function catalogMapped(slots: readonly CatalogSlot[]): boolean {
  return slots.some((slot) => slot.sheet != null);
}

/** The part number stored in `parts.part_number`. The unique index compares this exact text. */
export function storedPartNumber(value: string): string {
  return value.slice(0, 120);
}

/**
 * Assembly codes that would violate `parts_user_number_idx` if inserted.
 * Match is the stored part number, not the normalized shell key.
 */
export function countAssemblyPartHits(
  codes: readonly string[],
  existing: readonly ExistingPart[],
  insertedPartNumbers: readonly string[],
): number {
  const assemblyNumbers = new Set<string>();
  const material = new Set<string>();
  for (const part of existing) {
    const stored = storedPartNumber(part.partNumber);
    if (!stored) continue;
    if (part.isAssembly) assemblyNumbers.add(stored);
    else material.add(stored);
  }
  for (const number of insertedPartNumbers) {
    const stored = storedPartNumber(number);
    if (!stored || assemblyNumbers.has(stored)) continue;
    material.add(stored);
  }
  const seen = new Set<string>();
  let hits = 0;
  for (const code of codes) {
    const stored = storedPartNumber(code);
    if (!stored || seen.has(stored)) continue;
    seen.add(stored);
    if (material.has(stored)) hits += 1;
  }
  return hits;
}

export const IMPORT_STOPPED = "Import stopped partway, Undo or Resume";

export type EstimatingBatchActions = {
  discard: boolean;
  undo: boolean;
  resume: boolean;
  import: boolean;
  stopped: boolean;
};

/** Committing batches are resumed or undone. Discard only applies before any chunk is saved. */
export function estimatingBatchActions(status: string): EstimatingBatchActions {
  if (status === "committing") return { discard: false, undo: true, resume: true, import: false, stopped: true };
  if (status === "staged") return { discard: true, undo: false, resume: false, import: true, stopped: false };
  if (status === "committed") return { discard: false, undo: true, resume: false, import: false, stopped: false };
  return { discard: false, undo: false, resume: false, import: false, stopped: false };
}

/** Undo stays off when the server says this batch must not be walked. */
export function showEstimatingUndo(status: string, undoSafe: boolean): boolean {
  return estimatingBatchActions(status).undo && undoSafe;
}

export type LineBlock = { index: number; start: number; end: number; label: string };

const BLOCK_ONE: LineBlock = { index: 1, start: FIRST_LINE_ROW, end: FIRST_BLOCK_END, label: "Block 1" };

/** Integer from the first extra-block row through the safety ceiling. Anything else is the default. */
export function lineBlockLimitOf(value: unknown): number {
  const n = typeof value === "number" ? value : typeof value === "string" && /^-?\d+$/.test(value.trim()) ? Number(value.trim()) : NaN;
  if (!Number.isInteger(n)) return DEFAULT_LINE_BLOCK_LIMIT;
  if (n < EXTRA_BLOCK_ORIGIN) return DEFAULT_LINE_BLOCK_LIMIT;
  if (n > MAX_LINE_BLOCK_LIMIT) return MAX_LINE_BLOCK_LIMIT;
  return n;
}

export function colIndex(letter: string): number {
  const s = letter.trim().toUpperCase();
  if (!/^[A-Z]{1,3}$/.test(s)) return 0;
  let n = 0;
  for (const ch of s) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n;
}

/** Block 1 is fixed. Later blocks come from discoverLineBlocks. */
export function lineBlockAt(row: number, blocks?: readonly LineBlock[]): LineBlock | null {
  if (row >= FIRST_LINE_ROW && row <= FIRST_BLOCK_END) return BLOCK_ONE;
  if (!blocks) return null;
  for (const block of blocks) {
    if (row >= block.start && row <= block.end) return block;
  }
  return null;
}

/** Excel TRIM: trim ASCII spaces and collapse internal runs. Other characters stay. */
export function excelTrim(value: string): string {
  return value.replace(/^ +| +$/g, "").replace(/ {2,}/g, " ");
}

/** Compare labels: case, non-breaking spaces, and repeated whitespace do not matter. */
export function foldLabel(value: string): string {
  return value.replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim().toLowerCase();
}

/** Tab name used as the assembly code. Non-breaking spaces become ordinary spaces. */
export function sheetCode(name: string): string {
  return name.replace(/\u00a0/g, " ").trim();
}

function stripFormula(formula: string): string {
  let s = formula.trim();
  if (s.startsWith("=")) s = s.slice(1);
  s = s.replace(/_xlfn\./gi, "").replace(/_xlws\./gi, "");
  return s.trim();
}

function splitArgs(body: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let quote = false;
  let start = 0;
  for (let i = 0; i < body.length; i += 1) {
    const ch = body[i];
    if (quote) {
      if (ch === '"') {
        if (body[i + 1] === '"') i += 1;
        else quote = false;
      }
      continue;
    }
    if (ch === '"') {
      quote = true;
      continue;
    }
    if (ch === "(") depth += 1;
    else if (ch === ")") depth -= 1;
    else if ((ch === "," || ch === ";") && depth === 0) {
      out.push(body.slice(start, i).trim());
      start = i + 1;
    }
  }
  out.push(body.slice(start).trim());
  return out;
}

function callArgs(formula: string, fn: string): string[] | null {
  const s = formula.trim();
  const re = new RegExp(`^${fn}\\s*\\(`, "i");
  const matched = re.exec(s);
  if (!matched) return null;
  const open = matched[0].length - 1;
  let depth = 0;
  let quote = false;
  let end = -1;
  for (let i = open; i < s.length; i += 1) {
    const ch = s[i];
    if (quote) {
      if (ch === '"') {
        if (s[i + 1] === '"') i += 1;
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
  // SUM(A)+SUM(B) used to be read as one SUM. The call has to be the whole formula.
  if (end < 0 || end !== s.length - 1) return null;
  return splitArgs(s.slice(open + 1, end));
}

function parseAtom(token: string): string | null {
  const t = token.trim();
  const str = /^"((?:[^"]|"")*)"$/.exec(t);
  if (str) return str[1].replace(/""/g, '"');
  const ch = /^CHAR\s*\(\s*(\d+)\s*\)$/i.exec(t);
  if (ch) {
    const n = Number(ch[1]);
    if (n >= 0 && n <= 65535) return String.fromCharCode(n);
  }
  return null;
}

function stripSheetQualifier(token: string): string {
  const t = token.trim();
  const quoted = /^'(?:[^']|'')*'!/.exec(t);
  if (quoted) return t.slice(quoted[0].length).trim();
  const bang = t.lastIndexOf("!");
  if (bang > 0 && !t.slice(0, bang).includes("(") && !t.slice(0, bang).includes(":")) return t.slice(bang + 1).trim();
  return t;
}

function oneCell(token: string): { col: string; row: number } | null {
  const m = /^\$?([A-Z]{1,3})\$?(\d+)$/i.exec(token.trim());
  if (!m) return null;
  return { col: m[1]!.toUpperCase(), row: Number(m[2]) };
}

/** This row's column, written `C53`, `$C$53`, `'List'!$C$53`, or a same-column range that starts here. */
function isColumnRef(token: string, column: string, row: number): boolean {
  const t = stripSheetQualifier(token);
  const one = oneCell(t);
  const want = column.toUpperCase();
  if (one) return one.col === want && one.row === row;
  const range = /^(\$?[A-Z]{1,3}\$?\d+)\s*:\s*(\$?[A-Z]{1,3}\$?\d+)$/i.exec(t);
  if (!range) return false;
  const start = oneCell(range[1]!);
  const end = oneCell(range[2]!);
  if (!start || !end || start.col !== want || end.col !== want) return false;
  return Math.min(start.row, end.row) === row;
}

function unwrapError(formula: string): string {
  let s = stripFormula(formula);
  for (let i = 0; i < 3; i += 1) {
    const wrapped = callArgs(s, "IFERROR") ?? callArgs(s, "IFNA");
    if (!wrapped || wrapped.length < 1) break;
    s = wrapped[0] ?? "";
  }
  return s;
}

function exactMatchArg(arg: string | undefined): boolean {
  if (arg == null) return true;
  const t = arg.trim();
  return /^0+(?:\.0+)?$/.test(t) || /^FALSE$/i.test(t);
}

function refsThisColumn(token: string, column: string, row: number): boolean {
  const re = new RegExp(`(?:^|[^A-Za-z0-9_])\\$?${column}\\$?${row}(?!\\d)`, "i");
  return re.test(token);
}

/** Defined name, A1 range, whole column, or an error literal such as #NAME? or #REF!. */
function isLookupArray(token: string): boolean {
  const raw = token.trim();
  if (!raw) return false;
  if (/^#(NAME\?|REF!|N\/A|VALUE!|NULL!|DIV\/0!|NUM!|GETTING_DATA)$/i.test(raw)) return true;
  const body = stripSheetQualifier(raw);
  if (/^\$?[A-Z]{1,3}\s*:\s*\$?[A-Z]{1,3}$/i.test(body)) return true;
  if (oneCell(body)) return true;
  const range = /^(\$?[A-Z]{1,3}\$?\d+)\s*:\s*(\$?[A-Z]{1,3}\$?\d+)$/i.exec(body);
  if (range && oneCell(range[1]!) && oneCell(range[2]!)) return true;
  return /^[A-Za-z_\\][A-Za-z0-9_.\\]*$/.test(body);
}

/**
 * TRIM and SUBSTITUTE nested either way, core is column C of this row.
 * An IF whose condition names that same cell may wrap the pair. IFERROR / IFNA too.
 * Substitute search texts are returned innermost-first.
 */
function peelCleanup(formula: string, row: number): { chars: string[] } | null {
  let body = formula.trim();
  const chars: string[] = [];
  for (let guard = 0; guard < 16; guard += 1) {
    const trimmed = callArgs(body, "TRIM");
    if (trimmed && trimmed.length === 1) {
      body = trimmed[0] ?? "";
      continue;
    }
    const sub = callArgs(body, "SUBSTITUTE");
    if (sub && sub.length >= 2) {
      const old = parseAtom(sub[1] ?? "");
      if (old == null) return null;
      chars.push(old);
      body = sub[0] ?? "";
      continue;
    }
    break;
  }
  if (!chars.length || !isColumnRef(body, "C", row)) return null;
  chars.reverse();
  return { chars };
}

export function parseCleanup(formula: string | null | undefined, row: number): { chars: string[] } | null {
  if (!formula) return null;
  let s = unwrapError(formula);
  const guard = callArgs(s, "IF");
  if (guard && guard.length >= 2 && refsThisColumn(guard[0] ?? "", "C", row)) s = unwrapError(guard[1] ?? "");
  return peelCleanup(s, row);
}

export function normalizePart(raw: unknown, chars: readonly string[]): string {
  let s = raw == null ? "" : String(raw);
  for (const ch of chars) {
    if (ch) s = s.split(ch).join("");
  }
  return excelTrim(s);
}

export function partKey(normalized: string): string {
  return normalized.toLowerCase();
}

/** Arguments of the first MATCH call, or null when the text has none. */
function matchArgs(formula: string | null | undefined): string[] | null {
  if (!formula) return null;
  const s = stripFormula(formula);
  const idx = s.search(/MATCH\s*\(/i);
  if (idx < 0) return null;
  const open = s.indexOf("(", idx);
  let depth = 0;
  let quote = false;
  let end = -1;
  for (let i = open; i < s.length; i += 1) {
    const ch = s[i];
    if (quote) {
      if (ch === '"') {
        if (s[i + 1] === '"') i += 1;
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
  if (end < 0) return null;
  const args = splitArgs(s.slice(open + 1, end));
  if (args.length < 2) return null;
  return args;
}

/**
 * MATCH whose first argument is column U of this row.
 * The lookup array may be a defined name, a range, or an error literal (#NAME?, #REF!).
 * An exact third argument may be omitted, 0, or FALSE. Any other third argument is not a template.
 */
export function matchShape(formula: string | null | undefined, row: number): boolean {
  const args = matchArgs(formula);
  if (!args || !isColumnRef(args[0] ?? "", "U", row) || !isLookupArray(args[1] ?? "")) return false;
  return exactMatchArg(args[2]);
}

/** A same-row U lookup whose third argument is present and not an exact 0 or FALSE. */
function nonExactMatch(formula: string | null | undefined, row: number): boolean {
  const args = matchArgs(formula);
  if (!args || !isColumnRef(args[0] ?? "", "U", row)) return false;
  return args.length >= 3 && !exactMatchArg(args[2]);
}

export type SumRange = { col: number; r1: number; r2: number };

/** SUM of one column over more than one row, or SUBTOTAL(9, same). */
export function parseSumRange(formula: string | null | undefined): SumRange | null {
  if (!formula) return null;
  const s = stripFormula(formula);
  let range = "";
  const sum = callArgs(s, "SUM");
  if (sum && sum.length === 1) range = sum[0];
  else {
    const sub = callArgs(s, "SUBTOTAL");
    if (!sub || sub.length < 2 || sub[0].trim() !== "9") return null;
    range = sub[1];
  }
  const m = /^\$?([A-Z]{1,3})\$?(\d+)\s*:\s*\$?([A-Z]{1,3})\$?(\d+)$/i.exec(range.trim());
  if (!m) return null;
  if (m[1].toUpperCase() !== m[3].toUpperCase()) return null;
  const r1 = Number(m[2]);
  const r2 = Number(m[4]);
  if (!(r2 > r1)) return null;
  return { col: colIndex(m[1]), r1, r2 };
}

export function flagSet(value: CellValue | undefined): boolean {
  if (value == null || value === "") return false;
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value !== 0 && Number.isFinite(value);
  if (value instanceof Date) return false;
  const s = String(value).trim().toLowerCase();
  if (!s || s === "0" || s === "n" || s === "no" || s === "false" || s === "f") return false;
  return true;
}

/** A raw input. Formula cells are not trusted, so the cached result is ignored. */
export function rawValue(cell: WorkCell): CellValue | undefined {
  if (cell.f) return undefined;
  return cell.v;
}

export function asText(cell: WorkCell): string {
  const v = rawValue(cell);
  if (v == null) return "";
  if (v instanceof Date) return dateOnly(v) ?? "";
  return String(v).trim();
}

/**
 * Summary label or description. A formula keeps its cached text. A cached
 * number is ignored so a row-1 hour is not read as the summary.
 */
export function summaryText(cell: WorkCell): string {
  if (cell.f) return typeof cell.v === "string" ? cell.v.trim() : "";
  return asText(cell);
}

/**
 * A description that can replace a stored letter L.
 * The roll-up link displays L. A header label is not a description.
 */
export function usableAssemblyDescription(value: string): string {
  const text = value.replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim();
  if (!text || text === "L" || text === "-" || text === "—" || text === "–") return "";
  if (/^(part number|part no|part #|ref id|sheet|link|qty|price|misc matl|misc)$/i.test(text)) return "";
  if (/^[a-z]$/i.test(text)) return "";
  if (text.startsWith("#")) return "";
  return text.slice(0, 500);
}

/** True when the description only repeats the part number. */
export function descriptionMatchesPart(description: string, partNumber: string): boolean {
  const fold = (value: string) => value.trim().toLowerCase().replace(/[\s_]+/g, "");
  const desc = fold(description);
  const part = fold(partNumber);
  return desc !== "" && desc === part;
}

/**
 * Description on a sheet row whose type cell is L.
 * Assembly and roll-up rows are description, an error, the part, L, then qty.
 * A summary row is the part, L, then the description.
 */
export function lTypeDescription(part: string, typeCell: string, left: string, right: string, between: string): string {
  if (typeCell.replace(/\u00a0/g, " ").trim().toUpperCase() !== "L") return "";
  const partText = part.replace(/\u00a0/g, " ").trim();
  if (!partText || partText.startsWith("#") || partText.toUpperCase() === "L") return "";
  if (/^(part number|part no|part #|ref id|sheet|link|qty|description|price|total:?)$/i.test(partText)) return "";
  const gap = between.replace(/\u00a0/g, " ").trim();
  const leftText = partDescriptionText(left, partText);
  const rightText = partDescriptionText(right, partText);
  if (leftText && (gap === "" || gap.startsWith("#"))) return leftText;
  return rightText;
}

function partDescriptionText(value: string, part: string): string {
  const text = usableAssemblyDescription(value);
  if (!text || /^-?\d+(?:\.\d+)?$/.test(text)) return "";
  if (descriptionMatchesPart(text, part)) return "";
  return text;
}

/** Assembly tab description. A1 is the description, and it is taken from C7. */
export function assemblyTabDescription(sheet: WorkSheet): string {
  return (
    usableAssemblyDescription(summaryText(sheet.cell(1, colIndex("A")))) ||
    usableAssemblyDescription(summaryText(sheet.cell(7, colIndex("C"))))
  );
}

/** Keep a real summary. A stored link display of L yields to the tab description. */
export function assemblyDescription(summary: string, sheet: WorkSheet): string {
  if (summary.trim() !== "L") return stripWrappingQuotes(summary);
  return stripWrappingQuotes(assemblyTabDescription(sheet) || summary);
}

export function asNumber(cell: WorkCell): number | null {
  const v = rawValue(cell);
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string") {
    const t = v.trim().replace(/[$,]/g, "").replace(/%$/, "");
    if (!t) return null;
    const n = Number(t);
    if (Number.isFinite(n)) return v.includes("%") ? n / 100 : n;
  }
  return null;
}

function dateOnly(d: Date): string | null {
  if (Number.isNaN(d.getTime())) return null;
  const useUtc = d.getUTCHours() === 0 && d.getUTCMinutes() === 0 && d.getUTCSeconds() === 0;
  const y = useUtc ? d.getUTCFullYear() : d.getFullYear();
  const m = (useUtc ? d.getUTCMonth() : d.getMonth()) + 1;
  const day = useUtc ? d.getUTCDate() : d.getDate();
  return `${y}-${String(m).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

export function asDate(cell: WorkCell): string | null {
  const v = rawValue(cell);
  if (v instanceof Date) return dateOnly(v);
  if (typeof v === "number" && v > 20000 && v < 80000) {
    const epoch = Date.UTC(1899, 11, 30);
    return dateOnly(new Date(epoch + Math.round(v) * 86400000));
  }
  if (typeof v === "string") {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(v.trim());
    if (m) return `${m[1]}-${m[2]}-${m[3]}`;
    const us = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(v.trim());
    if (us) return `${us[3]}-${us[1].padStart(2, "0")}-${us[2].padStart(2, "0")}`;
  }
  return null;
}

function numericCache(cell: WorkCell): number | null {
  const v = cell.v;
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

export function suggestRateKind(value: number | null, format: string | null | undefined): RateKind {
  if ((format ?? "").includes("%")) return "percent";
  if (value == null || !Number.isFinite(value)) return "rate";
  if (value > 0 && value < 1) return "percent";
  if (value >= 1 && value < 10) return "multiplier";
  return "rate";
}

export type LineKind = "part" | "zero" | "blank" | "subtotal" | "outside";

function columnsToScan(sheet: WorkSheet, row: number): readonly number[] | null {
  return typeof sheet.formulaCols === "function" ? sheet.formulaCols(row) : null;
}

function sumClosesBlock(sheet: WorkSheet, row: number, start: number): boolean {
  const indexed = columnsToScan(sheet, row);
  if (indexed) {
    for (const c of indexed) {
      const sum = parseSumRange(sheet.cell(row, c).f);
      if (sum && sum.r1 >= start && sum.r2 < row) return true;
    }
    return false;
  }
  const width = Math.max(sheet.maxCol, 31);
  for (let c = 1; c <= width; c += 1) {
    const sum = parseSumRange(sheet.cell(row, c).f);
    if (sum && sum.r1 >= start && sum.r2 < row) return true;
  }
  return false;
}

/**
 * Block 1 is always rows 53–177. From row 195, each following block runs up to
 * the row before its own SUM/SUBTOTAL. Scanning stops at the sheet end or the
 * saved row limit, whichever comes first. A range that starts before the block
 * does not close it.
 */
export function discoverLineBlocks(sheet: WorkSheet, limit: number): LineBlock[] {
  const cap = Math.min(sheet.maxRow, lineBlockLimitOf(limit));
  const blocks: LineBlock[] = [BLOCK_ONE];
  let start = EXTRA_BLOCK_ORIGIN;
  let index = 2;
  while (start <= cap) {
    let sumRow = 0;
    for (let r = start; r <= cap; r += 1) {
      if (sumClosesBlock(sheet, r, start)) {
        sumRow = r;
        break;
      }
    }
    if (!sumRow) break;
    blocks.push({ index, start, end: sumRow - 1, label: `Block ${index}`.slice(0, 40) });
    index += 1;
    start = sumRow + 1;
  }
  return blocks;
}

function sameBlock(r1: number, r2: number, blocks: readonly LineBlock[]): boolean {
  const a = lineBlockAt(r1, blocks);
  const b = lineBlockAt(r2, blocks);
  return a != null && b != null && a.index === b.index;
}

/**
 * A part line is inside a template line block, is not a SUM subtotal,
 * carries the cleanup formula and both MATCH formulas, and has a part number.
 * Blank quantity is a listed zero, not a member.
 */
export function classifyLine(
  sheet: WorkSheet,
  row: number,
  blocks?: readonly LineBlock[],
): { kind: LineKind; block: string; chars: string[] } {
  const found = blocks ?? discoverLineBlocks(sheet, DEFAULT_LINE_BLOCK_LIMIT);
  const block = lineBlockAt(row, found);
  if (!block) return { kind: "outside", block: "", chars: [] };
  const indexed = columnsToScan(sheet, row);
  if (indexed) {
    for (const c of indexed) {
      const sum = parseSumRange(sheet.cell(row, c).f);
      if (sum && sameBlock(sum.r1, sum.r2, found)) {
        return { kind: "subtotal", block: block.label, chars: [] };
      }
    }
  } else {
    const width = Math.max(sheet.maxCol, 31);
    for (let c = 1; c <= width; c += 1) {
      const sum = parseSumRange(sheet.cell(row, c).f);
      if (sum && sameBlock(sum.r1, sum.r2, found)) {
        return { kind: "subtotal", block: block.label, chars: [] };
      }
    }
  }
  const cleanup = parseCleanup(sheet.cell(row, colIndex("U")).f, row);
  const w = matchShape(sheet.cell(row, colIndex("W")).f, row);
  const v = matchShape(sheet.cell(row, colIndex("V")).f, row);
  if (!cleanup || !w || !v) return { kind: "blank", block: block.label, chars: [] };
  const pn = asText(sheet.cell(row, colIndex("C")));
  if (!pn) return { kind: "blank", block: block.label, chars: cleanup.chars };
  const qtyCell = sheet.cell(row, colIndex("B"));
  const qtyRaw = rawValue(qtyCell);
  const qtyBlank = qtyRaw == null || (typeof qtyRaw === "string" && qtyRaw.trim() === "");
  const qty = qtyBlank ? 0 : asNumber(qtyCell);
  if (qtyBlank || qty === 0) return { kind: "zero", block: block.label, chars: cleanup.chars };
  if (qty == null || qty < 0) return { kind: "blank", block: block.label, chars: cleanup.chars };
  return { kind: "part", block: block.label, chars: cleanup.chars };
}

function probeFormula(sheet: WorkSheet, row: number, col: number): "shape" | "other" | "empty" {
  const cell = sheet.cell(row, col);
  if (col === colIndex("U") && parseCleanup(cell.f, row)) return "shape";
  if ((col === colIndex("W") || col === colIndex("V")) && matchShape(cell.f, row)) return "shape";
  if (cell.f) return "other";
  const v = cell.v;
  if (typeof v === "string" && v.startsWith("#")) return "other";
  return "empty";
}

/**
 * Assembly detection assumptions (synthetic fixtures only; no shop file was read):
 *
 * - A sheet is an assembly when columns U, V, and W on the same row are the line
 *   template. U is TRIM and SUBSTITUTE of that row's column C, nested either
 *   way, optionally inside IF(C of that row, …). V and W are MATCH of that
 *   row's column U. The lookup array may be a defined name, a range, or an
 *   error literal (#NAME?, #REF!). Function names are case-insensitive. A
 *   leading IFERROR or IFNA is ignored. The same-row reference may be relative
 *   or absolute. An exact MATCH argument may be omitted, 0, or FALSE. One such
 *   row anywhere from row 1 through the line-block limit is enough. Probe rows
 *   may be empty. There is no sheet-name pattern.
 * - Rows 53, 54, 60, 100, and 195 are the only rows that can mark a sheet
 *   unrecognized: some other formula or # error there, and no template row
 *   anywhere in the scan. Other rows with stray formulas stay "no".
 * - Members still come only from line blocks. Block 1 is always rows 53–177.
 *   Later blocks start at row 195 and close on that block's own SUM or
 *   SUBTOTAL(9). A template row above row 53 makes the sheet an assembly and
 *   does not become a member. The scan stops at the saved line-block limit.
 * - The assembly code is the tab name with non-breaking spaces folded to spaces
 *   and the ends trimmed. The summary description is column C on the row whose
 *   column A matches that code after case, whitespace, and dashes are removed.
 *   Dots and slashes stay. A formula keeps its cached text. GVOSS All Templates
 *   is still a catalog: its description column fills a tab the summary sheet
 *   missed, matching the part number or column A the same way. A missing
 *   description is counted. The assembly is still imported. Row 1, DA–DH, is
 *   hours and is not the summary.
 * - A part line needs quantity in B, the part number in C, the cleanup formula
 *   in U, and both MATCH formulas. Blank or zero quantity is a listed zero.
 *   D is customer-supplied, F is a special-pricing flag on that line, and G forces
 *   the fallback list. Column F does not select the SpecialPricing catalog.
 *   Manual part and description are AD and AE.
 * - PARTLIST, SpecialPricing, and GVOSS All Templates are named catalogs when
 *   the sheet name matches after trailing spaces are removed. Each keeps its
 *   own price. A shared part number is not dropped, and the price is not the
 *   lower of the lists. Those sheets are not also scored as preferred or
 *   fallback. Other assembly tabs are still found by the U/V/W shape.
 * - Other list sheets are the ones that are not assemblies and not a named
 *   catalog. The part-number title is
 *   row 2 when that cell has text. When row 2 is empty, the title is the first
 *   text cell in rows 1–8 that is followed by another value within three rows.
 *   The title is not required to say anything in particular. A later row whose
 *   text matches the title, ignoring case and repeated spaces, is skipped.
 *   Default list columns are B, C, D, F, G, H, I. A sheet with an autofilter
 *   is preferred as the fallback list when another list scores higher.
 * - Rates are rows 2–21, label in column A and a number in column B, on a sheet
 *   of at most 80 rows, with at least 8 such rows.
 * - Customer prices read AB, AC, and AD, and the mapped part column (default C),
 *   starting the row after customerHeaderRow (default 1).
 * - Cached formula values are ignored, except a numeric cache on a SUM or
 *   SUBTOTAL cell (reconciliation only) and a numeric cache on a list price
 *   or hours cell. Assembly quantities still ignore the cache. A template
 *   price column can then become its own pending list.
 * - An .xlsb whose formulas did not survive the read still needs conversion.
 *   That decision looks at columns U, V, and W. It is not a LibreOffice change.
 */
const ASSEMBLY_PROBE_ROWS = [FIRST_LINE_ROW, FIRST_LINE_ROW + 1, 60, 100, EXTRA_BLOCK_ORIGIN];

export function assemblyShape(sheet: WorkSheet): "assembly" | "unrecognized" | "no" {
  const last = Math.min(sheet.maxRow, MAX_LINE_BLOCK_LIMIT);
  if (last < 1) return "no";
  const probes = new Set(ASSEMBLY_PROBE_ROWS);
  let broken = 0;
  const uCol = colIndex("U");
  const vCol = colIndex("V");
  const wCol = colIndex("W");
  for (let row = 1; row <= last; row += 1) {
    const u = probeFormula(sheet, row, uCol);
    const w = probeFormula(sheet, row, wCol);
    const v = probeFormula(sheet, row, vCol);
    if (u === "shape" && w === "shape" && v === "shape") return "assembly";
    if (probes.has(row) && (u === "other" || w === "other" || v === "other")) broken += 1;
  }
  if (broken > 0) return "unrecognized";
  return "no";
}

const FORMULA_FNS = new Set([
  "TRIM", "SUBSTITUTE", "MATCH", "IFERROR", "IFNA", "INDEX", "IF", "CLEAN", "UPPER", "LOWER", "EXACT",
  "VLOOKUP", "XLOOKUP", "HLOOKUP", "SUM", "AND", "OR", "NOT", "LEN", "LEFT", "RIGHT", "MID", "FIND",
  "SEARCH", "TEXT", "VALUE", "T", "PROPER", "CHAR", "NUMBERVALUE", "ROUND", "ISTEXT", "INDIRECT",
]);

function fnAt(token: string): string | null {
  const m = /^([A-Za-z][A-Za-z0-9]*)\s*\(/.exec(token.trim());
  if (!m) return null;
  const name = m[1]!.toUpperCase();
  return FORMULA_FNS.has(name) ? name : "OTHER";
}

/** Outermost call, plus the call it wraps. For IF, that is the true branch. Function names only. */
function formulaSignature(formula: string | null | undefined): string | null {
  if (!formula) return null;
  const s = stripFormula(formula);
  const outer = fnAt(s);
  if (!outer || outer === "OTHER") return "OTHER";
  const args = callArgs(s, outer);
  const innerSource = outer === "IF" && args && args.length >= 2 && !fnAt(args[0] ?? "") ? args[1] : args?.[0];
  const inner = innerSource ? fnAt(innerSource) : null;
  if (!inner) return outer;
  return `${outer}+${inner}`;
}

function pointsAtOtherRow(formula: string | null | undefined, column: string, row: number): boolean {
  if (!formula) return false;
  const re = new RegExp(`(?:^|[^A-Za-z0-9_])\\$?${column}\\$?(\\d+)`, "gi");
  let saw = false;
  let foreign = false;
  for (const m of formula.matchAll(re)) {
    saw = true;
    if (Number(m[1]) !== row) foreign = true;
  }
  if (!saw || !foreign) return false;
  return !new RegExp(`(?:^|[^A-Za-z0-9_])\\$?${column}\\$?${row}(?!\\d)`, "i").test(formula);
}

export type AssemblyMissReason = "uMissing" | "uTemplate" | "vwMatch" | "refRow";

export function emptyAssemblyMiss(): AssemblyMiss {
  return { uMissing: 0, uTemplate: 0, vwMatch: 0, refRow: 0, matchArg: 0, sig: {} };
}

/** One unrecognized sheet. The signature list is function names, never formula text. */
export function diagnoseAssembly(sheet: WorkSheet): { reason: AssemblyMissReason; sig: string[]; matchArg: number } {
  const last = Math.min(sheet.maxRow, MAX_LINE_BLOCK_LIMIT);
  const uCol = colIndex("U");
  const vCol = colIndex("V");
  const wCol = colIndex("W");
  const probes = new Set(ASSEMBLY_PROBE_ROWS);
  let refRow = false;
  let uMatched = false;
  let vwFailed = false;
  let uFormula = false;
  let matchArg = 0;
  let sample: { row: number; probe: boolean } | null = null;
  for (let row = 1; row <= last; row += 1) {
    const u = sheet.cell(row, uCol).f;
    const v = sheet.cell(row, vCol).f;
    const w = sheet.cell(row, wCol).f;
    if (nonExactMatch(v, row)) matchArg += 1;
    if (nonExactMatch(w, row)) matchArg += 1;
    if ((u || v || w) && (!sample || (probes.has(row) && !sample.probe))) sample = { row, probe: probes.has(row) };
    if (u) {
      uFormula = true;
      if (parseCleanup(u, row)) uMatched = true;
      else if (pointsAtOtherRow(u, "C", row)) refRow = true;
    }
    if (v && !matchShape(v, row) && pointsAtOtherRow(v, "U", row)) refRow = true;
    if (w && !matchShape(w, row) && pointsAtOtherRow(w, "U", row)) refRow = true;
    if (parseCleanup(u, row) && (!matchShape(v, row) || !matchShape(w, row))) vwFailed = true;
  }
  const reason: AssemblyMissReason = refRow ? "refRow" : uMatched && vwFailed ? "vwMatch" : uFormula ? "uTemplate" : "uMissing";
  const sig: string[] = [];
  if (sample) {
    const cells: Array<["U" | "V" | "W", number]> = [["U", uCol], ["V", vCol], ["W", wCol]];
    for (const [letter, col] of cells) {
      const name = formulaSignature(sheet.cell(sample.row, col).f);
      if (!name) continue;
      const key = `${letter}:${name}`;
      if (/^[UVW]:(?:[A-Z]+(?:\+[A-Z]+)?|OTHER)$/.test(key)) sig.push(key);
    }
  }
  return { reason, sig, matchArg };
}

export function noteAssemblyMiss(miss: AssemblyMiss, sheet: WorkSheet): void {
  const found = diagnoseAssembly(sheet);
  miss[found.reason] += 1;
  miss.matchArg += found.matchArg;
  for (const key of found.sig) {
    if (miss.sig[key] == null && Object.keys(miss.sig).length >= 24) continue;
    miss.sig[key] = (miss.sig[key] ?? 0) + 1;
  }
}

/** Journal fragment. Digits and function-name tokens only. */
export function assemblyMissText(miss: AssemblyMiss): string {
  const n = (value: number) => String(Math.max(0, Math.trunc(Number.isFinite(value) ? value : 0)));
  const bits = [
    `uMissing=${n(miss.uMissing)}`,
    `uTemplate=${n(miss.uTemplate)}`,
    `vwMatch=${n(miss.vwMatch)}`,
    `refRow=${n(miss.refRow)}`,
    `matchArg=${n(miss.matchArg)}`,
  ];
  const sigs = Object.entries(miss.sig)
    .filter(([key, count]) => count > 0 && /^[UVW]:(?:[A-Z]+(?:\+[A-Z]+)?|OTHER)$/.test(key))
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 12);
  for (const [key, count] of sigs) bits.push(`sig${key.replace(":", "_").replace("+", "_")}=${n(count)}`);
  return bits.join(" ");
}

const MISS_JOURNAL = /^uMissing=\d+ uTemplate=\d+ vwMatch=\d+ refRow=\d+ matchArg=\d+(?: sig[UVW]_(?:[A-Z]+(?:_[A-Z]+)?)=\d+){0,12}$/;

export function assemblyMissJournal(raw: unknown): string | null {
  if (typeof raw !== "string" || !MISS_JOURNAL.test(raw)) return null;
  return `estimating parse assemblyMiss ${raw}`;
}

/**
 * Part-number title row. Row 2 when it has text, which is the usual template.
 * When row 2 is empty, the first titled row in 1–8 that has a value soon after.
 */
export function listHeaderRow(sheet: WorkSheet, partCol: number): number {
  if (asText(sheet.cell(2, partCol))) return 2;
  const last = Math.min(Math.max(sheet.maxRow, 1), 8);
  for (let r = 1; r <= last; r += 1) {
    if (!asText(sheet.cell(r, partCol))) continue;
    const follow = Math.min(sheet.maxRow, r + 3);
    for (let n = r + 1; n <= follow; n += 1) {
      if (asText(sheet.cell(n, partCol))) return r;
    }
  }
  return 2;
}

function listScore(sheet: WorkSheet): number {
  if (assemblyShape(sheet) !== "no") return 0;
  const partCol = colIndex("C");
  const headerRow = listHeaderRow(sheet, partCol);
  const header = asText(sheet.cell(headerRow, partCol));
  if (!header) return 0;
  let n = 0;
  const last = Math.min(sheet.maxRow, headerRow + 38);
  for (let r = headerRow + 1; r <= last; r += 1) if (asText(sheet.cell(r, partCol))) n += 1;
  return n > 0 ? n + Math.min(sheet.maxRow, 1000) / 1000 : 0;
}

function ratesScore(sheet: WorkSheet): number {
  if (sheet.maxRow > 80) return 0;
  let n = 0;
  for (let r = RATE_FIRST_ROW; r <= RATE_LAST_ROW; r += 1) {
    if (asText(sheet.cell(r, 1)) && asNumber(sheet.cell(r, 2)) != null) n += 1;
  }
  return n >= 8 ? n : 0;
}

function customerScore(sheet: WorkSheet): number {
  const ab = colIndex("AB");
  const ac = colIndex("AC");
  const ad = colIndex("AD");
  for (let r = 1; r <= 5; r += 1) {
    const head = asText(sheet.cell(r, ab)) && asText(sheet.cell(r, ac)) && asText(sheet.cell(r, ad));
    const next = asNumber(sheet.cell(r + 1, ab)) != null || asNumber(sheet.cell(r + 1, ac)) != null;
    if (head && next) return 10;
  }
  return 0;
}

export function suggestMapping(book: WorkBook): EstimatingMapping {
  const mapping = emptyMapping();
  const shape = book.sheets.map((sheet) => assemblyShape(sheet));
  const assemblyNames = new Set(
    book.sheets
      .filter((_, i) => shape[i] === "assembly")
      .map((s) => partMatchKey(sheetCode(s.name)))
      .filter((key) => key),
  );
  const catalogs = normalizeCatalogs(null);
  const named = new Set<number>();
  book.sheets.forEach((sheet, i) => {
    const hit = matchNamedCatalog(sheet.name);
    if (!hit) return;
    named.add(i);
    const slot = catalogs.find((item) => item.name === hit);
    if (!slot || slot.sheet != null) return;
    slot.sheet = i;
  });
  mapping.catalogs = catalogs;
  let bestList = -1;
  let bestListScore = 0;
  let bestTable = -1;
  let bestTableScore = 0;
  let bestRates = -1;
  let bestRatesScore = 0;
  let bestCustomer = -1;
  let bestCustomerScore = 0;
  let bestSummary = -1;
  let bestSummaryScore = 0;
  book.sheets.forEach((sheet, i) => {
    if (named.has(i) || shape[i] !== "no") return;
    const ls = listScore(sheet);
    if (sheet.hasTable) {
      if (ls > bestTableScore) {
        bestTable = i;
        bestTableScore = ls;
      }
    } else if (ls > bestListScore) {
      bestList = i;
      bestListScore = ls;
    }
    const rs = ratesScore(sheet);
    if (rs > bestRatesScore) {
      bestRates = i;
      bestRatesScore = rs;
    }
    const cs = customerScore(sheet);
    if (cs > bestCustomerScore) {
      bestCustomer = i;
      bestCustomerScore = cs;
    }
    if (assemblyNames.size) {
      let hit = 0;
      const last = Math.min(sheet.maxRow, 2000);
      for (let r = 1; r <= last; r += 1) {
        const code = partMatchKey(summaryText(sheet.cell(r, 1)));
        if (code && assemblyNames.has(code)) hit += 1;
      }
      if (hit > bestSummaryScore) {
        bestSummary = i;
        bestSummaryScore = hit;
      }
    }
  });
  if (bestList < 0 && bestTable >= 0) {
    bestList = bestTable;
    bestTable = -1;
  }
  mapping.preferredSheet = bestList >= 0 ? bestList : null;
  mapping.fallbackSheet = bestTable >= 0 ? bestTable : null;
  mapping.summarySheet = bestSummary >= 0 ? bestSummary : null;
  mapping.ratesSheet = bestRates >= 0 ? bestRates : null;
  mapping.customerSheet = bestCustomer >= 0 ? bestCustomer : null;
  mapping.sheetNames = namesFor(book, mapping);
  return mapping;
}

function namesFor(book: WorkBook, mapping: EstimatingMapping): EstimatingMapping["sheetNames"] {
  const name = (i: number | null) => (i == null ? undefined : book.sheets[i]?.name);
  const catalogs: Partial<Record<NamedCatalogName, string>> = {};
  for (const slot of normalizeCatalogs(mapping.catalogs)) {
    const sheetName = name(slot.sheet);
    if (sheetName) catalogs[slot.name] = sheetName;
  }
  return {
    preferred: name(mapping.preferredSheet),
    fallback: name(mapping.fallbackSheet),
    summary: name(mapping.summarySheet),
    rates: name(mapping.ratesSheet),
    customer: name(mapping.customerSheet),
    catalogs,
  };
}

/** Apply a saved template's column roles, rate kinds, and sheet names onto a new workbook. */
export function applyTemplate(book: WorkBook, saved: Partial<EstimatingMapping>): EstimatingMapping {
  const mapping = suggestMapping(book);
  if (saved.fallbackColumns) mapping.fallbackColumns = { ...PREFERRED_COLUMNS, ...saved.fallbackColumns };
  if (saved.customerPartColumn) mapping.customerPartColumn = saved.customerPartColumn;
  if (saved.customerHeaderRow) mapping.customerHeaderRow = saved.customerHeaderRow;
  if (saved.rateKinds) mapping.rateKinds = { ...saved.rateKinds };
  if (saved.unresolved) mapping.unresolved = { ...saved.unresolved };
  if (saved.customerId) mapping.customerId = saved.customerId;
  if (saved.lineBlockLimit != null) mapping.lineBlockLimit = lineBlockLimitOf(saved.lineBlockLimit);
  const want = saved.sheetNames ?? {};
  const find = (n: string | undefined) => {
    if (!n) return null;
    const i = book.sheets.findIndex((s) => s.name.trim().toLowerCase() === n.trim().toLowerCase());
    return i >= 0 ? i : null;
  };
  const preferred = find(want.preferred);
  const fallback = find(want.fallback);
  const summary = find(want.summary);
  const rates = find(want.rates);
  const customer = find(want.customer);
  const savedCatalogs = want.catalogs ?? {};
  for (const slot of mapping.catalogs) {
    const wanted = savedCatalogs[slot.name];
    if (!wanted) continue;
    const i = book.sheets.findIndex((sheet) => catalogSheetKey(sheet.name) === catalogSheetKey(wanted));
    if (i >= 0) slot.sheet = i;
  }
  const catalogIndexes = new Set(mapping.catalogs.map((slot) => slot.sheet).filter((index): index is number => index != null));
  if (preferred != null && !catalogIndexes.has(preferred)) mapping.preferredSheet = preferred;
  if (fallback != null && !catalogIndexes.has(fallback)) mapping.fallbackSheet = fallback;
  if (summary != null) mapping.summarySheet = summary;
  if (rates != null) mapping.ratesSheet = rates;
  if (customer != null) mapping.customerSheet = customer;
  mapping.sheetNames = namesFor(book, mapping);
  return mapping;
}

type Listed = {
  key: string;
  partNumber: string;
  description: string;
  manufacturer: string;
  vendor: string;
  price: number | null;
  hours: number | null;
  priceDate: string | null;
  hidden: boolean;
};

/**
 * Price and hours on a list sheet. A formula keeps its cached number so a
 * template column is not treated as a missing price. Assembly quantities
 * still use asNumber, which ignores the cache.
 */
function listMeasure(cell: WorkCell): number | null {
  if (!cell.f) return asNumber(cell);
  return asNumber({ v: cell.v, z: cell.z });
}

function finiteNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value !== "string") return null;
  const text = value.trim().replace(/[$,]/g, "");
  if (!text || text.startsWith("#")) return null;
  const n = Number(text);
  return Number.isFinite(n) ? n : null;
}

function sheetByCode(book: WorkBook, name: string): WorkSheet | undefined {
  const key = name.replace(/\u00a0/g, " ").trim().toLowerCase();
  if (!key) return undefined;
  return book.sheets.find((sheet) => sheet.name.replace(/\u00a0/g, " ").trim().toLowerCase() === key);
}

/** A formula of only numbers and + - * /. Nothing else is evaluated this way. */
function arithmeticHours(body: string): number | null {
  const compact = body.replace(/\s+/g, "");
  if (!/^[-+]?\d+(?:\.\d+)?(?:[+\-*/][-+]?\d+(?:\.\d+)?)*$/.test(compact)) return null;
  let total = 0;
  let started = false;
  for (const part of compact.matchAll(/([+\-*/])(\d+(?:\.\d+)?)|^(\d+(?:\.\d+)?)/g)) {
    if (part[3] != null) {
      total = Number(part[3]);
      started = true;
      continue;
    }
    const n = Number(part[2]);
    const op = part[1];
    if (!started) {
      total = op === "-" ? -n : n;
      started = true;
      continue;
    }
    if (op === "+") total += n;
    else if (op === "-") total -= n;
    else if (op === "*") total *= n;
    else if (op === "/" && n !== 0) total /= n;
  }
  return Number.isFinite(total) ? total : null;
}

type HourRef = { sheet: WorkSheet; row: number; col: number };
type HourRange = { sheet: WorkSheet; r1: number; c1: number; r2: number; c2: number };
type HourTrail = { depth: number; seen: Set<string> };

/** Text Excel already calculated. A formula keeps its cached text; a number stays a number. */
function cachedText(cell: WorkCell): string {
  if (typeof cell.v === "string") return cell.v.trim();
  if (typeof cell.v === "number" && Number.isFinite(cell.v)) return String(cell.v);
  if (typeof cell.v === "boolean") return cell.v ? "TRUE" : "FALSE";
  return "";
}

function hourKey(sheet: WorkSheet, row: number, col: number): string {
  return `${sheet.name}\0${row}\0${col}`;
}

function unwrapParens(expr: string): string {
  let s = expr.trim();
  while (s.startsWith("(") && s.endsWith(")")) {
    let depth = 0;
    let quote = false;
    let wraps = true;
    for (let i = 0; i < s.length; i += 1) {
      const ch = s[i]!;
      if (quote) {
        if (ch === '"') {
          if (s[i + 1] === '"') i += 1;
          else quote = false;
        }
        continue;
      }
      if (ch === '"') {
        quote = true;
        continue;
      }
      if (ch === "(") depth += 1;
      else if (ch === ")") {
        depth -= 1;
        if (depth === 0 && i !== s.length - 1) wraps = false;
      }
    }
    if (!wraps || depth !== 0) break;
    s = s.slice(1, -1).trim();
  }
  return s;
}

function parseHourRef(book: WorkBook, sheet: WorkSheet, token: string): HourRef | null {
  const t = token.trim();
  if (!t || t.includes("(")) return null;
  let body = t;
  let target = sheet;
  const quoted = /^'((?:[^']|'')*)'!([\s\S]+)$/.exec(t);
  if (quoted) {
    const found = sheetByCode(book, quoted[1]!.replace(/''/g, "'"));
    if (!found) return null;
    target = found;
    body = quoted[2]!.trim();
  } else {
    const bang = t.lastIndexOf("!");
    if (bang > 0) {
      const found = sheetByCode(book, t.slice(0, bang).trim());
      if (!found) return null;
      target = found;
      body = t.slice(bang + 1).trim();
    }
  }
  const m = /^\$?([A-Za-z]{1,3})\$?(\d+)$/.exec(body);
  if (!m) return null;
  const col = colIndex(m[1]!);
  const row = Number(m[2]);
  if (col < 1 || row < 1 || row > ESTIMATING_MAX_ROWS) return null;
  return { sheet: target, row, col };
}

function parseHourRange(book: WorkBook, sheet: WorkSheet, token: string): HourRange | null {
  const t = token.trim();
  const colon = t.indexOf(":");
  if (colon < 0) return null;
  let left = t.slice(0, colon).trim();
  let right = t.slice(colon + 1).trim();
  let target = sheet;
  const bang = left.lastIndexOf("!");
  if (bang >= 0) {
    const raw = left.slice(0, bang).trim().replace(/^'|'$/g, "").replace(/''/g, "'");
    const found = sheetByCode(book, raw);
    if (!found) return null;
    target = found;
    left = left.slice(bang + 1).trim();
    const rightBang = right.lastIndexOf("!");
    if (rightBang >= 0) right = right.slice(rightBang + 1).trim();
  }
  const a = parseHourRef(book, target, left);
  const b = parseHourRef(book, target, right);
  if (!a || !b) return null;
  const cells = (Math.abs(a.row - b.row) + 1) * (Math.abs(a.col - b.col) + 1);
  if (cells > 5000) return null;
  return {
    sheet: target,
    r1: Math.min(a.row, b.row),
    c1: Math.min(a.col, b.col),
    r2: Math.max(a.row, b.row),
    c2: Math.max(a.col, b.col),
  };
}

function topCall(expr: string): { name: string; args: string[] } | null {
  const s = unwrapParens(expr);
  const m = /^([A-Za-z][A-Za-z0-9.]*)\s*\(/.exec(s);
  if (!m || !s.endsWith(")")) return null;
  const args = callArgs(s, m[1]!);
  if (!args) return null;
  return { name: m[1]!.toUpperCase(), args };
}

/** Last binary operator outside quotes and parentheses. A leading minus stays unary. */
function splitOuter(expr: string, ops: readonly string[]): { left: string; op: string; right: string } | null {
  let depth = 0;
  let quote = false;
  let found = -1;
  let op = "";
  for (let i = 0; i < expr.length; i += 1) {
    const ch = expr[i]!;
    if (quote) {
      if (ch === '"') {
        if (expr[i + 1] === '"') i += 1;
        else quote = false;
      }
      continue;
    }
    if (ch === '"') {
      quote = true;
      continue;
    }
    if (ch === "(") {
      depth += 1;
      continue;
    }
    if (ch === ")") {
      depth -= 1;
      continue;
    }
    if (depth !== 0) continue;
    const two = expr.slice(i, i + 2);
    const hit = ops.find((item) => (item.length === 2 ? two === item : ch === item));
    if (!hit) continue;
    if (hit === "+" || hit === "-") {
      let prev = i - 1;
      while (prev >= 0 && expr[prev] === " ") prev -= 1;
      const before = prev >= 0 ? expr[prev]! : "";
      if (!before || "+-*/&(,=<>".includes(before)) continue;
    }
    found = i;
    op = hit;
    if (hit.length === 2) i += 1;
  }
  if (found < 0) return null;
  return { left: expr.slice(0, found).trim(), op, right: expr.slice(found + op.length).trim() };
}

function evalText(book: WorkBook, sheet: WorkSheet, expr: string, trail: HourTrail): string {
  const s = unwrapParens(stripFormula(expr));
  if (!s) return "";
  const concat = splitOuter(s, ["&"]);
  if (concat) return `${evalText(book, sheet, concat.left, trail)}${evalText(book, sheet, concat.right, trail)}`;
  const atom = parseAtom(s);
  if (atom != null) return atom;
  const ref = parseHourRef(book, sheet, s);
  if (ref) {
    const cell = ref.sheet.cell(ref.row, ref.col);
    const text = cachedText(cell);
    if (text) return text;
    if (cell.f && trail.depth < 8) return evalText(book, ref.sheet, cell.f, { depth: trail.depth + 1, seen: trail.seen });
    return "";
  }
  const n = evalNum(book, sheet, s, trail);
  return n == null ? "" : String(n);
}

function isTextExpr(book: WorkBook, sheet: WorkSheet, expr: string, trail: HourTrail): boolean {
  const ref = parseHourRef(book, sheet, unwrapParens(expr));
  if (!ref) {
    const text = evalText(book, sheet, expr, trail);
    return text.trim() !== "" && finiteNumber(text) == null && !text.startsWith("#");
  }
  const cell = ref.sheet.cell(ref.row, ref.col);
  if (typeof cell.v === "number" || typeof cell.v === "boolean") return false;
  if (typeof cell.v === "string") return cell.v.trim() !== "" && !cell.v.trim().startsWith("#");
  if (!cell.f || trail.depth >= 8) return false;
  const text = evalText(book, ref.sheet, cell.f, { depth: trail.depth + 1, seen: trail.seen });
  return text.trim() !== "" && finiteNumber(text) == null && !text.startsWith("#");
}

function evalBool(book: WorkBook, sheet: WorkSheet, expr: string, trail: HourTrail): boolean {
  const s = unwrapParens(stripFormula(expr));
  if (!s) return false;
  const call = topCall(s);
  if (call?.name === "AND") return call.args.every((arg) => evalBool(book, sheet, arg, trail));
  if (call?.name === "OR") return call.args.some((arg) => evalBool(book, sheet, arg, trail));
  if (call?.name === "NOT") return !evalBool(book, sheet, call.args[0] ?? "", trail);
  if (call?.name === "ISTEXT") return isTextExpr(book, sheet, call.args[0] ?? "", trail);
  if (call?.name === "ISBLANK") return evalText(book, sheet, call.args[0] ?? "", trail).trim() === "" && evalNum(book, sheet, call.args[0] ?? "", trail) == null;
  if (/^TRUE$/i.test(s)) return true;
  if (/^FALSE$/i.test(s)) return false;
  const cmp = splitOuter(s, ["<=", ">=", "<>", "=", "<", ">"]);
  if (cmp) {
    const leftText = evalText(book, sheet, cmp.left, trail);
    const rightText = evalText(book, sheet, cmp.right, trail);
    const leftNum = evalNum(book, sheet, cmp.left, trail);
    const rightNum = evalNum(book, sheet, cmp.right, trail);
    if (leftNum != null && rightNum != null) {
      if (cmp.op === "<") return leftNum < rightNum;
      if (cmp.op === ">") return leftNum > rightNum;
      if (cmp.op === "<=") return leftNum <= rightNum;
      if (cmp.op === ">=") return leftNum >= rightNum;
      if (cmp.op === "<>") return leftNum !== rightNum;
      return leftNum === rightNum;
    }
    const l = leftText.toLowerCase();
    const r = rightText.toLowerCase();
    if (cmp.op === "<>") return l !== r;
    if (cmp.op === "=") return l === r;
    return false;
  }
  const n = evalNum(book, sheet, s, trail);
  return n != null && n !== 0;
}

function sumRange(book: WorkBook, range: HourRange, trail: HourTrail): number {
  let total = 0;
  for (let row = range.r1; row <= range.r2; row += 1) {
    for (let col = range.c1; col <= range.c2; col += 1) {
      total += readTemplateHour(book, range.sheet, row, col, trail.depth + 1, trail.seen);
    }
  }
  return total;
}

function evalNum(book: WorkBook, sheet: WorkSheet, expr: string, trail: HourTrail): number | null {
  if (trail.depth > 8) return null;
  const s = unwrapParens(stripFormula(expr));
  if (!s) return null;
  const arithmetic = arithmeticHours(s);
  if (arithmetic != null) return arithmetic;
  const call = topCall(s);
  if (call) {
    const argNum = (index: number) => evalNum(book, sheet, call.args[index] ?? "", trail);
    if (call.name === "SUM") {
      let total = 0;
      for (const arg of call.args) {
        const range = parseHourRange(book, sheet, arg);
        if (range) total += sumRange(book, range, trail);
        else total += evalNum(book, sheet, arg, trail) ?? 0;
      }
      return total;
    }
    if (call.name === "IF") {
      const cond = evalBool(book, sheet, call.args[0] ?? "", trail);
      const branch = cond ? call.args[1] : call.args[2];
      if (branch == null || branch.trim() === "") return cond ? null : 0;
      return evalNum(book, sheet, branch, trail);
    }
    if (call.name === "IFERROR") {
      const first = evalNum(book, sheet, call.args[0] ?? "", trail);
      if (first != null && Number.isFinite(first)) return first;
      return evalNum(book, sheet, call.args[1] ?? "0", trail);
    }
    if (call.name === "INDIRECT") {
      const addr = evalText(book, sheet, call.args[0] ?? "", trail).trim();
      if (!addr) return 0;
      return evalNum(book, sheet, addr, { depth: trail.depth + 1, seen: trail.seen });
    }
    if (call.name === "ROUND") {
      const n = argNum(0);
      if (n == null) return null;
      const digits = Math.trunc(argNum(1) ?? 0);
      const scale = 10 ** Math.min(8, Math.max(-8, digits));
      return Math.round(n * scale) / scale;
    }
    if (call.name === "ABS") {
      const n = argNum(0);
      return n == null ? null : Math.abs(n);
    }
    if (call.name === "INT") {
      const n = argNum(0);
      return n == null ? null : Math.trunc(n);
    }
    if (call.name === "N" || call.name === "VALUE") {
      const n = argNum(0);
      return n ?? 0;
    }
    return null;
  }
  const ref = parseHourRef(book, sheet, s);
  if (ref) return readTemplateHour(book, ref.sheet, ref.row, ref.col, trail.depth + 1, trail.seen);
  if (s.startsWith("-") && s.trim().length > 1) {
    const n = evalNum(book, sheet, s.slice(1), trail);
    return n == null ? null : -n;
  }
  if (s.startsWith("+") && s.trim().length > 1) return evalNum(book, sheet, s.slice(1), trail);
  for (const ops of [["+", "-"], ["*", "/"]] as const) {
    const split = splitOuter(s, ops);
    if (!split) continue;
    const left = evalNum(book, sheet, split.left, trail);
    const right = evalNum(book, sheet, split.right, trail);
    if (left == null || right == null) return null;
    if (split.op === "+") return left + right;
    if (split.op === "-") return left - right;
    if (split.op === "*") return left * right;
    if (split.op === "/" && right !== 0) return left / right;
    return null;
  }
  return finiteNumber(s);
}

function evalTemplateFormula(book: WorkBook, sheet: WorkSheet, formula: string, depth: number, seen: Set<string>): number | null {
  if (depth > 8) return null;
  return evalNum(book, sheet, formula, { depth, seen });
}

/**
 * One template hour cell. A cached number above 0 wins.
 * A missing cache, or a cached 0, is read from the formula: a cell reference,
 * a sum, or IF / INDIRECT. A text label in row 1 uses the number in row 2.
 */
function readTemplateHour(book: WorkBook, sheet: WorkSheet, row: number, col: number, depth: number, seen?: Set<string>): number {
  const trail = seen ?? new Set<string>();
  const cell = sheet.cell(row, col);
  const cached = finiteNumber(cell.v);
  if (cached != null && cached > 0) return cached;
  const key = hourKey(sheet, row, col);
  let resolved: number | null = null;
  if (cell.f && !trail.has(key)) {
    trail.add(key);
    try {
      resolved = evalTemplateFormula(book, sheet, cell.f, depth, trail);
    } finally {
      trail.delete(key);
    }
  }
  if (resolved != null && resolved > 0) return resolved;
  if (row === 1 && !cell.f && cached == null && typeof cell.v === "string" && cell.v.trim()) {
    const below = finiteNumber(sheet.cell(2, col).v);
    if (below != null) return below;
  }
  if (cached != null && cached >= 0) return cached;
  if (resolved != null && resolved >= 0) return resolved;
  return 0;
}

/** A cached error (#VALUE! and the rest). The formula is not recomputed. */
export function cellIsError(cell: WorkCell): boolean {
  if (cell.t === "e") return true;
  return typeof cell.v === "string" && cell.v.trim().startsWith("#");
}

/**
 * Cached `<v>` only. Errors and blanks are null. Dollars and commas in a
 * numeric string are ignored. The formula is not evaluated.
 */
export function cachedNumber(cell: WorkCell): number | null {
  if (cellIsError(cell)) return null;
  return finiteNumber(cell.v);
}

const TAB_HOUR_ROWS = [
  { row: 16, label: "engineering hours", code: "eng" },
  { row: 17, label: "shop hours", code: "shop" },
  { row: 18, label: "field hours", code: "su_db" },
] as const;

/** A label anywhere on the row except column I. A blank row is not a mismatch. */
function hourLabelOk(sheet: WorkSheet, row: number, label: string): boolean {
  const want = foldLabel(label);
  const last = Math.min(Math.max(sheet.maxCol, 12), 40);
  let saw = false;
  for (let col = 1; col <= last; col += 1) {
    if (col === colIndex("I")) continue;
    const text = foldLabel(asText(sheet.cell(row, col)));
    if (!text) continue;
    saw = true;
    if (text === want) return true;
  }
  return !saw;
}

export type TabCache = {
  unitPrice: number | null;
  priceUnset: boolean;
  hoursUnset: boolean;
  templateHours: TemplateHours[];
  i6Mismatch: boolean;
  hoursMismatch: boolean;
  commitSkip: boolean;
};

/**
 * One assembly tab. Price is cached I6. Hours are cached I16, I17, and I18.
 * Field hours stay on SU/DB. Row 1 DA–DH and the member sums are checks only.
 */
export function tabCache(sheet: WorkSheet, memberPrice: number, memberHours: number): TabCache {
  const price = cachedNumber(sheet.cell(RAW_MATERIAL_ROW, colIndex(RAW_MATERIAL_COL)));
  const priceUnset = price == null;
  const values: Record<string, number> = {};
  let hoursUnset = false;
  let labelMismatch = false;
  for (const item of TAB_HOUR_ROWS) {
    const cached = cachedNumber(sheet.cell(item.row, colIndex("I")));
    if (cached == null) hoursUnset = true;
    else values[item.code] = cached;
    if (!hourLabelOk(sheet, item.row, item.label)) labelMismatch = true;
  }
  const templateHours = STANDARD_HOUR_TYPES.map((type) => ({
    code: type.code,
    column: type.sourceColumn,
    hours: hoursFromCell(values[type.code] ?? 0),
  }));
  const reviewPairs = [
    { col: "DA", code: "eng" },
    { col: "DC", code: "shop" },
    { col: "DD", code: "su_db" },
  ];
  let reviewMismatch = false;
  for (const pair of reviewPairs) {
    const cached = cachedNumber(sheet.cell(1, colIndex(pair.col)));
    const got = values[pair.code];
    if (cached == null || got == null) continue;
    if (Math.abs(cached - got) > HOURS_TOLERANCE) reviewMismatch = true;
  }
  const shop = values.shop;
  const memberHourMismatch = shop != null && Math.abs(memberHours - shop) > HOURS_TOLERANCE;
  const i6Mismatch = price != null && Math.abs(memberPrice - price) > MONEY_TOLERANCE;
  const hoursMismatch = labelMismatch || reviewMismatch || memberHourMismatch;
  return {
    unitPrice: price,
    priceUnset,
    hoursUnset,
    templateHours,
    i6Mismatch,
    hoursMismatch,
    commitSkip: priceUnset || hoursUnset,
  };
}

/** Text in H6, or in I5 when H6 is blank. Synthetic sheets label H6 "Raw material". */
export function rawMaterialLabel(sheet: WorkSheet): string {
  const beside = asText(sheet.cell(RAW_MATERIAL_ROW, colIndex("H")));
  if (beside) return beside;
  return asText(sheet.cell(RAW_MATERIAL_ROW - 1, colIndex(RAW_MATERIAL_COL)));
}

/**
 * The price stored for an assembly. Cached I6 only. An error or a missing
 * cache is null. Rows under I6 are add-ons and are not added.
 */
export function assemblyUnitPrice(sheet: WorkSheet): number | null {
  return cachedNumber(sheet.cell(RAW_MATERIAL_ROW, colIndex(RAW_MATERIAL_COL)));
}

/** Cached I16 Engineering, I17 Shop, and I18 Field. Other hour types stay 0. */
export function sheetTemplateHours(sheet: WorkSheet, _book?: WorkBook): TemplateHours[] {
  return tabCache(sheet, 0, 0).templateHours;
}

/**
 * A section title copied onto a template tab, such as BUILD MASTER.
 * An empty assembly whose code still has a digit, such as ASM-06, stays.
 */
export function headerAssembly(asm: { code: string; members: readonly unknown[]; listedZero: number; unresolved: number; material: number; hours: number; templateHours: readonly { hours: number }[] }): boolean {
  if (asm.code.replace(/\u00a0/g, " ").trim().toLowerCase() === "build master") return true;
  return (
    !/\d/.test(asm.code) &&
    asm.members.length === 0 &&
    asm.listedZero === 0 &&
    asm.unresolved === 0 &&
    asm.material === 0 &&
    asm.hours === 0 &&
    asm.templateHours.every((row) => !(row.hours > 0))
  );
}

function readList(sheet: WorkSheet, columns: ListColumns, chars: readonly string[]): Listed[] {
  const c = {
    manufacturer: colIndex(columns.manufacturer),
    partNumber: colIndex(columns.partNumber),
    description: colIndex(columns.description),
    priceDate: colIndex(columns.priceDate),
    supplier: colIndex(columns.supplier),
    price: colIndex(columns.price),
    hours: colIndex(columns.hours),
  };
  const headerRow = listHeaderRow(sheet, c.partNumber);
  const header = foldLabel(asText(sheet.cell(headerRow, c.partNumber)));
  const out: Listed[] = [];
  const last = Math.min(sheet.maxRow, ESTIMATING_MAX_ROWS);
  for (let r = headerRow + 1; r <= last; r += 1) {
    const display = asText(sheet.cell(r, c.partNumber));
    if (!display) continue;
    if (header && foldLabel(display) === header) continue;
    const normalized = normalizePart(display, chars);
    const key = partKey(normalized);
    if (!key) continue;
    out.push({
      key,
      partNumber: display,
      description: stripWrappingQuotes(asText(sheet.cell(r, c.description))),
      manufacturer: asText(sheet.cell(r, c.manufacturer)),
      vendor: asText(sheet.cell(r, c.supplier)),
      price: listMeasure(sheet.cell(r, c.price)),
      hours: listMeasure(sheet.cell(r, c.hours)),
      priceDate: asDate(sheet.cell(r, c.priceDate)),
      hidden: sheet.hiddenRows?.has(r) ?? false,
    });
  }
  return out;
}

function modeDate(rows: Listed[]): string | null {
  const counts = new Map<string, number>();
  for (const row of rows) {
    if (!row.priceDate) continue;
    counts.set(row.priceDate, (counts.get(row.priceDate) ?? 0) + 1);
  }
  let best: string | null = null;
  let n = 0;
  for (const [date, count] of counts) {
    if (count > n || (count === n && best && date > best)) {
      best = date;
      n = count;
    }
  }
  return best;
}

function close(a: number | null, b: number): boolean {
  if (a == null) return false;
  return Math.abs(a - b) <= 0.0001;
}

function catalogAction(row: Listed, existing: ExistingPart | undefined): PartAction {
  if (!existing || existing.isAssembly) return "insert";
  const same =
    close(row.price, existing.unitCost) &&
    close(row.hours ?? 0, existing.laborHours) &&
    row.description.trim() === existing.description.trim() &&
    row.manufacturer.trim() === existing.manufacturer.trim() &&
    row.vendor.trim() === existing.vendor.trim();
  return same ? "unchanged" : "update";
}

function within(computed: number, book: number | null, tol: number): { diff: number | null; ok: boolean | null } {
  if (book == null) return { diff: null, ok: null };
  const diff = computed - book;
  const limit = Math.max(tol, Math.abs(book) * RELATIVE_TOLERANCE);
  return { diff, ok: Math.abs(diff) <= limit };
}

function bump(issues: Map<string, number>, type: string, n = 1) {
  issues.set(type, (issues.get(type) ?? 0) + n);
}

export function buildEstimate(book: WorkBook, input: EstimatingMapping, existing: ExistingPart[]): EstimateModel {
  const mapping: EstimatingMapping = {
    ...emptyMapping(),
    ...input,
    catalogs: normalizeCatalogs(input.catalogs),
    fallbackColumns: { ...PREFERRED_COLUMNS, ...input.fallbackColumns },
    rateKinds: { ...input.rateKinds },
    unresolved: { ...input.unresolved },
    sheetNames: { ...input.sheetNames },
  };
  mapping.lineBlockLimit = lineBlockLimitOf(mapping.lineBlockLimit);
  mapping.assemblyPartConflict = assemblyConflictOf(input.assemblyPartConflict);
  const issues = new Map<string, number>();
  if (book.sheets.length > ESTIMATING_MAX_SHEETS) bump(issues, "too_many_sheets");
  const shapes = book.sheets.map((sheet) => assemblyShape(sheet));
  let substitutes: string[] = [];
  for (let i = 0; i < book.sheets.length && !substitutes.length; i += 1) {
    if (shapes[i] !== "assembly") continue;
    const sheet = book.sheets[i];
    const blocks = discoverLineBlocks(sheet, mapping.lineBlockLimit);
    const last = Math.min(sheet.maxRow, mapping.lineBlockLimit);
    for (let row = FIRST_LINE_ROW; row <= last; row += 1) {
      const line = classifyLine(sheet, row, blocks);
      if (line.chars.length) {
        substitutes = line.chars;
        break;
      }
    }
  }
  const reserved = new Set(
    [
      ...mapping.catalogs.map((slot) => slot.sheet),
      mapping.preferredSheet,
      mapping.fallbackSheet,
      mapping.summarySheet,
      mapping.ratesSheet,
      mapping.customerSheet,
    ].filter((n): n is number => n != null),
  );
  const byKey = new Map<string, ExistingPart>();
  for (const part of [...existing].sort((a, b) => a.id - b.id)) {
    const key = partKey(normalizePart(part.partNumber, substitutes));
    if (key && !byKey.has(key)) byKey.set(key, part);
  }
  const plainExisting: PartCandidate[] = existing
    .filter((part) => !part.isAssembly)
    .map((part) => ({
      id: part.id,
      partNumber: part.partNumber,
      manufacturer: part.manufacturer,
      unitCost: part.unitCost,
      isAssembly: false,
      active: true,
    }));
  const matchIndex = partMatchIndex(plainExisting);
  const byId = new Map(existing.map((part) => [part.id, part]));
  const ambiguous: EstimateModel["ambiguous"] = [];
  const seenAmbiguous = new Set<string>();
  const noteAmbiguous = (partNumber: string, key: string) => {
    const id = partMatchKey(partNumber);
    if (!id || seenAmbiguous.has(id)) return;
    seenAmbiguous.add(id);
    ambiguous.push({ partNumber, key });
    bump(issues, "ambiguous_match");
  };
  const actionFor = (row: Listed): PartAction => {
    const found = chooseIndexedMatch(matchIndex, { partNumber: row.partNumber, manufacturer: row.manufacturer });
    if (found.status === "ambiguous") {
      noteAmbiguous(row.partNumber, row.key);
      return "unchanged";
    }
    if (found.status === "one" && (row.price == null || row.price === 0) && found.part.unitCost > 0) return "unchanged";
    const known = found.status === "one" ? byId.get(found.part.id) : byKey.get(row.key);
    return catalogAction(row, known && !known.isAssembly ? known : undefined);
  };

  const preferredSheet = mapping.preferredSheet != null ? book.sheets[mapping.preferredSheet] : undefined;
  const fallbackSheet = mapping.fallbackSheet != null ? book.sheets[mapping.fallbackSheet] : undefined;
  const preferredListed = preferredSheet ? readList(preferredSheet, PREFERRED_COLUMNS, substitutes) : [];
  const fallbackListed = fallbackSheet ? readList(fallbackSheet, mapping.fallbackColumns, substitutes) : [];
  if (preferredSheet && preferredSheet.maxRow > ESTIMATING_MAX_ROWS) bump(issues, "too_large");
  if (fallbackSheet && fallbackSheet.maxRow > ESTIMATING_MAX_ROWS) bump(issues, "too_large");

  const duplicates: EstimateModel["duplicates"] = [];
  const takeFirst = (rows: Listed[], list: ListName): Map<string, Listed> => {
    const into = new Map<string, Listed>();
    const extra = new Map<string, number>();
    for (const row of rows) {
      if (into.has(row.key)) {
        extra.set(row.key, (extra.get(row.key) ?? 1) + 1);
        continue;
      }
      into.set(row.key, row);
    }
    for (const [key, count] of extra) duplicates.push({ list, key, count });
    return into;
  };
  const preferredMap = takeFirst(preferredListed, "preferred");
  const fallbackMap = takeFirst(fallbackListed, "fallback");
  const catalogListed = new Map<NamedCatalogName, Listed[]>();
  const catalogMaps = new Map<NamedCatalogName, Map<string, Listed>>();
  for (const slot of mapping.catalogs) {
    const sheet = slot.sheet != null ? book.sheets[slot.sheet] : undefined;
    const listed = sheet ? readList(sheet, PREFERRED_COLUMNS, substitutes) : [];
    if (sheet && sheet.maxRow > ESTIMATING_MAX_ROWS) bump(issues, "too_large");
    catalogListed.set(slot.name, listed);
    catalogMaps.set(slot.name, takeFirst(listed, slot.name));
  }

  const toCatalog = (row: Listed, list: ListName, action: PartAction): CatalogRow => ({ ...row, action, list });
  const preferred: CatalogRow[] = [];
  for (const row of preferredMap.values()) preferred.push(toCatalog(row, "preferred", actionFor(row)));
  const fallback: CatalogRow[] = [];
  for (const row of fallbackMap.values()) {
    const action = preferredMap.has(row.key) ? "superseded" : actionFor(row);
    fallback.push(toCatalog(row, "fallback", action));
  }
  const catalogs: NamedCatalog[] = mapping.catalogs.map((slot) => {
    const rows: CatalogRow[] = [];
    for (const row of catalogMaps.get(slot.name)?.values() ?? []) {
      rows.push(toCatalog(row, slot.name, actionFor(row)));
    }
    return { name: slot.name, sheet: slot.sheet, rows };
  });
  type PriceHit = { row: Listed; name: ListName };
  const priceByMatch = new Map<string, PriceHit[]>();
  const notePrice = (row: Listed, name: ListName) => {
    const id = partMatchKey(row.partNumber);
    if (!id) return;
    const list = priceByMatch.get(id) ?? [];
    list.push({ row, name });
    priceByMatch.set(id, list);
  };
  for (const name of NAMED_CATALOGS) {
    for (const row of catalogMaps.get(name)?.values() ?? []) notePrice(row, name);
  }
  for (const row of preferredMap.values()) notePrice(row, "preferred");
  for (const row of fallbackMap.values()) notePrice(row, "fallback");

  const missingPrices: EstimateModel["missingPrices"] = [];
  for (const row of [...preferred, ...fallback, ...catalogs.flatMap((catalog) => catalog.rows)]) {
    if (row.action === "duplicate" || row.action === "superseded") continue;
    if (row.price == null) missingPrices.push({ list: row.list, key: row.key, partNumber: row.partNumber });
  }

  const summary = new Map<string, string>();
  const addSummary = (rawKey: string, rawText: string) => {
    const key = partMatchKey(rawKey);
    const text = rawText.trim();
    if (!key || !text || summary.has(key)) return;
    summary.set(key, text);
  };
  const readSummaryIndex = (sheet: WorkSheet) => {
    const last = Math.min(sheet.maxRow, ESTIMATING_MAX_ROWS);
    for (let r = 1; r <= last; r += 1) addSummary(summaryText(sheet.cell(r, 1)), summaryText(sheet.cell(r, 3)));
  };
  /**
   * GVOSS is a named catalog, so it is not chosen as the summary sheet.
   * Column D is the template description. Column A is the tab name when the
   * part number is not the tab. A blank description does not occupy the key.
   */
  const readGvossSummary = (sheet: WorkSheet) => {
    const last = Math.min(sheet.maxRow, ESTIMATING_MAX_ROWS);
    const partCol = colIndex("C");
    const descCol = colIndex("D");
    for (let r = 1; r <= last; r += 1) {
      const name = summaryText(sheet.cell(r, 1));
      const part = summaryText(sheet.cell(r, partCol));
      const desc = summaryText(sheet.cell(r, descCol));
      if (desc) {
        addSummary(name, desc);
        addSummary(part, desc);
      } else if (name) addSummary(name, part);
    }
  };
  const gvossIndex = mapping.catalogs.find((slot) => slot.name === "GVOSS All Templates")?.sheet ?? null;
  const summarySheet = mapping.summarySheet != null ? book.sheets[mapping.summarySheet] : undefined;
  if (summarySheet && mapping.summarySheet !== gvossIndex) readSummaryIndex(summarySheet);
  const gvossSheet = gvossIndex != null ? book.sheets[gvossIndex] : undefined;
  if (gvossSheet) readGvossSummary(gvossSheet);

  const assemblies: AssemblyBuild[] = [];
  const unrecognized: number[] = [];
  const assemblyMiss = emptyAssemblyMiss();
  const unresolvedMap = new Map<string, UnresolvedItem>();
  let listedZero = 0;
  let specialPricing = 0;
  let customerSupplied = 0;
  let hiddenRows = 0;
  const listedRows = [...preferredListed, ...fallbackListed];
  for (const name of NAMED_CATALOGS) listedRows.push(...(catalogListed.get(name) ?? []));
  for (const row of listedRows) if (row.hidden) hiddenRows += 1;

  book.sheets.forEach((sheet, index) => {
    if (reserved.has(index)) return;
    if (shapes[index] === "unrecognized") {
      unrecognized.push(index);
      noteAssemblyMiss(assemblyMiss, sheet);
      return;
    }
    if (shapes[index] !== "assembly") return;
    const code = sheetCode(sheet.name);
    const description = assemblyDescription(summary.get(partMatchKey(code)) ?? "", sheet);
    const members: MemberLine[] = [];
    let zeros = 0;
    let unresolvedHere = 0;
    let material = 0;
    let hours = 0;
    const blocks = discoverLineBlocks(sheet, mapping.lineBlockLimit);
    const last = Math.min(sheet.maxRow, mapping.lineBlockLimit);
    for (let r = FIRST_LINE_ROW; r <= last; r += 1) {
      const line = classifyLine(sheet, r, blocks);
      if (line.kind !== "part" && line.kind !== "zero") continue;
      const display = asText(sheet.cell(r, colIndex("C")));
      const fromSheet = lTypeDescription(
        display,
        asText(sheet.cell(r, colIndex("D"))),
        summaryText(sheet.cell(r, colIndex("A"))),
        summaryText(sheet.cell(r, colIndex("E"))),
        asText(sheet.cell(r, colIndex("B"))),
      );
      const withSheet = (current: string, partNumber: string) => {
        if (!fromSheet) return current;
        const cur = current.trim();
        if (!cur || cur === "L" || descriptionMatchesPart(cur, partNumber)) return fromSheet;
        return current;
      };
      const normalized = normalizePart(display, line.chars.length ? line.chars : substitutes);
      const key = partKey(normalized);
      if (!key) continue;
      if (line.kind === "zero") {
        zeros += 1;
        listedZero += 1;
        continue;
      }
      const qty = listMeasure(sheet.cell(r, colIndex("B"))) ?? 0;
      if (!(qty > 0)) continue;
      const flagged = (cell: WorkCell) => (cell.f ? flagSet(cell.v as CellValue) : flagSet(rawValue(cell)));
      const forceFallback = flagged(sheet.cell(r, colIndex("G")));
      const supplied = flagged(sheet.cell(r, colIndex("D")));
      const special = flagged(sheet.cell(r, colIndex("F")));
      if (special) specialPricing += 1;
      if (supplied) customerSupplied += 1;
      const preferredHit = preferredMap.get(key);
      const fallbackHit = fallbackMap.get(key);
      const matched = priceByMatch.get(partMatchKey(normalized)) ?? [];
      const pricedHit = matched.find((hit) => (hit.row.price ?? 0) > 0);
      let namedHit: { row: Listed; name: NamedCatalogName } | undefined;
      if (!forceFallback) {
        for (const name of NAMED_CATALOGS) {
          const row = matched.find((hit) => hit.name === name)?.row ?? catalogMaps.get(name)?.get(key);
          if (!row) continue;
          namedHit = { row, name };
          if ((row.price ?? 0) > 0) break;
        }
      }
      const hit = forceFallback
        ? fallbackHit ?? matched.find((item) => item.name === "fallback")?.row
        : (pricedHit && (pricedHit.row.price ?? 0) > 0 ? pricedHit.row : undefined) ?? namedHit?.row ?? preferredHit ?? fallbackHit;
      const manualPart = asText(sheet.cell(r, colIndex("AD")));
      const manualDescription = stripWrappingQuotes(asText(sheet.cell(r, colIndex("AE"))));
      if (!hit) {
        unresolvedHere += 1;
        const decision = mapping.unresolved[key] ?? "skip";
        const prev = unresolvedMap.get(key);
        if (prev) prev.sheets += 1;
        else {
          unresolvedMap.set(key, {
            key,
            partNumber: display,
            sheets: 1,
            manualPart,
            manualDescription,
            decision,
          });
        }
        if (decision !== "create" || !manualPart.trim()) continue;
        const manualKey = partKey(normalizePart(manualPart, line.chars.length ? line.chars : substitutes));
        if (!manualKey) continue;
        const existingPart = byKey.get(manualKey);
        members.push({
          key: manualKey,
          partNumber: manualPart.trim(),
          qty,
          customerSupplied: supplied,
          forceFallback,
          specialPricing: special,
          block: line.block,
          source: "manual",
          price: 0,
          hours: 0,
          description: withSheet(manualDescription || display, manualPart.trim()),
          sheetDescription: fromSheet || undefined,
          manufacturer: "",
          vendor: "",
          partId: existingPart && !existingPart.isAssembly ? existingPart.id : null,
        });
        continue;
      }
      const price = hit.price;
      const lineHours = hit.hours ?? 0;
      if (price == null) bump(issues, "missing_price");
      const source: MemberLine["source"] = forceFallback
        ? "fallback"
        : pricedHit?.name ?? namedHit?.name ?? (preferredHit ? "preferred" : "fallback");
      const dbMatch = chooseIndexedMatch(matchIndex, { partNumber: hit.partNumber, manufacturer: hit.manufacturer });
      if (dbMatch.status === "ambiguous") noteAmbiguous(hit.partNumber, key);
      const catalog = byKey.get(key);
      members.push({
        key,
        partNumber: hit.partNumber,
        qty,
        customerSupplied: supplied,
        forceFallback,
        specialPricing: special,
        block: line.block,
        source,
        price: price ?? 0,
        hours: lineHours,
        description: withSheet(hit.description, hit.partNumber),
        sheetDescription: fromSheet || undefined,
        manufacturer: hit.manufacturer,
        vendor: hit.vendor,
        partId: dbMatch.status === "one" ? dbMatch.part.id : catalog && !catalog.isAssembly ? catalog.id : null,
      });
      if (!supplied && price != null) material += qty * price;
      hours += qty * lineHours;
    }
    let bookMaterial: number | null = null;
    let bookHours: number | null = null;
    const seen = new Set<string>();
    for (let r = FIRST_LINE_ROW; r <= last; r += 1) {
      for (const col of [colIndex("M"), colIndex("Q")]) {
        const sum = parseSumRange(sheet.cell(r, col).f);
        if (!sum || sum.col !== col) continue;
        if (!sameBlock(sum.r1, sum.r2, blocks)) continue;
        const id = `${col}:${sum.r1}:${sum.r2}`;
        if (seen.has(id)) continue;
        seen.add(id);
        const cached = numericCache(sheet.cell(r, col));
        if (cached == null) continue;
        if (col === colIndex("M")) bookHours = (bookHours ?? 0) + cached;
        else bookMaterial = (bookMaterial ?? 0) + cached;
      }
    }
    const materialCmp = within(material, bookMaterial, MONEY_TOLERANCE);
    const hoursCmp = within(hours, bookHours, HOURS_TOLERANCE);
    const cached = tabCache(sheet, material, hours);
    if (cached.i6Mismatch) bump(issues, "I6_mismatch");
    if (cached.hoursMismatch) bump(issues, "Hours_mismatch");
    if (cached.commitSkip) bump(issues, "cached_unset");
    assemblies.push({
      sheetIndex: index,
      code,
      description,
      members,
      listedZero: zeros,
      unresolved: unresolvedHere,
      empty: members.length === 0,
      material,
      hours,
      bookMaterial,
      bookHours,
      materialDiff: materialCmp.diff,
      hoursDiff: hoursCmp.diff,
      materialOk: materialCmp.ok,
      hoursOk: hoursCmp.ok,
      unitPrice: cached.unitPrice,
      commitSkip: cached.commitSkip,
      templateHours: cached.templateHours,
    });
    const built = assemblies[assemblies.length - 1];
    if (built && headerAssembly(built)) assemblies.pop();
    else if (!description) bump(issues, "missing_summary");
  });

  const rates: RateRow[] = [];
  const ratesSheet = mapping.ratesSheet != null ? book.sheets[mapping.ratesSheet] : undefined;
  if (ratesSheet) {
    for (let r = RATE_FIRST_ROW; r <= RATE_LAST_ROW; r += 1) {
      const label = asText(ratesSheet.cell(r, 1));
      if (!label) continue;
      const value = asNumber(ratesSheet.cell(r, 2));
      if (value == null) {
        bump(issues, "rate_value");
        continue;
      }
      const suggested = suggestRateKind(value, ratesSheet.cell(r, 2).z);
      const chosen = mapping.rateKinds[String(r)];
      const kind = chosen === "rate" || chosen === "percent" || chosen === "multiplier" ? chosen : suggested;
      rates.push({ row: r, label, value, suggested, kind });
    }
  }

  const customerPrices: CustomerPriceRow[] = [];
  const customerSheet = mapping.customerSheet != null ? book.sheets[mapping.customerSheet] : undefined;
  if (customerSheet) {
    if (!mapping.customerId) bump(issues, "customer");
    const partCol = colIndex(mapping.customerPartColumn || "C");
    const header = Math.max(1, mapping.customerHeaderRow || 1);
    const last = Math.min(customerSheet.maxRow, ESTIMATING_MAX_ROWS);
    const seen = new Set<string>();
    for (let r = header + 1; r <= last; r += 1) {
      const display = asText(customerSheet.cell(r, partCol));
      if (!display) continue;
      const key = partKey(normalizePart(display, substitutes));
      if (!key || seen.has(key)) continue;
      seen.add(key);
      customerPrices.push({
        key,
        partNumber: display,
        raw: asNumber(customerSheet.cell(r, colIndex("AB"))) ?? 0,
        misc: asNumber(customerSheet.cell(r, colIndex("AC"))) ?? 0,
        markup: asNumber(customerSheet.cell(r, colIndex("AD"))) ?? 0,
      });
    }
  }

  let catalogDate: string | null = null;
  for (const name of NAMED_CATALOGS) {
    catalogDate = modeDate(catalogListed.get(name) ?? []);
    if (catalogDate) break;
  }
  const priceDate = mapping.priceDate || modeDate(preferredListed) || modeDate(fallbackListed) || catalogDate;
  mapping.priceDate = priceDate;
  mapping.sheetNames = namesFor(book, mapping);
  if (mapping.preferredSheet == null && !catalogMapped(mapping.catalogs)) bump(issues, "preferred_sheet");
  if (!priceDate) bump(issues, "price_date");

  const specialSlot = mapping.catalogs.find((slot) => slot.name === "SpecialPricing");
  const specialSheet = specialSlot?.sheet != null ? book.sheets[specialSlot.sheet] : undefined;
  if (specialSheet) {
    const headerRow = listHeaderRow(specialSheet, colIndex("C"));
    const header = foldLabel(asText(specialSheet.cell(headerRow, colIndex("I"))));
    if (header !== "shop hours") bump(issues, "shop_hours_header");
  }

  const catalogAt = new Map<number, NamedCatalogName>();
  for (const slot of mapping.catalogs) if (slot.sheet != null) catalogAt.set(slot.sheet, slot.name);
  const sheets: SheetCount[] = book.sheets.map((sheet, index) => {
    let role: SheetRole = "ignored";
    const catalog = catalogAt.get(index);
    if (catalog) role = "catalog";
    else if (index === mapping.preferredSheet) role = "preferred";
    else if (index === mapping.fallbackSheet) role = "fallback";
    else if (index === mapping.summarySheet) role = "summary";
    else if (index === mapping.ratesSheet) role = "rates";
    else if (index === mapping.customerSheet) role = "customer";
    else if (shapes[index] === "assembly") role = "assembly";
    else if (shapes[index] === "unrecognized") role = "unrecognized";
    return {
      index,
      name: sheet.name,
      role,
      catalog,
      rows: sheet.maxRow,
      cols: sheet.maxCol,
      hasTable: sheet.hasTable,
      hiddenRows: sheet.hiddenRows?.size ?? 0,
    };
  });

  const countAction = (rows: CatalogRow[], action: PartAction) => rows.filter((r) => r.action === action).length;
  const assemblyPartHits = countAssemblyPartHits(
    assemblies.map((asm) => asm.code),
    existing,
    [
      ...preferred.filter((row) => row.action === "insert").map((row) => row.partNumber),
      ...fallback.filter((row) => row.action === "insert").map((row) => row.partNumber),
      ...catalogs.flatMap((catalog) => catalog.rows.filter((row) => row.action === "insert").map((row) => row.partNumber)),
      ...assemblies.flatMap((asm) => asm.members.filter((member) => member.source === "manual").map((member) => member.partNumber)),
    ],
  );
  const catalogByName = new Map(catalogs.map((catalog) => [catalog.name, catalog.rows]));
  const tally = (name: NamedCatalogName) => {
    const rows = catalogByName.get(name) ?? [];
    return {
      insert: countAction(rows, "insert"),
      update: countAction(rows, "update"),
      unchanged: countAction(rows, "unchanged"),
      duplicate: duplicates.filter((row) => row.list === name).length,
    };
  };
  const partlist = tally("PARTLIST");
  const special = tally("SpecialPricing");
  const gvoss = tally("GVOSS All Templates");
  const issueList = [...issues.entries()].map(([type, count]) => ({ type, count }));
  return {
    mapping,
    substitutes,
    sheets,
    preferred,
    fallback,
    catalogs,
    assemblies,
    unrecognized,
    rates,
    customerPrices,
    unresolved: [...unresolvedMap.values()],
    duplicates,
    missingPrices,
    ambiguous,
    issues: issueList,
    counts: {
      sheets: sheets.length,
      assemblies: assemblies.length,
      unrecognized: unrecognized.length,
      ignored: sheets.filter((s) => s.role === "ignored").length,
      preferredNew: countAction(preferred, "insert"),
      preferredUpdated: countAction(preferred, "update"),
      preferredUnchanged: countAction(preferred, "unchanged"),
      preferredDuplicate: duplicates.filter((d) => d.list === "preferred").length,
      fallbackNew: countAction(fallback, "insert"),
      fallbackUpdated: countAction(fallback, "update"),
      fallbackUnchanged: countAction(fallback, "unchanged"),
      fallbackDuplicate: duplicates.filter((d) => d.list === "fallback").length,
      fallbackSuperseded: countAction(fallback, "superseded"),
      partlistNew: partlist.insert,
      partlistUpdated: partlist.update,
      partlistUnchanged: partlist.unchanged,
      partlistDuplicate: partlist.duplicate,
      specialPricingNew: special.insert,
      specialPricingUpdated: special.update,
      specialPricingUnchanged: special.unchanged,
      specialPricingDuplicate: special.duplicate,
      gvossNew: gvoss.insert,
      gvossUpdated: gvoss.update,
      gvossUnchanged: gvoss.unchanged,
      gvossDuplicate: gvoss.duplicate,
      unresolved: unresolvedMap.size,
      missingPrice: missingPrices.length,
      emptyAssemblies: assemblies.filter((a) => a.empty).length,
      listedZero,
      specialPricing,
      customerSupplied,
      customerPrices: customerPrices.length,
      rates: rates.length,
      hiddenRows,
      assemblyPartHits,
      priceChanges: assemblies.filter((asm) => {
        if (asm.unitPrice == null) return false;
        const prior = existing.find((part) => part.isAssembly && partMatchKey(part.partNumber) === partMatchKey(asm.code));
        return prior != null && Math.abs(prior.unitCost - asm.unitPrice) > MONEY_TOLERANCE;
      }).length,
      i6Mismatch: assemblies.filter((asm) => asm.unitPrice != null && Math.abs(asm.material - asm.unitPrice) > MONEY_TOLERANCE).length,
      hoursMismatch: issues.get("Hours_mismatch") ?? 0,
      assemblyMiss,
    },
  };
}

const AUDIT_TYPES = new Set([
  "unreadable",
  "too_large",
  "xlsb_formulas",
  "mapping",
  "forbidden",
  "not_found",
  "price_date",
  "customer",
  "conflict",
]);

export type AuditDetail = {
  sheets?: number;
  assemblies?: number;
  unrecognized?: number;
  partsNew?: number;
  partsUpdated?: number;
  partsUnchanged?: number;
  unresolved?: number;
  missingPrice?: number;
  duplicates?: number;
  emptyAssemblies?: number;
  rates?: number;
  customerPrices?: number;
  assembliesSkipped?: number;
  errorType?: string;
  phase?: string;
};

/** Log line: counts, the batch id, and an error type. Nothing from the workbook. */
export function auditText(batchId: number, detail: AuditDetail): string {
  const bits = [`batch=${Math.trunc(batchId)}`];
  const num = (name: string, value: number | undefined) => {
    if (value == null || !Number.isFinite(value)) return;
    bits.push(`${name}=${Math.trunc(value)}`);
  };
  num("sheets", detail.sheets);
  num("assemblies", detail.assemblies);
  num("unrecognized", detail.unrecognized);
  num("parts_new", detail.partsNew);
  num("parts_updated", detail.partsUpdated);
  num("parts_unchanged", detail.partsUnchanged);
  num("unresolved", detail.unresolved);
  num("missing_price", detail.missingPrice);
  num("duplicates", detail.duplicates);
  num("empty_assemblies", detail.emptyAssemblies);
  num("rates", detail.rates);
  num("customer_prices", detail.customerPrices);
  num("assemblies_skipped", detail.assembliesSkipped);
  if (detail.phase && /^[a-z_]{1,24}$/.test(detail.phase)) bits.push(`phase=${detail.phase}`);
  if (detail.errorType && AUDIT_TYPES.has(detail.errorType)) bits.push(`error_type=${detail.errorType}`);
  return bits.join(" ");
}

export function priceListRows(rows: CatalogRow[]): CatalogRow[] {
  return rows.filter((r) => (r.action === "insert" || r.action === "update") && r.price != null && Number.isFinite(r.price));
}

/** Named catalogs that already list this assembly code or part number. */
export function catalogsListingCode(model: EstimateModel, code: string): string[] {
  const stored = storedPartNumber(code);
  const key = partKey(normalizePart(code, model.substitutes));
  const names: string[] = [];
  for (const catalog of model.catalogs) {
    for (const row of catalog.rows) {
      if (row.action === "duplicate" || row.action === "superseded") continue;
      const sameKey = Boolean(key) && row.key === key;
      const sameNumber = Boolean(stored) && storedPartNumber(row.partNumber) === stored;
      if (!sameKey && !sameNumber) continue;
      names.push(catalog.name);
      break;
    }
  }
  return names;
}

/**
 * Every GVOSS row, including a blank price. A duplicate on the same sheet is
 * already collapsed. There is no row cap.
 */
export function gvossAssemblyRows(model: EstimateModel): CatalogRow[] {
  const catalog = model.catalogs.find((item) => item.name === "GVOSS All Templates");
  if (!catalog) return [];
  return catalog.rows.filter((row) => row.action !== "duplicate" && row.action !== "superseded" && row.partNumber.trim());
}

/** A commit stops for these. Everything else is shown and still imported. */
export function blockingIssue(model: EstimateModel): "mapping" | "price_date" | "customer" | "too_large" | "assembly_part" | null {
  const types = new Set(model.issues.map((issue) => issue.type));
  if ((model.mapping.preferredSheet == null && !catalogMapped(normalizeCatalogs(model.mapping.catalogs))) || types.has("preferred_sheet")) {
    return "mapping";
  }
  if (!model.mapping.priceDate || types.has("price_date")) return "price_date";
  if (model.mapping.customerSheet != null && !model.mapping.customerId) return "customer";
  if (types.has("too_large") || types.has("too_many_sheets")) return "too_large";
  if ((model.counts.assemblyPartHits ?? 0) > 0 && model.mapping.assemblyPartConflict === "stop") return "assembly_part";
  return null;
}

export type AssemblyPreview = Omit<AssemblyBuild, "members"> & { memberCount: number };

export type PartPreviewStatus = "new" | "updated" | "unchanged" | "duplicate" | "missing_price";

/** One priced line for the Parts tab. No catalog object and no sheet cells. */
export type PartPreviewRow = {
  list: string;
  partNumber: string;
  manufacturer: string;
  description: string;
  price: number | null;
  status: PartPreviewStatus;
};

export type PartPreviewFilter = "priced" | "duplicates" | "missing";

/**
 * The review screen's copy of a staged batch. Part catalogs and assembly
 * member lines stay on the server. Tab clicks page this, they do not re-read
 * the workbook.
 */
export type EstimatingReview = {
  mapping: EstimatingMapping;
  substitutes: string[];
  sheets: SheetCount[];
  assemblies: AssemblyPreview[];
  rates: RateRow[];
  customerPrices: CustomerPriceRow[];
  unresolved: UnresolvedItem[];
  duplicates: EstimateModel["duplicates"];
  missingPrices: EstimateModel["missingPrices"];
  ambiguous: EstimateModel["ambiguous"];
  issues: EstimateIssue[];
  counts: EstimateModel["counts"];
  parts: PartPreviewRow[];
};

function partPreviewStatus(row: CatalogRow): PartPreviewStatus {
  if (row.price == null) return "missing_price";
  if (row.action === "duplicate") return "duplicate";
  if (row.action === "update") return "updated";
  if (row.action === "unchanged" || row.action === "superseded") return "unchanged";
  return "new";
}

function partPreviewRow(row: CatalogRow): PartPreviewRow {
  return {
    list: row.list,
    partNumber: row.partNumber.slice(0, 120),
    manufacturer: row.manufacturer.slice(0, 80),
    description: row.description.slice(0, 200),
    price: row.price,
    status: partPreviewStatus(row),
  };
}

/** Drop member lines and catalog rows. Counts and the assembly header stay. */
export function reviewFromModel(model: EstimateModel): EstimatingReview {
  const parts: PartPreviewRow[] = [];
  for (const row of model.preferred) parts.push(partPreviewRow(row));
  for (const row of model.fallback) parts.push(partPreviewRow(row));
  for (const catalog of model.catalogs) for (const row of catalog.rows) parts.push(partPreviewRow(row));
  for (const dup of model.duplicates) {
    parts.push({
      list: dup.list,
      partNumber: dup.key.slice(0, 120),
      manufacturer: "",
      description: "",
      price: null,
      status: "duplicate",
    });
  }
  return {
    mapping: model.mapping,
    substitutes: model.substitutes,
    sheets: model.sheets,
    assemblies: model.assemblies.map(({ members, ...rest }) => ({
      sheetIndex: rest.sheetIndex,
      code: rest.code,
      description: rest.description.slice(0, 200),
      memberCount: members.length,
      listedZero: rest.listedZero,
      unresolved: rest.unresolved,
      empty: rest.empty,
      material: rest.material,
      hours: rest.hours,
      bookMaterial: rest.bookMaterial,
      bookHours: rest.bookHours,
      materialDiff: rest.materialDiff,
      hoursDiff: rest.hoursDiff,
      materialOk: rest.materialOk,
      hoursOk: rest.hoursOk,
      unitPrice: rest.unitPrice,
      commitSkip: rest.commitSkip,
      templateHours: rest.templateHours.map((hour) => ({ code: hour.code, column: hour.column, hours: hour.hours })),
    })),
    rates: model.rates,
    customerPrices: model.customerPrices,
    unresolved: model.unresolved,
    duplicates: model.duplicates,
    missingPrices: model.missingPrices,
    ambiguous: model.ambiguous,
    issues: model.issues,
    counts: model.counts,
    parts,
  };
}

/** What the preview screen needs. Full part rows stay on the server. */
export type EstimatingView = {
  mapping: EstimatingMapping;
  substitutes: string[];
  sheets: SheetCount[];
  assemblies: AssemblyPreview[];
  unrecognized: number[];
  rates: RateRow[];
  customerPrices: CustomerPriceRow[];
  customerPriceCount: number;
  unresolved: UnresolvedItem[];
  duplicates: EstimateModel["duplicates"];
  missingPrices: EstimateModel["missingPrices"];
  ambiguous: EstimateModel["ambiguous"];
  issues: EstimateIssue[];
  counts: EstimateModel["counts"];
  parts: PartPreviewRow[];
};

export function previewView(model: EstimateModel): EstimatingView {
  return previewPage(model, "Sheets", 0).view;
}

export type EstimatingPreviewPage = {
  view: EstimatingView;
  page: number;
  pageCount: number;
  pageSize: number;
  /** Rows that match the search, before this page is cut. */
  matchCount: number;
  tab: string;
  query: string;
  partFilter: PartPreviewFilter;
};

function pageWindow(total: number, page: number): { page: number; pageCount: number; start: number; end: number } {
  const size = ESTIMATING_PREVIEW_PAGE;
  const pageCount = Math.max(1, Math.ceil(total / size) || 1);
  const safe = Number.isFinite(page) ? Math.min(pageCount - 1, Math.max(0, Math.trunc(page))) : 0;
  return { page: safe, pageCount, start: safe * size, end: safe * size + size };
}

function includesQuery(query: string, ...parts: string[]): boolean {
  if (!query) return true;
  return parts.some((part) => part.toLowerCase().includes(query));
}

/**
 * One tab, one page, for the browser. Other tabs' rows are empty. Assembly
 * member lines and catalog rows are not copied onto the page.
 */
function isEstimateModel(model: EstimateModel | EstimatingReview): model is EstimateModel {
  return "preferred" in model && "catalogs" in model;
}

function countBag(counts: EstimateModel["counts"]): EstimateModel["counts"] {
  const sig: Record<string, number> = {};
  const entries = Object.entries(counts.assemblyMiss?.sig ?? {}).slice(0, 24);
  for (const [key, value] of entries) sig[key.slice(0, 40)] = Number(value) || 0;
  return {
    ...counts,
    assemblyMiss: {
      uMissing: counts.assemblyMiss?.uMissing ?? 0,
      uTemplate: counts.assemblyMiss?.uTemplate ?? 0,
      vwMatch: counts.assemblyMiss?.vwMatch ?? 0,
      refRow: counts.assemblyMiss?.refRow ?? 0,
      matchArg: counts.assemblyMiss?.matchArg ?? 0,
      sig,
    },
  };
}

function mappingForPage(
  mapping: EstimatingMapping,
  unresolvedKeys: readonly string[],
  rates: readonly RateRow[],
): EstimatingMapping {
  const unresolved: EstimatingMapping["unresolved"] = {};
  for (const key of unresolvedKeys) {
    const decision = mapping.unresolved[key];
    if (decision === "skip" || decision === "create") unresolved[key] = decision;
  }
  const rateKinds = { ...mapping.rateKinds };
  for (const rate of rates.slice(0, ESTIMATING_PREVIEW_PAGE)) {
    const key = String(rate.row);
    if (!rateKinds[key]) rateKinds[key] = rate.kind;
  }
  return {
    ...mapping,
    unresolved,
    rateKinds,
    sheetNames: mapping.sheetNames,
  };
}

export function previewPage(
  model: EstimateModel | EstimatingReview,
  tab: string,
  page: number,
  query = "",
  partFilter: PartPreviewFilter = "priced",
): EstimatingPreviewPage {
  const review = isEstimateModel(model) ? reviewFromModel(model) : model;
  const q = query.trim().toLowerCase().slice(0, 80);
  const assemblies = review.assemblies.filter((row) => includesQuery(q, row.code, row.description));
  const unresolved = review.unresolved.filter((row) => includesQuery(q, row.partNumber, row.manualPart, row.key));
  const customerPrices = review.customerPrices.filter((row) => includesQuery(q, row.partNumber, row.key));
  const duplicates = review.duplicates.filter((row) => includesQuery(q, row.key, row.list));
  const missingPrices = review.missingPrices.filter((row) => includesQuery(q, row.partNumber, row.key, row.list));
  const rates = review.rates.filter((row) => includesQuery(q, row.label));
  const sheets = review.sheets.filter((row) => includesQuery(q, row.name, row.role));
  const priced = review.parts.filter((row) => row.status === "new" || row.status === "updated" || row.status === "unchanged");
  const partRows = (partFilter === "duplicates"
    ? review.parts.filter((row) => row.status === "duplicate")
    : partFilter === "missing"
      ? review.parts.filter((row) => row.status === "missing_price")
      : priced
  ).filter((row) => includesQuery(q, row.partNumber, row.manufacturer, row.description, row.list));
  const total =
    tab === "Assemblies" || tab === "Reconciliation"
      ? assemblies.length
      : tab === "Unresolved"
        ? unresolved.length
        : tab === "Customer prices"
          ? customerPrices.length
          : tab === "Parts"
            ? partRows.length
            : tab === "Sheets"
              ? sheets.length
              : rates.length;
  const window = pageWindow(total, page);
  const slice = <T,>(rows: T[]): T[] => rows.slice(window.start, window.end);
  const unresolvedPage = tab === "Unresolved" ? slice(unresolved) : [];
  return {
    tab,
    query: q,
    partFilter,
    page: window.page,
    pageCount: window.pageCount,
    pageSize: ESTIMATING_PREVIEW_PAGE,
    matchCount: total,
    view: {
      mapping: mappingForPage(review.mapping, unresolvedPage.map((row) => row.key), review.rates),
      substitutes: review.substitutes.slice(0, 40),
      sheets: tab === "Sheets" ? slice(sheets) : [],
      assemblies: tab === "Assemblies" || tab === "Reconciliation" ? slice(assemblies) : [],
      unrecognized: [],
      rates: tab === "Rates" ? slice(rates) : [],
      customerPrices: tab === "Customer prices" ? slice(customerPrices) : [],
      customerPriceCount: review.customerPrices.length,
      unresolved: unresolvedPage,
      duplicates: tab === "Parts" && partFilter === "duplicates" ? slice(duplicates) : [],
      missingPrices: tab === "Parts" && partFilter === "missing" ? slice(missingPrices) : [],
      ambiguous: review.ambiguous.slice(0, ESTIMATING_PREVIEW_PAGE),
      issues: review.issues,
      counts: countBag(review.counts),
      parts: tab === "Parts" ? slice(partRows) : [],
    },
  };
}

/**
 * A commit that is already on the customer step, or finished, does not need the
 * workbook unless a customer was chosen and prices still have to be written.
 */
export function commitPhaseNeedsBook(phase: string, customerId: string | null | undefined): boolean {
  if (phase === "finish" || phase === "apply") return false;
  if (phase === "customers") return Boolean(customerId);
  return true;
}

/**
 * After rates, the same request keeps going through customers and list apply.
 * Stopping on the time budget there left the cursor at phase=customers offset 0
 * and the browser did not call commit again.
 */
export function commitBudgetStop(phase: string, step: number, elapsedMs: number, budgetMs: number): boolean {
  if (step <= 0) return false;
  if (phase === "customers" || phase === "apply" || phase === "finish") return false;
  return elapsedMs >= budgetMs;
}

/** Rates hands off to customers with a clean list cursor. `which` does not stay "catalog". */
export function commitAfterRates(): { phase: "customers"; which: "preferred"; catalogAt: 0; offset: 0 } {
  return { phase: "customers", which: "preferred", catalogAt: 0, offset: 0 };
}

/**
 * Lists activated during apply, last catalog first, so PARTLIST and the
 * preferred list keep the part's unit cost. GVOSS is index 0 when all three
 * named catalogs exist. `which` and `catalogAt` are not part of this order.
 */
export function applyListOrder(cursor: {
  preferredListId?: number | null;
  fallbackListId?: number | null;
  catalogListIds?: readonly (number | null | undefined)[] | null;
}): number[] {
  const catalogs = cursor.catalogListIds ?? [];
  const ids = [cursor.preferredListId, cursor.fallbackListId, catalogs[0], catalogs[1], catalogs[2]];
  const out: number[] = [];
  for (const id of ids) {
    const n = typeof id === "number" ? id : Number(id);
    if (Number.isInteger(n) && n > 0) out.push(n);
  }
  return out.reverse();
}

/**
 * Apply still has a list to activate. `which: "preferred"` and `catalogAt: 0`
 * are the handoff from rates. They stay that way for the whole apply phase
 * and do not mean the preferred list is finished or that the import is done.
 * `offset` is the index into `applyListOrder`.
 */
export function applyWorkRemains(cursor: {
  offset?: number;
  which?: string;
  catalogAt?: number;
  preferredListId?: number | null;
  fallbackListId?: number | null;
  catalogListIds?: readonly (number | null | undefined)[] | null;
}): boolean {
  const offset = Number(cursor.offset);
  const at = Number.isFinite(offset) && offset > 0 ? Math.floor(offset) : 0;
  return at < applyListOrder(cursor).length;
}

/** Sheets preview while a commit is still running. No workbook cells. */
export function committingPreview(input: {
  batchId: number;
  tab: string;
  page: number;
  query?: string;
  partFilter?: PartPreviewFilter;
  createdAt?: string;
  fileName?: string;
}) {
  return {
    batchId: input.batchId,
    status: "committing" as const,
    state: "committing" as const,
    createdAt: input.createdAt ?? "",
    fileName: input.fileName ?? "",
    needsReupload: false,
    tab: input.tab,
    query: input.query ?? "",
    partFilter: input.partFilter ?? "priced",
    view: null,
    page: 0,
    pageCount: 1,
    pageSize: ESTIMATING_PREVIEW_PAGE,
    matchCount: 0,
    customers: [] as { id: string; name: string }[],
    templates: [] as { id: number; name: string }[],
    ref: `WB-${input.batchId}-committing`,
  };
}

/** JSON the browser is allowed to receive. Shared object graphs are cut. */
export function previewJson(page: unknown, ref: string): { json: string; bytes: number } {
  const json = JSON.stringify(page);
  const bytes = Buffer.byteLength(json);
  if (bytes > PREVIEW_BYTE_CAP) {
    throw new Error(`This page is too large to open. Ref ${ref}.`);
  }
  return { json, bytes };
}

export function previewLogLine(input: {
  batchId: number;
  tab: string;
  page: number;
  status: string;
  ms: number;
  ref: string;
  bytes?: number;
}): string {
  const bytes = input.bytes == null ? "" : ` bytes=${input.bytes}`;
  return `estimating preview batch=${input.batchId} tab=${input.tab} page=${input.page} status=${input.status} ms=${input.ms} ref=${input.ref}${bytes}`;
}
