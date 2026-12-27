import { createFileRoute } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Lock, Plus, Trash2 } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { dialogHost } from "@/lib/ui/pane-frame";
import { createPortal } from "react-dom";
import { AppShell } from "@/components/app-shell";
import { useAssistantPage } from "@/components/assistant-panel";
import { HourLaborLinks } from "@/components/hour-labor-links";
import { Button } from "@/components/ui/button";
import { Input, Label, Select } from "@/components/ui/input";
import { cn } from "@/lib/cn";
import { formatMoney, moneyInput } from "@/lib/money";
import { UNITS } from "@/lib/sections";
import {
  LABOR_LIST_TAB,
  LIST_TAB_YES,
  addListTabPlan,
  listTabActionState,
  visibleListTabs,
  type ListTab,
} from "@/lib/list-tabs-core";
import { addShopTab, deleteShopTab, listShopTabs, renameShopTab } from "@/lib/list-tabs";
import { ESTIMATE_SETUP_READ_ONLY } from "@/lib/estimate-setup-core";
import { useStickyBar } from "@/lib/sticky-obstruction";
import { useCanEditEstimateSetup } from "@/lib/use-estimate-setup";
import { listItemDescriptionNote, withListItemName } from "@/lib/tab-item-description";
import { deleteTabItem, listItemLockAccess, listTabItems, setTabItemLock, upsertTabItem } from "@/lib/tab-items";
import {
  listLockConfirmLabel,
  listLockConfirmed,
  listLockPromptClick,
  listLockPromptStart,
  listLockPromptType,
} from "@/lib/line-hours-core";
import { DensityToggle, useListDensity } from "@/components/list-density";
import type { TabItem } from "@/lib/types";
import { DesktopBestBanner } from "@/components/desktop-best-banner";

export const Route = createFileRoute("/lists")({ component: ListsPage });

function emptyForm(section: string) {
  return {
    id: undefined as number | undefined,
    section,
    code: "",
    name: "",
    description: "",
    uom: "ea",
    unitCost: "85",
  };
}

function formSnap(f: ReturnType<typeof emptyForm>) {
  return JSON.stringify({
    id: f.id ?? 0,
    section: f.section,
    code: f.code,
    name: f.name,
    description: f.description,
    uom: f.uom,
    unitCost: f.unitCost,
  });
}

