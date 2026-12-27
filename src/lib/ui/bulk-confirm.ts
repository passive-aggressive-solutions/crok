/**
 * A bulk confirm stays short. The title is a count. Five names show.
 * The rest open in one list. The caller keeps the step-up and the buttons
 * outside that list.
 */

const PREVIEW = 5;

export type BulkConfirmView = {
  title: string;
  preview: string[];
  more: string[];
};

function bareName(line: string): string {
  return line.replace(/^(?:File|Folder)\s+/, "").trim() || line.trim();
}

function bucket(line: string): string {
  if (line.startsWith("Folder ")) return "folders";
  const name = bareName(line).toLowerCase();
  if (name.endsWith(".dwg") || name.endsWith(".dxf")) return "drawings";
  if (name.endsWith(".pdf")) return "PDFs";
  return "files";
}

const ORDER = ["drawings", "PDFs", "folders", "files"];

/** "Delete 112 files (56 drawings + 56 PDFs)". One line stays the line itself. */
export function bulkConfirmView(lines: readonly string[], verb = "Delete"): BulkConfirmView {
  const names = lines.map(bareName);
  if (lines.length <= 1) {
    return { title: lines[0] ? `${verb} ${bareName(lines[0])}?` : `${verb}?`, preview: names, more: [] };
  }
  const counts = new Map<string, number>();
  for (const line of lines) {
    const key = bucket(line);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const parts = ORDER.filter((key) => counts.has(key)).map((key) => `${counts.get(key)} ${key}`);
  const allFiles = !counts.has("folders");
  const noun = allFiles ? "files" : "items";
  const detail = counts.size === 1 && counts.has("files") ? "" : parts.length ? ` (${parts.join(" + ")})` : "";
  return {
    title: `${verb} ${lines.length} ${noun}${detail}`,
    preview: names.slice(0, PREVIEW),
    more: names.slice(PREVIEW),
  };
}
