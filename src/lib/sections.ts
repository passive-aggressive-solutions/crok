export const SECTION_GROUPS = [
  "Labor",
  "Material",
  "Equipment",
  "Subcontract",
  "Freight",
  "Permits & Fees",
  "Rental",
  "Demo",
  "Mobilization",
  "Travel",
  "Supervision",
  "Consumables",
  "Cleanup",
  "Bond",
  "Misc",
] as const;

export type SectionGroup = (typeof SECTION_GROUPS)[number];

export const JOB_STATUSES = ["estimate", "won", "active", "closed"] as const;
export type JobStatus = (typeof JOB_STATUSES)[number];

export const CHANGE_STATUSES = ["open", "approved", "void"] as const;
export type ChangeStatus = (typeof CHANGE_STATUSES)[number];

export const UNITS = ["ea", "hr", "lf", "sf", "sy", "cy", "ls", "day", "wk", "mo"] as const;

export function parseBusinessTabs(raw: unknown): string[] {
  let arr: unknown[] = [];
  if (Array.isArray(raw)) arr = raw;
  else {
    const s = String(raw ?? "").trim();
    if (s) {
      try {
        const parsed = JSON.parse(s) as unknown;
        if (Array.isArray(parsed)) arr = parsed;
      } catch {
        arr = s.split(",").map((x) => x.trim());
      }
    }
  }
  const allowed = new Set<string>(SECTION_GROUPS);
  return [...new Set(arr.map(String).filter((t) => allowed.has(t)))];
}

export function groupOf(section: string): SectionGroup {
  for (const g of SECTION_GROUPS) {
    if (section === g || section.startsWith(`${g} `)) return g;
  }
  return "Misc";
}

export function bucketOf(section: string): string {
  const g = groupOf(section);
  if (section === g) return g;
  if (section.startsWith(`${g} `)) return section.slice(g.length + 1) || g;
  return section || g;
}

export const READY_LINES = [
  "Project desk is open. The alley still has mud.",
  "Won work only. Estimates wait in the other bay.",
  "Business Operating System Solution. Same shop, different clipboard.",
  "Baseline is locked. Changes are how we stay honest.",
];

export const STATUS_LABEL: Record<JobStatus, string> = {
  estimate: "Estimate",
  won: "Won",
  active: "Active",
  closed: "Closed",
};
