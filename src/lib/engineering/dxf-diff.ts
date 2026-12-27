/**
 * DXF entity read and compare.
 * Match on the handle when both sides have one, otherwise on type and geometry.
 * The result is read-only. Nothing here writes a drawing.
 */

export type DrawOp =
  | { kind: "line"; x1: number; y1: number; x2: number; y2: number }
  | { kind: "circle"; x: number; y: number; r: number }
  | { kind: "arc"; x: number; y: number; r: number; start: number; end: number }
  | { kind: "poly"; points: { x: number; y: number }[] }
  | { kind: "text"; x: number; y: number; text: string }
  | { kind: "none" };

export type DxfEntity = {
  handle: string;
  type: string;
  layer: string;
  geometry: string;
  draw: DrawOp;
};

export type DiffKind = "added" | "removed" | "changed" | "unchanged";

export type EntityDiff = {
  kind: DiffKind;
  type: string;
  handle: string;
  layer: string;
  geometry: string;
  previous?: string;
  draw: DrawOp;
  previousDraw?: DrawOp;
};

const SKIP_TYPE = new Set(["SECTION", "ENDSEC", "EOF", "TABLE", "ENDTAB", "SEQEND", "VERTEX"]);

function norm(value: string): string {
  const text = value.trim();
  if (!text || /[a-z]/i.test(text)) return text;
  const n = Number(text);
  if (!Number.isFinite(n)) return text;
  return String(Math.round(n * 10000) / 10000);
}

function pairsOf(lines: string[]): { code: number; value: string }[] {
  const out: { code: number; value: string }[] = [];
  for (let i = 0; i + 1 < lines.length; i += 2) {
    const code = Number(lines[i]!.trim());
    if (!Number.isFinite(code)) continue;
    out.push({ code, value: lines[i + 1] ?? "" });
  }
  return out;
}

function drawOf(type: string, pairs: { code: number; value: string }[]): DrawOp {
  const first = (code: number) => pairs.find((pair) => pair.code === code)?.value;
  const num = (code: number) => Number(first(code) ?? "0");
  if (type === "LINE") {
    return { kind: "line", x1: num(10), y1: num(20), x2: num(11), y2: num(21) };
  }
  if (type === "CIRCLE") return { kind: "circle", x: num(10), y: num(20), r: Math.abs(num(40)) };
  if (type === "ARC") {
    return { kind: "arc", x: num(10), y: num(20), r: Math.abs(num(40)), start: num(50), end: num(51) };
  }
  if (type === "POINT") return { kind: "circle", x: num(10), y: num(20), r: 0 };
  if (type === "TEXT" || type === "MTEXT") {
    return { kind: "text", x: num(10), y: num(20), text: (first(1) ?? "").trim() };
  }
  if (type === "LWPOLYLINE" || type === "POLYLINE") {
    const points: { x: number; y: number }[] = [];
    for (let i = 0; i < pairs.length; i += 1) {
      if (pairs[i]!.code !== 10) continue;
      const y = pairs.slice(i + 1).find((pair) => pair.code === 20);
      points.push({ x: Number(pairs[i]!.value), y: Number(y?.value ?? 0) });
    }
    return points.length ? { kind: "poly", points } : { kind: "none" };
  }
  return { kind: "none" };
}

function geometryOf(type: string, layer: string, pairs: { code: number; value: string }[]): string {
  const bits: string[] = [];
  for (const pair of pairs) {
    if (pair.code === 0 || pair.code === 5 || pair.code === 8 || pair.code === 100 || pair.code === 102) continue;
    if (pair.code >= 5 && pair.code < 10) continue;
    if (pair.code >= 330 && pair.code < 370) continue;
    bits.push(`${pair.code}:${norm(pair.value)}`);
  }
  return `${type}|${layer}|${bits.join(";")}`;
}

export type DxfRecord = {
  handle: string;
  type: string;
  layer: string;
  geometry: string;
  pairs: { code: number; value: string }[];
};

