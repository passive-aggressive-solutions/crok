/**
 * What the material panel does with a sheet-sync response.
 * An empty body, a timeout, and a failed job are all errors the person can see.
 */
import type { BlockPlan } from "./assembly-block-sheet.ts";

export const ASSEMBLY_BLOCK_POLL_MS = 1500;

export const ASSEMBLY_SYNC_EMPTY = "The sheet did not come back. Try the sync again.";

export type AssemblySyncStep =
  | { kind: "wait"; id: string; sheetsDone: number; sheetsTotal: number }
  | { kind: "ready"; id: string; plan: BlockPlan }
  | { kind: "error"; message: string };

function countOf(value: unknown): number {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.floor(n);
}

function isPlan(value: unknown): value is BlockPlan {
  return Boolean(value && typeof value === "object" && Array.isArray((value as BlockPlan).assemblies));
}

/** A timeout, an empty body, or a job that is not running or ready. */
export function nextAssemblySync(result: unknown, err?: unknown): AssemblySyncStep {
  if (err) {
    const message = err instanceof Error && err.message.trim() ? err.message.trim() : "Could not read that workbook.";
    return { kind: "error", message };
  }
  if (!result || typeof result !== "object") return { kind: "error", message: ASSEMBLY_SYNC_EMPTY };
  const row = result as Record<string, unknown>;
  const id = typeof row.id === "string" ? row.id.trim() : "";
  if (!id) return { kind: "error", message: ASSEMBLY_SYNC_EMPTY };
  if (row.state === "failed") {
    const message = typeof row.message === "string" && row.message.trim() ? row.message.trim() : "Could not read that workbook.";
    return { kind: "error", message };
  }
  if (row.state === "running") {
    return { kind: "wait", id, sheetsDone: countOf(row.sheetsDone), sheetsTotal: countOf(row.sheetsTotal) };
  }
  if (row.state === "ready" && isPlan(row.plan)) return { kind: "ready", id, plan: row.plan };
  return { kind: "error", message: ASSEMBLY_SYNC_EMPTY };
}

export function assemblyBlockProgress(done: number, total: number): string {
  if (total > 0) return `Reading the workbook… ${done} of ${total} tabs`;
  return "Reading the workbook…";
}

/** What Apply to drafts tells the shop. A published revision is left as stored. */
export function assemblyDraftApplyNote(input: {
  draftLines: number;
  publishedSkipped: number;
  descriptions?: number;
  lineDescriptions?: number;
  partDescriptions?: number;
  partLines?: number;
}): string {
  const lines = Number(input.draftLines);
  const count = Number.isFinite(lines) && lines > 0 ? Math.floor(lines) : 0;
  let text = count === 1 ? "Updated 1 draft line." : `Updated ${count} draft lines.`;
  const restored = Number(input.descriptions);
  if (Number.isFinite(restored) && restored > 0) {
    text += restored === 1 ? " Restored 1 description that was the letter L." : ` Restored ${restored} descriptions that were the letter L.`;
  }
  const lineRestored = Number(input.lineDescriptions);
  if (Number.isFinite(lineRestored) && lineRestored > 0) {
    text += lineRestored === 1
      ? " Restored 1 line description that was the letter L."
      : ` Restored ${lineRestored} line descriptions that were the letter L.`;
  }
  const parts = Number(input.partDescriptions);
  const partLines = Number(input.partLines);
  if ((Number.isFinite(parts) && parts > 0) || (Number.isFinite(partLines) && partLines > 0)) {
    const partCount = Number.isFinite(parts) && parts > 0 ? Math.floor(parts) : 0;
    const lineCount = Number.isFinite(partLines) && partLines > 0 ? Math.floor(partLines) : 0;
    text += ` Restored ${partCount} catalog ${partCount === 1 ? "description" : "descriptions"} and ${lineCount} draft ${lineCount === 1 ? "line" : "lines"} from the sheet.`;
  }
  const held = Number(input.publishedSkipped);
  if (Number.isFinite(held) && held > 0) {
    return `${text} The current revision is published. Create a new revision to take the change.`;
  }
  return text;
}
