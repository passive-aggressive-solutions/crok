import * as XLSX from "xlsx";
import { knownSourceFormat } from "./ai-exclude.ts";
import { requireCleanUpload } from "./file-scan.ts";
import { assertZipWithinCaps, csvFromQboZip } from "./qbo-export-zip.ts";
import { looksLikeZip, SPREADSHEET_TOO_LARGE } from "./spreadsheet-zip.ts";
import { UNREADABLE_TABLE } from "./shared-import-meta.ts";
import {
  AcctError,
  createBill,
  createInvoice,
  ensureChart,
  fromCents,
  needEdit,
  postJournal,
  shopUserIds,
  type AcctViewer,
  type PostLine,
  type Query,
} from "./accounting-core.ts";

/**
 * Import framework. A file (CSV, TSV, XLSX/XLS, or QuickBooks Desktop IIF) is staged row by row,
 * its columns mapped to CROK fields (auto-mapped from header names other systems use; mappings
 * can be saved as templates), validated in a preview, then committed. Importers: chart of
 * accounts, vendors, customers, open AP, open AR and the opening trial balance (with a dry run).
 */

export const IMPORT_KINDS = ["accounts", "vendors", "customers", "open_ap", "open_ar", "opening_tb"] as const;
export type ImportKind = (typeof IMPORT_KINDS)[number];

export const SOURCE_FORMATS = {
  crok: "CROK / generic CSV",
  qbo: "QuickBooks Online",
  qbd: "QuickBooks Desktop (IIF or CSV)",
  xero: "Xero",
  sage: "Sage 50 / Intacct",
  freshbooks: "FreshBooks",
  wave: "Wave",
} as const;
export type SourceFormat = keyof typeof SOURCE_FORMATS;

export type Field = { key: string; label: string; required?: boolean; synonyms: string[] };

/** Target fields per importer, with the header names QuickBooks, Xero, Sage, FreshBooks and Wave use. */
export const FIELDS: Record<ImportKind, Field[]> = {
  accounts: [
    { key: "code", label: "Account number", synonyms: ["code", "number", "account number", "acct num", "accnum", "account code", "account no", "num", "account id"] },
    { key: "name", label: "Account name", required: true, synonyms: ["name", "account", "account name", "full name", "account title", "description"] },
    { key: "type", label: "Type", required: true, synonyms: ["type", "account type", "accnttype", "class", "category", "account category", "detail type"] },
  ],
  vendors: [
    { key: "name", label: "Vendor name", required: true, synonyms: ["name", "vendor", "vendor name", "supplier", "supplier name", "company", "company name", "display name", "contact name", "contactname"] },
    { key: "terms", label: "Terms", synonyms: ["terms", "payment terms", "due days", "bills due days"] },
    { key: "email", label: "Email", synonyms: ["email", "email address", "e-mail", "emailaddress"] },
    { key: "phone", label: "Phone", synonyms: ["phone", "phone number", "telephone", "main phone", "phone1"] },
    { key: "is1099", label: "1099 vendor", synonyms: ["1099", "track 1099", "eligible for 1099", "1099 tracking", "is 1099"] },
    { key: "taxId", label: "Tax ID", synonyms: ["tax id", "taxid", "ein", "ssn", "tax number", "business id no"] },
  ],
  customers: [
    { key: "name", label: "Customer name", required: true, synonyms: ["name", "customer", "customer name", "client", "client name", "company", "company name", "display name", "contact name", "contactname", "organization"] },
    { key: "terms", label: "Terms", synonyms: ["terms", "payment terms", "due days", "sales invoices due days"] },
    { key: "email", label: "Email", synonyms: ["email", "email address", "e-mail", "emailaddress"] },
    { key: "address", label: "Address", synonyms: ["address", "billing address", "bill to", "street", "billing street", "address line 1", "poaddressline1", "address 1"] },
    { key: "taxExempt", label: "Tax exempt", synonyms: ["tax exempt", "taxable", "tax status", "exempt", "sales tax exempt"] },
    { key: "certNo", label: "Exemption certificate", synonyms: ["exemption certificate", "resale number", "resale no", "tax exemption no", "exemption details", "certificate"] },
  ],
  open_ap: [
    { key: "party", label: "Vendor", required: true, synonyms: ["vendor", "supplier", "name", "payee", "contact", "contactname", "vendor name"] },
    { key: "number", label: "Bill number", synonyms: ["num", "number", "bill no", "bill number", "ref no", "reference", "invoice number", "invoice no", "doc no"] },
    { key: "date", label: "Bill date", required: true, synonyms: ["date", "bill date", "txn date", "invoice date", "transaction date", "issue date"] },
    { key: "due", label: "Due date", synonyms: ["due date", "due", "duedate"] },
    { key: "amount", label: "Open balance", required: true, synonyms: ["open balance", "balance", "amount due", "open amount", "balance due", "outstanding", "due amount", "amount"] },
    { key: "job", label: "Job number", synonyms: ["job", "project", "customer job", "job number", "project number", "tracking"] },
    { key: "memo", label: "Memo", synonyms: ["memo", "description", "notes", "memo description"] },
  ],
  open_ar: [
    { key: "party", label: "Customer", required: true, synonyms: ["customer", "client", "name", "contact", "contactname", "customer name", "customer job"] },
    { key: "number", label: "Invoice number", synonyms: ["num", "number", "invoice no", "invoice number", "invoice", "ref no", "reference", "doc no"] },
    { key: "date", label: "Invoice date", required: true, synonyms: ["date", "invoice date", "txn date", "transaction date", "issue date"] },
    { key: "due", label: "Due date", synonyms: ["due date", "due", "duedate"] },
    { key: "amount", label: "Open balance", required: true, synonyms: ["open balance", "balance", "amount due", "open amount", "balance due", "outstanding", "due amount", "amount"] },
    { key: "job", label: "Job number", synonyms: ["job", "project", "job number", "project number", "tracking"] },
    { key: "memo", label: "Memo", synonyms: ["memo", "description", "notes", "memo description"] },
  ],
  opening_tb: [
    { key: "account", label: "Account (number or name)", required: true, synonyms: ["account", "account name", "name", "code", "account code", "account number", "number", "gl account"] },
    { key: "debit", label: "Debit", synonyms: ["debit", "debits", "dr", "debit amount"] },
    { key: "credit", label: "Credit", synonyms: ["credit", "credits", "cr", "credit amount"] },
    { key: "balance", label: "Balance (debit +, credit −)", synonyms: ["balance", "net", "amount", "ending balance", "closing balance"] },
  ],
};

