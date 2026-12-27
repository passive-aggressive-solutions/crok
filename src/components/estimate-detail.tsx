import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode, type ToggleEvent } from "react";
import { Lock, LockOpen, Printer, Trash2 } from "lucide-react";
import { AssemblyChildRows, AssemblyExpandButton } from "@/components/assembly-expand";
import { RevealMoney } from "@/components/reveal";
import { SectionSchedule } from "@/components/schedule-board";
import { SectionPricesButton } from "@/components/section-price-editor";
import { CopySectionFromProposal, SectionCloneButton } from "@/components/section-clone";
import { SubmittedRevisionError } from "@/components/submitted-revision-error";
import { MutationStatus, SaveStatus } from "@/components/save/save-status";
import { ReorderGhost, ReorderGrip, reorderMark, useReorderDrag } from "@/components/reorder-grip";
import { phaseFromFlags } from "@/lib/save-standard";
import { useAutoSave } from "@/components/save/use-auto-save";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { placeAnchoredPanel } from "@/lib/ui/pane-frame";
import { myAccess } from "@/lib/access";
import { bidIsHeld, isProposalLockedError, PROPOSAL_LOCKED_HINT, proposalIsEditable, wonCopyIsLocked } from "@/lib/accepted-estimate-lock";
import { sectionCostShare } from "@/lib/cost-blocks-core";
import { displayHours } from "@/lib/catalog-editor";
import { LINE_HOUR_COLUMNS, lineHour, lineHourTotal, sectionHourTitle, sectionHourTotal, shownLineHours, shownSectionHours, visibleLineHourColumns, type LineHourKey } from "@/lib/line-hours-core";
import { estimateAssemblyParts, lineAssemblyChildren } from "@/lib/assembly-expand";
import { setAssemblyBlockMisc } from "@/lib/assembly-block";
import { lineOpensAssembly } from "@/lib/assembly-expand-core";
import { deleteLine, updateLine } from "@/lib/jobs";
import { parseQty } from "@/lib/parse-sheet";
import { cn } from "@/lib/cn";
import { renameEstimateSection, reorderEstimateLines, reorderEstimateSections, saveSectionDescription, saveSectionManagementHours, saveSectionMultiplier, saveSectionPrintImages, saveSectionProposalNotes, setAllSectionLocks, setSectionLock } from "@/lib/estimate-sections";
import { dropIndex, moveBy } from "@/lib/estimate-reorder";
import { SectionImages } from "@/components/section-images";
import { moveLineNoteToSection, saveLineNotes, undoMoveLineNote, uploadNoteImage } from "@/lib/note-images";
import { NoteImagePicker } from "@/components/note-image-picker";
import { imageToken, insertNoteToken } from "@/lib/proposal-notes-core";
import { BUSINESS_MULTIPLIER_APPLIES, BUSINESS_MULTIPLIER_LABEL } from "@/lib/markup-copy";
import { money } from "@/lib/money";
import { sectionHeaderNumberCh } from "@/lib/section-header-field";
import { SECTION_LINE_QTY_HINT, SECTION_LINE_QTY_MAX, sectionLineQtyBlocked, sectionLineQtyCh, sectionLineQtyIssue } from "@/lib/section-line-qty";
import { sectionLineOverscroll, sectionLineScrollStep } from "@/lib/section-line-scroll";
import { MISC_FLAG_RANK_DENIED, miscFlagAccess } from "@/lib/misc-flag";
import { lineMarkups, sectionMarkups } from "@/lib/totals";
import { linePartsLabor, missingRateNote, PARTS_LABOR_NOTE, partsLaborOf, ZERO_HOUR_ADJUSTMENTS, ZERO_HOUR_RATES } from "@/lib/parts-labor";
import {
  SECTION_DESCRIPTION_MAX,
  SECTION_ROLLUP_ALL,
  bubbleSelectedSection,
  canEditEstimateSections,
  collapsedIdsForOpen,
  defaultSection,
  estimateDetailBlocks,
  grandSectionSummary,
  openSectionFromCollapsed,
  isSectionRollupV2,
  parseSectionRollup,
  SECTION_FOCUS_EVENT,
  orderKeepsLocks,
  orderedSections,
  sectionLockPatch,
  sectionLinesEditable,
  sectionListControls,
  sectionRollupOpenIds,
  sectionShownHour,
  sectionStatCell,
  sectionSummary,
  targetEstimateSection,
  type SectionSummary,
  type StoredSectionRollup,
} from "@/lib/estimate-sections-core";
import { bucketOf, groupOf } from "@/lib/sections";
import type { Job, LineItem } from "@/lib/types";

const NO_ASSEMBLY_PARTS: readonly string[] = [];

// One set of tracks for the sticky header, each section row, and the total.
// px-2 is that shared inset. The header is full-bleed (-mx-4 on a p-4 panel)
// and has to put the panel padding back on its own bar; a smaller padding
// spends this px-2 on the bleed and the numbers sit left of the labels. A
// section row also sits inside the card's 1px border, so that row pulls back
// out by 1px (-mx-px) and lands on the same edges.
const SECTION_GRID =
  "grid grid-cols-[1.25rem_minmax(2rem,1fr)_5.5rem_3.25rem_6rem_repeat(8,minmax(3.25rem,max-content))_6.5rem_7.25rem] items-center gap-x-2 px-2";

function SectionHourHeads() {
  return LINE_HOUR_COLUMNS.map((col) => (
    <span key={col.key} className="text-right" title={sectionHourTitle(col.key)}>
      {col.header}
    </span>
  ));
}

function SectionHourValues({ summary, className }: { summary: SectionSummary; className: string }) {
  return LINE_HOUR_COLUMNS.map((col) => (
    <span key={col.key} className={className} title={sectionHourTitle(col.key)}>
      {sectionStatCell(sectionShownHour(summary, col.key), "hours")}
    </span>
  ));
}

function partsLaborFor(items: LineItem[], job: Job) {
  return partsLaborOf(items, job.hourRates ?? ZERO_HOUR_RATES, job.hourAdjustments ?? ZERO_HOUR_ADJUSTMENTS);
}

function storageKey(projectId: number) {
  return `crok.estimate-sections.v1:${projectId}`;
}

function readStoredRollup(projectId: number): StoredSectionRollup {
  try {
    const raw = localStorage.getItem(storageKey(projectId));
    if (raw == null) return null;
    return parseSectionRollup(JSON.parse(raw) as unknown);
  } catch {
    return null;
  }
}

function writeCollapsed(projectId: number, ids: readonly string[], openId: string | null) {
  try {
    const collapsed = collapsedIdsForOpen(ids, openId);
    if (collapsed.length === 0) localStorage.removeItem(storageKey(projectId));
    else localStorage.setItem(storageKey(projectId), JSON.stringify(collapsed));
  } catch {
    /* this visit still rolls up */
  }
}

function persistRollup(projectId: number, ids: readonly string[], open: readonly string[]) {
  try {
    const every = ids.length > 0 && ids.every((id) => open.includes(id));
    if (every) {
      localStorage.setItem(storageKey(projectId), JSON.stringify({ v: 2, open: SECTION_ROLLUP_ALL }));
      return;
    }
    if (open.length > 1) {
      localStorage.setItem(storageKey(projectId), JSON.stringify({ v: 2, open }));
      return;
    }
    writeCollapsed(projectId, ids, open[0] ?? null);
  } catch {
    /* this visit still rolls up */
  }
}

function fallbackOpenId(ids: readonly string[], preferredId: string | null): string | null {
  return openSectionFromCollapsed(ids, [], preferredId);
}

function useSectionRollup(projectId: number, blockIds: readonly string[], preferredId: string | null) {
  const [openIds, setOpenIds] = useState<readonly string[] | undefined>(undefined);
  const [allOpen, setAllOpen] = useState(false);
  const [projectSeen, setProjectSeen] = useState(projectId);
  if (projectSeen !== projectId) {
    setProjectSeen(projectId);
    setOpenIds(undefined);
    setAllOpen(false);
  }
  const idsRef = useRef(blockIds);
  idsRef.current = blockIds;
  const preferredRef = useRef(preferredId);
  preferredRef.current = preferredId;
  const openRef = useRef<readonly string[] | undefined>(undefined);
  openRef.current = openIds;
  const allOpenRef = useRef(allOpen);
  allOpenRef.current = allOpen;
  const fallbackId = openIds === undefined ? fallbackOpenId(blockIds, preferredId) : null;

  useEffect(() => {
    const stored = readStoredRollup(projectId);
    const next = sectionRollupOpenIds(idsRef.current, stored, preferredRef.current);
    const expand = isSectionRollupV2(stored) && stored.open === SECTION_ROLLUP_ALL;
    setAllOpen(expand);
    setOpenIds(next);
    if (stored == null || Array.isArray(stored)) persistRollup(projectId, idsRef.current, next);
    if (next.length === 1) {
      const sectionId = Number(next[0]);
      if (Number.isInteger(sectionId) && sectionId > 0) targetEstimateSection(sectionId);
    }
  }, [projectId]);

  const openOnly = useCallback((id: string) => {
    setAllOpen(false);
    setOpenIds([id]);
    persistRollup(projectId, idsRef.current, [id]);
  }, [projectId]);

  const collapse = useCallback(() => {
    setAllOpen(false);
    setOpenIds([]);
    persistRollup(projectId, idsRef.current, []);
  }, [projectId]);

  const expandAll = useCallback(() => {
    const ids = idsRef.current;
    setAllOpen(true);
    setOpenIds(ids);
    persistRollup(projectId, ids, ids);
  }, [projectId]);

  const toggle = useCallback((id: string) => {
    const preferredOpen = fallbackOpenId(idsRef.current, preferredRef.current);
    const base = allOpenRef.current
      ? idsRef.current
      : (openRef.current ?? (preferredOpen ? [preferredOpen] : []));
    const next = base.includes(id) ? base.filter((item) => item !== id) : [...base, id];
    setAllOpen(false);
    setOpenIds(next);
    persistRollup(projectId, idsRef.current, next);
  }, [projectId]);

  const isOpen = useCallback((id: string) => {
    if (allOpen) return true;
    if (openIds === undefined) return fallbackId === id;
    return openIds.includes(id);
  }, [allOpen, openIds, fallbackId]);

  const openCount = allOpen ? blockIds.length : openIds === undefined ? (fallbackId ? 1 : 0) : openIds.length;

  return { isOpen, openOnly, collapse, expandAll, toggle, manyOpen: openCount > 1 };
}

