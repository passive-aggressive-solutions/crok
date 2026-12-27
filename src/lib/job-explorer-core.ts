/**
 * Job files explorer: pure rules shared by the server functions, the SQL ops
 * and the tests. No imports with side effects, so `node --test` can load it.
 */

import { checkDeleteLocked, checkRenameLocked, freeName } from "./folder-trash-core.ts";

export type JobFilesAccess = {
  access: Record<string, string>;
  isOwner: boolean;
  isDeveloper: boolean;
};

/** Seeing job files follows the Job module grant: anything above "none". */
export function canViewJobFiles(me: JobFilesAccess): boolean {
  if (me.isOwner || me.isDeveloper) return true;
  const level = me.access.job ?? "none";
  return level === "view" || level === "edit" || level === "admin";
}

/** Cut, paste, rename, delete and new folder need Job "edit" or "admin". */
export function canEditJobFiles(me: JobFilesAccess): boolean {
  if (me.isOwner || me.isDeveloper) return true;
  const level = me.access.job ?? "none";
  return level === "edit" || level === "admin";
}

export const VIEW_ONLY_MESSAGE = "Your role can see job files but not change them.";

export class JobFilesError extends Error {}

export function cleanName(value: string): string {
  const name = value.replace(/[/\\]/g, "").replace(/\0/g, "").replace(/\s+/g, " ").trim().slice(0, 240);
  if (!name || name === "." || name === "..") throw new JobFilesError("Give it a name.");
  return name;
}

/**
 * A name not already used in the destination (case-insensitive), Windows style:
 * copies become "a - Copy.txt", "a - Copy (2).txt"; moves become "a (2).txt".
 */
export function uniqueName(name: string, taken: Iterable<string>, mode: "copy" | "move"): string {
  return freeName(name, taken, mode);
}

export type FolderNode = {
  id: number;
  jobId: number;
  parentId: number | null;
  locked: boolean;
  name: string;
};

/** Files land in any folder of a job, main or sub. */
export function checkFileTarget(target: FolderNode | undefined): string | null {
  return target ? null : "That folder is gone. Refresh and try again.";
}

/**
 * Folder paste rules. Jobs hold two levels: main folders and their subfolders.
 * target null = the job's top level.
 */
export function checkFolderPaste(
  src: FolderNode,
  srcHasChildren: boolean,
  target: FolderNode | null,
  targetJobId: number,
  mode: "cut" | "copy",
): string | null {
  if (target && target.jobId !== targetJobId) return "That folder is not on this job.";
  if (mode === "cut" && src.locked) return `${src.name} is a fixed folder. It can be copied, not moved.`;
  if (target && target.id === src.id) return "A folder cannot go inside itself.";
  if (target && target.parentId != null) return "Subfolders hold files only. Paste the folder on a main folder.";
  if (target && srcHasChildren) return `${src.name} has subfolders, so it can only go at the top of a job.`;
  if (mode === "cut" && target && target.id === src.parentId) return "It is already there.";
  if (mode === "cut" && !target && src.parentId == null && src.jobId === targetJobId) return "It is already there.";
  return null;
}

export function checkRenameFolder(folder: FolderNode): string | null {
  return checkRenameLocked(folder);
}

/**
 * Fixed (seeded) folders stay, and so does any folder that holds one: deleting
 * the parent would take the fixed folder with it. Rules live in folder-trash-core.
 */
export function checkDeleteFolder(folder: FolderNode, inside: { name: string; locked: boolean }[] = []): string | null {
  return checkDeleteLocked(folder, inside);
}

/** Confirm text for a delete: how many files and subfolders go with it. */
export function deleteSummary(counts: { folders: number; subfolders: number; files: number }): string {
  const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
  const bits: string[] = [];
  if (counts.files) bits.push(plural(counts.files, "file"));
  if (counts.subfolders) bits.push(plural(counts.subfolders, "subfolder"));
  if (!counts.folders) return "";
  return bits.length ? `This also moves ${bits.join(" and ")} inside to Trash.` : "The folder is empty.";
}

/** A file checked out by someone else cannot be moved, renamed or deleted. */
export function checkoutBlock(files: { filename: string; locked_by: string | null }[], userId: string): string | null {
  const held = files.find((f) => f.locked_by && f.locked_by !== userId);
  return held ? `${held.filename} is checked out by someone else.` : null;
}
