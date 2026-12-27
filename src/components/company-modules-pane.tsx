import { useEffect, useState } from "react";
import { BadgeThresholds } from "@/components/badge-thresholds";
import { CockpitModules } from "@/components/cockpit-modules";
import { ModuleVolumeMap } from "@/components/module-storage";
import { cn } from "@/lib/cn";

const TAB_KEY = "crok.company-modules.tab";
const TABS = [
  { id: "modules", label: "Modules" },
  { id: "volumes", label: "Volumes" },
  { id: "badges", label: "Badges" },
] as const;
type TabId = (typeof TABS)[number]["id"];

function asTab(raw: string | null): TabId {
  if (raw === "volumes" || raw === "badges") return raw;
  return "modules";
}

/** Per-user tab pref (read after mount so SSR and first paint agree). */
function usePersistedTab(storageKey: string): [TabId, (t: TabId) => void] {
  const [tab, setTab] = useState<TabId>("modules");
  useEffect(() => {
    try {
      setTab(asTab(localStorage.getItem(storageKey)));
    } catch {
      /* ignore */
    }
  }, [storageKey]);
  const pick = (t: TabId) => {
    setTab(t);
    try {
      localStorage.setItem(storageKey, t);
    } catch {
      /* ignore */
    }
  };
  return [tab, pick];
}

/**
 * CROKPIT → Company Modules shell: Modules | Volumes tabs (roll-ups stay inside each tab).
 * Keeps status list and volume mapping on one pane without stacking both full-height.
 */
export function CompanyModulesPane({ badgesOnly = false }: { badgesOnly?: boolean } = {}) {
  const [tab, setTab] = usePersistedTab(TAB_KEY);
  const shown = badgesOnly ? "badges" : tab;
  const tabs = badgesOnly ? TABS.filter((item) => item.id === "badges") : TABS;
  return (
    <div className="flex h-full min-h-0 max-w-5xl flex-1 flex-col gap-3 overflow-hidden" data-testid="company-modules-pane">
      <div className="shrink-0">
        <h1 className="font-display text-2xl font-semibold tracking-tight">Company Modules</h1>
        <p className="mt-0.5 max-w-3xl text-xs text-muted">
          Every part of CROK and where it stands, plus disk space mapped to modules. Use the tabs to switch; roll up a
          group when it is in the way.
        </p>
      </div>
      <div
        role="tablist"
        aria-label="Company Modules"
        className="flex shrink-0 flex-wrap gap-1 border-b border-border pb-px"
        data-testid="company-modules-tabs"
      >
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={shown === t.id}
            data-testid={`company-modules-tab-${t.id}`}
            onClick={() => setTab(t.id)}
            className={cn(
              "h-8 rounded-t-sm border border-b-0 px-3 text-xs font-medium",
              shown === t.id
                ? "-mb-px border-border bg-surface text-fg"
                : "border-transparent text-muted hover:text-fg",
            )}
          >
            {t.label}
          </button>
        ))}
      </div>
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        {shown === "modules" ? (
          <div className="min-h-0 flex-1 overflow-y-auto">
            <CockpitModules hideChrome />
          </div>
        ) : null}
        {shown === "volumes" ? <ModuleVolumeMap tabMode /> : null}
        {shown === "badges" ? <BadgeThresholds /> : null}
      </div>
    </div>
  );
}
