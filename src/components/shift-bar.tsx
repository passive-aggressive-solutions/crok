import { useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { cn } from "@/lib/cn";
import { contiguousRun, hourLabel, rangeHours, type ClockStyle } from "@/lib/shift-hours";

type Run = { start: number; len: number };
type Drag = { mode: "paint"; anchor: number } | { mode: "start" | "end" };

/**
 * One 24-hour bar (12 AM … 11 PM). Painted hours are the selected shift (Day or Night).
 * Drag across the bar to paint Day, or drag either handle (an end can pass midnight).
 * Handles are sliders: focus one and use the arrow keys. Works with mouse, pen and touch.
 */
export function ShiftBar({ day, name = "Day", style, onChange }: { day: number[]; name?: string; style: ClockStyle; onChange: (day: number[]) => void }) {
  const bar = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [live, setLive] = useState<Run | null>(null);
  const stored = contiguousRun(day);
  const run = live ?? (stored && stored.len < 24 ? stored : null);
  const on = new Set(run ? rangeHours(run.start, run.len) : day);
  const end = run ? (run.start + run.len) % 24 : 0;

  function at(clientX: number, boundary: boolean) {
    const r = bar.current!.getBoundingClientRect();
    const x = Math.min(Math.max((clientX - r.left) / r.width, 0), 0.9999) * 24;
    return boundary ? Math.round(x) % 24 : Math.floor(x);
  }
  function moveStart(b: number, from: Run): Run | null {
    const e = (from.start + from.len) % 24;
    const len = (e - b + 24) % 24;
    return len >= 1 ? { start: b, len } : null;
  }
  function moveEnd(b: number, from: Run): Run | null {
    const len = (b - from.start + 24) % 24;
    return len >= 1 ? { start: from.start, len } : null;
  }
  function commit(next: Run | null) {
    setDrag(null);
    setLive(null);
    if (next) onChange(rangeHours(next.start, next.len));
  }

  function down(e: PointerEvent<HTMLDivElement>, mode: "paint" | "start" | "end") {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    bar.current!.setPointerCapture(e.pointerId);
    if (mode === "paint" || !run) {
      const h = at(e.clientX, false);
      setDrag({ mode: "paint", anchor: h });
      setLive({ start: h, len: 1 });
    } else {
      setDrag({ mode });
      setLive(run);
    }
  }
  function move(e: PointerEvent<HTMLDivElement>) {
    if (!drag || !live) return;
    if (drag.mode === "paint") {
      const h = at(e.clientX, false);
      const lo = Math.min(h, drag.anchor);
      setLive({ start: lo, len: Math.min(23, Math.abs(h - drag.anchor) + 1) });
      return;
    }
    const b = at(e.clientX, true);
    const next = drag.mode === "start" ? moveStart(b, live) : moveEnd(b, live);
    if (next && next.len <= 23) setLive(next);
  }

  function key(e: KeyboardEvent, which: "start" | "end") {
    if (!run) return;
    const step = e.key === "ArrowLeft" || e.key === "ArrowDown" ? -1 : e.key === "ArrowRight" || e.key === "ArrowUp" ? 1 : 0;
    if (!step) return;
    e.preventDefault();
    const b = ((which === "start" ? run.start : end) + step + 24) % 24;
    const next = which === "start" ? moveStart(b, run) : moveEnd(b, run);
    if (next && next.len <= 23) onChange(rangeHours(next.start, next.len));
  }

  const handle = (which: "start" | "end", b: number) => (
    <div
      role="slider"
      tabIndex={0}
      aria-label={`${name} ${which === "start" ? "starts" : "ends"}`}
      aria-valuemin={0}
      aria-valuemax={23}
      aria-valuenow={b}
      aria-valuetext={hourLabel(b, style)}
      onPointerDown={(e) => down(e, which)}
      onKeyDown={(e) => key(e, which)}
      className="absolute -top-1.5 bottom-[-6px] z-10 flex w-5 -translate-x-1/2 cursor-ew-resize touch-none items-stretch justify-center outline-none focus-visible:[&>span]:ring-2 focus-visible:[&>span]:ring-primary"
      style={{ left: `${(b / 24) * 100}%` }}
    >
      <span className="w-1.5 rounded-full bg-fg" />
    </div>
  );

  return (
    <div className="select-none">
      <div
        ref={bar}
        className="relative mt-2 grid h-10 touch-none overflow-visible rounded-md border border-border"
        style={{ gridTemplateColumns: "repeat(24, minmax(0, 1fr))" }}
        onPointerDown={(e) => down(e, "paint")}
        onPointerMove={move}
        onPointerUp={() => commit(live)}
        onPointerCancel={() => { setDrag(null); setLive(null); }}
        aria-label={`${name} shift hours. Drag to paint, or drag a handle past midnight.`}
      >
        {Array.from({ length: 24 }, (_, h) => (
          <div
            key={h}
            title={hourLabel(h, style)}
            className={cn(
              "h-full cursor-crosshair border-r border-border/60 last:border-r-0",
              on.has(h) ? "bg-primary/70" : "bg-raised",
              h === 0 && "rounded-l-md",
              h === 23 && "rounded-r-md",
            )}
          />
        ))}
        {run ? handle("start", run.start) : null}
        {run ? handle("end", end) : null}
      </div>
      <div className="relative mt-1 h-4 text-[10px] text-muted" aria-hidden>
        {[0, 3, 6, 9, 12, 15, 18, 21].map((h) => (
          <span key={h} className="absolute -translate-x-1/2 whitespace-nowrap first:translate-x-0" style={{ left: `${(h / 24) * 100}%` }}>
            {hourLabel(h, style)}
          </span>
        ))}
      </div>
    </div>
  );
}
