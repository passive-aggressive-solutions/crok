import { useCallback, useEffect, useRef, useState } from "react";
import { cn } from "@/lib/cn";
import {
  VIEWER_HEIGHT_HARD_MIN,
  VIEWER_HEIGHT_KEY,
  availableViewerHeight,
  clampViewerHeight,
  parseStoredViewerHeight,
  viewerHeightKeyStep,
} from "@/lib/engineering/viewer-height";

/** Height of the drawing view: fills the leftover page unless the user has resized it. */
export function useViewerHeight(storageKey = VIEWER_HEIGHT_KEY) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [stored, setStored] = useState<number | null>(null);
  const [available, setAvailable] = useState(() =>
    typeof window === "undefined" ? 480 : availableViewerHeight(220, window.innerHeight),
  );

  useEffect(() => {
    try {
      setStored(parseStoredViewerHeight(localStorage.getItem(storageKey)));
    } catch {
      /* ignore */
    }
  }, [storageKey]);

  useEffect(() => {
    const measure = () => {
      const top = anchor?.getBoundingClientRect().top ?? 220;
      setAvailable(availableViewerHeight(top, window.innerHeight));
    };
    measure();
    window.addEventListener("resize", measure);
    const ro = typeof ResizeObserver === "undefined" || !anchor ? null : new ResizeObserver(measure);
    if (anchor) ro?.observe(anchor);
    return () => {
      window.removeEventListener("resize", measure);
      ro?.disconnect();
    };
  }, [anchor]);

  const commit = useCallback(
    (next: number | null) => {
      const value = next == null ? null : clampViewerHeight(next, available);
      setStored(value);
      try {
        if (value == null) localStorage.removeItem(storageKey);
        else localStorage.setItem(storageKey, String(value));
      } catch {
        /* ignore */
      }
    },
    [available, storageKey],
  );

  const height = clampViewerHeight(stored ?? available, available);
  return { height, available, custom: stored != null, setHeight: (h: number) => commit(h), resetHeight: () => commit(null), anchorRef: setAnchor, anchor };
}

/** Bottom-edge drag handle, same pattern as the Jobs split divider, but for height. */
export function ViewerResizeHandle({
  height,
  available,
  onChange,
  onReset,
  label = "Resize drawing view",
}: {
  height: number;
  available: number;
  onChange: (height: number) => void;
  onReset: () => void;
  label?: string;
}) {
  const [dragging, setDragging] = useState(false);
  const start = useRef<{ y: number; h: number } | null>(null);

  function onPointerDown(e: React.PointerEvent<HTMLDivElement>) {
    if (e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    e.currentTarget.focus();
    start.current = { y: e.clientY, h: height };
    setDragging(true);
  }
  function onPointerMove(e: React.PointerEvent<HTMLDivElement>) {
    if (!start.current) return;
    onChange(clampViewerHeight(start.current.h + e.clientY - start.current.y, available));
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
    document.body.style.cursor = "row-resize";
    document.body.style.userSelect = "none";
    return () => {
      document.body.style.cursor = prev;
      document.body.style.userSelect = prevSel;
    };
  }, [dragging]);

  return (
    <div
      role="separator"
      aria-orientation="horizontal"
      aria-label={label}
      aria-valuemin={VIEWER_HEIGHT_HARD_MIN}
      aria-valuemax={available}
      aria-valuenow={height}
      tabIndex={0}
      title="Drag to resize the drawing view · double-click to fill the page"
      data-testid="vault-viewer-resize"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={end}
      onPointerCancel={end}
      onDoubleClick={onReset}
      onKeyDown={(e) => {
        const next = viewerHeightKeyStep(e.key, e.shiftKey, height, available);
        if (next == null) return;
        e.preventDefault();
        if (e.key === "Home") onReset();
        else onChange(next);
      }}
      className="group relative h-3 w-full shrink-0 cursor-row-resize touch-none select-none outline-none"
    >
      <span
        aria-hidden
        className={cn(
          "absolute inset-x-0 top-1/2 h-px -translate-y-1/2 rounded-full bg-border transition-[height,background-color]",
          "group-hover:h-[3px] group-hover:bg-muted group-focus-visible:h-[3px] group-focus-visible:bg-primary",
          dragging && "h-[3px] bg-primary",
        )}
      />
      <span
        aria-hidden
        className={cn(
          "absolute left-1/2 top-1/2 flex h-2 w-8 -translate-x-1/2 -translate-y-1/2 items-center justify-center gap-0.5 rounded-sm border border-border bg-raised opacity-0 transition-opacity",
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
