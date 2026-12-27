import { money } from "./money.ts";

/**
 * Read-only review of every material line on an estimate.
 * Grouping, rollup, and filters change the list. They do not change the lines.
 */

export type MaterialSummarySource = {
  id: number;
  section: string;
  partNumber: string;
  description: string;
  qty: number;
  unit: string;
  unitCost: number;
  /** Miscellaneous allowance dollars. Absent hides the column. */
  misc?: number;
};

export type MaterialSummarySortKey = "section" | "part" | "description" | "qty" | "unit" | "cost" | "ext" | "misc";

export type MaterialSummaryGroupBy = "section" | "part";

export type MaterialSummaryControls = {
  text: string;
  /** Empty means every section. */
  sections: readonly string[];
  groupBy: MaterialSummaryGroupBy;
  /** Same part # in the group becomes one row. Qty and ext add. A blank part # stays its own row. */
  rollup: boolean;
  sortKey: MaterialSummarySortKey;
  sortDir: 1 | -1;
};

export type MaterialSummaryRow = {
  key: string;
  section: string;
  partNumber: string;
  description: string;
  qty: number;
  unit: string;
  /** Null when rolled lines do not share one unit cost. */
  unitCost: number | null;
  ext: number;
  misc: number;
};

export type MaterialSummaryGroup = {
  key: string;
  label: string;
  rows: MaterialSummaryRow[];
  qty: number;
  ext: number;
  misc: number;
};

export type MaterialSummaryView = {
  groups: MaterialSummaryGroup[];
  /** Chips, in section order, from the whole list. A filter does not hide a chip. */
  sections: string[];
  sourceCount: number;
  qty: number;
  ext: number;
  misc: number;
  /** True when the source lines carried an allowance amount. */
  includeMisc: boolean;
  filtered: boolean;
};

const NO_SECTION = "No section";
const NO_PART = "No part #";
const MULTIPLE = "Multiple";

export function defaultMaterialSummaryControls(): MaterialSummaryControls {
  return {
    text: "",
    sections: [],
    groupBy: "section",
    rollup: false,
    sortKey: "part",
    sortDir: 1,
  };
}

export function nextMaterialSummarySort(
  current: Pick<MaterialSummaryControls, "sortKey" | "sortDir">,
  key: MaterialSummarySortKey,
): Pick<MaterialSummaryControls, "sortKey" | "sortDir"> {
  if (current.sortKey === key) return { sortKey: key, sortDir: current.sortDir === 1 ? -1 : 1 };
  return { sortKey: key, sortDir: 1 };
}

export function toggleMaterialSection(selected: readonly string[], section: string): string[] {
  if (selected.includes(section)) return selected.filter((name) => name !== section);
  return [...selected, section];
}

function sectionName(section: string): string {
  const name = section.trim();
  return name || NO_SECTION;
}

function partName(partNumber: string): string {
  return partNumber.trim();
}

function roundQty(value: number): number {
  return Math.round((Number(value) || 0) * 1000) / 1000;
}

function lineExt(line: MaterialSummarySource): number {
  const qty = Number(line.qty);
  const cost = Number(line.unitCost);
  if (!Number.isFinite(qty) || !Number.isFinite(cost)) return 0;
  return qty * cost;
}

function lineMisc(line: MaterialSummarySource): number {
  const value = Number(line.misc);
  return Number.isFinite(value) ? value : 0;
}

function compareText(a: string, b: string): number {
  return a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" });
}

export function materialSummarySections(lines: readonly MaterialSummarySource[], sectionOrder: readonly string[] = []): string[] {
  const present = new Set(lines.map((line) => sectionName(line.section)));
  const seen = new Set<string>();
  const names: string[] = [];
  function add(section: string) {
    const name = sectionName(section);
    if (!present.has(name) || seen.has(name)) return;
    seen.add(name);
    names.push(name);
  }
  for (const section of sectionOrder) add(section);
  for (const line of lines) add(line.section);
  return names;
}

function matchesText(line: MaterialSummarySource, needle: string): boolean {
  if (!needle) return true;
  const hay = `${line.section} ${line.partNumber} ${line.description} ${line.unit}`.toLowerCase();
  return hay.includes(needle);
}

