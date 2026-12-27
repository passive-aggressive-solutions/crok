import { useMutation } from "@tanstack/react-query";
import { Plus, Trash2 } from "lucide-react";
import { useMemo, useState, type KeyboardEvent } from "react";
import { dialogHost } from "@/lib/ui/pane-frame";
import { createPortal } from "react-dom";
import { MajorStepUp } from "@/components/major-step-up";
import { majorCommitNote } from "@/lib/auth/mfa-methods-core";
import { Button } from "@/components/ui/button";
import { Input, Textarea } from "@/components/ui/input";
import {
  addEstimateSection,
  addEstimateSections,
  removeEstimateSection,
  renameEstimateSection,
  reorderEstimateSections,
} from "@/lib/estimate-sections";
import {
  canEditEstimateSections,
  defaultDroppedLines,
  linesHeldBySection,
  focusEstimateSection,
  moveSection,
  orderKeepsLocks,
  orderedSections,
  parseSectionPaste,
  sectionPasteSelection,
  sectionRemoveConfirmed,
  sectionRemovePlan,
  sectionRemoveReady,
  togglePasteLine,
} from "@/lib/estimate-sections-core";
import { useMyAccess } from "@/lib/use-access";
import { cn } from "@/lib/cn";
import type { Job } from "@/lib/types";