export type Mapping = Record<string, number | null>;

const norm = (s: unknown) => String(s ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");

/** "EmailAddress" and "email address" both become "email address". */
function words(s: string): string {
  return String(s ?? "")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/**
 * Exact header matches first, then a whole word or phrase.
 * A contained match used to treat EmailAddress as Address and AccountNumber as Account.
 */
export function autoMapFields(fields: Field[], headers: string[]): Mapping {
  const used = new Set<number>();
  const out: Mapping = {};
  for (const f of fields) out[f.key] = null;
  for (const f of fields) {
    const names = f.synonyms.map(norm);
    const idx = headers.findIndex((header, i) => {
      if (used.has(i)) return false;
      const h = norm(header);
      if (!h || !names.includes(h)) return false;
      // "Employee #" is an id column. Only a header that is exactly Employee maps to the person.
      if (h === "employee" && header.trim().toLowerCase() !== "employee") return false;
      return true;
    });
    if (idx >= 0) {
      out[f.key] = idx;
      used.add(idx);
    }
  }
  for (const f of fields) {
    if (out[f.key] != null) continue;
    const phrases = f.synonyms.map(words).filter((n) => n.length > 3);
    const idx = headers.findIndex((header, i) => {
      if (used.has(i)) return false;
      const h = words(header);
      if (!h) return false;
      return phrases.some((n) => {
        if (h !== n && !` ${h} `.includes(` ${n} `)) return false;
        if (n === "address" && /(^| )email( |$)/.test(h)) return false;
        if (n === "employee" && header.trim().toLowerCase() !== "employee") return false;
        return true;
      });
    });
    if (idx >= 0) {
      out[f.key] = idx;
      used.add(idx);
    }
  }
  return out;
}

export function autoMap(kind: ImportKind, headers: string[]): Mapping {
  return autoMapFields(FIELDS[kind], headers);
}

/* ---------- parsing ---------- */

/** RFC 4180 CSV (quotes, doubled quotes, newlines in quotes); delimiter , ; or tab. */
export function parseCsv(text: string, delimiter?: string): string[][] {
  const src = text.replace(/^\uFEFF/, "");
  const first = src.split(/\r?\n/, 1)[0] ?? "";
  const d = delimiter ?? ([",", "\t", ";"].map((c) => [c, first.split(c).length] as const).sort((a, b) => b[1] - a[1])[0][0]);
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c === '"' && src[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"' && cell === "") quoted = true;
    else if (c === d) { row.push(cell); cell = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && src[i + 1] === "\n") i++;
      row.push(cell); rows.push(row); row = []; cell = "";
    } else cell += c;
  }
  if (cell !== "" || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

const IIF_SECTION: Partial<Record<ImportKind, string>> = { accounts: "ACCNT", vendors: "VEND", customers: "CUST" };

/**
 * QuickBooks Desktop jobs are CUST names with a colon: Customer:Job.
 * Top-level customers stay on the customer import.
 */
function iifJobs(text: string): string[][] {
  const table = parseIifSection(text, "CUST");
  const headers = table[0].map((h) => h.trim().toLowerCase());
  const nameIdx = headers.findIndex((h) => h === "name");
  if (nameIdx < 0) throw new AcctError("This IIF customer list has no NAME column.");
  const out = [["Job number", "Name", "Client"]];
  for (const row of table.slice(1)) {
    const full = String(row[nameIdx] ?? "").trim();
    const colon = full.indexOf(":");
    if (colon <= 0) continue;
    const client = full.slice(0, colon).trim();
    const job = full.slice(colon + 1).trim();
    if (!client || !job) continue;
    out.push([job.slice(0, 40), job.slice(0, 200), client.slice(0, 200)]);
  }
  if (out.length === 1) throw new AcctError("This IIF file has no job sub-customers (Name like Customer:Job).");
  return out;
}

/** IIF sections outside the books: items and employees. */
const IIF_EXTRA: Record<string, string> = { items: "INVITEM", employees: "EMP" };

export const IIF_SECTION_NAMES = ["ACCNT", "VEND", "CUST", "INVITEM", "EMP"] as const;
export type IifSection = (typeof IIF_SECTION_NAMES)[number];

/** QuickBooks Desktop IIF: tab-delimited sections, "!ACCNT" header lines then "ACCNT" rows. */
export function parseIif(text: string, kind: ImportKind | string): string[][] {
  if (kind === "jobs") return iifJobs(text);
  const want = IIF_SECTION[kind as ImportKind] ?? IIF_EXTRA[kind];
  if (!want) throw new AcctError("IIF files carry accounts, vendors and customers. Use a report export (CSV or Excel) for open items and balances.");
  return parseIifSection(text, want as IifSection);
}

/** One IIF section, including INVITEM and EMP. The header row is first, without the bang column. */
export function parseIifSection(text: string, section: IifSection): string[][] {
  const want = section.toUpperCase();
  const lines = parseCsv(text, "\t");
  const head = lines.find((l) => l[0] === `!${want}`);
  if (!head) throw new AcctError(`This IIF file has no !${want} section.`);
  return [head.slice(1), ...lines.filter((l) => l[0] === want).map((l) => l.slice(1))];
}

/** C0 controls other than tab, CR, and LF. A lone ESC or NUL is noise, not a reason to reject the file. */
const STRAY_CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g;

function startsWithBytes(bytes: Uint8Array, sig: number[]): boolean {
  if (bytes.length < sig.length) return false;
  for (let i = 0; i < sig.length; i++) if (bytes[i] !== sig[i]) return false;
  return true;
}

/** Excel "Unicode Text" is UTF-16LE with a BOM. UTF-16BE carries the other BOM. */
function utf16Bom(bytes: Uint8Array): "utf-16le" | "utf-16be" | null {
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) return "utf-16le";
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) return "utf-16be";
  return null;
}

function nulCount(bytes: Uint8Array, limit: number): number {
  const n = Math.min(bytes.length, limit);
  let zeros = 0;
  for (let i = 0; i < n; i++) if (bytes[i] === 0) zeros++;
  return zeros;
}

/**
 * Zip, OLE (.xls), images, PDF, and other non-text files. A UTF-16 BOM is text:
 * its ASCII NULs belong to the encoding, not to a binary.
 */
function looksLikeBinary(bytes: Uint8Array): boolean {
  if (utf16Bom(bytes)) return false;
  if (looksLikeZip(bytes)) return true;
  if (startsWithBytes(bytes, [0xd0, 0xcf, 0x11, 0xe0])) return true;
  if (startsWithBytes(bytes, [0x25, 0x50, 0x44, 0x46])) return true;
  if (startsWithBytes(bytes, [0x89, 0x50, 0x4e, 0x47])) return true;
  if (startsWithBytes(bytes, [0xff, 0xd8, 0xff])) return true;
  if (startsWithBytes(bytes, [0x47, 0x49, 0x46, 0x38])) return true;
  if (
    bytes.length >= 12 &&
    startsWithBytes(bytes, [0x52, 0x49, 0x46, 0x46]) &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) return true;
  if (startsWithBytes(bytes, [0x49, 0x49, 0x2a, 0x00]) || startsWithBytes(bytes, [0x4d, 0x4d, 0x00, 0x2a])) return true;
  if (startsWithBytes(bytes, [0x1f, 0x8b])) return true;
  if (startsWithBytes(bytes, [0x7f, 0x45, 0x4c, 0x46])) return true;
  if (startsWithBytes(bytes, [0x52, 0x61, 0x72, 0x21])) return true;
  if (startsWithBytes(bytes, [0x37, 0x7a, 0xbc, 0xaf])) return true;
  if (bytes.length >= 10 && startsWithBytes(bytes, [0x42, 0x4d]) && bytes[6] === 0 && bytes[7] === 0 && bytes[8] === 0 && bytes[9] === 0) return true;
  if (startsWithBytes(bytes, [0x4d, 0x5a]) && nulCount(bytes, 64) > 0) return true;
  const sample = Math.min(bytes.length, 4096);
  const zeros = nulCount(bytes, sample);
  return zeros >= 4 && zeros * 8 >= sample;
}

/** Decode UTF-8 or a UTF-16 BOM, then drop stray C0 controls so a NUL never reaches jsonb. */
function decodeTableText(bytes: Uint8Array): string {
  if (looksLikeBinary(bytes)) throw new AcctError(UNREADABLE_TABLE);
  const text = new TextDecoder(utf16Bom(bytes) ?? "utf-8").decode(bytes);
  return text.replace(STRAY_CONTROL, "");
}

const HTML_TABLE = /<\s*(?:!?doctype|html|table|thead|tbody|tr|td|th)\b/i;

/** Excel "save as web page" is an HTML table with an .xls name. SheetJS reads that; the CSV parser does not. */
function looksLikeHtmlTable(bytes: Uint8Array): boolean {
  if (bytes.length === 0 || looksLikeBinary(bytes) || utf16Bom(bytes)) return false;
  const head = new TextDecoder("utf-8").decode(bytes.subarray(0, Math.min(bytes.length, 4096)));
  return HTML_TABLE.test(head);
}

/**
 * Some exporters write a CSV, TSV, or UTF-16 text file with an .xls name.
 * That is text. A PDF or image is not, even when every byte happens to be printable.
 */
function looksLikeTextTable(bytes: Uint8Array): boolean {
  if (bytes.length === 0 || looksLikeBinary(bytes) || looksLikeHtmlTable(bytes)) return false;
  if (utf16Bom(bytes)) return true;
  const n = Math.min(bytes.length, 4096);
  for (let i = 0; i < n; i++) {
    const b = bytes[i];
    if (b === 9 || b === 10 || b === 13 || (b >= 32 && b <= 126) || b >= 128) continue;
    return false;
  }
  const head = new TextDecoder("utf-8").decode(bytes.subarray(0, Math.min(bytes.length, 512)));
  const first = head.split(/\r?\n/, 1)[0] ?? "";
  if (/[,;\t]/.test(first)) return true;
  return /[\r\n]/.test(head) && /[A-Za-z0-9]/.test(head);
}

const OLE2_MAGIC = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];