export function EstimateDetail({ job }: { job: Job }) {
  const qc = useQueryClient();
  const locked = bidIsHeld(job.status, job.bidState) || wonCopyIsLocked(job.status);
  const access = useQuery({
    queryKey: ["my-access"],
    queryFn: () => myAccess(),
    staleTime: 30_000,
  });
  const canEdit = access.data ? canEditEstimateSections(access.data) : false;
  const proposalEditable = proposalIsEditable(job.status, job.bidState);
  const controls = sectionListControls({ proposalEditable });
  const [sectionOrder, setSectionOrder] = useState<number[] | null>(null);
  const sections = orderedSections(job.sections ?? []);
  const shownSections = sectionOrder
    ? sectionOrder.flatMap((id) => {
        const section = sections.find((row) => row.id === id);
        return section ? [section] : [];
      })
    : sections;
  const blocks = estimateDetailBlocks(shownSections.length === sections.length ? shownSections : sections, job.items);
  const preferred = defaultSection(sections);
  const rollup = useSectionRollup(job.id, blocks.map((block) => block.id), preferred ? String(preferred.id) : null);
  const { openOnly } = rollup;
  const [editing, setEditing] = useState(null as number | null);
  const [draftName, setDraftName] = useState("");
  const [error, setError] = useState(null as string | null);
  const miscAccess = useQuery({ queryKey: ["misc-flag-access"], queryFn: () => miscFlagAccess() });
  const canEditMisc = miscAccess.data?.canEdit === true;
  const assemblyParts = useQuery({
    queryKey: ["estimate-assemblies", job.number],
    queryFn: () => estimateAssemblyParts({ data: { ref: job.number } }),
  });
  const assemblyPartNumbers = assemblyParts.data?.partNumbers ?? NO_ASSEMBLY_PARTS;

  function saved(next: Job) {
    qc.setQueryData(["job", next.number], next);
    setError(null);
  }
  function failed(err: unknown) {
    setError(err instanceof Error ? err.message : "Could not save the section");
  }

  function rememberLock(sectionId: number, locked: boolean) {
    qc.setQueriesData({ queryKey: ["job"] }, (current) => {
      if (!current || typeof current !== "object") return current;
      const row = current as Job;
      if (row.number !== job.number || !Array.isArray(row.sections)) return current;
      return sectionLockPatch(row, sectionId, locked);
    });
  }
  const lock = useMutation({
    mutationFn: (input: { id: number; locked: boolean }) => setSectionLock({ data: { ref: job.number, ...input } }),
    onMutate: async (input) => {
      await qc.cancelQueries({ queryKey: ["job"] });
      const previous = qc.getQueriesData<Job>({ queryKey: ["job"] });
      rememberLock(input.id, input.locked);
      setError(null);
      return { previous };
    },
    onSuccess: (section) => {
      rememberLock(section.id, section.locked);
      setError(null);
    },
    onError: (err, _input, ctx) => {
      for (const [key, value] of ctx?.previous ?? []) qc.setQueryData(key, value);
      failed(err);
    },
  });
  const sectionReorder = useMutation({
    mutationFn: (input: { ids: number[]; expected: number[] }) =>
      reorderEstimateSections({ data: { ref: job.number, ids: input.ids, expected: input.expected } }),
    onSuccess: (next) => {
      setSectionOrder(null);
      saved(next);
    },
    onError: (err) => {
      setSectionOrder(null);
      failed(err);
    },
  });
  const allLocks = useMutation({
    mutationFn: (lockedSections: boolean) => setAllSectionLocks({ data: { ref: job.number, locked: lockedSections } }),
    onSuccess: (next, lockedSections) => {
      saved(next);
      if (!lockedSections) rollup.expandAll();
    },
    onError: failed,
  });
  const rename = useMutation({
    mutationFn: (input: { id: number; name: string }) => renameEstimateSection({ data: { ref: job.number, ...input } }),
    onSuccess: (next) => {
      setEditing(null);
      saved(next);
    },
    onError: failed,
  });
  const [bubbledId, setBubbledId] = useState<number | null>(null);
  useEffect(() => {
    function onFocus(event: Event) {
      const id = Number((event as CustomEvent).detail);
      if (!Number.isInteger(id) || id <= 0) return;
      setBubbledId(id);
      openOnly(String(id));
    }
    window.addEventListener(SECTION_FOCUS_EVENT, onFocus);
    return () => window.removeEventListener(SECTION_FOCUS_EVENT, onFocus);
  }, [openOnly]);
  const shown = bubbleSelectedSection(blocks, bubbledId);
  const sectionIds = sections.map((section) => section.id);
  function commitSectionOrder(next: number[] | null) {
    if (!next || sectionReorder.isPending) return;
    if (!orderKeepsLocks(sections, next)) {
      setError("A locked section stays where it is.");
      return;
    }
    setError(null);
    setSectionOrder(next);
    sectionReorder.mutate({ ids: next, expected: sectionIds });
  }
  const sectionDrag = useReorderDrag((movingId, overId, place) => {
    commitSectionOrder(dropIndex(sectionIds, movingId, overId, place));
  });

  if (!blocks.length && locked) return null;

  return (
    <section className="mt-1 min-w-0 max-w-full rounded-xl border border-border bg-surface px-4 pt-1 pb-4" data-testid="estimate-detail">
      <div className="flex flex-wrap items-center gap-2">
        {controls.expandAll ? (
          <button type="button" className="h-8 rounded-sm px-2 text-xs text-muted hover:text-fg" data-testid="estimate-expand-all" onClick={() => rollup.expandAll()}>
            Expand all
          </button>
        ) : null}
        {controls.collapseAll ? (
          <button type="button" className="h-8 rounded-sm px-2 text-xs text-muted hover:text-fg" data-testid="estimate-collapse-all" onClick={() => rollup.collapse()}>
            Collapse all
          </button>
        ) : null}
        {controls.prices ? <SectionPricesButton job={job} onSaved={saved} onError={failed} /> : null}
        {controls.copySection ? <CopySectionFromProposal job={job} onSaved={saved} onError={failed} /> : null}
        <div id="estimate-catalog-slot" className="flex items-center" />
        {canEdit && !locked && sections.length > 0 ? (
          <>
            <button
              type="button"
              className="h-8 rounded-sm px-2 text-xs text-muted hover:text-fg disabled:opacity-40"
              data-testid="unlock-all-sections"
              disabled={allLocks.isPending}
              onClick={() => allLocks.mutate(false)}
            >
              Unlock all
            </button>
            <button
              type="button"
              className="h-8 rounded-sm px-2 text-xs text-muted hover:text-fg disabled:opacity-40"
              data-testid="lock-all-sections"
              disabled={allLocks.isPending}
              onClick={() => allLocks.mutate(true)}
            >
              Lock all
            </button>
            <SaveStatus
              status={phaseFromFlags({
                pending: allLocks.isPending || sectionReorder.isPending,
                error: allLocks.isError || sectionReorder.isError,
                success: (allLocks.isSuccess || sectionReorder.isSuccess) && !allLocks.isPending && !sectionReorder.isPending,
              })}
              detail={error}
              onRetry={() => {
                if (allLocks.isError && allLocks.variables != null) allLocks.mutate(allLocks.variables);
                else if (sectionReorder.isError && sectionReorder.variables) sectionReorder.mutate(sectionReorder.variables);
              }}
            />
          </>
        ) : null}
      </div>
      <p className="sr-only">Drag a handle to reorder. With a handle focused, arrow up and down move that row.</p>
      <SubmittedRevisionError message={error} jobNumber={job.number} onRevised={saved} />
      <div className="sticky top-[var(--app-header,0px)] z-20 -mx-4 mt-2 border-y border-border bg-surface px-4 py-1 text-[10px] font-medium uppercase tracking-wide text-muted" data-testid="estimate-section-columns">
        <div className={SECTION_GRID}>
          <span />
          <span>Section</span>
          <span data-testid="section-actions-col" />
          <span className="text-right">Lines</span>
          <span className="text-right">Qty</span>
          <SectionHourHeads />
          <span className="text-right">Subtotal</span>
          <span className="text-right" title={PARTS_LABOR_NOTE}>Parts & labor</span>
        </div>
      </div>
      <div className="mt-1 space-y-3" data-testid="estimate-section-list">
        {shown.map((block) => {
          const open = rollup.isOpen(block.id);
          const summary = sectionSummary(block.items);
          const partsLabor = partsLaborFor(block.items, job);
          const rowLocked = Boolean(sections.find((section) => section.id === block.sectionId)?.locked);
          return (
            <div
              key={block.id}
              className={cn(
                "overflow-hidden rounded-md border border-border",
                reorderMark(sectionDrag.placeFor(block.sectionId), sectionDrag.draggingId === block.sectionId),
              )}
              data-testid="estimate-section"
              data-section-id={block.sectionId || undefined}
              data-reorder-group={block.sectionId > 0 ? "estimate-sections" : undefined}
              data-reorder-id={block.sectionId > 0 ? String(block.sectionId) : undefined}
            >
              <div className={cn(SECTION_GRID, "-mx-px border-b border-border bg-raised py-1")}>
                <button
                  type="button"
                  className="inline-flex h-8 items-center justify-center text-left"
                  aria-expanded={open}
                  aria-label={`${open ? "Collapse" : "Expand"} ${block.name}`}
                  data-testid="estimate-section-toggle"
                  onClick={() => {
                    if (rollup.manyOpen) {
                      const wasOpen = open;
                      rollup.toggle(block.id);
                      if (!wasOpen && block.sectionId > 0) targetEstimateSection(block.sectionId);
                      return;
                    }
                    if (open) {
                      rollup.collapse();
                      return;
                    }
                    rollup.openOnly(block.id);
                    if (block.sectionId > 0) targetEstimateSection(block.sectionId);
                  }}
                >
                  <span className={cn("inline-block text-muted", open && "rotate-90")} aria-hidden>›</span>
                </button>
                <div className="min-w-0 overflow-hidden">
                {editing === block.sectionId && block.sectionId > 0 ? (
                  <Input
                    autoFocus
                    aria-label={`Rename ${block.name}`}
                    className="h-8 w-full min-w-0"
                    value={draftName}
                    onChange={(e) => setDraftName(e.target.value)}
                    onBlur={() => {
                      if (draftName.trim() && draftName.trim() !== block.name) rename.mutate({ id: block.sectionId, name: draftName });
                      else setEditing(null);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") (e.target as HTMLInputElement).blur();
                      if (e.key === "Escape") setEditing(null);
                    }}
                  />
                ) : block.sectionId > 0 && !locked && !rowLocked && canEdit ? (
                  <button
                    type="button"
                    className="block h-8 w-full min-w-0 truncate text-left text-xs font-semibold uppercase tracking-wide text-muted"
                    data-testid="estimate-section-heading"
                    title={block.name}
                    onClick={() => {
                      setDraftName(block.name);
                      setEditing(block.sectionId);
                    }}
                  >
                    {block.name}
                  </button>
                ) : (
                  <span
                    className="block min-w-0 truncate text-xs font-semibold uppercase tracking-wide text-muted"
                    data-testid="estimate-section-heading"
                    title={block.name}
                  >
                    {block.name}
                  </span>
                )}
                </div>
                <div className="flex w-full flex-nowrap items-center gap-1" data-testid="section-actions">
                {block.sectionId > 0 && !locked ? (
                  <>
                  <button
                    type="button"
                    data-testid="section-lock"
                    className={cn(
                      "inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-sm border focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-fg",
                      rowLocked
                        ? "border-warn bg-warn text-bg hover:brightness-110"
                        : "border-ok/55 bg-ok/15 text-ok hover:bg-ok/25",
                    )}
                    aria-pressed={rowLocked}
                    aria-label={rowLocked ? "Locked" : "Unlocked"}
                    title={rowLocked ? "Locked" : "Unlocked"}
                    disabled={lock.isPending}
                    onClick={() => lock.mutate({ id: block.sectionId, locked: !rowLocked })}
                  >
                    {rowLocked ? <Lock className="size-5 [&_rect]:fill-current" strokeWidth={2.25} aria-hidden /> : <LockOpen className="size-5 fill-none [&_path]:-translate-y-px" strokeWidth={2.25} aria-hidden />}
                  </button>
                  {canEdit && !rowLocked ? (
                    <ReorderGrip
                      label={block.name}
                      onPointerDown={(event) => sectionDrag.begin(event, block.sectionId, block.name, "estimate-sections")}
                      onKeyDown={(event) => {
                        if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
                        event.preventDefault();
                        commitSectionOrder(moveBy(sectionIds, block.sectionId, event.key === "ArrowUp" ? -1 : 1));
                      }}
                    />
                  ) : null}
                  {proposalEditable ? (
                    <SectionCloneButton
                      job={job}
                      sectionId={block.sectionId}
                      sectionName={block.name}
                      onSaved={saved}
                      onError={failed}
                    />
                  ) : null}
                  </>
                ) : null}
                </div>
                <span className="text-right text-xs tabular-nums text-muted" data-testid="estimate-section-summary">{sectionStatCell(summary.lineCount, "count")}</span>
                <span className="text-right text-xs tabular-nums text-muted">{sectionStatCell(summary.qty, "qty", summary.unit)}</span>
                <SectionHourValues summary={summary} className="text-right text-xs tabular-nums text-muted" />
                <span className="text-right text-xs tabular-nums text-muted">{sectionStatCell(summary.amount, "money")}</span>
                <span
                  className="text-right text-xs tabular-nums text-muted"
                  data-testid="estimate-section-parts-labor"
                  title={missingRateNote(partsLabor.missing) || PARTS_LABOR_NOTE}
                >
                  {sectionStatCell(partsLabor.total, "money")}
                </span>
              </div>
              {block.sectionId > 0 && sectionCostShare(job.totals.costSpreadBySection, block.sectionId) > 0 ? (
                <p className="px-2 py-1 text-xs text-muted" data-testid="section-cost-share">
                  Project and field costs{" "}
                  <RevealMoney
                    screen={120}
                    amount={sectionCostShare(job.totals.costSpreadBySection, block.sectionId)}
                    className="font-mono tabular-nums"
                  />
                </p>
              ) : null}
              {block.sectionId > 0 ? (
                <SectionManagementHours
                  job={job}
                  sectionId={block.sectionId}
                  locked={!sectionLinesEditable({ canEdit, recordLocked: locked })}
                  onSaved={saved}
                  onError={failed}
                />
              ) : null}
              {open ? (
                <>
                  {block.sectionId > 0 ? (
                    <SectionMultiplier
                      job={job}
                      sectionId={block.sectionId}
                      locked={!sectionLinesEditable({ canEdit, recordLocked: locked })}
                      onSaved={saved}
                      onError={failed}
                    />
                  ) : null}
                  {block.sectionId > 0 ? (
                    <SectionBlurb
                      job={job}
                      sectionId={block.sectionId}
                      sectionName={block.name}
                      locked={!sectionLinesEditable({ canEdit, recordLocked: locked, sectionLocked: rowLocked })}
                      lockHint={locked || rowLocked ? PROPOSAL_LOCKED_HINT : ""}
                      onSaved={saved}
                      onError={failed}
                    />
                  ) : null}
                  <SectionTable
                    job={job}
                    sectionId={block.sectionId}
                    items={block.items}
                    name={block.name}
                    amount={summary.amount}
                    share={block.sectionId > 0 ? sectionCostShare(job.totals.costSpreadBySection, block.sectionId) : 0}
                    locked={!sectionLinesEditable({ canEdit, recordLocked: locked, sectionLocked: rowLocked })}
                    canEditMisc={canEditMisc}
                    assemblyPartNumbers={assemblyPartNumbers}
                    onSaved={saved}
                    onError={failed}
                  />
                  {block.sectionId > 0 ? (
                    <SectionSchedule
                      job={job}
                      sectionId={block.sectionId}
                      sectionName={block.name}
                      locked={!sectionLinesEditable({ canEdit, recordLocked: locked })}
                      onSaved={saved}
                      onError={failed}
                    />
                  ) : null}
                </>
              ) : null}
            </div>
          );
        })}
      </div>
      {blocks.length ? <SectionTotal job={job} items={blocks.flatMap((block) => block.items)} /> : null}
      <ReorderGhost drag={sectionDrag.drag} />
    </section>
  );
}

