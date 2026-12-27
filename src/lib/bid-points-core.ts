/**
 * Points import, phase 1. Rules only: no model calls, no PDF reads,
 * and no writes to an estimate or the Builder.
 * A staged batch uses shop_import_batches.kind = 'bid_points'. That column
 * is plain text, and source_format 'crok' is already allowed, so this
 * needs no new migration.
 */
import { bidStateOf, estimateIsOpen, proposalIsEditable, wonCopyIsLocked } from "./accepted-estimate-lock.ts";
import { canonicalRoleKey } from "./contract-review-core.ts";
import { looksLikeZip } from "./spreadsheet-zip.ts";
import { FILE_MAX_BYTES, SHELF_FILE_MAX_BYTES } from "./upload-limit.ts";

/** One request on the shelf upload stays at 8 MB. The file stays at 100 MB. */
export const BID_POINTS_REQUEST_MAX = FILE_MAX_BYTES;
export const BID_POINTS_FILE_MAX = SHELF_FILE_MAX_BYTES;
export const MAX_POINT_ROWS = 8_000;
export const MAX_POINT_COLUMNS = 64;

export const BID_POINTS_KIND = "bid_points";
export const CONTROLLED_PACKAGES = "Controlled packages are not supported yet.";
export const BID_POINTS_DENIED = "Points import is for an Estimator, Chief estimator, Admin, or Owner.";

export const MARKINGS = ["Internal", "CUI", "CUI//SP-EXPT", "ITAR", "EAR"] as const;
export type Marking = (typeof MARKINGS)[number];

export const POINT_TYPES = ["AI", "AO", "DI", "DO"] as const;
const POINT_TYPE_SET = new Set<string>(POINT_TYPES);

export const BUILD_TYPES = ["in-house", "external", "mixed"] as const;
export type BuildType = (typeof BUILD_TYPES)[number];

export const PACKAGE_SOURCES = [
  { id: "points", label: "Points/I-O list", enabled: true },
  { id: "equipment", label: "Equipment schedule", enabled: true },
  { id: "specs", label: "Specs", enabled: false },
  { id: "drawings", label: "Drawings", enabled: false },
] as const;
export type PackageSourceId = (typeof PACKAGE_SOURCES)[number]["id"];

export class BidPointsError extends Error {}

const BID_POINTS_ROLES = new Set(["estimator", "chief_estimator", "admin", "owner"]);

export function canImportBidPoints(actor: { role: string; isOwner: boolean }): boolean {
  if (actor.isOwner) return true;
  return BID_POINTS_ROLES.has(canonicalRoleKey(actor.role));
}

export function assertBidPointsRole(actor: { role: string; isOwner: boolean }): void {
  if (!canImportBidPoints(actor)) throw new BidPointsError(BID_POINTS_DENIED);
}

/** Accepted and won estimates are refused. Anything that is not a draft is refused. */
export function assertDraftEstimate(status: string | null | undefined, bidState: string | null | undefined): void {
  if (wonCopyIsLocked(status)) throw new BidPointsError("That estimate is won. Pick a draft.");
  if (estimateIsOpen(status) && bidStateOf(bidState) === "accepted") {
    throw new BidPointsError("That estimate is accepted. Pick a draft.");
  }
  if (!proposalIsEditable(status, bidState)) throw new BidPointsError("Pick a draft estimate.");
}

export function assertMarking(marking: string): void {
  if (!(MARKINGS as readonly string[]).includes(marking)) throw new BidPointsError("Pick a marking.");
  if (marking !== "Internal") throw new BidPointsError(CONTROLLED_PACKAGES);
}

export type PackageDocuments = {
  points: boolean;
  equipment: boolean;
  specs: boolean;
  drawings: boolean;
};

export type PackageDefinitions = { area: string; system: string; zone: string };

export type PackageSetup = {
  marking: string;
  documents: PackageDocuments;
  primary: string;
  definitions: PackageDefinitions;
  buildType: string;
};

