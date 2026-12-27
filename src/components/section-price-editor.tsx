import { useMutation } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState, type ToggleEvent } from "react";
import { Input } from "@/components/ui/input";
import { money, moneyInput } from "@/lib/money";
import { paneFrameFromElement, viewportBox } from "@/lib/ui/pane-frame";
import { orderedSections } from "@/lib/estimate-sections-core";
import { priceEditorRows, type PriceScope } from "@/lib/section-prices-core";
import {
  PRICE_POPOVER_WIDTH,
  pricePopoverFrame,
  pricePopoverPanes,
  priceRowLabel,
  priceRowLabelParts,
} from "@/lib/section-price-popover";
import { applySectionPrices } from "@/lib/section-prices";
import type { Job } from "@/lib/types";

const PRICE_INPUT_CLASS =
  "h-7 w-24 min-w-24 max-w-24 flex-none px-1 text-center font-mono text-xs tabular-nums";

/* `flex` is the open layout. It also sets display, which beats the user-agent
   display:none on a closed popover and leaves the panel on screen. The
   unlayered rule in styles.css hides every closed popover, including this
   one and Copy section, so Escape, an outside click, and the button work. */
const PRICE_POPOVER_CLASS =
  "fixed inset-auto m-0 flex w-auto max-h-[calc(100dvh-1rem)] flex-col gap-2 overflow-hidden rounded-md border border-border bg-surface p-2 text-fg shadow-lg";

function px(value: string): number {
  const n = Number.parseFloat(value);
  return Number.isFinite(n) ? n : 0;
}

function scrollBox(el: HTMLElement): number {
  const style = getComputedStyle(el);
  return el.scrollHeight + px(style.borderTopWidth) + px(style.borderBottomWidth);
}

function placePopover(anchor: HTMLElement, pop: HTMLElement) {
  const rect = anchor.getBoundingClientRect();
  const pane = paneFrameFromElement(anchor, viewportBox(window.innerWidth, window.innerHeight));
  const frame = pricePopoverFrame({
    anchorTop: rect.top - pane.top,
    anchorBottom: rect.bottom - pane.top,
    anchorLeft: rect.left - pane.left,
    viewportWidth: pane.width,
    viewportHeight: pane.height,
    width: PRICE_POPOVER_WIDTH,
  });
  pop.style.left = `${frame.left + pane.left}px`;
  pop.style.width = `${frame.width}px`;
  pop.style.maxHeight = `${frame.maxHeight}px`;
  if (frame.top == null) {
    pop.style.top = "auto";
    pop.style.bottom = `${window.innerHeight - (pane.top + pane.height) + (frame.bottom ?? 0)}px`;
  } else {
    pop.style.top = `${frame.top + pane.top}px`;
    pop.style.bottom = "auto";
  }

  const sections = pop.querySelector<HTMLElement>('[data-testid="section-prices-sections"]');
  const items = pop.querySelector<HTMLElement>('[data-testid="section-prices-items"]');
  const title = pop.querySelector<HTMLElement>('[data-testid="section-prices-title"]');
  const note = pop.querySelector<HTMLElement>('[data-testid="section-prices-note"]');
  if (!sections || !items) return;
  sections.style.maxHeight = "none";
  items.style.maxHeight = "none";
  const popStyle = getComputedStyle(pop);
  const gap = px(popStyle.rowGap) || px(popStyle.gap);
  const chrome =
    px(popStyle.paddingTop) +
    px(popStyle.paddingBottom) +
    px(popStyle.borderTopWidth) +
    px(popStyle.borderBottomWidth) +
    gap * 3 +
    (title?.offsetHeight ?? 0) +
    (note?.offsetHeight ?? 0);
  const panes = pricePopoverPanes({
    maxHeight: frame.maxHeight,
    chrome,
    sectionsHeight: scrollBox(sections),
    itemsHeight: scrollBox(items),
  });
  sections.style.maxHeight = panes.sectionsMax == null ? "" : `${panes.sectionsMax}px`;
  items.style.maxHeight = panes.itemsMax == null ? "" : `${panes.itemsMax}px`;
}