function SectionTotal({ job, items }: { job: Job; items: LineItem[] }) {
  const total = grandSectionSummary([{ items }]);
  const partsLabor = partsLaborFor(items, job);
  const spread = (job.totals.costSpreadBySection ?? []).reduce((sum, row) => sum + row.amount, 0);
  return (
    <div className="mt-2 border-t border-border py-2">
    <div className={cn(SECTION_GRID, "text-sm font-medium")} data-testid="estimate-section-total">
      <span />
      <span>Total</span>
      <span />
      <span className="text-right tabular-nums">{sectionStatCell(total.lineCount, "count")}</span>
      <span className="text-right tabular-nums">{sectionStatCell(total.qty, "qty", total.unit)}</span>
      <SectionHourValues summary={total} className="text-right tabular-nums" />
      <span className="text-right tabular-nums">{sectionStatCell(total.amount, "money")}</span>
      <span className="text-right tabular-nums" data-testid="estimate-section-total-parts-labor" title={missingRateNote(partsLabor.missing) || undefined}>
        {sectionStatCell(partsLabor.total, "money")}
      </span>
    </div>
    {spread > 0 ? (
      <p className="px-2 pt-1 text-xs text-muted" data-testid="estimate-section-spread-total">
        Project and field costs {sectionStatCell(spread, "money")}
      </p>
    ) : null}
    </div>
  );
}

