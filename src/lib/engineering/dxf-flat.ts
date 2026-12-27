/**
 * The basic drawing view, for a browser that blocks WebGL.
 * dxf-viewer's DxfScene already turns a DXF into line, triangle, and point batches for WebGL.
 * This file walks the same batches, applies the block insert transforms the WebGL shader would,
 * and returns plain world-space lines, triangles, and points grouped by layer and color.
 * A 2D canvas draws them, so what the basic view shows is what the WebGL view shows.
 * No DOM here, so the walk is tested in node.
 */
import { TransformColor } from "dxf-viewer/src/ColorTransform.js";
import { viewerFontFetchers, type FontFetcher } from "./viewer-fonts.ts";

/** Same numbers as dxf-viewer's BatchingKey.GeometryType. */
const GEOMETRY = { POINTS: 0, LINES: 1, INDEXED_LINES: 2, TRIANGLES: 3, INDEXED_TRIANGLES: 4, BLOCK_INSTANCE: 5, POINT_INSTANCE: 6 } as const;
/** Same numbers as dxf-viewer's ColorCode. */
const BY_LAYER = -1;
const BY_BLOCK = -2;

export const BASIC_VIEW_BACKGROUND = 0xf4f1ea;

type SceneKey = { layerName: string | null; blockName: string | null; geometryType: number | null; color: number };
type SceneChunk = { verticesOffset: number; verticesSize: number; indicesOffset: number; indicesSize: number };
type SceneBatch = {
  key: SceneKey;
  chunks?: SceneChunk[];
  verticesOffset?: number;
  verticesSize?: number;
  transformsOffset?: number;
  transformsSize?: number;
};
export type SerializedScene = {
  vertices: ArrayBuffer;
  indices: ArrayBuffer;
  transforms: ArrayBuffer;
  batches: SceneBatch[];
  layers: { name: string; displayName?: string; color: number; visible: boolean }[];
  origin: { x: number; y: number } | null;
  bounds: { minX: number; maxX: number; minY: number; maxY: number } | null;
};

export type Bounds = { minX: number; maxX: number; minY: number; maxY: number };

export type FlatGroup = {
  layer: string;
  /** Screen color after the same black and white swap the WebGL view makes, as #rrggbb. */
  color: string;
  /** x1, y1, x2, y2 per segment. */
  lines: Float32Array;
  /** x1, y1, x2, y2, x3, y3 per triangle. */
  triangles: Float32Array;
  /** x, y per point. */
  points: Float32Array;
};

export type FlatScene = {
  groups: FlatGroup[];
  /** `color` is the layer's drawing color after the same correction the strokes use, as #rrggbb. */
  layers: { name: string; visible: boolean; color: string }[];
  /** Scene-local, the same frame the coordinates are in. Null for an empty drawing. */
  bounds: Bounds | null;
  /** Add this to a scene-local point to get the drawing's own coordinates. */
  origin?: { x: number; y: number };
  segments: number;
  triangles: number;
};

/** Six numbers per insert, as the WebGL shader reads them: x' = a*x + b*y + c, y' = d*x + e*y + f. */
type Transform = readonly [number, number, number, number, number, number];
const IDENTITY: Transform = [1, 0, 0, 0, 1, 0];

type Sink = { lines: number[]; triangles: number[]; points: number[] };

function hex(color: number): string {
  return `#${(color & 0xffffff).toString(16).padStart(6, "0")}`;
}

function floats(buffer: ArrayBuffer, offset: number, size: number): Float32Array {
  return new Float32Array(buffer, offset * Float32Array.BYTES_PER_ELEMENT, size);
}

