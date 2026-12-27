import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { StickySaveBar } from "@/components/save/sticky-save-bar";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { getApprovalDesk, saveApprovalDeskLevels } from "@/lib/approval-desk";
import { isPurchasingRole, type ApprovalLevel, type LevelKind } from "@/lib/approval-levels";
import { cn } from "@/lib/cn";
import { roleKey } from "@/lib/estimate-signoff-core";
import { ContractReviewSettings } from "@/components/contract-review-settings";
import { PHONE_TAPS } from "@/lib/tap";

type Tab = "timesheets" | "expenses" | "purchases" | "contract";
const TABS: { id: Tab; label: string }[] = [
  { id: "timesheets", label: "Timesheets" },
  { id: "expenses", label: "Expenses" },
  { id: "purchases", label: "Purchases" },
  { id: "contract", label: "Contract review" },
];

/**
 * Owner and admin set who approves, and at what amount or hours.
 * One screen, four tabs. Each tab keeps its own Save bar.
 */
export function ApprovalSettingsDesk({ initialTab }: { initialTab?: Tab }) {
  const q = useQuery({ queryKey: ["approval-desk"], queryFn: () => getApprovalDesk() });
  const [tab, setTab] = useState<Tab>(initialTab ?? "timesheets");
  const [dirty, setDirty] = useState(false);
  useEffect(() => {
    if (initialTab) setTab(initialTab);
  }, [initialTab]);

  function pick(next: Tab) {
    if (next === tab) return;
    if (dirty && !window.confirm("This tab has unsaved changes. Leave them behind?")) return;
    setDirty(false);
    setTab(next);
    const url = new URL(window.location.href);
    url.searchParams.set("tab", next);
    window.history.replaceState(null, "", `${url.pathname}${url.search}`);
  }

  const data = q.data;
  return (
    <div className={cn("mx-auto flex w-full min-w-0 max-w-3xl flex-col gap-3", PHONE_TAPS)} data-testid="approval-settings">
      <div className="shrink-0">
        <p className="text-[11px] uppercase tracking-wide text-muted">Approvals</p>
        <h1 className="font-display text-3xl font-semibold tracking-tight">Settings</h1>
        <p className="mt-1 text-sm text-muted">
          Who may approve timesheets, expenses, and purchases, and the contract review tiers and ranks.
          Levels and amounts only. Nobody is hard-coded. Owner and admin, this shop.
        </p>
        <p className="mt-1 text-sm">
          <a className="text-muted underline hover:text-fg" href="/approvals">Back to approvals</a>
        </p>
      </div>
      {q.isPending ? <p className="text-sm text-muted">Loading…</p> : null}
      {data && !data.canEdit ? (
        <p className="rounded-xl border border-border bg-surface p-4 text-sm text-muted" role="status">
          Only an owner or admin can change approval settings.
        </p>
      ) : null}
      {data?.canEdit ? (
        <>
          <div role="tablist" aria-label="Approval settings" className="flex shrink-0 flex-wrap gap-1" data-testid="approval-settings-tabs">
            {TABS.map((t) => (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={tab === t.id}
                onClick={() => pick(t.id)}
                className={cn("h-10 rounded-sm px-3 text-sm font-medium", tab === t.id ? "bg-raised text-fg" : "text-muted hover:text-fg")}
              >
                {t.label}
              </button>
            ))}
          </div>
          {tab === "timesheets" ? (
            <LevelTab
              key="timesheets"
              kind="timesheet"
              unit="hours"
              flag="supervisor"
              levels={data.timesheetLevels}
              roles={data.roles}
              switches={{ enabled: data.enabled, typeOn: data.timesheets }}
              note={data.writesCompanyDefault ? "You are editing the company default." : "These levels are for this shop."}
              onDirty={setDirty}
            />
          ) : null}
          {tab === "expenses" ? (
            <LevelTab
              key="expenses"
              kind="receipt"
              unit="dollars"
              flag="supervisor"
              levels={data.receiptLevels}
              roles={data.roles}
              switches={{ typeOn: data.receipts }}
              note="A receipt in a band waits for someone that band lists, or their supervisor when that box is on."
              onDirty={setDirty}
            />
          ) : null}
          {tab === "purchases" ? (
            <LevelTab
              key="purchases"
              kind="purchase"
              unit="dollars"
              flag="pm"
              levels={data.purchaseLevels}
              roles={data.roles.filter((r) => !isPurchasingRole(r.slug) && !isPurchasingRole(r.label))}
              note="Purchasing does not approve. The Project Manager does, when that box is on, or the roles on the band."
              onDirty={setDirty}
            />
          ) : null}
          {tab === "contract" ? <ContractReviewSettings key="contract" onDirty={setDirty} /> : null}
        </>
      ) : null}
    </div>
  );
}

