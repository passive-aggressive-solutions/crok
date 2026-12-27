import { useQuery } from "@tanstack/react-query";
import { Link, createFileRoute, useRouter, useRouterState } from "@tanstack/react-router";
import { AppShell } from "@/components/app-shell";
import { DesktopCompanyDefault } from "@/components/desktop-company-default";
import { DeveloperTestDesk } from "@/components/developer-test-desk";
import { HomeOffices } from "@/components/home-offices";
import { OfficeLocations } from "@/components/office-locations";
import { ShopTimeSettings } from "@/components/shop-time-settings";
import { ModuleMaintenance } from "@/components/dependency-diagnostics";
import { ModuleScopePane } from "@/components/module-scope-pane";
import { PatchNoticeCard } from "@/components/patch-notice-card";
import { SystemMailPanel } from "@/components/system-mail-panel";
import { myAccess } from "@/lib/access";
import { getModuleOffline } from "@/lib/dependencies/desk";
import { cn } from "@/lib/cn";
import { getDeveloperTestDesk } from "@/lib/developer-test";
import { LEAVE_PROMPT, unsavedActive } from "@/lib/save-standard";

const TABS = [
  { id: "mail", label: "Mail" },
  { id: "time", label: "Time" },
  { id: "offices", label: "Office locations" },
  { id: "scope", label: "Scope" },
  { id: "home", label: "Home offices" },
  { id: "maintenance", label: "Maintenance" },
  { id: "developers", label: "Developer test" },
  { id: "desktop", label: "Desktop" },
] as const;
type TabId = (typeof TABS)[number]["id"];

export const Route = createFileRoute("/settings")({ component: ShopSettingsPage });

function tabFromSearch(search: string): TabId {
  const q = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  const tab = q.get("tab");
  if (tab === "time" || tab === "offices" || tab === "scope" || tab === "home" || tab === "developers" || tab === "maintenance" || tab === "desktop") return tab;
  return "mail";
}

function ShopSettingsPage() {
  const search = useRouterState({ select: (s) => s.location.searchStr });
  const router = useRouter();
  const tab = tabFromSearch(search);
  const developers = useQuery({ queryKey: ["developer-test"], queryFn: () => getDeveloperTestDesk() });
  const maintenance = useQuery({ queryKey: ["module-offline"], queryFn: () => getModuleOffline(), staleTime: 15_000, retry: false });
  const access = useQuery({ queryKey: ["my-access"], queryFn: () => myAccess(), staleTime: 30_000 });
  const tabs = TABS.filter((item) => {
    if (item.id === "developers") return developers.data?.canEdit;
    if (item.id === "maintenance") return maintenance.data?.canEdit;
    if (item.id === "desktop") return Boolean(access.data?.isOwner);
    if (item.id === "scope") return Boolean(access.data?.isOwner);
    return true;
  });
  const shown = tabs.some((item) => item.id === tab) ? tab : "mail";
  function pick(next: TabId) {
    if (next === tab) return;
    if (unsavedActive() && !window.confirm(LEAVE_PROMPT)) return;
    const url = next === "mail" ? "/settings" : `/settings?tab=${next}`;
    router.history.push(url);
  }
  const wide = shown === "offices" || shown === "home" || shown === "scope";
  return (
    <AppShell fill={wide}>
      <div
        className={cn(
          "flex min-h-0 flex-col",
          wide ? "h-full overflow-hidden" : "max-w-3xl",
        )}
        data-testid="shop-settings"
      >
        <div className="shrink-0">
          <h1 className="font-display text-2xl font-semibold tracking-tight">Settings</h1>
          <p className="mt-0.5">
            <Link
              to="/me"
              data-help="homeset-back"
              className="text-xs text-muted underline-offset-2 hover:text-fg hover:underline [@media(pointer:coarse)]:inline-flex [@media(pointer:coarse)]:min-h-11 [@media(pointer:coarse)]:items-center"
            >
              Back to Me
            </Link>
          </p>
          <p className="mt-0.5 text-xs text-muted">
            {shown === "offices"
              ? "Offices for this shop. Owner and Admin can change them. Everyone else can view."
                : shown === "scope"
                  ? "Which offices a module uses, and which module and offices in another company may read its parts. An owner sets this. A share is read-only."
                  : shown === "home"
                ? "Each person's home office. Owner and Admin can change it."
                  : shown === "time"
                  ? "The shop's week, overtime and clock. Owner and Admin can change them. Everyone else can view."
                  : shown === "developers"
                  ? "Who receives a read-only copy of approval mail. Owner and Admin."
                  : shown === "maintenance"
                    ? "Take a module offline. Admin rank or higher, and IT Admin."
                    : shown === "desktop"
                      ? "The desktop new people start on. An owner sets it. People already here keep their style."
                      : "Shop desk settings."}
          </p>
          <div role="tablist" aria-label="Shop settings" className="mt-2 flex flex-wrap gap-1 border-b border-border pb-px">
            {tabs.map((t) => (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={shown === t.id}
                data-testid={`shop-settings-tab-${t.id}`}
                data-help={t.id === "time" ? "homeset-time" : undefined}
                onClick={() => pick(t.id)}
                className={cn(
                  "h-8 rounded-t-sm border border-b-0 px-3 text-xs font-medium [@media(pointer:coarse)]:h-11 [@media(pointer:coarse)]:min-h-11",
                  shown === t.id ? "-mb-px border-border bg-surface text-fg" : "border-transparent text-muted hover:text-fg",
                )}
              >
                {t.label}
              </button>
            ))}
          </div>
        </div>
        <PatchNoticeCard />
        {shown === "time" ? <ShopTimeSettings /> : null}
        {shown === "offices" ? (
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden pt-2">
            <OfficeLocations />
          </div>
        ) : null}
        {shown === "scope" ? (
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden pt-2">
            <ModuleScopePane />
          </div>
        ) : null}
        {shown === "home" ? (
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden pt-2">
            <HomeOffices />
          </div>
        ) : null}
        {shown === "developers" ? <DeveloperTestDesk /> : null}
        {shown === "maintenance" ? (
          <div className="mt-4">
            <ModuleMaintenance />
          </div>
        ) : null}
        {shown === "desktop" ? <DesktopCompanyDefault /> : null}
        {shown === "mail" ? <SystemMailPanel /> : null}
      </div>
    </AppShell>
  );
}