export function SectionTabs({
  job,
  sectionId,
  onSelect,
  onSaved,
  onError,
}: {
  job: Job;
  sectionId: number | "";
  onSelect: (id: number) => void;
  onSaved: (job: Job) => void;
  onError: (message: string) => void;
}) {
  const sections = orderedSections(job.sections ?? []);
  const [dragging, setDragging] = useState<number | null>(null);
  const [dragNote, setDragNote] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState("");
  const [renaming, setRenaming] = useState<number | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [removing, setRemoving] = useState<number | null>(null);
  const [pasting, setPasting] = useState(false);
  const me = useMyAccess();
  const canEdit = canEditEstimateSections(me);

  function selectSection(id: number) {
    onSelect(id);
    // Display order only. Dragging a tab is what saves a new section order.
    focusEstimateSection(id);
  }

  const reorder = useMutation({
    mutationFn: (input: { ids: number[]; expected: number[] }) =>
      reorderEstimateSections({ data: { ref: job.number, ids: input.ids, expected: input.expected } }),
    onSuccess: onSaved,
    onError: (err) => onError(err instanceof Error ? err.message : "Could not reorder sections"),
  });
  const add = useMutation({
    mutationFn: (name: string) => addEstimateSection({ data: { ref: job.number, name } }),
    onSuccess: (next) => {
      onSaved(next);
      const previous = new Set((job.sections ?? []).map((section) => section.id));
      const created = (next.sections ?? []).find((section) => !previous.has(section.id));
      if (created) selectSection(created.id);
      setAdding(false);
      setDraft("");
    },
    onError: (err) => onError(err instanceof Error ? err.message : "Could not add the section"),
  });
  const several = useMutation({
    mutationFn: (names: string[]) => addEstimateSections({ data: { ref: job.number, names } }),
    onSuccess: (next) => {
      onSaved(next);
      const previous = new Set((job.sections ?? []).map((section) => section.id));
      const created = orderedSections(next.sections ?? []).find((section) => !previous.has(section.id));
      if (created) selectSection(created.id);
      setPasting(false);
    },
    onError: (err) => onError(err instanceof Error ? err.message : "Could not add the sections"),
  });
  const rename = useMutation({
    mutationFn: (input: { id: number; name: string }) => renameEstimateSection({ data: { ref: job.number, ...input } }),
    onSuccess: (next) => {
      onSaved(next);
      setRenaming(null);
    },
    onError: (err) => onError(err instanceof Error ? err.message : "Could not rename the section"),
  });

  const selectedIndex = sections.findIndex((section) => section.id === sectionId);
  const selectedSection = selectedIndex >= 0 ? sections[selectedIndex] : null;

  function applyOrder(next: number[] | null) {
    if (!next) return;
    if (!orderKeepsLocks(sections, next)) {
      setDragNote("A locked section stays where it is.");
      return;
    }
    setDragNote(null);
    reorder.mutate({ ids: next, expected: sections.map((row) => row.id) });
  }

  function onTabKey(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    if (event.key !== "ArrowRight" && event.key !== "ArrowLeft" && event.key !== "Home" && event.key !== "End") return;
    event.preventDefault();
    const nextIndex =
      event.key === "Home"
        ? 0
        : event.key === "End"
          ? sections.length - 1
          : event.key === "ArrowRight"
            ? Math.min(sections.length - 1, index + 1)
            : Math.max(0, index - 1);
    const next = sections[nextIndex];
    if (!next) return;
    selectSection(next.id);
    document.getElementById(`section-tab-${next.id}`)?.focus();
  }

  return (
    <div className="rounded-lg border border-border bg-surface px-2 py-2">
      <div className="flex items-center gap-2">
        <p className="text-xs font-medium uppercase tracking-wide text-muted">Section</p>
        <div className="flex items-center gap-0.5">
          {canEdit && selectedSection ? (
            <button
              type="button"
              className="inline-flex h-6 w-6 items-center justify-center rounded-sm text-muted hover:bg-raised hover:text-danger"
              data-testid="section-delete"
              aria-label="Delete section"
              title="Delete section"
              onClick={() => setRemoving(selectedSection.id)}
            >
              <Trash2 className="size-3.5" aria-hidden />
            </button>
          ) : null}
          <button
            type="button"
            className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-sm border border-border bg-raised text-fg hover:border-fg"
            aria-label="Add section"
            title="Add section"
            aria-expanded={adding}
            data-testid="add-section-tab"
            onClick={() => setAdding(true)}
          >
            <Plus className="size-3.5" aria-hidden />
          </button>
        </div>
      </div>
      <div data-testid="line-section" className="mt-1 flex flex-wrap items-end gap-1">
        <div
          role="tablist"
          aria-label="Section"
          className="flex min-w-0 max-w-full flex-1 flex-wrap items-end gap-1"
        >
        {sections.map((section, index) => {
          const selected = sectionId === section.id;
          return (
            <div key={section.id} className="inline-flex items-stretch">
              {renaming === section.id ? (
                <Input
                  autoFocus
                  aria-label={`Rename ${section.name}`}
                  className="h-10 w-40 text-base"
                  value={renameDraft}
                  onChange={(event) => setRenameDraft(event.target.value)}
                  onBlur={() => {
                    if (renameDraft.trim() && renameDraft.trim() !== section.name) rename.mutate({ id: section.id, name: renameDraft });
                    else setRenaming(null);
                  }}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") (event.target as HTMLInputElement).blur();
                    if (event.key === "Escape") setRenaming(null);
                  }}
                />
              ) : (
                <button
                  type="button"
                  role="tab"
                  id={`section-tab-${section.id}`}
                  aria-selected={selected}
                  data-testid="section-tab"
                  draggable={!section.locked}
                  onDragStart={(event) => {
                    if (section.locked) {
                      event.preventDefault();
                      return;
                    }
                    event.dataTransfer.effectAllowed = "move";
                    event.dataTransfer.setData("text/plain", String(section.id));
                    setDragging(section.id);
                  }}
                  onDragEnd={() => setDragging(null)}
                  onDragOver={(event) => event.preventDefault()}
                  onDrop={(event) => {
                    event.preventDefault();
                    const from = Number(event.dataTransfer.getData("text/plain")) || dragging;
                    if (from == null) return;
                    const ids = sections.map((row) => row.id);
                    applyOrder(moveSection(ids, from, ids.indexOf(section.id)));
                    setDragging(null);
                  }}
                  onKeyDown={(event) => onTabKey(event, index)}
                  className={cn(
                    "h-9 whitespace-nowrap rounded-md border px-3 text-xs font-semibold",
                    selected ? "border-fg bg-fg text-bg" : "border-border bg-raised text-fg hover:border-fg",
                  )}
                  onClick={() => selectSection(section.id)}
                  onDoubleClick={() => {
                    if (section.locked) return;
                    setRenameDraft(section.name);
                    setRenaming(section.id);
                  }}
                >
                  {section.name}
                  {section.locked ? <span className="sr-only">, locked</span> : null}
                  {section.isDefault ? <span className="sr-only">, default section</span> : null}
                </button>
              )}
            </div>
          );
        })}
        </div>
        {dragNote ? <p className="w-full text-sm text-danger" role="status" data-testid="section-drag-note">{dragNote}</p> : null}
        {adding ? (
          <div className="inline-flex items-center gap-1">
            <Input
              autoFocus
              aria-label="New section"
              data-testid="estimate-section-name"
              className="h-10 w-44 text-base"
              placeholder="Section name"
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  if (draft.trim()) add.mutate(draft);
                }
                if (event.key === "Escape") {
                  setAdding(false);
                  setDraft("");
                }
              }}
            />
            <Button type="button" size="sm" className="h-10" disabled={!draft.trim() || add.isPending} onClick={() => add.mutate(draft)}>
              Add
            </Button>
            <button
              type="button"
              className="h-10 rounded-md border border-border px-3 text-base font-semibold text-fg hover:border-fg"
              data-testid="add-several-sections"
              onClick={() => {
                setAdding(false);
                setDraft("");
                several.reset();
                setPasting(true);
              }}
            >
              Add several
            </button>
          </div>
        ) : null}
      </div>
      {pasting ? (
        <PasteSectionsDialog
          existingNames={sections.map((section) => section.name)}
          pending={several.isPending}
          serverError={several.isError ? (several.error instanceof Error ? several.error.message : "Could not add the sections") : null}
          onClose={() => {
            if (!several.isPending) setPasting(false);
          }}
          onEdit={() => {
            if (several.isError) several.reset();
          }}
          onAdd={(names) => several.mutate(names)}
        />
      ) : null}
      {removing != null ? (
        <RemoveSectionDialog
          key={removing}
          job={job}
          sectionId={removing}
          onClose={() => setRemoving(null)}
          onSaved={(next) => {
            onSaved(next);
            setRemoving(null);
            if (sectionId === removing) {
              const fallback = (next.sections ?? []).find((section) => section.isDefault) ?? next.sections?.[0];
              if (fallback) selectSection(fallback.id);
            }
          }}
          onError={onError}
        />
      ) : null}
    </div>
  );
}

