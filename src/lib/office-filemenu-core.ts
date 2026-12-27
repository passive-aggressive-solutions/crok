/**
 * Office apps (Spreadsheet, Document, Presentation, PDF): the ONLYOFFICE File
 * menu takes over Open's neighbours (Save copy as, Rename, Close), and every
 * CROK tab has its own ×. Pure helpers for those paths, so they can be tested.
 */
import { officeBaseName } from "./office-name-core.ts";

/**
 * The new title from ONLYOFFICE's events.onRequestRename. The docs say it is a
 * string without the extension; accept `{ title }` too, just in case.
 */
export function renameRequestTitle(data: unknown): string {
  if (typeof data === "string") return data;
  if (data && typeof data === "object" && typeof (data as { title?: unknown }).title === "string") {
    return (data as { title: string }).title;
  }
  return "";
}

export type EditorRename = { ok: true; name: string } | { ok: false; error: string };

/** Check a rename typed in the editor's File → Rename… box with the same rules as the tab rename. */
export function editorRename(data: unknown, ext: string, current: string): EditorRename {
  const parsed = officeBaseName(renameRequestTitle(data), ext);
  if (!parsed.ok) return parsed;
  if (parsed.name === current.trim()) return { ok: false, error: "" };
  return { ok: true, name: parsed.name };
}

type LinkLike = { number: string; folder: string; filename: string; readOnly?: boolean } | null | undefined;

/**
 * Tooltip on a tab: where the file saves (this was the note in the removed
 * button row) and how to rename. Empty tabs have no tooltip.
 */
export function officeTabTip(link: LinkLike, empty: boolean): string | undefined {
  if (empty) return undefined;
  const where = link
    ? link.readOnly
      ? `View only: job ${link.number} / ${link.folder}.`
      : `Editing ${link.filename} on job ${link.number} / ${link.folder}. Saves go back to the job.`
    : "Autosaves to My files. File → Download keeps a copy on this computer.";
  return `${where}\nDouble-click the tab name to rename.`;
}

/**
 * × on a tab (or File → Close in the editor): with other tabs open the tab
 * goes away; the last tab stays and turns into the empty "No file" tab.
 */
export function tabCloseThen(tabCount: number): "remove" | "empty" {
  return tabCount > 1 ? "remove" : "empty";
}