function filteredLines(lines: readonly MaterialSummarySource[], controls: MaterialSummaryControls): MaterialSummarySource[] {
  const needle = controls.text.trim().toLowerCase();
  const sections = new Set(controls.sections.map(sectionName));
  return lines.filter((line) => {
    if (sections.size > 0 && !sections.has(sectionName(line.section))) return false;
    return matchesText(line, needle);
  });
}

function uniqueText(values: readonly string[]): string[] {
  const out: string[] = [];
  for (const value of values) {
    const text = value.trim();
    if (text && !out.includes(text)) out.push(text);
  }
  return out;
}

function rolledDescription(lines: readonly MaterialSummarySource[]): string {
  const unique = uniqueText(lines.map((line) => line.description));
  if (unique.length <= 1) return unique[0] ?? "";
  if (unique.length === 2) return `${unique[0]} · ${unique[1]}`;
  return `${unique[0]} · ${unique.length - 1} more`;
}

function rolledSection(lines: readonly MaterialSummarySource[]): string {
  const unique = uniqueText(lines.map((line) => sectionName(line.section)));
  if (unique.length <= 1) return unique[0] ?? NO_SECTION;
  return MULTIPLE;
}

function rolledUnit(lines: readonly MaterialSummarySource[]): string {
  const unique = uniqueText(lines.map((line) => line.unit));
  return unique.length === 1 ? unique[0] : "";
}

function rolledCost(lines: readonly MaterialSummarySource[]): number | null {
  if (!lines.length) return null;
  const first = money(lines[0].unitCost);
  if (lines.every((line) => money(line.unitCost) === first)) return first;
  return null;
}

function rowFromLines(lines: readonly MaterialSummarySource[], key: string): MaterialSummaryRow {
  const qty = roundQty(lines.reduce((sum, line) => sum + (Number(line.qty) || 0), 0));
  const ext = money(lines.reduce((sum, line) => sum + lineExt(line), 0));
  const misc = money(lines.reduce((sum, line) => sum + lineMisc(line), 0));
  const first = lines[0];
  return {
    key,
    section: rolledSection(lines),
    partNumber: partName(first?.partNumber ?? ""),
    description: rolledDescription(lines),
    qty,
    unit: rolledUnit(lines),
    unitCost: rolledCost(lines),
    ext,
    misc,
  };
}

/** Blank part numbers are not the same part, so they do not roll up. */
function rollupKey(line: MaterialSummarySource): string {
  const part = partName(line.partNumber);
  if (!part) return `line:${line.id}`;
  return `part:${part}`;
}

function rowsOf(lines: readonly MaterialSummarySource[], rollup: boolean): MaterialSummaryRow[] {
  if (!rollup) return lines.map((line) => rowFromLines([line], `line:${line.id}`));
  const buckets = new Map<string, MaterialSummarySource[]>();
  for (const line of lines) {
    const key = rollupKey(line);
    const bucket = buckets.get(key);
    if (bucket) bucket.push(line);
    else buckets.set(key, [line]);
  }
  return [...buckets.entries()].map(([key, bucket]) => rowFromLines(bucket, key));
}

function groupKey(line: MaterialSummarySource, groupBy: MaterialSummaryGroupBy): string {
  if (groupBy === "section") return sectionName(line.section);
  return partName(line.partNumber) || NO_PART;
}

function rowValue(row: MaterialSummaryRow, key: MaterialSummarySortKey): string | number {
  if (key === "qty") return row.qty;
  if (key === "cost") return row.unitCost ?? Number.NEGATIVE_INFINITY;
  if (key === "ext") return row.ext;
  if (key === "misc") return row.misc;
  if (key === "section") return row.section;
  if (key === "part") return row.partNumber;
  if (key === "unit") return row.unit;
  return row.description;
}

function compareRows(a: MaterialSummaryRow, b: MaterialSummaryRow, controls: MaterialSummaryControls): number {
  const left = rowValue(a, controls.sortKey);
  const right = rowValue(b, controls.sortKey);
  const dir = controls.sortDir;
  const primary =
    typeof left === "number" && typeof right === "number" ? left - right : compareText(String(left), String(right));
  if (primary !== 0) return dir * primary;
  const part = compareText(a.partNumber, b.partNumber);
  if (part !== 0) return part;
  return compareText(a.key, b.key);
}