export function assertPackage(input: PackageSetup): void {
  assertMarking(input.marking);
  if (input.documents.specs || input.documents.drawings) {
    throw new BidPointsError("Specs and drawings are not available yet.");
  }
  if (input.primary !== "points" && input.primary !== "equipment") {
    throw new BidPointsError("Pick a points list or an equipment schedule.");
  }
  if (input.primary === "points" && !input.documents.points) {
    throw new BidPointsError("Check the points list before making it the primary source.");
  }
  if (input.primary === "equipment" && !input.documents.equipment) {
    throw new BidPointsError("Check the equipment schedule before making it the primary source.");
  }
  if (!input.documents.points && !input.documents.equipment) {
    throw new BidPointsError("Check the points list or the equipment schedule.");
  }
  for (const key of ["area", "system", "zone"] as const) {
    const text = input.definitions[key].trim();
    if (!text) throw new BidPointsError(`Define ${key} for this package.`);
    if (text.length > 240) throw new BidPointsError("Keep each definition to 240 characters.");
  }
  if (!(BUILD_TYPES as readonly string[]).includes(input.buildType)) throw new BidPointsError("Pick a build type.");
}

export function assertPointsFileSize(bytes: number): void {
  if (!bytes) throw new BidPointsError("That file is empty.");
  if (bytes > BID_POINTS_FILE_MAX) throw new BidPointsError("File is over 100 MB");
}