function emit(sink: Sink, type: number, vertices: Float32Array, indices: Uint16Array | null, t: Transform): void {
  const x = (i: number) => t[0] * vertices[i * 2]! + t[1] * vertices[i * 2 + 1]! + t[2];
  const y = (i: number) => t[3] * vertices[i * 2]! + t[4] * vertices[i * 2 + 1]! + t[5];
  const count = indices ? indices.length : vertices.length / 2;
  const at = (n: number) => (indices ? indices[n]! : n);
  if (type === GEOMETRY.LINES || type === GEOMETRY.INDEXED_LINES) {
    for (let n = 0; n + 1 < count; n += 2) sink.lines.push(x(at(n)), y(at(n)), x(at(n + 1)), y(at(n + 1)));
  } else if (type === GEOMETRY.TRIANGLES || type === GEOMETRY.INDEXED_TRIANGLES) {
    for (let n = 0; n + 2 < count; n += 3) {
      sink.triangles.push(x(at(n)), y(at(n)), x(at(n + 1)), y(at(n + 1)), x(at(n + 2)), y(at(n + 2)));
    }
  } else if (type === GEOMETRY.POINTS || type === GEOMETRY.POINT_INSTANCE) {
    for (let n = 0; n < count; n += 1) sink.points.push(x(at(n)), y(at(n)));
  }
}

function emitBatch(scene: SerializedScene, sink: Sink, batch: SceneBatch, t: Transform): void {
  const type = batch.key.geometryType ?? -1;
  if (batch.chunks) {
    for (const chunk of batch.chunks) {
      const vertices = floats(scene.vertices, chunk.verticesOffset, chunk.verticesSize);
      const indices = new Uint16Array(scene.indices, chunk.indicesOffset * Uint16Array.BYTES_PER_ELEMENT, chunk.indicesSize);
      emit(sink, type, vertices, indices, t);
    }
    return;
  }
  if (batch.verticesOffset != null && batch.verticesSize != null) {
    emit(sink, type, floats(scene.vertices, batch.verticesOffset, batch.verticesSize), null, t);
  }
}

export function flattenScene(scene: SerializedScene, background = BASIC_VIEW_BACKGROUND): FlatScene {
  const layerColor = new Map(scene.layers.map((layer) => [layer.name, layer.color]));
  const groups = new Map<string, { layer: string; color: string; sink: Sink }>();
  const sinkFor = (layer: string | null, color: number): Sink => {
    const name = layer ?? "0";
    const shown = hex(TransformColor(color, background, false, true));
    const id = `${name}\u0000${shown}`;
    let group = groups.get(id);
    if (!group) {
      group = { layer: name, color: shown, sink: { lines: [], triangles: [], points: [] } };
      groups.set(id, group);
    }
    return group.sink;
  };
  const resolve = (color: number, layer: string | null): number => {
    if (color === BY_LAYER) return layerColor.get(layer ?? "0") ?? 0;
    if (color === BY_BLOCK) return 0;
    return color;
  };

  const blocks = new Map<string, SceneBatch[]>();
  const isInstance = (key: SceneKey) => key.geometryType === GEOMETRY.BLOCK_INSTANCE || key.geometryType === GEOMETRY.POINT_INSTANCE;
  for (const batch of scene.batches) {
    if (batch.key.blockName == null || isInstance(batch.key)) continue;
    const list = blocks.get(batch.key.blockName) ?? [];
    list.push(batch);
    blocks.set(batch.key.blockName, list);
  }

  /** dxf-viewer's _GetInstanceColor: the block's own color, or the insert's, or a layer's. */
  const instanceColor = (instance: SceneKey, part: SceneKey): number => {
    if (part.color === BY_BLOCK) return resolve(instance.color, instance.layerName);
    if (part.color === BY_LAYER) {
      if (part.layerName != null && layerColor.has(part.layerName)) return layerColor.get(part.layerName)!;
      return layerColor.get(instance.layerName ?? "0") ?? 0;
    }
    return part.color;
  };

  for (const batch of scene.batches) {
    const key = batch.key;
    if (key.blockName != null && !isInstance(key)) continue;
    if (key.geometryType === GEOMETRY.BLOCK_INSTANCE) {
      const parts = blocks.get(key.blockName ?? "") ?? [];
      if (batch.transformsOffset == null || !batch.transformsSize) continue;
      const all = floats(scene.transforms, batch.transformsOffset, batch.transformsSize);
      for (let i = 0; i + 5 < all.length; i += 6) {
        const t: Transform = [all[i]!, all[i + 1]!, all[i + 2]!, all[i + 3]!, all[i + 4]!, all[i + 5]!];
        for (const part of parts) emitBatch(scene, sinkFor(key.layerName, instanceColor(key, part.key)), part, t);
      }
      continue;
    }
    if (key.geometryType === GEOMETRY.POINT_INSTANCE) {
      const parts = blocks.get(key.blockName ?? "") ?? [];
      if (batch.verticesOffset == null || batch.verticesSize == null) continue;
      const offsets = floats(scene.vertices, batch.verticesOffset, batch.verticesSize);
      for (let i = 0; i + 1 < offsets.length; i += 2) {
        const t: Transform = [1, 0, offsets[i]!, 0, 1, offsets[i + 1]!];
        for (const part of parts) emitBatch(scene, sinkFor(key.layerName, instanceColor(key, part.key)), part, t);
      }
      emitBatch(scene, sinkFor(key.layerName, resolve(key.color, key.layerName)), batch, IDENTITY);
      continue;
    }
    emitBatch(scene, sinkFor(key.layerName, resolve(key.color, key.layerName)), batch, IDENTITY);
  }

  let segments = 0;
  let triangles = 0;
  const out: FlatGroup[] = [];
  for (const group of groups.values()) {
    const { lines, triangles: tris, points } = group.sink;
    if (!lines.length && !tris.length && !points.length) continue;
    segments += lines.length / 4;
    triangles += tris.length / 6;
    out.push({
      layer: group.layer,
      color: group.color,
      lines: Float32Array.from(lines),
      triangles: Float32Array.from(tris),
      points: Float32Array.from(points),
    });
  }
  const origin = scene.origin ?? { x: 0, y: 0 };
  const bounds = scene.bounds
    ? {
        minX: scene.bounds.minX - origin.x,
        maxX: scene.bounds.maxX - origin.x,
        minY: scene.bounds.minY - origin.y,
        maxY: scene.bounds.maxY - origin.y,
      }
    : null;
  return {
    groups: out,
    layers: scene.layers.map((layer) => ({
      name: layer.name,
      visible: layer.visible,
      color: hex(TransformColor(layer.color, background, false, true)),
    })),
    bounds,
    origin,
    segments,
    triangles,
  };
}

