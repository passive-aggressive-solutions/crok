import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { cn } from "@/lib/cn";
import {
  DOCK_HIDE_MS,
  DOCK_PEEK_MS,
  emptyDocks,
  readDocks,
  setDockMode,
  writeDocks,
  type DockMode,
  type DockSide,
  type DockState,
} from "@/lib/estimate-builder-pin";

export function useBuilderDocks(userId: string): {
  docks: DockState;
  setMode: (side: DockSide, mode: DockMode) => void;
} {
  const [docks, setDocks] = useState<DockState>(emptyDocks);
  useEffect(() => {
    if (!userId || typeof window === "undefined") return;
    setDocks(readDocks(window.localStorage, userId));
  }, [userId]);
  const setMode = useCallback(
    (side: DockSide, mode: DockMode) => {
      setDocks((current) => {
        const next = setDockMode(current, side, mode);
        if (typeof window !== "undefined") writeDocks(window.localStorage, userId, next);
        return next;
      });
    },
    [userId],
  );
  return { docks, setMode };
}

function PinMark({ filled }: { filled: boolean }) {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true" className="size-3.5">
      <path
        d="M6.2 2.2h3.6l-.5 3.8 2 1.2v1.3H8.7v4.3H7.3V8.5H4.7V7.2l2-1.2-.5-3.8z"
        fill={filled ? "currentColor" : "none"}
        stroke="currentColor"
        strokeWidth="1.2"
      />
    </svg>
  );
}

/**
 * A side panel that stays in the grid when pinned, and slides over the canvas
 * when set to auto-hide. The grid column does not change while it slides.
 */
export function BuilderDock({
  side,
  mode,
  onMode,
  peekKey,
  label,
  rail,
  className,
  children,
}: {
  side: DockSide;
  mode: DockMode;
  onMode: (mode: DockMode) => void;
  peekKey?: string | null;
  label: string;
  rail: string;
  className?: string;
  children: ReactNode;
}) {
  const [hover, setHover] = useState(false);
  const [peek, setPeek] = useState(false);
  const hideTimer = useRef(0);
  useEffect(() => {
    if (mode !== "auto" || !peekKey) return;
    setPeek(true);
    const timer = window.setTimeout(() => setPeek(false), DOCK_PEEK_MS);
    return () => window.clearTimeout(timer);
  }, [mode, peekKey]);
  useEffect(() => () => window.clearTimeout(hideTimer.current), []);
  const auto = mode === "auto";
  const open = !auto || hover || peek;
  const pinned = mode === "pinned";
  const clearHide = () => window.clearTimeout(hideTimer.current);
  const armHide = () => {
    clearHide();
    hideTimer.current = window.setTimeout(() => setHover(false), DOCK_HIDE_MS);
  };
  const onTouch = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.pointerType !== "touch") return;
    setHover(true);
    clearHide();
    hideTimer.current = window.setTimeout(() => setHover(false), DOCK_PEEK_MS);
  };
  return (
    <div
      className={cn(
        "builder-dock h-full min-h-0 flex-col",
        side === "library" ? "builder-dock-library" : "builder-dock-inspector",
        auto && "is-auto",
        open && "is-open",
        className,
      )}
      data-testid={`builder-dock-${side}`}
      onPointerEnter={() => {
        clearHide();
        setHover(true);
      }}
      onPointerLeave={armHide}
      onPointerUp={onTouch}
    >
      <button
        type="button"
        className="builder-dock-rail"
        data-testid={`builder-dock-rail-${side}`}
        aria-expanded={open}
        aria-label={open ? `Hide ${label}` : `Show ${label}`}
        onClick={() => setHover(true)}
      >
        {rail}
      </button>
      <div className="builder-dock-panel" aria-hidden={auto && !open ? true : undefined}>
        <div className="builder-dock-head">
          <span className="truncate text-xs font-semibold">{label}</span>
          <button
            type="button"
            className="builder-pin"
            data-testid={`builder-dock-pin-${side}`}
            aria-pressed={pinned}
            aria-label={pinned ? `Auto-hide ${label}` : `Pin ${label} open`}
            title={pinned ? "Auto-hide" : "Pin open"}
            onClick={() => onMode(pinned ? "auto" : "pinned")}
          >
            <PinMark filled={pinned} />
          </button>
        </div>
        <div className="builder-dock-body">{children}</div>
      </div>
    </div>
  );
}