function parsePrice(raw: string): number | null {
  const cleaned = raw.replace(/[$,]/g, "").trim();
  if (!cleaned) return null;
  const next = Number(cleaned);
  if (!Number.isFinite(next) || next < 0) return null;
  return money(next);
}

function PriceField({
  job,
  rowKey,
  label,
  unitCost,
  scope,
  onSaved,
  onError,
}: {
  job: Job;
  rowKey: string;
  label: string;
  unitCost: number | null;
  scope: PriceScope;
  onSaved: (job: Job) => void;
  onError: (err: unknown) => void;
}) {
  const shown = unitCost == null ? "" : moneyInput(unitCost);
  const [text, setText] = useState(shown);
  useEffect(() => setText(shown), [shown]);
  const save = useMutation({
    mutationFn: (unitCost: number) =>
      applySectionPrices({
        data: {
          ref: job.number,
          allSections: scope === "all",
          sectionIds: scope === "all" ? [] : [...scope],
          key: rowKey,
          unitCost,
        },
      }),
    onSuccess: onSaved,
    onError,
  });
  return (
    <Input
      className={PRICE_INPUT_CLASS}
      inputMode="decimal"
      aria-label={`Unit price for ${label}`}
      data-testid="section-price-input"
      placeholder={unitCost == null ? "Mixed" : undefined}
      value={text}
      disabled={save.isPending}
      onChange={(event) => setText(event.target.value)}
      onBlur={() => {
        if (text.trim() === shown) return;
        const next = parsePrice(text);
        if (next == null) {
          setText(shown);
          return;
        }
        save.mutate(next);
      }}
      onKeyDown={(event) => {
        if (event.key === "Enter") (event.target as HTMLInputElement).blur();
        if (event.key === "Escape") setText(shown);
      }}
    />
  );
}