type ParsedLayer = { name?: string; visible?: boolean; frozen?: boolean };

/**
 * A converted DXF often marks layers off or frozen even when the drawing shows them.
 * The WebGL viewer keeps that geometry and the person hides a layer from the Layers button.
 * Force every layer on before the scene is built so the basic view starts the same way.
 */
export function revealParsedLayers(parsed: unknown): void {
  const layers = (parsed as { tables?: { layer?: { layers?: Record<string, ParsedLayer> } } })?.tables?.layer?.layers;
  if (!layers) return;
  for (const layer of Object.values(layers)) {
    if (!layer) continue;
    layer.visible = true;
    layer.frozen = false;
  }
}

/** Parse and build the scene on the main thread, the way the WebGL view does, without WebGL. */
export async function buildFlatScene(dxfText: string, fontFetchers: FontFetcher[] = viewerFontFetchers()): Promise<FlatScene> {
  const [{ default: DxfParser }, { DxfScene }] = await Promise.all([
    import("dxf-viewer/src/parser/DxfParser.js"),
    import("dxf-viewer/src/DxfScene.js"),
  ]);
  const parsed = new DxfParser().parseSync(dxfText);
  revealParsedLayers(parsed);
  const builder = new DxfScene({});
  await builder.Build(parsed, fontFetchers);
  if (!builder.scene) throw new Error("The drawing has no scene.");
  return flattenScene(builder.scene as unknown as SerializedScene);
}

export type View = { cx: number; cy: number; scale: number };

/** Center the bounds in a width x height box with a margin on each side, like DxfViewer.FitView. */
export function fitView(bounds: Bounds | null, width: number, height: number, margin = 0.08): View {
  if (!bounds || width <= 0 || height <= 0) return { cx: 0, cy: 0, scale: 1 };
  const w = Math.max(bounds.maxX - bounds.minX, 1e-9);
  const h = Math.max(bounds.maxY - bounds.minY, 1e-9);
  const scale = Math.min(width / (w * (1 + 2 * margin)), height / (h * (1 + 2 * margin)));
  return { cx: (bounds.minX + bounds.maxX) / 2, cy: (bounds.minY + bounds.maxY) / 2, scale };
}