/** Magic bytes, not the browser's content type. .xlsx is a zip. .csv is text. */
export function sniffPointsFile(filename: string, bytes: Uint8Array): { kind: "xlsx" | "csv"; mime: string } {
  const name = filename.trim().toLowerCase();
  const zip = looksLikeZip(bytes);
  if (name.endsWith(".xlsx")) {
    if (!zip) throw new BidPointsError("That file is not an .xlsx spreadsheet.");
    return { kind: "xlsx", mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" };
  }
  if (name.endsWith(".csv")) {
    if (zip || !looksLikeCsv(bytes)) throw new BidPointsError("That file is not a .csv spreadsheet.");
    return { kind: "csv", mime: "text/csv" };
  }
  throw new BidPointsError("Use a .xlsx or .csv file.");
}

function looksLikeCsv(bytes: Uint8Array): boolean {
  if (!bytes.length) return false;
  if (bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46) return false;
  if (bytes[0] === 0xd0 && bytes[1] === 0xcf) return false;
  const n = Math.min(bytes.length, 4096);
  for (let i = 0; i < n; i += 1) {
    const b = bytes[i]!;
    if (b === 0) return false;
    if (b === 9 || b === 10 || b === 13 || b >= 32) continue;
    return false;
  }
  const head = new TextDecoder("utf-8").decode(bytes.subarray(0, Math.min(bytes.length, 512)));
  const first = head.split(/\r?\n/, 1)[0] ?? "";
  return /[,\t]/.test(first) || head.includes("\n");
}

export const COLUMN_KEYS = ["tag", "pointType", "equipment", "area", "system", "zone", "qty", "description"] as const;
export type ColumnKey = (typeof COLUMN_KEYS)[number];
export type ColumnMap = Record<ColumnKey, number | null>;

export const COLUMN_FIELDS: { key: ColumnKey; label: string; synonyms: string[] }[] = [
  { key: "tag", label: "Point name", synonyms: ["point name", "point tag", "tag", "io tag", "i o tag", "point"] },
  { key: "pointType", label: "Point type", synonyms: ["point type", "io type", "signal", "type"] },
  { key: "equipment", label: "Equipment", synonyms: ["equipment", "equip", "device"] },
  { key: "area", label: "Area", synonyms: ["area", "building"] },
  { key: "system", label: "System", synonyms: ["system"] },
  { key: "zone", label: "Zone", synonyms: ["zone", "room"] },
  { key: "qty", label: "Qty", synonyms: ["quantity", "qty", "count"] },
  { key: "description", label: "Description", synonyms: ["description", "desc"] },
];

export function emptyColumnMap(): ColumnMap {
  return { tag: null, pointType: null, equipment: null, area: null, system: null, zone: null, qty: null, description: null };
}

function normHeader(value: string): string {
  return value.toLowerCase().replace(/[_/#]+/g, " ").replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim();
}

/** Exact header matches first, then a longer synonym inside the header. Each column is used once. */
export function guessColumnMap(headers: string[]): ColumnMap {
  const map = emptyColumnMap();
  const used = new Set<number>();
  const norms = headers.map(normHeader);
  for (const field of COLUMN_FIELDS) {
    const names = field.synonyms.map(normHeader);
    const idx = norms.findIndex((n, i) => !used.has(i) && names.includes(n));
    if (idx >= 0) {
      map[field.key] = idx;
      used.add(idx);
    }
  }
  for (const field of COLUMN_FIELDS) {
    if (map[field.key] != null) continue;
    const names = [...field.synonyms].map(normHeader).sort((a, b) => b.length - a.length);
    const idx = norms.findIndex((n, i) => !used.has(i) && n && names.some((alias) => alias && n.includes(alias)));
    if (idx >= 0) {
      map[field.key] = idx;
      used.add(idx);
    }
  }
  return map;
}

export function columnNames(headers: string[], map: ColumnMap): Partial<Record<ColumnKey, string>> {
  const out: Partial<Record<ColumnKey, string>> = {};
  for (const key of COLUMN_KEYS) {
    const idx = map[key];
    if (idx == null || !headers[idx]) continue;
    out[key] = headers[idx];
  }
  return out;
}

export function mapFromNames(headers: string[], named: Partial<Record<ColumnKey, string>>): ColumnMap {
  const map = emptyColumnMap();
  const norms = headers.map(normHeader);
  for (const key of COLUMN_KEYS) {
    const want = normHeader(named[key] ?? "");
    if (!want) continue;
    const idx = norms.findIndex((n) => n === want);
    if (idx >= 0) map[key] = idx;
  }
  return map;
}

/** Last mapping wins where the header name is still there. Guess fills the rest. */
export function combineColumnMap(headers: string[], named: Partial<Record<ColumnKey, string>> | null, guess: ColumnMap): ColumnMap {
  const map = emptyColumnMap();
  const used = new Set<number>();
  const fromNames = named ? mapFromNames(headers, named) : emptyColumnMap();
  for (const key of COLUMN_KEYS) {
    const idx = fromNames[key];
    if (idx == null || used.has(idx)) continue;
    map[key] = idx;
    used.add(idx);
  }
  for (const key of COLUMN_KEYS) {
    if (map[key] != null) continue;
    const idx = guess[key];
    if (idx == null || used.has(idx)) continue;
    map[key] = idx;
    used.add(idx);
  }
  return map;
}

export function assertColumnMap(headers: string[], map: ColumnMap): void {
  const used = new Set<number>();
  for (const key of COLUMN_KEYS) {
    const idx = map[key];
    if (idx == null) continue;
    if (!Number.isInteger(idx) || idx < 0 || idx >= headers.length) throw new BidPointsError("That column is not in this sheet.");
    if (used.has(idx)) throw new BidPointsError("Each column can be used once.");
    used.add(idx);
  }
  if (map.tag == null) throw new BidPointsError("Map the point name column.");
  if (map.area == null) throw new BidPointsError("Map the area column.");
}

export type SheetLine = { row: number; cells: string[] };

export function parseCsvPoints(text: string): { headers: string[]; rows: SheetLine[] } {
  const cleaned = text.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const lines = cleaned.split("\n");
  let headerLine = -1;
  for (let i = 0; i < lines.length; i += 1) {
    if (lines[i]!.trim()) {
      headerLine = i;
      break;
    }
  }
  if (headerLine < 0) throw new BidPointsError("That file is empty.");
  const headers = splitCsvLine(lines[headerLine]!)
    .slice(0, MAX_POINT_COLUMNS)
    .map((cell, i) => cleanCell(cell) || `Column ${i + 1}`);
  if (!headers.some((header) => header && !header.startsWith("Column "))) {
    throw new BidPointsError("The first row should be column headers.");
  }
  const rows: SheetLine[] = [];
  for (let i = headerLine + 1; i < lines.length; i += 1) {
    if (!lines[i]!.trim()) continue;
    const cells = splitCsvLine(lines[i]!).slice(0, headers.length).map(cleanCell);
    while (cells.length < headers.length) cells.push("");
    rows.push({ row: i + 1, cells });
    if (rows.length > MAX_POINT_ROWS) throw new BidPointsError("That sheet has too many rows.");
  }
  return { headers, rows };
}

function cleanCell(value: string): string {
  return value.replace(/\u0000/g, "").trim().slice(0, 500);
}

function splitCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]!;
    if (quoted) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          cur += '"';
          i += 1;
        } else quoted = false;
      } else cur += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") {
      out.push(cur);
      cur = "";
    } else cur += ch;
  }
  out.push(cur);
  return out;
}

