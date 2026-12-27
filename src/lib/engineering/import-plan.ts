/**
 * Dry-run plan: revision order, duplicates, conflicts, and the quota stop.
 * Nothing here writes. The run follows this order.
 */

export type ConflictChoice = "skip" | "revision" | "rename";

export type SourceFile = {
  ordinal: number;
  relativePath: string;
  filename: string;
  folderPath: string;
  size: number;
  sha256: string;
  revision: string;
  version: string;
  state: string;
  title: string;
  drawingNumber: string;
  description: string;
  category: string;
  jobNumber: string;
  createdBy: string;
  checkedIn: string;
  properties: Record<string, string>;
  /** Filled from the title block when the CSV left material blank. */
  material?: string;
  fieldSources?: {
    partNumber: "" | "csv" | "title" | "props";
    title: "" | "csv" | "title" | "props";
    description: "" | "csv" | "title" | "props";
    revision: "" | "csv" | "title" | "props";
    material: "" | "csv" | "title" | "props";
  };
  titleBlock?: "" | "ok" | "unavailable" | "off" | "skipped";
  unsupported: boolean;
  missing: boolean;
  headerOk: boolean;
  detail: string;
};

export type VaultHit = {
  drawingId: string;
  drawingNumber: string;
  revision: string;
  filename: string;
  sha256: string;
  /** Null is the library root. Omit only in tests that have no folders. */
  folderId?: string | null;
};

export type PlanFolder = { id: string; parentId: string | null; name: string };

export type PlanPlace = { folders: readonly PlanFolder[]; targetFolderId: string | null };

/** Where a relative path lands. `fresh` means a folder on that path does not exist yet. */
export function importDestination(
  folders: readonly PlanFolder[],
  targetId: string | null,
  folderPath: string,
): { id: string | null; fresh: boolean } {
  const trimmed = folderPath.trim().replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
  if (!trimmed) return { id: targetId, fresh: false };
  let parent = targetId;
  for (const part of trimmed.split("/")) {
    const found = folders.find(
      (folder) => (folder.parentId ?? null) === parent && folder.name.toLowerCase() === part.toLowerCase(),
    );
    if (!found) return { id: null, fresh: true };
    parent = found.id;
  }
  return { id: parent, fresh: false };
}

export type PlanAction = "import" | "revision" | "skip" | "rename" | "unsupported" | "missing" | "quota";

export type PlannedFile = SourceFile & {
  action: PlanAction;
  message: string;
  plannedNumber: string;
};

type Slot = { sha: string; filename: string; number: string; revision: string; place: string };

function keyOf(revision: string, version: string): [number, number, string, number] {
  const text = revision.trim();
  const versionNum = /^\d+$/.test(version.trim()) ? Number(version.trim()) : 0;
  if (!text) return [0, 0, "", versionNum];
  if (/^\d+$/.test(text)) return [1, Number(text), "", versionNum];
  return [2, 0, text.toUpperCase(), versionNum];
}

function compareKey(a: [number, number, string, number], b: [number, number, string, number]): number {
  if (a[0] !== b[0]) return a[0] - b[0];
  if (a[1] !== b[1]) return a[1] - b[1];
  if (a[2] < b[2]) return -1;
  if (a[2] > b[2]) return 1;
  return a[3] - b[3];
}

function extensionOfName(filename: string): string {
  const base = (filename.split(/[/\\]/).pop() ?? filename).trim().toLowerCase();
  const dot = base.lastIndexOf(".");
  if (dot <= 0) return "";
  return base.slice(dot + 1);
}

/** Same drawing number in the same folder is one drawing. Another folder is a different drawing. */
export function groupKey(file: Pick<SourceFile, "drawingNumber" | "folderPath" | "filename">): string {
  const folder = file.folderPath.trim().toLowerCase();
  const number = file.drawingNumber.trim().toLowerCase();
  const name = file.filename.trim().toLowerCase();
  if (number) return `n:${folder}|${number}|${extensionOfName(name)}`;
  return `p:${folder}|${name}`;
}

