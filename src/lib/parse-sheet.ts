export type SheetTable = {
  filename: string;
  headers: string[];
  rows: string[][];
};

export type MapField = {
  id: string;
  label: string;
  required?: boolean;
};

const PRICE_ALIASES: Record<string, string[]> = {
  partNumber: ["part number", "part_number", "partno", "part no", "pn", "sku", "item", "item number", "part #", "part#", "item #"],
  description: ["description", "desc", "name", "item description", "part description"],
  uom: ["uom", "unit", "um", "u/m", "unit of measure", "uom code"],
  unitCost: ["unit cost", "unitcost", "cost", "price", "unit price", "std cost", "standard cost", "net cost"],
  listPrice: ["list price", "list", "list_price", "msrp", "sell"],
  manufacturer: ["manufacturer", "mfr", "mfg", "brand"],
  mfgPart: ["mfg part", "mfr part", "mfg_part", "manufacturer part", "mfr pn", "mpn"],
  vendor: ["vendor", "supplier", "distributor"],
  notes: ["notes", "note", "comment", "comments", "remark"],
};

const ASM_ALIASES: Record<string, string[]> = {
  assemblyName: ["assembly", "assembly name", "assembly description", "kit", "kit name", "parent", "parent description"],
  assemblyPn: ["assembly pn", "assembly part", "kit pn", "parent pn", "parent part"],
  componentPn: ["component", "component pn", "part number", "part_number", "pn", "child", "child pn", "item", "sku"],
  qty: ["qty", "quantity", "qnty", "count", "each"],
  notes: ["notes", "note", "comment"],
};

function norm(h: string) {
  return h.toLowerCase().replace(/[_/#]+/g, " ").replace(/[^a-z0-9 ]+/g, "").replace(/\s+/g, " ").trim();
}

export function guessMap(headers: string[], fields: MapField[]): Record<string, number> {
  const aliases = fields.some((f) => f.id === "componentPn") ? ASM_ALIASES : PRICE_ALIASES;
  const used = new Set<number>();
  const map: Record<string, number> = {};
  for (const f of fields) {
    const names = aliases[f.id] ?? [norm(f.label)];
    const idx = headers.findIndex((h, i) => {
      if (used.has(i)) return false;
      const n = norm(h);
      return names.some((a) => n === a || n.includes(a));
    });
    if (idx >= 0) {
      map[f.id] = idx;
      used.add(idx);
    }
  }
  return map;
}

function splitCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = "";
  let q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) {
      if (c === '"') {
        if (line[i + 1] === '"') {
          cur += '"';
          i++;
        } else q = false;
      } else cur += c;
    } else if (c === '"') q = true;
    else if (c === ",") {
      out.push(cur.trim());
      cur = "";
    } else cur += c;
  }
  out.push(cur.trim());
  return out;
}

function parseCsvText(text: string): { headers: string[]; rows: string[][] } {
  const cleaned = text.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const lines = cleaned.split("\n").filter((l) => l.trim().length);
  if (!lines.length) throw new Error("That file is empty.");
  const headers = splitCsvLine(lines[0]).map((h) => h || "Column");
  if (headers.length < 2) throw new Error("Need a header row with more than one column.");
  const rows = lines.slice(1).map((l) => {
    const cells = splitCsvLine(l);
    while (cells.length < headers.length) cells.push("");
    return cells.slice(0, headers.length);
  });
  return { headers, rows };
}

export async function parseWorkbook(file: File): Promise<SheetTable> {
  const name = file.name || "upload";
  const lower = name.toLowerCase();
  if (lower.endsWith(".csv") || lower.endsWith(".txt")) {
    const text = await file.text();
    const { headers, rows } = parseCsvText(text);
    return { filename: name, headers, rows };
  }
  if (!lower.endsWith(".xlsx") && !lower.endsWith(".xlsm") && !lower.endsWith(".xls") && !lower.endsWith(".ods")) {
    throw new Error("Use a .csv or Excel .xlsx file.");
  }
  const XLSX = await import("xlsx");
  const buf = new Uint8Array(await file.arrayBuffer());
  const { assertSpreadsheetZip, looksLikeZip } = await import("./spreadsheet-zip.ts");
  if (looksLikeZip(buf) || /\.(xlsx|xlsm|ods)$/i.test(lower)) await assertSpreadsheetZip(buf);
  const wb = XLSX.read(buf, { type: "array", raw: false });
  const sheet = wb.Sheets[wb.SheetNames[0]];
  if (!sheet) throw new Error("That workbook has no sheet.");
  const matrix = XLSX.utils.sheet_to_json<(string | number | null)[]>(sheet, {
    header: 1,
    raw: false,
    defval: "",
    blankrows: false,
  });
  if (matrix.length < 2) throw new Error("Need a header row and at least one data row.");
  const headers = (matrix[0] ?? []).map((h, i) => String(h ?? "").trim() || `Column ${i + 1}`);
  if (headers.filter((h) => h && !h.startsWith("Column")).length < 1) {
    throw new Error("The first row should be column headers (part number, cost, UOM…).");
  }
  const rows = matrix.slice(1).map((r) => {
    const cells = (r ?? []).map((c) => String(c ?? "").trim());
    while (cells.length < headers.length) cells.push("");
    return cells.slice(0, headers.length);
  });
  return { filename: name, headers, rows: rows.filter((r) => r.some((c) => c)) };
}

export const PRICE_FIELDS: MapField[] = [
  { id: "partNumber", label: "Part number", required: true },
  { id: "description", label: "Description" },
  { id: "uom", label: "UOM" },
  { id: "unitCost", label: "Unit cost", required: true },
  { id: "listPrice", label: "List price" },
  { id: "manufacturer", label: "Manufacturer" },
  { id: "mfgPart", label: "Mfg part" },
  { id: "vendor", label: "Vendor" },
  { id: "notes", label: "Notes" },
];

export const ASM_FIELDS: MapField[] = [
  { id: "assemblyName", label: "Name", required: true },
  { id: "componentPn", label: "Part", required: true },
  { id: "qty", label: "Qty", required: true },
  { id: "catalog", label: "Catalog" },
  { id: "notes", label: "Notes" },
];

export function cell(row: string[], idx: number | undefined) {
  if (idx == null || idx < 0) return "";
  return String(row[idx] ?? "").trim();
}

export function parseMoney(raw: string) {
  const s = raw.replace(/[$,\s]/g, "");
  if (!s) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

export function parseQty(raw: string) {
  const n = Number(String(raw).replace(/,/g, "").trim());
  return Number.isFinite(n) && n > 0 ? n : null;
}