export type PointSource = {
  sheet: string;
  row: number;
  tag: string;
  pointType: string;
  equipment: string;
  area: string;
  system: string;
  zone: string;
  qty: string;
  description: string;
};

export function extractPoints(sheet: string, lines: SheetLine[], map: ColumnMap): PointSource[] {
  return lines.map((line) => ({
    sheet,
    row: line.row,
    tag: cellAt(line.cells, map.tag),
    pointType: cellAt(line.cells, map.pointType),
    equipment: cellAt(line.cells, map.equipment),
    area: cellAt(line.cells, map.area),
    system: cellAt(line.cells, map.system),
    zone: cellAt(line.cells, map.zone),
    qty: cellAt(line.cells, map.qty),
    description: cellAt(line.cells, map.description),
  }));
}

function cellAt(cells: string[], idx: number | null): string {
  if (idx == null || idx < 0) return "";
  return cleanCell(cells[idx] ?? "");
}

export type RowCite = { sheet: string; row: number };
export type GroupIssue = { sheet: string; row: number; tag: string; reason: string };
export type PointLeaf = {
  tag: string;
  pointType: string;
  qty: string;
  description: string;
  cites: RowCite[];
};
export type ShellNode = { name: string; cites: RowCite[]; points: PointLeaf[] };
export type ZoneNode = { name: string; cites: RowCite[]; shells: ShellNode[] };
export type SystemNode = { name: string; cites: RowCite[]; zones: ZoneNode[] };
export type AreaNode = { name: string; cites: RowCite[]; systems: SystemNode[] };
export type PointCounts = { areas: number; systems: number; zones: number; shells: number; points: number };
export type PointTree = {
  areas: AreaNode[];
  counts: PointCounts;
  unmapped: GroupIssue[];
  ambiguous: GroupIssue[];
  definitions: PackageDefinitions;
};

const UNASSIGNED_SYSTEM = "Unassigned system";
const UNASSIGNED_ZONE = "Unassigned zone";

/**
 * Area, then system, then zone, then a shell (the equipment, or the point name
 * when equipment is blank). Hint text is the node name. The definitions are
 * recorded on the tree and are not parsed. A blank tag or area is unmapped.
 * A bad point type, a repeated point, a system under two areas, or a zone
 * under two systems is ambiguous and stays out of the tree.
 */