/** Raw records of the ENTITIES section with their group codes. Header and tables are ignored. */
export function parseDxfRecords(text: string): DxfRecord[] {
  const lines = text.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
  const pairs = pairsOf(lines);
  let entities = false;
  let section = false;
  const out: DxfRecord[] = [];
  let current: { type: string; pairs: { code: number; value: string }[] } | null = null;
  const finish = () => {
    if (!current || SKIP_TYPE.has(current.type)) {
      current = null;
      return;
    }
    const handle = current.pairs.find((pair) => pair.code === 5)?.value.trim() ?? "";
    const layer = current.pairs.find((pair) => pair.code === 8)?.value.trim() || "0";
    out.push({ handle, type: current.type, layer, geometry: geometryOf(current.type, layer, current.pairs), pairs: current.pairs });
    current = null;
  };
  for (const pair of pairs) {
    if (pair.code === 0 && pair.value.trim() === "SECTION") {
      section = true;
      continue;
    }
    if (pair.code === 0 && pair.value.trim() === "ENDSEC") {
      finish();
      section = false;
      entities = false;
      continue;
    }
    if (section && pair.code === 2 && pair.value.trim() === "ENTITIES") {
      entities = true;
      continue;
    }
    if (!entities) continue;
    if (pair.code === 0) {
      finish();
      const type = pair.value.trim().toUpperCase();
      if (type && type !== "ENDSEC" && type !== "EOF") current = { type, pairs: [] };
      continue;
    }
    current?.pairs.push(pair);
  }
  finish();
  return out;
}

/** Entities in the ENTITIES section. Header and tables are ignored. */
export function parseDxfEntities(text: string): DxfEntity[] {
  return parseDxfRecords(text).map((record) => ({
    handle: record.handle,
    type: record.type,
    layer: record.layer,
    geometry: record.geometry,
    draw: drawOf(record.type, record.pairs),
  }));
}

function sameShape(a: DxfEntity, b: DxfEntity): boolean {
  return a.type === b.type && a.geometry === b.geometry;
}

/**
 * Left is the older side, right is the newer side.
 * A shared handle with the same geometry is unchanged.
 * A shared handle with different geometry is changed.
 * Anything left over is removed or added.
 */
export function diffDxfEntities(left: readonly DxfEntity[], right: readonly DxfEntity[]): EntityDiff[] {
  const unused = right.map((entity, index) => ({ entity, index }));
  const take = (pred: (entity: DxfEntity) => boolean) => {
    const at = unused.findIndex((row) => pred(row.entity));
    if (at < 0) return null;
    const [row] = unused.splice(at, 1);
    return row?.entity ?? null;
  };
  const out: EntityDiff[] = [];
  for (const entity of left) {
    const match = entity.handle
      ? take((other) => other.handle === entity.handle)
      : take((other) => !other.handle && sameShape(entity, other));
    if (!match) {
      out.push({
        kind: "removed",
        type: entity.type,
        handle: entity.handle,
        layer: entity.layer,
        geometry: entity.geometry,
        draw: entity.draw,
      });
      continue;
    }
    out.push({
      kind: sameShape(entity, match) ? "unchanged" : "changed",
      type: match.type,
      handle: match.handle || entity.handle,
      layer: match.layer,
      geometry: match.geometry,
      previous: sameShape(entity, match) ? undefined : entity.geometry,
      draw: match.draw,
      previousDraw: sameShape(entity, match) ? undefined : entity.draw,
    });
  }
  for (const row of unused) {
    out.push({
      kind: "added",
      type: row.entity.type,
      handle: row.entity.handle,
      layer: row.entity.layer,
      geometry: row.entity.geometry,
      draw: row.entity.draw,
    });
  }
  return out;
}

export function diffDxf(leftText: string, rightText: string): EntityDiff[] {
  return diffDxfEntities(parseDxfEntities(leftText), parseDxfEntities(rightText));
}

export function changedOnly(rows: readonly EntityDiff[]): EntityDiff[] {
  return rows.filter((row) => row.kind !== "unchanged");
}

export type Bounds = { minX: number; minY: number; maxX: number; maxY: number };

function grow(bounds: Bounds, x: number, y: number) {
  bounds.minX = Math.min(bounds.minX, x);
  bounds.minY = Math.min(bounds.minY, y);
  bounds.maxX = Math.max(bounds.maxX, x);
  bounds.maxY = Math.max(bounds.maxY, y);
}

export function entityBounds(entities: readonly DxfEntity[], layers?: ReadonlySet<string>): Bounds | null {
  const bounds: Bounds = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  let any = false;
  for (const entity of entities) {
    if (layers && !layers.has(entity.layer)) continue;
    const op = entity.draw;
    if (op.kind === "line") {
      grow(bounds, op.x1, op.y1);
      grow(bounds, op.x2, op.y2);
      any = true;
    } else if (op.kind === "circle" || op.kind === "arc") {
      grow(bounds, op.x - op.r, op.y - op.r);
      grow(bounds, op.x + op.r, op.y + op.r);
      any = true;
    } else if (op.kind === "poly") {
      for (const point of op.points) grow(bounds, point.x, point.y);
      any = any || op.points.length > 0;
    } else if (op.kind === "text") {
      grow(bounds, op.x, op.y);
      any = true;
    }
  }
  return any ? bounds : null;
}
