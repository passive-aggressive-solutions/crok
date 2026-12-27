/**
 * Materials tabs on the Jobs screen.
 *
 * Files is first. Job material stays on the left beside it. Estimate and
 * Purchase requests sit at the right end of the row, under Project Manager.
 * The file manager is the Files tab only.
 * A different job still opens on Estimate. That is the material work this
 * card is for. A `view` query (`files`, `material`, `estimate`, `requests`)
 * opens that tab instead. `tab=jobs` is the All jobs list and is not a material tab.
 */

export type JobMaterialsTab = "estimate" | "material" | "requests" | "files" | "financials";

export const DEFAULT_JOB_MATERIALS_TAB: JobMaterialsTab = "estimate";

export const JOB_MATERIALS_TABS: readonly { id: JobMaterialsTab; label: string }[] = [
  { id: "files", label: "Files" },
  { id: "material", label: "Job material" },
  { id: "estimate", label: "Estimate" },
  { id: "requests", label: "Purchase requests" },
];

/** Left cluster, then the right-aligned cluster under Project Manager. Financials is last, and only when the caller may see it. */
export function jobMaterialsTabLayout(showFinancials = false): { start: JobMaterialsTab[]; end: JobMaterialsTab[] } {
  const end: JobMaterialsTab[] = ["estimate", "requests"];
  if (showFinancials) end.push("financials");
  return { start: ["files", "material"], end };
}

const VIEW_ALIAS: Record<string, JobMaterialsTab> = {
  files: "files",
  file: "files",
  material: "material",
  "job-material": "material",
  job: "material",
  estimate: "estimate",
  estimates: "estimate",
  requests: "requests",
  request: "requests",
  purchase: "requests",
  purchases: "requests",
  financials: "financials",
  financial: "financials",
};

/** A `view` query value, or null when it is not a material tab. */
export function parseJobMaterialsView(raw: string | null | undefined): JobMaterialsTab | null {
  const key = String(raw ?? "").trim().toLowerCase();
  return VIEW_ALIAS[key] ?? null;
}

/** The file manager is on screen only for the Files tab. */
export function showJobFileManager(tab: JobMaterialsTab): boolean {
  return tab === "files";
}

/**
 * The tab the Jobs screen should keep for the job that is open now.
 * The same job keeps its tab. A different job starts on the default tab.
 */
export function materialsTabForJob(
  remembered: { jobId: number | null; tab: JobMaterialsTab },
  jobId: number | null,
  fallback: JobMaterialsTab = DEFAULT_JOB_MATERIALS_TAB,
): { jobId: number | null; tab: JobMaterialsTab } {
  if (remembered.jobId === jobId) return remembered;
  return { jobId, tab: fallback };
}
