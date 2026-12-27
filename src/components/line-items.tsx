import { useMutation, useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { ChevronDown, Trash2 } from "lucide-react";
import { useEffect, useMemo, useReducer, useRef, useState, type ReactNode, type SelectHTMLAttributes } from "react";
import { estimateDetailRowClass } from "@/components/job-card-toggle";
import { MaterialSummaryPopout } from "@/components/material-summary-popout";
import { materialSlicerLines, materialSlicerSectionOrder } from "@/lib/material-slicer";
import { Button } from "@/components/ui/button";
import { StickySaveBar } from "@/components/save/sticky-save-bar";
import { FitField } from "@/components/fit-field";
import { SaveStatus } from "@/components/save/save-status";
import { useAutoSave } from "@/components/save/use-auto-save";
import { Input, Select } from "@/components/ui/input";
import { PartPicker } from "@/components/part-picker";
import { cn } from "@/lib/cn";
import { materialReviewCostLines } from "@/lib/cost-blocks-core";
import { SubmittedRevisionError } from "@/components/submitted-revision-error";
import { PUBLISHED_REVISION_LOCK } from "@/lib/accepted-estimate-lock";
import { SectionTabs } from "@/components/section-tabs";
import { defaultSection, SECTION_TARGET_EVENT } from "@/lib/estimate-sections-core";
import { lineHoursFromPick, type LineHours } from "@/lib/catalog-line-hours";
import { LINE_HOUR_COLUMNS } from "@/lib/line-hours-core";
import { CatalogReprice } from "@/components/catalog-reprice";
import { displayHours } from "@/lib/catalog-editor";
import { estimateHourSummary } from "@/lib/hour-types";
import { useGamepadLine } from "@/components/use-gamepad-line";
import { bumpedQty } from "@/lib/gamepad/estimate";
import { addLine, deleteLine, updateLine } from "@/lib/jobs";
import { createRevision } from "@/lib/revisions";
import { allowAcceptNavigation } from "@/lib/save-standard";
import { lineForDescription, shownLineDescription } from "@/lib/line-description";
import {
  emptyMaterialDraft,
  addLineData,
  materialAddPayload,
  reduceMaterialDraft,
  rowEditFromLine,
  rowEditPayload,
  type MaterialAddPayload,
  type RowEdit,
} from "@/lib/material-draft";
import { RevealMoney } from "@/components/reveal";
import { formatMoney, moneyInput } from "@/lib/money";
import { UNITS } from "@/lib/sections";
import { estimateChargeTabs, lineOnChargeTab } from "@/lib/list-tabs-core";
import { listShopTabs } from "@/lib/list-tabs";
import { useStickyBar } from "@/lib/sticky-obstruction";
import { tabItemById } from "@/lib/tab-code";
import { listTabItems } from "@/lib/tab-items";
import { useScreen } from "@/lib/use-access";
import type { Job, LineItem } from "@/lib/types";

const LINE_COLS =
  "grid grid-cols-[6.5rem_minmax(8rem,1fr)_4.25rem_3.25rem_5.75rem_5.75rem_2.25rem] items-center gap-x-2 px-3";

/** Type, unit, and the other add-line controls share the input height (h-11). */
function AddLineSelect({ className, children, ...props }: SelectHTMLAttributes<HTMLSelectElement> & { children?: ReactNode }) {
  return (
    <div className={cn("relative", className)}>
      <Select className="h-11 appearance-none pr-7" {...props}>
        {children}
      </Select>
      <ChevronDown className="pointer-events-none absolute top-1/2 right-1.5 size-3.5 -translate-y-1/2 text-muted" aria-hidden />
    </div>
  );
}

export function LineItems({
  job,
  onSaved,
  locked = false,
  pane = "full",
}: {
  job: Job;
  onSaved: (job: Job) => void;
  locked?: boolean;
  /** summary is the desk card. lines is the working area. full keeps both, for a new estimate. */
  pane?: "full" | "summary" | "lines";
}) {
  const [tab, setTab] = useState("Labor");
  const tabStripRef = useStickyBar("top");
  const [draft, dispatch] = useReducer(reduceMaterialDraft, undefined, emptyMaterialDraft);
  const [error, setError] = useState<string | null>(null);
  const sections = job.sections ?? [];
  const fallbackSection = defaultSection(sections);
  const [sectionId, setSectionId] = useState<number | "">(fallbackSection?.id ?? "");
  useEffect(() => {
    setSectionId(fallbackSection?.id ?? "");
  }, [job.number, fallbackSection?.id]);
  useEffect(() => {
    function onTarget(event: Event) {
      const id = Number((event as CustomEvent).detail);
      if (!Number.isInteger(id) || id <= 0) return;
      setSectionId(id);
    }
    window.addEventListener(SECTION_TARGET_EVENT, onTarget);
    return () => window.removeEventListener(SECTION_TARGET_EVENT, onTarget);
  }, []);
  const navigate = useNavigate();
  const revise = useMutation({
    mutationFn: () => createRevision({ data: { ref: job.number } }),
    onSuccess: (next) => {
      onSaved(next);
      allowAcceptNavigation();
      void navigate({ to: "/jobs/$ref", params: { ref: next.number } });
    },
  });
  const reviseError = revise.isError
    ? revise.error instanceof Error
      ? revise.error.message
      : "Could not create a revision"
    : null;
  const { mode } = useScreen(120);
  const showCost = mode("COST") === "show";
  const tabsQ = useQuery({
    queryKey: ["list-tabs"],
    queryFn: () => listShopTabs(),
  });
  const chargeTabs = useMemo(
    () =>
      estimateChargeTabs({
        shop: tabsQ.data?.tabs ?? null,
        lineSections: job.items.map((item) => item.section),
      }),
    [tabsQ.data?.tabs, job.items],
  );
  const chargeKeys = chargeTabs.map((row) => row.key);
  const tabLabel = chargeTabs.find((row) => row.key === tab)?.label ?? tab;
  useEffect(() => {
    if (!chargeTabs.some((row) => row.key === tab)) setTab("Labor");
  }, [chargeTabs, tab]);
  const listQ = useQuery({
    queryKey: ["tab-items", tab],
    queryFn: () => listTabItems({ data: { section: tab } }),
    enabled: tab !== "Material",
  });
  const tabItems = listQ.data ?? [];
  const rows = job.items.filter((item) => lineOnChargeTab(item.section, tab, chargeKeys));
  const reviewLines = pane === "summary"
    ? materialReviewCostLines(job.costBlocks).map((line) => ({
        id: line.id,
        projectId: job.id,
        section: line.section,
        partNumber: line.partNumber,
        description: line.description,
        qty: line.qty,
        unit: line.unit,
        unitCost: line.unitCost,
        sortOrder: 0,
      }))
    : [];
  const summarySource = pane === "summary" ? [...job.items, ...reviewLines] : rows;
  const [summaryOpen, setSummaryOpen] = useState(false);
  const [summaryPopout, setSummaryPopout] = useState(false);
  const [summaryFilter, setSummaryFilter] = useState("");
  const [summarySort, setSummarySort] = useState<{ key: "part" | "desc" | "qty" | "cost"; dir: 1 | -1 }>({ key: "part", dir: 1 });
  const summaryRows = useMemo(() => {
    const needle = summaryFilter.trim().toLowerCase();
    const filtered = needle
      ? summarySource.filter((row) => `${row.partNumber} ${row.description}`.toLowerCase().includes(needle))
      : summarySource;
    const sorted = [...filtered];
    sorted.sort((a, b) => {
      const dir = summarySort.dir;
      if (summarySort.key === "qty") return dir * ((a.qty || 0) - (b.qty || 0));
      if (summarySort.key === "cost") return dir * ((a.qty * a.unitCost || 0) - (b.qty * b.unitCost || 0));
      const left = summarySort.key === "part" ? a.partNumber : a.description;
      const right = summarySort.key === "part" ? b.partNumber : b.description;
      return dir * left.localeCompare(right, undefined, { numeric: true, sensitivity: "base" });
    });
    return sorted;
  }, [summarySource, summaryFilter, summarySort]);
  function toggleSummarySort(key: "part" | "desc" | "qty" | "cost") {
    setSummarySort((current) => (current.key === key ? { key, dir: current.dir === 1 ? -1 : 1 } : { key, dir: 1 }));
  }
  const addLock = useRef(false);
  const qtyRef = useRef<HTMLInputElement>(null);
  const [qtyHot, setQtyHot] = useState(false);
  const firstTabItemId = tabItems[0]?.id;
  const firstTabItemRef = useRef(tabItems[0] ?? null);
  firstTabItemRef.current = tabItems[0] ?? null;
  const sectionKeyRef = useRef<string | null>(null);
  useEffect(() => {
    const sectionKey = `${job.number}\0${tab}`;
    const entered = sectionKeyRef.current !== sectionKey;
    sectionKeyRef.current = sectionKey;
    const item = firstTabItemRef.current;
    if (tab === "Material") {
      if (!entered) return;
      setQtyHot(false);
      dispatch({ type: "sectionChange" });
      return;
    }
    if (entered) {
      setQtyHot(false);
      dispatch({ type: "sectionChange", tabItem: item });
      return;
    }
    // Fill a blank row. A description the person already changed stays.
    if (item) dispatch({ type: "applyTabItem", item, force: false });
  }, [tab, job.number, firstTabItemId]);

  const selectedItem = tab === "Material" ? null : tabItemById(tabItems, draft.tabItemId);
  const catalogDescription = selectedItem ? selectedItem.description || selectedItem.name : "";
  const matched = lineForDescription({
    items: job.items,
    sectionId,
    tab,
    partNumber: draft.part,
    catalogDescription,
    draft: draft.desc,
  });
  const shownDescription = shownLineDescription({
    catalog: catalogDescription || draft.desc,
    saved: matched?.description ?? null,
    draft: draft.desc,
    touched: draft.descTouched,
  });
  useEffect(() => {
    if (shownDescription === draft.desc) return;
    dispatch({ type: "holdSavedDescription", desc: shownDescription });
  }, [shownDescription, draft.desc]);
  const matchedRef = useRef(matched);
  matchedRef.current = matched;
  const descriptionSave = useAutoSave({
    value: draft.desc,
    saved: matched?.description ?? "",
    enabled: !locked && draft.descTouched && matched != null && draft.desc.trim().length > 0,
    equals: (a, b) => a.trim() === b.trim(),
    onSave: async (description) => {
      const line = matchedRef.current;
      if (!line) return;
      onSaved(await updateLine({
        data: { ref: job.number, id: line.id, description: description.trim() },
      }));
    },
  });

  const add = useMutation({
    mutationFn: async (vars: MaterialAddPayload & { section: string; estimateSectionId?: number | null }) => {
      setError(null);
      if (!vars.description.trim()) throw new Error("Type a description");
      return addLine({
        data: addLineData({
          ref: job.number,
          section: vars.section,
          estimateSectionId: vars.estimateSectionId ?? null,
          payload: vars,
        }),
      });
    },
    onSettled: () => {
      addLock.current = false;
    },
    onSuccess: (next, vars) => {
      setQtyHot(false);
      const selected =
        vars.section === "Material"
          ? null
          : (tabItemById(tabItems, vars.tabItemId) ?? tabItems[0] ?? null);
      dispatch({ type: "added", tabItem: selected });
      onSaved(next);
    },
    onError: (err) => {
      setError(err instanceof Error ? err.message : "Could not add line");
    },
  });

  function submitAdd() {
    if (addLock.current || add.isPending) return;
    const payload = materialAddPayload(draft);
    if (!payload.description.trim()) {
      setError("Type a description");
      return;
    }
    addLock.current = true;
    add.mutate({
      section: tab,
      ...payload,
      estimateSectionId: sectionId === "" ? null : sectionId,
    });
  }

  function cancelComposer() {
    setQtyHot(false);
    if (tab === "Material") {
      dispatch({ type: "cancelled" });
      return;
    }
    const selected = tabItemById(tabItems, draft.tabItemId) ?? tabItems[0] ?? null;
    dispatch({ type: "cancelled", tabItem: selected });
  }

  function focusQty() {
    setQtyHot(true);
    window.setTimeout(() => {
      const el = qtyRef.current;
      if (!el) return;
      el.focus();
      el.select();
    }, 0);
  }

  return (
    <section className={pane === "lines" ? "" : pane === "summary" ? "" : "rounded-xl border border-border bg-surface p-3"}>
      {pane === "summary" ? null : (
      <div
        ref={tabStripRef}
        className="sticky top-[var(--app-header,0px)] z-20 -mx-3 flex gap-1 overflow-x-auto bg-surface px-3 py-1"
        data-help="est-line-tabs"
      >
        {chargeTabs.map((g) => {
          const active = g.key === tab;
          const hasLines = job.items.some((i) => lineOnChargeTab(i.section, g.key, chargeKeys));
          return (
            <button
              key={g.key}
              type="button"
              onClick={() => setTab(g.key)}
              aria-pressed={active}
              title={hasLines ? `${g.label} (has lines)` : g.label}
              className={cn(
                // Theme tokens only, so the label stays readable in every theme and state.
                "inline-flex h-8 shrink-0 items-center gap-1.5 rounded-sm border px-2.5 text-xs font-semibold focus-visible:outline-2 focus-visible:outline-offset-1",
                active
                  ? "border-border-strong bg-raised text-fg"
                  : "border-transparent text-muted hover:bg-raised/60 hover:text-fg",
              )}
            >
              {g.label}
              {hasLines ? (
                <span aria-hidden className="h-1.5 w-1.5 rounded-full bg-current opacity-60" />
              ) : null}
            </button>
          );
        })}
      </div>
      )}
      {pane === "summary" ? null : (
      <SubmittedRevisionError
        message={error}
        onCreate={() => revise.mutate()}
        pending={revise.isPending}
        createError={reviseError}
      />
      )}
      {pane === "lines" ? null : (
      <div className={cn("border border-border", pane === "summary" ? "rounded-xl bg-surface" : "mt-2 rounded-sm")} data-testid="line-summary">
        {pane === "summary" ? (
          <h2 className="flex min-w-0 flex-wrap items-baseline gap-2 px-3 py-2 text-sm">
            <span className="font-medium">Material Slicer</span>
            <span className="text-xs text-muted">
              {summarySource.length} {summarySource.length === 1 ? "part" : "parts"} across sections
              {showCost ? ` · ${formatMoney(summarySource.reduce((sum, row) => sum + row.qty * row.unitCost, 0))}` : ""}
            </span>
          </h2>
        ) : (
        <button
          type="button"
          className={cn(estimateDetailRowClass, "w-full text-left text-sm")}
          aria-expanded={summaryOpen}
          onClick={() => setSummaryOpen((open) => !open)}
        >
          <span className="font-medium">Summary</span>
          <span className="text-xs text-muted">
            {summarySource.length} {summarySource.length === 1 ? "part" : "parts"} across sections
            {showCost ? ` · ${formatMoney(summarySource.reduce((sum, row) => sum + row.qty * row.unitCost, 0))}` : ""}
          </span>
        </button>
        )}
        {pane === "summary" || summaryOpen ? (
          <div className={cn("border-t border-border", pane === "summary" ? "overflow-x-auto" : "max-h-64 overflow-auto")}>
            <div className="min-w-[40rem]">
              <div className="sticky top-0 z-10 flex items-center gap-2 border-b border-border bg-surface px-3 py-2">
                <Input
                  className="h-8 max-w-xs text-sm"
                  placeholder="Filter parts"
                  aria-label={pane === "summary" ? "Filter Material Slicer" : "Filter summary"}
                  value={summaryFilter}
                  onChange={(e) => setSummaryFilter(e.target.value)}
                />
                {pane === "summary" ? (
                  <button
                    type="button"
                    className="ml-auto h-8 shrink-0 rounded-sm border border-border px-2 text-xs font-semibold text-fg hover:border-border-strong"
                    data-testid="material-summary-popout"
                    onClick={() => setSummaryPopout(true)}
                  >
                    Pop out
                  </button>
                ) : null}
              </div>
              <div className={cn(LINE_COLS, "border-b border-border py-2 text-xs text-muted")}>
                <button type="button" className="text-left" onClick={() => toggleSummarySort("part")}>Part #</button>
                <button type="button" className="text-left" onClick={() => toggleSummarySort("desc")}>Description</button>
                <button type="button" className="text-right" onClick={() => toggleSummarySort("qty")}>Qty</button>
                <span>UOM</span>
                <span className="text-right">Cost</span>
                <button type="button" className="text-right" onClick={() => toggleSummarySort("cost")}>Ext</button>
                <span />
              </div>
              <ul className="divide-y divide-border">
                {summaryRows.length === 0 ? (
                  <li className="px-3 py-3 text-sm text-muted">No {pane === "summary" ? "" : `${tabLabel.toLowerCase()} `}lines yet.</li>
                ) : (
                  summaryRows.map((row) => (
                    <LineRow
                      key={row.id}
                      job={job}
                      row={row}
                      sections={sections}
                      locked={locked}
                      readOnly
                      onSaved={onSaved}
                      onError={setError}
                      onCancelLine={cancelComposer}
                      onCreateRevision={() => revise.mutate()}
                      revisionPending={revise.isPending}
                    />
                  ))
                )}
              </ul>
              {pane === "summary" || tab === "Material" ? <HourTotals refNumber={job.number} /> : null}
            </div>
          </div>
        ) : null}
      </div>
      )}
      {pane === "summary" && summaryPopout ? (
        <MaterialSummaryPopout
          lines={materialSlicerLines(job)}
          sectionOrder={materialSlicerSectionOrder(job)}
          showCost={showCost}
          onClose={() => setSummaryPopout(false)}
        />
      ) : null}
      {pane === "summary" || locked || tab !== "Material" ? null : (
        <CatalogReprice job={job} onSaved={onSaved} onError={setError} />
      )}
      {pane === "summary" || locked ? null : (
      <form
        data-help="est-add-line"
        className="mt-3 flex flex-col gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          submitAdd();
        }}
      >
        <SectionTabs
          job={job}
          sectionId={sectionId === "" ? (fallbackSection?.id ?? "") : sectionId}
          onSelect={setSectionId}
          onSaved={onSaved}
          onError={setError}
        />
        {(() => {
          const addButton = (
            <Button type="submit" className="w-auto shrink-0" data-testid="add-line" data-gamepad="add-line" disabled={add.isPending || !draft.desc.trim()}>
              {add.isPending ? "Adding…" : "Add"}
            </Button>
          );
          const descriptionField = (
            <div className={tab === "Material" ? "min-w-48 flex-1" : "w-full min-w-0 sm:w-auto sm:min-w-[10rem] sm:flex-1"}>
              <FitField
                lockHeight
                className="h-11 min-h-11 py-[11px]"
                placeholder="Description"
                value={draft.desc}
                onChange={(value) => dispatch({ type: "editDesc", desc: value })}
                onBlur={descriptionSave.onBlur}
                ariaLabel="Line description"
                testId="line-description"
              />
              <SaveStatus status={descriptionSave.status} onRetry={descriptionSave.retry} testId="line-description-saved" />
            </div>
          );
          const fields = (
            <>
              {descriptionField}
              <div className="w-16 shrink-0">
                <Input
                  ref={qtyRef}
                  className={cn("h-11", qtyHot && "ring-2 ring-primary")}
                  inputMode="decimal"
                  placeholder="Qty"
                  value={draft.qty}
                  onChange={(e) => {
                    setQtyHot(false);
                    dispatch({ type: "editQty", qty: e.target.value });
                  }}
                  aria-label="Quantity"
                  data-gamepad-qty="draft"
                />
              </div>
              <AddLineSelect
                className="w-20 shrink-0"
                value={draft.unit}
                onChange={(e) => dispatch({ type: "editUnit", unit: e.target.value })}
                aria-label="Unit of measure"
              >
                {UNITS.map((u) => (
                  <option key={u} value={u}>{u}</option>
                ))}
              </AddLineSelect>
              <div className="w-28 shrink-0">
                {showCost ? (
                  <Input
                    className="h-11"
                    inputMode="decimal"
                    placeholder="Price"
                    value={draft.cost}
                    onChange={(e) => dispatch({ type: "editCost", cost: e.target.value })}
                    aria-label="Unit cost"
                  />
                ) : (
                  <span className="flex h-11 items-center select-none text-sm tracking-widest text-muted">••••</span>
                )}
              </div>
              {tab === "Material" ? <AddLineHours hours={draft.hours} /> : null}
            </>
          );
          if (tab === "Material") {
            return (
              <PartPicker
                section={tab}
                partNumber={draft.part}
                description={draft.desc}
                inputClassName="h-11 min-h-11 py-[11px]"
                fieldFloor={44}
                lockHeight
                aside={addButton}
                fields={fields}
                onPartNumber={(partNumber) => dispatch({ type: "typePart", partNumber })}
                onListChange={() => dispatch({ type: "listChange" })}
                onPick={(item) => {
                  dispatch({
                    type: "pick",
                    item: {
                      id: item.id,
                      partNumber: item.partNumber,
                      description: item.description,
                      uom: item.uom,
                      unit: item.unit,
                      unitCost: item.estimateCost ?? item.unitCost,
                      isAssembly: item.isAssembly,
                      estimateCost: item.estimateCost,
                      priceFlag: item.priceFlag,
                      priceList: item.priceList,
                      ...lineHoursFromPick(item),
                    },
                  });
                  focusQty();
                }}
              />
            );
          }
          return (
            <div className="flex w-full flex-wrap items-center gap-2" data-testid="add-line-row">
              {tabItems.length === 0 ? (
                <p className="w-full text-sm text-muted">
                  No {tabLabel} list yet.{" "}
                  <Link to="/lists" className="text-fg underline-offset-4 hover:underline">Open Lists</Link>{" "}
                  and add items with a unit cost.
                </p>
              ) : (
                <AddLineSelect
                  className="w-full min-w-0 max-w-full shrink-0 sm:w-[13rem] sm:max-w-[13rem]"
                  value={draft.tabItemId == null ? "" : String(draft.tabItemId)}
                  onChange={(e) => {
                    const item = tabItemById(tabItems, Number(e.target.value));
                    if (item) dispatch({ type: "applyTabItem", item, force: true });
                    focusQty();
                  }}
                  aria-label={`${tabLabel} list`}
                >
                  {tabItems.map((row) => (
                    <option key={row.id} value={String(row.id)}>{row.name}</option>
                  ))}
                </AddLineSelect>
              )}
              {fields}
              {addButton}
            </div>
          );
        })()}
      </form>
      )}
    </section>
  );
}