function SectionManagementHours({
  job,
  sectionId,
  locked,
  onSaved,
  onError,
}: {
  job: Job;
  sectionId: number;
  locked: boolean;
  onSaved: (job: Job) => void;
  onError: (err: unknown) => void;
}) {
  const showInhouse = (job.inhouseMethod ?? "hour") === "hour";
  const showField = (job.fieldMethod ?? "hour") === "hour";
  const section = (job.sections ?? []).find((row) => row.id === sectionId);
  const [inhouse, setInhouse] = useState(String(section?.inhouseHours ?? 0));
  const [field, setField] = useState(String(section?.fieldHours ?? 0));
  useEffect(() => {
    setInhouse(String(section?.inhouseHours ?? 0));
    setField(String(section?.fieldHours ?? 0));
  }, [section?.inhouseHours, section?.fieldHours]);
  const save = useMutation({
    mutationFn: (next: { inhouseHours: number; fieldHours: number }) =>
      saveSectionManagementHours({ data: { ref: job.number, id: sectionId, ...next } }),
    onSuccess: (next) => onSaved(next),
    onError,
  });
  if (!showInhouse && !showField) return null;
  function commit(next: { inhouseHours: number; fieldHours: number }) {
    if (locked) return;
    if (next.inhouseHours === (section?.inhouseHours ?? 0) && next.fieldHours === (section?.fieldHours ?? 0)) return;
    save.mutate(next);
  }
  const current = {
    inhouseHours: Number(inhouse) || 0,
    fieldHours: Number(field) || 0,
  };
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 px-2 py-1" data-testid="section-management-hours">
      {showInhouse ? (
        <label className="flex items-center gap-2 text-xs text-fg">
          Inhouse management hours
          <Input
            className="h-7 w-auto max-w-none px-0.5 text-center font-mono text-xs tabular-nums"
            style={{ width: `calc(${sectionHeaderNumberCh(inhouse)}ch + 0.75rem)` }}
            inputMode="decimal"
            aria-label="Inhouse management hours"
            data-testid="section-inhouse-hours"
            value={inhouse}
            disabled={locked}
            onChange={(e) => setInhouse(e.target.value)}
            onBlur={() => commit({ ...current, inhouseHours: Number(inhouse) || 0 })}
          />
        </label>
      ) : null}
      {showField ? (
        <label className="flex items-center gap-2 text-xs text-fg">
          Field management hours
          <Input
            className="h-7 w-auto max-w-none px-0.5 text-center font-mono text-xs tabular-nums"
            style={{ width: `calc(${sectionHeaderNumberCh(field)}ch + 0.75rem)` }}
            inputMode="decimal"
            aria-label="Field management hours"
            data-testid="section-field-hours"
            value={field}
            disabled={locked}
            onChange={(e) => setField(e.target.value)}
            onBlur={() => commit({ ...current, fieldHours: Number(field) || 0 })}
          />
        </label>
      ) : null}
      {save.isPending ? <span className="text-xs text-muted">Saving…</span> : null}
    </div>
  );
}

function SectionMultiplier({
  job,
  sectionId,
  locked,
  onSaved,
  onError,
}: {
  job: Job;
  sectionId: number;
  locked: boolean;
  onSaved: (job: Job) => void;
  onError: (err: unknown) => void;
}) {
  const section = (job.sections ?? []).find((row) => row.id === sectionId);
  const [pct, setPct] = useState(String(section?.businessPct ?? 0));
  const [material, setMaterial] = useState(Boolean(section?.businessMaterial));
  const [labor, setLabor] = useState(Boolean(section?.businessLabor));
  useEffect(() => {
    setPct(String(section?.businessPct ?? 0));
    setMaterial(Boolean(section?.businessMaterial));
    setLabor(Boolean(section?.businessLabor));
  }, [section?.businessPct, section?.businessMaterial, section?.businessLabor]);
  const save = useMutation({
    mutationFn: (next: { businessPct: number; businessMaterial: boolean; businessLabor: boolean }) =>
      saveSectionMultiplier({ data: { ref: job.number, id: sectionId, ...next } }),
    onSuccess: (next) => onSaved(next),
    onError,
  });
  function commit(next: { businessPct: number; businessMaterial: boolean; businessLabor: boolean }) {
    if (locked) return;
    save.mutate(next);
  }
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-1 py-2" data-testid="section-multiplier">
      <span className="shrink-0 whitespace-nowrap text-xs text-muted">{BUSINESS_MULTIPLIER_LABEL}</span>
      <Input
        className="h-7 w-auto max-w-none shrink-0 px-0.5 text-center font-mono text-xs tabular-nums"
        style={{ width: `calc(${sectionHeaderNumberCh(pct)}ch + 0.75rem)` }}
        inputMode="decimal"
        aria-label={`${BUSINESS_MULTIPLIER_LABEL} rate`}
        data-testid="section-business-multiplier"
        value={pct}
        disabled={locked}
        onChange={(e) => setPct(e.target.value)}
        onBlur={() => commit({ businessPct: Number(pct) || 0, businessMaterial: material, businessLabor: labor })}
      />
      <fieldset className="flex flex-wrap items-center gap-3">
        <legend className="sr-only">{BUSINESS_MULTIPLIER_APPLIES}</legend>
        <label className="flex items-center gap-2 text-xs text-fg">
          <input
            type="checkbox"
            className="size-6 accent-primary"
            checked={material}
            disabled={locked}
            onChange={(e) => {
              setMaterial(e.target.checked);
              commit({ businessPct: Number(pct) || 0, businessMaterial: e.target.checked, businessLabor: labor });
            }}
          />
          Material
        </label>
        <label className="flex items-center gap-2 text-xs text-fg">
          <input
            type="checkbox"
            className="size-6 accent-primary"
            checked={labor}
            disabled={locked}
            onChange={(e) => {
              setLabor(e.target.checked);
              commit({ businessPct: Number(pct) || 0, businessMaterial: material, businessLabor: e.target.checked });
            }}
          />
          Labor
        </label>
      </fieldset>
      {save.isPending ? <span className="text-xs text-muted">Saving…</span> : null}
    </div>
  );
}