function sectionRank(name: string, order: readonly string[]): number {
  const index = order.findIndex((item) => sectionName(item) === name);
  return index === -1 ? order.length : index;
}

function groupSortValue(group: MaterialSummaryGroup, controls: MaterialSummaryControls): string | number {
  if (controls.sortKey === "qty") return group.qty;
  if (controls.sortKey === "ext") return group.ext;
  if (controls.sortKey === "misc") return group.misc;
  if (controls.sortKey === "section" || controls.sortKey === "part") return group.label;
  const row = group.rows[0];
  if (!row) return "";
  if (controls.sortKey === "cost") return row.unitCost ?? Number.NEGATIVE_INFINITY;
  if (controls.sortKey === "unit") return row.unit;
  return row.description;
}

export function buildMaterialSummary(
  lines: readonly MaterialSummarySource[],
  controls: MaterialSummaryControls,
  sectionOrder: readonly string[] = [],
): MaterialSummaryView {
  const includeMisc = lines.some((line) => line.misc != null);
  const sections = materialSummarySections(lines, sectionOrder);
  const filtered = filteredLines(lines, controls);
  const buckets = new Map<string, MaterialSummarySource[]>();
  for (const line of filtered) {
    const key = groupKey(line, controls.groupBy);
    const bucket = buckets.get(key);
    if (bucket) bucket.push(line);
    else buckets.set(key, [line]);
  }
  const groups: MaterialSummaryGroup[] = [...buckets.entries()].map(([key, bucket]) => {
    const rows = rowsOf(bucket, controls.rollup).sort((a, b) => compareRows(a, b, controls));
    return {
      key,
      label: key,
      rows,
      qty: roundQty(rows.reduce((sum, row) => sum + row.qty, 0)),
      ext: money(rows.reduce((sum, row) => sum + row.ext, 0)),
      misc: money(rows.reduce((sum, row) => sum + row.misc, 0)),
    };
  });
  groups.sort((a, b) => {
    if (controls.groupBy === "section" && controls.sortKey !== "section") {
      return sectionRank(a.label, sections) - sectionRank(b.label, sections) || compareText(a.label, b.label);
    }
    const left = groupSortValue(a, controls);
    const right = groupSortValue(b, controls);
    const primary =
      typeof left === "number" && typeof right === "number" ? left - right : compareText(String(left), String(right));
    if (primary !== 0) return controls.sortDir * primary;
    return compareText(a.label, b.label);
  });
  return {
    groups,
    sections,
    sourceCount: filtered.length,
    qty: roundQty(filtered.reduce((sum, line) => sum + (Number(line.qty) || 0), 0)),
    ext: money(groups.reduce((sum, group) => sum + group.ext, 0)),
    misc: money(groups.reduce((sum, group) => sum + group.misc, 0)),
    includeMisc,
    filtered: controls.text.trim() !== "" || controls.sections.length > 0,
  };
}

function csvCell(value: string | number): string {
  const raw = String(value);
  const text = typeof value === "string" && /^[=+\-@]/.test(raw) ? `'${raw}` : raw;
  if (/[",\n\r]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
  return text;
}

/** Flat CSV of the rows on screen, in that order. */
export function materialSummaryCsv(view: MaterialSummaryView, includeCost: boolean): string {
  const head = includeCost
    ? ["Section", "Part #", "Description", "Qty", "UOM", "Cost", "Ext"]
    : ["Section", "Part #", "Description", "Qty", "UOM"];
  if (includeCost && view.includeMisc) head.push("MISC");
  const lines = [head.join(",")];
  for (const group of view.groups) {
    for (const row of group.rows) {
      const cells: (string | number)[] = [row.section, row.partNumber, row.description, row.qty, row.unit];
      if (includeCost) {
        cells.push(row.unitCost == null ? "" : row.unitCost.toFixed(2), row.ext.toFixed(2));
        if (view.includeMisc) cells.push(row.misc.toFixed(2));
      }
      lines.push(cells.map(csvCell).join(","));
    }
  }
  return `${lines.join("\n")}\n`;
}