function same(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

function isDuplicate(file: SourceFile, slots: Slot[]): boolean {
  if (!file.sha256) return false;
  return slots.some((slot) => {
    if (slot.sha !== file.sha256) return false;
    const name = same(slot.filename, file.filename);
    const rev =
      file.drawingNumber.trim() !== "" &&
      same(slot.number, file.drawingNumber) &&
      same(slot.revision, file.revision);
    return name || rev;
  });
}

/** True when the slot's file has the same extension, or the slot has no file name to tell. */
function sameExtension(slot: Slot, file: SourceFile): boolean {
  if (!slot.filename.trim()) return true;
  return extensionOfName(slot.filename.trim().toLowerCase()) === extensionOfName(file.filename.trim().toLowerCase());
}

/**
 * Same stem, other extension (X.stl next to an X.step drawing) is a different file.
 * Drawing numbers are unique in a shop, so that file takes its full name as its number.
 */
function here(slots: readonly Slot[], place: string): Slot[] {
  return slots.filter((slot) => slot.place === place);
}

function numberForExtension(file: SourceFile, slots: Slot[]): SourceFile {
  if (!file.drawingNumber.trim()) return file;
  const holders = slots.filter((slot) => same(slot.number, file.drawingNumber));
  if (!holders.length || holders.some((slot) => sameExtension(slot, file))) return file;
  const full = (file.filename.split(/[/\\]/).pop() ?? file.filename).trim().slice(0, 80);
  return full ? { ...file, drawingNumber: full } : file;
}

function isConflict(file: SourceFile, slots: Slot[]): boolean {
  if (!file.sha256) return false;
  return slots.some((slot) => {
    if (!slot.sha || slot.sha === file.sha256) return false;
    const sameRev = same(slot.revision, file.revision);
    const byNumber = file.drawingNumber.trim() !== "" && same(slot.number, file.drawingNumber) && sameExtension(slot, file) && sameRev;
    const byName = same(slot.filename, file.filename) && sameRev;
    return byNumber || byName;
  });
}

function numberTaken(file: SourceFile, slots: Slot[]): boolean {
  if (!file.drawingNumber.trim()) return false;
  return slots.some((slot) => same(slot.number, file.drawingNumber) && sameExtension(slot, file));
}

function renamedNumber(file: SourceFile, slots: Slot[]): string {
  const base = file.drawingNumber.trim() || file.filename.replace(/\.[^./\\]+$/, "") || "drawing";
  const taken = new Set(slots.map((slot) => slot.number.trim().toLowerCase()).filter(Boolean));
  let n = 2;
  let candidate = `${base}~${n}`.slice(0, 80);
  while (taken.has(candidate.toLowerCase())) {
    n += 1;
    candidate = `${base}~${n}`.slice(0, 80);
  }
  return candidate;
}

function writes(action: PlanAction): boolean {
  return action === "import" || action === "revision" || action === "rename";
}

/**
 * Order each drawing's revisions, then stop at the first file that would pass the quota.
 * `quotaRemaining` null means the volume has no quota set.
 */
function placeOf(file: Pick<SourceFile, "folderPath">, located?: PlanPlace): string {
  if (!located) return `path:${file.folderPath.trim().toLowerCase()}`;
  const dest = importDestination(located.folders, located.targetFolderId, file.folderPath);
  if (dest.fresh) return `fresh:${located.targetFolderId ?? ""}:${file.folderPath.trim().toLowerCase()}`;
  return `id:${dest.id ?? ""}`;
}

export function planImport(
  files: readonly SourceFile[],
  existing: readonly VaultHit[],
  conflict: ConflictChoice,
  quotaRemaining: number | null,
  located?: PlanPlace,
): PlannedFile[] {
  const slots: Slot[] = existing.map((hit) => ({
    sha: hit.sha256,
    filename: hit.filename,
    number: hit.drawingNumber,
    revision: hit.revision,
    place: located ? `id:${hit.folderId ?? ""}` : "path:",
  }));
  const groups = new Map<string, SourceFile[]>();
  for (const file of files) {
    const key = file.unsupported || file.missing ? `x:${file.ordinal}` : groupKey(file);
    const list = groups.get(key) ?? [];
    list.push(file);
    groups.set(key, list);
  }
  const orderedGroups = [...groups.values()].sort((a, b) => a[0]!.ordinal - b[0]!.ordinal);
  const planned: PlannedFile[] = [];
  for (const group of orderedGroups) {
    const sorted = [...group].sort((a, b) => {
      const cmp = compareKey(keyOf(a.revision, a.version), keyOf(b.revision, b.version));
      return cmp === 0 ? a.ordinal - b.ordinal : cmp;
    });
    let opened = false;
    for (const original of sorted) {
      const place = placeOf(original, located);
      const inFolder = here(slots, place);
      const file = original.missing || original.unsupported ? original : numberForExtension(original, inFolder);
      let action: PlanAction = "import";
      let message = "";
      let plannedNumber = file.drawingNumber.trim();
      if (file.missing) {
        action = "missing";
        message = "The CSV lists this file, and the export does not have it.";
      } else if (file.unsupported || !file.headerOk) {
        action = "unsupported";
        message = file.detail || (file.unsupported ? "That file type is blocked." : "That file's contents do not match its name.");
      } else if (!file.size) {
        action = "unsupported";
        message = "That file is empty.";
      } else if (isDuplicate(file, inFolder)) {
        action = "skip";
        message = "Already in the vault.";
      } else if (isConflict(file, inFolder)) {
        if (conflict === "skip") {
          action = "skip";
          message = "Skipped. That drawing is already in the vault.";
        } else if (conflict === "rename") {
          action = "rename";
          plannedNumber = renamedNumber(file, inFolder);
          message = `Imported as ${plannedNumber}.`;
        } else {
          action = "revision";
          message = "Added as a revision.";
        }
      } else if (opened || numberTaken(file, inFolder)) {
        action = "revision";
        message = "Added as a revision.";
      } else {
        action = "import";
        message = "New drawing.";
      }
      if (writes(action)) {
        opened = true;
        slots.push({
          sha: file.sha256,
          filename: file.filename,
          number: plannedNumber,
          revision: file.revision,
          place,
        });
      }
      planned.push({ ...original, action, message, plannedNumber });
    }
  }
  if (quotaRemaining == null) return planned;
  let room = quotaRemaining;
  let stopped = false;
  return planned.map((file) => {
    if (!writes(file.action)) return file;
    if (stopped || file.size > room) {
      stopped = true;
      return { ...file, action: "quota", message: "Stopped before the volume quota." };
    }
    room -= file.size;
    return file;
  });
}

export type PlanCounts = {
  files: number;
  drawings: number;
  revisions: number;
  bytes: number;
  conflicts: number;
  duplicates: number;
  unsupported: number;
  missing: number;
  quota: number;
};

export function countPlan(files: readonly PlannedFile[]): PlanCounts {
  const counts: PlanCounts = {
    files: files.length,
    drawings: 0,
    revisions: 0,
    bytes: 0,
    conflicts: 0,
    duplicates: 0,
    unsupported: 0,
    missing: 0,
    quota: 0,
  };
  for (const file of files) {
    if (file.action === "import" || file.action === "rename") {
      counts.drawings += 1;
      counts.revisions += 1;
      counts.bytes += file.size;
    } else if (file.action === "revision") {
      counts.revisions += 1;
      counts.bytes += file.size;
    }
    if (file.action === "skip") counts.duplicates += file.message.startsWith("Already") ? 1 : 0;
    if (file.action === "skip" || file.action === "rename") counts.conflicts += file.message.startsWith("Already") ? 0 : 1;
    if (file.action === "unsupported") counts.unsupported += 1;
    if (file.action === "missing") counts.missing += 1;
    if (file.action === "quota") counts.quota += 1;
  }
  return counts;
}
