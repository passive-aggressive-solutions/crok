import { useRef, useState } from "react";
import { cn } from "@/lib/cn";
import { formatMin, snapQuarter } from "@/lib/time";

const START = 6 * 60;
const END = 22 * 60;
const SPAN = END - START;

export type DayBar = {
  id: number;
  inMin: number;
  outMin: number;
  label: string;
  pay: "straight" | "ot";
};

function clamp(n: number) {
  return Math.max(START, Math.min(END, snapQuarter(n)));
}

function at(clientX: number, rail: HTMLDivElement) {
  const box = rail.getBoundingClientRect();
  const t = box.width <= 0 ? 0 : (clientX - box.left) / box.width;
  return clamp(START + t * SPAN);
}

export function DayRail({
  bars,
  draft,
  onDraft,
  onCommit,
  onPick,
}: {
  bars: DayBar[];
  draft: { inMin: number; outMin: number } | null;
  onDraft: (next: { inMin: number; outMin: number } | null) => void;
  onCommit: (next: { inMin: number; outMin: number }) => void;
  onPick: (id: number) => void;
}) {
  const rail = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<null | { mode: "paint" | "move" | "start" | "end"; origin: number; inMin: number; outMin: number }>(null);

  function move(clientX: number) {
    if (!drag || !rail.current) return;
    const now = at(clientX, rail.current);
    const delta = now - drag.origin;
    if (drag.mode === "paint") onDraft({ inMin: Math.min(drag.origin, now), outMin: Math.max(drag.origin, now) });
    if (drag.mode === "move") {
      const width = drag.outMin - drag.inMin;
      const inMin = clamp(drag.inMin + delta);
      onDraft({ inMin, outMin: Math.min(END, inMin + width) });
    }
    if (drag.mode === "start") onDraft({ inMin: Math.min(now, drag.outMin - 15), outMin: drag.outMin });
    if (drag.mode === "end") onDraft({ inMin: drag.inMin, outMin: Math.max(now, drag.inMin + 15) });
  }

  function finish() {
    if (draft && draft.outMin - draft.inMin >= 15) onCommit(draft);
    setDrag(null);
  }

  const ticks = [6, 8, 10, 12, 14, 16, 18, 20, 22];
  const shown = draft ? [{ id: -1, ...draft, label: "New", pay: "straight" as const }, ...bars] : bars;

  return (
    <div className="min-w-0">
      <p className="text-xs font-semibold uppercase tracking-wide text-muted">Selected day</p>
      <div
        ref={rail}
        className="relative mt-2 h-28 cursor-crosshair rounded-md border border-border bg-bg"
        onPointerDown={(e) => {
          if (!rail.current || (e.target as HTMLElement).dataset.handle) return;
          const origin = at(e.clientX, rail.current);
          setDrag({ mode: "paint", origin, inMin: origin, outMin: origin });
          onDraft({ inMin: origin, outMin: origin });
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onPointerMove={(e) => move(e.clientX)}
        onPointerUp={finish}
      >
        {ticks.map((hour) => (
          <span
            key={hour}
            className="absolute top-0 h-full border-l border-border/70 text-[10px] text-muted"
            style={{ left: `${((hour * 60 - START) / SPAN) * 100}%` }}
          >
            <span className="pl-1">{hour}</span>
          </span>
        ))}
        {shown.map((bar) => {
          const left = ((bar.inMin - START) / SPAN) * 100;
          const width = ((bar.outMin - bar.inMin) / SPAN) * 100;
          return (
            <button
              key={bar.id}
              type="button"
              className={cn(
                "absolute top-7 h-12 rounded-sm px-2 text-left text-[11px] text-fg",
                bar.pay === "ot" ? "bg-warn/30" : "bg-primary/25",
                bar.id < 0 && "ring-1 ring-primary",
              )}
              style={{ left: `${left}%`, width: `${Math.max(width, 1.5)}%` }}
              onClick={() => bar.id > 0 && onPick(bar.id)}
              onPointerDown={(e) => {
                if (!rail.current || bar.id < 0) return;
                e.stopPropagation();
                setDrag({ mode: "move", origin: at(e.clientX, rail.current), inMin: bar.inMin, outMin: bar.outMin });
                onDraft({ inMin: bar.inMin, outMin: bar.outMin });
              }}
            >
              <span className="block truncate">{bar.label}</span>
              <span className="font-mono text-[10px]">{formatMin(bar.inMin)}–{formatMin(bar.outMin)}</span>
              <span data-handle="start" className="absolute inset-y-0 left-0 w-1.5 cursor-ew-resize" onPointerDown={(e) => { e.stopPropagation(); if (!rail.current) return; setDrag({ mode: "start", origin: at(e.clientX, rail.current), inMin: bar.inMin, outMin: bar.outMin }); }} />
              <span data-handle="end" className="absolute inset-y-0 right-0 w-1.5 cursor-ew-resize" onPointerDown={(e) => { e.stopPropagation(); if (!rail.current) return; setDrag({ mode: "end", origin: at(e.clientX, rail.current), inMin: bar.inMin, outMin: bar.outMin }); }} />
            </button>
          );
        })}
      </div>
      <p className="mt-1 text-[11px] text-muted">Drag the open rail to paint the shift. Drag a bar to move it. Drag either end to stretch it.</p>
    </div>
  );
}
