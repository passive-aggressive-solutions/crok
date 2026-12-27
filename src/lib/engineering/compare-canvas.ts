/**
 * The 2D canvas Compare draws on for Overlay, and for Side by side when WebGL is blocked.
 * Pan and zoom never touch React state: the view lives in a small store, a pointer move only
 * schedules one requestAnimationFrame, the backing store is resized only when the box changes,
 * and while a drag runs the last full frame is shifted instead of redrawing every triangle.
 * Two canvases sharing one store stay in step for Side by side.
 */
import { BASIC_VIEW_BACKGROUND, zoomAt, type View } from "./dxf-flat.ts";

export type Painter = (
  ctx: CanvasRenderingContext2D,
  view: View,
  width: number,
  height: number,
) => void;

/** Shared pan and zoom for one or two canvases. */
export class ViewStore {
  private listeners = new Set<() => void>();
  private active = 0;
  private current: View;
  /** True until the person pans or zooms; a resize then refits instead of keeping the old view. */
  auto = true;
  constructor(initial: View) {
    this.current = initial;
  }

  get(): View {
    return this.current;
  }

  get interacting(): boolean {
    return this.active > 0;
  }

  set(view: View): void {
    this.current = view;
    for (const fn of this.listeners) fn();
  }

  /** A fit the page made, not the person. */
  fit(view: View): void {
    this.auto = true;
    this.set(view);
  }

  /** The person moved the view by hand. */
  touch(): void {
    this.auto = false;
  }

  begin(): void {
    this.active += 1;
    this.auto = false;
    for (const fn of this.listeners) fn();
  }

  end(): void {
    this.active = Math.max(0, this.active - 1);
    for (const fn of this.listeners) fn();
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
}

/**
 * Where to draw a frame painted at `drawn` so it shows `now`: offset and scale, in device pixels,
 * for a backing store `w` x `h`. A pan is a pure shift (k = 1); a wheel zoom also scales.
 */
export function blitShift(
  drawn: View,
  now: View,
  ratio: number,
  w = 0,
  h = 0,
): { dx: number; dy: number; k: number } {
  const k = now.scale / drawn.scale;
  return {
    dx: (w / 2) * (1 - k) + (drawn.cx - now.cx) * now.scale * ratio,
    dy: (h / 2) * (1 - k) + (now.cy - drawn.cy) * now.scale * ratio,
    k,
  };
}

/** The canvas backing size for a CSS box, and whether it differs from what is there now. */
export function backingSize(
  cssWidth: number,
  cssHeight: number,
  ratio: number,
  have: { width: number; height: number },
): { width: number; height: number; changed: boolean } {
  const width = Math.max(1, Math.round(cssWidth * ratio));
  const height = Math.max(1, Math.round(cssHeight * ratio));
  return { width, height, changed: width !== have.width || height !== have.height };
}

function hex(color: number): string {
  return `#${(color & 0xffffff).toString(16).padStart(6, "0")}`;
}

export class CompareCanvas {
  readonly canvas: HTMLCanvasElement;
  private frame = 0;
  private drag: { x: number; y: number; view: View } | null = null;
  private snapshot: { canvas: HTMLCanvasElement; view: View } | null = null;
  private drawn: View | null = null;
  private wasInteracting = false;
  private wheelTimer: ReturnType<typeof setTimeout> | 0 = 0;
  private readonly resize: ResizeObserver | null;
  private readonly cleanup: (() => void)[] = [];
  private readonly host: HTMLElement;
  private readonly store: ViewStore;
  private painter: Painter;

