/**
 * Fit-to-extents math for the Vault drawing views.
 * The default box is every finite vertex in the scene, after a Tukey fence so
 * one far-away stray point cannot hide the sheet border. $EXTMIN/$EXTMAX from
 * the DXF header are used only when they look reliable (finite, ordered, overlap
 * the entity box, and are not many times larger).
 * No DOM here, so node:test can cover it.
 */
import type { Bounds, FlatScene } from "./dxf-flat.ts";

/** IQR widths past Q1/Q3 a vertex may sit and still count. Wide enough for a title-block border. */
export const OUTLIER_IQR_FENCE = 12;
/** Ignore a header box whose span is this many times the entity span on either axis. */
export const HEADER_SPAN_LIMIT = 20;
/** Same margin DxfViewer.FitView uses in the preview today. */
export const FIT_MARGIN = 0.08;

export function isValidBounds(bounds: Bounds | null | undefined): bounds is Bounds {
  return (
    !!bounds &&
    Number.isFinite(bounds.minX) &&
    Number.isFinite(bounds.maxX) &&
    Number.isFinite(bounds.minY) &&
    Number.isFinite(bounds.maxY) &&
    bounds.maxX > bounds.minX &&
    bounds.maxY > bounds.minY
  );
}

export function shiftBounds(bounds: Bounds, origin: { x: number; y: number }): Bounds {
  return {
    minX: bounds.minX - origin.x,
    maxX: bounds.maxX - origin.x,
    minY: bounds.minY - origin.y,
    maxY: bounds.maxY - origin.y,
  };
}

function rawBounds(xs: number[], ys: number[]): Bounds | null {
  if (!xs.length || xs.length !== ys.length) return null;
  let minX = xs[0]!, maxX = xs[0]!, minY = ys[0]!, maxY = ys[0]!;
  for (let i = 1; i < xs.length; i += 1) {
    const x = xs[i]!, y = ys[i]!;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  return minX === maxX || minY === maxY ? { minX, maxX: minX === maxX ? maxX + 1e-9 : maxX, minY, maxY: minY === maxY ? maxY + 1e-9 : maxY } : { minX, maxX, minY, maxY };
}

function collectVertices(scene: FlatScene): { xs: number[]; ys: number[] } {
  const xs: number[] = [];
  const ys: number[] = [];
  const add = (x: number, y: number) => {
    if (Number.isFinite(x) && Number.isFinite(y)) {
      xs.push(x);
      ys.push(y);
    }
  };
  for (const group of scene.groups) {
    for (let i = 0; i + 1 < group.lines.length; i += 2) add(group.lines[i]!, group.lines[i + 1]!);
    for (let i = 0; i + 1 < group.triangles.length; i += 2) add(group.triangles[i]!, group.triangles[i + 1]!);
    for (let i = 0; i + 1 < group.points.length; i += 2) add(group.points[i]!, group.points[i + 1]!);
  }
  return { xs, ys };
}

function quartile(sorted: number[], q: number): number {
  if (sorted.length === 0) return Number.NaN;
  const i = (sorted.length - 1) * q;
  const lo = Math.floor(i);
  const hi = Math.ceil(i);
  if (lo === hi) return sorted[lo]!;
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (i - lo);
}

function axisFence(sorted: number[]): { lo: number; hi: number } {
  const q1 = quartile(sorted, 0.25);
  const q3 = quartile(sorted, 0.75);
  const iqr = q3 - q1;
  if (!(iqr > 0)) return { lo: sorted[0]!, hi: sorted[sorted.length - 1]! };
  return { lo: q1 - OUTLIER_IQR_FENCE * iqr, hi: q3 + OUTLIER_IQR_FENCE * iqr };
}

/**
 * Drop vertices that sit many IQR widths outside the quartiles. A handful of
 * points is returned as the raw box; the fence needs a cluster to judge.
 */
export function guardedBounds(xs: number[], ys: number[]): Bounds | null {
  const raw = rawBounds(xs, ys);
  if (!raw || xs.length < 8) return raw;
  const sx = [...xs].sort((a, b) => a - b);
  const sy = [...ys].sort((a, b) => a - b);
  const fx = axisFence(sx);
  const fy = axisFence(sy);
  const keptX: number[] = [];
  const keptY: number[] = [];
  for (let i = 0; i < xs.length; i += 1) {
    const x = xs[i]!, y = ys[i]!;
    if (x >= fx.lo && x <= fx.hi && y >= fy.lo && y <= fy.hi) {
      keptX.push(x);
      keptY.push(y);
    }
  }
  return rawBounds(keptX, keptY) ?? raw;
}

/** Scene-local box of every finite vertex, after the outlier fence. */
export function entityBounds(scene: FlatScene): Bounds | null {
  const { xs, ys } = collectVertices(scene);
  return guardedBounds(xs, ys);
}

/** $EXTMIN / $EXTMAX from the DXF HEADER, in drawing coordinates. */
export function headerExtents(dxfText: string): Bounds | null {
  const lines = dxfText.split(/\r?\n/);
  let inHeader = false;
  let sawSection = false;
  let variable = "";
  let minX = Number.NaN, minY = Number.NaN, maxX = Number.NaN, maxY = Number.NaN;
  for (let i = 0; i + 1 < lines.length; i += 1) {
    const code = lines[i]!.trim();
    const value = lines[i + 1]!.trim();
    if (code === "0" && value === "SECTION") {
      sawSection = true;
      i += 1;
      continue;
    }
    if (sawSection && code === "2") {
      inHeader = value === "HEADER";
      sawSection = false;
      i += 1;
      continue;
    }
    if (code === "0" && value === "ENDSEC") {
      if (inHeader) break;
      inHeader = false;
      i += 1;
      continue;
    }
    if (!inHeader) continue;
    if (code === "9") {
      variable = value;
      i += 1;
      continue;
    }
    const n = Number(value);
    if (variable === "$EXTMIN" && code === "10") minX = n;
    else if (variable === "$EXTMIN" && code === "20") minY = n;
    else if (variable === "$EXTMAX" && code === "10") maxX = n;
    else if (variable === "$EXTMAX" && code === "20") maxY = n;
    i += 1;
  }
  return isValidBounds({ minX, maxX, minY, maxY }) ? { minX, maxX, minY, maxY } : null;
}

/**
 * Box Fit should zoom to. Entity bounds win when the header is missing, stale,
 * or wildly larger than the geometry. A reliable header can grow the box so a
 * sheet border recorded there stays in view.
 */
export function extentsForFit(entity: Bounds | null, header: Bounds | null): Bounds | null {
  const e = isValidBounds(entity) ? entity : null;
  const h = isValidBounds(header) ? header : null;
  if (!h) return e;
  if (!e) return h;
  const eSpanX = e.maxX - e.minX;
  const eSpanY = e.maxY - e.minY;
  const hSpanX = h.maxX - h.minX;
  const hSpanY = h.maxY - h.minY;
  if (hSpanX > HEADER_SPAN_LIMIT * eSpanX || hSpanY > HEADER_SPAN_LIMIT * eSpanY) return e;
  const overlap = !(h.maxX < e.minX || h.minX > e.maxX || h.maxY < e.minY || h.minY > e.maxY);
  if (!overlap) return e;
  return {
    minX: Math.min(e.minX, h.minX),
    maxX: Math.max(e.maxX, h.maxX),
    minY: Math.min(e.minY, h.minY),
    maxY: Math.max(e.maxY, h.maxY),
  };
}
