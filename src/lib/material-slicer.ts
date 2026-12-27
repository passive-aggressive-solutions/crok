import { materialReviewCostLines } from "./cost-blocks-core.ts";
import { orderedSections, sectionKey } from "./estimate-sections-core.ts";
import type { MaterialSummarySource } from "./material-summary.ts";
import { lineMarkups } from "./totals.ts";
import type { Job, LineItem } from "./types.ts";

/**
 * Rows the Material Slicer shows.
 * Estimate lines first, then material rows from a cost block that is in use.
 * Filters in the pop-out do not change these rows.
 */
export function materialSlicerLines(job: Job): MaterialSummarySource[] {
  const sections = job.sections ?? [];
  const review: LineItem[] = materialReviewCostLines(job.costBlocks).map((line) => ({
    id: line.id,
    projectId: job.id,
    section: line.section,
    partNumber: line.partNumber,
    description: line.description,
    qty: line.qty,
    unit: line.unit,
    unitCost: line.unitCost,
    sortOrder: 0,
  }));
  return [...job.items, ...review].map((row) => ({
    id: row.id,
    section: sectionKey(row, sections),
    partNumber: row.partNumber,
    description: row.description,
    qty: row.qty,
    unit: row.unit,
    unitCost: row.unitCost,
    misc: lineMarkups(job, row).misc,
  }));
}

/** Named sections, in estimate order. The pop-out uses this for group order. */
export function materialSlicerSectionOrder(job: Job): string[] {
  return orderedSections(job.sections ?? []).map((section) => section.name);
}
