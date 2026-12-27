/**
 * CSV header detection for a Vault or PDM export.
 * The shop maps columns onto vault fields. A saved map is the shop's last choice.
 */

export const IMPORT_FIELDS = [
  ["fileName", "File name"],
  ["folderPath", "Folder"],
  ["revision", "Revision"],
  ["version", "Version"],
  ["state", "State"],
  ["category", "Category"],
  ["title", "Title"],
  ["partNumber", "Drawing number"],
  ["description", "Description"],
  ["jobNumber", "Job number"],
  ["createdBy", "Created by"],
  ["checkedIn", "Checked in"],
] as const;

export type ImportField = (typeof IMPORT_FIELDS)[number][0];

const VAULT: Record<string, ImportField> = {
  "file name": "fileName",
  "folder path": "folderPath",
  revision: "revision",
  state: "state",
  category: "category",
  title: "title",
  "part number": "partNumber",
  description: "description",
  "created by": "createdBy",
  "checked in": "checkedIn",
  "checked in date": "checkedIn",
  job: "jobNumber",
  "job number": "jobNumber",
};

const PDM: Record<string, ImportField> = {
  "file name": "fileName",
  path: "folderPath",
  revision: "revision",
  version: "version",
  state: "state",
  description: "description",
  number: "partNumber",
  job: "jobNumber",
  "job number": "jobNumber",
};

const GENERIC: Record<string, ImportField> = {
  ...VAULT,
  ...PDM,
  filename: "fileName",
  file: "fileName",
  folder: "folderPath",
  "drawing number": "partNumber",
  number: "partNumber",
};

export type HeaderKind = "vault" | "pdm" | "custom";

export function headerKey(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, " ");
}

/** Vault when the export uses Folder Path and Part Number. PDM when it uses Path, Version, and Number. */
export function detectImportHeaders(headers: readonly string[]): HeaderKind {
  const keys = new Set(headers.map(headerKey));
  const vault = ["file name", "folder path", "revision", "part number"].every((key) => keys.has(key));
  if (vault) return "vault";
  const pdm = ["file name", "path", "revision", "version", "number"].every((key) => keys.has(key));
  if (pdm) return "pdm";
  return "custom";
}

export function suggestImportMapping(headers: readonly string[], kind: HeaderKind = detectImportHeaders(headers)): Record<string, ImportField> {
  const table = kind === "vault" ? VAULT : kind === "pdm" ? PDM : GENERIC;
  const mapping: Record<string, ImportField> = {};
  const used = new Set<ImportField>();
  for (const header of headers) {
    const field = table[headerKey(header)];
    if (!field || used.has(field)) continue;
    used.add(field);
    mapping[header] = field;
  }
  return mapping;
}

export type CsvTable = { headers: string[]; rows: string[][] };

const CSV_MAX_CHARS = 2_000_000;
const CSV_MAX_ROWS = 5000;

/** Quoted CSV. A quoted quote is two quotes. Rows stop at the row cap. */
export function parseCsv(text: string): CsvTable {
  const source = text.replace(/^\uFEFF/, "");
  if (source.length > CSV_MAX_CHARS) throw new Error("That CSV is too large.");
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quote = false;
  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i]!;
    if (quote) {
      if (ch === '"') {
        if (source[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else quote = false;
      } else cell += ch;
      continue;
    }
    if (ch === '"') {
      quote = true;
      continue;
    }
    if (ch === ",") {
      row.push(cell.trim());
      cell = "";
      continue;
    }
    if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && source[i + 1] === "\n") i += 1;
      row.push(cell.trim());
      cell = "";
      if (row.some((part) => part !== "")) rows.push(row);
      row = [];
      if (rows.length > CSV_MAX_ROWS) throw new Error("That CSV has too many rows.");
      continue;
    }
    cell += ch;
  }
  if (quote) throw new Error("That CSV has an unfinished quote.");
  row.push(cell.trim());
  if (row.some((part) => part !== "")) rows.push(row);
  if (rows.length === 0) return { headers: [], rows: [] };
  const headers = rows[0]!.map((header) => header.trim());
  return { headers, rows: rows.slice(1) };
}

export type CsvRecord = {
  fileName: string;
  folderPath: string;
  revision: string;
  version: string;
  state: string;
  category: string;
  title: string;
  partNumber: string;
  description: string;
  jobNumber: string;
  createdBy: string;
  checkedIn: string;
  extra: Record<string, string>;
};

export function applyMapping(headers: string[], values: string[], mapping: Record<string, string>): CsvRecord {
  const record: CsvRecord = {
    fileName: "",
    folderPath: "",
    revision: "",
    version: "",
    state: "",
    category: "",
    title: "",
    partNumber: "",
    description: "",
    jobNumber: "",
    createdBy: "",
    checkedIn: "",
    extra: {},
  };
  headers.forEach((header, index) => {
    const field = mapping[header];
    const value = (values[index] ?? "").trim();
    if (!field || !value) return;
    if (field.startsWith("prop:")) {
      record.extra[field.slice(5)] = value.slice(0, 200);
      return;
    }
    if (field in record && field !== "extra") {
      (record as unknown as Record<string, string>)[field] = value.slice(0, 200);
    }
  });
  return record;
}
