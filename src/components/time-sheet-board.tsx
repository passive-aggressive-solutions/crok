import { GripVertical, Pin, PinOff } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKey, type PointerEvent as ReactPointer, type ReactNode } from "react";
import { cn } from "@/lib/cn";
import {
  defaultTimeSheetLayout,
  formatDayHours,
  moveTimeSheetPanel,
  nudgeTimeSheetPanel,
  presentTimeSheetLayout,
  readStoredTimeSheetLayout,
  resizeNudgeTimeSheetPanel,
  resizeTimeSheetPanel,
  timeSheetCanvasHeight,
  timeSheetLayoutKey,
  toggleTimeSheetPin,
  type TimeSheetLayout,
  type TimeSheetPanelId,
} from "@/lib/time-sheet-layout";

const LABEL: Record<TimeSheetPanelId, string> = {
  jobs: "Jobs",
  categories: "Categories",
  start: "Start time",
  day: "This day",
};

export type TimeSheetLayoutApi = {
  shown: TimeSheetLayout;
  setWidth: (width: number) => void;
  setDayContent: (height: number) => void;
  move: (id: TimeSheetPanelId, x: number, y: number) => void;
  resize: (id: TimeSheetPanelId, w: number, h: number) => void;
  pin: (id: TimeSheetPanelId) => void;
  reset: () => void;
};

/** Per-person panel arrangement. Remembered in localStorage. Reset clears it. */
export function useTimeSheetLayout(userId: string): TimeSheetLayoutApi {
  const [stored, setStored] = useState<TimeSheetLayout | null>(null);
  const [width, setWidthState] = useState(0);
  const [dayContent, setDayContentState] = useState(0);
  const key = timeSheetLayoutKey(userId);
  const storedRef = useRef(stored);
  const widthRef = useRef(width);
  const dayRef = useRef(dayContent);
  storedRef.current = stored;
  widthRef.current = width;
  dayRef.current = dayContent;

  useEffect(() => {
    try {
      setStored(readStoredTimeSheetLayout(localStorage.getItem(key)));
    } catch {
      setStored(null);
    }
  }, [key]);

  const shown = useMemo(() => presentTimeSheetLayout(stored, width, dayContent), [stored, width, dayContent]);

  const persist = useCallback(
    (next: TimeSheetLayout) => {
      setStored(next);
      try {
        localStorage.setItem(key, JSON.stringify(next));
      } catch {
        /* this visit still moves */
      }
    },
    [key],
  );

  const userBase = useCallback((): TimeSheetLayout => {
    return storedRef.current ?? defaultTimeSheetLayout(widthRef.current > 0 ? widthRef.current : 1280);
  }, []);

  const setWidth = useCallback((next: number) => {
    const width = Math.max(0, Math.round(next));
    setWidthState((prev) => (prev === width ? prev : width));
  }, []);

  const setDayContent = useCallback((next: number) => {
    const height = Math.max(0, Math.round(next));
    setDayContentState((prev) => (prev === height ? prev : height));
  }, []);

  const move = useCallback(
    (id: TimeSheetPanelId, x: number, y: number) => {
      const current = presentTimeSheetLayout(storedRef.current, widthRef.current, dayRef.current);
      const moved = moveTimeSheetPanel(current, id, x, y, widthRef.current);
      const user = userBase();
      persist({ ...user, [id]: { ...user[id], x: moved[id].x, y: moved[id].y } });
    },
    [persist, userBase],
  );

  const resize = useCallback(
    (id: TimeSheetPanelId, w: number, h: number) => {
      const current = presentTimeSheetLayout(storedRef.current, widthRef.current, dayRef.current);
      const sized = resizeTimeSheetPanel(current, id, w, h, widthRef.current, dayRef.current);
      const user = userBase();
      persist({ ...user, [id]: { ...user[id], w: sized[id].w, h: sized[id].h } });
    },
    [persist, userBase],
  );

  const pin = useCallback(
    (id: TimeSheetPanelId) => {
      persist(toggleTimeSheetPin(userBase(), id));
    },
    [persist, userBase],
  );

  const reset = useCallback(() => {
    setStored(null);
    try {
      localStorage.removeItem(key);
    } catch {
      /* the row still returns this visit */
    }
  }, [key]);

  return { shown, setWidth, setDayContent, move, resize, pin, reset };
}