  constructor(
    host: HTMLElement,
    store: ViewStore,
    painter: Painter,
    label: string,
    testId: string,
  ) {
    this.host = host;
    this.store = store;
    this.painter = painter;
    const canvas = document.createElement("canvas");
    canvas.style.width = "100%";
    canvas.style.height = "100%";
    canvas.style.display = "block";
    canvas.style.touchAction = "none";
    canvas.style.cursor = "grab";
    canvas.setAttribute("role", "img");
    canvas.setAttribute("aria-label", label);
    canvas.dataset.testid = testId;
    host.appendChild(canvas);
    this.canvas = canvas;
    const on = <K extends keyof HTMLElementEventMap>(
      type: K,
      fn: (event: HTMLElementEventMap[K]) => void,
      opts?: AddEventListenerOptions,
    ) => {
      canvas.addEventListener(type, fn as EventListener, opts);
      this.cleanup.push(() => canvas.removeEventListener(type, fn as EventListener, opts));
    };
    on("pointerdown", (event) => {
      this.drag = { x: event.clientX, y: event.clientY, view: store.get() };
      canvas.setPointerCapture?.(event.pointerId);
      canvas.style.cursor = "grabbing";
      store.begin();
    });
    on("pointermove", (event) => {
      if (!this.drag) return;
      const { x, y, view } = this.drag;
      store.set({
        ...view,
        cx: view.cx - (event.clientX - x) / view.scale,
        cy: view.cy + (event.clientY - y) / view.scale,
      });
    });
    const end = () => {
      if (!this.drag) return;
      this.drag = null;
      canvas.style.cursor = "grab";
      store.end();
    };
    on("pointerup", end);
    on("pointercancel", end);
    on(
      "wheel",
      (event) => {
        event.preventDefault();
        const rect = canvas.getBoundingClientRect();
        // Scale the last full frame while the wheel turns; draw everything once it stops.
        store.begin();
        if (this.wheelTimer) clearTimeout(this.wheelTimer);
        this.wheelTimer = setTimeout(() => {
          this.wheelTimer = 0;
          store.end();
        }, 160);
        store.set(
          zoomAt(
            store.get(),
            event.deltaY > 0 ? 1 / 1.2 : 1.2,
            event.clientX - rect.left,
            event.clientY - rect.top,
            rect.width,
            rect.height,
          ),
        );
      },
      { passive: false },
    );
    this.cleanup.push(store.subscribe(() => this.schedule()));
    this.resize =
      typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => this.schedule());
    this.resize?.observe(host);
    this.schedule();
  }

  size(): { width: number; height: number } {
    return { width: this.host.clientWidth || 320, height: this.host.clientHeight || 240 };
  }

  /** New painter (layers toggled, swap, new overlay). Always a full redraw. */
  setPainter(painter: Painter): void {
    this.painter = painter;
    this.drawn = null;
    this.schedule();
  }

  schedule(): void {
    if (this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.paint();
    });
  }

  private paint(): void {
    const ctx = this.canvas.getContext("2d");
    if (!ctx) return;
    const { width, height } = this.size();
    const ratio = window.devicePixelRatio || 1;
    const next = backingSize(width, height, ratio, this.canvas);
    if (next.changed) {
      this.canvas.width = next.width;
      this.canvas.height = next.height;
      this.drawn = null;
      this.snapshot = null;
    }
    const view = this.store.get();
    const interacting = this.store.interacting;
    if (interacting && !this.wasInteracting && this.drawn) {
      // Keep the last full frame. A drag shifts it instead of drawing every triangle again.
      const copy = this.snapshot?.canvas ?? document.createElement("canvas");
      copy.width = this.canvas.width;
      copy.height = this.canvas.height;
      copy.getContext("2d")?.drawImage(this.canvas, 0, 0);
      this.snapshot = { canvas: copy, view: this.drawn };
    }
    this.wasInteracting = interacting;
    if (interacting && this.snapshot) {
      const { width: bw, height: bh } = this.canvas;
      const shift = blitShift(this.snapshot.view, view, ratio, bw, bh);
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.fillStyle = hex(BASIC_VIEW_BACKGROUND);
      ctx.fillRect(0, 0, bw, bh);
      ctx.drawImage(this.snapshot.canvas, shift.dx, shift.dy, bw * shift.k, bh * shift.k);
      return;
    }
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    this.painter(ctx, view, width, height);
    this.drawn = view;
  }

  Destroy(): void {
    if (this.frame) cancelAnimationFrame(this.frame);
    if (this.wheelTimer) clearTimeout(this.wheelTimer);
    this.resize?.disconnect();
    for (const fn of this.cleanup) fn();
    this.canvas.remove();
  }
}
