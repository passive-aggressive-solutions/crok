import { useEffect, useMemo, useReducer, useRef, useState, type KeyboardEvent as ReactKey, type PointerEvent as ReactPointer } from "react";
import { dialogHost } from "@/lib/ui/pane-frame";
import { createPortal } from "react-dom";
import { AddLineHours } from "@/components/line-items";
import { PartPicker } from "@/components/part-picker";
import { ReorderGhost, ReorderGrip, reorderMark, useReorderDrag } from "@/components/reorder-grip";
import { SaveStatus } from "@/components/save/save-status";
import { StickySaveBar } from "@/components/save/sticky-save-bar";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { adoptBuilderShellLine, saveBuilderShellCopy } from "@/lib/estimate-builder";
import { reorderEstimateLines } from "@/lib/estimate-sections";
import { dropIndex, moveBy, moveContiguous, reorderSubset, sortShellLinesByEstimate, type EstimateLineOrder } from "@/lib/estimate-reorder";
import { addLine } from "@/lib/jobs";
import { phaseFromFlags, type SavePhase } from "@/lib/save-standard";
import type { Job, LineItem } from "@/lib/types";
import type { BuilderItem, BuilderMuscle, BuilderShell } from "@/lib/estimate-builder-core";
import {
  BUILDER_WORKING_COPY_NOTE,
  SHELL_HOUR_FIELDS,
  formatBuilderHours,
  formatBuilderQty,
  groupShellLabor,
  laborTypeLabel,
  prepareShellCopy,
  shellWorkingLines,
  type ShellLaborGroup,
  type ShellWorkingLine,
} from "@/lib/estimate-builder-shell";
import { formatMoney, moneyInput } from "@/lib/money";
import { cn } from "@/lib/cn";
import {
  addLineData,
  emptyMaterialDraft,
  materialAddPayload,
  reduceMaterialDraft,
} from "@/lib/material-draft";
import { lineHoursFromPick } from "@/lib/catalog-line-hours";
import { UNITS } from "@/lib/sections";

type EditLabor = { laborKey: string; label: string; source: "bucket" | "standalone"; hours: string };

type EditLine = {
  draftId: number;
  itemId: number | null;
  catalogId: number | null;
  partNumber: string;
  description: string;
  qty: string;
  unit: string;
  unitCost: string;
  kind: "part" | "labor";
  labor: EditLabor[];
  /** Already written by Add line. The working-copy save leaves it alone. */
  estimateAdded?: boolean;
};

function toEdit(lines: readonly ShellWorkingLine[], nextId: () => number): EditLine[] {
  return lines.map((line) => ({
    draftId: line.itemId ?? nextId(),
    itemId: line.itemId,
    catalogId: line.catalogId ?? null,
    partNumber: line.partNumber,
    description: line.description,
    qty: line.kind === "labor" ? "1" : String(line.qty),
    unit: line.unit || "ea",
    unitCost: moneyInput(line.unitCost),
    kind: line.kind,
    labor: line.labor.map((entry) => ({
      laborKey: entry.laborKey,
      label: entry.label,
      source: entry.source,
      hours: formatBuilderHours(entry.hours),
    })),
  }));
}

function toWorking(line: EditLine): ShellWorkingLine {
  return {
    itemId: line.itemId,
    catalogId: line.catalogId,
    partNumber: line.partNumber,
    description: line.description,
    qty: Number(line.qty),
    unit: line.unit,
    unitCost: Number(line.unitCost),
    kind: line.kind,
    labor: line.labor.map((entry) => ({
      laborKey: entry.laborKey,
      label: entry.label || laborTypeLabel(entry.laborKey),
      source: line.kind === "labor" ? "standalone" : "bucket",
      hours: Number(entry.hours),
    })),
  };
}

function extOf(line: EditLine): number {
  const qty = Number(line.qty);
  const cost = Number(line.unitCost);
  if (!Number.isFinite(qty) || !Number.isFinite(cost)) return 0;
  return Math.round((qty * cost + 1e-9) * 100) / 100;
}

/**
 * Release pointer capture held anywhere on the Builder canvas. Pointer ids are
 * small integers in practice; probing a short range is enough and is a no-op
 * when nothing is captured.
 */
function releaseCanvasPointerCapture() {
  if (typeof document === "undefined") return;
  const nodes = document.querySelectorAll<HTMLElement>(".builder-flow, .builder-flow *");
  for (const node of nodes) {
    if (typeof node.hasPointerCapture !== "function") continue;
    for (let pointerId = 0; pointerId <= 20; pointerId += 1) {
      try {
        if (node.hasPointerCapture(pointerId)) node.releasePointerCapture(pointerId);
      } catch {
        // Ignore: the pointer is gone or the element cannot release it.
      }
    }
  }
}

