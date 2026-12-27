import { Fragment, useEffect, useLayoutEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { usePaneHost } from "@/components/ui/pane-frame";
import { useSplitPlacement } from "@/components/use-pane-embed";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/cn";
import { formatMoney } from "@/lib/money";
import { officeKeepMode, paneOverlayStyle } from "@/lib/pane-embed-core";
import {
  buildMaterialSummary,
  defaultMaterialSummaryControls,
  materialSummaryCsv,
  nextMaterialSummarySort,
  toggleMaterialSection,
  type MaterialSummarySortKey,
  type MaterialSummarySource,
} from "@/lib/material-summary";

const COLUMNS: { key: MaterialSummarySortKey; label: string; align?: "left" | "right"; cost?: boolean }[] = [
  { key: "section", label: "Section" },
  { key: "part", label: "Part #" },
  { key: "description", label: "Description" },
  { key: "qty", label: "Qty", align: "right" },
  { key: "unit", label: "UOM" },
  { key: "cost", label: "Cost", align: "right", cost: true },
  { key: "ext", label: "Ext", align: "right", cost: true },
  { key: "misc", label: "MISC", align: "right", cost: true },
];

function downloadCsv(csv: string) {
  const blob = new Blob([`\uFEFF${csv.replace(/\n/g, "\r\n")}`], { type: "text/csv;charset=utf-8" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = "material-summary.csv";
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

/** Large read-only review of the estimate material list. Filters do not edit lines. */
export function MaterialSummaryPopout({
  lines,
  sectionOrder,
  showCost,
  onClose,
}: {
  lines: readonly MaterialSummarySource[];
  sectionOrder: readonly string[];
  showCost: boolean;
  onClose: () => void;
}) {
  const place = useSplitPlacement();
  const [placed, setPlaced] = useState(false);
  const [controls, setControls] = useState(defaultMaterialSummaryControls);
  const view = useMemo(
    () => buildMaterialSummary(lines, controls, sectionOrder),
    [lines, controls, sectionOrder],
  );
  const columns = COLUMNS.filter((col) => (showCost || !col.cost) && (col.key !== "misc" || view.includeMisc));
  const showGroups = controls.groupBy === "section" || !controls.rollup;

  useLayoutEffect(() => {
    setPlaced(true);
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const host = usePaneHost();
  if (!placed || !host) return null;
  const mode = officeKeepMode(place);
  const inLayer = host !== document.body;
  // Viewport coordinates only when this tree is not already inside the pane layer.
  // Inside the layer, fixed inset-0 fills that pane.
  const paneStyle = !inLayer && mode === "pane" ? paneOverlayStyle(place.box) : null;
  // A split sizes the overlay to this pane. The window-sized sheet would cover the other panes.
  const blocked = mode === "hidden" || paneStyle?.display === "none";
  if (blocked) {
    return (
      <div className="flex flex-wrap items-center gap-2 rounded-xl border border-border bg-surface px-3 py-2" data-testid="material-slicer-held">
        <p className="text-sm text-fg">Material Slicer stays in this pane.</p>
        <Button type="button" variant="secondary" size="sm" data-testid="material-slicer-close" onClick={onClose}>
          Close
        </Button>
      </div>
    );
  }
  const inPane = mode === "pane" || mode === "frame";

  return createPortal(
    <div
      className={
        inLayer
          ? "pointer-events-auto fixed inset-0 z-50 flex min-h-0 flex-col overflow-hidden bg-black/50 p-3"
          : inPane
            ? "fixed z-50 flex min-h-0 flex-col overflow-hidden bg-black/50 p-3"
            : "fixed inset-0 z-50 flex items-start justify-center bg-black/50 p-4"
      }
      style={paneStyle ?? undefined}
      data-testid="material-slicer-frame"
      data-material-slicer-place={mode}
      role="presentation"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Material Slicer"
        tabIndex={-1}
        data-testid="material-summary-dialog"
        className={
          inPane
            ? "flex min-h-0 w-full flex-1 flex-col overflow-hidden rounded-xl border border-border bg-surface outline-none"
            : "flex max-h-[calc(100dvh-2rem)] w-full max-w-6xl flex-col rounded-xl border border-border bg-surface outline-none"
        }
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex items-center gap-2 border-b border-border px-4 py-3">
          <h2 className="min-w-0 flex-1 font-display text-lg font-semibold tracking-tight">Material Slicer</h2>
          <Button type="button" variant="secondary" size="sm" data-testid="material-slicer-close" onClick={onClose}>
            Close
          </Button>
        </div>
        <div className="flex flex-wrap items-center gap-2 px-4 py-2">
          <Input
            autoFocus
            className="h-8 max-w-xs text-sm"
            placeholder="Filter parts"
            aria-label="Filter Material Slicer"
            value={controls.text}
            onChange={(event) => setControls((current) => ({ ...current, text: event.target.value }))}
          />
          <div className="flex items-center gap-1" role="group" aria-label="Group Material Slicer">
            <button
              type="button"
              className={cn(
                "h-8 rounded-sm border px-2 text-xs font-semibold",
                controls.groupBy === "section" ? "border-border-strong bg-raised text-fg" : "border-border text-muted",
              )}
              aria-pressed={controls.groupBy === "section"}
              onClick={() => setControls((current) => ({ ...current, groupBy: "section" }))}
            >
              Section
            </button>
            <button
              type="button"
              className={cn(
                "h-8 rounded-sm border px-2 text-xs font-semibold",
                controls.groupBy === "part" ? "border-border-strong bg-raised text-fg" : "border-border text-muted",
              )}
              aria-pressed={controls.groupBy === "part"}
              onClick={() => setControls((current) => ({ ...current, groupBy: "part" }))}
            >
              Part #
            </button>
          </div>
          <label className="flex h-8 items-center gap-1.5 text-xs text-fg">
            <input
              type="checkbox"
              checked={controls.rollup}
              onChange={(event) => setControls((current) => ({ ...current, rollup: event.target.checked }))}
            />
            Roll up duplicate part #s
          </label>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            className="ml-auto"
            data-testid="material-summary-export"
            onClick={() => downloadCsv(materialSummaryCsv(view, showCost))}
          >
            Export CSV
          </Button>
        </div>
        <div className="flex flex-wrap gap-1 px-4 pb-2" role="group" aria-label="Section filter">
          <button
            type="button"
            className={cn(
              "h-7 rounded-full border px-2 text-xs",
              controls.sections.length === 0 ? "border-border-strong bg-raised text-fg" : "border-border text-muted",
            )}
            aria-pressed={controls.sections.length === 0}
            onClick={() => setControls((current) => ({ ...current, sections: [] }))}
          >
            All
          </button>
          {view.sections.map((section) => {
            const on = controls.sections.includes(section);
            return (
              <button
                key={section}
                type="button"
                className={cn(
                  "h-7 rounded-full border px-2 text-xs",
                  on ? "border-border-strong bg-raised text-fg" : "border-border text-muted",
                )}
                aria-pressed={on}
                onClick={() => setControls((current) => ({ ...current, sections: toggleMaterialSection(current.sections, section) }))}
              >
                {section}
              </button>
            );
          })}
        </div>
        <div className="min-h-0 flex-1 overflow-auto px-4">
          <table className="w-full border-collapse text-sm">
            <thead className="sticky top-0 z-10 bg-surface text-xs text-muted">
              <tr>
                {columns.map((col) => {
                  const active = controls.sortKey === col.key;
                  return (
                    <th
                      key={col.key}
                      className={cn("border-b border-border px-2 py-2 font-medium", col.align === "right" ? "text-right" : "text-left")}
                      aria-sort={active ? (controls.sortDir === 1 ? "ascending" : "descending") : "none"}
                    >
                      <button
                        type="button"
                        className="inline-flex items-center gap-1"
                        onClick={() => setControls((current) => ({ ...current, ...nextMaterialSummarySort(current, col.key) }))}
                      >
                        {col.label}
                        {active ? <span aria-hidden>{controls.sortDir === 1 ? "↑" : "↓"}</span> : null}
                      </button>
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody>
              {view.sourceCount === 0 ? (
                <tr>
                  <td colSpan={columns.length} className="px-2 py-6 text-sm text-muted">
                    No lines match.
                  </td>
                </tr>
              ) : (
                view.groups.map((group) => (
                  <Fragment key={group.key}>
                    {showGroups ? (
                      <tr className="bg-raised text-xs font-semibold uppercase tracking-wide text-muted">
                        <td className="px-2 py-1.5" colSpan={columns.length}>
                          <span className="flex items-center justify-between gap-3">
                            <span className="min-w-0 truncate">{group.label}</span>
                            <span className="shrink-0 font-mono normal-case tracking-normal tabular-nums">
                              {group.qty}
                              {showCost ? ` · ${formatMoney(group.ext)}` : ""}
                              {showCost && view.includeMisc ? ` · MISC ${formatMoney(group.misc)}` : ""}
                            </span>
                          </span>
                        </td>
                      </tr>
                    ) : null}
                    {group.rows.map((row) => (
                      <tr key={row.key} className="border-b border-border">
                        <td className="max-w-[10rem] truncate px-2 py-1.5 text-muted" title={row.section}>{row.section}</td>
                        <td className="max-w-[10rem] truncate px-2 py-1.5 font-mono text-xs" title={row.partNumber || undefined}>{row.partNumber || "—"}</td>
                        <td className="max-w-[24rem] truncate px-2 py-1.5" title={row.description}>{row.description}</td>
                        <td className="px-2 py-1.5 text-right font-mono tabular-nums">{row.qty}</td>
                        <td className="px-2 py-1.5 text-muted">{row.unit}</td>
                        {showCost ? (
                          <td className="px-2 py-1.5 text-right font-mono tabular-nums">{row.unitCost == null ? "—" : formatMoney(row.unitCost)}</td>
                        ) : null}
                        {showCost ? <td className="px-2 py-1.5 text-right font-mono tabular-nums">{formatMoney(row.ext)}</td> : null}
                        {showCost && view.includeMisc ? (
                          <td className="px-2 py-1.5 text-right font-mono tabular-nums" data-testid="material-summary-misc">{formatMoney(row.misc)}</td>
                        ) : null}
                      </tr>
                    ))}
                  </Fragment>
                ))
              )}
            </tbody>
          </table>
        </div>
        <div className="flex items-center justify-between border-t border-border px-4 py-3 text-sm" data-testid="material-summary-total">
          <span className="text-muted">
            {view.sourceCount} {view.sourceCount === 1 ? "line" : "lines"}
          </span>
          <span className="font-medium tabular-nums">
            {view.filtered ? "Filtered total" : "Total"}
            {showCost ? ` ${formatMoney(view.ext)}` : ""}
            {showCost && view.includeMisc ? ` · MISC ${formatMoney(view.misc)}` : ""}
          </span>
        </div>
      </div>
    </div>,
    host,
  );
}
