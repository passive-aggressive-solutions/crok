/**
 * Shared folder and trash rules for every place CROK manages folders.
 * Pure, no side effects, so `node --test` can load it and every area
 * (Job files today, more as they gain folders) applies the same rules:
 *
 * - Auto-created (seeded) folders are locked: no rename, no delete, and a
 *   folder that holds a locked one cannot be deleted either.
 * - User-created folders can be renamed and deleted by people with edit rights.
 * - Delete is a soft delete into the area's Trash. Restore puts an item back
 *   where it was, or at the area's top when that place is gone, with a new
 *   name if the old one is now taken.
 * - Permanently delete (and empty trash) is owner, developer, IT admin, or admin on that area's module.
 * - Trash older than TRASH_DAYS (default 30, env CROK_TRASH_DAYS) is purged.
 */

export type FolderLike = { name: string; locked: boolean };

export function checkRenameLocked(folder: FolderLike): string | null {
  return folder.locked ? `${folder.name} is a fixed folder. It keeps its name.` : null;
}

export function checkDeleteLocked(folder: FolderLike, inside: FolderLike[] = []): string | null {
  if (folder.locked) return `${folder.name} is a fixed folder. It stays.`;
  const fixed = inside.find((c) => c.locked);
  return fixed ? `${folder.name} holds the fixed folder ${fixed.name}, so it stays.` : null;
}

export type TrashActor = {
  isOwner: boolean;
  isDeveloper: boolean;
  role?: string;
  access?: Record<string, string>;
};

/** Permanently delete / empty trash: owner, developer, IT admin, or admin on the area's module. */
export function canPurgeTrash(me: TrashActor, moduleKey?: string): boolean {
  if (me.isOwner || me.isDeveloper) return true;
  const role = (me.role ?? "").trim().toLowerCase();
  if (role === "owner" || role === "developer" || role === "it_admin") return true;
  return moduleKey ? me.access?.[moduleKey] === "admin" : false;
}

export const PURGE_DENIED = "Only an owner, or an admin on this area, can permanently delete.";
export const IN_TRASH = "That file is in the trash. Restore it from Trash to open it.";

export const DEFAULT_TRASH_DAYS = 30;

export function trashDays(raw: string | undefined | null): number {
  const n = Math.floor(Number(raw));
  return Number.isFinite(n) && n >= 1 && n <= 3650 ? n : DEFAULT_TRASH_DAYS;
}

/** When a trashed item goes for good. */
export function purgeAt(deletedAt: Date | string, days = DEFAULT_TRASH_DAYS): Date {
  return new Date(new Date(deletedAt).getTime() + days * 86_400_000);
}

export function isPurgeDue(deletedAt: Date | string, now: Date, days = DEFAULT_TRASH_DAYS): boolean {
  return purgeAt(deletedAt, days).getTime() <= now.getTime();
}

/** Where a restored item lands: its old parent when that is still live, else the area top (null). */
export function restoreParent<T>(originalParent: T | null, parentLive: boolean): T | null {
  return originalParent != null && parentLive ? originalParent : null;
}

function splitExt(name: string): [string, string] {
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return [name, ""];
  return [name.slice(0, dot), name.slice(dot)];
}

/** A name not used among live siblings: "a.txt" becomes "a (2).txt" (or "a - Copy.txt" for copies). */
export function freeName(name: string, taken: Iterable<string>, mode: "copy" | "move" = "move"): string {
  const used = new Set([...taken].map((n) => n.toLowerCase()));
  if (!used.has(name.toLowerCase())) return name;
  const [stem, ext] = splitExt(name);
  for (let n = 1; n < 1000; n += 1) {
    const tag = mode === "copy" ? (n === 1 ? " - Copy" : ` - Copy (${n})`) : ` (${n + 1})`;
    const next = `${stem}${tag}${ext}`;
    if (!used.has(next.toLowerCase())) return next;
  }
  return `${stem} ${Date.now()}${ext}`;
}

/** Confirm text for a folder delete, shared by every area. */
export function trashSummary(counts: { files: number; subfolders: number }): string {
  const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
  const bits: string[] = [];
  if (counts.files) bits.push(plural(counts.files, "file"));
  if (counts.subfolders) bits.push(plural(counts.subfolders, "subfolder"));
  return bits.length ? `This also moves ${bits.join(" and ")} inside to Trash.` : "The folder is empty.";
}

// ---------- My Files (per-user cubby on the office host) ----------
// Folders the system makes on its own: "Office" (files made in the office apps)
// and "Transferred" (a removed user's files handed to the owner). They keep their
// name and stay. Keep in step with MY_FILES_LOCKED in scripts/office-session.js.
export const MY_FILES_LOCKED = ["Office", "Transferred"] as const;

/** Is this My Files folder path (a/b/c) one of the auto-created ones? */
export function isMyFilesLocked(path: string): boolean {
  return (MY_FILES_LOCKED as readonly string[]).includes(path);
}

/** My Files folder as a FolderLike, plus every locked folder under it, for checkDeleteLocked. */
export function myFilesFolder(path: string, all: string[] = []): { folder: FolderLike; inside: FolderLike[] } {
  const leaf = path.split("/").pop() || path;
  const inside = all.filter((f) => f.startsWith(`${path}/`)).map((f) => ({ name: f.split("/").pop() || f, locked: isMyFilesLocked(f) }));
  return { folder: { name: leaf, locked: isMyFilesLocked(path) }, inside };
}
