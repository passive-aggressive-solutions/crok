/**
 * Compare two flattened scenes. A is the older drawing, B is the newer one.
 * Geometry only in B is added ("Only in B"). The overlay uses line style, not color alone.
 */
import type { Bounds, Canvas2D, FlatScene, View } from "./dxf-flat.ts";
import { BASIC_VIEW_BACKGROUND, fillTriangles } from "./dxf-flat.ts";
import { OVERLAY_STYLE } from "./overlay-style.ts";

export type OverlayKind = "onlyA" | "onlyB" | "both";

export type OverlayPart = {
  kind: OverlayKind;
  layer: string;
  lines: Float32Array;
  triangles: Float32Array;
  points: Float32Array;
};

export type OverlayCanvas = Canvas2D & {
  setLineDash: (segments: number[]) => void;
};

/**
 * Coordinates match to 0.001 drawing units, the same as before.
 * Keys are small integer hashes with an exact coordinate check on every hit, so a 1.4M-triangle
 * text drawing diffs in a fraction of the time string keys took, and a hash collision can never
 * mark a changed piece as unchanged.
 */
function q(n: number): number {
  // + 0 folds -0 into 0, the same as the old String() key did.
  return Math.round(n * 1000) + 0;
}

const LINE = 0;
const TRI = 1;
const POINT = 2;
const WIDTH = [4, 6, 2] as const;

/** One distinct piece: its first copy in the source array, its canonical corners, and its count. */
type Row = {
  kind: number;
  layerId: number;
  layer: string;
  src: Float32Array;
  at: number;
  qAt: number;
  n: number;
  next: Row | null;
};

class PieceTable {
  /** Rows in first-seen order, so the overlay comes out in drawing order. */
  readonly rows: Row[] = [];
  private readonly heads = new Map<number, Row>();
  pool = new Int32Array(1 << 16);
  private used = 0;

  /** Reserve room for six canonical ints and return where they go. */
  slot(): number {
    if (this.used + 6 > this.pool.length) {
      const grown = new Int32Array(this.pool.length * 2);
      grown.set(this.pool);
      this.pool = grown;
    }
    return this.used;
  }

  find(hash: number, kind: number, layerId: number, pool: Int32Array, at: number): Row | null {
    for (let row = this.heads.get(hash) ?? null; row; row = row.next) {
      if (row.kind !== kind || row.layerId !== layerId) continue;
      const w = WIDTH[kind as 0 | 1 | 2];
      let same = true;
      for (let k = 0; k < w; k += 1) {
        if (this.pool[row.qAt + k] !== pool[at + k]) {
          same = false;
          break;
        }
      }
      if (same) return row;
    }
    return null;
  }

  add(
    hash: number,
    kind: number,
    layerId: number,
    layer: string,
    src: Float32Array,
    at: number,
  ): void {
    const qAt = this.slot();
    const found = this.find(hash, kind, layerId, this.pool, qAt);
    if (found) {
      found.n += 1;
      return;
    }
    this.used += WIDTH[kind as 0 | 1 | 2];
    const row: Row = {
      kind,
      layerId,
      layer,
      src,
      at,
      qAt,
      n: 1,
      next: this.heads.get(hash) ?? null,
    };
    this.heads.set(hash, row);
    this.rows.push(row);
  }
}

function mix(h: number, v: number): number {
  h = Math.imul(h ^ v, 0x5bd1e995);
  return h ^ (h >>> 15);
}

/** Canonical corners go into table.pool at table.slot(); returns the 30-bit hash. */
function canon(
  table: PieceTable,
  kind: number,
  layerId: number,
  a: Float32Array,
  i: number,
): number {
  const at = table.slot();
  const out = table.pool;
  if (kind === LINE) {
    const x1 = q(a[i]!);
    const y1 = q(a[i + 1]!);
    const x2 = q(a[i + 2]!);
    const y2 = q(a[i + 3]!);
    // Direction does not matter: the smaller end first.
    const first = x1 < x2 || (x1 === x2 && y1 <= y2);
    out[at] = first ? x1 : x2;
    out[at + 1] = first ? y1 : y2;
    out[at + 2] = first ? x2 : x1;
    out[at + 3] = first ? y2 : y1;
  } else if (kind === TRI) {
    let p0x = q(a[i]!);
    let p0y = q(a[i + 1]!);
    let p1x = q(a[i + 2]!);
    let p1y = q(a[i + 3]!);
    let p2x = q(a[i + 4]!);
    let p2y = q(a[i + 5]!);
    let tx: number;
    let ty: number;
    // Order does not matter: sort the three corners.
    if (p1x < p0x || (p1x === p0x && p1y < p0y)) {
      tx = p0x;
      ty = p0y;
      p0x = p1x;
      p0y = p1y;
      p1x = tx;
      p1y = ty;
    }
    if (p2x < p1x || (p2x === p1x && p2y < p1y)) {
      tx = p1x;
      ty = p1y;
      p1x = p2x;
      p1y = p2y;
      p2x = tx;
      p2y = ty;
      if (p1x < p0x || (p1x === p0x && p1y < p0y)) {
        tx = p0x;
        ty = p0y;
        p0x = p1x;
        p0y = p1y;
        p1x = tx;
        p1y = ty;
      }
    }
    out[at] = p0x;
    out[at + 1] = p0y;
    out[at + 2] = p1x;
    out[at + 3] = p1y;
    out[at + 4] = p2x;
    out[at + 5] = p2y;
  } else {
    out[at] = q(a[i]!);
    out[at + 1] = q(a[i + 1]!);
  }
  let h = mix(0x9747b28c, kind * 65599 + layerId);
  const w = WIDTH[kind as 0 | 1 | 2];
  for (let k = 0; k < w; k += 1) h = mix(h, out[at + k]!);
  return h & 0x3fffffff;
}

