/**
 * Plan an Add drawing batch before any bytes are stored.
 * Number and title come from the file name. A PDF with the same name
 * as a drawing in the same folder is that drawing's plot.
 * The file-count and byte caps match the vault folder import and the zip import.
 */
import { vaultKind, type VaultKind } from "./dwg-header.ts";
import { vaultNameProblem } from "./file-type.ts";

/** Same count as IMPORT_FILE_CAP in import-path.ts. */
export const ADD_BATCH_FILE_CAP = 2000;
/** Same total as ZIP_LIMITS.maxUncompressed in import-zip.ts. */
export const ADD_BATCH_BYTE_CAP = 1024 * 1024 * 1024;

export const DESK_ADD_KIND = "desk-add";

export type AddConflict = "skip" | "revision";

export type AddIncoming = {
  key: string;
  filename: string;
  relativePath: string;
  size: number;
};

export type AddExisting = {
  id: string;
  number: string;
  folderId: string | null;
  /** Full file name of the current revision, when the vault has one. */
  filename?: string;
};

export type AddFolderRef = {
  id: string;
  parentId: string | null;
  name: string;
};

export type AddRowStatus = "add" | "revision" | "skip" | "unsupported" | "oversize" | "empty";

export type AddPlanRow = {
  key: string;
  filename: string;
  relativePath: string;
  folderPath: string;
  size: number;
  number: string;
  title: string;
  status: AddRowStatus;
  message: string;
  duplicate: boolean;
  plotKey: string;
  plotFilename: string;
  plotSize: number;
  existingId: string;
};

export type AddPlan = {
  rows: AddPlanRow[];
  needsStepUp: boolean;
  folderPick: boolean;
};

const RANK: Record<VaultKind, number> = { dwg: 4, dxf: 3, image: 2, pdf: 1, other: 0 };

/** One file, or a folder of files, is a batch that asks for step-up. */
export function drawingAddNeedsStepUp(input: { fileCount: number; folderPick: boolean }): boolean {
  return input.folderPick || input.fileCount > 1;
}

export function isDeskAddMapping(mapping: string): boolean {
  return mapping.includes(`"kind":"${DESK_ADD_KIND}"`);
}

/** Relative vault path. Absolute paths, drive letters, and `..` are refused. */
export function drawingAddRelative(raw: string): string | null {
  if (raw.includes("\0")) return null;
  const cleaned = raw.replace(/\\/g, "/").trim();
  if (!cleaned || cleaned.startsWith("/") || /^[a-zA-Z]:/.test(cleaned)) return null;
  const parts = cleaned.split("/").filter((part) => part !== "" && part !== ".");
  if (parts.length === 0) return null;
  if (parts.some((part) => part === ".." || part.includes("\0"))) return null;
  const joined = parts.join("/");
  if (joined.length > 400) return null;
  return joined;
}

export function drawingNumberFromName(filename: string): string {
  return fileStem(filename).slice(0, 80);
}

/** Stem with `_`, `-`, and `.` turned into spaces. */
export function drawingTitleFromName(filename: string): string {
  return fileStem(filename)
    .replace(/[_\-.]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 200);
}

export function formatDrawingBytes(size: number): string {
  if (!Number.isFinite(size) || size < 0) return "0 B";
  if (size < 1024) return `${Math.round(size)} B`;
  if (size < 1024 * 1024) return `${Math.round(size / 1024)} KB`;
  const mb = size / (1024 * 1024);
  return mb >= 10 ? `${Math.round(mb)} MB` : `${mb.toFixed(1)} MB`;
}

/** Vault path plus the top folder of a folder upload, when there is one. */
export function uploadDestinationLabel(vaultLabel: string, relativePaths: readonly string[]): string {
  const tops = new Set<string>();
  for (const raw of relativePaths) {
    const rel = drawingAddRelative(raw);
    if (!rel || !rel.includes("/")) continue;
    const top = rel.split("/")[0];
    if (top) tops.add(top);
  }
  if (tops.size === 0) return vaultLabel;
  if (tops.size === 1) return `${vaultLabel} / ${[...tops][0]}`;
  return `${vaultLabel} / ${tops.size} folders`;
}

