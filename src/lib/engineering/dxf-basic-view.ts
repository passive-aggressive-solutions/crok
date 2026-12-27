/**
 * A 2D canvas view of a flat scene with pan, wheel zoom, Fit, and layer toggles.
 * It is the fallback when WebGL is blocked. Browser only.
 */
import { fitView, paintFlatScene, zoomAt, type Bounds, type Canvas2D, type FlatScene, type View } from "./dxf-flat.ts";
import type { ViewProjector } from "./markup-shapes.ts";

export class BasicDxfView {
  private readonly canvas: HTMLCanvasElement;
  private readonly hidden = new Set<string>();
  private view: View = { cx: 0, cy: 0, scale: 1 };
  private drag: { x: number; y: number; view: View } | null = null;
  private frame = 0;
  private autoFit = true;
  private readonly extents: Bounds | null;
  private readonly resize: ResizeObserver | null;
  private readonly cleanup: (() => void)[] = [];

  constructor(
    private readonly host: HTMLElement,
    private readonly flat: FlatScene,
    extents?: Bounds | null,
  ) {
    this.extents = extents ?? flat.bounds;
    // Every layer starts drawn. A DXF off or frozen flag is not a hide.
    // The Layers list calls ShowLayer when the person wants one gone.
    this.canvas = document.createElement("canvas");
    this.canvas.style.width = "100%";
    this.canvas.style.height = "100%";
    this.canvas.style.display = "block";
    this.canvas.style.touchAction = "none";
    this.canvas.style.cursor = "grab";
    this.canvas.setAttribute("role", "img");
    this.canvas.setAttribute("aria-label", "Drawing, basic view");
    this.canvas.dataset.testid = "drawing-basic-view";
    host.appendChild(this.canvas);
    const on = <K extends keyof HTMLElementEventMap>(type: K, fn: (event: HTMLElementEventMap[K]) => void, opts?: AddEventListenerOptions) => {
      this.canvas.addEventListener(type, fn as EventListener, opts);
      this.cleanup.push(() => this.canvas.removeEventListener(type, fn as EventListener, opts));
    };
    on("pointerdown", (event) => {
      this.drag = { x: event.clientX, y: event.clientY, view: this.view };
      this.canvas.setPointerCapture?.(event.pointerId);
      this.canvas.style.cursor = "grabbing";
    });
    on("pointermove", (event) => {
      if (!this.drag) return;
      const { x, y, view } = this.drag;
      this.autoFit = false;
      this.view = { ...view, cx: view.cx - (event.clientX - x) / view.scale, cy: view.cy + (event.clientY - y) / view.scale };
      this.schedule();
    });
    const end = () => {
      this.drag = null;
      this.canvas.style.cursor = "grab";
    };
    on("pointerup", end);
    on("pointercancel", end);
    on(
      "wheel",
      (event) => {
        event.preventDefault();
        const rect = this.canvas.getBoundingClientRect();
        this.autoFit = false;
        this.view = zoomAt(this.view, event.deltaY < 0 ? 1.2 : 1 / 1.2, event.clientX - rect.left, event.clientY - rect.top, rect.width, rect.height);
        this.schedule();
      },
      { passive: false },
    );
    this.resize = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => {
      if (this.autoFit) this.Fit();
      else this.schedule();
    });
    this.resize?.observe(host);
    this.Fit();
  }

  private size(): { width: number; height: number } {
    return { width: this.host.clientWidth || 600, height: this.host.clientHeight || 320 };
  }

  private schedule(): void {
    if (this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.paint();
    });
  }

  private paint(): void {
    const { width, height } = this.size();
    const ratio = window.devicePixelRatio || 1;
    const pw = Math.round(width * ratio);
    const ph = Math.round(height * ratio);
    if (this.canvas.width !== pw || this.canvas.height !== ph) {
      this.canvas.width = pw;
      this.canvas.height = ph;
    }
    const ctx = this.canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    paintFlatScene(ctx as unknown as Canvas2D, this.flat, this.view, width, height, this.hidden);
  }

  Fit(): void {
    const { width, height } = this.size();
    this.view = fitView(this.extents ?? this.flat.bounds, width, height);
    this.autoFit = true;
    this.paint();
  }

  /** factor below 1 zooms in, like the WebGL view's width factor. */
  Zoom(factor: number): void {
    this.autoFit = false;
    const { width, height } = this.size();
    this.view = zoomAt(this.view, 1 / factor, width / 2, height / 2, width, height);
    this.paint();
  }

  /** Drawing coordinates to canvas pixels and back, for the markup layer. */
  projector(): ViewProjector {
    const origin = this.flat.origin ?? { x: 0, y: 0 };
    return {
      toScreen: (x, y) => {
        const { width, height } = this.size();
        return { x: (x - origin.x - this.view.cx) * this.view.scale + width / 2, y: height / 2 - (y - origin.y - this.view.cy) * this.view.scale };
      },
      toWorld: (px, py) => {
        const { width, height } = this.size();
        return { x: this.view.cx + (px - width / 2) / this.view.scale + origin.x, y: this.view.cy - (py - height / 2) / this.view.scale + origin.y };
      },
    };
  }

  ShowLayer(name: string, on: boolean): void {
    if (on) this.hidden.delete(name);
    else this.hidden.add(name);
    this.paint();
  }

  /** Draw the current layer set. ShowLayer paints too; a batch of changes calls this once more. */
  Render(): void {
    this.paint();
  }

  Destroy(): void {
    if (this.frame) cancelAnimationFrame(this.frame);
    this.resize?.disconnect();
    for (const fn of this.cleanup) fn();
    this.canvas.remove();
  }
}
