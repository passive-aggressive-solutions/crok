import { GripVertical } from "lucide-react";
import { useEffect, useRef, useState, type KeyboardEvent as ReactKey, type PointerEvent as ReactPointer } from "react";
import { cn } from "@/lib/cn";

export type DropPlace = "before" | "after";

type Drag = {
  id: number;
  group: string;
  label: string;
  pointerId: number;
  originX: number;
  originY: number;
  x: number;
  y: number;
  active: boolean;
  overId: number | null;
  place: DropPlace;
};

const THRESHOLD_PX = 8;

function hit(x: number, y: number, group: string, movingId: number): { id: number; place: DropPlace } | null {
  const element = document.elementFromPoint(x, y);
  if (!(element instanceof Element)) return null;
  const row = element.closest<HTMLElement>(`[data-reorder-group="${group}"]`);
  const raw = row?.dataset.reorderId;
  const id = Number(raw);
  if (!row || !Number.isInteger(id) || id === movingId) return null;
  const rect = row.getBoundingClientRect();
  return { id, place: y < rect.top + rect.height / 2 ? "before" : "after" };
}

function autoScroll(clientY: number, group: string): void {
  const scroller = document.querySelector(`[data-reorder-scroll="${group}"]`);
  const edge = 56;
  if (scroller instanceof HTMLElement) {
    const rect = scroller.getBoundingClientRect();
    if (clientY < rect.top + edge) scroller.scrollBy({ top: -16 });
    else if (clientY > rect.bottom - edge) scroller.scrollBy({ top: 16 });
    return;
  }
  if (clientY < edge) window.scrollBy({ top: -16 });
  else if (clientY > window.innerHeight - edge) window.scrollBy({ top: 16 });
}

export function useReorderDrag(
  onDrop: (movingId: number, overId: number, place: DropPlace, group: string) => void,
) {
  const [drag, setDrag] = useState<Drag | null>(null);
  const dragRef = useRef<Drag | null>(null);
  const onDropRef = useRef(onDrop);
  onDropRef.current = onDrop;

  useEffect(() => {
    function finish(current: Drag) {
      if (!current.active || current.overId == null) return;
      onDropRef.current(current.id, current.overId, current.place, current.group);
    }

    function onMove(event: PointerEvent) {
      const current = dragRef.current;
      if (!current || event.pointerId !== current.pointerId) return;
      const distance = Math.hypot(event.clientX - current.originX, event.clientY - current.originY);
      if (!current.active && distance < THRESHOLD_PX) return;
      const over = hit(event.clientX, event.clientY, current.group, current.id);
      const next: Drag = {
        ...current,
        active: true,
        x: event.clientX,
        y: event.clientY,
        overId: over?.id ?? null,
        place: over?.place ?? "before",
      };
      dragRef.current = next;
      setDrag(next);
      autoScroll(event.clientY, current.group);
    }

    function onUp(event: PointerEvent) {
      const current = dragRef.current;
      if (!current || event.pointerId !== current.pointerId) return;
      dragRef.current = null;
      setDrag(null);
      if (!current.active) return;
      window.addEventListener(
        "click",
        (click) => {
          click.preventDefault();
          click.stopPropagation();
        },
        { capture: true, once: true },
      );
      finish(current);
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

  function begin(event: ReactPointer<HTMLButtonElement>, id: number, label: string, group: string) {
    if (event.button !== 0) return;
    if (dragRef.current?.active) return;
    const next: Drag = {
      id,
      group,
      label,
      pointerId: event.pointerId,
      originX: event.clientX,
      originY: event.clientY,
      x: event.clientX,
      y: event.clientY,
      active: false,
      overId: null,
      place: "before",
    };
    dragRef.current = next;
  }

  function placeFor(id: number): DropPlace | null {
    if (!drag?.active || drag.overId !== id) return null;
    return drag.place;
  }

  return { draggingId: drag?.active ? drag.id : null, begin, placeFor, drag };
}

export function ReorderGrip({
  label,
  disabled,
  onPointerDown,
  onKeyDown,
}: {
  label: string;
  disabled?: boolean;
  onPointerDown: (event: ReactPointer<HTMLButtonElement>) => void;
  onKeyDown: (event: ReactKey<HTMLButtonElement>) => void;
}) {
  return (
    <button
      type="button"
      className="inline-flex h-7 w-7 shrink-0 cursor-grab items-center justify-center rounded-sm text-muted touch-none hover:bg-raised hover:text-fg focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-fg active:cursor-grabbing disabled:cursor-default disabled:opacity-40"
      aria-label={`Reorder ${label}`}
      title="Drag to reorder"
      aria-keyshortcuts="ArrowUp ArrowDown"
      data-reorder-handle=""
      disabled={disabled}
      onPointerDown={onPointerDown}
      onKeyDown={onKeyDown}
    >
      <GripVertical className="size-4" aria-hidden />
    </button>
  );
}

export function ReorderGhost({ drag }: { drag: { active: boolean; x: number; y: number; label: string } | null }) {
  if (!drag?.active) return null;
  return (
    <div
      className="pointer-events-none fixed z-[70] -translate-x-1/2 -translate-y-full rounded-sm bg-fg px-2 py-1 text-xs text-bg"
      style={{ left: drag.x, top: drag.y }}
    >
      {drag.label}
    </div>
  );
}

export function reorderMark(place: DropPlace | null, dragging: boolean): string {
  return cn(
    dragging && "opacity-60",
    place === "before" && "shadow-[inset_0_2px_0_0] shadow-fg",
    place === "after" && "shadow-[inset_0_-2px_0_0] shadow-fg",
  );
}