export function groupPoints(rows: readonly PointSource[], definitions: PackageDefinitions): PointTree {
  const unmapped: GroupIssue[] = [];
  const pending: PointSource[] = [];
  for (const row of rows) {
    const next = tidy(row);
    if (!next.tag) {
      unmapped.push({ sheet: row.sheet, row: row.row, tag: "", reason: "No point name." });
      continue;
    }
    if (!next.area) {
      unmapped.push({ sheet: row.sheet, row: row.row, tag: next.tag, reason: "No area hint." });
      continue;
    }
    pending.push(next);
  }

  const tagPlaces = new Map<string, Set<string>>();
  const tagCounts = new Map<string, number>();
  const systemAreas = new Map<string, Set<string>>();
  const zoneParents = new Map<string, Set<string>>();
  for (const row of pending) {
    const tagKey = keyOf(row.tag);
    const place = [keyOf(row.area), keyOf(row.system), keyOf(row.zone), keyOf(row.equipment)].join("\t");
    const places = tagPlaces.get(tagKey) ?? new Set<string>();
    places.add(place);
    tagPlaces.set(tagKey, places);
    tagCounts.set(tagKey, (tagCounts.get(tagKey) ?? 0) + 1);
    if (row.system) {
      const areas = systemAreas.get(keyOf(row.system)) ?? new Set<string>();
      areas.add(keyOf(row.area));
      systemAreas.set(keyOf(row.system), areas);
    }
    if (row.zone) {
      const parents = zoneParents.get(keyOf(row.zone)) ?? new Set<string>();
      parents.add(`${keyOf(row.area)}\t${keyOf(row.system)}`);
      zoneParents.set(keyOf(row.zone), parents);
    }
  }

  const ambiguous: GroupIssue[] = [];
  const clean: PointSource[] = [];
  for (const row of pending) {
    const tagKey = keyOf(row.tag);
    let why = "";
    if (row.pointType && !POINT_TYPE_SET.has(row.pointType)) why = "Point type is not AI, AO, DI, or DO.";
    else if ((tagPlaces.get(tagKey)?.size ?? 0) > 1) why = "Point name is in more than one place.";
    else if ((tagCounts.get(tagKey) ?? 0) > 1) why = "Point name is listed more than once.";
    else if (row.system && (systemAreas.get(keyOf(row.system))?.size ?? 0) > 1) why = "System is under more than one area.";
    else if (row.zone && (zoneParents.get(keyOf(row.zone))?.size ?? 0) > 1) why = "Zone is under more than one system.";
    if (why) ambiguous.push({ sheet: row.sheet, row: row.row, tag: row.tag, reason: why });
    else clean.push(row);
  }

  const areas = new Map<string, AreaBag>();
  for (const row of clean) {
    const cite = { sheet: row.sheet, row: row.row };
    const area = take(areas, keyOf(row.area), () => ({ name: row.area, cites: [], systems: new Map() }));
    addCite(area.cites, cite);
    const systemName = row.system || UNASSIGNED_SYSTEM;
    const system = take(area.systems, keyOf(systemName), () => ({ name: systemName, cites: [], zones: new Map() }));
    addCite(system.cites, cite);
    const zoneName = row.zone || UNASSIGNED_ZONE;
    const zone = take(system.zones, keyOf(zoneName), () => ({ name: zoneName, cites: [], shells: new Map() }));
    addCite(zone.cites, cite);
    const shellName = row.equipment || row.tag;
    const shell = take(zone.shells, keyOf(shellName), () => ({ name: shellName, cites: [], points: [] }));
    addCite(shell.cites, cite);
    shell.points.push({
      tag: row.tag,
      pointType: row.pointType,
      qty: row.qty,
      description: row.description,
      cites: [cite],
    });
  }

  const tree = [...areas.values()].map(finishArea);
  const counts = countTree(tree);
  return {
    areas: tree,
    counts,
    unmapped: sortIssues(unmapped),
    ambiguous: sortIssues(ambiguous),
    definitions: {
      area: definitions.area.trim(),
      system: definitions.system.trim(),
      zone: definitions.zone.trim(),
    },
  };
}

