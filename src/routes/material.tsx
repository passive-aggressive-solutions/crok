import { createFileRoute } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronRight, Share2, Trash2 } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { AppShell } from "@/components/app-shell";
import { ListSkeleton } from "@/components/skeleton";
import { COMMAND_PART } from "@/lib/command-bar-core";
import { RevealMoney } from "@/components/reveal";
import { HelpAnchor } from "@/components/help-anchor";
import { useAssistantPage } from "@/components/assistant-panel";
import { DensityToggle, useListDensity } from "@/components/list-density";
import { CatalogLifecycle, PurgeUnusedCatalogs } from "@/components/catalog-lifecycle";
import { CatalogDuplicate } from "@/components/catalog-duplicate";
import { ClearSampleCatalog } from "@/components/clear-sample-catalog";
import { AssemblyBlockSync } from "@/components/assembly-block-sync";
import { PartDuplicates } from "@/components/part-duplicates";
import { PartHours } from "@/components/part-hours";
import { PartMembers, SubPartLines } from "@/components/part-members";
import { PartTypeManager, type PartTypeChoice } from "@/components/part-type-manager";
import { PriceImport } from "@/components/price-import";
import { Button } from "@/components/ui/button";
import { Input, Label, Select, Textarea } from "@/components/ui/input";
import { myAccess } from "@/lib/access";
import { UOMS } from "@/lib/catalog";
import { CatalogPriceDrift } from "@/components/catalog-price-drift";
import { catalogPriceDiffers, catalogSelectWidth, displayHours, moneyFieldText, partNotesBox } from "@/lib/catalog-editor";
import { formatMoney, moneyInput } from "@/lib/money";
import { ALL_CATALOG, isAllCatalogs, useCatalogPrefs } from "@/lib/catalog-prefs";
import { cn } from "@/lib/cn";
import { listAssemblyTabLabels, renameAssemblyTab } from "@/lib/assembly-tabs";
import { canRenameAssemblyTabs } from "@/lib/assembly-tabs-core";
import { KEPT_SHOP_CATALOGS, canManageCatalogs, isKeptShopCatalog } from "@/lib/shop-catalog-core";
import { listShopCatalogs } from "@/lib/shop-catalogs";
import { miscFlagAccess } from "@/lib/misc-flag";
import { listSharedPartLists } from "@/lib/module-scope";
import { deletePart, listPartTypes, listParts, upsertPart } from "@/lib/parts";
import {
  CATALOG_MARKS,
  PARTS_COLUMNS,
  UNTYPED_PART_FILTER,
  canDeletePartTypes,
  canEditPartTypes,
  marksForCatalogs,
} from "@/lib/part-types-core";
import { useScreen } from "@/lib/use-access";
import type { CatalogPart } from "@/lib/types";
import { DesktopBestBanner } from "@/components/desktop-best-banner";

export const Route = createFileRoute("/material")({ component: PartsPage });

function emptyForm() {
  return {
    id: undefined as number | undefined,
    partNumber: "",
    description: "",
    partType: "",
    manufacturer: "",
    mfgPart: "",
    vendor: "",
    uom: "ea",
    unitCost: "",
    listPrice: "",
    notes: "",
    miscApplies: true,
  };
}

function formSnap(f: ReturnType<typeof emptyForm>) {
  return JSON.stringify({
    id: f.id ?? 0,
    partNumber: f.partNumber,
    description: f.description,
    partType: f.partType,
    manufacturer: f.manufacturer,
    mfgPart: f.mfgPart,
    vendor: f.vendor,
    uom: f.uom,
    unitCost: f.unitCost,
    listPrice: f.listPrice,
    notes: f.notes,
    miscApplies: f.miscApplies,
  });
}