function tally(scene: FlatScene, layerIds: Map<string, number>): PieceTable {
  const table = new PieceTable();
  for (const group of scene.groups) {
    const layer = group.layer;
    let layerId = layerIds.get(layer);
    if (layerId == null) {
      layerId = layerIds.size;
      layerIds.set(layer, layerId);
    }
    const pieces: [number, Float32Array][] = [
      [LINE, group.lines],
      [TRI, group.triangles],
      [POINT, group.points],
    ];
    for (const [kind, arr] of pieces) {
      const w = WIDTH[kind as 0 | 1 | 2];
      for (let i = 0; i + w - 1 < arr.length; i += w)
        table.add(canon(table, kind, layerId, arr, i), kind, layerId, layer, arr, i);
    }
  }
  return table;
}

function rowHash(row: Row, pool: Int32Array): number {
  let h = mix(0x9747b28c, row.kind * 65599 + row.layerId);
  const w = WIDTH[row.kind as 0 | 1 | 2];
  for (let k = 0; k < w; k += 1) h = mix(h, pool[row.qAt + k]!);
  return h & 0x3fffffff;
}

/** Older scene is A. Newer scene is B. Shared geometry is both. */
export function diffFlatScenes(older: FlatScene, newer: FlatScene): OverlayPart[] {
  const layerIds = new Map<string, number>();
  const left = tally(older, layerIds);
  const right = tally(newer, layerIds);
  const buckets = new Map<
    string,
    { kind: OverlayKind; layer: string; lines: number[]; tris: number[]; points: number[] }
  >();
  const take = (kind: OverlayKind, row: Row, n: number) => {
    if (n < 1) return;
    const id = `${kind}\0${row.layer}`;
    let bucket = buckets.get(id);
    if (!bucket) {
      bucket = { kind, layer: row.layer, lines: [], tris: [], points: [] };
      buckets.set(id, bucket);
    }
    const width = WIDTH[row.kind as 0 | 1 | 2];
    const out = row.kind === LINE ? bucket.lines : row.kind === TRI ? bucket.tris : bucket.points;
    for (let c = 0; c < n; c += 1)
      for (let k = 0; k < width; k += 1) out.push(row.src[row.at + k]!);
  };
  for (const row of left.rows) {
    const other =
      right.find(rowHash(row, left.pool), row.kind, row.layerId, left.pool, row.qAt)?.n ?? 0;
    const both = Math.min(row.n, other);
    take("both", row, both);
    take("onlyA", row, row.n - both);
  }
  for (const row of right.rows) {
    const other =
      left.find(rowHash(row, right.pool), row.kind, row.layerId, right.pool, row.qAt)?.n ?? 0;
    take("onlyB", row, row.n - Math.min(row.n, other));
  }
  const order: OverlayKind[] = ["both", "onlyA", "onlyB"];
  return [...buckets.values()]
    .sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind) || a.layer.localeCompare(b.layer))
    .map((bucket) => ({
      kind: bucket.kind,
      layer: bucket.layer,
      lines: Float32Array.from(bucket.lines),
      triangles: Float32Array.from(bucket.tris),
      points: Float32Array.from(bucket.points),
    }));
}

export function overlayWords(kind: OverlayKind): string {
  if (kind === "onlyA") return OVERLAY_STYLE.removed.label;
  if (kind === "onlyB") return OVERLAY_STYLE.added.label;
  return OVERLAY_STYLE.same.label;
}

export function unionBounds(a: Bounds | null, b: Bounds | null): Bounds | null {
  if (!a) return b;
  if (!b) return a;
  return {
    minX: Math.min(a.minX, b.minX),
    maxX: Math.max(a.maxX, b.maxX),
    minY: Math.min(a.minY, b.minY),
    maxY: Math.max(a.maxY, b.maxY),
  };
}

const STYLE = {
  onlyA: OVERLAY_STYLE.removed,
  onlyB: OVERLAY_STYLE.added,
  both: OVERLAY_STYLE.same,
} as const;

function hex(color: number): string {
  return `#${(color & 0xffffff).toString(16).padStart(6, "0")}`;
}

/** Dashed = only in A, thick solid = only in B, thin solid = both. One ink color. */
export function paintOverlay(
  ctx: OverlayCanvas,
  parts: readonly OverlayPart[],
  view: View,
  width: number,
  height: number,
  hidden: ReadonlySet<string>,
): void {
  ctx.fillStyle = hex(BASIC_VIEW_BACKGROUND);
  ctx.fillRect(0, 0, width, height);
  const sx = (x: number) => (x - view.cx) * view.scale + width / 2;
  const sy = (y: number) => height / 2 - (y - view.cy) * view.scale;
  const ink = "#1c1915";
  for (const part of parts) {
    if (hidden.has(part.layer)) continue;
    const style = STYLE[part.kind];
    ctx.setLineDash(style.dash.length ? [...style.dash] : []);
    ctx.lineWidth = style.width;
    ctx.strokeStyle = ink;
    ctx.fillStyle = ink;
    const tris = part.triangles;
    if (tris.length) fillTriangles(ctx, tris, sx, sy, width, height);
    const lines = part.lines;
    if (lines.length) {
      ctx.beginPath();
      for (let i = 0; i + 3 < lines.length; i += 4) {
        ctx.moveTo(sx(lines[i]!), sy(lines[i + 1]!));
        ctx.lineTo(sx(lines[i + 2]!), sy(lines[i + 3]!));
      }
      ctx.stroke();
    }
    const points = part.points;
    for (let i = 0; i + 1 < points.length; i += 2)
      ctx.fillRect(sx(points[i]!) - 1, sy(points[i + 1]!) - 1, 2, 2);
  }
  ctx.setLineDash([]);
}
