import { cn } from "@/lib/cn";
import { ESTIMATE_DESK_TABS, type EstimateDeskTab } from "@/lib/estimate-desk-tabs";

/** One row of estimate desk tabs. It scrolls sideways on a narrow screen and does not wrap. */
export function EstimateDeskTabs({
  tab,
  onTab,
  compact = false,
  testId = "estimate-tabs",
  labelled = true,
}: {
  tab: EstimateDeskTab;
  onTab: (id: EstimateDeskTab) => void;
  compact?: boolean;
  testId?: string;
  /** The print copy skips ids so the on-screen row keeps the only labels. */
  labelled?: boolean;
}) {
  return (
    <div
      role="tablist"
      aria-label="Estimate"
      className="flex w-full min-w-0 flex-nowrap gap-1 overflow-x-auto overflow-y-hidden"
      data-testid={testId}
    >
      {ESTIMATE_DESK_TABS.map((item) => (
        <button
          key={item.id}
          type="button"
          role="tab"
          id={labelled ? `estimate-tab-${item.id}` : undefined}
          aria-selected={tab === item.id}
          aria-controls={labelled ? `estimate-panel-${item.id}` : undefined}
          data-testid={labelled ? `estimate-tab-${item.id}` : undefined}
          className={cn(
            "shrink-0 whitespace-nowrap rounded-sm",
            compact ? "h-7 px-2.5 text-xs font-semibold" : "h-10 px-3 text-sm font-medium",
            tab === item.id ? "bg-raised text-fg" : "text-muted hover:text-fg",
          )}
          onClick={() => onTab(item.id)}
        >
          {item.label}
        </button>
      ))}
    </div>
  );
}