/** Read an uploaded file into rows of text cells. A QBO "Export data" zip is accepted as-is. */
export function readTable(filename: string, bytes: Uint8Array, kind: ImportKind | string): string[][] {
  const ext = (filename.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1] ?? "");
  if (ext === "xlsx" || ext === "xls" || ext === "xlsm" || ext === "ods") {
    try {
      const htmlXls = ext === "xls" && looksLikeHtmlTable(bytes);
      if (ext === "xls" && !htmlXls && looksLikeTextTable(bytes)) return parseCsv(decodeTableText(bytes));
      if (!htmlXls && ext === "xls") {
        if (!startsWithBytes(bytes, OLE2_MAGIC)) throw new AcctError(UNREADABLE_TABLE);
      } else if (!htmlXls && !looksLikeZip(bytes)) {
        throw new AcctError(UNREADABLE_TABLE);
      } else if (!htmlXls) {
        try {
          assertZipWithinCaps(bytes);
        } catch (err) {
          if (err instanceof Error && /too large to import/.test(err.message)) throw new AcctError(SPREADSHEET_TOO_LARGE);
          if (err instanceof Error && /too many files/.test(err.message)) throw new AcctError(err.message);
          throw new AcctError(UNREADABLE_TABLE);
        }
      }
      const wb = XLSX.read(bytes, { type: "array", cellDates: false });
      const ws = wb.Sheets[wb.SheetNames[0]];
      if (!ws) throw new AcctError("The workbook has no sheets.");
      return (XLSX.utils.sheet_to_json(ws, { header: 1, raw: false, defval: "" }) as unknown[][]).map((r) => r.map((c) => String(c ?? "")));
    } catch (err) {
      if (err instanceof AcctError) throw err;
      throw new AcctError(UNREADABLE_TABLE);
    }
  }
  if (ext === "zip") {
    let csv: string | null;
    try {
      csv = csvFromQboZip(bytes, kind);
    } catch (err) {
      if (err instanceof Error && /too large to import|too many files/.test(err.message)) throw new AcctError(err.message);
      throw err;
    }
    if (csv == null) throw new AcctError("This QuickBooks Online export zip has no matching CSV. Upload the Export data zip as-is.");
    return parseCsv(csv);
  }
  if (ext === "csv" || ext === "txt" || ext === "tsv" || ext === "") return parseCsv(decodeTableText(bytes), ext === "tsv" ? "\t" : undefined);
  const text = new TextDecoder("utf-8").decode(bytes);
  if (ext === "iif") return parseIif(text, kind);
  throw new AcctError("Upload a CSV, TSV, Excel (.xlsx/.xls), QuickBooks IIF file, or a QuickBooks Online Export data zip.");
}

/**
 * QuickBooks puts a title block above the columns and a timestamp on the last row,
 * such as "Thursday, October 22, 2026 01:35 PM GMT-04:00". Those are not records.
 */