function PartsPage() {
  const qc = useQueryClient();
  const miscAccess = useQuery({ queryKey: ["misc-flag-access"], queryFn: () => miscFlagAccess() });
  const canEditMisc = miscAccess.data?.canEdit === true;
  const { catalogs, setCatalogs, ready: catalogsReady } = useCatalogPrefs("material");
  const [retiredName, setRetiredName] = useState("");
  const [q, setQ] = useState("");
  const [typeFilter, setTypeFilter] = useState("all");
  const [manageTypes, setManageTypes] = useState(false);
  useEffect(() => {
    try {
      const number = sessionStorage.getItem(COMMAND_PART);
      if (!number) return;
      sessionStorage.removeItem(COMMAND_PART);
      setQ(number);
    } catch {
      /* private mode */
    }
  }, []);
  const [form, setForm] = useState(emptyForm);
  const [loadedSnap, setLoadedSnap] = useState(() => formSnap(emptyForm()));
  const [liveRoll, setLiveRoll] = useState<{ count: number; total: number } | null>(null);
  const onMemberRollup = useCallback((roll: { count: number; total: number }) => {
    setLiveRoll(roll);
  }, []);
  const [error, setError] = useState<string | null>(null);
  const [density, setDensity] = useListDensity("crok-material-density");
  const showCost = useScreen(130).mode("COST") === "show";
  const showList = useScreen(130).mode("LIST") === "show";
  const showVendor = useScreen(130).mode("VENDOR") === "show";
  useAssistantPage({ catalogs, query: q });
  const typesQ = useQuery({
    queryKey: ["part-types"],
    queryFn: () => listPartTypes(),
  });
  const shopQ = useQuery({
    queryKey: ["shop-catalogs"],
    queryFn: () => listShopCatalogs(),
    enabled: typesQ.isSuccess,
  });
  const accessQ = useQuery({ queryKey: ["my-access"], queryFn: () => myAccess(), staleTime: 30_000 });
  const activeCatalogs = (shopQ.data ?? []).filter((row) => !row.retiredAt);
  const retiredCatalogs = (shopQ.data ?? []).filter((row) => row.retiredAt);
  const catalogNames = activeCatalogs.map((row) => row.name);
  const importNames = catalogNames.length ? catalogNames : [...KEPT_SHOP_CATALOGS];
  const allOn = isAllCatalogs(catalogs);
  const picked = allOn ? "" : catalogs.find((name) => name !== ALL_CATALOG && catalogNames.includes(name)) ?? "";
  const viewName = retiredName || picked;
  const viewOnly = Boolean(retiredName);
  const access = accessQ.data;
  const labelsQ = useQuery({ queryKey: ["assembly-tabs"], queryFn: () => listAssemblyTabLabels() });
  const canRenameCatalog = labelsQ.data?.canRename ?? canRenameAssemblyTabs({
    role: access?.role ?? "",
    isOwner: access?.isOwner,
    isDeveloper: access?.isDeveloper,
    access: access?.access,
  });
  const [renameOpen, setRenameOpen] = useState(false);
  const [renameDraft, setRenameDraft] = useState("");
  const renameCatalog = useMutation({
    mutationFn: (label: string) => renameAssemblyTab({ data: { key: viewName, label } }),
    onSuccess: () => {
      setRenameOpen(false);
      void qc.invalidateQueries({ queryKey: ["assembly-tabs"] });
    },
  });
  function catalogLabel(name: string) {
    return labelsQ.data?.labels?.[name] || name;
  }
  const canEditTypes = access
    ? canEditPartTypes({ role: access.role, isOwner: access.isOwner, isDeveloper: access.isDeveloper, access: access.access })
    : false;
  const canDeleteTypes = access
    ? canDeletePartTypes({ role: access.role, isOwner: access.isOwner, isDeveloper: access.isDeveloper })
    : false;
  const canManage = canManageCatalogs({
    role: access?.role ?? "",
    isOwner: Boolean(access?.isOwner),
    isDeveloper: Boolean(access?.isDeveloper),
  });
  const unusedCatalogs = (shopQ.data ?? [])
    .filter((row) => !isKeptShopCatalog(row.name))
    .map((row) => ({ name: row.name, retired: Boolean(row.retiredAt) }));
  const searchReady = viewName ? true : q.trim().length >= 2;
  const types = (typesQ.data ?? []) as PartTypeChoice[];
  const listQ = useQuery({
    queryKey: ["parts", viewName, retiredName, q, typeFilter],
    queryFn: () =>
      listParts({
        data: {
          catalog: viewName || undefined,
          activeOnly: !viewName,
          includeRetired: Boolean(retiredName),
          q: q.trim() || undefined,
          partType: typeFilter !== "all" && typeFilter !== UNTYPED_PART_FILTER ? typeFilter : undefined,
          untyped: typeFilter === UNTYPED_PART_FILTER,
          limit: viewName ? 200 : 80,
          moduleId: "estimate",
        },
      }),
    enabled: catalogsReady && shopQ.isSuccess && searchReady,
  });
  const sharedQ = useQuery({
    queryKey: ["shared-part-lists"],
    queryFn: () => listSharedPartLists(),
  });
  const parts = listQ.data ?? [];
  const sharedLists = sharedQ.data ?? [];

  function resetForm() {
    const empty = emptyForm();
    setForm(empty);
    setLoadedSnap(formSnap(empty));
    setLiveRoll(null);
    setError(null);
  }

  useEffect(() => {
    resetForm();
    // Catalog aisle changed — never keep a part from the last book.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [catalogs.join("|")]);

  useEffect(() => {
    if (form.id) resetForm();
    // Search is a different slice of the catalog; drop the loaded row.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q]);

  useEffect(() => {
    if (!retiredName || !shopQ.data) return;
    if (!shopQ.data.some((row) => row.name === retiredName)) setRetiredName("");
  }, [retiredName, shopQ.data]);

  function changeCatalog(value: string) {
    if (value.startsWith("retired:")) {
      setRetiredName(value.slice("retired:".length));
      setQ("");
      resetForm();
      return;
    }
    setRetiredName("");
    if (value === "all") {
      setCatalogs([ALL_CATALOG]);
      setQ("");
      resetForm();
      return;
    }
    setCatalogs([value]);
    resetForm();
  }

  const save = useMutation({
    mutationFn: () =>
      upsertPart({
        data: {
          id: form.id,
          partNumber: form.partNumber,
          description: form.description,
          partType: form.partType,
          catalog: picked || undefined,
          manufacturer: form.manufacturer,
          mfgPart: form.mfgPart,
          vendor: form.vendor,
          uom: form.uom,
          unitCost: Number(form.unitCost) || 0,
          listPrice: Number(form.listPrice) || Number(form.unitCost) || 0,
          notes: form.notes,
          miscApplies: form.miscApplies,
        },
      }),
    onSuccess: () => {
      resetForm();
      void qc.invalidateQueries({ queryKey: ["parts"] });
      void qc.invalidateQueries({ queryKey: ["part-types"] });
    },
    onError: (err) => setError(err instanceof Error ? err.message : "Could not save part"),
  });
  const del = useMutation({
    mutationFn: (id: number) => deletePart({ data: { id } }),
    onSuccess: () => {
      resetForm();
      void qc.invalidateQueries({ queryKey: ["parts"] });
    },
  });
  const retype = useMutation({
    mutationFn: (row: { part: CatalogPart; partType: string }) =>
      upsertPart({
        data: {
          id: row.part.id,
          partNumber: row.part.partNumber,
          description: row.part.description,
          partType: row.partType,
          manufacturer: row.part.manufacturer,
          mfgPart: row.part.mfgPart,
          vendor: row.part.vendor,
          uom: row.part.uom,
          unitCost: row.part.unitCost,
          listPrice: row.part.listPrice,
          notes: row.part.notes,
          touchPrices: false,
        },
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["parts"] });
      void qc.invalidateQueries({ queryKey: ["part-types"] });
    },
    onError: (err) => setError(err instanceof Error ? err.message : "Could not change type"),
  });

  function edit(p: CatalogPart) {
    const next = {
      id: p.id,
      partNumber: p.partNumber,
      description: p.description,
      partType: p.partType,
      manufacturer: p.manufacturer,
      mfgPart: p.mfgPart,
      vendor: p.vendor,
      uom: p.uom,
      unitCost: moneyInput(p.unitCost),
      listPrice: moneyInput(p.listPrice),
      notes: p.notes,
      miscApplies: p.miscApplies !== false,
    };
    setForm(next);
    setLoadedSnap(formSnap(next));
    setLiveRoll(null);
  }

  const dirty = formSnap(form) !== loadedSnap;
  const canSave = form.id ? dirty : Boolean(form.description.trim());
  const typeNames = types.map((type) => type.name);
  const formTypeOptions = form.partType && !typeNames.includes(form.partType) ? [form.partType, ...typeNames] : typeNames;
  const editingPart = form.id ? parts.find((part) => part.id === form.id) : undefined;
  const memberCount = liveRoll?.count ?? editingPart?.memberCount ?? 0;
  const memberTotal = liveRoll?.total ?? editingPart?.memberCost ?? 0;
  const catalogMenuLabel = retiredName || (picked ? catalogLabel(picked) : "All");
  const saveHint = form.id ? "Change a field to update." : "Add a description to enable Add.";

  return (
    <AppShell fill>
      <DesktopBestBanner screen="material" />
      <div className="parts-board flex min-h-0 flex-1 flex-col gap-1.5 overflow-hidden">
        <ClearSampleCatalog />
        <div className="flex w-full shrink-0 flex-wrap items-end gap-x-3 gap-y-2">
            <HelpAnchor className="w-fit shrink-0" help="mat-catalog">
              <Label htmlFor="parts-catalog">Price catalog</Label>
              <Select
                id="parts-catalog"
                data-testid="parts-catalog"
                className="w-auto min-w-[8rem] max-w-[18rem]"
                style={{ width: catalogSelectWidth(catalogMenuLabel) }}
                value={retiredName ? `retired:${retiredName}` : picked || "all"}
                onChange={(event) => changeCatalog(event.target.value)}
              >
                <optgroup label="In use">
                  <option value="all">All</option>
                  {catalogNames.map((name) => (
                    <option key={name} value={name}>
                      {catalogLabel(name)}
                    </option>
                  ))}
                </optgroup>
                {retiredCatalogs.length ? (
                  <optgroup label="Retired">
                    {retiredCatalogs.map((row) => (
                      <option key={row.name} value={`retired:${row.name}`}>
                        {row.name}
                      </option>
                    ))}
                  </optgroup>
                ) : null}
              </Select>
            </HelpAnchor>
            <HelpAnchor className="min-w-[12rem] max-w-sm flex-1" help="mat-search">
              <Label htmlFor="p-search">Search</Label>
              <Input
                id="p-search"
                data-testid="parts-search"
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder={viewName ? "Part #, description, mfg" : "Type at least 2 characters"}
              />
            </HelpAnchor>
            <div className="ml-auto flex shrink-0 flex-wrap items-end gap-2" data-testid="catalog-actions">
              {viewName && canRenameCatalog ? (
                renameOpen ? (
                  <>
                    <Input className="h-8 max-w-xs text-sm" aria-label="Catalog label" value={renameDraft} onChange={(event) => setRenameDraft(event.target.value)} />
                    <Button type="button" size="sm" className="h-8" variant={renameDraft.trim() && renameDraft.trim() !== catalogLabel(viewName) ? "primary" : "secondary"} disabled={!renameDraft.trim() || renameDraft.trim() === catalogLabel(viewName) || renameCatalog.isPending} onClick={() => renameCatalog.mutate(renameDraft)}>
                      Save label
                    </Button>
                    <Button type="button" size="sm" variant="ghost" className="h-8" onClick={() => setRenameOpen(false)}>Cancel</Button>
                  </>
                ) : (
                  <Button type="button" size="sm" variant="ghost" className="h-8" data-testid="rename-catalog" onClick={() => { setRenameDraft(catalogLabel(viewName)); setRenameOpen(true); }}>
                    Rename catalog
                  </Button>
                )
              ) : null}
              {viewName && canManage ? (
                <CatalogDuplicate
                  source={viewName}
                  canManage={canManage}
                  onCreated={(name) => {
                    setRetiredName("");
                    setCatalogs([name]);
                  }}
                />
              ) : null}
              <div className="sm:pb-1" data-help="mat-import">
                <PriceImport catalogs={importNames} />
              </div>
            </div>
        </div>
        <PurgeUnusedCatalogs names={unusedCatalogs} canManage={canManage} />
        {viewName ? (
          <CatalogLifecycle name={viewName} retired={viewOnly} canManage={canManage} />
        ) : null}

        <div className="flex max-h-[36rem] min-h-0 shrink flex-col gap-1 overflow-y-auto" data-testid="part-editor-pane">
        <form
          data-help="mat-form"
          key={`part-form-${retiredName || picked || "all"}`}
          className={cn("shrink-0 rounded-lg border border-border bg-surface px-2 py-1.5", allOn && "border-l-4 border-l-transparent")}
          onSubmit={(e) => {
            e.preventDefault();
            if (viewOnly) return;
            if (!canSave) {
              if (!form.description.trim()) setError("Description is required");
              return;
            }
            save.mutate();
          }}
        >
          <div className="mb-0.5 flex justify-end" data-testid="part-misc-header">
            <label htmlFor="p-misc" className="inline-flex items-center gap-1.5 text-[10px] font-medium uppercase tracking-wide text-muted">
              <input
                id="p-misc"
                type="checkbox"
                className="size-4 shrink-0 accent-primary"
                checked={form.miscApplies}
                disabled={viewOnly || !canEditMisc}
                data-testid="part-misc-applies"
                title={canEditMisc ? "This part takes the miscellaneous allowance" : "Only a Chief Estimator or higher can change the MISC flag"}
                onChange={(event) => setForm({ ...form, miscApplies: event.target.checked })}
              />
              MISC
            </label>
          </div>
          <fieldset disabled={viewOnly} className={cn(PARTS_COLUMNS, "parts-columns-form min-w-0 border-0 p-0")}>
          <Field area="parts-part" label="Part #" htmlFor="p-num">
            <Input
              id="p-num"
              className="h-7 w-full min-w-0 text-xs"
              value={form.partNumber}
              onChange={(e) => setForm({ ...form, partNumber: e.target.value })}
              placeholder="FAB-00001"
            />
          </Field>
          <Field area="parts-desc" label="Description" htmlFor="p-desc">
            <Input
              id="p-desc"
              className="h-7 w-full min-w-0 text-xs"
              value={form.description}
              onChange={(e) => setForm({ ...form, description: e.target.value })}
              placeholder="Fabricated clevis pin, 2in"
            />
          </Field>
          <Field area="parts-type" label="Type" htmlFor="p-type">
            <Select
              id="p-type"
              data-testid="part-type"
              className="h-7 w-full min-w-0 text-xs"
              value={form.partType}
              onChange={(e) => setForm({ ...form, partType: e.target.value })}
            >
              <option value="">Untyped</option>
              {formTypeOptions.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </Select>
          </Field>
          <Field area="parts-uom" label="UOM" htmlFor="p-uom">
            <Select
              id="p-uom"
              className="h-7 w-full min-w-[6.25rem] text-xs"
              value={form.uom}
              onChange={(e) => setForm({ ...form, uom: e.target.value })}
            >
              {UOMS.map((u) => (
                <option key={u} value={u}>
                  {u}
                </option>
              ))}
            </Select>
          </Field>
          <Field area="parts-cost" label="Cost" htmlFor="p-cost">
            {showCost ? (
              memberCount > 0 ? (
                <p className="h-7 font-mono text-xs tabular-nums" data-testid="member-rollup">
                  {formatMoney(editingPart?.estimateCost ?? memberTotal)}
                </p>
              ) : (
                <CatalogMoneyInput
                  id="p-cost"
                  value={form.unitCost}
                  onChange={(unitCost) => setForm({ ...form, unitCost })}
                />
              )
            ) : (
              <p className="h-7 select-none pt-1 text-xs tracking-widest text-muted">••••</p>
            )}
            {showCost && memberCount > 0 && catalogPriceDiffers(Number(form.unitCost) || 0, liveRoll?.total ?? editingPart?.rollupCost ?? memberTotal) ? (
              <p className="mt-1 text-[10px] text-danger" data-testid="price-vs-subparts">
                Price vs sub-parts {formatMoney(Number(form.unitCost) || 0)} · {formatMoney(liveRoll?.total ?? editingPart?.rollupCost ?? memberTotal)}
              </p>
            ) : null}
          </Field>
          <Field area="parts-list" label="List" htmlFor="p-list">
            {showList ? (
              memberCount > 0 ? (
                <p className="h-7 font-mono text-xs tabular-nums" data-testid="member-rollup-list">
                  {formatMoney(editingPart?.estimateList ?? memberTotal)}
                </p>
              ) : (
                <CatalogMoneyInput
                  id="p-list"
                  value={form.listPrice}
                  onChange={(listPrice) => setForm({ ...form, listPrice })}
                />
              )
            ) : (
              <p className="h-7 select-none pt-1 text-xs tracking-widest text-muted">••••</p>
            )}
          </Field>
          <Field area="parts-mfg" label="Mfg" htmlFor="p-mfg">
            <Input
              id="p-mfg"
              className="h-7 text-xs"
              value={form.manufacturer}
              onChange={(e) => setForm({ ...form, manufacturer: e.target.value })}
            />
          </Field>
          <Field area="parts-mfgpart" label="Mfg part" htmlFor="p-mfgpart">
            <Input
              id="p-mfgpart"
              className="h-7 text-xs"
              value={form.mfgPart}
              onChange={(e) => setForm({ ...form, mfgPart: e.target.value })}
            />
          </Field>
          <Field area="parts-vendor" label="Vendor" htmlFor="p-vendor">
            {showVendor ? (
              <Input
                id="p-vendor"
                className="h-7 text-xs"
                value={form.vendor}
                onChange={(e) => setForm({ ...form, vendor: e.target.value })}
              />
            ) : (
              <p className="h-7 select-none pt-1 text-xs tracking-widest text-muted">••••</p>
            )}
          </Field>
          <Field area="parts-notes" label="Notes" htmlFor="p-notes">
            <PartNotesInput id="p-notes" value={form.notes} onChange={(notes) => setForm({ ...form, notes })} />
          </Field>
          <div className="parts-action flex flex-col">
            <span aria-hidden="true" className="mb-0.5 hidden text-[10px] font-medium uppercase tracking-wide lg:invisible lg:block">
              Add
            </span>
            <div className="flex items-end gap-1">
            <Button
              type="submit"
              size="sm"
              className={cn(
                "h-7",
                canSave
                  ? "shadow-[0_0_0_1px_var(--color-primary)]"
                  : "disabled:border-dashed disabled:bg-bg disabled:text-muted disabled:opacity-100",
              )}
              data-help="mat-save"
              data-testid="part-save"
              variant={canSave ? "primary" : "secondary"}
              disabled={viewOnly || !canSave || save.isPending}
              aria-describedby={!viewOnly && !canSave ? "part-save-hint" : undefined}
              title={canSave ? undefined : saveHint}
            >
              {save.isPending ? "Saving…" : form.id ? "Update" : "Add"}
            </Button>
            {form.id ? (
              <Button type="button" size="sm" variant="ghost" className="h-7" onClick={resetForm}>
                Cancel
              </Button>
            ) : null}
            </div>
          </div>
          </fieldset>
          {viewOnly ? <p className="mt-1 text-xs text-muted">Retired catalogs are view only.</p> : null}
          {!viewOnly && !canSave && !save.isPending ? (
            <p id="part-save-hint" data-testid="part-save-hint" className="mt-1 text-xs text-muted">
              {saveHint}
            </p>
          ) : null}
          {error ? <p className="mt-1 text-xs text-danger">{error}</p> : null}
        </form>
        {form.id && !viewOnly ? <PartHours partId={form.id} /> : null}
        {form.id && !viewOnly ? <PartMembers partId={form.id} onRollup={onMemberRollup} /> : null}
        </div>

        <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-border bg-surface" data-help="mat-list">
          <CatalogPriceDrift showCost={showCost} />
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border px-2 py-1">
            <p className="text-[10px] font-medium uppercase tracking-wide text-muted">
              {retiredName ? `${retiredName} · retired` : picked || "All price catalogs"}
              {parts.length ? ` · ${parts.length}` : ""}
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <label className="flex items-center gap-1 text-[10px] uppercase tracking-wide text-muted" htmlFor="parts-type-filter">
                Type
                <Select
                  id="parts-type-filter"
                  data-testid="parts-type-filter"
                  className="h-7 w-40 text-xs normal-case"
                  value={typeFilter}
                  onChange={(event) => setTypeFilter(event.target.value)}
                >
                  <option value="all">All types</option>
                  <option value={UNTYPED_PART_FILTER}>Untyped</option>
                  {types.map((type) => (
                    <option key={type.id} value={type.name}>
                      {type.name}
                    </option>
                  ))}
                </Select>
              </label>
              {canEditTypes ? (
                <Button type="button" size="sm" variant="secondary" className="h-7" data-testid="parts-manage-types" onClick={() => setManageTypes(true)}>
                  Manage types
                </Button>
              ) : null}
              <AssemblyBlockSync canEdit={canEditMisc} />
              <PartDuplicates canMerge={canDeleteTypes} />
              <DensityToggle value={density} onChange={setDensity} />
            </div>
          </div>
          {allOn ? <CatalogLegend /> : null}
          <div className="min-h-0 flex-1 overflow-auto">
          {sharedLists.length ? (
            <ul className="border-b border-border" data-testid="shared-part-lists">
              {sharedLists.map((list) => (
                <li key={list.id} className="flex items-center gap-2 px-2 py-1 text-xs text-muted">
                  <Share2 className="size-3.5 shrink-0" aria-hidden />
                  <span>
                    {list.name} · {list.projectNumber} · {list.company}
                  </span>
                  <span>Shared, read-only</span>
                </li>
              ))}
            </ul>
          ) : null}
          {!viewName && q.trim().length < 2 ? (
            <p className="px-3 py-8 text-center text-sm text-muted">
              All price catalogs — type at least 2 characters to search.
            </p>
          ) : listQ.isLoading ? (
            <ListSkeleton label="Loading parts" />
          ) : parts.length === 0 ? (
            <p className="px-3 py-8 text-center text-sm text-muted">
              {q.trim() ? `No match for “${q.trim()}”.` : `No items in ${viewName}.`}
            </p>
          ) : (
            <ul>
              {parts.map((p) => (
                <PartRow
                  key={p.id}
                  part={p}
                  selected={form.id === p.id}
                  density={density}
                  showCatalog={allOn}
                  showVendor={showVendor}
                  showCost={showCost}
                  showList={showList}
                  canEdit={canEditTypes && !viewOnly && !p.shared}
                  types={types}
                  onEdit={() => {
                    if (p.shared) return;
                    edit(p);
                  }}
                  onDelete={() => {
                    if (p.shared) return;
                    del.mutate(p.id);
                  }}
                  onType={(partType) => retype.mutate({ part: p, partType })}
                  onNotes={(notes) =>
                    upsertPart({
                      data: {
                        id: p.id,
                        partNumber: p.partNumber,
                        description: p.description,
                        partType: p.partType,
                        manufacturer: p.manufacturer,
                        mfgPart: p.mfgPart,
                        vendor: p.vendor,
                        uom: p.uom,
                        unitCost: p.unitCost,
                        listPrice: p.listPrice,
                        notes,
                        touchPrices: false,
                      },
                    }).then(() => {
                      void qc.invalidateQueries({ queryKey: ["parts"] });
                    })
                  }
                />
              ))}
            </ul>
          )}
          </div>
        </div>
      </div>
      {manageTypes ? (
        <PartTypeManager types={types} canDelete={canDeleteTypes} onClose={() => setManageTypes(false)} />
      ) : null}
    </AppShell>
  );
}

function CatalogLegend() {
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-3 border-b border-border px-2 py-1" data-testid="catalog-legend">
      <span className="text-[10px] font-medium uppercase tracking-wide text-muted">Catalog</span>
      {CATALOG_MARKS.map((mark) => (
        <span key={mark.name} className="inline-flex items-center gap-1 text-[11px]">
          <span className={cn("inline-block size-2.5 rounded-sm", mark.swatchClass)} aria-hidden />
          {mark.name}
        </span>
      ))}
      <span className="text-[11px] text-muted">A row in more than one catalog lists each name.</span>
    </div>
  );
}

function PartRow({
  part,
  selected,
  density,
  showCatalog,
  showVendor,
  showCost,
  showList,
  canEdit,
  types,
  onEdit,
  onDelete,
  onType,
  onNotes,
}: {
  part: CatalogPart;
  selected: boolean;
  density: "full" | "condensed";
  showCatalog: boolean;
  showVendor: boolean;
  showCost: boolean;
  showList: boolean;
  canEdit: boolean;
  types: PartTypeChoice[];
  onEdit: () => void;
  onDelete: () => void;
  onType: (partType: string) => void;
  onNotes: (notes: string) => Promise<unknown>;
}) {
  const [open, setOpen] = useState(false);
  const [kitOpen, setKitOpen] = useState(false);
  const [draft, setDraft] = useState(part.notes);
  const [saving, setSaving] = useState(false);
  useEffect(() => setDraft(part.notes), [part.notes]);
  const marks = marksForCatalogs(part.catalogs);
  const notesDirty = draft !== part.notes;
  const typeOptions = part.partType && !types.some((type) => type.name === part.partType)
    ? [part.partType, ...types.map((type) => type.name)]
    : types.map((type) => type.name);

  return (
    <li
      data-testid="part-row"
      data-catalogs={part.catalogs.join("|")}
      className={cn(
        "border-b border-border",
        selected && "bg-raised",
        density === "condensed" ? "py-1" : "py-1.5",
        showCatalog && "border-l-4",
        showCatalog && marks.stripeClass,
      )}
    >
      <div className={cn(PARTS_COLUMNS, "px-2")}>
        <Cell area="parts-part" label="Part #">
          <span className="parts-id">
            {part.isAssembly ? (
              <button
                type="button"
                aria-expanded={kitOpen}
                aria-label={`${kitOpen ? "Collapse" : "Expand"} sub-parts of ${part.partNumber || part.description}`}
                data-testid="sub-part-caret"
                className="mt-px shrink-0 text-muted hover:text-fg"
                onClick={() => setKitOpen((value) => !value)}
              >
                <ChevronRight className={cn("size-3.5", kitOpen && "rotate-90")} />
              </button>
            ) : (
              <span className="inline-block size-3.5 shrink-0" />
            )}
            <span className="parts-id-text">
              <button type="button" className="parts-id-number font-mono text-xs text-muted" title={part.partNumber || undefined} onClick={onEdit} disabled={part.shared}>
                {part.partNumber || "—"}
              </button>
              {part.shared ? (
                <span className="inline-flex items-center gap-1 text-[10px] text-muted" data-testid="part-shared" title={part.sourceShopName || "Shared"}>
                  <Share2 className="size-3" aria-hidden />
                  {part.sourceShopName || "Shared"}
                </span>
              ) : null}
              <span className="parts-id-hours text-muted" data-testid="part-hour-pair">
                Eng {displayHours(part.engHours ?? 0)} · Shop {displayHours(part.laborHours ?? 0)}
              </span>
            </span>
          </span>
          {showCatalog ? <CatalogChips marks={marks} /> : null}
        </Cell>
        <Cell area="parts-desc" label="Description">
          <button
            type="button"
            className="block w-full break-words text-left text-sm leading-snug"
            data-testid="part-description"
            disabled={part.shared}
            onClick={onEdit}
          >
            {part.description}
          </button>
        </Cell>
        <Cell area="parts-type" label="Type">
          {canEdit ? (
            <Select
              aria-label={`Type for ${part.partNumber || part.description}`}
              className="h-7 text-xs"
              value={part.partType}
              onChange={(event) => onType(event.target.value)}
            >
              <option value="">Untyped</option>
              {typeOptions.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </Select>
          ) : (
            <span className="text-xs">{part.partType || "Untyped"}</span>
          )}
        </Cell>
        <Cell area="parts-uom" label="UOM">
          <span className="text-xs">{part.uom}</span>
        </Cell>
        <Cell area="parts-cost" label="Cost">
          <span className="inline-flex items-center gap-1">
            <RevealMoney screen={130} amount={(part.memberCount ?? 0) > 0 ? (part.estimateCost ?? part.unitCost) : part.unitCost} className="font-mono text-xs tabular-nums" />
            {showCost && (part.memberCount ?? 0) > 0 && catalogPriceDiffers(part.unitCost, part.rollupCost ?? part.memberCost ?? 0) ? (
              <span className="text-[10px] text-danger" data-testid="price-vs-subparts-row">Price vs sub-parts</span>
            ) : null}
            {part.miscApplies ? <span className="text-[10px] uppercase tracking-wide text-muted" data-testid="part-row-misc">MISC</span> : null}
          </span>
        </Cell>
        <Cell area="parts-list" label="List">
          <RevealMoney screen={130} object="LIST" amount={(part.memberCount ?? 0) > 0 ? (part.estimateList ?? part.listPrice) : part.listPrice} className="font-mono text-xs tabular-nums" />
        </Cell>
        <Cell area="parts-mfg" label="Mfg">
          <span className="break-words text-xs">{part.manufacturer}</span>
        </Cell>
        <Cell area="parts-mfgpart" label="Mfg part">
          <span className="break-words font-mono text-xs text-muted">{part.mfgPart}</span>
        </Cell>
        <Cell area="parts-vendor" label="Vendor">
          {showVendor ? <span className="break-words text-xs">{part.vendor}</span> : <span className="text-xs tracking-widest text-muted">••••</span>}
        </Cell>
        <Cell area="parts-notes" label="Notes">
          <button
            type="button"
            className="text-left text-xs text-muted"
            aria-expanded={open}
            onClick={() => setOpen((value) => !value)}
          >
            {open ? "Collapse notes" : part.notes ? "Expand notes" : "Add notes"}
          </button>
        </Cell>
        <div className="parts-action flex items-start">
          <button
            type="button"
            className="text-muted hover:text-danger disabled:pointer-events-none disabled:opacity-40"
            aria-label={`Delete ${part.description}`}
            disabled={Boolean(part.shared)}
            onClick={onDelete}
          >
            <Trash2 className="size-3.5" />
          </button>
        </div>
      </div>
      {open ? (
        <div className="px-2 pt-1">
          {canEdit ? (
            <div className="grid gap-1">
              <Textarea
                aria-label={`Notes for ${part.partNumber || part.description}`}
                className="min-h-16 py-1 text-xs"
                rows={4}
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
              />
              <div>
                <Button
                  type="button"
                  size="sm"
                  className="h-7"
                  variant={notesDirty ? "primary" : "secondary"}
                  disabled={!notesDirty || saving}
                  onClick={() => {
                    setSaving(true);
                    void onNotes(draft).finally(() => setSaving(false));
                  }}
                >
                  {saving ? "Saving…" : "Save notes"}
                </Button>
              </div>
            </div>
          ) : (
            <p className="break-words text-xs">{part.notes || "No notes."}</p>
          )}
        </div>
      ) : null}
      {kitOpen && part.isAssembly ? <SubPartLines partId={part.id} /> : null}
    </li>
  );
}

function CatalogChips({ marks }: { marks: ReturnType<typeof marksForCatalogs> }) {
  if (!marks.marks.length && !marks.extra.length) {
    return <span className="mt-0.5 block text-[10px] uppercase tracking-wide text-muted">No catalog</span>;
  }
  return (
    <span className="mt-0.5 flex flex-wrap gap-1">
      {marks.marks.map((mark) => (
        <span
          key={mark.name}
          data-testid="catalog-chip"
          className="inline-flex items-center gap-1 rounded-sm border border-border px-1 py-px text-[10px] uppercase tracking-wide"
          aria-label={`Catalog ${mark.name}`}
        >
          <span className={cn("inline-block size-2 rounded-sm", mark.swatchClass)} aria-hidden />
          {mark.chip}
        </span>
      ))}
      {marks.extra.map((name) => (
        <span key={name} data-testid="catalog-chip" className="inline-flex items-center rounded-sm border border-border px-1 py-px text-[10px]" aria-label={`Catalog ${name}`}>
          {name}
        </span>
      ))}
    </span>
  );
}

function Cell({ area, label, children }: { area: string; label: string; children: ReactNode }) {
  return (
    <div className={cn("min-w-0", area)}>
      <span className="mb-0.5 block text-[10px] font-medium uppercase tracking-wide text-muted lg:hidden">{label}</span>
      {children}
    </div>
  );
}

/** Longest line, plus the field's padding and border, so the box does not wrap early. */
function notesTextWidth(el: HTMLTextAreaElement): number {
  const style = getComputedStyle(el);
  const span = document.createElement("span");
  span.style.font = style.font;
  span.style.letterSpacing = style.letterSpacing;
  span.style.whiteSpace = "pre";
  span.style.position = "absolute";
  span.style.visibility = "hidden";
  span.style.pointerEvents = "none";
  document.body.appendChild(span);
  let textW = 0;
  for (const line of el.value.split("\n")) {
    span.textContent = line.length ? line : " ";
    textW = Math.max(textW, span.getBoundingClientRect().width);
  }
  span.remove();
  const pad = (Number.parseFloat(style.paddingLeft) || 0) + (Number.parseFloat(style.paddingRight) || 0);
  const border = (Number.parseFloat(style.borderLeftWidth) || 0) + (Number.parseFloat(style.borderRightWidth) || 0);
  return Math.ceil(textW + pad + border) + 1;
}

function fitPartNotes(el: HTMLTextAreaElement) {
  const parent = el.parentElement;
  if (!parent) return;
  const available = parent.clientWidth;
  if (available <= 0) return;
  const style = getComputedStyle(el);
  const min = Number.parseFloat(style.minWidth) || 0;
  const line = Number.parseFloat(style.minHeight) || 0;
  const borderY = (Number.parseFloat(style.borderTopWidth) || 0) + (Number.parseFloat(style.borderBottomWidth) || 0);
  const textWidth = notesTextWidth(el);
  const widthGuess = partNotesBox({ textWidth, available, min, line, contentHeight: line }).width;
  el.style.width = `${widthGuess}px`;
  el.style.height = "0px";
  const contentHeight = el.scrollHeight + borderY;
  const box = partNotesBox({ textWidth, available, min, line, contentHeight });
  el.style.width = `${box.width}px`;
  el.style.height = `${box.height}px`;
}

function PartNotesInput({ id, value, onChange }: { id: string; value: string; onChange: (value: string) => void }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const run = () => fitPartNotes(el);
    run();
    const parent = el.parentElement;
    if (!parent || typeof ResizeObserver === "undefined") return;
    let frame = 0;
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(run);
    });
    observer.observe(parent);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [value]);
  return (
    <textarea
      ref={ref}
      id={id}
      rows={1}
      value={value}
      data-testid="part-notes"
      className="part-notes-input rounded-sm border border-border bg-bg text-xs text-fg focus:border-border-strong"
      onChange={(event) => onChange(event.target.value)}
    />
  );
}

function Field({
  area,
  label,
  htmlFor,
  children,
}: {
  area: string;
  label: string;
  htmlFor: string;
  children: ReactNode;
}) {
  return (
    <div className={cn("min-w-0", area)}>
      <Label htmlFor={htmlFor} className="mb-0.5 text-[10px]">
        {label}
      </Label>
      {children}
    </div>
  );
}

function CatalogMoneyInput({
  id,
  value,
  onChange,
}: {
  id: string;
  value: string;
  onChange: (value: string) => void;
}) {
  const [focused, setFocused] = useState(false);
  return (
    <Input
      id={id}
      className="h-7 w-full min-w-0 text-xs"
      inputMode="decimal"
      value={moneyFieldText(value, focused)}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
      onChange={(event) => onChange(event.target.value)}
    />
  );
}

