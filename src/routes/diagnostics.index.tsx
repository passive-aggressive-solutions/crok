import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { Suspense, lazy, useState } from "react";
import { AppShell } from "@/components/app-shell";
import { useAssistantPage } from "@/components/assistant-panel";
import { cn } from "@/lib/cn";
import { LAZY_LOAD_TIMEOUT_MS, loadWithTimeout } from "@/lib/chunk-reload";
import { getDiagnostics, getDiagnosticsAddons } from "@/lib/diagnostics";
import { DiagnosticsBadge, DependencyPanel } from "@/components/dependency-diagnostics";
import { CORE_TABS, ConfigurationCard, DatabaseTab, IngestFaultBanner, SystemTab } from "@/components/diagnostics-core";
import { ShopMfa } from "@/components/shop-mfa";
import { AlertsTab } from "@/components/alerts-tab";
import { PHONE_TAPS } from "@/lib/tap";

/**
 * Diagnostics desk. Core: database, system (disk, backups, services, mail test) and users. Opens on System.
 * The Infrastructure add-on (cluster, storage hosts, compute, power, map) is loaded lazily only
 * when that module is visible in CROKPIT > Company Modules (it is by default, so crok.us.com
 * looks the same). This file never statically imports the add-on.
 */
const InfrastructureDiagnostics = lazy(() =>
  loadWithTimeout(import("@/components/infrastructure-diagnostics"), LAZY_LOAD_TIMEOUT_MS, "Infrastructure diagnostics"),
);

export const Route = createFileRoute("/diagnostics/")({
  component: DiagnosticsPage,
});

const TABS = [...CORE_TABS, { id: "users", label: "Authenticated Users" }] as const;
type TabId = (typeof TABS)[number]["id"];

function DiagnosticsPage() {
  const q = useQuery({ queryKey: ["diagnostics"], queryFn: () => getDiagnostics(), refetchInterval: 8000 });
  const addons = useQuery({ queryKey: ["diagnostics-addons"], queryFn: () => getDiagnosticsAddons(), staleTime: 60_000 });
  if (addons.isPending) {
    return (
      <AppShell fill>
        <p className="px-1 text-sm text-muted">Checking…</p>
      </AppShell>
    );
  }
  if (addons.data?.infrastructure) {
    return (
      <Suspense fallback={<AppShell fill><p className="px-1 text-sm text-muted">Probing the rack…</p></AppShell>}>
        <InfrastructureDiagnostics core={q.data} />
      </Suspense>
    );
  }
  return <CoreDiagnostics d={q.data} />;
}

function CoreDiagnostics({ d }: { d: Awaited<ReturnType<typeof getDiagnostics>> | undefined }) {
  const [tab, setTab] = useState<TabId>("system");
  const down = d ? !d.select1 : null;
  useAssistantPage({ note: down ? "Database · not answering" : "" });
  return (
    <AppShell fill>
      <div className={`flex h-full min-h-0 flex-1 flex-col rounded-sm px-1 ${PHONE_TAPS}`}>
        <div className="shrink-0">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <h1 className="font-display text-2xl font-semibold tracking-tight">Diagnostics</h1>
            <DiagnosticsBadge dbDown={down} />
          </div>
          <div className="mt-3 flex gap-1 overflow-x-auto border-b border-border pb-px">
            {TABS.map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setTab(t.id)}
                className={cn("h-9 shrink-0 rounded-t-sm px-3 text-sm font-medium", tab === t.id ? "bg-raised text-fg" : "text-muted hover:text-fg")}
              >
                {t.label}
              </button>
            ))}
          </div>
        </div>
        <div className="mt-3 min-h-0 flex-1 overflow-y-auto pb-6">
          <IngestFaultBanner />
          {tab === "users" ? (
            <ShopMfa />
          ) : tab === "database" ? (
            <DatabaseTab />
          ) : tab === "configuration" ? (
            <ConfigurationCard />
          ) : tab === "dependencies" ? (
            <DependencyPanel />
          ) : tab === "alerts" ? (
            <AlertsTab />
          ) : (
            <SystemTab />
          )}
        </div>
      </div>
    </AppShell>
  );
}