export function isReportChrome(cells: string[]): boolean {
  const parts = cells.map((c) => String(c ?? "").trim()).filter(Boolean);
  if (!parts.length) return false;
  const text = parts.join(" ").replace(/\s+/g, " ").trim();
  if (/^total\b/i.test(text)) return true;
  if (/^(accrual|cash) basis$/i.test(text)) return true;
  if (/\bGMT[+-]\d{2}:\d{2}\b/i.test(text)) return true;
  if (/^(monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/i.test(text) && /\d{4}/.test(text) && /\b(AM|PM|GMT)\b/i.test(text)) return true;
  return false;
}

/**
 * Find the header row (reports often start with title lines) and the data under it. Blank rows,
 * subtotal/total rows, and QuickBooks title or timestamp rows are dropped.
 */
export function splitHeader(rows: string[][]): { headers: string[]; data: { rowNo: number; cells: string[] }[] } {
  const filled = (r: string[]) => r.filter((c) => String(c).trim() !== "").length;
  const hi = rows.findIndex((r) => filled(r) >= 2 && !isReportChrome(r));
  if (hi < 0) throw new AcctError("The file has no header row.");
  const headers = rows[hi].map((c) => String(c).trim());
  const data: { rowNo: number; cells: string[] }[] = [];
  rows.slice(hi + 1).forEach((cells, i) => {
    if (!filled(cells) || isReportChrome(cells)) return;
    data.push({ rowNo: hi + i + 2, cells: cells.map((c) => String(c).trim()) });
  });
  return { headers, data };
}

/* ---------- value parsing ---------- */

/** "$1,234.56", "(12.00)", "-12", "1 234,5" -> cents; blank -> null; junk -> NaN. */
export function parseMoney(raw: unknown): number | null {
  let s = String(raw ?? "").trim();
  if (!s) return null;
  let neg = false;
  if (/^\(.*\)$/.test(s)) { neg = true; s = s.slice(1, -1); }
  s = s.replace(/[$€£\s]/g, "");
  if (s.endsWith("-")) { neg = !neg; s = s.slice(0, -1); }
  if (s.startsWith("-")) { neg = !neg; s = s.slice(1); }
  if (/^\d{1,3}(\.\d{3})+,\d{1,2}$/.test(s)) s = s.replace(/\./g, "").replace(",", ".");
  s = s.replace(/,/g, "");
  if (!/^\d*\.?\d+$/.test(s)) return Number.NaN;
  const cents = Math.round(Number(s) * 100);
  return neg ? -cents : cents;
}

/** ISO, M/D/YYYY, M/D/YY, or "Sep 30, 2026" -> YYYY-MM-DD; blank -> null; junk -> "". */
export function parseDate(raw: unknown): string | null {
  const s = String(raw ?? "").trim();
  if (!s) return null;
  const pad = (n: number) => String(n).padStart(2, "0");
  const ok = (y: number, m: number, d: number) => {
    const dt = new Date(Date.UTC(y, m - 1, d));
    return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d ? `${y}-${pad(m)}-${pad(d)}` : "";
  };
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(s);
  if (m) return ok(+m[1], +m[2], +m[3]);
  m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})$/.exec(s);
  if (m) return ok(m[3].length === 2 ? 2000 + +m[3] : +m[3], +m[1], +m[2]);
  const t = Date.parse(s);
  if (!Number.isNaN(t) && /[a-z]/i.test(s)) {
    const d = new Date(t);
    return ok(d.getFullYear(), d.getMonth() + 1, d.getDate());
  }
  return "";
}

/** "Net 30" -> 30, "30" -> 30, "Due on receipt" -> 0. */
export function parseTerms(raw: unknown): number | null {
  const s = String(raw ?? "").trim().toLowerCase();
  if (!s) return null;
  if (/receipt|cod|immediate/.test(s)) return 0;
  const m = /(\d{1,3})/.exec(s);
  return m ? Math.min(365, Number(m[1])) : null;
}

export function parseBool(raw: unknown): boolean | null {
  const s = String(raw ?? "").trim().toLowerCase();
  if (!s) return null;
  if (["y", "yes", "true", "1", "x", "exempt", "on"].includes(s)) return true;
  if (["n", "no", "false", "0", "taxable", "off"].includes(s)) return false;
  return null;
}

/** QuickBooks/Xero/Sage account types -> CROK type and subtype. */
export function mapAccountType(raw: unknown): { type: string; subtype: string } | null {
  const s = String(raw ?? "").trim().toLowerCase();
  if (!s) return null;
  const rules: [RegExp, string, string][] = [
    [/receivable|\ba\/r\b|^ar$/, "asset", "ar"],
    [/payable|\ba\/p\b|^ap$/, "liability", "ap"],
    [/credit ?card/, "liability", "card"],
    [/^bank|checking|savings|cash/, "asset", "bank"],
    [/cost of (goods|sales)|cogs|direct cost|job cost|cost of revenue/, "expense", "job_cost"],
    [/other income|other revenue/, "income", "other"],
    [/income|revenue|sales/, "income", ""],
    [/other expense/, "expense", "other"],
    [/expense|overhead|depreciation/, "expense", "overhead"],
    [/equity|capital|retained|drawing|owner/, "equity", ""],
    [/liabilit|loan|payroll|accrued|tax payable|long term|current liab/, "liability", ""],
    [/asset|inventory|prepa|fixed|equipment|vehicle|deposit|current asset/, "asset", ""],
  ];
  for (const [re, type, subtype] of rules) if (re.test(s)) return { type, subtype };
  if (["asset", "liability", "equity", "income", "expense"].includes(s)) return { type: s, subtype: "" };
  return null;
}

/** "1000 · Checking" (QuickBooks Desktop), "1000 Checking", "Checking (1000)" -> code + name. */
export function splitAccount(raw: unknown): { code: string; name: string } {
  const s = String(raw ?? "").trim();
  let m = /^(\d{3,6})\s*[·:\-–]?\s*(.*)$/.exec(s);
  if (m) return { code: m[1], name: m[2].trim() };
  m = /^(.*?)\s*\((\d{3,6})\)$/.exec(s);
  if (m) return { code: m[2], name: m[1].trim() };
  return { code: "", name: s };
}

/* ---------- staging ---------- */

const MAX_ROWS = 5000;

export type StageInput = { kind: ImportKind; filename: string; bytes: Uint8Array; sourceFormat?: SourceFormat; templateId?: number | null; asOf?: string | null };

