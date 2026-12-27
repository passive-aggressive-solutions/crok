import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Link } from "@tanstack/react-router";
import { CompanyData } from "@/components/company-data";
import { CompanyShops } from "@/components/company-shops";
import { ModuleScopePane } from "@/components/module-scope-pane";
import { OfficeLocations } from "@/components/office-locations";
import { Input, Label } from "@/components/ui/input";
import { MutationStatus } from "@/components/save/save-status";
import { StickySaveBar } from "@/components/save/sticky-save-bar";
import { cn } from "@/lib/cn";
import { getCompany, saveCompany } from "@/lib/company";
import { listCompanyShops } from "@/lib/shop-switch";
import { LEAVE_PROMPT, unsavedActive } from "@/lib/save-standard";
import { setWindowsEnabled } from "@/lib/windows";
import { useWindowsStatus } from "@/lib/windows-popup";

const TABS = [
  { id: "company", label: "Company" },
  { id: "offices", label: "Office locations" },
  { id: "scope", label: "Scope" },
  { id: "data", label: "Company data" },
] as const;
type TabId = (typeof TABS)[number]["id"] | "shops";

export function CompanySettings() {
  const shops = useQuery({ queryKey: ["company-shops"], queryFn: () => listCompanyShops() });
  const canManage = shops.data?.canManage === true;
  const tabs = canManage ? [...TABS, { id: "shops" as const, label: "Shops" }] : [...TABS];
  const [tab, setTab] = useState<TabId>("company");
  useEffect(() => {
    try {
      const saved = localStorage.getItem("crok.company-settings.tab");
      if (saved === "offices" || saved === "scope" || saved === "data" || saved === "shops") setTab(saved);
    } catch {
      /* ignore */
    }
  }, []);
  function pick(next: TabId) {
    if (next === tab) return;
    if (unsavedActive() && !window.confirm(LEAVE_PROMPT)) return;
    setTab(next);
    try {
      localStorage.setItem("crok.company-settings.tab", next);
    } catch {
      /* ignore */
    }
  }
  const active: TabId = tab === "shops" && !canManage ? "company" : tab;
  return (
    <div
      className="flex min-h-0 flex-1 flex-col gap-2 overflow-hidden"
      data-testid="company-settings"
    >
      <div className="shrink-0">
        <h1 className="font-display text-2xl font-semibold tracking-tight">Settings</h1>
        <p className="mt-0.5 text-xs text-muted">
          {active === "shops"
            ? "Shops on this install. An owner can add one."
            : active === "scope"
              ? "Which offices a module uses, and which module and offices in another company may read its parts. A share is read-only."
              : active === "offices"
            ? "Offices for this shop. The first one is the main office. Archive an office instead of deleting it."
            : active === "data"
              ? "Export, restore, or reset this company. Owner only."
              : "The company record: name and shop id."}
        </p>
      </div>
      <div role="tablist" aria-label="Company settings" className="flex flex-wrap gap-1 border-b border-border pb-px">
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={active === t.id}
            data-testid={`company-settings-tab-${t.id}`}
            onClick={() => pick(t.id)}
            className={cn(
              "h-8 rounded-t-sm border border-b-0 px-3 text-xs font-medium",
              active === t.id ? "-mb-px border-border bg-surface text-fg" : "border-transparent text-muted hover:text-fg",
            )}
          >
            {t.label}
          </button>
        ))}
      </div>
      {active === "scope" ? (
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          <ModuleScopePane />
        </div>
      ) : active === "offices" ? (
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          <OfficeLocations />
        </div>
      ) : active === "data" ? (
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          <CompanyData />
        </div>
      ) : active === "shops" ? (
        <CompanyShops />
      ) : (
        <CompanyRecord />
      )}
    </div>
  );
}

function CompanyRecord() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["company"], queryFn: () => getCompany() });
  const [name, setName] = useState("");
  const [shopId, setShopId] = useState("");
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!q.data) return;
    setName(q.data.name);
    setShopId(q.data.shopId);
  }, [q.data]);
  const save = useMutation({
    mutationFn: saveCompany,
    onSuccess: (next) => { qc.setQueryData(["company"], next); setError(null); },
    onError: (err) => setError(err instanceof Error ? err.message : "Could not save"),
  });
  const dirty = q.data != null && (name !== q.data.name || shopId !== q.data.shopId);
  return (
    <div className="flex shrink-0 flex-col items-start gap-3" data-testid="company-record">
      <form
        className="w-full max-w-3xl rounded-xl border border-border bg-surface"
        onSubmit={(e) => { e.preventDefault(); if (dirty) save.mutate({ data: { name, shopId } }); }}
      >
        <div className="flex flex-wrap items-center justify-end border-b border-border px-3">
          <StickySaveBar
            edge="inline"
            className="py-1.5"
            dirty={dirty}
            pending={save.isPending}
            error={error}
            onSave={() => save.mutate({ data: { name, shopId } })}
            onDiscard={() => {
              if (!q.data) return;
              setName(q.data.name);
              setShopId(q.data.shopId);
              setError(null);
            }}
          />
        </div>
        <div className="grid gap-3 px-3 pt-3 sm:grid-cols-2">
          <div><Label htmlFor="co-name">Company</Label><Input id="co-name" value={name} onChange={(e) => setName(e.target.value)} /></div>
          <div><Label htmlFor="co-shop">Shop id</Label><Input id="co-shop" value={shopId} onChange={(e) => setShopId(e.target.value)} /></div>
        </div>
        <p className="px-3 pb-3 pt-2 text-xs text-muted">
          Module status (Live, Beta, Planned…) is on{" "}
          <Link to="/desk" search={{ pane: "modules" }} className="underline underline-offset-2">Company Modules</Link>.
        </p>
      </form>
      <WindowsModuleSetting />
    </div>
  );
}

/** Optional Windows (Guacamole) module. Off hides the tab everywhere and stops every Guacamole call. */
function WindowsModuleSetting() {
  const qc = useQueryClient();
  const status = useWindowsStatus();
  const toggle = useMutation({
    mutationFn: (enabled: boolean) => setWindowsEnabled({ data: { enabled } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["windows-status"] }),
  });
  const s = status.data;
  if (!s?.canManage) return null;
  const note = !s.enabled
    ? "Off: the Windows tab is hidden."
    : !s.configured
      ? "On, but Guacamole is not configured (GUAC_URL), so the tab stays hidden."
      : s.signinError
        ? s.signinError
        : s.mode === "sso"
          ? "On: opens with your CROK sign-in. If the desktop drops, CROK reconnects."
          : "On: automatic sign-in needs GUAC_JSON_SECRET. CROK does not open a separate login.";
  return (
    <section className="w-fit max-w-full rounded-xl border border-border bg-surface px-3 py-2" data-testid="windows-module">
      <h2 className="text-[11px] font-semibold uppercase tracking-[0.14em] text-muted">Features</h2>
      <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1">
        <label className="inline-flex items-center gap-2 text-sm font-medium">
          <input
            type="checkbox"
            checked={s.enabled}
            disabled={toggle.isPending}
            onChange={(e) => toggle.mutate(e.target.checked)}
          />
          Windows (remote desktop)
        </label>
        <p className="text-xs text-muted">{note}</p>
        <MutationStatus pending={toggle.isPending} error={toggle.isError} success={toggle.isSuccess} onRetry={() => toggle.mutate(!s.enabled)} />
      </div>
      {toggle.error ? <p className="mt-1 text-xs text-danger">{(toggle.error as Error).message}</p> : null}
    </section>
  );
}
