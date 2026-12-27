/**
 * The one CROK file picker: Open and Save as for the office
 * editors, built so other modules can reuse it. Pure, so node --test runs it.
 *
 * Places (left tree):
 * - My files: the person's own files on the office host (their cubby).
 * - Jobs: job storage folders on the jobs this person's role and shop can see
 *   (the same server guard as the job desk: Job view to open, Job edit to save).
 * - Recent: files this person opened from the picker, kept in this browser.
 * A place the person cannot reach is never listed; the server refuses it anyway.
 */
import type { OfficeKind } from "./office.ts";

export type PickerMode = "open" | "save";

export type MineFile = { source: "mine"; id: string; name: string; ext: string; folder: string; updatedAt?: string };

export type JobFile = {
  source: "job";
  fileId: number;
  filename: string;
  jobId: number;
  number: string;
  jobName: string;
  folderId: number;
  folder: string;
  at?: string;
  /** Who has it checked out, when that is someone else. */
  heldBy?: string | null;
};

export type PickedFile = MineFile | JobFile;

export type SaveDest =
  | { source: "mine"; folder: string; name: string }
  | { source: "job"; jobId: number; number: string; folderId: number; folder: string; name: string };

/** The only extension each editor opens and saves (the office host maps kind by extension). */
export function officeExtFor(kind: OfficeKind): string {
  if (kind === "cell") return "xlsx";
  if (kind === "word") return "docx";
  if (kind === "slide") return "pptx";
  return "pdf";
}

export function splitExt(filename: string): { base: string; ext: string } {
  const m = /^(.*\S)\.([A-Za-z0-9]{1,10})$/.exec(String(filename ?? "").trim());
  return m ? { base: m[1].trim(), ext: m[2].toLowerCase() } : { base: String(filename ?? "").trim(), ext: "" };
}

/** True when this editor can open the file. */
export function opensIn(kind: OfficeKind, filename: string): boolean {
  return splitExt(filename).ext === officeExtFor(kind);
}

/** "Office/Reports" -> ["Office", "Office/Reports"] (each level a tree row). */
export function folderAncestors(path: string): string[] {
  const parts = String(path ?? "").split("/").filter(Boolean);
  return parts.map((_, i) => parts.slice(0, i + 1).join("/"));
}

export type MineFolderNode = { path: string; name: string; depth: number };

/** Flat, sorted My files folder rows with depth, including parents that only exist as a prefix. */
export function mineFolderRows(folders: readonly string[], files: readonly { folder: string }[]): MineFolderNode[] {
  const all = new Set<string>();
  for (const f of [...folders, ...files.map((x) => x.folder)]) for (const p of folderAncestors(f)) all.add(p);
  return [...all]
    .sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }))
    .map((path) => {
      const parts = path.split("/");
      return { path, name: parts[parts.length - 1] ?? path, depth: parts.length - 1 };
    });
}

/** A Recent row. `at` is when it was opened (ms). */
export type RecentEntry =
  | { source: "mine"; id: string; name: string; ext: string; folder: string; at: number }
  | { source: "job"; fileId: number; filename: string; jobId: number; number: string; folder: string; folderId: number; at: number };

export const RECENT_MAX = 12;

export function recentKey(userId: string): string {
  return `crok-file-recent:v1:${userId}`;
}

function sameRecent(a: RecentEntry, b: RecentEntry): boolean {
  if (a.source === "mine" && b.source === "mine") return a.id === b.id;
  if (a.source === "job" && b.source === "job") return a.fileId === b.fileId;
  return false;
}

/** Newest first, no duplicates, at most RECENT_MAX. */
export function pushRecent(list: readonly RecentEntry[], entry: RecentEntry): RecentEntry[] {
  return [entry, ...list.filter((e) => !sameRecent(e, entry))].slice(0, RECENT_MAX);
}

export function parseRecent(raw: string | null): RecentEntry[] {
  if (!raw) return [];
  try {
    const list = JSON.parse(raw) as unknown;
    if (!Array.isArray(list)) return [];
    const out: RecentEntry[] = [];
    for (const e of list as Record<string, unknown>[]) {
      if (!e || typeof e !== "object" || typeof e.at !== "number") continue;
      if (e.source === "mine" && typeof e.id === "string" && /^[a-f0-9]{16}$/.test(e.id) && typeof e.name === "string") {
        out.push({ source: "mine", id: e.id, name: e.name, ext: String(e.ext ?? ""), folder: String(e.folder ?? ""), at: e.at });
      } else if (e.source === "job" && Number.isInteger(e.fileId) && Number.isInteger(e.jobId) && typeof e.filename === "string") {
        out.push({
          source: "job",
          fileId: Number(e.fileId),
          filename: e.filename,
          jobId: Number(e.jobId),
          number: String(e.number ?? ""),
          folder: String(e.folder ?? ""),
          folderId: Number(e.folderId ?? 0),
          at: e.at,
        });
      }
      if (out.length >= RECENT_MAX) break;
    }
    return out;
  } catch {
    return [];
  }
}

export function recentFromPick(file: PickedFile, at: number): RecentEntry {
  if (file.source === "mine") return { source: "mine", id: file.id, name: file.name, ext: file.ext, folder: file.folder, at };
  return {
    source: "job",
    fileId: file.fileId,
    filename: file.filename,
    jobId: file.jobId,
    number: file.number,
    folder: file.folder,
    folderId: file.folderId,
    at,
  };
}

/** Where a file lives, in words: "My files / Office" or "Job 000123-2026 / Drawings". */
export function placeLabel(file: { source: "mine"; folder: string } | { source: "job"; number: string; folder: string }): string {
  if (file.source === "mine") return file.folder ? `My files / ${file.folder}` : "My files";
  return `Job ${file.number} / ${file.folder}`;
}

/** Can this picker show Jobs at all? Open needs Job view; Save as needs Job edit. */
export function jobsVisible(mode: PickerMode, rights: { view: boolean; edit: boolean } | null | undefined): boolean {
  if (!rights) return false;
  return mode === "open" ? rights.view : rights.edit;
}

/** Filter jobs by number, name or client. */
export function matchJob(job: { number: string; name: string; client?: string }, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return [job.number, job.name, job.client ?? ""].some((v) => v.toLowerCase().includes(q));
}

/** The name box: keep the editor's extension; returns the full file name or an error. */
export function saveName(raw: string, kind: OfficeKind): { ok: true; base: string; filename: string } | { ok: false; error: string } {
  const ext = officeExtFor(kind);
  let text = String(raw ?? "").trim();
  if (text.toLowerCase().endsWith(`.${ext}`)) text = text.slice(0, -(ext.length + 1)).trim();
  if (!text) return { ok: false, error: "Name the file first." };
  if (/[\\/:*?"<>|]/.test(text) || [...text].some((ch) => ch.charCodeAt(0) < 32)) return { ok: false, error: "That name has a character a file name can't use." };
  if (text.length > 80) return { ok: false, error: "That name is too long." };
  const other = /\.([A-Za-z0-9]{1,8})$/.exec(text);
  if (other && other[1].toLowerCase() !== ext) return { ok: false, error: `Keep the .${ext} extension.` };
  return { ok: true, base: text, filename: `${text}.${ext}` };
}

/** My files folder for copies of job files being edited (removed again when the tab closes). */
export const JOB_COPY_FOLDER = "Office/Job copies";