export async function stageImport(q: Query, v: AcctViewer, input: StageInput): Promise<number> {
  needEdit(v);
  if (!IMPORT_KINDS.includes(input.kind)) throw new AcctError("Pick what you are importing.");
  if (input.bytes.byteLength > 10 * 1024 * 1024) throw new AcctError("Files up to 10 MB.");
  await requireCleanUpload(input.bytes);
  const { headers, data } = splitHeader(readTable(input.filename, input.bytes, input.kind));
  if (!data.length) throw new AcctError("No rows under the header.");
  if (data.length > MAX_ROWS) throw new AcctError(`Up to ${MAX_ROWS} rows per file.`);
  let mapping = autoMap(input.kind, headers);
  let format = input.sourceFormat && input.sourceFormat in SOURCE_FORMATS ? input.sourceFormat : "crok";
  if (input.templateId) {
    const t = (await q<{ mapping: Record<string, string | null>; source_format: SourceFormat; kind: string }>(
      `select mapping, source_format, kind from acct_import_templates where id = $1 and shop_id = $2`, [input.templateId, v.shopId]))[0];
    if (!t || t.kind !== input.kind) throw new AcctError("Template not found.");
    mapping = mappingFromNames(t.mapping, headers, mapping);
    format = t.source_format;
  }
  const b = (await q<{ id: number }>(
    `insert into acct_import_batches (shop_id, kind, filename, source_format, headers, mapping, as_of, row_count, created_by)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9) returning id`,
    [v.shopId, input.kind, input.filename.slice(0, 200), format, JSON.stringify(headers), JSON.stringify(mapping), input.asOf || null, data.length, v.userId],
  ))[0].id;
  for (let i = 0; i < data.length; i += 200) {
    const chunk = data.slice(i, i + 200);
    await q(
      `insert into acct_import_rows (batch_id, row_no, raw) select $1, r.row_no, r.raw from jsonb_to_recordset($2::jsonb) as r(row_no int, raw jsonb)`,
      [b, JSON.stringify(chunk.map((r) => ({ row_no: r.rowNo, raw: r.cells })))],
    );
  }
  return b;
}

/** Templates store header names, so they work on next month's file even if columns move. */
export function mappingFromNames(byName: Record<string, string | null>, headers: string[], fallback: Mapping): Mapping {
  const hs = headers.map(norm);
  const out: Mapping = { ...fallback };
  for (const [k, name] of Object.entries(byName)) {
    if (name === null) { out[k] = null; continue; }
    const i = hs.indexOf(norm(name));
    if (i >= 0) out[k] = i;
  }
  return out;
}

type BatchRow = { id: number; kind: ImportKind; filename: string; source_format: SourceFormat; status: string; headers: string[]; mapping: Mapping; as_of: string | null; row_count: number; summary: ImportSummary };

async function batchRow(q: Query, v: AcctViewer, id: number): Promise<BatchRow> {
  const b = (await q<BatchRow>(
    `select id, kind, filename, source_format, status, headers, mapping, as_of::text, row_count, summary from acct_import_batches where id = $1 and shop_id = $2`, [id, v.shopId]))[0];
  if (!b) throw new AcctError("Import not found.");
  return b;
}

export async function setImportMapping(q: Query, v: AcctViewer, batchId: number, mapping: Mapping, asOf?: string | null): Promise<void> {
  needEdit(v);
  const b = await batchRow(q, v, batchId);
  if (b.status !== "staged") throw new AcctError("This import is already done.");
  const clean: Mapping = {};
  for (const f of FIELDS[b.kind]) {
    const i = mapping[f.key];
    clean[f.key] = typeof i === "number" && i >= 0 && i < b.headers.length ? i : null;
  }
  await q(`update acct_import_batches set mapping = $3, as_of = coalesce($4::date, as_of) where id = $1 and shop_id = $2`,
    [batchId, v.shopId, JSON.stringify(clean), asOf ? parseDate(asOf) || null : null]);
}

export async function saveImportTemplate(q: Query, v: AcctViewer, input: { batchId: number; name: string }): Promise<number> {
  needEdit(v);
  const b = await batchRow(q, v, input.batchId);
  const name = String(input.name ?? "").trim().slice(0, 80);
  if (!name) throw new AcctError("Name the template.");
  const byName: Record<string, string | null> = {};
  for (const [k, i] of Object.entries(b.mapping)) byName[k] = typeof i === "number" ? b.headers[i] ?? null : null;
  return (await q<{ id: number }>(
    `insert into acct_import_templates (shop_id, kind, name, source_format, mapping, created_by) values ($1, $2, $3, $4, $5, $6)
     on conflict (shop_id, kind, lower(name)) do update set mapping = excluded.mapping, source_format = excluded.source_format returning id`,
    [v.shopId, b.kind, name, b.source_format, JSON.stringify(byName), v.userId],
  ))[0].id;
}

export async function listImportTemplates(q: Query, v: AcctViewer): Promise<{ id: number; kind: ImportKind; name: string; sourceFormat: SourceFormat }[]> {
  const rows = await q<{ id: number; kind: ImportKind; name: string; source_format: SourceFormat }>(
    `select id, kind, name, source_format from acct_import_templates where shop_id = $1 order by kind, name`, [v.shopId]);
  return rows.map((r) => ({ id: r.id, kind: r.kind, name: r.name, sourceFormat: r.source_format }));
}

/* ---------- validation ---------- */

type Ctx = {
  accountsByCode: Map<string, { id: number; name: string; type: string; subtype: string }>;
  accountsByName: Map<string, string>;
  vendors: Set<string>;
  customers: Set<string>;
  invoiceNos: Set<string>;
  billKeys: Set<string>;
  jobs: Map<string, number>;
};

async function context(q: Query, v: AcctViewer): Promise<Ctx> {
  await ensureChart(q, v.shopId);
  const accts = await q<{ id: number; code: string; name: string; type: string; subtype: string }>(`select id, code, name, type, subtype from acct_accounts where shop_id = $1`, [v.shopId]);
  const vendors = await q<{ name: string }>(`select lower(name) as name from acct_vendors where shop_id = $1`, [v.shopId]);
  const customers = await q<{ name: string }>(`select lower(name) as name from acct_customers where shop_id = $1`, [v.shopId]);
  const inv = await q<{ invoice_no: string }>(`select lower(invoice_no) as invoice_no from acct_invoices where shop_id = $1`, [v.shopId]);
  const bills = await q<{ k: string }>(`select lower(ve.name) || '|' || lower(b.bill_no) as k from acct_bills b join acct_vendors ve on ve.id = b.vendor_id where b.shop_id = $1 and b.bill_no <> ''`, [v.shopId]);
  const jobs = await q<{ id: number; number: string }>(`select id, number from projects where user_id = any($1::text[])`, [await shopUserIds(q, v)]);
  return {
    accountsByCode: new Map(accts.map((a) => [a.code, a])),
    accountsByName: new Map(accts.map((a) => [a.name.toLowerCase(), a.code])),
    vendors: new Set(vendors.map((r) => r.name)),
    customers: new Set(customers.map((r) => r.name)),
    invoiceNos: new Set(inv.map((r) => r.invoice_no)),
    billKeys: new Set(bills.map((r) => r.k)),
    jobs: new Map(jobs.map((j) => [j.number, j.id])),
  };
}

