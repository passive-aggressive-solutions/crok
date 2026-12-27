import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { openCount } from "@/lib/link-cubby-targets-core";
import { useLinkCubby } from "./context";
import { Icon, TYPE_HUE, TypeIcon } from "./icons";
import { SPRING_CLOSE, SPRING_OPEN, SPRING_SOFT, usePrefersReducedMotion, useSpringVar } from "./springs";
import type { LinkCubbyDrawer, LinkCubbyItem } from "./types";

/** Cabinet geometry in design pixels (the whole cabinet is scaled to fit the viewport). */
const CELL_W = 232;
const CELL_H = 176;
const GAP = 16;
const PAD = 28;
const TOP = 34;
const BASE = 38;
const DEPTH = 205; // drawer box depth
const MAX_CARDS = 4;

interface Layout {
  cols: number;
  rows: number;
  w: number;
  h: number;
}
export function layoutFor(count: number): Layout {
  const cols = Math.min(3, Math.max(count, 2));
  const rows = Math.max(1, Math.ceil(count / cols));
  return { cols, rows, w: PAD * 2 + cols * CELL_W + (cols - 1) * GAP, h: TOP + BASE + rows * CELL_H + (rows - 1) * GAP };
}

const dragState: { itemId: string | null } = { itemId: null };
export const DRAG_MIME = "application/x-lcubby-item";
export const startItemDrag = (e: React.DragEvent, itemId: string) => {
  dragState.itemId = itemId;
  e.dataTransfer.setData(DRAG_MIME, itemId);
  e.dataTransfer.setData("text/plain", itemId);
  e.dataTransfer.effectAllowed = "move";
};
export const endItemDrag = () => {
  dragState.itemId = null;
};