function PasteSectionsDialog({
  existingNames,
  pending,
  serverError,
  onClose,
  onEdit,
  onAdd,
}: {
  existingNames: string[];
  pending: boolean;
  serverError: string | null;
  onClose: () => void;
  onEdit: () => void;
  onAdd: (names: string[]) => void;
}) {
  const [text, setText] = useState("");
  const [dropped, setDropped] = useState<number[]>([]);
  const preview = useMemo(() => parseSectionPaste(text, existingNames), [text, existingNames]);
  const droppedSet = useMemo(() => new Set(dropped), [dropped]);
  const selection = sectionPasteSelection(preview.lines, droppedSet, preview.overCap);
  const countLabel = `${selection.names.length} ${selection.names.length === 1 ? "section" : "sections"}`;
  const problem = serverError || selection.problem;
  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" role="presentation" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="add-several-title"
        data-testid="add-several-dialog"
        className="flex max-h-[calc(100dvh-2rem)] w-full max-w-lg flex-col overflow-hidden rounded-lg border border-border bg-surface p-4"
        onClick={(event) => event.stopPropagation()}
        onKeyDown={(event) => {
          if (event.key === "Escape") onClose();
        }}
      >
        <h2 id="add-several-title" className="text-sm font-semibold">
          Add several sections
        </h2>
        <p className="mt-1 text-sm text-muted">
          Paste one name per line. Blank lines are skipped. Sections are added, in order, after the ones already here.
        </p>
        <Textarea
          autoFocus
          aria-label="Section names"
          data-testid="section-paste"
          className="mt-3 max-h-36 shrink-0"
          placeholder={"BPC-P10\nBFC-P6"}
          spellCheck={false}
          value={text}
          onChange={(event) => {
            const next = event.target.value;
            setText(next);
            setDropped(defaultDroppedLines(parseSectionPaste(next, existingNames).lines));
            onEdit();
          }}
        />
        <p className="mt-3 text-sm font-medium" data-testid="section-paste-count" role="status">
          {preview.overCap ? `${preview.nonEmpty} names` : countLabel}
        </p>
        <ul className="mt-1 min-h-0 flex-1 overflow-y-auto" data-testid="section-paste-preview">
          {preview.lines.length === 0 ? (
            <li className="py-2 text-sm text-muted">Paste names to see them here.</li>
          ) : (
            preview.lines.map((line) => {
              const isDropped = droppedSet.has(line.sourceLine);
              const flag = line.error
                ? line.error
                : line.duplicate === "existing"
                  ? "Already on this estimate"
                  : line.duplicate === "earlier"
                    ? "Same as an earlier line"
                    : null;
              const shown = line.name.length > 120 ? `${line.name.slice(0, 120)}…` : line.name;
              return (
                <li key={line.sourceLine} className="flex items-start gap-2 border-t border-border py-1" data-testid="section-paste-line">
                  <div className="min-w-0 flex-1">
                    <p className={cn("truncate text-sm", isDropped && "text-muted line-through")}>{shown}</p>
                    {flag ? <p className="text-xs text-danger">{flag}</p> : null}
                  </div>
                  <button
                    type="button"
                    className="h-7 shrink-0 rounded-sm px-2 text-xs text-muted hover:text-fg"
                    disabled={pending}
                    onClick={() => setDropped(togglePasteLine(preview.lines, droppedSet, line.sourceLine, isDropped))}
                  >
                    {isDropped ? "Keep" : "Drop"}
                  </button>
                </li>
              );
            })
          )}
        </ul>
        {problem ? <p className="mt-2 text-sm text-danger">{problem}</p> : null}
        <div className="mt-3 flex shrink-0 gap-2">
          <Button
            type="button"
            size="sm"
            data-testid="section-paste-add"
            disabled={pending || selection.names.length === 0 || selection.problem != null || preview.overCap}
            onClick={() => onAdd(selection.names)}
          >
            {pending ? "Adding…" : selection.names.length ? `Add ${countLabel}` : "Add sections"}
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

function RemoveSectionDialog({
  job,
  sectionId,
  onClose,
  onSaved,
  onError,
}: {
  job: Job;
  sectionId: number;
  onClose: () => void;
  onSaved: (job: Job) => void;
  onError: (message: string) => void;
}) {
  const section = (job.sections ?? []).find((row) => row.id === sectionId);
  const [typed, setTyped] = useState("");
  const [grant, setGrant] = useState<string | null>(null);
  const lineCount = linesHeldBySection(job.items, sectionId);
  const plan = section ? sectionRemovePlan(job.sections ?? [], sectionId, lineCount) : { ok: false as const, error: "Section not found" };
  const needsStep = plan.ok && plan.confirm != null;
  const nameOk = sectionRemoveConfirmed(typed);
  const remove = useMutation({
    mutationFn: () => {
      if (!sectionRemoveReady({ planOk: plan.ok, nameOk, pending: false, needsStep, grant })) {
        throw new Error("Confirm with your sign-in method first. Nothing was changed.");
      }
      return removeEstimateSection({
        data: { ref: job.number, id: sectionId, confirmName: typed, grantId: grant ?? "" },
      });
    },
    onSuccess: (row) => {
      const noted = majorCommitNote(grant, row.proof, "");
      if (!noted.ok) {
        onError(noted.text);
        return;
      }
      onSaved(row.job);
    },
    onError: (err) => onError(err instanceof Error ? err.message : "Could not remove the section"),
  });
  const ready = sectionRemoveReady({
    planOk: plan.ok,
    nameOk,
    pending: remove.isPending,
    needsStep,
    grant,
  });
  if (!section) return null;
  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" role="presentation" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="remove-section-title"
        data-testid="remove-section-dialog"
        data-gamepad-guard="yes"
        className="w-full max-w-md rounded-lg border border-border bg-surface p-4"
        onClick={(event) => event.stopPropagation()}
      >
        <h2 id="remove-section-title" className="text-sm font-semibold">
          Remove {section.name}
        </h2>
        {plan.ok && plan.confirm ? <p className="mt-2 text-sm">{plan.confirm}</p> : null}
        {!plan.ok ? <p className="mt-2 text-sm text-danger">{plan.error}</p> : null}
        <label className="mt-3 block text-xs text-muted" htmlFor="remove-section-name">
          Type YES to remove it
          <Input
            id="remove-section-name"
            className="mt-1 h-8 text-sm"
            data-testid="remove-section-name"
            value={typed}
            autoComplete="off"
            onChange={(event) => setTyped(event.target.value)}
          />
        </label>
        {needsStep ? (
          <div className="mt-3">
            <MajorStepUp
              action="section.remove"
              scope={`${job.id}:${section.id}`}
              onGrant={setGrant}
              idPrefix={`section-remove-${section.id}`}
            />
          </div>
        ) : null}
        <div className="mt-3 flex gap-2">
          <Button
            type="button"
            size="sm"
            variant="danger"
            disabled={!ready}
            onClick={() => {
              if (!ready) return;
              remove.mutate();
            }}
          >
            {remove.isPending ? "Removing…" : "Remove section"}
          </Button>
          <Button type="button" size="sm" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
        </div>
      </div>
    </div>,
    dialogHost() ?? document.body,
  );
}