/** Read-only hours from the catalog pick. A part with none still shows 0. Saved lines stay editable. */
export function AddLineHours({ hours }: { hours: LineHours }) {
  return (
    <div className="flex max-w-full flex-wrap items-center gap-x-2 gap-y-1 self-center" data-testid="add-line-hours" aria-label="Hours from the picked part">
      {LINE_HOUR_COLUMNS.map((col) => (
        <span key={col.key} className="inline-flex items-baseline gap-1 text-xs" title={col.tip}>
          <span className="text-muted">{col.header}</span>
          <span className="font-mono tabular-nums" data-testid={`add-line-hour-${col.key}`}>
            {displayHours(hours[col.key] ?? 0)}
          </span>
        </span>
      ))}
    </div>
  );
}

function LineRow({
  job,
  row,
  sections,
  onSaved,
  onError,
  onCancelLine,
  onCreateRevision,
  revisionPending = false,
  locked = false,
  readOnly = false,
}: {
  job: Job;
  row: LineItem;
  sections: Job["sections"];
  onSaved: (job: Job) => void;
  onError: (message: string | null) => void;
  onCancelLine: () => void;
  onCreateRevision: () => void;
  revisionPending?: boolean;
  locked?: boolean;
  /** Summary rows are a list only. Filter and sort stay on the parent. */
  readOnly?: boolean;
}) {
  const [editing, setEditing] = useState(false);
  const [edit, setEdit] = useState<RowEdit>(() => rowEditFromLine(row));
  const [moveSection, setMoveSection] = useState<number | null>(row.estimateSectionId ?? null);
  const showCost = useScreen(120).mode("COST") === "show";
  const save = useMutation({
    mutationFn: (current: RowEdit) =>
      updateLine({
        data: {
          ref: job.number,
          id: row.id,
          ...rowEditPayload(current),
          estimateSectionId: moveSection,
        },
      }),
    onSuccess: (next) => {
      setEditing(false);
      onError(null);
      onSaved(next);
    },
    onError: (err) => {
      onError(err instanceof Error ? err.message : "Could not save line");
    },
  });
  const del = useMutation({
    mutationFn: () => deleteLine({ data: { ref: job.number, id: row.id } }),
    onSuccess: onSaved,
    onError: (err) => {
      onError(err instanceof Error ? err.message : "Could not delete line");
    },
  });
  useGamepadLine({
    refName: job.number,
    row,
    editing,
    locked,
    readOnly,
    onNudge: (delta) => setEdit((cur) => ({ ...cur, qty: String(bumpedQty(Number(cur.qty), delta)) })),
    onSaved,
    onError: (message) => onError(message),
  });
  const ext = row.qty * row.unitCost;
  const dirty =
    edit.description !== row.description ||
    edit.qty !== String(row.qty) ||
    edit.unitCost !== moneyInput(row.unitCost) ||
    (moveSection ?? null) !== (row.estimateSectionId ?? null);
  const lineError = save.isError
    ? save.error instanceof Error
      ? save.error.message
      : "Could not save line"
    : null;

  if (editing) {
    return (
      <li className="px-3 py-2" data-gamepad-line={String(row.id)}>
        {sections && sections.length > 0 ? (
          <label className="mb-2 block max-w-xs text-xs font-medium uppercase tracking-wide text-muted">
            Section
            <Select
              className="mt-1 h-8"
              aria-label="Section"
              data-testid="line-edit-section"
              value={moveSection == null ? "" : String(moveSection)}
              onChange={(e) => setMoveSection(e.target.value ? Number(e.target.value) : null)}
            >
              {moveSection == null ? <option value="">No section</option> : null}
              {sections.map((section) => (
                <option key={section.id} value={String(section.id)}>
                  {section.name}
                </option>
              ))}
            </Select>
          </label>
        ) : null}
        <div className={cn(LINE_COLS)}>
        <span className="truncate font-mono text-xs text-muted">{row.partNumber || "—"}</span>
        <Input
          value={edit.description}
          onChange={(e) => setEdit({ ...edit, description: e.target.value })}
          aria-label="Description"
        />
        <Input
          className="text-right"
          inputMode="decimal"
          value={edit.qty}
          onChange={(e) => setEdit({ ...edit, qty: e.target.value })}
          aria-label="Quantity"
        />
        <span className="text-sm text-muted">{row.unit}</span>
        {showCost ? (
          <Input
            className="text-right"
            inputMode="decimal"
            value={edit.unitCost}
            onChange={(e) => setEdit({ ...edit, unitCost: e.target.value })}
            aria-label="Unit cost"
          />
        ) : (
          <span className="select-none text-right text-sm tracking-widest text-muted">••••</span>
        )}
        <span className="text-right font-mono text-sm tabular-nums">
          {showCost ? formatMoney(ext) : "••••"}
        </span>
        <div className="flex justify-end">
          <StickySaveBar
            edge="inline"
            home="local"
            dirty={dirty}
            pending={save.isPending}
            saveLabel="Save"
            discardLabel="Cancel"
            error={lineError === PUBLISHED_REVISION_LOCK ? null : lineError}
            extra={
              lineError === PUBLISHED_REVISION_LOCK ? (
                <SubmittedRevisionError
                  message={lineError}
                  onCreate={onCreateRevision}
                  pending={revisionPending}
                  className="flex flex-wrap items-center gap-2 text-sm text-danger"
                />
              ) : null
            }
            onSave={() => save.mutate(edit)}
            onDiscard={() => {
              setEdit(rowEditFromLine(row));
              setMoveSection(row.estimateSectionId ?? null);
              setEditing(false);
              onCancelLine();
            }}
          />
        </div>
        </div>
      </li>
    );
  }

  return (
    <li className={cn(LINE_COLS, "py-2.5")} data-gamepad-line={String(row.id)}>
      <span className="truncate font-mono text-xs text-muted">{row.partNumber || "—"}</span>
      {locked || readOnly ? (
        <span className="min-w-0 truncate text-left text-sm">{row.description}</span>
      ) : (
        <button
          type="button"
          className="min-w-0 truncate text-left text-sm"
          onClick={() => {
            setEdit(rowEditFromLine(row));
            setMoveSection(row.estimateSectionId ?? null);
            setEditing(true);
          }}
        >
          {row.description}
        </button>
      )}
      <span className="text-right font-mono text-sm tabular-nums" data-gamepad-qty="">{row.qty}</span>
      <span className="text-sm text-muted">{row.unit}</span>
      <span className="text-right font-mono text-sm tabular-nums">
        <RevealMoney screen={120} amount={row.unitCost} />
      </span>
      <span className="text-right font-mono text-sm tabular-nums">
        <RevealMoney screen={120} amount={ext} />
      </span>
      {locked || readOnly ? (
        <span />
      ) : (
        <button
          type="button"
          className="justify-self-end text-muted hover:text-danger"
          aria-label="Delete line"
          data-gamepad-guard="destructive"
          onClick={() => del.mutate()}
        >
          <Trash2 className="size-4" />
        </button>
      )}
    </li>
  );
}

function HourTotals({ refNumber }: { refNumber: string }) {
  const summary = useQuery({
    queryKey: ["estimate-hours", refNumber],
    queryFn: () => estimateHourSummary({ data: { ref: refNumber } }),
  });
  const sections = summary.data?.sections ?? [];
  if (!sections.length) return null;
  return (
    <div className="border-t border-border px-3 py-2 text-xs text-muted" data-testid="estimate-hour-totals">
      {sections.map((section) => (
        <p key={section.section}>
          <span className="text-fg">{section.section}</span>
          {section.totals.map((row) => (
            <span key={row.code}> · {row.label} {displayHours(row.hours)}</span>
          ))}
        </p>
      ))}
      <p>Hours are per type, qty included, after that type’s adjustment. Prices are unchanged.</p>
    </div>
  );
}