type Drag =
  | { kind: "move"; id: TimeSheetPanelId; pointer: number; ox: number; oy: number; x: number; y: number }
  | { kind: "resize"; id: TimeSheetPanelId; pointer: number; ox: number; oy: number; w: number; h: number };

export function TimeSheetBoard({
  layout,
  dayStraight,
  dayOt,
  dayCount,
  startTitle,
  startAside,
  jobs,
  categories,
  start,
  day,
}: {
  layout: TimeSheetLayoutApi;
  dayStraight: number;
  dayOt: number;
  dayCount: number;
  startTitle: string;
  startAside: ReactNode;
  jobs: ReactNode;
  categories: ReactNode;
  start: ReactNode;
  day: ReactNode;
}) {
  const canvasRef = useRef<HTMLDivElement>(null);
  const dayHeaderRef = useRef<HTMLDivElement>(null);
  const dayBodyRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<Drag | null>(null);
  const apiRef = useRef(layout);
  apiRef.current = layout;
  const [active, setActive] = useState<TimeSheetPanelId | null>(null);
  const { shown } = layout;

  useLayoutEffect(() => {
    const el = canvasRef.current;
    if (!el) return;
    const apply = () => apiRef.current.setWidth(el.clientWidth);
    apply();
    const observer = new ResizeObserver(apply);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    const header = dayHeaderRef.current;
    const body = dayBodyRef.current;
    if (!header || !body) return;
    const apply = () => apiRef.current.setDayContent(header.offsetHeight + body.scrollHeight + 2);
    apply();
    const observer = new ResizeObserver(apply);
    observer.observe(header);
    observer.observe(body);
    return () => observer.disconnect();
  }, [dayStraight, dayOt, dayCount]);

  useEffect(() => {
    function onMove(event: PointerEvent) {
      const drag = dragRef.current;
      if (!drag || event.pointerId !== drag.pointer) return;
      const dx = event.clientX - drag.ox;
      const dy = event.clientY - drag.oy;
      if (drag.kind === "move") apiRef.current.move(drag.id, drag.x + dx, drag.y + dy);
      else apiRef.current.resize(drag.id, drag.w + dx, drag.h + dy);
    }
    function onUp(event: PointerEvent) {
      const drag = dragRef.current;
      if (!drag || event.pointerId !== drag.pointer) return;
      dragRef.current = null;
      setActive(null);
      document.body.style.userSelect = "";
      document.body.style.cursor = "";
    }
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };
  }, []);

  function begin(event: ReactPointer<HTMLElement>, drag: Drag) {
    if (event.button !== 0 || shown[drag.id].pinned) return;
    event.preventDefault();
    event.stopPropagation();
    dragRef.current = drag;
    setActive(drag.id);
    document.body.style.userSelect = "none";
    document.body.style.cursor = drag.kind === "move" ? "grabbing" : "nwse-resize";
  }

  function onMoveKey(event: ReactKey<HTMLButtonElement>, id: TimeSheetPanelId) {
    if (shown[id].pinned) return;
    if (event.shiftKey) {
      const next = resizeNudgeTimeSheetPanel(shown, id, event.key, event.altKey, canvasRef.current?.clientWidth ?? 0, 0);
      if (!next) return;
      event.preventDefault();
      layout.resize(id, next[id].w, next[id].h);
      return;
    }
    const next = nudgeTimeSheetPanel(shown, id, event.key, event.altKey, canvasRef.current?.clientWidth ?? 0);
    if (!next) return;
    event.preventDefault();
    layout.move(id, next[id].x, next[id].y);
  }

  function onResizeKey(event: ReactKey<HTMLButtonElement>, id: TimeSheetPanelId) {
    const next = resizeNudgeTimeSheetPanel(shown, id, event.key, event.shiftKey, canvasRef.current?.clientWidth ?? 0, 0);
    if (!next) return;
    event.preventDefault();
    layout.resize(id, next[id].w, next[id].h);
  }

  const body: Record<TimeSheetPanelId, ReactNode> = { jobs, categories, start, day };
  const height = timeSheetCanvasHeight(shown);

  return (
    <div ref={canvasRef} className="relative mt-4 w-full" style={{ height }} data-testid="time-sheet-board">
      {TIME_ORDER.map((id) => {
        const box = shown[id];
        const pinned = box.pinned;
        const label = LABEL[id];
        const title = id === "start" ? startTitle : label;
        return (
          <section
            key={id}
            data-help={id === "jobs" ? "time-jobs" : id === "categories" ? "time-categories" : id === "start" ? "time-grid" : "time-day-list"}
            data-testid={`time-panel-${id}`}
            data-pinned={pinned ? "yes" : "no"}
            aria-label={label}
            className={cn(
              "absolute rounded-sm border border-border bg-bg",
              id === "day" ? "overflow-visible" : "flex flex-col overflow-hidden",
              active === id && "z-20",
            )}
            style={{ left: box.x, top: box.y, width: box.w, height: box.h }}
          >
            <div ref={id === "day" ? dayHeaderRef : undefined} className="flex shrink-0 items-center gap-1 px-1 pt-1">
              <button
                type="button"
                data-testid={`time-panel-move-${id}`}
                className="inline-flex size-7 shrink-0 cursor-grab items-center justify-center rounded-sm text-muted touch-none hover:bg-raised hover:text-fg focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-fg active:cursor-grabbing disabled:cursor-default disabled:opacity-40"
                aria-label={pinned ? `${label} is pinned` : `Move ${label}`}
                title={pinned ? "Pinned. Unpin to move." : "Drag to move. Arrow keys move. Shift+arrow keys resize."}
                aria-keyshortcuts="ArrowUp ArrowDown ArrowLeft ArrowRight"
                disabled={pinned}
                onPointerDown={(event) => begin(event, { kind: "move", id, pointer: event.pointerId, ox: event.clientX, oy: event.clientY, x: box.x, y: box.y })}
                onKeyDown={(event) => onMoveKey(event, id)}
              >
                <GripVertical className="size-4" aria-hidden />
              </button>
              <div className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2">
                <p className="text-[11px] uppercase tracking-wide text-muted">{title}</p>
                {id === "day" ? (
                  <p className="whitespace-pre font-mono text-base font-semibold leading-none text-fg" data-testid="time-day-totals">
                    {`ST ${formatDayHours(dayStraight)}  OT ${formatDayHours(dayOt)}`}
                  </p>
                ) : null}
                {id === "start" ? startAside : null}
              </div>
              <button
                type="button"
                data-testid={`time-panel-pin-${id}`}
                className="inline-flex size-7 shrink-0 items-center justify-center rounded-sm text-fg hover:bg-raised focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-fg"
                aria-pressed={pinned}
                aria-label={pinned ? `Unpin ${label}` : `Pin ${label}`}
                title={pinned ? `Unpin ${label}. Position and size stay locked.` : `Pin ${label}. Locks position and size.`}
                onClick={() => layout.pin(id)}
              >
                {pinned ? <Pin className="size-4" aria-hidden /> : <PinOff className="size-4" aria-hidden />}
              </button>
            </div>
            <div ref={id === "day" ? dayBodyRef : undefined} className={id === "day" ? "px-2 pb-7" : "min-h-0 flex-1 overflow-hidden px-1 pb-1"}>
              {body[id]}
            </div>
            {pinned ? null : (
              <button
                type="button"
                data-testid={`time-panel-resize-${id}`}
                aria-label={`Resize ${label}`}
                title="Drag to resize. Arrow keys resize."
                className="absolute bottom-0.5 right-0.5 size-7 cursor-nwse-resize rounded-sm border-b-2 border-r-2 border-fg/70 touch-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-fg"
                onPointerDown={(event) => begin(event, { kind: "resize", id, pointer: event.pointerId, ox: event.clientX, oy: event.clientY, w: box.w, h: box.h })}
                onKeyDown={(event) => onResizeKey(event, id)}
              />
            )}
          </section>
        );
      })}
    </div>
  );
}

const TIME_ORDER: TimeSheetPanelId[] = ["jobs", "categories", "start", "day"];
