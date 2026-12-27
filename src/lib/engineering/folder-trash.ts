/**
 * Drawing-vault folder trash rules for the shared file browser.
 * Folders are rows in drawing_folders. The first open inserts Customers,
 * Product lines, and Disciplines. Those names are not a disciplines table
 * and they are not virtual. Delete sends the selection to Trash: a folder
 * includes only its own subfolders and drawings. A checked-out drawing blocks
 * the delete. An empty folder still goes to Trash.
 */

export const FOLDER_HAS_CHILDREN = "Move or remove the folders inside first.";
export const FOLDER_HAS_DRAWINGS = "That folder still has drawings. Move them out before you send it to Trash.";

export type TrashFolderRef = { id: string; parentId: string | null };
export type TrashDrawingRef = { folderId: string | null };

/** Kept for the structure remove path, which still refuses a folder that is not empty. */
export function vaultFolderTrashBlock(
  folderId: string,
  folders: readonly TrashFolderRef[],
  drawings: readonly TrashDrawingRef[],
): string | null {
  if (folders.some((folder) => folder.parentId === folderId)) return FOLDER_HAS_CHILDREN;
  if (drawings.some((drawing) => drawing.folderId === folderId)) return FOLDER_HAS_DRAWINGS;
  return null;
}

export type VaultDeleteFolder = { id: string; parentId: string | null; name: string };
export type VaultDeleteFile = { id: string; folderId: string | null; name: string; checkedOut: boolean };
export type VaultDeleteLine = { kind: "file" | "folder"; id: string; name: string };

export type VaultDeletePlan = {
  lines: VaultDeleteLine[];
  /** Selected folders plus their own descendants. */
  folderIds: string[];
  /** Drawings inside those folders, plus drawings selected on their own. */
  fileIds: string[];
  /** Folder ids to send. Descendants stay off this list; the server walks them. */
  requestFolderIds: string[];
  /** Selected drawings that are not already inside a selected folder. */
  requestFileIds: string[];
  emptyNote: string | null;
  block: string | null;
};

/** Names a checked-out drawing so delete can stop before anything is trashed. */
export function vaultCheckoutDeleteBlock(names: readonly string[]): string | null {
  const list = names.map((name) => name.trim()).filter(Boolean);
  if (!list.length) return null;
  if (list.length === 1) return `${list[0]} is checked out. Check it in before deleting it.`;
  return `${list.length} drawings are checked out. Check them in before deleting.`;
}

/**
 * The confirm list for one Delete.
 * A selected folder expands to its own subfolders and drawings.
 * A sibling folder and that sibling's drawings stay out.
 * A selected drawing is included even when no folder is selected.
 */
export function vaultDeletePlan(
  selection: readonly { kind: "file" | "folder"; id: string }[],
  folders: readonly VaultDeleteFolder[],
  files: readonly VaultDeleteFile[],
): VaultDeletePlan {
  const byId = new Map(folders.map((folder) => [folder.id, folder]));
  const kids = new Map<string, VaultDeleteFolder[]>();
  for (const folder of folders) {
    if (!folder.parentId || !byId.has(folder.parentId)) continue;
    const list = kids.get(folder.parentId) ?? [];
    list.push(folder);
    kids.set(folder.parentId, list);
  }
  for (const list of kids.values()) list.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));

  const selectedFolders = selection.filter((item) => item.kind === "folder").map((item) => item.id);
  const selectedFiles = selection.filter((item) => item.kind === "file").map((item) => item.id);
  const folderIds: string[] = [];
  const seenFolders = new Set<string>();
  const walk = (id: string) => {
    if (seenFolders.has(id) || !byId.has(id)) return;
    seenFolders.add(id);
    folderIds.push(id);
    for (const child of kids.get(id) ?? []) walk(child.id);
  };
  for (const id of selectedFolders) walk(id);

  const folderSet = new Set(folderIds);
  const fileById = new Map(files.map((file) => [file.id, file]));
  const fileIds: string[] = [];
  const seenFiles = new Set<string>();
  const pushFile = (id: string) => {
    if (seenFiles.has(id) || !fileById.has(id)) return;
    seenFiles.add(id);
    fileIds.push(id);
  };
  const contained = files.filter((file) => file.folderId != null && folderSet.has(file.folderId));
  contained.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  for (const file of contained) pushFile(file.id);
  for (const id of selectedFiles) pushFile(id);

  const empty: VaultDeletePlan = {
    lines: [],
    folderIds: [],
    fileIds: [],
    requestFolderIds: [],
    requestFileIds: [],
    emptyNote: null,
    block: null,
  };
  const block = vaultCheckoutDeleteBlock(fileIds.map((id) => fileById.get(id)!).filter((file) => file.checkedOut).map((file) => file.name));
  if (block) return { ...empty, block };

  const lines: VaultDeleteLine[] = [
    ...folderIds.map((id) => ({ kind: "folder" as const, id, name: byId.get(id)!.name })),
    ...fileIds.map((id) => ({ kind: "file" as const, id, name: fileById.get(id)!.name })),
  ];
  const descendant = folderIds.some((id) => !selectedFolders.includes(id));
  const emptyFolder = selectedFolders.length > 0 && selectedFiles.length === 0 && !descendant && fileIds.length === 0;
  const inside = new Set(fileIds.filter((id) => {
    const folderId = fileById.get(id)?.folderId;
    return folderId != null && folderSet.has(folderId);
  }));
  return {
    lines,
    folderIds,
    fileIds,
    requestFolderIds: selectedFolders.filter((id) => seenFolders.has(id)),
    requestFileIds: selectedFiles.filter((id) => seenFiles.has(id) && !inside.has(id)),
    emptyNote: emptyFolder ? (selectedFolders.length === 1 ? "This folder is empty." : "These folders are empty.") : null,
    block: null,
  };
}

/** Step-up scope for this delete. The server checks the same string. */
export function vaultDeleteScope(folderIds: readonly string[], fileIds: readonly string[]): string {
  return `f:${[...folderIds].sort().join(",")};d:${[...fileIds].sort().join(",")}`.slice(0, 200);
}

/** Files and folders in one Delete. Dropping folders was the silent no-op. */
export function vaultTrashTargets(items: readonly { kind: "file" | "folder"; id: string }[]): {
  files: string[];
  folders: string[];
} {
  return {
    files: items.filter((item) => item.kind === "file").map((item) => item.id),
    folders: items.filter((item) => item.kind === "folder").map((item) => item.id),
  };
}

export type EmptyTrashCounts = { removed: number; folders: number; held: number };

/** The note after Empty trash. Real counts, in words, so nothing depends on color. */
export function emptyTrashNote(result: EmptyTrashCounts | { error: string } | null | undefined): string {
  if (!result || !("removed" in result)) return "Not found";
  const parts: string[] = [];
  parts.push(result.removed === 1 ? "1 file" : `${result.removed} files`);
  if (result.folders) parts.push(result.folders === 1 ? "1 folder" : `${result.folders} folders`);
  const head = result.removed || result.folders ? `Trash emptied. Permanently removed ${parts.join(" and ")}.` : "Trash was already empty. Nothing was removed.";
  if (!result.held) return head;
  return `${head} ${result.held === 1 ? "1 file is" : `${result.held} files are`} under legal hold and stayed in Trash.`;
}