function LevelTab({
  kind,
  unit,
  flag,
  levels,
  roles,
  switches,
  note,
  onDirty,
}: {
  kind: LevelKind;
  unit: "hours" | "dollars";
  flag: "supervisor" | "pm";
  levels: ApprovalLevel[];
  roles: { slug: string; label: string }[];
  switches?: { enabled?: boolean; typeOn?: boolean };
  note: string;
  onDirty: (dirty: boolean) => void;
}) {
  const qc = useQueryClient();
  const loaded = { levels, enabled: switches?.enabled, typeOn: switches?.typeOn };
  const [draft, setDraft] = useState<typeof loaded | null>(null);
  const [msg, setMsg] = useState("");
  const [error, setError] = useState("");
  const cur = draft ?? loaded;
  const dirty = JSON.stringify(cur) !== JSON.stringify(loaded);
  useEffect(() => {
    onDirty(dirty);
  }, [dirty, onDirty]);
  const save = useMutation({
    mutationFn: () =>
      saveApprovalDeskLevels({
        data: { kind, levels: cur.levels, enabled: cur.enabled, typeOn: cur.typeOn },
      }),
    onSuccess: () => {
      setMsg("Saved.");
      setError("");
      setDraft(null);
      void qc.invalidateQueries({ queryKey: ["approval-desk"] });
      void qc.invalidateQueries({ queryKey: ["approval-settings"] });
      void qc.invalidateQueries({ queryKey: ["my-approvals"] });
    },
    onError: (err) => setError(err instanceof Error ? err.message : "Could not save"),
  });
  const setLevels = (next: ApprovalLevel[]) => setDraft({ ...cur, levels: next });
  const flagLabel = flag === "pm" ? "Project Manager" : "Supervisor";
  return (
    <section className="grid min-h-0 gap-3 overflow-y-auto rounded-xl border border-border bg-surface p-4">
      <StickySaveBar
        edge="top"
        dirty={dirty}
        pending={save.isPending}
        error={error}
        saveLabel="Save levels"
        onSave={() => save.mutate()}
        onDiscard={() => {
          setDraft(null);
          setError("");
        }}
      />
      <p className="text-sm text-muted">{note}</p>
      {cur.enabled != null ? (
        <label className="flex min-h-10 items-center gap-2 text-sm">
          <input type="checkbox" checked={cur.enabled} onChange={(e) => setDraft({ ...cur, enabled: e.target.checked })} />
          Approvals on
        </label>
      ) : null}
      {cur.typeOn != null ? (
        <label className="flex min-h-10 items-center gap-2 text-sm">
          <input type="checkbox" checked={cur.typeOn} onChange={(e) => setDraft({ ...cur, typeOn: e.target.checked })} />
          {kind === "timesheet" ? "Timesheets need approval" : "Receipts need approval"}
        </label>
      ) : null}
      <p className="text-xs text-muted">
        {unit === "hours" ? "From is hours on the week." : "From is dollars."} A higher band also covers a lower amount.
        Nobody approves their own time, receipt, purchase, or a reimbursement paid to them.
      </p>
      {msg && !dirty ? <p className="text-sm text-muted" role="status">{msg}</p> : null}
      {cur.levels.map((level, i) => (
        <div key={`${level.from}-${i}`} className="grid gap-2 rounded-sm border border-border p-3" data-testid="approval-level">
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <span>{unit === "hours" ? "From hours" : "From $"}</span>
            <Input
              className="w-32"
              type="number"
              min={0}
              step="0.01"
              aria-label={`Level ${i + 1} starts at`}
              value={level.from}
              onChange={(e) => setLevels(cur.levels.map((x, j) => (j === i ? { ...x, from: Number(e.target.value) } : x)))}
            />
            <Button type="button" size="sm" variant="ghost" className="ml-auto" onClick={() => setLevels(cur.levels.filter((_, j) => j !== i))}>
              Remove
            </Button>
          </div>
          <label className="flex min-h-10 items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={flag === "pm" ? level.pm : level.supervisor}
              onChange={(e) =>
                setLevels(cur.levels.map((x, j) => (j === i ? { ...x, supervisor: flag === "supervisor" && e.target.checked, pm: flag === "pm" && e.target.checked } : x)))
              }
            />
            {flagLabel}
          </label>
          <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
            {roles.map((role) => {
              const slug = roleKey(role.slug);
              return (
                <label key={slug} className="flex min-h-10 items-center gap-1.5">
                  <input
                    type="checkbox"
                    checked={level.roles.includes(slug)}
                    onChange={(e) =>
                      setLevels(
                        cur.levels.map((x, j) =>
                          j === i ? { ...x, roles: e.target.checked ? [...x.roles, slug] : x.roles.filter((r) => r !== slug) } : x,
                        ),
                      )
                    }
                  />
                  {role.label}
                </label>
              );
            })}
          </div>
        </div>
      ))}
      <Button
        type="button"
        size="sm"
        variant="secondary"
        disabled={cur.levels.length >= 10}
        onClick={() => {
          const last = cur.levels[cur.levels.length - 1]?.from ?? 0;
          setLevels([...cur.levels, { from: last + (unit === "hours" ? 8 : 100), roles: [], supervisor: false, pm: false }]);
        }}
      >
        Add level
      </Button>
    </section>
  );
}