function problem(err: unknown): string {
  return err instanceof Error && err.message ? err.message : "Couldn't save the shell.";
}

/** Shell contents. Edits save on the Builder working copy. Material Slicer stays read-only. */
export function ShellPopout({
  jobRef,
  shell,
  items,
  muscles,
  editable,
  lineOrder,
  onClose,
  onSaved,
  onLinesOrdered,
}: {
  jobRef: string;
  shell: BuilderShell;
  items: readonly BuilderItem[];
  muscles: readonly BuilderMuscle[];
  editable: boolean;
  lineOrder: readonly EstimateLineOrder[];
  onClose: () => void;
  onSaved: (next: Awaited<ReturnType<typeof saveBuilderShellCopy>>) => void;
  onLinesOrdered: (job: Job) => void;
}) {
  const idRef = useRef(-1);
  const pendingOrder = useRef<number[] | null>(null);
  const nextId = () => {
    idRef.current -= 1;
    return idRef.current;
  };
  const rawLines = useMemo(
    () => shellWorkingLines(shell.id, items, muscles),
    [shell.id, items, muscles],
  );
  const baseline = useMemo(
    () => sortShellLinesByEstimate(rawLines, lineOrder),
    [rawLines, lineOrder],
  );
  const signature = JSON.stringify(rawLines);
  const [sig, setSig] = useState(signature);
  const [lines, setLines] = useState<EditLine[]>(() => toEdit(baseline, nextId));
  const [filter, setFilter] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [askClose, setAskClose] = useState(false);
  const [laborKey, setLaborKey] = useState("eng");
  const [savedOrder, setSavedOrder] = useState(lineOrder);
  const [orderPhase, setOrderPhase] = useState<SavePhase>("idle");
  const [openLabor, setOpenLabor] = useState<ReadonlySet<string>>(new Set());
  const [draft, dispatchDraft] = useReducer(reduceMaterialDraft, undefined, emptyMaterialDraft);
  const [adding, setAdding] = useState(false);
  useEffect(() => {
    setSavedOrder(lineOrder);
  }, [lineOrder]);
  if (sig !== signature) {
    setSig(signature);
    setLines(toEdit(baseline, nextId));
    setError(null);
    setAskClose(false);
  }
  const saved = useMemo(() => toEdit(baseline, () => 0), [baseline]);
  const dirty = copyKey(lines) !== copyKey(saved);
  // The canvas opens this dialog from a pointer gesture. If the canvas (or React
  // Flow's pane) still holds pointer capture, every later pointer event would go
  // to the canvas under the dialog. Drop that capture so the dialog owns the mouse.
  useEffect(() => {
    releaseCanvasPointerCapture();
  }, []);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      if (dirty && editable) setAskClose(true);
      else onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [dirty, editable, onClose]);
  const needle = filter.trim().toLowerCase();
  const visible = lines.filter((line) => {
    if (!needle) return true;
    const hours = line.labor.map((entry) => `${entry.label} ${entry.laborKey}`).join(" ");
    return `${line.partNumber} ${line.description} ${hours}`.toLowerCase().includes(needle);
  });
  const parts = visible.filter((line) => line.kind === "part");
  const hourFields = hourColumns(lines);
  const groups = groupShellLabor(visible.map(toGrouped), { lineOrder: "saved" });
  const shellGroups = groupShellLabor(lines.map(toGrouped));
  const material = lines.filter((line) => line.kind === "part").reduce((sum, line) => sum + extOf(line), 0);

  function applyDraftOrder(nextDraftIds: number[]) {
    pendingOrder.current = nextDraftIds;
    const next = reorderSubset(lines.map((line) => line.draftId), nextDraftIds);
    if (!next) return;
    const byId = new Map(lines.map((line) => [line.draftId, line]));
    const ordered = next.flatMap((id) => {
      const line = byId.get(id);
      return line ? [line] : [];
    });
    const previous = lines;
    setLines(ordered);
    const sectionId = shell.sectionId;
    if (!editable || sectionId == null) return;
    const sectionRows = savedOrder
      .filter((row) => row.sectionId === sectionId)
      .sort((a, b) => a.sortOrder - b.sortOrder || a.lineId - b.lineId);
    const lineOf = new Map(
      sectionRows.flatMap((row) => (row.builderItemId == null ? [] : [[row.builderItemId, row.lineId] as const])),
    );
    const subset: number[] = [];
    for (const line of ordered) {
      if (line.itemId == null) continue;
      const lineId = lineOf.get(line.itemId);
      if (lineId != null) subset.push(lineId);
    }
    const ids = reorderSubset(sectionRows.map((row) => row.lineId), subset);
    if (!ids) return;
    const expected = sectionRows.map((row) => row.lineId);
    setOrderPhase("saving");
    void reorderEstimateLines({ data: { ref: jobRef, sectionId, expected, ids } })
      .then((job) => {
        setSavedOrder((current) => {
          const sort = new Map(ids.map((id, index) => [id, index]));
          return current.map((row) => (sort.has(row.lineId) ? { ...row, sortOrder: sort.get(row.lineId)! } : row));
        });
        setOrderPhase("saved");
        onLinesOrdered(job);
      })
      .catch((err) => {
        setLines(previous);
        setOrderPhase("error");
        setError(problem(err));
      });
  }

  const partGroup = `shell-${shell.id}-parts`;
  function laborGroup(key: string) {
    return `shell-${shell.id}-labor-${key}`;
  }
  function laborDraftIds(key: string): number[] {
    return lines.flatMap((line) => {
      const entry = line.labor.find((row) => row.laborKey === key);
      if (!entry) return [];
      if (line.kind !== "labor" && !(Number(entry.hours) > 0)) return [];
      return [line.draftId];
    });
  }
  function laborBlocks(key: string): number[][] {
    const group = groups.find((row) => row.laborKey === key);
    if (!group) return [];
    return group.rows.map((row) =>
      row.members.flatMap((member) => {
        const line = editLineFor(lines, member.itemId);
        return line ? [line.draftId] : [];
      }),
    );
  }
  function moveShell(group: string, movingId: number, overId: number | null, place: "before" | "after" | "end") {
    if (needle || !editable || overId == null) return;
    if (group === partGroup) {
      const ids = lines.filter((line) => line.kind === "part").map((line) => line.draftId);
      const next = dropIndex(ids, movingId, overId, place === "end" ? "before" : place);
      if (next) applyDraftOrder(next);
      return;
    }
    const key = group.slice(laborGroup("").length);
    const blocks = laborBlocks(key);
    const moving = blocks.find((block) => block.includes(movingId)) ?? [movingId];
    const target = blocks.find((block) => block[0] === overId);
    const anchor = target?.[0] ?? overId;
    const next = moveContiguous(laborDraftIds(key), moving, anchor, place === "end" ? "before" : place);
    if (next) applyDraftOrder(next);
  }
  const shellDrag = useReorderDrag((movingId, overId, place, group) => {
    moveShell(group, movingId, overId, place);
  });

  function requestClose() {
    if (dirty && editable) {
      setAskClose(true);
      return;
    }
    onClose();
  }

  async function save() {
    const prepared = prepareShellCopy(lines.map(toWorking));
    if (!prepared.ok) {
      setError(prepared.error);
      return;
    }
    setPending(true);
    setError(null);
    try {
      const next = await saveBuilderShellCopy({
        data: { ref: jobRef, shellId: shell.id, lines: prepared.lines },
      });
      onSaved(next);
    } catch (err) {
      setError(problem(err));
    } finally {
      setPending(false);
    }
  }

  return createPortal(
    <div
      className="pointer-events-auto fixed inset-0 z-50 flex items-start justify-center overflow-hidden bg-black/50 p-3 sm:p-4"
      role="presentation"
      onClick={requestClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="builder-shell-title"
        data-testid="builder-shell-dialog"
        className="flex max-h-full min-h-0 w-full max-w-6xl flex-col overflow-hidden rounded-xl border border-border bg-surface outline-none"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex items-start gap-2 border-b border-border px-4 py-3">
          <div className="min-w-0 flex-1">
            <p className="text-[10px] uppercase tracking-wide text-muted">Shell</p>
            <h2 id="builder-shell-title" className="truncate font-display text-lg font-semibold tracking-tight">
              {shell.name}
            </h2>
          </div>
          <Button type="button" variant="secondary" size="sm" onClick={requestClose}>
            Close
          </Button>
        </div>
        <p className="px-4 pt-2 text-xs text-muted" data-testid="builder-shell-working-copy">
          {BUILDER_WORKING_COPY_NOTE}
          {editable ? " Add part writes a line on this shell's section." : " This estimate is view only."}
        </p>
        {askClose ? (
          <div className="flex flex-wrap items-center gap-2 px-4 pt-2 text-xs">
            <span>Discard unsaved changes?</span>
            <Button type="button" size="sm" variant="secondary" onClick={onClose}>
              Discard
            </Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => setAskClose(false)}>
              Keep editing
            </Button>
          </div>
        ) : null}
        <div className="px-4 py-2">
          <Input
            autoFocus
            className="h-8 max-w-xs text-sm"
            placeholder="Filter parts and labor"
            aria-label="Filter shell"
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
          />
        </div>
        {editable ? (
          <form
            className="border-b border-border px-4 py-2"
            data-testid="builder-shell-add-part"
            onSubmit={(event) => {
              event.preventDefault();
              void submitAdd();
            }}
          >
            <PartPicker
              section="Material"
              partNumber={draft.part}
              description={draft.desc}
              inputClassName="h-8 min-h-8"
              lockHeight
              aside={
                <Button type="submit" size="sm" data-testid="builder-add-part" disabled={adding || shell.sectionId == null || !draft.desc.trim()}>
                  {adding ? "Adding…" : "Add part"}
                </Button>
              }
              fields={
                <div className="flex min-w-[16rem] flex-1 flex-col gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <Input
                      value={draft.desc}
                      maxLength={200}
                      aria-label="Line description"
                      placeholder="Description"
                      className="h-8 min-w-[10rem] flex-1 text-sm"
                      onChange={(event) => dispatchDraft({ type: "editDesc", desc: event.target.value })}
                    />
                    <Input
                      value={draft.qty}
                      inputMode="decimal"
                      aria-label="Quantity"
                      placeholder="Qty"
                      className="h-8 w-16 text-right font-mono text-sm"
                      onChange={(event) => dispatchDraft({ type: "editQty", qty: event.target.value })}
                    />
                    <select
                      className="h-8 rounded-sm border border-border bg-bg px-2 text-sm"
                      aria-label="Unit of measure"
                      value={draft.unit}
                      onChange={(event) => dispatchDraft({ type: "editUnit", unit: event.target.value })}
                    >
                      {UNITS.map((unit) => (
                        <option key={unit} value={unit}>
                          {unit}
                        </option>
                      ))}
                    </select>
                    <Input
                      value={draft.cost}
                      inputMode="decimal"
                      aria-label="Unit cost"
                      placeholder="Price"
                      className="h-8 w-24 text-right font-mono text-sm"
                      onChange={(event) => dispatchDraft({ type: "editCost", cost: event.target.value })}
                    />
                  </div>
                </div>
              }
              onPartNumber={(partNumber) => dispatchDraft({ type: "typePart", partNumber })}
              onListChange={() => dispatchDraft({ type: "listChange" })}
              onPick={(item) => {
                dispatchDraft({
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
              }}
            />
            <div className="pt-2">
              <AddLineHours hours={draft.hours} />
            </div>
            {shell.sectionId == null ? <p className="pt-1 text-xs text-muted">This shell has no estimate section.</p> : null}
          </form>
        ) : null}
        <div className="flex items-center justify-between px-4">
          <p className="sr-only">Drag a handle to reorder. With a handle focused, arrow up and down move that row.</p>
          <SaveStatus
            status={orderPhase}
            detail={orderPhase === "error" ? error : null}
            onRetry={() => {
              const next = pendingOrder.current;
              if (next) applyDraftOrder(next);
            }}
          />
        </div>
        <div className="min-h-0 flex-1 overflow-auto px-4" data-reorder-scroll={partGroup}>
          <table className="w-full min-w-[52rem] border-collapse text-sm">
            <thead className="sticky top-0 z-10 bg-surface text-xs text-muted">
              <tr>
                <th className="border-b border-border px-1 py-2"><span className="sr-only">Order</span></th>
                <th className="border-b border-border px-2 py-2 text-left font-medium">Part #</th>
                <th className="border-b border-border px-2 py-2 text-left font-medium">Description</th>
                <th className="border-b border-border px-2 py-2 text-right font-medium">Qty</th>
                <th className="border-b border-border px-2 py-2 text-left font-medium">UOM</th>
                <th className="border-b border-border px-2 py-2 text-right font-medium">Cost</th>
                <th className="border-b border-border px-2 py-2 text-right font-medium">Ext</th>
                {hourFields.map((field) => (
                  <th key={field.key} className="border-b border-border px-2 py-2 text-right font-medium">
                    {field.label}
                  </th>
                ))}
                <th className="border-b border-border px-2 py-2" />
              </tr>
            </thead>
            <tbody>
              {parts.length === 0 ? (
                <tr>
                  <td colSpan={8 + hourFields.length} className="px-2 py-4 text-sm text-muted">
                    No parts in this shell.
                  </td>
                </tr>
              ) : (
                parts.map((line) => (
                  <tr
                    key={line.draftId}
                    className={cn("border-b border-border", reorderMark(shellDrag.placeFor(line.draftId), shellDrag.draggingId === line.draftId))}
                    data-testid="builder-shell-part"
                    data-reorder-group={partGroup}
                    data-reorder-id={String(line.draftId)}
                  >
                    <td className="px-1 py-1">
                      {editable && !needle ? (
                        <ReorderGrip
                          label={line.partNumber || line.description || "part"}
                          onPointerDown={(event) => shellDrag.begin(event, line.draftId, line.partNumber || line.description || "part", partGroup)}
                          onKeyDown={(event) => {
                            if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
                            event.preventDefault();
                            const ids = lines.filter((row) => row.kind === "part").map((row) => row.draftId);
                            const next = moveBy(ids, line.draftId, event.key === "ArrowUp" ? -1 : 1);
                            if (next) applyDraftOrder(next);
                          }}
                        />
                      ) : null}
                    </td>
                    <td className="px-2 py-1">
                      <Input
                        value={line.partNumber}
                        disabled={!editable || line.estimateAdded === true}
                        maxLength={80}
                        aria-label="Part number"
                        className="h-8 min-w-[5.5rem] font-mono text-xs"
                        onChange={(event) => patch(line.draftId, { partNumber: event.target.value })}
                      />
                    </td>
                    <td className="px-2 py-1">
                      <Input
                        value={line.description}
                        disabled={!editable || line.estimateAdded === true}
                        maxLength={200}
                        aria-label="Description"
                        className="h-8 min-w-[10rem] text-sm"
                        onChange={(event) => patch(line.draftId, { description: event.target.value })}
                      />
                    </td>
                    <td className="px-2 py-1">
                      <Input
                        value={line.qty}
                        disabled={!editable || line.estimateAdded === true}
                        inputMode="decimal"
                        aria-label="Quantity"
                        className="h-8 text-right font-mono text-sm"
                        onChange={(event) => patch(line.draftId, { qty: event.target.value })}
                      />
                    </td>
                    <td className="px-2 py-1">
                      <Input
                        value={line.unit}
                        disabled={!editable || line.estimateAdded === true}
                        maxLength={20}
                        aria-label="Unit"
                        className="h-8 w-16 text-sm"
                        onChange={(event) => patch(line.draftId, { unit: event.target.value })}
                      />
                    </td>
                    <td className="px-2 py-1">
                      <Input
                        value={line.unitCost}
                        disabled={!editable || line.estimateAdded === true}
                        inputMode="decimal"
                        aria-label="Unit cost"
                        className="h-8 text-right font-mono text-sm"
                        onChange={(event) => patch(line.draftId, { unitCost: event.target.value })}
                      />
                    </td>
                    <td className="px-2 py-1.5 text-right font-mono tabular-nums">{formatMoney(extOf(line))}</td>
                    {hourFields.map((field) => (
                      <td key={field.key} className="px-2 py-1">
                        <Input
                          value={hoursText(line, field.key)}
                          disabled={!editable || line.estimateAdded === true}
                          inputMode="decimal"
                          aria-label={`${field.label} hours`}
                          className="h-8 w-20 text-right font-mono text-sm"
                          onChange={(event) => setHour(line.draftId, field.key, event.target.value, "bucket")}
                        />
                      </td>
                    ))}
                    <td className="px-2 py-1 text-right">
                      {editable && line.estimateAdded !== true ? (
                        <button type="button" className="text-xs text-muted hover:text-danger" onClick={() => removeLine(line.draftId)}>
                          Remove
                        </button>
                      ) : null}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
          <div className="mt-4" data-testid="builder-shell-labor">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-muted">Labor</h3>
            {groups.length === 0 ? <p className="py-2 text-sm text-muted">No labor in this shell.</p> : null}
            {groups.map((group) => (
              <div key={group.laborKey} className="mt-2">
                <div className="flex items-center justify-between gap-3 bg-raised px-2 py-1.5 text-xs font-semibold uppercase tracking-wide text-muted">
                  <span>{group.label}</span>
                  <span className="font-mono normal-case tracking-normal tabular-nums">{formatBuilderHours(group.totalHours)} h</span>
                </div>
                <LaborGroupRows
                  group={group}
                  lines={lines}
                  editable={editable}
                  open={openLabor}
                  canDrag={editable && !needle}
                  reorderGroup={laborGroup(group.laborKey)}
                  placeFor={(id) => shellDrag.placeFor(id)}
                  draggingId={shellDrag.draggingId}
                  onGripDown={(id, label) => (event) => shellDrag.begin(event, id, label, laborGroup(group.laborKey))}
                  onGripKey={(id) => (event) => {
                    if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
                    event.preventDefault();
                    const blocks = laborBlocks(group.laborKey);
                    const moving = blocks.find((block) => block.includes(id)) ?? [id];
                    const index = blocks.findIndex((block) => block[0] === moving[0]);
                    const neighbor = blocks[index + (event.key === "ArrowUp" ? -1 : 1)];
                    if (!neighbor) return;
                    const next = moveContiguous(
                      laborDraftIds(group.laborKey),
                      moving,
                      neighbor[0]!,
                      event.key === "ArrowUp" ? "before" : "after",
                    );
                    if (next) applyDraftOrder(next);
                  }}
                  onToggle={(id) =>
                    setOpenLabor((current) => {
                      const next = new Set(current);
                      if (next.has(id)) next.delete(id);
                      else next.add(id);
                      return next;
                    })
                  }
                  onHour={(draftId, hours, source) => setHour(draftId, group.laborKey, hours, source)}
                  onPatch={patch}
                  onRemove={removeLine}
                />
              </div>
            ))}
            {editable ? (
              <div className="mt-2 flex items-center gap-2">
                <label className="text-xs text-muted" htmlFor="builder-shell-add-labor">
                  Add labor
                </label>
                <select
                  id="builder-shell-add-labor"
                  className="h-8 rounded-sm border border-border bg-bg px-2 text-sm"
                  aria-label="Labor type to add"
                  value={laborKey}
                  onChange={(event) => setLaborKey(event.target.value)}
                >
                  {SHELL_HOUR_FIELDS.map((field) => (
                    <option key={field.key} value={field.key}>
                      {field.label}
                    </option>
                  ))}
                </select>
                <button type="button" className="text-xs text-muted hover:text-fg" onClick={() => addLabor(laborKey)}>
                  Add labor line
                </button>
              </div>
            ) : null}
          </div>
        </div>
        <ReorderGhost drag={shellDrag.drag} />
        <div className="border-t border-border px-4 py-2 text-sm" data-testid="builder-shell-total">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-muted">{lines.length === 1 ? "1 line" : `${lines.length} lines`}</span>
            <span className="font-medium tabular-nums">
              Shell total {formatMoney(material)}
              {shellGroups.map((group) => ` · ${group.label} ${formatBuilderHours(group.totalHours)} h`)}
            </span>
          </div>
          {editable ? (
            <StickySaveBar
              home="local"
              edge="inline"
              dirty={dirty}
              pending={pending}
              error={error}
              saveLabel="Save working copy"
              onSave={() => void save()}
              onDiscard={() => {
                setLines(toEdit(baseline, nextId));
                setError(null);
                setAskClose(false);
              }}
            />
          ) : null}
        </div>
      </div>
    </div>,
    dialogHost() ?? document.body,
  );

  function patch(draftId: number, next: Partial<EditLine>) {
    setLines((current) => current.map((line) => (line.draftId === draftId ? { ...line, ...next } : line)));
  }

  function setHour(draftId: number, key: string, hours: string, source: "bucket" | "standalone") {
    setLines((current) =>
      current.map((line) => {
        if (line.draftId !== draftId) return line;
        const label = laborTypeLabel(key);
        const labor = line.labor.some((entry) => entry.laborKey === key)
          ? line.labor.map((entry) => (entry.laborKey === key ? { ...entry, hours, source } : entry))
          : [...line.labor, { laborKey: key, label, source, hours }];
        return { ...line, labor };
      }),
    );
  }

  function removeLine(draftId: number) {
    setLines((current) => current.filter((line) => line.draftId !== draftId));
  }

  async function submitAdd() {
    if (adding) return;
    const sectionId = shell.sectionId;
    if (sectionId == null) {
      setError("This shell has no estimate section.");
      return;
    }
    const payload = materialAddPayload(draft);
    if (!payload.description.trim()) {
      setError("Type a description");
      return;
    }
    const request = addLineData({
      ref: jobRef,
      section: "Material",
      estimateSectionId: sectionId,
      payload,
    });
    setAdding(true);
    setError(null);
    try {
      const job = await addLine({ data: request });
      const stored = newestSectionLine(job.items, sectionId, request.partNumber, request.description);
      if (!stored) throw new Error("Couldn't find the new line.");
      const board = await adoptBuilderShellLine({
        data: { ref: jobRef, shellId: shell.id, lineId: stored.id },
      });
      onSaved(board);
      dispatchDraft({ type: "added" });
    } catch (err) {
      setError(problem(err));
    } finally {
      setAdding(false);
    }
  }

  function addLabor(key: string) {
    setLines((current) => [
      ...current,
      {
        draftId: nextId(),
        itemId: null,
        catalogId: null,
        partNumber: "",
        description: laborTypeLabel(key),
        qty: "1",
        unit: "hr",
        unitCost: "0.00",
        kind: "labor",
        labor: [{ laborKey: key, label: laborTypeLabel(key), source: "standalone", hours: "" }],
      },
    ]);
  }
}

function newestSectionLine(
  items: readonly LineItem[],
  sectionId: number,
  partNumber: string,
  description: string,
): LineItem | null {
  const part = partNumber.trim().toLowerCase();
  const desc = description.trim().toLowerCase();
  const matches = items.filter((item) => {
    if (item.estimateSectionId !== sectionId) return false;
    if (part) return item.partNumber.trim().toLowerCase() === part;
    return item.description.trim().toLowerCase() === desc;
  });
  matches.sort((a, b) => b.id - a.id);
  return matches[0] ?? null;
}

function editLineFor(lines: readonly EditLine[], itemId: number | null): EditLine | undefined {
  if (itemId == null) return undefined;
  return lines.find((item) => (item.itemId ?? item.draftId) === itemId);
}

function LaborGroupRows({
  group,
  lines,
  editable,
  open,
  canDrag,
  reorderGroup,
  placeFor,
  draggingId,
  onGripDown,
  onGripKey,
  onToggle,
  onHour,
  onPatch,
  onRemove,
}: {
  group: ShellLaborGroup;
  lines: readonly EditLine[];
  editable: boolean;
  open: ReadonlySet<string>;
  canDrag: boolean;
  reorderGroup: string;
  placeFor: (id: number) => "before" | "after" | null;
  draggingId: number | null;
  onGripDown: (id: number, label: string) => (event: ReactPointer<HTMLButtonElement>) => void;
  onGripKey: (id: number) => (event: ReactKey<HTMLButtonElement>) => void;
  onToggle: (id: string) => void;
  onHour: (draftId: number, hours: string, source: "bucket" | "standalone") => void;
  onPatch: (draftId: number, next: Partial<EditLine>) => void;
  onRemove: (draftId: number) => void;
}) {
  return (
    <ul>
      {group.rows.map((row) => {
        const id = `${group.laborKey}:${row.key}`;
        const expanded = row.count > 1 && open.has(id);
        const only = row.count === 1 ? editLineFor(lines, row.members[0]?.itemId ?? null) : undefined;
        const lead = editLineFor(lines, row.members[0]?.itemId ?? null);
        const title = row.partNumber ? `${row.partNumber} ${row.description}` : row.description;
        const dragId = lead?.draftId;
        return (
          <li
            key={id}
            className={cn("border-b border-border", dragId != null && reorderMark(placeFor(dragId), draggingId === dragId))}
            data-testid="builder-labor-row"
            data-reorder-group={dragId != null ? reorderGroup : undefined}
            data-reorder-id={dragId != null ? String(dragId) : undefined}
          >
            <div className="grid grid-cols-12 items-center gap-2 px-2 py-1">
              <span className="col-span-7 flex min-w-0 items-center gap-1 text-sm">
                {canDrag && dragId != null ? (
                  <ReorderGrip
                    label={title}
                    onPointerDown={onGripDown(dragId, title)}
                    onKeyDown={onGripKey(dragId)}
                  />
                ) : null}
                {row.count > 1 ? (
                  <button
                    type="button"
                    className="shrink-0 text-xs text-muted"
                    aria-expanded={expanded}
                    aria-label={expanded ? `Hide lines for ${title}` : `Show ${row.count} lines for ${title}`}
                    onClick={() => onToggle(id)}
                  >
                    {expanded ? "▾" : "▸"}
                  </button>
                ) : null}
                <span className="min-w-0 truncate">
                  {row.partNumber ? <span className="mr-2 font-mono text-xs text-muted">{row.partNumber}</span> : null}
                  {only?.kind === "labor" ? (
                    <Input
                      value={only.description}
                      disabled={!editable || only.estimateAdded === true}
                      maxLength={200}
                      aria-label="Labor description"
                      className="mt-1 h-8 text-sm"
                      onChange={(event) => onPatch(only.draftId, { description: event.target.value })}
                    />
                  ) : (
                    row.description
                  )}
                </span>
                {row.count > 1 ? (
                  <span
                    className="shrink-0 rounded-sm bg-bg px-1 font-mono text-[10px] text-muted"
                    data-testid="builder-labor-count"
                  >
                    x{row.count}
                  </span>
                ) : null}
              </span>
              <span className="col-span-2 text-right font-mono text-xs tabular-nums text-muted" data-testid="builder-labor-qty">
                {formatBuilderQty(only ? Number(only.qty) || 0 : row.qty)}
              </span>
              {only ? (
                <Input
                  value={hoursText(only, group.laborKey)}
                  disabled={!editable || only.estimateAdded === true}
                  inputMode="decimal"
                  aria-label={`${group.label} hours`}
                  className="col-span-2 h-8 w-full min-w-0 text-right font-mono text-sm"
                  onChange={(event) => onHour(only.draftId, event.target.value, only.kind === "labor" ? "standalone" : "bucket")}
                />
              ) : (
                <span className="col-span-2 text-right font-mono text-sm tabular-nums" data-testid="builder-labor-hours">
                  {formatBuilderHours(row.hours)}
                </span>
              )}
              {editable && only?.kind === "labor" ? (
                <button type="button" className="text-xs text-muted hover:text-danger" onClick={() => onRemove(only.draftId)}>
                  Remove
                </button>
              ) : (
                <span className="col-span-1" />
              )}
            </div>
            {expanded ? (
              <ul data-testid="builder-labor-members">
                {row.members.map((member) => {
                  const line = editLineFor(lines, member.itemId);
                  if (!line) return null;
                  return (
                    <li
                      key={line.draftId}
                      className="grid grid-cols-12 items-center gap-2 border-t border-border py-1 pr-2 pl-6"
                    >
                      <span className="col-span-7 min-w-0 truncate text-sm">
                        {line.partNumber ? <span className="mr-2 font-mono text-xs text-muted">{line.partNumber}</span> : null}
                        {line.kind === "labor" ? (
                          <Input
                            value={line.description}
                            disabled={!editable || line.estimateAdded === true}
                            maxLength={200}
                            aria-label="Labor description"
                            className="mt-1 h-8 text-sm"
                            onChange={(event) => onPatch(line.draftId, { description: event.target.value })}
                          />
                        ) : (
                          line.description
                        )}
                      </span>
                      <span className="col-span-2 text-right font-mono text-xs tabular-nums text-muted">{formatBuilderQty(Number(line.qty) || 0)}</span>
                      <Input
                        value={hoursText(line, group.laborKey)}
                        disabled={!editable || line.estimateAdded === true}
                        inputMode="decimal"
                        aria-label={`${group.label} hours for ${line.partNumber || line.description}`}
                        className="col-span-2 h-8 w-full min-w-0 text-right font-mono text-sm"
                        onChange={(event) => onHour(line.draftId, event.target.value, line.kind === "labor" ? "standalone" : "bucket")}
                      />
                      {editable && line.kind === "labor" ? (
                        <button type="button" className="text-xs text-muted hover:text-danger" onClick={() => onRemove(line.draftId)}>
                          Remove
                        </button>
                      ) : (
                        <span className="col-span-1" />
                      )}
                    </li>
                  );
                })}
              </ul>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}

function toGrouped(line: EditLine): ShellWorkingLine {
  return { ...toWorking(line), itemId: line.itemId ?? line.draftId };
}

function copyKey(rows: readonly EditLine[]): string {
  return JSON.stringify(
    [...rows]
      .map(stripDraft)
      .sort((a, b) => (a.itemId ?? 0) - (b.itemId ?? 0) || a.description.localeCompare(b.description) || a.partNumber.localeCompare(b.partNumber)),
  );
}

function stripDraft(line: EditLine): Omit<EditLine, "draftId"> {
  const { draftId: _draftId, ...rest } = line;
  return rest;
}

function hoursText(line: EditLine, key: string): string {
  return line.labor.find((entry) => entry.laborKey === key)?.hours ?? "";
}

function hourColumns(lines: readonly EditLine[]): { key: string; label: string }[] {
  const used = new Set<string>();
  const extra = new Map<string, string>();
  for (const line of lines) {
    if (line.kind !== "part") continue;
    for (const entry of line.labor) {
      if (entry.hours.trim() === "" || Number(entry.hours) === 0) continue;
      used.add(entry.laborKey);
      if (!SHELL_HOUR_FIELDS.some((field) => field.key === entry.laborKey)) {
        extra.set(entry.laborKey, entry.label || laborTypeLabel(entry.laborKey));
      }
    }
  }
  return [
    ...SHELL_HOUR_FIELDS.filter((field) => used.has(field.key)),
    ...[...extra].map(([key, label]) => ({ key, label })),
  ];
}