export type Val = string | number | boolean | null | undefined;
export type ImportSummary = { imported?: number; skipped?: number; errors?: number; journalId?: number };
export type Checked = { rowNo: number; values: Record<string, string>; parsed: Record<string, Val>; errors: string[]; action: "create" | "skip" | "error"; note: string };

export function checkRow(kind: ImportKind, values: Record<string, string>, ctx: Ctx, seen: Set<string>): Omit<Checked, "rowNo" | "values"> {
  const errors: string[] = [];
  const p: Record<string, Val> = {};
  let skip = "";
  const need = (k: string, label: string) => { if (!values[k]) errors.push(`${label} is missing.`); };
  const money = (k: string, label: string) => {
    const c = parseMoney(values[k]);
    if (Number.isNaN(c)) errors.push(`${label} "${values[k]}" is not an amount.`);
    return c;
  };
  const date = (k: string, label: string) => {
    const d = parseDate(values[k]);
    if (d === "") errors.push(`${label} "${values[k]}" is not a date.`);
    return d;
  };
  switch (kind) {
    case "accounts": {
      need("name", "Name");
      const split = splitAccount(values.name);
      const code = (values.code || split.code).trim();
      const t = mapAccountType(values.type);
      if (!t) errors.push(values.type ? `Type "${values.type}" is not a known account type.` : "Type is missing.");
      if (code && !/^[0-9]{3,6}$/.test(code)) errors.push(`Account number "${code}" must be 3 to 6 digits.`);
      p.code = code; p.name = (values.code ? values.name : split.name).slice(0, 120); p.type = t?.type; p.subtype = t?.subtype;
      if (code && ctx.accountsByCode.has(code)) skip = `Account ${code} is already on the chart.`;
      else if (!code && ctx.accountsByName.has(String(p.name).toLowerCase())) skip = "An account with this name is already on the chart.";
      else if (!code) p.autoCode = true;
      const key = code || String(p.name).toLowerCase();
      if (seen.has(key)) errors.push("Listed twice in this file."); else seen.add(key);
      break;
    }
    case "vendors":
    case "customers": {
      need("name", "Name");
      p.name = values.name.slice(0, 200);
      const terms = parseTerms(values.terms);
      if (values.terms && terms === null) errors.push(`Terms "${values.terms}" not understood.`);
      p.terms = terms; p.email = (values.email ?? "").slice(0, 200);
      if (kind === "vendors") {
        p.phone = (values.phone ?? "").slice(0, 60); p.is1099 = parseBool(values.is1099) ?? false;
        p.taxIdLast4 = (values.taxId ?? "").replace(/\D/g, "").slice(-4);
      } else {
        p.address = (values.address ?? "").slice(0, 500);
        const ex = values.taxExempt ? (/taxable/i.test(values.taxExempt) ? false : parseBool(values.taxExempt)) : null;
        p.taxExempt = !!ex; p.certNo = (values.certNo ?? "").slice(0, 80);
        if (p.taxExempt && !p.certNo) errors.push("Tax exempt needs the certificate number.");
      }
      const key = String(p.name).toLowerCase();
      if ((kind === "vendors" ? ctx.vendors : ctx.customers).has(key)) skip = "Already on file.";
      if (seen.has(key)) errors.push("Listed twice in this file."); else seen.add(key);
      break;
    }
    case "open_ap":
    case "open_ar": {
      need("party", kind === "open_ap" ? "Vendor" : "Customer");
      need("date", "Date");
      need("amount", "Open balance");
      p.party = values.party.slice(0, 200); p.number = (values.number ?? "").slice(0, 40); p.memo = (values.memo ?? "").slice(0, 300);
      p.date = date("date", "Date"); p.due = date("due", "Due date");
      const amt = money("amount", "Open balance");
      if (amt !== null && !Number.isNaN(amt) && amt <= 0) errors.push("Credits and zero balances aren't imported; enter them as payments or credits after.");
      p.amountCents = amt;
      if (values.job) {
        const id = ctx.jobs.get(values.job.trim());
        if (!id) errors.push(`Job ${values.job} is not on this shop.`); else p.projectId = id;
      }
      if (kind === "open_ar" && p.number) {
        const k = String(p.number).toLowerCase();
        if (ctx.invoiceNos.has(k)) skip = `Invoice ${p.number} is already in CROK.`;
        if (seen.has(k)) errors.push("Invoice number listed twice."); else seen.add(k);
      }
      if (kind === "open_ap" && p.number) {
        const k = `${String(p.party).toLowerCase()}|${String(p.number).toLowerCase()}`;
        if (ctx.billKeys.has(k)) skip = `Bill ${p.number} from ${p.party} is already in CROK.`;
        if (seen.has(k)) errors.push("Bill listed twice."); else seen.add(k);
      }
      break;
    }
    case "opening_tb": {
      need("account", "Account");
      const { code, name } = splitAccount(values.account);
      const found = code && ctx.accountsByCode.has(code) ? code : ctx.accountsByName.get((name || values.account).toLowerCase()) ?? "";
      if (values.account && !found) errors.push(`Account "${values.account}" is not on the chart. Import the chart of accounts first.`);
      p.code = found;
      const dr = money("debit", "Debit");
      const cr = money("credit", "Credit");
      const bal = money("balance", "Balance");
      let net = 0;
      if ((dr !== null && !Number.isNaN(dr)) || (cr !== null && !Number.isNaN(cr))) net = (dr && !Number.isNaN(dr) ? dr : 0) - (cr && !Number.isNaN(cr) ? cr : 0);
      else if (bal !== null && !Number.isNaN(bal)) net = bal;
      else if (dr === null && cr === null && bal === null) errors.push("No debit, credit or balance.");
      p.netCents = net;
      if (found) {
        if (seen.has(found)) errors.push(`Account ${found} is listed twice.`); else seen.add(found);
      }
      break;
    }
  }
  if (errors.length) return { parsed: p, errors, action: "error", note: "" };
  if (skip) return { parsed: p, errors, action: "skip", note: skip };
  return { parsed: p, errors, action: "create", note: "" };
}