export function formatCites(cites: readonly RowCite[]): string {
  const bySheet = new Map<string, number[]>();
  for (const cite of cites) {
    const rows = bySheet.get(cite.sheet) ?? [];
    if (!rows.includes(cite.row)) rows.push(cite.row);
    bySheet.set(cite.sheet, rows);
  }
  return [...bySheet.entries()]
    .map(([sheet, rows]) => {
      rows.sort((a, b) => a - b);
      const shown = rows.slice(0, 8).join(", ");
      const more = rows.length > 8 ? ` +${rows.length - 8}` : "";
      const label = rows.length === 1 ? "row" : "rows";
      return `${sheet} ${label} ${shown}${more}`;
    })
    .join("; ");
}

type ShellBag = { name: string; cites: RowCite[]; points: PointLeaf[] };
type ZoneBag = { name: string; cites: RowCite[]; shells: Map<string, ShellBag> };
type SystemBag = { name: string; cites: RowCite[]; zones: Map<string, ZoneBag> };
type AreaBag = { name: string; cites: RowCite[]; systems: Map<string, SystemBag> };

function take<T>(map: Map<string, T>, key: string, make: () => T): T {
  const found = map.get(key);
  if (found) return found;
  const created = make();
  map.set(key, created);
  return created;
}

function finishArea(area: AreaBag): AreaNode {
  return {
    name: area.name,
    cites: sortCites(area.cites),
    systems: byName(
      [...area.systems.values()].map((system) => ({
        name: system.name,
        cites: sortCites(system.cites),
        zones: byName(
          [...system.zones.values()].map((zone) => ({
            name: zone.name,
            cites: sortCites(zone.cites),
            shells: byName(
              [...zone.shells.values()].map((shell) => ({
                name: shell.name,
                cites: sortCites(shell.cites),
                points: [...shell.points].sort((a, b) => a.tag.localeCompare(b.tag, "en", { numeric: true })),
              })),
            ),
          })),
        ),
      })),
    ),
  };
}

function countTree(areas: AreaNode[]): PointCounts {
  let systems = 0;
  let zones = 0;
  let shells = 0;
  let points = 0;
  for (const area of areas) {
    systems += area.systems.length;
    for (const system of area.systems) {
      zones += system.zones.length;
      for (const zone of system.zones) {
        shells += zone.shells.length;
        for (const shell of zone.shells) points += shell.points.length;
      }
    }
  }
  return { areas: areas.length, systems, zones, shells, points };
}

function tidy(row: PointSource): PointSource {
  return {
    ...row,
    tag: display(row.tag),
    pointType: display(row.pointType).toUpperCase(),
    equipment: display(row.equipment),
    area: display(row.area),
    system: display(row.system),
    zone: display(row.zone),
    qty: display(row.qty),
    description: display(row.description),
  };
}

function display(value: string): string {
  return value.trim().replace(/\s+/g, " ");
}

function keyOf(value: string): string {
  return display(value).toLowerCase();
}

function addCite(list: RowCite[], cite: RowCite): void {
  if (!list.some((item) => item.sheet === cite.sheet && item.row === cite.row)) list.push(cite);
}

function sortCites(cites: RowCite[]): RowCite[] {
  return [...cites].sort((a, b) => a.sheet.localeCompare(b.sheet) || a.row - b.row);
}

function sortIssues(issues: GroupIssue[]): GroupIssue[] {
  return [...issues].sort((a, b) => a.row - b.row || a.sheet.localeCompare(b.sheet));
}

function byName<T extends { name: string }>(rows: T[]): T[] {
  return rows.sort((a, b) => a.name.localeCompare(b.name, "en", { numeric: true }));
}

export type StoredSetup = {
  projectId: number;
  projectNumber: string;
  marking: string;
  documents: PackageDocuments;
  primary: string;
  definitions: PackageDefinitions;
  buildType: string;
};

export type BidPointsPreview = {
  batchId: number;
  filename: string;
  headers: string[];
  mapping: ColumnMap;
  remembered: boolean;
  setup: StoredSetup;
  tree: PointTree;
  previewOnly: true;
};