export function vaultFolderLabel(
  folders: readonly AddFolderRef[],
  folderId: string | null,
): string {
  if (!folderId) return "Vault";
  const byId = new Map(folders.map((folder) => [folder.id, folder]));
  const parts: string[] = [];
  const seen = new Set<string>();
  let cursor: string | null = folderId;
  while (cursor && !seen.has(cursor)) {
    seen.add(cursor);
    const folder = byId.get(cursor);
    if (!folder) break;
    parts.unshift(folder.name);
    cursor = folder.parentId;
  }
  return parts.length ? `Vault / ${parts.join(" / ")}` : "Vault";
}

export function drawingAddMark(status: AddRowStatus): string {
  if (status === "add") return "+";
  if (status === "revision") return "R";
  return "–";
}

export function drawingAddStatusText(row: Pick<AddPlanRow, "status" | "message">): string {
  if (row.status === "add") return "Add";
  if (row.status === "revision") return "New revision";
  if (row.status === "unsupported") return row.message.trim() ? `Skip. ${row.message.trim()}` : "Skip. Unsupported type.";
  if (row.status === "oversize") return "Skip. Over the size limit.";
  if (row.status === "empty") return "Skip. Empty file.";
  const message = row.message.trim();
  return message ? `Skip. ${message}` : "Skip.";
}

export function planDrawingAdd(input: {
  files: readonly AddIncoming[];
  folderPick: boolean;
  preserveFolders: boolean;
  conflict: AddConflict;
  maxBytes: number;
  existing: readonly AddExisting[];
  folders: readonly AddFolderRef[];
  targetFolderId: string | null;
  /** Shop blocklist. The server passes it. The browser preview may leave it out; the server plan wins. */
  blocked?: readonly string[];
}): AddPlan | { error: string } {
  if (input.files.length === 0) return { error: "Choose a file." };
  if (input.files.length > ADD_BATCH_FILE_CAP) return { error: "That folder has too many files." };
  let total = 0;
  for (const file of input.files) {
    total += Math.max(0, file.size);
    if (total > ADD_BATCH_BYTE_CAP) return { error: "That folder is over the size limit." };
  }
  const prepared = input.files.map((file) => prepare(file, input.preserveFolders));
  const plotOf = pairPlots(prepared, input.maxBytes);
  const rows: AddPlanRow[] = [];
  for (const file of prepared) {
    if (plotOf.consumed.has(file.key)) continue;
    const plot = plotOf.plot.get(file.key);
    rows.push(rowFor(file, plot ?? null, input.maxBytes, input.blocked ?? []));
  }
  applyDuplicates(rows, input);
  return {
    rows,
    needsStepUp: drawingAddNeedsStepUp({ fileCount: input.files.length, folderPick: input.folderPick }),
    folderPick: input.folderPick,
  };
}

type Prepared = {
  key: string;
  filename: string;
  relativePath: string;
  folderPath: string;
  size: number;
  stem: string;
  kind: VaultKind;
  pathError: string;
};

function fileStem(filename: string): string {
  const base = (filename.split(/[/\\]/).pop() ?? filename).trim();
  const dot = base.lastIndexOf(".");
  return (dot > 0 ? base.slice(0, dot) : base).trim();
}

function folderPartOk(part: string): boolean {
  const name = part.trim().replace(/[\\/]/g, "").replace(/\0/g, "");
  return Boolean(name) && name !== "." && name !== ".." && name.length <= 80;
}