/** Zoom about a screen point, so the spot under the pointer stays put. */
export function zoomAt(view: View, factor: number, px: number, py: number, width: number, height: number): View {
  const scale = Math.min(Math.max(view.scale * factor, 1e-9), 1e12);
  const wx = view.cx + (px - width / 2) / view.scale;
  const wy = view.cy - (py - height / 2) / view.scale;
  return { scale, cx: wx - (px - width / 2) / scale, cy: wy + (py - height / 2) / scale };
}

export type Canvas2D = {
  fillStyle: string | CanvasGradient | CanvasPattern;
  strokeStyle: string | CanvasGradient | CanvasPattern;
  lineWidth: number;
  fillRect: (x: number, y: number, w: number, h: number) => void;
  beginPath: () => void;
  moveTo: (x: number, y: number) => void;
  lineTo: (x: number, y: number) => void;
  closePath: () => void;
  stroke: () => void;
  fill: () => void;
};

/**
 * Triangles per fill() call. One path with every glyph triangle in it makes the browser's path
 * filler slow down far faster than linearly (300,000 tiny triangles took over four minutes in
 * headless Chrome, 64 per path took 0.14 s). Off-screen triangles are skipped.
 */
export const FILL_CHUNK = 64;

export function fillTriangles(
  ctx: Pick<Canvas2D, "beginPath" | "moveTo" | "lineTo" | "closePath" | "fill">,
  t: Float32Array,
  sx: (x: number) => number,
  sy: (y: number) => number,
  width: number,
  height: number,
): number {
  let open = 0;
  let drawn = 0;
  for (let i = 0; i + 5 < t.length; i += 6) {
    const ax = sx(t[i]!);
    const ay = sy(t[i + 1]!);
    const bx = sx(t[i + 2]!);
    const by = sy(t[i + 3]!);
    const cx = sx(t[i + 4]!);
    const cy = sy(t[i + 5]!);
    if ((ax < 0 && bx < 0 && cx < 0) || (ax > width && bx > width && cx > width)) continue;
    if ((ay < 0 && by < 0 && cy < 0) || (ay > height && by > height && cy > height)) continue;
    if (open === 0) ctx.beginPath();
    ctx.moveTo(ax, ay);
    ctx.lineTo(bx, by);
    ctx.lineTo(cx, cy);
    ctx.closePath();
    open += 1;
    drawn += 1;
    if (open === FILL_CHUNK) {
      ctx.fill();
      open = 0;
    }
  }
  if (open) ctx.fill();
  return drawn;
}

/** Draw the flat scene. Coordinates are mapped by hand, so a line stays one pixel at any zoom. */
export function paintFlatScene(ctx: Canvas2D, flat: FlatScene, view: View, width: number, height: number, hidden: ReadonlySet<string>): void {
  ctx.fillStyle = hex(BASIC_VIEW_BACKGROUND);
  ctx.fillRect(0, 0, width, height);
  const sx = (x: number) => (x - view.cx) * view.scale + width / 2;
  const sy = (y: number) => height / 2 - (y - view.cy) * view.scale;
  ctx.lineWidth = 1;
  for (const group of flat.groups) {
    if (hidden.has(group.layer)) continue;
    const t = group.triangles;
    if (t.length) {
      ctx.fillStyle = group.color;
      fillTriangles(ctx, t, sx, sy, width, height);
    }
    const l = group.lines;
    if (l.length) {
      ctx.strokeStyle = group.color;
      ctx.beginPath();
      for (let i = 0; i + 3 < l.length; i += 4) {
        ctx.moveTo(sx(l[i]!), sy(l[i + 1]!));
        ctx.lineTo(sx(l[i + 2]!), sy(l[i + 3]!));
      }
      ctx.stroke();
    }
    const p = group.points;
    if (p.length) {
      ctx.fillStyle = group.color;
      for (let i = 0; i + 1 < p.length; i += 2) ctx.fillRect(sx(p[i]!) - 1, sy(p[i + 1]!) - 1, 2, 2);
    }
  }
}