async function checkedRows(q: Query, v: AcctViewer, b: BatchRow): Promise<Checked[]> {
  const ctx = await context(q, v);
  const rows = await q<{ row_no: number; raw: string[] }>(`select row_no, raw from acct_import_rows where batch_id = $1 order by row_no`, [b.id]);
  const seen = new Set<string>();
  return rows.map((r) => {
    const values: Record<string, string> = {};
    for (const f of FIELDS[b.kind]) {
      const i = b.mapping[f.key];
      values[f.key] = typeof i === "number" ? String(r.raw[i] ?? "").trim() : "";
    }
    return { rowNo: r.row_no, values, ...checkRow(b.kind, values, ctx, seen) };
  });
}

/* ---------- opening balance wizard ---------- */

export type OpeningLine = { code: string; name: string; debitCents: number; creditCents: number; action: "post" | "skip-control"; note: string };
export type OpeningPlan = {
  asOf: string | null; lines: OpeningLine[]; controls: { code: string; name: string; trialBalanceCents: number; openItemsCents: number; differenceCents: number }[];
  debitCents: number; creditCents: number; offsetCents: number; journal: { code: string; debitCents: number; creditCents: number }[];
};

const CONTROL = new Set(["ar", "ap", "retainage_ar", "retainage_ap"]);

/**
 * Dry run of the opening trial balance. Control accounts (AR, AP, retainage) are skipped when open
 * items were imported for them, because the open invoices and bills already carry those balances;
 * the difference is shown. Whatever does not balance goes to 3950 Opening balance equity.
 */
export async function planOpening(q: Query, v: AcctViewer, b: BatchRow, rows: Checked[]): Promise<OpeningPlan> {
  const accts = await q<{ code: string; name: string; subtype: string; id: number }>(`select id, code, name, subtype from acct_accounts where shop_id = $1`, [v.shopId]);
  const byCode = new Map(accts.map((a) => [a.code, a]));
  const openBal = await q<{ code: string; bal: string }>(
    `select a.code, sum(l.debit - l.credit)::text as bal from acct_journal_lines l join acct_accounts a on a.id = l.account_id
     join acct_journal j on j.id = l.journal_id
     where l.shop_id = $1 and j.source_type in ('invoice', 'bill') and a.subtype = any($2::text[])
       and exists (select 1 from acct_journal_lines x join acct_accounts xa on xa.id = x.account_id where x.journal_id = j.id and xa.code = '3950')
     group by a.code`,
    [v.shopId, [...CONTROL]],
  );
  const openByCode = new Map(openBal.map((r) => [r.code, Math.round(Number(r.bal) * 100)]));
  const lines: OpeningLine[] = [];
  const controls: OpeningPlan["controls"] = [];
  for (const r of rows.filter((x) => x.action === "create")) {
    const code = String(r.parsed.code);
    const a = byCode.get(code);
    const net = Number(r.parsed.netCents ?? 0);
    if (!a || !net) continue;
    const isControl = CONTROL.has(a.subtype) && openByCode.has(code);
    if (isControl) {
      const oi = openByCode.get(code) ?? 0;
      controls.push({ code, name: a.name, trialBalanceCents: net, openItemsCents: oi, differenceCents: net - oi });
    }
    lines.push({
      code, name: a.name, debitCents: net > 0 ? net : 0, creditCents: net < 0 ? -net : 0,
      action: isControl ? "skip-control" : "post", note: isControl ? "Carried by the open items imported" : "",
    });
  }
  const posted = lines.filter((l) => l.action === "post");
  const debitCents = posted.reduce((s, l) => s + l.debitCents, 0);
  const creditCents = posted.reduce((s, l) => s + l.creditCents, 0);
  const offsetCents = debitCents - creditCents; // > 0: credit 3950
  const journal = posted.map((l) => ({ code: l.code, debitCents: l.debitCents, creditCents: l.creditCents }));
  if (offsetCents) journal.push({ code: "3950", debitCents: offsetCents < 0 ? -offsetCents : 0, creditCents: offsetCents > 0 ? offsetCents : 0 });
  return { asOf: b.as_of, lines, controls, debitCents, creditCents, offsetCents, journal };
}

/* ---------- preview / commit ---------- */

export type ImportPreview = {
  batch: { id: number; kind: ImportKind; filename: string; sourceFormat: SourceFormat; status: string; asOf: string | null; rowCount: number; summary: ImportSummary };
  fields: Field[]; headers: string[]; mapping: Mapping;
  rows: Checked[]; counts: { create: number; skip: number; error: number };
  opening: OpeningPlan | null;
};

export async function previewImport(q: Query, v: AcctViewer, batchId: number, limit = 200): Promise<ImportPreview> {
  const b = await batchRow(q, v, batchId);
  const rows = await checkedRows(q, v, b);
  const counts = { create: 0, skip: 0, error: 0 };
  for (const r of rows) counts[r.action] += 1;
  await q(`update acct_import_batches set error_count = $2 where id = $1`, [b.id, counts.error]);
  const errorsFirst = [...rows.filter((r) => r.action === "error"), ...rows.filter((r) => r.action !== "error")].slice(0, limit);
  return {
    batch: { id: b.id, kind: b.kind, filename: b.filename, sourceFormat: b.source_format, status: b.status, asOf: b.as_of, rowCount: b.row_count, summary: b.summary },
    fields: FIELDS[b.kind], headers: b.headers, mapping: b.mapping, rows: errorsFirst, counts,
    opening: b.kind === "opening_tb" ? await planOpening(q, v, b, rows) : null,
  };
}

export type CommitResult = { imported: number; skipped: number; errors: number; journalId?: number };