function SectionBlurb({
  job,
  sectionId,
  sectionName,
  locked,
  lockHint,
  onSaved,
  onError,
}: {
  job: Job;
  sectionId: number;
  sectionName: string;
  locked: boolean;
  lockHint?: string;
  onSaved: (job: Job) => void;
  onError: (err: unknown) => void;
}) {
  const section = (job.sections ?? []).find((row) => row.id === sectionId);
  const savedText = section?.description ?? "";
  const savedRef = useRef(onSaved);
  const errorRef = useRef(onError);
  savedRef.current = onSaved;
  errorRef.current = onError;
  const [text, setText] = useState(savedText);
  const [open, setOpen] = useState(false);
  const [useNotes, setUseNotes] = useState(section?.proposalNotes === true);
  const [printImages, setPrintImages] = useState(section?.printImages === true);
  const [picker, setPicker] = useState(false);
  const caret = useRef(0);
  const sectionSeen = useRef(sectionId);
  if (sectionSeen.current !== sectionId) {
    sectionSeen.current = sectionId;
    setText(savedText);
    setUseNotes(section?.proposalNotes === true);
    setPrintImages(section?.printImages === true);
  }
  const areaRef = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const el = areaRef.current;
    if (!open || !el) return;
    el.style.height = "auto";
    const next = Math.min(18 * 16, Math.max(el.scrollHeight, 6.5 * 16));
    el.style.height = `${next}px`;
  }, [open, text]);
  async function dropImage(file: File) {
    try {
      const body = new FormData();
      body.set("file", file);
      body.set("ref", job.number);
      body.set("name", file.name);
      body.set("defaultSize", "medium");
      body.set("saveToLibrary", "0");
      const saved = await uploadNoteImage({ data: body });
      const next = insertNoteToken(text, caret.current, imageToken(saved.id, "medium", ""));
      caret.current = next.cursor;
      setText(next.text);
    } catch (err) {
      errorRef.current(err);
    }
  }
  const notesFlag = useAutoSave({
    value: useNotes,
    saved: section?.proposalNotes === true,
    enabled: !locked,
    mode: "instant",
    onSave: async (next) => {
      try {
        savedRef.current(await saveSectionProposalNotes({
          data: { ref: job.number, id: sectionId, proposalNotes: next },
        }));
      } catch (err) {
        errorRef.current(err);
        throw err;
      }
    },
  });
  const printFlag = useAutoSave({
    value: printImages,
    saved: section?.printImages === true,
    enabled: !locked,
    mode: "instant",
    onSave: async (next) => {
      try {
        savedRef.current(await saveSectionPrintImages({
          data: { ref: job.number, id: sectionId, printImages: next },
        }));
      } catch (err) {
        errorRef.current(err);
        throw err;
      }
    },
  });
  const descriptionSave = useAutoSave({
    value: text,
    saved: savedText,
    enabled: !locked && open,
    equals: (a, b) => a.trim() === b.trim(),
    onSave: async (next) => {
      try {
        savedRef.current(await saveSectionDescription({
          data: { ref: job.number, id: sectionId, description: next.trim() },
        }));
      } catch (err) {
        errorRef.current(err);
        throw err;
      }
    },
  });
  return (
    <div className="border-b border-border px-3 py-2">
      <div className="flex flex-wrap items-center gap-3">
        <Button
          type="button"
          size="sm"
          variant="secondary"
          aria-expanded={open}
          data-testid="section-description-toggle"
          onClick={() => setOpen((value) => !value)}
        >
          {sectionName} description
        </Button>
        <div
          role="group"
          aria-label="Print options: Notes, Images"
          data-testid="section-print-options"
          className="inline-flex max-w-full flex-wrap items-center gap-x-3 gap-y-1"
        >
          <span className="inline-flex items-center gap-1 text-sm text-muted">
            <Printer className="size-3.5 shrink-0" aria-hidden="true" />
            Print options
          </span>
          <label className="inline-flex items-center gap-1.5 whitespace-nowrap text-sm">
            <input
              type="checkbox"
              className="size-4"
              checked={useNotes}
              disabled={locked}
              data-testid="section-proposal-notes"
              onChange={(event) => setUseNotes(event.target.checked)}
            />
            Notes
          </label>
          <label className="inline-flex items-center gap-1.5 whitespace-nowrap text-sm">
            <input
              type="checkbox"
              className="size-4"
              checked={printImages}
              disabled={locked}
              data-testid="section-print-images"
              onChange={(event) => setPrintImages(event.target.checked)}
            />
            Images
          </label>
          {lockHint ? (
            <span className="text-xs text-muted" data-testid="section-proposal-notes-lock">{lockHint}</span>
          ) : null}
        </div>
        <SaveStatus
          status={notesFlag.status}
          onRetry={notesFlag.retry}
          detail={isProposalLockedError({ message: notesFlag.error ?? "" }) ? PROPOSAL_LOCKED_HINT : null}
        />
        <SaveStatus
          status={printFlag.status}
          onRetry={printFlag.retry}
          detail={isProposalLockedError({ message: printFlag.error ?? "" }) ? PROPOSAL_LOCKED_HINT : null}
        />
      </div>
      <SectionImages job={job} sectionId={sectionId} locked={locked} lockHint={lockHint} />
      {open ? (
        <>
          <textarea
            ref={areaRef}
            id={`section-blurb-${sectionId}`}
            className="note-editor mt-2 rounded-sm border border-border bg-bg px-3 py-2 text-sm text-fg"
            placeholder="Notes for this section. They print under the section name when Notes is on."
            value={text}
            readOnly={locked}
            maxLength={SECTION_DESCRIPTION_MAX}
            rows={4}
            aria-label={`${sectionName} description`}
            data-testid="section-description"
            onChange={(e) => setText(e.target.value)}
            onBlur={descriptionSave.onBlur}
            onSelect={(event) => {
              caret.current = event.currentTarget.selectionStart ?? text.length;
            }}
            onPaste={(event) => {
              const file = [...event.clipboardData.files].find((item) => item.type.startsWith("image/"));
              if (!file || locked) return;
              event.preventDefault();
              void dropImage(file);
            }}
            onDragOver={(event) => event.preventDefault()}
            onDrop={(event) => {
              const file = [...event.dataTransfer.files].find((item) => item.type.startsWith("image/"));
              if (!file || locked) return;
              event.preventDefault();
              void dropImage(file);
            }}
          />
          {locked ? null : (
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <Button
                type="button"
                size="sm"
                variant="secondary"
                data-testid="section-insert-image"
                onClick={() => setPicker(true)}
              >
                Insert image
              </Button>
            </div>
          )}
          <NoteImagePicker
            refId={job.number}
            sectionId={sectionId}
            open={picker}
            onClose={() => setPicker(false)}
            onInline={(token) => {
              const next = insertNoteToken(text, caret.current, token);
              caret.current = next.cursor;
              setText(next.text);
            }}
          />
        </>
      ) : null}
      <SaveStatus status={descriptionSave.status} onRetry={descriptionSave.retry} />
    </div>
  );
}

/** Fits $999,999,999.99 in the number font. The column is this wide and no wider. */
const MONEY_FIT = "$999,999,999.99";

/** Checkbox column. The amount stays in its own column so the flag does not shift the dollars. */
const MISC_FLAG_CELL = "w-px whitespace-nowrap px-1 py-1 text-center";

function MoneyHead({ label, title }: { label: string; title?: string }) {
  return (
    <th className="w-[1%] whitespace-nowrap px-1 py-1 text-right font-medium tracking-normal" title={title}>
      <span className="inline-grid">
        <span className="invisible col-start-1 row-start-1 whitespace-nowrap font-mono text-sm font-normal normal-case tracking-normal" aria-hidden="true">
          {MONEY_FIT}
        </span>
        <span className="col-start-1 row-start-1 self-center text-right">{label}</span>
      </span>
    </th>
  );
}

const popOpenedAt = new WeakMap<HTMLElement, number>();

function placePopover(anchor: HTMLElement, pop: HTMLElement, width: number) {
  placeAnchoredPanel(anchor, pop, width);
}

function onPopoverOpen(anchor: HTMLElement | null, event: ToggleEvent<HTMLDivElement>, width: number) {
  if (event.newState !== "open" || !anchor) return;
  popOpenedAt.set(event.currentTarget, performance.now());
  placePopover(anchor, event.currentTarget, width);
}

function closePopOnScroll(pop: HTMLElement | null, event: Event) {
  if (!pop?.matches(":popover-open")) return;
  const target = event.target instanceof Node ? event.target : null;
  if (target && pop.contains(target)) return;
  const opened = popOpenedAt.get(pop) ?? 0;
  if (performance.now() - opened < 250) return;
  pop.hidePopover();
}

function lineHourTitle(row: LineItem): string {
  const bits = LINE_HOUR_COLUMNS.flatMap((col) => {
    const per = lineHour(row, col.key);
    if (!per) return [];
    return [`${col.header} ${displayHours(per)}`];
  });
  return bits.length ? bits.join(" · ") : "No hours";
}

function HourCell({
  job,
  row,
  hourKey,
  locked,
  wide = false,
  onSaved,
  onError,
}: {
  job: Job;
  row: LineItem;
  hourKey: LineHourKey;
  locked: boolean;
  /** Popover column. The section table keeps a fixed track. */
  wide?: boolean;
  onSaved: (job: Job) => void;
  onError: (err: unknown) => void;
}) {
  const perUnit = lineHour(row, hourKey);
  const [text, setText] = useState(displayHours(perUnit));
  useEffect(() => setText(displayHours(perUnit)), [perUnit]);
  const save = useMutation({
    mutationFn: (next: number) => updateLine({ data: { ref: job.number, id: row.id, [hourKey]: next } }),
    onSuccess: onSaved,
    onError,
  });
  const total = lineHourTotal(row.qty, perUnit);
  const box = wide
    ? "block h-8 w-full min-w-[6.25rem] px-1.5 text-right font-mono text-sm tabular-nums"
    : "mx-auto block h-8 w-[6.25rem] px-1.5 text-right font-mono text-sm tabular-nums";
  if (locked) {
    return (
      <span className={wide ? "block w-full min-w-[6.25rem] px-1.5 text-right font-mono text-sm tabular-nums" : "mx-auto block w-[6.25rem] px-1.5 text-right font-mono text-sm tabular-nums"} title={displayHours(perUnit)}>
        {displayHours(total)}
      </span>
    );
  }
  return (
    <Input
      className={box}
      inputMode="decimal"
      aria-label={`${LINE_HOUR_COLUMNS.find((col) => col.key === hourKey)?.tip} for ${row.description}`}
      title={`Per unit ${displayHours(perUnit)} · line ${displayHours(total)}`}
      value={text}
      onChange={(event) => setText(event.target.value)}
      onBlur={() => {
        const next = Number(text);
        if (!Number.isFinite(next) || next === perUnit) {
          setText(displayHours(perUnit));
          return;
        }
        save.mutate(Math.max(0, next));
      }}
    />
  );
}

/** Short line-table button for the allowances pop-out. */
const LINE_POP_BUTTON = "h-7 rounded-sm border border-border px-1.5 text-xs text-muted hover:text-fg";

/** Money columns share one baseline. The material total keeps hours on the next line. */
const LINE_MONEY_CELL = "w-[1%] whitespace-nowrap px-1 py-1 text-right align-baseline";
const LINE_HOURS_UNDER = "block text-right font-mono text-[10px] tabular-nums text-muted";

function PopAnchor({
  label,
  title,
  popLabel,
  testId,
  popTestId,
  width,
  children,
}: {
  label: string;
  title: string;
  popLabel: string;
  testId: string;
  popTestId: string;
  width: number;
  children: ReactNode;
}) {
  const id = useId().replace(/:/g, "");
  const btn = useRef<HTMLButtonElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  useEffect(() => {
    function onScroll(event: Event) {
      closePopOnScroll(pop.current, event);
    }
    window.addEventListener("scroll", onScroll, true);
    return () => window.removeEventListener("scroll", onScroll, true);
  }, []);
  return (
    <>
      <button
        ref={btn}
        type="button"
        popoverTarget={id}
        className={LINE_POP_BUTTON}
        aria-label={popLabel}
        title={title}
        data-testid={testId}
      >
        {label}
      </button>
      <div
        ref={pop}
        id={id}
        popover="auto"
        role="dialog"
        aria-label={popLabel}
        data-testid={popTestId}
        className="fixed inset-auto m-0 w-auto rounded-md border border-border bg-surface p-2 text-fg shadow-lg"
        onToggle={(event) => onPopoverOpen(btn.current, event, width)}
      >
        {children}
      </div>
    </>
  );
}

