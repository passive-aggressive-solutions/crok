/** Estimate desk tabs. The choice lives in ?tab= on this estimate. Estimate is the default and omits the param. */

export const ESTIMATE_DESK_TABS = [
  { id: "estimate", label: "Estimate" },
  { id: "review", label: "Contract review" },
  { id: "job-info", label: "Info" },
  { id: "schedule", label: "Schedule" },
  { id: "markup", label: "Markup" },
  { id: "project-costs", label: "Project costs" },
  { id: "field-costs", label: "Field costs" },
  { id: "cost", label: "Cost" },
  { id: "material-slicer", label: "Material Slicer" },
  { id: "builder", label: "Builder" },
] as const;

export type EstimateDeskTab = (typeof ESTIMATE_DESK_TABS)[number]["id"];

export type EstimateDeskSearch = { tab?: Exclude<EstimateDeskTab, "estimate"> };

const TAB_IDS = new Set<string>(ESTIMATE_DESK_TABS.map((tab) => tab.id));

export function estimateDeskTab(raw: unknown): EstimateDeskTab {
  return typeof raw === "string" && TAB_IDS.has(raw) ? (raw as EstimateDeskTab) : "estimate";
}

/** Unknown values and the default tab stay off the URL so refresh and back open Estimate. */
export function estimateDeskSearch(raw: unknown): EstimateDeskSearch {
  const tab = estimateDeskTab(raw);
  return tab === "estimate" ? {} : { tab };
}

export type EstimateDeskSession = {
  tab: EstimateDeskTab;
  /** The tab that was open before Material Slicer. Null when the slicer was opened directly. */
  prior: EstimateDeskTab | null;
  /** True while Material Slicer is the open tab and its pop-out is showing. */
  open: boolean;
};

/** Where the desk goes when the Material Slicer pop-out closes. Estimate when nothing else was open. */
export function materialSlicerReturnTab(prior: EstimateDeskTab | null | undefined): EstimateDeskTab {
  if (!prior || prior === "material-slicer") return "estimate";
  return prior;
}

/** Choosing Material Slicer opens the pop-out and remembers the tab underneath. Any other tab closes it. */
export function selectEstimateDeskTab(session: EstimateDeskSession, next: EstimateDeskTab): EstimateDeskSession {
  if (next === "material-slicer") {
    return {
      tab: "material-slicer",
      prior: session.tab === "material-slicer" ? session.prior : session.tab,
      open: true,
    };
  }
  return { tab: next, prior: null, open: false };
}

/** Closing the pop-out leaves Material Slicer so the desk is never an empty tab. */
export function closeMaterialSlicerTab(session: EstimateDeskSession): EstimateDeskSession {
  return {
    tab: materialSlicerReturnTab(session.prior),
    prior: null,
    open: false,
  };
}