export function Cabinet({ onFit }: { onFit?: (w: number, h: number) => void }) {
  const cubby = useLinkCubby();
  const { drawers } = cubby.data;
  const lay = layoutFor(drawers.length);
  const reduced = usePrefersReducedMotion();
  const cabRef = useRef<HTMLDivElement>(null);
  const [tilt, setTilt] = useState({ x: 0, y: 0 });
  const [dragOver, setDragOver] = useState<string | null>(null);

  useLayoutEffect(() => onFit?.(lay.w, lay.h), [lay.w, lay.h, onFit]);

  // Parallax: cabinet leans gently toward the pointer.
  useSpringVar(cabRef, "--px", reduced ? 0 : tilt.x, SPRING_SOFT, reduced, 0);
  useSpringVar(cabRef, "--py", reduced ? 0 : tilt.y, SPRING_SOFT, reduced, 0);
  // Camera dips to look into the open drawer (so its interior is visible).
  useSpringVar(cabRef, "--look", cubby.openDrawerId ? 1 : 0, { stiffness: 110, damping: 17 }, reduced, 0);
  useEffect(() => {
    const move = (e: PointerEvent) => {
      const q = (v: number) => Math.round(v * 8) / 8;
      setTilt({ x: q((e.clientX / innerWidth) * 2 - 1), y: q((e.clientY / innerHeight) * 2 - 1) });
    };
    window.addEventListener("pointermove", move, { passive: true });
    return () => window.removeEventListener("pointermove", move);
  }, []);

  const onKeyNav = (e: React.KeyboardEvent) => {
    const keys: Record<string, [number, number]> = { ArrowRight: [1, 0], ArrowLeft: [-1, 0], ArrowDown: [0, 1], ArrowUp: [0, -1] };
    const d = keys[e.key];
    if (!d) return;
    const fronts = Array.from(cabRef.current?.querySelectorAll<HTMLButtonElement>(".lcubby-front[data-drawer]") ?? []);
    const i = fronts.indexOf(document.activeElement as HTMLButtonElement);
    if (i < 0) return;
    const n = i + d[0] + d[1] * lay.cols;
    if (n >= 0 && n < fronts.length) {
      e.preventDefault();
      fronts[n].focus();
    }
  };

  // frame pieces
  const cx = (c: number) => PAD + c * (CELL_W + GAP);
  const cy = (r: number) => TOP + r * (CELL_H + GAP);
  const innerW = lay.w - PAD * 2;
  const pieces: { k: string; x: number; y: number; w: number; h: number; cls?: string }[] = [
    { k: "top", x: 0, y: 0, w: lay.w, h: TOP, cls: "rail" },
    { k: "base", x: 0, y: lay.h - BASE, w: lay.w, h: BASE, cls: "plinth" },
    { k: "l", x: 0, y: TOP, w: PAD, h: lay.h - TOP - BASE, cls: "stile" },
    { k: "r", x: lay.w - PAD, y: TOP, w: PAD, h: lay.h - TOP - BASE, cls: "stile" },
  ];
  for (let r = 0; r < lay.rows; r++)
    for (let c = 1; c < lay.cols; c++) pieces.push({ k: `v${r}${c}`, x: cx(c) - GAP, y: cy(r), w: GAP, h: CELL_H, cls: "div" });
  for (let r = 1; r < lay.rows; r++) pieces.push({ k: `h${r}`, x: PAD, y: cy(r) - GAP, w: innerW, h: GAP, cls: "div" });

  const slots = lay.cols * lay.rows;
  const ghostIndex = drawers.length < slots ? drawers.length : -1;

  return (
    <div className="lcubby-fitbox" style={{ width: lay.w, height: lay.h }}>
      <div className="lcubby-ground" style={{ width: lay.w }} />
      <div className="lcubby-stage">
        <div
          ref={cabRef}
          className="lcubby-cabinet"
          style={{ width: lay.w, height: lay.h }}
          data-has-open={cubby.openDrawerId ? "true" : "false"}
          onKeyDown={onKeyNav}
          role="group"
          aria-label="Knapsack cabinet"
        >
          {/* shell: top & sides (visible through perspective) */}
          <div className="lcubby-shell lcubby-shell-top" style={{ width: lay.w, height: DEPTH + 20, top: -(DEPTH + 20) }} />
          <div className="lcubby-shell lcubby-shell-left" style={{ width: DEPTH + 20, height: lay.h, left: -(DEPTH + 20) }} />
          <div className="lcubby-shell lcubby-shell-right" style={{ width: DEPTH + 20, height: lay.h, left: lay.w }} />
          {pieces.map((p) => (
            <div key={p.k} className={`lcubby-piece lcubby-piece-${p.cls}`} style={{ left: p.x, top: p.y, width: p.w, height: p.h }} />
          ))}
          <div className="lcubby-crown" style={{ width: lay.w }}>
            <span>CUBBY</span>
          </div>

          {Array.from({ length: slots }).map((_, idx) => {
            const r = Math.floor(idx / lay.cols);
            const c = idx % lay.cols;
            const style = { left: cx(c), top: cy(r), width: CELL_W, height: CELL_H, ["--i" as string]: idx };
            const drawer = drawers[idx];
            if (drawer)
              return (
                <DrawerUnit
                  key={drawer.id}
                  drawer={drawer}
                  style={style}
                  isOpen={cubby.openDrawerId === drawer.id}
                  dragOver={dragOver === drawer.id}
                  setDragOver={setDragOver}
                />
              );
            if (idx === ghostIndex)
              return (
                <div key="ghost" className="lcubby-cell" style={style}>
                  <Cavity />
                  <button
                    className="lcubby-ghost"
                    onClick={() => {
                      const id = cubby.addDrawer();
                      if (id) window.setTimeout(() => cubby.setOpenDrawer(id), 120);
                    }}
                    aria-label="Add a new drawer"
                  >
                    <span className="lcubby-ghost-plus">{Icon.plus}</span>
                    <span>New drawer</span>
                  </button>
                </div>
              );
            return (
              <div key={`blank${idx}`} className="lcubby-cell" style={style}>
                <Cavity />
                <div className="lcubby-blank" />
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

function Cavity() {
  return (
    <>
      <div className="lcubby-cav lcubby-cav-back" />
      <div className="lcubby-cav lcubby-cav-left" />
      <div className="lcubby-cav lcubby-cav-right" />
      <div className="lcubby-cav lcubby-cav-top" />
      <div className="lcubby-cav lcubby-cav-bottom" />
    </>
  );
}

function DrawerUnit({
  drawer,
  style,
  isOpen,
  dragOver,
  setDragOver,
}: {
  drawer: LinkCubbyDrawer;
  style: React.CSSProperties;
  isOpen: boolean;
  dragOver: boolean;
  setDragOver(id: string | null): void;
}) {
  const cubby = useLinkCubby();
  const reduced = usePrefersReducedMotion();
  const cellRef = useRef<HTMLDivElement>(null);
  const frontRef = useRef<HTMLButtonElement>(null);
  useSpringVar(cellRef, "--p", isOpen ? 1 : 0, (up) => (up ? SPRING_OPEN : SPRING_CLOSE), reduced, 0);

  const toggle = () => cubby.setOpenDrawer(isOpen ? null : drawer.id);
  const total = drawer.items.length;
  const n = openCount(drawer.items);

  const onMove = (e: React.PointerEvent) => {
    const el = frontRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    el.style.setProperty("--mx", `${((e.clientX - r.left) / r.width) * 100}%`);
    el.style.setProperty("--my", `${((e.clientY - r.top) / r.height) * 100}%`);
  };

  const cards: { item?: LinkCubbyItem; more?: number; empty?: boolean }[] =
    total === 0
      ? [{ empty: true }]
      : total <= MAX_CARDS
        ? drawer.items.map((item) => ({ item }))
        : [...drawer.items.slice(0, MAX_CARDS - 1).map((item) => ({ item })), { more: total - (MAX_CARDS - 1) }];

  return (
    <div
      ref={cellRef}
      className="lcubby-cell"
      style={style}
      data-open={isOpen}
      data-dragover={dragOver}
    >
      <Cavity />
      <div className="lcubby-cast" />
      <div className="lcubby-drawer">
        {/* box: sides, back, floor (interior is visible from above) */}
        <div className="lcubby-box lcubby-box-left" />
        <div className="lcubby-box lcubby-box-right" />
        <div className="lcubby-box lcubby-box-back" />
        <div className="lcubby-box lcubby-box-floor" />
        <div className="lcubby-floor-led" style={{ ["--hue" as string]: drawer.hue }} />

        <div className="lcubby-cards" aria-hidden={!isOpen}>
          {cards.map((c, idx) => {
            const k = cards.length - 1 - idx; // first item = farthest (top of the stair-step)
            const common = { ["--k" as string]: k, ["--tilt" as string]: `${((idx * 37) % 5) - 2}` } as React.CSSProperties;
            if (c.item) {
              const it = c.item;
              return (
                <button
                  key={it.id}
                  tabIndex={isOpen ? 0 : -1}
                  draggable
                  onDragStart={(e) => startItemDrag(e, it.id)}
                  onDragEnd={endItemDrag}
                  className="lcubby-card"
                  style={{ ...common, ["--hue" as string]: TYPE_HUE[it.type] }}
                  onClick={() => cubby.openLink(it)}
                  data-locked={it.access && it.access !== "open" ? it.access : undefined}
                  title={it.redacted ? it.title : `${it.title}\n${it.url}`}
                >
                  <TypeIcon type={it.type} className="lcubby-card-icon" />
                  <span className="lcubby-card-title">{it.title}</span>
                </button>
              );
            }
            return (
              <div key={c.empty ? "empty" : "more"} className="lcubby-card lcubby-card-ghost" style={{ ...common, ["--hue" as string]: drawer.hue }}>
                <span className="lcubby-card-title">{c.empty ? "Empty — add a link" : `+${c.more} more`}</span>
              </div>
            );
          })}
        </div>

        <div className="lcubby-front-top" />
        <button
          ref={frontRef}
          type="button"
          data-drawer={drawer.id}
          className="lcubby-front"
          aria-expanded={isOpen}
          aria-label={`${drawer.name} drawer, ${n} ${n === 1 ? "item" : "items"}${total > n ? `, ${total - n} unavailable` : ""}. ${isOpen ? "Close" : "Open"}`}
          onClick={toggle}
          onPointerMove={onMove}
          onDragOver={(e) => {
            if (!dragState.itemId) return;
            e.preventDefault();
            e.dataTransfer.dropEffect = "move";
            setDragOver(drawer.id);
          }}
          onDragLeave={() => setDragOver(null)}
          onDrop={(e) => {
            e.preventDefault();
            const id = e.dataTransfer.getData(DRAG_MIME) || dragState.itemId;
            setDragOver(null);
            if (id) cubby.moveItem(id, drawer.id);
            dragState.itemId = null;
          }}
        >
          <span className="lcubby-front-panel" />
          <span className="lcubby-label">
            <span className="lcubby-led" style={{ ["--hue" as string]: drawer.hue }} />
            <span className="lcubby-label-text">{drawer.name}</span>
            <span className="lcubby-count">{n}</span>
          </span>
          <span className="lcubby-handle">
            <i />
            <b />
            <i />
          </span>
          <span className="lcubby-sheen" />
        </button>
      </div>
    </div>
  );
}
