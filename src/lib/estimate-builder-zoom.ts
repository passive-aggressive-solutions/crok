/**
 * Opening zoom for the builder canvas. The overview fits every frame.
 * The working view lifts that scale until the first shell can be read,
 * and parks the first area's top-left inside a small margin.
 * The lift stays near twice the overview. The exact step comes from the
 * shell size and the viewport, not from one fixed zoom.
 */

export const BUILDER_MIN_ZOOM = 0.25;
export const BUILDER_MAX_ZOOM = 1.75;
export const OPEN_ZOOM_MS = 1600;
export const OVERVIEW_ZOOM_MS = 900;
export const OPEN_ZOOM_MARGIN = 28;
export const ZOOM_LIFT_MIN = 2;
export const ZOOM_LIFT_MAX = 2.5;

export type Viewport = { x: number; y: number; zoom: number };

export type ZoomInput = "wheel" | "pointer" | "key" | "control";

export type OpeningPhase = "idle" | "running" | "done" | "cancelled";

export type OpeningZoom = {
  phase: OpeningPhase;
  from: Viewport;
  to: Viewport;
  started: number;
  duration: number;
  reduced: boolean;
  viewport: Viewport;
};

export type ZoomBox = { x: number; y: number; w: number; h: number };

const played = new Set<string>();

export function openingZoomPlayed(estimateRef: string): boolean {
  return played.has(estimateRef);
}

export function markOpeningZoomPlayed(estimateRef: string): void {
  if (estimateRef) played.add(estimateRef);
}

export function resetOpeningZoomPlayed(): void {
  played.clear();
}

export function openingZoomDecision(input: { played: boolean; frameCount: number; reduced: boolean }): "skip" | "jump" | "animate" {
  if (input.played || input.frameCount <= 0) return "skip";
  if (input.reduced) return "jump";
  return "animate";
}

export function inputCancelsOpeningZoom(input: ZoomInput): boolean {
  return input === "wheel" || input === "pointer" || input === "key" || input === "control";
}

function clamp(n: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, n));
}

export function easeInOut(t: number): number {
  const x = clamp(t, 0, 1);
  return x < 0.5 ? 2 * x * x : 1 - ((-2 * x + 2) ** 2) / 2;
}

/** Same string React Flow writes on `.react-flow__viewport`. */
export function viewportTransform(viewport: Viewport): string {
  return `translate(${viewport.x}px,${viewport.y}px) scale(${viewport.zoom})`;
}

export function fitViewport(input: {
  frames: readonly ZoomBox[];
  viewWidth: number;
  viewHeight: number;
  margin: number;
  minZoom: number;
  maxZoom: number;
}): Viewport | null {
  if (input.frames.length === 0 || input.viewWidth < 1 || input.viewHeight < 1) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const frame of input.frames) {
    if (frame.w <= 0 || frame.h <= 0) continue;
    minX = Math.min(minX, frame.x);
    minY = Math.min(minY, frame.y);
    maxX = Math.max(maxX, frame.x + frame.w);
    maxY = Math.max(maxY, frame.y + frame.h);
  }
  if (!Number.isFinite(minX) || maxX <= minX || maxY <= minY) return null;
  const margin = Math.max(0, input.margin);
  const availW = Math.max(1, input.viewWidth - margin * 2);
  const availH = Math.max(1, input.viewHeight - margin * 2);
  const zoom = clamp(Math.min(availW / (maxX - minX), availH / (maxY - minY)), input.minZoom, input.maxZoom);
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  return {
    x: input.viewWidth / 2 - cx * zoom,
    y: input.viewHeight / 2 - cy * zoom,
    zoom,
  };
}

/**
 * Working zoom. When the shell is already large enough at the overview,
 * the view stays there. Otherwise the overview is multiplied by a factor
 * between 2 and 2.5, chosen from how far the shell is from a comfortable
 * size in this viewport.
 */
export function workingZoom(input: {
  overviewZoom: number;
  shellWidth: number;
  shellHeight: number;
  viewWidth: number;
  viewHeight: number;
  minZoom: number;
  maxZoom: number;
}): number {
  const overview = clamp(input.overviewZoom, input.minZoom, input.maxZoom);
  const shellW = Math.max(input.shellWidth, 1) * overview;
  const shellH = Math.max(input.shellHeight, 1) * overview;
  const desiredW = Math.min(Math.max(input.viewWidth * 0.36, 200), 400);
  const desiredH = Math.min(Math.max(input.viewHeight * 0.34, 150), 320);
  const comfortable = shellW >= desiredW * 0.85 && shellH >= desiredH * 0.85;
  if (comfortable) return overview;
  const need = Math.max(desiredW / shellW, desiredH / shellH);
  const multiplier = Math.min(ZOOM_LIFT_MAX, Math.max(ZOOM_LIFT_MIN, need));
  return clamp(overview * multiplier, input.minZoom, input.maxZoom);
}

/** Place a flow point at the viewport's top-left margin. */
export function anchorViewport(input: { anchorX: number; anchorY: number; zoom: number; margin: number }): Viewport {
  return {
    x: input.margin - input.anchorX * input.zoom,
    y: input.margin - input.anchorY * input.zoom,
    zoom: input.zoom,
  };
}

export function lerpViewport(from: Viewport, to: Viewport, t: number): Viewport {
  const e = easeInOut(t);
  return {
    x: from.x + (to.x - from.x) * e,
    y: from.y + (to.y - from.y) * e,
    zoom: from.zoom + (to.zoom - from.zoom) * e,
  };
}

export function stepOpeningZoom(state: OpeningZoom, now: number, input: ZoomInput | null): OpeningZoom {
  if (state.phase === "done" || state.phase === "cancelled" || state.phase === "idle") return state;
  if (input && inputCancelsOpeningZoom(input)) return { ...state, phase: "cancelled", viewport: state.viewport };
  if (state.reduced) return { ...state, phase: "done", viewport: state.to };
  const span = state.duration <= 0 ? 1 : (now - state.started) / state.duration;
  if (span >= 1) return { ...state, phase: "done", viewport: state.to };
  return { ...state, phase: "running", viewport: lerpViewport(state.from, state.to, span) };
}

export function firstArea<T extends { kind: string }>(frames: readonly T[]): T | null {
  return frames.find((frame) => frame.kind === "area") ?? null;
}