function prepare(file: AddIncoming, preserveFolders: boolean): Prepared {
  const relative = drawingAddRelative(file.relativePath || file.filename);
  const filename = (relative ? (relative.split("/").pop() ?? file.filename) : file.filename).slice(0, 180);
  let folderPath = "";
  let pathError = "";
  if (!relative) pathError = "That file path is not allowed.";
  else if (preserveFolders) {
    const slash = relative.lastIndexOf("/");
    folderPath = slash < 0 ? "" : relative.slice(0, slash);
    if (folderPath && folderPath.split("/").some((part) => !folderPartOk(part))) {
      pathError = "That folder name is not allowed.";
      folderPath = "";
    }
  }
  return {
    key: file.key,
    filename,
    relativePath: relative || file.relativePath,
    folderPath,
    size: file.size,
    stem: fileStem(filename),
    kind: vaultKind(filename),
    pathError,
  };
}

function groupKey(file: Prepared): string {
  return `${file.folderPath.toLowerCase()}|${file.stem.toLowerCase()}`;
}

function pairPlots(files: readonly Prepared[], maxBytes: number): { consumed: Set<string>; plot: Map<string, Prepared> } {
  const groups = new Map<string, Prepared[]>();
  for (const file of files) {
    const list = groups.get(groupKey(file)) ?? [];
    list.push(file);
    groups.set(groupKey(file), list);
  }
  const consumed = new Set<string>();
  const plot = new Map<string, Prepared>();
  for (const group of groups.values()) {
    const drawings = group.filter((file) => drawingTarget(file, maxBytes));
    if (drawings.length === 0) continue;
    drawings.sort((a, b) => RANK[b.kind] - RANK[a.kind]);
    const host = drawings[0]!;
    const pdf = group.find((file) => file.kind === "pdf" && file.size > 0 && file.size <= maxBytes && !file.pathError);
    if (!pdf || pdf.key === host.key) continue;
    consumed.add(pdf.key);
    plot.set(host.key, pdf);
  }
  return { consumed, plot };
}

/** A DWG, DXF, or image may take a same-name PDF as its plot. Other files stand alone. */
function drawingTarget(file: Prepared, maxBytes: number): boolean {
  return !file.pathError && file.kind !== "other" && file.kind !== "pdf" && file.size > 0 && file.size <= maxBytes && Boolean(file.stem);
}

function rowFor(file: Prepared, plot: Prepared | null, maxBytes: number, blocked: readonly string[]): AddPlanRow {
  const base: AddPlanRow = {
    key: file.key,
    filename: file.filename,
    relativePath: file.relativePath,
    folderPath: file.folderPath,
    size: Math.max(0, file.size),
    number: drawingNumberFromName(file.filename),
    title: drawingTitleFromName(file.filename),
    status: "add",
    message: "New file.",
    duplicate: false,
    plotKey: "",
    plotFilename: "",
    plotSize: 0,
    existingId: "",
  };
  if (file.pathError) return { ...base, status: "skip", message: file.pathError };
  if (!file.stem) return { ...base, status: "skip", message: "That file has no name." };
  const refused = vaultNameProblem(file.filename, blocked);
  if (refused) return { ...base, status: "unsupported", message: refused };
  if (file.size < 1) return { ...base, status: "empty", message: "That file is empty." };
  if (file.size > maxBytes) return { ...base, status: "oversize", message: "Over the size limit." };
  if (plot && plot.size > maxBytes) {
    return { ...base, message: "New file. The plot is over the size limit." };
  }
  if (plot && plot.size > 0) {
    return {
      ...base,
      plotKey: plot.key,
      plotFilename: plot.filename,
      plotSize: plot.size,
      message: `New file. Plot ${plot.filename}.`,
    };
  }
  return base;
}

function extensionOfName(filename: string): string {
  const base = (filename.split(/[/\\]/).pop() ?? filename).trim();
  const dot = base.lastIndexOf(".");
  if (dot <= 0) return "";
  return base.slice(dot + 1).toLowerCase();
}