/** Prices pop-out. Same pattern as the line Hrs pop-out, for unit prices by section. */
export function SectionPricesButton({
  job,
  onSaved,
  onError,
}: {
  job: Job;
  onSaved: (job: Job) => void;
  onError: (err: unknown) => void;
}) {
  const popId = useId().replace(/:/g, "");
  const btn = useRef<HTMLButtonElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  const sections = orderedSections(job.sections ?? []);
  const loose = (job.items ?? []).some((item) => item.estimateSectionId == null) && sections.length !== 1;
  const [picked, setPicked] = useState<number[]>(() => [
    ...sections.filter((section) => !section.locked).map((section) => section.id),
    ...(loose ? [0] : []),
  ]);
  const unlocked = sections.filter((section) => !section.locked);
  const allIds = [...unlocked.map((section) => section.id), ...(loose ? [0] : [])];
  const allOn = allIds.length > 0 && allIds.every((id) => picked.includes(id));
  const scope: PriceScope = allOn ? "all" : picked;
  const rows = priceEditorRows(job.items, sections, scope);
  const paneKey = [
    sections.map((section) => `${section.id}:${section.locked ? 1 : 0}:${section.name}`).join("|"),
    loose ? "loose" : "",
    picked.join("."),
    String(rows.length),
  ].join("~");
  useEffect(() => {
    function onScroll(event: Event) {
      const target = event.target instanceof Node ? event.target : null;
      const node = pop.current;
      if (!node?.matches(":popover-open")) return;
      if (target && node.contains(target)) return;
      node.hidePopover();
    }
    function onResize() {
      const node = pop.current;
      const anchor = btn.current;
      if (!node?.matches(":popover-open") || !anchor) return;
      placePopover(anchor, node);
    }
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onResize);
    };
  }, []);
  useEffect(() => {
    const node = pop.current;
    const anchor = btn.current;
    if (!node?.matches(":popover-open") || !anchor) return;
    placePopover(anchor, node);
  }, [paneKey]);
  function toggle(id: number) {
    setPicked((current) => (current.includes(id) ? current.filter((row) => row !== id) : [...current, id]));
  }
  return (
    <>
      <button
        ref={btn}
        type="button"
        popoverTarget={popId}
        className="h-8 rounded-sm px-2 text-xs text-muted hover:text-fg"
        data-testid="section-prices"
        aria-label="Prices"
        title="Prices"
      >
        Prices
      </button>
      <div
        ref={pop}
        id={popId}
        popover="auto"
        role="dialog"
        aria-label="Prices"
        data-testid="section-prices-pop"
        className={PRICE_POPOVER_CLASS}
        onToggle={(event) => {
          if ((event as ToggleEvent<HTMLDivElement>).newState !== "open" || !btn.current) return;
          const anchor = btn.current;
          const node = event.currentTarget;
          placePopover(anchor, node);
          requestAnimationFrame(() => {
            if (node.matches(":popover-open")) placePopover(anchor, node);
          });
        }}
      >
        <p data-testid="section-prices-title" className="shrink-0 text-[10px] font-medium uppercase tracking-wide text-muted">
          Prices
        </p>
        <div data-testid="section-prices-sections" className="min-h-0 shrink overflow-x-hidden overflow-y-auto bg-surface">
          <label className="flex items-center gap-2 text-xs text-fg">
            <input
              type="checkbox"
              className="size-3.5 accent-primary"
              data-testid="section-prices-all"
              checked={allOn}
              onChange={() => setPicked(allOn ? [] : allIds)}
            />
            All sections
          </label>
          <ul className="mt-1 space-y-0.5">
            {sections.map((section) => (
              <li key={section.id}>
                <label className="flex items-center gap-2 text-xs text-fg">
                  <input
                    type="checkbox"
                    className="size-3.5 accent-primary"
                    data-testid="section-prices-section"
                    checked={!section.locked && picked.includes(section.id)}
                    disabled={Boolean(section.locked)}
                    onChange={() => toggle(section.id)}
                  />
                  <span className="min-w-0 break-words">{section.name}</span>
                  {section.locked ? <span className="text-[10px] text-muted">Locked</span> : null}
                </label>
              </li>
            ))}
            {loose ? (
              <li>
                <label className="flex items-center gap-2 text-xs text-fg">
                  <input
                    type="checkbox"
                    className="size-3.5 accent-primary"
                    checked={picked.includes(0)}
                    onChange={() => toggle(0)}
                  />
                  No section
                </label>
              </li>
            ) : null}
          </ul>
        </div>
        <div
          data-testid="section-prices-items"
          className="min-h-0 shrink overflow-x-hidden overflow-y-auto border-t border-border bg-surface pt-2"
        >
          {rows.length ? (
            <ul className="space-y-1">
              {rows.map((row) => {
                const parts = priceRowLabelParts(row.partNumber, row.description);
                const label = priceRowLabel(row.partNumber, row.description);
                return (
                  <li key={row.key} className="flex min-w-0 items-center gap-2" data-testid="section-price-row">
                    <span className="min-w-0 flex-1 truncate text-xs" title={label} data-testid="section-price-label">
                      {parts.part ? (
                        <span className="font-mono text-muted">
                          {parts.part}
                          {parts.description ? " " : ""}
                        </span>
                      ) : null}
                      {parts.description || (parts.part ? "" : "Item")}
                    </span>
                    <PriceField
                      job={job}
                      rowKey={row.key}
                      label={label}
                      unitCost={row.unitCost}
                      scope={scope}
                      onSaved={onSaved}
                      onError={onError}
                    />
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="text-xs text-muted">Select a section.</p>
          )}
        </div>
        <p data-testid="section-prices-note" className="shrink-0 text-[10px] text-muted">
          This revision only. Catalog prices stay as they are.
        </p>
      </div>
    </>
  );
}