type MovedNote = {
  sectionId: number;
  lineId: number;
  sectionNotes: string;
  proposalNotes: boolean;
  lineNotes: string;
  lineDescription: string;
};

function LineNoteEditor({
  job,
  row,
  text,
  onText,
  confirm,
  onConfirm,
  undo,
  onUndo,
  onSaved,
  onError,
}: {
  job: Job;
  row: LineItem;
  text: string;
  onText: (value: string) => void;
  confirm: boolean;
  onConfirm: (value: boolean) => void;
  undo: MovedNote | null;
  onUndo: (value: MovedNote | null) => void;
  onSaved: (job: Job) => void;
  onError: (err: unknown) => void;
}) {
  const areaRef = useRef<HTMLTextAreaElement>(null);
  const caret = useRef(0);
  const [picker, setPicker] = useState(false);
  const saved = row.notes ?? "";
  const save = useAutoSave({
    value: text,
    saved,
    mode: "text",
    onSave: async (next) => {
      try {
        onSaved(await saveLineNotes({ data: { ref: job.number, id: row.id, notes: next } }));
      } catch (err) {
        onError(err);
        throw err;
      }
    },
  });
  useEffect(() => {
    const el = areaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(18 * 16, Math.max(el.scrollHeight, 6.5 * 16))}px`;
  }, [text]);
  const sectionId = row.estimateSectionId;
  return (
    <tr>
      <td colSpan={24} className="bg-bg px-3 py-2">
        <p className="mb-1 text-xs font-medium uppercase tracking-wide text-muted">Line note</p>
        <textarea
          ref={areaRef}
          className="note-editor rounded-sm border border-border bg-surface px-3 py-2 text-sm"
          rows={4}
          value={text}
          aria-label="Line note"
          data-testid="line-note"
          onChange={(event) => onText(event.target.value)}
          onBlur={save.onBlur}
          onSelect={(event) => {
            caret.current = event.currentTarget.selectionStart ?? text.length;
          }}
        />
        <div className="mt-2 flex flex-wrap items-center gap-3">
          <SaveStatus status={save.status} onRetry={save.retry} />
          {sectionId ? (
            <Button type="button" size="sm" variant="secondary" onClick={() => setPicker(true)}>
              Insert image
            </Button>
          ) : null}
          <button
            type="button"
            className="text-sm"
            data-testid="move-line-note"
            disabled={!sectionId}
            onClick={() => onConfirm(true)}
          >
            Move to section notes
          </button>
          {undo ? (
            <button
              type="button"
              className="text-sm"
              data-testid="undo-move-line-note"
              onClick={() => {
                void undoMoveLineNote({ data: { ref: job.number, ...undo } })
                  .then((next) => {
                    onUndo(null);
                    onSaved(next);
                  })
                  .catch(onError);
              }}
            >
              Undo
            </button>
          ) : null}
        </div>
        {confirm ? (
          <div className="mt-2 rounded-sm border border-border bg-surface p-3" role="dialog" aria-label="Move note">
            <p className="text-sm">Move this note onto the section and clear it on the line?</p>
            <div className="mt-2 flex gap-2">
              <Button
                type="button"
                data-testid="move-line-note-confirm"
                onClick={() => {
                  if (!sectionId) return;
                  void moveLineNoteToSection({ data: { ref: job.number, sectionId, lineId: row.id } })
                    .then((result) => {
                      onConfirm(false);
                      onUndo(result.undo);
                      onText("");
                      onSaved(result.job);
                    })
                    .catch(onError);
                }}
              >
                Move
              </Button>
              <Button type="button" variant="secondary" onClick={() => onConfirm(false)}>Cancel</Button>
            </div>
          </div>
        ) : null}
        {sectionId ? (
          <NoteImagePicker
            refId={job.number}
            sectionId={sectionId}
            open={picker}
            onClose={() => setPicker(false)}
            onInline={(token) => {
              const next = insertNoteToken(text, caret.current, token);
              caret.current = next.cursor;
              onText(next.text);
            }}
          />
        ) : null}
      </td>
    </tr>
  );
}

function SectionLine({
  job,
  row,
  locked,
  showAll,
  canEditMisc,
  assemblyPartNumbers,
  onSaved,
  onError,
  lineGroup = "",
  dragging = false,
  place = null,
  onReorderDown,
  onReorderKey,
}: {
  job: Job;
  row: LineItem;
  locked: boolean;
  showAll: boolean;
  canEditMisc: boolean;
  assemblyPartNumbers: readonly string[];
  onSaved: (job: Job) => void;
  onError: (err: unknown) => void;
  lineGroup?: string;
  dragging?: boolean;
  place?: "before" | "after" | null;
  onReorderDown?: (event: PointerEvent<HTMLButtonElement>) => void;
  onReorderKey?: (event: KeyboardEvent<HTMLButtonElement>) => void;
}) {
  const qc = useQueryClient();
  const [qty, setQty] = useState(String(row.qty));
  const [hint, setHint] = useState("");
  const [open, setOpen] = useState(false);
  const [notesOpen, setNotesOpen] = useState(false);
  const [lineNotes, setLineNotes] = useState(row.notes ?? "");
  const [confirmMove, setConfirmMove] = useState(false);
  const [undo, setUndo] = useState<MovedNote | null>(null);
  useEffect(() => setLineNotes(row.notes ?? ""), [row.notes]);
  const qtyHintId = useId();
  const partsId = useId().replace(/:/g, "");
  const isAssembly = lineOpensAssembly({
    partNumber: row.partNumber,
    miscBase: row.miscBase,
    assemblyPartNumbers,
  });
  const deletePopId = useId().replace(/:/g, "");
  const deleteBtn = useRef<HTMLButtonElement>(null);
  const deletePop = useRef<HTMLDivElement>(null);
  useEffect(() => {
    setQty(String(row.qty));
    setHint("");
  }, [row.qty]);
  useEffect(() => {
    function onScroll(event: Event) {
      closePopOnScroll(deletePop.current, event);
    }
    window.addEventListener("scroll", onScroll, true);
    return () => window.removeEventListener("scroll", onScroll, true);
  }, []);
  const save = useMutation({
    mutationFn: (next: number) => updateLine({ data: { ref: job.number, id: row.id, qty: next } }),
    onSuccess: onSaved,
    onError,
  });
  const miscSave = useMutation({
    mutationFn: (next: boolean) => updateLine({ data: { ref: job.number, id: row.id, miscApplies: next } }),
    onSuccess: onSaved,
    onError,
  });
  const childrenQ = useQuery({
    queryKey: ["line-assembly", job.number, row.id],
    queryFn: () => lineAssemblyChildren({ data: { ref: job.number, lineId: row.id } }),
    enabled: open && isAssembly,
  });
  const blockMisc = useMutation({
    mutationFn: (input: { blockId: number; mode: "shop" | "zero" | "rate"; pct: number | null }) =>
      setAssemblyBlockMisc({ data: input }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["job", job.number] });
      void qc.invalidateQueries({ queryKey: ["line-assembly", job.number] });
    },
    onError,
  });
  const del = useMutation({
    mutationFn: () => deleteLine({ data: { ref: job.number, id: row.id } }),
    onSuccess: onSaved,
    onError,
  });
  function commit() {
    const issue = sectionLineQtyIssue(qty, row.qty);
    if (issue) {
      setHint(issue);
      setQty(String(row.qty));
      return;
    }
    setHint("");
    const next = parseQty(qty);
    if (next == null || next === row.qty) {
      setQty(String(row.qty));
      return;
    }
    save.mutate(next);
  }
  const priced = linePartsLabor(row, job.hourRates ?? ZERO_HOUR_RATES, job.hourAdjustments ?? ZERO_HOUR_ADJUSTMENTS);
  const marked = lineMarkups(job, row);
  const materialLine = groupOf(row.section) === "Material";
  return (
    <>
    <tr
      className={cn("border-b border-border", reorderMark(place, dragging))}
      data-testid="section-line"
      data-reorder-group={lineGroup || undefined}
      data-reorder-id={lineGroup ? String(row.id) : undefined}
    >
      <td className="w-[1%] whitespace-nowrap px-1 py-1 text-center">
        {lineGroup && onReorderDown && onReorderKey ? (
          <ReorderGrip
            label={row.description || row.partNumber || "line"}
            onPointerDown={onReorderDown}
            onKeyDown={onReorderKey}
          />
        ) : null}
        {locked ? null : (
          <>
            <button
              ref={deleteBtn}
              type="button"
              popoverTarget={deletePopId}
              className="inline-flex h-7 w-7 items-center justify-center rounded-sm text-muted hover:text-danger"
              aria-label="Delete line"
              title="Delete line"
              data-testid="section-line-delete"
            >
              <Trash2 className="size-3.5" aria-hidden />
            </button>
            <div
              ref={deletePop}
              id={deletePopId}
              popover="auto"
              role="dialog"
              aria-label="Delete line"
              className="fixed inset-auto m-0 w-auto rounded-md border border-border bg-surface p-2 text-fg shadow-lg"
              onToggle={(event) => onPopoverOpen(deleteBtn.current, event, 148)}
            >
              <p className="mb-1 text-[10px] text-muted">Delete line?</p>
              <span className="inline-flex gap-2">
                <button
                  type="button"
                  className="text-xs text-danger"
                  data-testid="section-line-delete-confirm"
                  disabled={del.isPending}
                  onClick={() => del.mutate()}
                >
                  Delete
                </button>
                <button type="button" className="text-xs text-muted" onClick={() => deletePop.current?.hidePopover()}>
                  Cancel
                </button>
              </span>
            </div>
          </>
        )}
      </td>
      <td className="max-w-[5.5rem] truncate px-2 py-1 text-xs text-muted" title={bucketOf(row.section)}>{bucketOf(row.section)}</td>
      <td className="max-w-[7rem] truncate px-2 py-1 font-mono text-xs text-muted" title={row.partNumber || undefined}>{row.partNumber || ""}</td>
      <td className="max-w-0 px-2 py-1" title={row.description}>
        <span className="flex min-w-0 items-center gap-1">
          {isAssembly ? (
            <AssemblyExpandButton
              open={open}
              controls={partsId}
              label={row.description || row.partNumber || "assembly"}
              onToggle={() => setOpen((on) => !on)}
            />
          ) : null}
          <span className="truncate">{row.description}</span>
          {locked ? null : (
            <button
              type="button"
              className="shrink-0 text-xs text-muted underline-offset-2 hover:underline"
              data-testid="line-notes-open"
              onClick={() => setNotesOpen((value) => !value)}
            >
              Notes
            </button>
          )}
        </span>
      </td>
      <td className="w-[1%] whitespace-nowrap px-1 py-1 text-right">
        {locked ? (
          <span className="inline-block text-right font-mono tabular-nums">{row.qty}</span>
        ) : (
          <Input
            className="h-7 w-auto max-w-none px-1 text-right font-mono text-sm tabular-nums"
            style={{ width: `calc(${sectionLineQtyCh(qty)}ch + 0.75rem)` }}
            inputMode="decimal"
            max={row.qty > SECTION_LINE_QTY_MAX ? undefined : SECTION_LINE_QTY_MAX}
            aria-label={`Quantity for ${row.description}`}
            aria-invalid={hint ? true : undefined}
            aria-describedby={hint ? qtyHintId : undefined}
            data-testid="section-line-qty"
            value={qty}
            onChange={(event) => {
              const next = event.target.value;
              if (sectionLineQtyBlocked(next, row.qty)) {
                setHint(SECTION_LINE_QTY_HINT);
                return;
              }
              setHint("");
              setQty(next);
            }}
            onBlur={commit}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                (event.target as HTMLInputElement).blur();
              }
              if (event.key === "Escape") {
                setHint("");
                setQty(String(row.qty));
              }
            }}
          />
        )}
      </td>
      <td className="w-[1%] whitespace-nowrap px-1 py-1 text-center text-muted">{row.unit}</td>
      <td className={LINE_MONEY_CELL}>
        <RevealMoney screen={120} amount={row.unitCost} />
      </td>
      <td className={LINE_MONEY_CELL} data-testid="section-line-matl" title="Unit total">
        <RevealMoney screen={120} amount={row.qty * row.unitCost} />
        <span className={LINE_HOURS_UNDER} data-testid="section-line-hours" title={lineHourTitle(row)}>
          {displayHours(shownLineHours(row))} hrs
        </span>
      </td>
      {showAll ? (
        LINE_HOUR_COLUMNS.map((col) => (
          <td key={col.key} className="w-[1%] whitespace-nowrap px-1 py-1">
            <HourCell job={job} row={row} hourKey={col.key} locked={locked} onSaved={onSaved} onError={onError} />
          </td>
        ))
      ) : null}
      <td className={LINE_MONEY_CELL} data-testid="section-line-parts-labor" title={missingRateNote(priced.missing) || PARTS_LABOR_NOTE}>
        <RevealMoney screen={120} amount={priced.total} />
      </td>
      <td className={LINE_MONEY_CELL} data-testid="section-line-mu" title="Markup on cost plus MISC">
        <RevealMoney screen={120} amount={marked.mu} />
      </td>
      <td className="w-[1%] whitespace-nowrap px-1 py-1 text-center align-baseline">
        <PopAnchor
          label="…"
          title="Unit total, hours, miscellaneous allowance, and business multiplier"
          popLabel={`Line amounts for ${row.description}`}
          testId="section-line-allowances"
          popTestId="section-line-allowances-pop"
          width={304}
        >
          <div data-testid="section-line-material" className="mb-2 border-b border-border pb-2">
            <p className="mb-1 text-[10px] font-medium uppercase tracking-wide text-muted">Unit total</p>
            <p className="mb-2 text-right">
              <RevealMoney screen={120} amount={row.qty * row.unitCost} />
            </p>
            <LineHourEditor job={job} row={row} locked={locked} onSaved={onSaved} onError={onError} />
          </div>
          <div className="grid grid-cols-[auto_auto_minmax(6.25rem,1fr)] items-center gap-x-3 gap-y-1">
            <span className="text-xs text-muted">MISC</span>
            <span className={MISC_FLAG_CELL}>
              {materialLine ? (
                <input
                  type="checkbox"
                  className="size-4 accent-primary"
                  checked={row.miscApplies === true}
                  disabled={locked || miscSave.isPending || !canEditMisc || row.miscBase != null}
                  title={
                    row.miscBase != null
                      ? "MISC on this assembly follows its parts."
                      : canEditMisc
                        ? "Miscellaneous allowance"
                        : MISC_FLAG_RANK_DENIED
                  }
                  aria-label={`MISC for ${row.description}`}
                  data-testid="section-line-misc-applies"
                  onChange={(event) => miscSave.mutate(event.target.checked)}
                />
              ) : (
                <span className="inline-block w-4" aria-hidden="true" />
              )}
            </span>
            <span className="text-right" data-testid="section-line-misc" title="Miscellaneous allowance">
              <RevealMoney screen={120} amount={marked.misc} />
            </span>
            <span className="text-xs text-muted">BM</span>
            <span className={MISC_FLAG_CELL}>
              <span className="inline-block w-4" aria-hidden="true" />
            </span>
            <span className="text-right" data-testid="section-line-bm" title="Business multiplier">
              <RevealMoney screen={120} amount={marked.bm} />
            </span>
          </div>
        </PopAnchor>
      </td>
      <td className={LINE_MONEY_CELL} data-testid="section-line-total" title="Line total">
        <RevealMoney screen={120} amount={marked.total} />
      </td>
    </tr>
    {open && isAssembly ? (
      <tr>
        <td colSpan={24} className="bg-bg px-3 py-2">
          {childrenQ.isLoading ? (
            <p className="text-xs text-muted">Loading parts…</p>
          ) : childrenQ.isError ? (
            <p className="text-xs text-danger">Could not load parts.</p>
          ) : (
            <AssemblyChildRows
              panelId={partsId}
              lineQty={row.qty}
              unitCost={row.unitCost}
              shopPct={job.miscPct ?? 0}
              members={childrenQ.data?.members ?? []}
              canEdit={canEditMisc && !locked}
              pending={blockMisc.isPending}
              onBlock={(blockId, mode, pct) => blockMisc.mutate({ blockId, mode, pct })}
              status={
                <MutationStatus
                  pending={blockMisc.isPending}
                  error={blockMisc.isError}
                  success={blockMisc.isSuccess}
                  onRetry={() => {
                    const last = blockMisc.variables;
                    if (last) blockMisc.mutate(last);
                  }}
                />
              }
            />
          )}
        </td>
      </tr>
    ) : null}
    {notesOpen && !locked ? (
      <LineNoteEditor
        job={job}
        row={row}
        text={lineNotes}
        onText={setLineNotes}
        confirm={confirmMove}
        onConfirm={setConfirmMove}
        undo={undo}
        onUndo={setUndo}
        onSaved={onSaved}
        onError={onError}
      />
    ) : null}
    {hint ? (
      <tr>
        <td colSpan={24} id={qtyHintId} className="px-2 pb-1 text-[10px] text-danger" data-testid="section-line-qty-hint">
          {hint}
        </td>
      </tr>
    ) : null}
    </>
  );
}

function onSectionLineScrollKey(event: KeyboardEvent<HTMLDivElement>) {
  if (event.target !== event.currentTarget) return;
  if (event.altKey || event.metaKey || event.ctrlKey) return;
  const step = sectionLineScrollStep(event.key, event.shiftKey, event.currentTarget);
  if (!step) return;
  event.preventDefault();
  if (step === "start") {
    event.currentTarget.scrollTo({ top: 0, left: 0 });
    return;
  }
  if (step === "end") {
    event.currentTarget.scrollTo({ top: event.currentTarget.scrollHeight, left: event.currentTarget.scrollWidth });
    return;
  }
  event.currentTarget.scrollBy(step);
}

function SectionTable({
  job,
  sectionId,
  items,
  name,
  amount,
  share = 0,
  locked,
  canEditMisc,
  assemblyPartNumbers,
  onSaved,
  onError,
}: {
  job: Job;
  sectionId: number;
  items: LineItem[];
  name: string;
  amount: number;
  share?: number;
  locked: boolean;
  canEditMisc: boolean;
  assemblyPartNumbers: readonly string[];
  onSaved: (job: Job) => void;
  onError: (err: unknown) => void;
}) {
  const [showAll, setShowAll] = useState(false);
  const [localItems, setLocalItems] = useState<LineItem[] | null>(null);
  const shownItems = localItems ?? items;
  const lineReorder = useMutation({
    mutationFn: (input: { ids: number[]; expected: number[] }) =>
      reorderEstimateLines({ data: { ref: job.number, sectionId, ids: input.ids, expected: input.expected } }),
    onSuccess: (next) => {
      setLocalItems(null);
      onSaved(next);
    },
    onError: (err) => {
      setLocalItems(null);
      onError(err);
    },
  });
  const lineGroup = `section-lines-${sectionId}`;
  const lineDrag = useReorderDrag((movingId, overId, place) => {
    if (lineReorder.isPending) return;
    const expected = items.map((row) => row.id);
    const next = dropIndex(expected, movingId, overId, place);
    if (!next) return;
    const byId = new Map(items.map((row) => [row.id, row]));
    setLocalItems(next.flatMap((id) => {
      const row = byId.get(id);
      return row ? [row] : [];
    }));
    lineReorder.mutate({ ids: next, expected });
  });
  const scrollRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const sync = () => {
      const overflows = el.scrollHeight > el.clientHeight + 1 || el.scrollWidth > el.clientWidth + 1;
      el.style.overscrollBehavior = sectionLineOverscroll(overflows);
    };
    sync();
    const observer = new ResizeObserver(sync);
    observer.observe(el);
    const table = el.querySelector("table");
    if (table) observer.observe(table);
    return () => observer.disconnect();
  }, [items, showAll]);
  const columns = showAll ? LINE_HOUR_COLUMNS : [];
  const partsLabor = partsLaborFor(items, job);
  const marked = sectionMarkups(job, items);
  const pricedTotal = money(partsLabor.total + marked.mu + marked.misc + marked.bm + share);
  const hidden = LINE_HOUR_COLUMNS.length - visibleLineHourColumns(items, false).length;
  if (!items.length) return <p className="px-3 py-2 text-sm text-muted">No lines in {name} yet.</p>;
  return (
    <div>
      <div className="flex items-center justify-end gap-2 px-2 pt-1">
        <SaveStatus
          status={phaseFromFlags({
            pending: lineReorder.isPending,
            error: lineReorder.isError,
            success: lineReorder.isSuccess && !lineReorder.isPending,
          })}
          onRetry={() => {
            if (lineReorder.variables) lineReorder.mutate(lineReorder.variables);
          }}
        />
        <button
          type="button"
          className="text-xs text-muted hover:text-fg"
          data-testid="section-hours-toggle"
          aria-pressed={showAll}
          onClick={() => setShowAll((on) => !on)}
        >
          {showAll ? "Hide hours" : hidden > 0 ? `Show all hours (${hidden} zero)` : "Show all hours"}
        </button>
      </div>
      <div
        ref={scrollRef}
        className="section-line-scroll max-w-full"
        data-reorder-scroll={lineGroup}
        data-testid="section-line-scroll"
        tabIndex={0}
        role="region"
        aria-label={`${name} lines`}
        onKeyDown={onSectionLineScrollKey}
      >
      <table className="w-full table-auto border-collapse text-sm" data-testid="section-line-table">
        <thead>
          <tr className="text-[10px] uppercase tracking-wide text-muted">
            <th className="w-[1%] px-1 py-1"><span className="sr-only">Delete</span></th>
            <th className="w-[1%] max-w-[5.5rem] px-2 py-1 text-left font-medium">Category</th>
            <th className="w-[1%] max-w-[7rem] px-2 py-1 text-left font-medium">Part</th>
            <th className="w-full min-w-[16rem] px-2 py-1 text-left font-medium">Description</th>
            <th className="w-[1%] whitespace-nowrap px-1 py-1 text-center font-medium tracking-normal">Qty</th>
            <th className="w-[1%] whitespace-nowrap px-1 py-1 text-center font-medium tracking-normal">Unit</th>
            <MoneyHead label="Cost" />
            <MoneyHead label="UNIT TOTAL" title="Unit total and hours" />
            {columns.map((col) => (
              <th key={col.key} className="w-[1%] whitespace-nowrap px-1 py-1 text-center font-medium tracking-normal" title={col.tip}>
                {col.header}
              </th>
            ))}
            <MoneyHead label="Parts & labor" title="Parts and labor subtotal" />
            <MoneyHead label="MU" title="Markup on cost plus MISC" />
            <th className="w-[1%] whitespace-nowrap px-1 py-1 text-center font-medium tracking-normal">
              <span className="sr-only">Allowances</span>
            </th>
            <MoneyHead label="Total" title="Line total" />
          </tr>
        </thead>
        <tbody>
          {shownItems.map((row) => (
            <SectionLine
              key={row.id}
              job={job}
              row={row}
              locked={locked}
              showAll={showAll}
              canEditMisc={canEditMisc}
              assemblyPartNumbers={assemblyPartNumbers}
              onSaved={onSaved}
              onError={onError}
              lineGroup={sectionId > 0 && !locked ? lineGroup : ""}
              dragging={lineDrag.draggingId === row.id}
              place={lineDrag.placeFor(row.id)}
              onReorderKey={(event) => {
                if (event.key !== "ArrowUp" && event.key !== "ArrowDown" || lineReorder.isPending) return;
                event.preventDefault();
                const expected = items.map((item) => item.id);
                const next = moveBy(expected, row.id, event.key === "ArrowUp" ? -1 : 1);
                if (!next) return;
                const byId = new Map(items.map((item) => [item.id, item]));
                setLocalItems(next.flatMap((id) => {
                  const line = byId.get(id);
                  return line ? [line] : [];
                }));
                lineReorder.mutate({ ids: next, expected });
              }}
              onReorderDown={(event) => lineDrag.begin(event, row.id, row.description || row.partNumber || "line", lineGroup)}
            />
          ))}
          <tr>
            <td className="px-2 py-1 text-xs text-muted" colSpan={7}>{name} subtotal</td>
            <td className={LINE_MONEY_CELL} data-testid="section-matl-total">
              <RevealMoney screen={120} amount={amount} />
              <span className={LINE_HOURS_UNDER} data-testid="section-hours-total" title="Hours in this section">
                {displayHours(shownSectionHours(items))} hrs
              </span>
            </td>
            {columns.map((col) => (
              <td key={col.key} className="w-[1%] whitespace-nowrap px-1 py-1 text-right font-mono text-xs tabular-nums" title={col.tip}>
                {displayHours(sectionHourTotal(items, col.key))}
              </td>
            ))}
            <td className={LINE_MONEY_CELL} data-testid="section-parts-labor-row" title={missingRateNote(partsLabor.missing) || PARTS_LABOR_NOTE}>
              <RevealMoney screen={120} amount={partsLabor.total} />
            </td>
            <td className={LINE_MONEY_CELL} data-testid="section-mu-total" title="Profit margin">
              <RevealMoney screen={120} amount={marked.mu} />
            </td>
            <td className="w-[1%] whitespace-nowrap px-1 py-1 text-center align-top">
              <PopAnchor
                label="…"
                title="Miscellaneous allowance and business multiplier"
                popLabel={`Allowances for ${name}`}
                testId="section-allowances"
                popTestId="section-allowances-pop"
                width={304}
              >
                <div className="grid grid-cols-[auto_auto_minmax(6.25rem,1fr)] items-center gap-x-3 gap-y-1">
                  <span className="text-xs text-muted">MISC</span>
                  <span className={MISC_FLAG_CELL}>
                    <span className="inline-block w-4" aria-hidden="true" />
                  </span>
                  <span className="text-right" data-testid="section-misc-total" title="Miscellaneous allowance">
                    <RevealMoney screen={120} amount={marked.misc} />
                  </span>
                  <span className="text-xs text-muted">BM</span>
                  <span className={MISC_FLAG_CELL}>
                    <span className="inline-block w-4" aria-hidden="true" />
                  </span>
                  <span className="text-right" data-testid="section-bm-total" title="Business multiplier">
                    <RevealMoney screen={120} amount={marked.bm} />
                  </span>
                </div>
              </PopAnchor>
            </td>
            <td className={LINE_MONEY_CELL} data-testid="section-priced-total" title={share > 0 ? "Includes project and field costs" : "Line total"}>
              <RevealMoney screen={120} amount={pricedTotal} />
            </td>
          </tr>
        </tbody>
      </table>
      </div>
      <ReorderGhost drag={lineDrag.drag} />
    </div>
  );
}

function LineHourEditor({
  job,
  row,
  locked,
  onSaved,
  onError,
}: {
  job: Job;
  row: LineItem;
  locked: boolean;
  onSaved: (job: Job) => void;
  onError: (err: unknown) => void;
}) {
  return (
    <div>
      <p className="mb-1 text-[10px] font-medium uppercase tracking-wide text-muted">Hours</p>
      <ul className="grid gap-y-1">
        {LINE_HOUR_COLUMNS.map((col) => (
          <li key={col.key} className="grid grid-cols-[5.75rem_minmax(6.25rem,1fr)] items-center gap-x-3">
            <span className="whitespace-nowrap text-xs text-muted" title={col.tip}>{col.header}</span>
            <HourCell wide job={job} row={row} hourKey={col.key} locked={locked} onSaved={onSaved} onError={onError} />
          </li>
        ))}
      </ul>
      <p className="mt-2 text-[10px] text-muted">Changes this estimate line only.</p>
    </div>
  );
}
