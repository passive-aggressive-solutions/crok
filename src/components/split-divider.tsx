import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { cn } from "@/lib/cn";
import {
  SPLIT_DEFAULT,
  SPLIT_MIN,
  clampSplit,
  parseStoredSplit,
  splitKeyStep,
  splitMax,
} from "@/lib/split-pane-core";

/** Left-pane width for a resizable split, remembered in localStorage under `storageKey`. */
export function useSplitWidth(storageKey: string, containerRef: RefObject<HTMLElement | null>) {
  const [width, setWidth] = useState(SPLIT_DEFAULT);
  const [containerWidth, setContainerWidth] = useState(0);

  useEffect(() => {
    try {
      setWidth(parseStoredSplit(localStorage.getItem(storageKey)));
    } catch {
      /* ignore */
    }
  }, [storageKey]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => setContainerWidth(el.clientWidth));
    ro.observe(el);
    setContainerWidth(el.clientWidth);
    return () => ro.disconnect();
  }, [containerRef]);

  const commit = useCallback(
    (next: number) => {
      setWidth(next);
      try {
        if (next === SPLIT_DEFAULT) localStorage.removeItem(storageKey);
        else localStorage.setItem(storageKey, String(next));
      } catch {
        /* ignore */
      }
    },
    [storageKey],
  );

  return { width: clampSplit(width, containerWidth), containerWidth, setWidth: commit };
}

/** Vertical drag handle. Hidden below lg, where the layout stacks. */
export function SplitDivider({
  width,
  containerWidth,
  containerRef,
  onChange,
  label,
  className,
}: {
  width: number;
  containerWidth: number;
  containerRef: RefObject<HTMLElement | null>;
  onChange: (w: number) => void;
  label: string;
  className?: string;
}) {
  const [dragging, setDragging] = useState(false);
  const start = useRef<{ x: number; w: number } | null>(null);

  function onPointerDown(e: React.PointerEvent<HTMLDivElement>) {
    if (e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    e.currentTarget.focus();
    start.current = { x: e.clientX, w: width };
    setDragging(true);
  }
  function onPointerMove(e: React.PointerEvent<HTMLDivElement>) {
    if (!start.current) return;
    const cw = containerRef.current?.clientWidth ?? containerWidth;
    onChange(clampSplit(start.current.w + e.clientX - start.current.x, cw));
  }
  function end(e: React.PointerEvent<HTMLDivElement>) {
    if (!start.current) return;
    start.current = null;
    setDragging(false);
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
  }

  useEffect(() => {
    if (!dragging) return;
    const prev = document.body.style.cursor;
    const prevSel = document.body.style.userSelect;
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
    return () => {
      document.body.style.cursor = prev;
      document.body.style.userSelect = prevSel;
    };
  }, [dragging]);

  const max = splitMax(containerWidth);
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuemin={SPLIT_MIN}
      aria-valuemax={Number.isFinite(max) ? max : undefined}
      aria-valuenow={width}
      tabIndex={0}
      title="Drag to resize · double-click to reset"
      data-testid="jobs-split-divider"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={end}
      onPointerCancel={end}
      onDoubleClick={() => onChange(clampSplit(SPLIT_DEFAULT, containerWidth))}
      onKeyDown={(e) => {
        const next = splitKeyStep(e.key, e.shiftKey, width, containerRef.current?.clientWidth ?? containerWidth);
        if (next == null) return;
        e.preventDefault();
        onChange(next);
      }}
      className={cn(
        "group relative hidden w-3 shrink-0 cursor-col-resize touch-none select-none outline-none lg:block",
        className,
      )}
    >
      <span
        aria-hidden
        className={cn(
          "absolute inset-y-0 left-1/2 w-px -translate-x-1/2 rounded-full bg-border transition-[width,background-color]",
          "group-hover:w-[3px] group-hover:bg-muted group-focus-visible:w-[3px] group-focus-visible:bg-primary",
          dragging && "w-[3px] bg-primary",
        )}
      />
      <span
        aria-hidden
        className={cn(
          "absolute left-1/2 top-1/2 flex h-8 w-2 -translate-x-1/2 -translate-y-1/2 flex-col items-center justify-center gap-0.5 rounded-sm border border-border bg-raised opacity-0 transition-opacity",
          "group-hover:opacity-100 group-focus-visible:opacity-100",
          dragging && "opacity-100",
        )}
      >
        <span className="h-0.5 w-0.5 rounded-full bg-muted" />
        <span className="h-0.5 w-0.5 rounded-full bg-muted" />
        <span className="h-0.5 w-0.5 rounded-full bg-muted" />
      </span>
    </div>
  );
}