function ListsPage() {
  const qc = useQueryClient();
  const setup = useCanEditEstimateSetup();
  const lockAccess = useQuery({
    queryKey: ["list-item-lock"],
    queryFn: () => listItemLockAccess(),
  });
  const canLock = lockAccess.data?.canLock === true;
  const [density, setDensity] = useListDensity("crok.lists.density", "condensed");
  const [formOpen, setFormOpen] = useState(false);
  const [lockPrompt, setLockPrompt] = useState(listLockPromptStart);
  useAssistantPage({});
  const [tab, setTab] = useState<string>("Labor");
  const [form, setForm] = useState(emptyForm("Labor"));
  const [loadedSnap, setLoadedSnap] = useState(() => formSnap(emptyForm("Labor")));
  const [error, setError] = useState<string | null>(null);
  const [tabDialog, setTabDialog] = useState<null | "rename" | "delete">(null);
  const [tabName, setTabName] = useState("");
  const [tabYes, setTabYes] = useState("");
  const [tabError, setTabError] = useState<string | null>(null);
  const [addingTab, setAddingTab] = useState(false);
  const [addName, setAddName] = useState("");
  const tabStripRef = useStickyBar("top");
  const tabsQ = useQuery({
    queryKey: ["list-tabs"],
    queryFn: () => listShopTabs(),
  });
  const shownTabs = useMemo(
    () => visibleListTabs(tabsQ.data?.tabs ?? []),
    [tabsQ.data?.tabs],
  );
  const canManage = tabsQ.data?.canManage === true;
  const listQ = useQuery({
    queryKey: ["tab-items", tab],
    queryFn: () => listTabItems({ data: { section: tab } }),
  });
  const items = listQ.data ?? [];
  const openItem = items.find((row) => row.id === form.id);
  const locking = !openItem?.locked;

  useEffect(() => {
    setLockPrompt(listLockPromptStart());
  }, [form.id, tab]);

  const save = useMutation({
    mutationFn: () =>
      upsertTabItem({
        data: {
          id: form.id,
          section: form.section,
          code: form.code,
          name: form.name,
          description: form.description || form.name,
          uom: form.uom,
          unitCost: Number(form.unitCost) || 0,
        },
      }),
    onSuccess: () => {
      const empty = emptyForm(tab);
      setForm(empty);
      setLoadedSnap(formSnap(empty));
      setFormOpen(false);
      setError(null);
      void qc.invalidateQueries({ queryKey: ["tab-items"] });
      if (tab === "Labor") void qc.invalidateQueries({ queryKey: ["job"] });
    },
    onError: (err) => setError(err instanceof Error ? err.message : "Could not save"),
  });
  const del = useMutation({
    mutationFn: (id: number) => deleteTabItem({ data: { id } }),
    onSuccess: () => {
      if (form.id) {
        const empty = emptyForm(tab);
        setForm(empty);
        setLoadedSnap(formSnap(empty));
        setFormOpen(false);
      }
      void qc.invalidateQueries({ queryKey: ["tab-items"] });
      void qc.invalidateQueries({ queryKey: ["list-tabs"] });
      if (tab === "Labor") void qc.invalidateQueries({ queryKey: ["job"] });
    },
  });

  const lock = useMutation({
    mutationFn: (locked: boolean) => {
      if (!form.id) throw new Error("Open an item first.");
      return setTabItemLock({ data: { id: form.id, locked, confirm: lockPrompt.confirm } });
    },
    onSuccess: () => {
      setLockPrompt(listLockPromptStart());
      setError(null);
      void qc.invalidateQueries({ queryKey: ["tab-items"] });
    },
    onError: (err) => setError(err instanceof Error ? err.message : "Could not lock"),
  });

  function askLock() {
    const next = listLockPromptClick(lockPrompt);
    setLockPrompt(next.prompt);
    if (!next.submit || form.id == null) return;
    lock.mutate(!openItem?.locked);
  }

  function edit(row: TabItem) {
    const next = {
      id: row.id,
      section: row.section,
      code: row.code,
      name: row.name,
      description: row.description,
      uom: row.uom,
      unitCost: moneyInput(row.unitCost),
    };
    setForm(next);
    setLoadedSnap(formSnap(next));
    setFormOpen(true);
    setLockPrompt(listLockPromptStart());
  }

  const addTab = useMutation({
    mutationFn: (label: string) => addShopTab({ data: { label } }),
    onSuccess: (res) => {
      setAddingTab(false);
      setAddName("");
      setTabError(null);
      qc.setQueryData(["list-tabs"], (current: { tabs: ListTab[]; canManage: boolean } | undefined) => {
        if (!current) return current;
        const tabs = current.tabs.some((row) => row.key === res.key)
          ? current.tabs.map((row) => (row.key === res.key ? { ...row, hidden: false, label: res.label } : row))
          : [...current.tabs, { key: res.key, label: res.label, custom: true, hidden: false, itemCount: 0 }];
        return { ...current, tabs };
      });
      setTab(res.key);
      const empty = emptyForm(res.key);
      setForm(empty);
      setLoadedSnap(formSnap(empty));
      setFormOpen(false);
      void qc.invalidateQueries({ queryKey: ["list-tabs"] });
    },
    onError: (err) => setTabError(err instanceof Error ? err.message : "Could not add the tab"),
  });
  const renameTab = useMutation({
    mutationFn: () => renameShopTab({ data: { key: tab, label: tabName, confirm: tabYes } }),
    onSuccess: () => {
      setTabDialog(null);
      setTabYes("");
      setTabError(null);
      void qc.invalidateQueries({ queryKey: ["list-tabs"] });
    },
    onError: (err) => setTabError(err instanceof Error ? err.message : "Could not rename the tab"),
  });
  const removeTab = useMutation({
    mutationFn: () => deleteShopTab({ data: { key: tab, confirm: tabYes } }),
    onSuccess: () => {
      setTabDialog(null);
      setTabYes("");
      setTabError(null);
      setTab(LABOR_LIST_TAB);
      const empty = emptyForm(LABOR_LIST_TAB);
      setForm(empty);
      setLoadedSnap(formSnap(empty));
      setFormOpen(false);
      void qc.invalidateQueries({ queryKey: ["list-tabs"] });
    },
    onError: (err) => setTabError(err instanceof Error ? err.message : "Could not delete the tab"),
  });

  useEffect(() => {
    if (!tabsQ.isSuccess || addTab.isPending) return;
    if (!shownTabs.some((row) => row.key === tab)) setTab(LABOR_LIST_TAB);
  }, [shownTabs, tab, tabsQ.isSuccess, addTab.isPending]);

  const dirty = setup.canEdit && formSnap(form) !== loadedSnap;
  const canSave = setup.canEdit && (form.id ? dirty : Boolean(form.name.trim()));
  const selected = shownTabs.find((row) => row.key === tab) ?? shownTabs[0];
  const countReady = listQ.isSuccess && selected?.key === tab;
  const tabActions = listTabActionState({
    canManage,
    key: selected?.key ?? tab,
    itemCount: countReady ? items.length : Number.POSITIVE_INFINITY,
  });
  const tabNote = !countReady && selected?.key !== LABOR_LIST_TAB ? "" : tabActions.note;
  const deleteDisabled = tabActions.deleteDisabled || !countReady;
  const addPlan = addListTabPlan({ tabs: tabsQ.data?.tabs ?? shownTabs, label: addName });
  const renameReady = tabYes.trim() === LIST_TAB_YES && tabName.trim() !== "" && tabName.trim() !== selected?.label;

  return (
    <AppShell>
      <DesktopBestBanner screen="lists" />
      <div className="sticky top-[var(--app-header,0px)] z-20 -mx-3 bg-bg px-3 pb-2 sm:-mx-4 sm:px-4">
      <h1 className="font-display text-3xl font-semibold tracking-tight">Lists</h1>
      <p className="mt-1 max-w-2xl text-sm text-muted">
        Shop prices for labor and the other estimate tabs. Everyone in the shop uses this list.
        A new line picks up the rate here. Changing a rate does not change lines already on an estimate.
      </p>
      {setup.ready && !setup.canEdit ? (
        <p className="mt-2 max-w-2xl text-sm text-muted">{ESTIMATE_SETUP_READ_ONLY}</p>
      ) : null}

      <div ref={tabStripRef} className="mt-3 flex gap-1 overflow-x-auto pb-1" data-help="lists-tabs">
        {shownTabs.map((g) => (
          <button
            key={g.key}
            type="button"
            data-testid="list-tab"
            onClick={() => {
              setTab(g.key);
              const empty = emptyForm(g.key);
              setForm(empty);
              setLoadedSnap(formSnap(empty));
              setFormOpen(false);
              setTabDialog(null);
            }}
            className={cn(
              "h-9 shrink-0 rounded-sm px-3 text-sm font-medium",
              tab === g.key ? "bg-ok text-primary-fg" : "bg-raised text-fg hover:bg-border",
            )}
          >
            {g.label}
          </button>
        ))}
        {setup.canEdit ? (
          <button
            type="button"
            className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-sm border border-border bg-raised text-fg hover:border-fg"
            aria-label="Add tab"
            title="Add tab"
            data-testid="add-list-tab"
            onClick={() => {
              setAddingTab((open) => !open);
              setAddName("");
              setTabError(null);
            }}
          >
            <Plus className="size-3.5" aria-hidden />
          </button>
        ) : null}
      </div>
      {addingTab && setup.canEdit ? (
        <form
          className="mt-2 flex flex-wrap items-center gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (!addPlan.ok || addTab.isPending) return;
            addTab.mutate(addName);
          }}
        >
          <Input
            autoFocus
            aria-label="New tab"
            data-testid="add-list-tab-name"
            className="h-9 w-44"
            placeholder="Tab name"
            value={addName}
            onChange={(event) => {
              setAddName(event.target.value);
              setTabError(null);
            }}
          />
          <Button type="submit" size="sm" disabled={!addPlan.ok || addTab.isPending}>
            {addTab.isPending ? "Adding…" : "Add"}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={() => {
              setAddingTab(false);
              setAddName("");
              setTabError(null);
            }}
          >
            Cancel
          </Button>
          {tabError ? <p className="text-sm text-danger">{tabError}</p> : null}
        </form>
      ) : null}
      {tabActions.show && selected ? (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="sm"
            variant="secondary"
            data-testid="list-tab-rename"
            disabled={tabActions.renameDisabled}
            onClick={() => {
              setTabName(selected.label);
              setTabYes("");
              setTabError(null);
              setTabDialog("rename");
            }}
          >
            Rename
          </Button>
          <Button
            type="button"
            size="sm"
            variant="secondary"
            data-testid="list-tab-delete"
            disabled={deleteDisabled}
            onClick={() => {
              setTabYes("");
              setTabError(null);
              setTabDialog("delete");
            }}
          >
            Delete
          </Button>
          {tabNote ? (
            <p className="text-sm text-muted" data-testid="list-tab-note">
              {tabNote}
            </p>
          ) : null}
        </div>
      ) : null}

      {formOpen ? (
      <form
        data-help="lists-form"
        className="mt-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (!canSave) {
            if (!form.name.trim()) setError("Name is required");
            return;
          }
          save.mutate();
        }}
      >
      <fieldset
        disabled={!setup.canEdit}
        className="grid grid-cols-1 gap-3 rounded-xl border border-border bg-surface p-4 disabled:opacity-80 sm:grid-cols-2 lg:grid-cols-6"
      >
        <div>
          <Label htmlFor="l-code">Code</Label>
          <Input
            id="l-code"
            value={form.code}
            onChange={(e) => setForm({ ...form, code: e.target.value })}
            placeholder="Optional"
          />
        </div>
        <div className="sm:col-span-2">
          <Label htmlFor="l-name">Name</Label>
          <Input
            id="l-name"
            value={form.name}
            onChange={(e) => {
              const nextName = e.target.value;
              setForm((current) => withListItemName(current, nextName));
            }}
            placeholder="Journeyman"
          />
        </div>
        <div>
          <Label htmlFor="l-uom">UOM</Label>
          <Select
            id="l-uom"
            value={form.uom}
            onChange={(e) => setForm({ ...form, uom: e.target.value })}
          >
            {UNITS.map((u) => (
              <option key={u} value={u}>
                {u}
              </option>
            ))}
          </Select>
        </div>
        <div>
          <Label htmlFor="l-cost">Unit cost</Label>
          <Input
            id="l-cost"
            inputMode="decimal"
            value={form.unitCost}
            onChange={(e) => setForm({ ...form, unitCost: e.target.value })}
          />
        </div>
        <div className="sm:col-span-6">
          <Label htmlFor="l-desc">Description</Label>
          <Input
            id="l-desc"
            value={form.description}
            onChange={(e) => setForm({ ...form, description: e.target.value })}
            placeholder="Fills in on the estimate — still editable"
          />
        </div>
        <div className="flex items-end gap-2 sm:col-span-6">
          <Button type="submit" data-help="lists-save" variant={canSave ? "primary" : "secondary"} disabled={!canSave || save.isPending}>
            {save.isPending ? "Saving…" : form.id ? "Update item" : "Add item"}
          </Button>
          {form.id ? (
            <Button
              type="button"
              variant="ghost"
              onClick={() => {
                const empty = emptyForm(tab);
                setForm(empty);
                setLoadedSnap(formSnap(empty));
                setFormOpen(false);
                setLockPrompt(listLockPromptStart());
              }}
            >
              Cancel
            </Button>
          ) : null}
          {error ? <p className="text-sm text-danger">{error}</p> : null}
        </div>
      </fieldset>
      {form.id && canLock ? (
        <div className="mt-3 flex flex-wrap items-end gap-2">
          {lockPrompt.open ? (
            <label className="text-xs text-muted" htmlFor="list-lock-yes">
              {listLockConfirmLabel(locking)}
              <Input
                id="list-lock-yes"
                data-testid="list-lock-confirm"
                className="mt-1 h-9 w-28"
                value={lockPrompt.confirm}
                placeholder="YES"
                    autoComplete="off"
                    autoFocus
                    onChange={(event) => setLockPrompt((current) => listLockPromptType(current, event.target.value))}
                    onKeyDown={(event) => {
                      if (event.key !== "Enter") return;
                      event.preventDefault();
                      askLock();
                    }}
              />
            </label>
          ) : null}
          <Button
            type="button"
            variant="secondary"
            data-testid="list-lock"
            disabled={lock.isPending || (lockPrompt.open && !listLockConfirmed(lockPrompt.confirm))}
            onClick={askLock}
          >
            {locking ? "Lock" : "Unlock"}
          </Button>
        </div>
      ) : null}
      </form>
      ) : null}
      </div>

      <div className="mt-3 overflow-hidden rounded-xl border border-border" data-help="lists-rows">
        <div className="flex items-center justify-end gap-2 border-b border-border px-2 py-1">
          <button
            type="button"
            className="mr-auto inline-flex h-7 w-7 items-center justify-center rounded-sm border border-border bg-raised text-fg hover:border-fg"
            aria-label="Add item"
            aria-expanded={formOpen}
            data-testid="lists-add"
            onClick={() => {
              if (formOpen && !form.id) {
                setFormOpen(false);
                return;
              }
              const empty = emptyForm(tab);
              setForm(empty);
              setLoadedSnap(formSnap(empty));
              setFormOpen(true);
            }}
          >
            <Plus className="size-3.5" aria-hidden />
          </button>
          <DensityToggle value={density} onChange={setDensity} />
        </div>
        {items.length === 0 ? (
          <p className="px-4 py-10 text-center text-sm text-muted">Nothing in {tab} yet.</p>
        ) : (
          <ul className="divide-y divide-border">
            {items.map((row) => {
              const descriptionNote = listItemDescriptionNote(row.name, row.description);
              return (
                <li key={row.id} className={cn("flex items-center gap-2 px-3", density === "condensed" ? "py-0.5" : "py-2")}>
                  <button type="button" className="min-w-0 flex-1 text-left" onClick={() => (setup.canEdit || canLock) && !(row.locked && !canLock) && edit(row)}>
                    <span className={cn("flex items-center gap-1", density === "condensed" ? "text-xs leading-4" : "text-sm")}>
                      {row.locked ? <Lock className="size-3.5 shrink-0" aria-label="Locked" /> : null}
                      <span className="min-w-0 truncate">{row.name}</span>
                      <span className="shrink-0 font-mono text-[11px] text-muted">{row.code} · {row.uom}</span>
                    </span>
                    {descriptionNote ? (
                      <span
                        className={cn(
                          "block min-w-0 text-muted [overflow-wrap:anywhere]",
                          density === "condensed" ? "text-xs leading-4" : "mt-0.5 text-xs leading-5",
                        )}
                      >
                        <span className="sr-only">Description: </span>
                        {descriptionNote}
                      </span>
                    ) : null}
                  </button>
                  <span className={cn("font-mono tabular-nums", density === "condensed" ? "text-xs" : "text-sm")}>{formatMoney(row.unitCost)}</span>
                  <button
                    type="button"
                    className="text-muted hover:text-danger disabled:opacity-40"
                    aria-label={`Delete ${row.name}`}
                    disabled={!setup.canEdit || (row.locked && !canLock)}
                    onClick={() => {
                      if (setup.canEdit) del.mutate(row.id);
                    }}
                  >
                    <Trash2 className="size-4" />
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
      {tab === "Labor" ? <HourLaborLinks canEdit={setup.canEdit} items={items} itemsReady={listQ.isSuccess} /> : null}
      {tabDialog && selected ? (
        <ListTabDialog
          mode={tabDialog}
          label={selected.label}
          name={tabName}
          yes={tabYes}
          pending={renameTab.isPending || removeTab.isPending}
          error={tabError}
          renameReady={renameReady}
          onName={setTabName}
          onYes={setTabYes}
          onClose={() => {
            if (renameTab.isPending || removeTab.isPending) return;
            setTabDialog(null);
            setTabError(null);
          }}
          onConfirm={() => {
            if (tabDialog === "rename") {
              if (!renameReady) return;
              renameTab.mutate();
              return;
            }
            if (tabYes.trim() !== LIST_TAB_YES) return;
            removeTab.mutate();
          }}
        />
      ) : null}
    </AppShell>
  );
}

function ListTabDialog({
  mode,
  label,
  name,
  yes,
  pending,
  error,
  renameReady,
  onName,
  onYes,
  onClose,
  onConfirm,
}: {
  mode: "rename" | "delete";
  label: string;
  name: string;
  yes: string;
  pending: boolean;
  error: string | null;
  renameReady: boolean;
  onName: (value: string) => void;
  onYes: (value: string) => void;
  onClose: () => void;
  onConfirm: () => void;
}) {
  const ready = mode === "rename" ? renameReady : yes.trim() === LIST_TAB_YES;
  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" role="presentation" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="list-tab-dialog-title"
        data-testid="list-tab-dialog"
        className="w-full max-w-md rounded-lg border border-border bg-surface p-4"
        onClick={(event) => event.stopPropagation()}
        onKeyDown={(event) => {
          if (event.key === "Escape") onClose();
        }}
      >
        <h2 id="list-tab-dialog-title" className="text-sm font-semibold">
          {mode === "rename" ? `Rename ${label}` : `Delete ${label}`}
        </h2>
        <p className="mt-2 text-sm text-muted">
          {mode === "rename"
            ? "The name on Lists and on the estimate changes. Rates stay on this tab."
            : "Delete is only for a tab with no items."}
        </p>
        {mode === "rename" ? (
          <label className="mt-3 block text-xs text-muted" htmlFor="list-tab-name">
            New name
            <Input
              id="list-tab-name"
              autoFocus
              className="mt-1 h-9 text-sm"
              data-testid="list-tab-name"
              value={name}
              autoComplete="off"
              onChange={(event) => onName(event.target.value)}
            />
          </label>
        ) : null}
        <label className="mt-3 block text-xs text-muted" htmlFor="list-tab-yes">
          Type YES to {mode === "rename" ? "rename" : "delete"} it
          <Input
            id="list-tab-yes"
            autoFocus={mode === "delete"}
            className="mt-1 h-9 text-sm"
            data-testid="list-tab-confirm"
            value={yes}
            placeholder="YES"
            autoComplete="off"
            onChange={(event) => onYes(event.target.value)}
          />
        </label>
        {error ? <p className="mt-2 text-sm text-danger">{error}</p> : null}
        <div className="mt-3 flex gap-2">
          <Button
            type="button"
            size="sm"
            variant={mode === "delete" ? "danger" : "primary"}
            data-testid="list-tab-confirm-button"
            disabled={!ready || pending}
            onClick={onConfirm}
          >
            {pending ? (mode === "rename" ? "Renaming…" : "Deleting…") : mode === "rename" ? "Rename" : "Delete"}
          </Button>
          <Button type="button" size="sm" variant="ghost" onClick={onClose} disabled={pending}>
            Cancel
          </Button>
        </div>
      </div>
    </div>,
    dialogHost() ?? document.body,
  );
}