/** Same number and the same extension. X.dwg and X.dxf are two files. */
function sameVaultFile(number: string, filename: string, prior: AddExisting): boolean {
  if (prior.number.trim().toLowerCase() !== number.trim().toLowerCase()) return false;
  if (!prior.filename) return true;
  return extensionOfName(prior.filename) === extensionOfName(filename);
}

/** Full file name as a drawing number, for a same-stem file with another extension. */
export function vaultNumberWithExtension(filename: string): string {
  return ((filename.split(/[/\\]/).pop() ?? filename).trim()).slice(0, 80);
}

function numberHeldByOtherExtension(
  key: string,
  ext: string,
  existing: readonly AddExisting[],
  numbers: ReadonlyMap<string, ReadonlySet<string>>,
  place: string,
): boolean {
  const live = existing.filter((item) => item.number.trim().toLowerCase() === key);
  if (live.some((item) => !item.filename || extensionOfName(item.filename) === ext)) return false;
  if (live.length) return true;
  const inAdd = numbers.get(`${place}|${key}`);
  return Boolean(inAdd && inAdd.size && !inAdd.has(ext));
}

function applyDuplicates(
  rows: AddPlanRow[],
  input: {
    conflict: AddConflict;
    existing: readonly AddExisting[];
    folders: readonly AddFolderRef[];
    targetFolderId: string | null;
  },
): void {
  const claimed = new Set<string>();
  /** Number to the extensions already using it in this add. */
  const numbers = new Map<string, Set<string>>();
  for (const row of rows) {
    if (row.status !== "add") continue;
    let key = row.number.trim().toLowerCase();
    if (!key) continue;
    const ext = extensionOfName(row.filename);
    const dest = destinationFolder(input.folders, input.targetFolderId, row.folderPath);
    const place = dest.created ? `new:${input.targetFolderId ?? ""}:${row.folderPath.toLowerCase()}` : `id:${dest.id ?? ""}`;
    const inFolder = dest.created ? [] : input.existing.filter((item) => (item.folderId ?? null) === dest.id);
    // Same stem, other extension, in this destination folder: a different file, so it takes its full name.
    if (numberHeldByOtherExtension(key, ext, inFolder, numbers, place)) {
      row.number = vaultNumberWithExtension(row.filename);
      key = row.number.trim().toLowerCase();
    }
    const scoped = `${place}|${key}`;
    const exts = numbers.get(scoped) ?? new Set<string>();
    exts.add(ext);
    numbers.set(scoped, exts);
    const identity = `${dest.id ?? "new"}|${dest.created ? row.folderPath.toLowerCase() : ""}|${key}|${ext}`;
    const prior = inFolder.find((item) => sameVaultFile(row.number, row.filename, item));
    const again = claimed.has(identity);
    if (!prior && !again) {
      claimed.add(identity);
      continue;
    }
    row.duplicate = true;
    const sameFolder = Boolean(prior);
    if (input.conflict === "revision" && prior) {
      row.status = "revision";
      row.existingId = prior.id;
      row.message = "Added as a new revision.";
      continue;
    }
    if (input.conflict === "revision" && !prior) {
      claimed.add(identity);
      continue;
    }
    row.status = "skip";
    row.plotKey = "";
    row.plotFilename = "";
    row.plotSize = 0;
    row.message = prior
      ? sameFolder
        ? "Already in this folder."
        : "Already in the vault."
      : "Same number as another file in this add.";
  }
}

function destinationFolder(
  folders: readonly AddFolderRef[],
  targetId: string | null,
  folderPath: string,
): { id: string | null; created: boolean } {
  if (!folderPath) return { id: targetId, created: false };
  let parent = targetId;
  for (const part of folderPath.split("/")) {
    const found = folders.find(
      (folder) => (folder.parentId ?? null) === parent && folder.name.toLowerCase() === part.toLowerCase(),
    );
    if (!found) return { id: null, created: true };
    parent = found.id;
  }
  return { id: parent, created: false };
}
