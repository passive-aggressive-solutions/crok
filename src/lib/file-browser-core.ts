/**
 * Shared file-browser rules for Job files and My Files.
 * Pure: selection, sorting, which toolbar buttons light up, and the
 * fixed-folder block. Both screens use the same answers.
 */

export type SortKey = "name" | "type" | "size" | "at" | "by";

export type BrowserSortable = {
  kind: "folder" | "file";
  name: string;
  type: string;
  size: number;
  at: string;
  by: string;
};

export function sortBrowserItems<T extends BrowserSortable>(items: T[], key: SortKey, dir: 1 | -1): T[] {
  const val = (i: T): string | number =>
    key === "name" ? i.name.toLowerCase()
    : key === "type" ? (i.kind === "folder" ? "" : i.type)
    : key === "size" ? (i.kind === "folder" ? -1 : i.size)
    : key === "at" ? i.at
    : i.kind === "file" ? i.by.toLowerCase()
    : "";
  return items.slice().sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === "folder" ? -1 : 1;
    const x = val(a);
    const y = val(b);
    return (x < y ? -1 : x > y ? 1 : 0) * dir || a.name.localeCompare(b.name);
  });
}

export function applySelection(
  order: readonly string[],
  sel: ReadonlySet<string>,
  anchor: string | null,
  key: string,
  e: { ctrlKey: boolean; metaKey: boolean; shiftKey: boolean },
): { sel: Set<string>; anchor: string } {
  if (e.shiftKey && anchor) {
    const a = order.indexOf(anchor);
    const b = order.indexOf(key);
    if (a >= 0 && b >= 0) {
      const [lo, hi] = a < b ? [a, b] : [b, a];
      const next = new Set(e.ctrlKey || e.metaKey ? sel : []);
      for (const k of order.slice(lo, hi + 1)) next.add(k);
      return { sel: next, anchor };
    }
  }
  if (e.ctrlKey || e.metaKey) {
    const next = new Set(sel);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    return { sel: next, anchor: key };
  }
  return { sel: new Set([key]), anchor: key };
}

export type BrowserCanInput = {
  canEdit: boolean;
  /** This location accepts a new folder (the caller decides depth). */
  allowNewFolder: boolean;
  /** This location accepts an upload. */
  allowUpload: boolean;
  /** Clipboard can land in this location. */
  allowPaste: boolean;
  picked: number;
  pickedFiles: number;
  /** A selected folder is itself fixed. A parent of a fixed folder does not count. */
  lockedPicked: boolean;
  oneLockedFolder: boolean;
};

/** Same enablement Jobs uses: buttons follow the selection, not a separate mode. */
export function browserCan(input: BrowserCanInput) {
  const one = input.picked === 1;
  return {
    newFolder: input.canEdit && input.allowNewFolder,
    upload: input.canEdit && input.allowUpload,
    cut: input.canEdit && input.picked > 0 && !input.lockedPicked,
    copy: input.canEdit && input.picked > 0,
    paste: input.canEdit && input.allowPaste,
    rename: input.canEdit && one && !input.oneLockedFolder,
    del: input.canEdit && input.picked > 0 && !input.lockedPicked,
    download: input.pickedFiles > 0,
  };
}

export function fixedFolderBlock(
  items: { kind: "folder" | "file"; name: string; locked: boolean; holdsLockedName?: string }[],
): string | null {
  for (const i of items) {
    if (i.kind !== "folder") continue;
    if (i.locked) return `${i.name} is a fixed folder. It stays.`;
    if (i.holdsLockedName) return `${i.name} holds the fixed folder ${i.holdsLockedName}, so it stays.`;
  }
  return null;
}

export function renameLockedBlock(item: { kind: "folder" | "file"; name: string; locked: boolean }): string | null {
  return item.kind === "folder" && item.locked ? `${item.name} is a fixed folder. It keeps its name.` : null;
}

/** A folder cannot be pasted into itself or into something inside it. */
export function folderPasteTargetOk(folderPaths: readonly string[], target: string): boolean {
  return folderPaths.every((f) => f !== target && !target.startsWith(`${f}/`));
}

/** Drop nested folders when an ancestor is already in the set. */
export function topFolders(paths: readonly string[]): string[] {
  return paths.filter((p) => !paths.some((o) => o !== p && (p === o || p.startsWith(`${o}/`))));
}

/** Files that live inside a selected folder are removed with that folder. */
export function filesOutsideFolders<T extends { folder: string }>(files: readonly T[], folderPaths: readonly string[]): T[] {
  return files.filter((f) => !folderPaths.some((p) => f.folder === p || f.folder.startsWith(`${p}/`)));
}

/**
 * Trashed files keep counting against the quota until Delete forever.
 * Jobs leaves soft-deleted rows on disk until purge. My Files does the same:
 * used = live files + trash + unfinished uploads.
 */
export function quotaIncludesTrash(usage: { filesBytes: number; trashBytes: number; uploadBytes: number }): number {
  return usage.filesBytes + usage.trashBytes + usage.uploadBytes;
}

export function browserBytes(n: number) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.ceil(n / 1024)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

export function browserType(name: string, contentType: string) {
  const dot = name.lastIndexOf(".");
  if (dot > 0) return `${name.slice(dot + 1).toUpperCase()} file`;
  return contentType.split("/")[1]?.toUpperCase() || "File";
}

export function browserStamp(iso: string) {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    month: "2-digit",
    day: "2-digit",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(d);
}