/** Commit the valid rows. Refuses while any row has an error unless skipErrors. Runs once. */
export async function commitImport(q: Query, v: AcctViewer, batchId: number, opts: { skipErrors?: boolean } = {}): Promise<CommitResult> {
  needEdit(v);
  const b = await batchRow(q, v, batchId);
  if (b.status !== "staged") throw new AcctError("This import is already done.");
  const claimed = await q(`update acct_import_batches set status = 'committed', committed_at = now() where id = $1 and status = 'staged' returning id`, [b.id]);
  if (!claimed[0]) throw new AcctError("This import is already done.");
  try {
    const rows = await checkedRows(q, v, b);
    const errs = rows.filter((r) => r.action === "error");
    if (errs.length && !opts.skipErrors) throw new AcctError(`${errs.length} row${errs.length === 1 ? " has" : "s have"} errors. Fix the file or mapping, or import the rest.`);
    if (b.kind === "opening_tb" && !b.as_of) throw new AcctError("Enter the opening balance date.");
    const mark = (rowNo: number, status: string, message: string) =>
      q(`update acct_import_rows set status = $3, message = $4 where batch_id = $1 and row_no = $2`, [b.id, rowNo, status, message.slice(0, 300)]);
    let imported = 0;
    let skipped = 0;
    let journalId: number | undefined;
    if (b.kind === "opening_tb") {
      const plan = await planOpening(q, v, b, rows);
      if (!plan.journal.length) throw new AcctError("Nothing to post.");
      const lines: PostLine[] = plan.journal.map((l) => ({ accountCode: l.code, debit: l.debitCents || undefined, credit: l.creditCents || undefined, memo: "Opening balance" }));
      journalId = await postJournal(q, v, { date: plan.asOf!, memo: `Opening balances (${b.filename})`, sourceType: "opening", sourceId: `import:${b.id}`, sourceFormat: knownSourceFormat(b.source_format), lines });
      for (const r of rows) {
        const posted = plan.lines.find((l) => l.code === r.parsed.code);
        await mark(r.rowNo, r.action === "error" ? "error" : posted?.action === "post" ? "imported" : "skipped", r.errors.join(" ") || posted?.note || r.note);
        if (posted?.action === "post") imported += 1; else if (r.action !== "error") skipped += 1;
      }
    } else {
      for (const r of rows) {
        if (r.action === "error") { await mark(r.rowNo, "error", r.errors.join(" ")); continue; }
        if (r.action === "skip") { await mark(r.rowNo, "skipped", r.note); skipped += 1; continue; }
        try {
          await commitRow(q, v, b, r);
          await mark(r.rowNo, "imported", "");
          imported += 1;
        } catch (err) {
          if (!(err instanceof AcctError)) throw err;
          await mark(r.rowNo, "error", err.message);
        }
      }
    }
    const summary = { imported, skipped, errors: errs.length, journalId };
    await q(`update acct_import_batches set summary = $2, error_count = $3 where id = $1`, [b.id, JSON.stringify(summary), errs.length]);
    return summary;
  } catch (err) {
    await q(`update acct_import_batches set status = 'staged', committed_at = null where id = $1`, [b.id]);
    throw err;
  }
}

async function nextFreeCode(q: Query, shopId: string, type: string, subtype: string): Promise<string> {
  const start = type === "asset" ? 1000 : type === "liability" ? 2000 : type === "equity" ? 3000 : type === "income" ? 4000 : subtype === "job_cost" ? 5000 : 6000;
  const used = new Set((await q<{ code: string }>(`select code from acct_accounts where shop_id = $1`, [shopId])).map((r) => r.code));
  for (let c = start + 900; c < start + 1000; c++) if (!used.has(String(c))) return String(c);
  for (let c = start; c < start + 900; c++) if (!used.has(String(c))) return String(c);
  throw new AcctError("No free account number in that range.");
}

async function commitRow(q: Query, v: AcctViewer, b: BatchRow, r: Checked): Promise<void> {
  const p = r.parsed;
  const format = knownSourceFormat(b.source_format);
  switch (b.kind) {
    case "accounts": {
      const code = p.autoCode ? await nextFreeCode(q, v.shopId, String(p.type), String(p.subtype)) : String(p.code);
      await q(`insert into acct_accounts (shop_id, code, name, type, subtype, sort_order, source_format) values ($1, $2, $3, $4, $5, $6, $7) on conflict (shop_id, code) do nothing`,
        [v.shopId, code, p.name, p.type, p.subtype ?? "", Number(code), format]);
      return;
    }
    case "vendors":
      await q(
        `insert into acct_vendors (shop_id, name, terms_days, email, phone, is_1099, tax_id_last4, source_format) values ($1, $2, coalesce($3::int, 30), $4, $5, $6, $7, $8)
         on conflict (shop_id, lower(name)) do nothing`,
        [v.shopId, p.name, p.terms, p.email, p.phone, p.is1099, p.taxIdLast4, format]);
      return;
    case "customers":
      await q(
        `insert into acct_customers (shop_id, name, terms_days, email, address, tax_exempt, exempt_cert_no, source_format) values ($1, $2, coalesce($3::int, 30), $4, $5, $6, $7, $8)
         on conflict (shop_id, lower(name)) do nothing`,
        [v.shopId, p.name, p.terms, p.email, p.address, p.taxExempt, p.certNo, format]);
      return;
    case "open_ap":
      await createBill(q, v, {
        vendorName: String(p.party), billNo: String(p.number ?? ""), billDate: String(p.date), dueDate: p.due ? String(p.due) : undefined,
        amount: fromCents(Number(p.amountCents)), retainage: 0, projectId: (p.projectId as number) ?? null, memo: String(p.memo || "Opening balance"), opening: true,
        sourceFormat: format,
      });
      return;
    case "open_ar":
      await createInvoice(q, v, {
        customerName: String(p.party), invoiceNo: p.number ? String(p.number) : undefined, invoiceDate: String(p.date), dueDate: p.due ? String(p.due) : undefined,
        amount: fromCents(Number(p.amountCents)), retainagePct: 0, projectId: (p.projectId as number) ?? null, memo: String(p.memo || "Opening balance"), opening: true,
        sourceFormat: format,
      });
      return;
    default:
      throw new AcctError("Unknown import.");
  }
}

export async function discardImport(q: Query, v: AcctViewer, batchId: number): Promise<void> {
  needEdit(v);
  const b = await batchRow(q, v, batchId);
  if (b.status !== "staged") throw new AcctError("Only an import that hasn't been committed can be discarded.");
  await q(`update acct_import_batches set status = 'discarded' where id = $1`, [b.id]);
  await q(`delete from acct_import_rows where batch_id = $1`, [b.id]);
}

export async function listImports(q: Query, v: AcctViewer): Promise<{ id: number; kind: ImportKind; filename: string; status: string; rowCount: number; errorCount: number; createdAt: string; summary: ImportSummary }[]> {
  const rows = await q<{ id: number; kind: ImportKind; filename: string; status: string; row_count: number; error_count: number; created_at: string; summary: ImportSummary }>(
    `select id, kind, filename, status, row_count, error_count, created_at::text, summary from acct_import_batches where shop_id = $1 order by created_at desc, id desc limit 50`, [v.shopId]);
  return rows.map((r) => ({ id: r.id, kind: r.kind, filename: r.filename, status: r.status, rowCount: r.row_count, errorCount: r.error_count, createdAt: r.created_at, summary: r.summary }));
}
