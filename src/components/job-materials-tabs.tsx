import { cn } from "@/lib/cn";
import {
  JOB_MATERIALS_TABS,
  jobMaterialsTabLayout,
  type JobMaterialsTab,
} from "@/lib/job-materials-tab";

const TABS: { id: JobMaterialsTab; label: string }[] = [
  ...JOB_MATERIALS_TABS,
  { id: "financials", label: "Financials" },
];

/** Files and Job material on the left. Estimate, requests, and Financials on the right. */
export function JobMaterialsTabRow({
  tab,
  showFinancials,
  onPick,
  className,
}: {
  tab: JobMaterialsTab;
  showFinancials: boolean;
  onPick: (tab: JobMaterialsTab) => void;
  className?: string;
}) {
  const layout = jobMaterialsTabLayout(showFinancials);
  const button = (id: JobMaterialsTab) => {
    const item = TABS.find((row) => row.id === id);
    if (!item) return null;
    const selected = tab === id;
    return (
      <button
        key={id}
        type="button"
        role="tab"
        id={`job-mat-tab-${id}`}
        aria-selected={selected}
        aria-controls={`job-mat-panel-${id}`}
        data-testid={`job-mat-tab-${id}`}
        onClick={() => onPick(id)}
        className={cn(
          "h-10 rounded-sm px-3 text-sm font-medium sm:h-8 sm:text-xs",
          selected ? "bg-raised text-fg" : "text-muted hover:text-fg",
        )}
      >
        {item.label}
      </button>
    );
  };
  return (
    <div role="tablist" aria-label="Job" className={cn("flex shrink-0 flex-wrap items-center gap-1", className)}>
      <div className="flex flex-wrap gap-1">{layout.start.map(button)}</div>
      <div className="ml-auto flex flex-wrap justify-end gap-1" data-testid="job-materials-tab-end">
        {layout.end.map(button)}
      </div>
    </div>
  );
}
