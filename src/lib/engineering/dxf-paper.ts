/**
 * A layout drawing keeps the sheet border in paper space and the shop geometry in model space.
 * The layout viewport is the map between them: a scale, a shift, and sometimes a twist.
 * The preview draws both spaces in one picture. Without that map, model text keeps its model
 * coordinates and sits above the paper border, with the model frame still higher.
 * This bakes each on-layout viewport into the model entities and then makes the viewport an
 * identity, so a second pass does not move them again. A drawing with no layout viewport, or
 * one whose viewport is already one-to-one, is returned unchanged.
 */

type Pair = { code: string; value: string };
type Record = { type: string; pairs: Pair[]; paper: boolean };

type View = {
  id: number;
  paperCx: number;
  paperCy: number;
  paperWidth: number;
  paperHeight: number;
  viewCx: number;
  viewCy: number;
  viewHeight: number;
  /** View twist, degrees, counterclockwise. */
  twist: number;
  scale: number;
};

const IDENTITY_EPS = 1e-9;

function codeOf(pair: Pair): string {
  return pair.code.trim();
}

function valueOf(pair: Pair): string {
  return pair.value.trim();
}

function isCode(pair: Pair, code: string): boolean {
  return codeOf(pair) === code;
}

function linesOf(text: string): string[] {
  const lines = text.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
  if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  return lines;
}

function pairsFrom(lines: string[]): Pair[] | null {
  if (lines.length % 2 !== 0) return null;
  const pairs: Pair[] = [];
  for (let i = 0; i < lines.length; i += 2) {
    const code = lines[i] ?? "";
    if (!/^\s*-?\d+\s*$/.test(code)) return null;
    pairs.push({ code, value: lines[i + 1] ?? "" });
  }
  return pairs;
}

function formatNum(n: number): string {
  if (!Number.isFinite(n)) return "0";
  const rounded = Math.round(n * 1e8) / 1e8;
  if (Object.is(rounded, -0)) return "0";
  return String(rounded);
}

function formatPairs(pairs: Pair[]): string {
  return `${pairs.map((pair) => `${pair.code}\n${pair.value}`).join("\n")}\n`;
}

function numAt(pairs: Pair[], code: string): number | null {
  const pair = pairs.find((item) => isCode(item, code));
  if (!pair) return null;
  const n = Number(valueOf(pair));
  return Number.isFinite(n) ? n : null;
}

function paperRecord(pairs: Pair[]): boolean {
  return pairs.some((pair) => isCode(pair, "67") && Number(valueOf(pair)) === 1);
}

/** Layout viewports that actually show model space. Id 1 is the sheet itself. */
function layoutViews(records: Record[]): View[] {
  const views: View[] = [];
  for (const record of records) {
    if (record.type !== "VIEWPORT" || !record.paper) continue;
    const id = numAt(record.pairs, "69");
    if (id == null || id < 2) continue;
    const status = numAt(record.pairs, "68");
    if (status != null && status <= 0) continue;
    const paperCx = numAt(record.pairs, "10");
    const paperCy = numAt(record.pairs, "20");
    const paperWidth = numAt(record.pairs, "40");
    const paperHeight = numAt(record.pairs, "41");
    const viewCx = numAt(record.pairs, "12") ?? paperCx;
    const viewCy = numAt(record.pairs, "22") ?? paperCy;
    const viewHeight = numAt(record.pairs, "45");
    const twist = numAt(record.pairs, "51") ?? 0;
    if (
      paperCx == null || paperCy == null || viewCx == null || viewCy == null ||
      paperHeight == null || viewHeight == null || !(paperHeight > 0) || !(viewHeight > 0)
    ) {
      continue;
    }
    views.push({
      id,
      paperCx,
      paperCy,
      paperWidth: paperWidth ?? paperHeight,
      paperHeight,
      viewCx,
      viewCy,
      viewHeight,
      twist,
      scale: paperHeight / viewHeight,
    });
  }
  views.sort((a, b) => a.id - b.id);
  return views;
}

function isIdentity(view: View): boolean {
  return Math.abs(view.scale - 1) < IDENTITY_EPS
    && Math.abs(view.paperCx - view.viewCx) < IDENTITY_EPS
    && Math.abs(view.paperCy - view.viewCy) < IDENTITY_EPS
    && Math.abs(view.twist) < IDENTITY_EPS;
}

function rotate(x: number, y: number, degrees: number): [number, number] {
  if (!degrees) return [x, y];
  const a = degrees * Math.PI / 180;
  const c = Math.cos(a);
  const s = Math.sin(a);
  return [x * c - y * s, x * s + y * c];
}

/** Model point to paper, rotating by the opposite of the view twist. */
function mapPoint(view: View, x: number, y: number): [number, number] {
  const [rx, ry] = rotate(x - view.viewCx, y - view.viewCy, -view.twist);
  return [view.paperCx + rx * view.scale, view.paperCy + ry * view.scale];
}

/** A direction or axis, scaled into paper, not shifted. */
function mapVector(view: View, x: number, y: number): [number, number] {
  const [rx, ry] = rotate(x, y, -view.twist);
  return [rx * view.scale, ry * view.scale];
}

function clonePairs(pairs: Pair[]): Pair[] {
  return pairs.map((pair) => ({ code: pair.code, value: pair.value }));
}

function writeNum(pair: Pair, n: number): void {
  pair.value = formatNum(n);
}

/** Rewrite a coordinate group and the Y group that follows it. */
function mapGroups(pairs: Pair[], code: string, map: (x: number, y: number) => [number, number]): void {
  const yCode = String(Number(code) + 10);
  for (let i = 0; i < pairs.length - 1; i += 1) {
    if (!isCode(pairs[i]!, code) || !isCode(pairs[i + 1]!, yCode)) continue;
    const x = Number(valueOf(pairs[i]!));
    const y = Number(valueOf(pairs[i + 1]!));
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    const [nx, ny] = map(x, y);
    writeNum(pairs[i]!, nx);
    writeNum(pairs[i + 1]!, ny);
    i += 1;
  }
}

function scaleGroups(pairs: Pair[], code: string, scale: number): void {
  if (scale === 1) return;
  for (const pair of pairs) {
    if (!isCode(pair, code)) continue;
    const n = Number(valueOf(pair));
    if (Number.isFinite(n)) writeNum(pair, n * scale);
  }
}

function addDegrees(pairs: Pair[], code: string, delta: number): void {
  if (!delta) return;
  for (const pair of pairs) {
    if (!isCode(pair, code)) continue;
    const n = Number(valueOf(pair));
    if (Number.isFinite(n)) writeNum(pair, n + delta);
  }
}

function ensureScale(pairs: Pair[], code: string, scale: number): void {
  if (pairs.some((pair) => isCode(pair, code))) {
    scaleGroups(pairs, code, scale);
    return;
  }
  if (scale === 1) return;
  pairs.push({ code, value: formatNum(scale) });
}

function ensureAngle(pairs: Pair[], code: string, delta: number): void {
  if (!delta) return;
  if (pairs.some((pair) => isCode(pair, code))) {
    addDegrees(pairs, code, delta);
    return;
  }
  pairs.push({ code, value: formatNum(delta) });
}

const POINT_CODES = ["10", "11", "12", "13", "14", "15", "16", "17"];

function mapPoints(pairs: Pair[], view: View, codes: string[]): void {
  for (const code of codes) mapGroups(pairs, code, (x, y) => mapPoint(view, x, y));
}

function rewriteEntity(type: string, pairs: Pair[], view: View): void {
  const angle = -view.twist;
  switch (type) {
    case "LINE":
    case "POINT":
    case "SOLID":
    case "TRACE":
    case "3DFACE":
    case "SPLINE":
      mapPoints(pairs, view, POINT_CODES);
      break;
    case "CIRCLE":
      mapPoints(pairs, view, ["10"]);
      scaleGroups(pairs, "40", view.scale);
      break;
    case "ARC":
      mapPoints(pairs, view, ["10"]);
      scaleGroups(pairs, "40", view.scale);
      addDegrees(pairs, "50", angle);
      addDegrees(pairs, "51", angle);
      break;
    case "TEXT":
    case "ATTRIB":
    case "ATTDEF":
      mapPoints(pairs, view, ["10", "11"]);
      scaleGroups(pairs, "40", view.scale);
      addDegrees(pairs, "50", angle);
      break;
    case "MTEXT":
      mapPoints(pairs, view, ["10"]);
      mapGroups(pairs, "11", (x, y) => mapVector(view, x, y));
      scaleGroups(pairs, "40", view.scale);
      scaleGroups(pairs, "41", view.scale);
      addDegrees(pairs, "50", angle);
      break;
    case "INSERT":
      mapPoints(pairs, view, ["10"]);
      ensureScale(pairs, "41", view.scale);
      ensureScale(pairs, "42", view.scale);
      scaleGroups(pairs, "44", view.scale);
      scaleGroups(pairs, "45", view.scale);
      ensureAngle(pairs, "50", angle);
      break;
    case "LWPOLYLINE":
      mapPoints(pairs, view, ["10"]);
      scaleGroups(pairs, "40", view.scale);
      scaleGroups(pairs, "41", view.scale);
      scaleGroups(pairs, "43", view.scale);
      break;
    case "HATCH":
      mapPoints(pairs, view, ["10"]);
      break;
    case "VERTEX":
      mapPoints(pairs, view, ["10"]);
      scaleGroups(pairs, "40", view.scale);
      scaleGroups(pairs, "41", view.scale);
      break;
    case "ELLIPSE":
      mapPoints(pairs, view, ["10"]);
      mapGroups(pairs, "11", (x, y) => mapVector(view, x, y));
      break;
    case "WIPEOUT":
    case "IMAGE":
      mapPoints(pairs, view, ["10"]);
      mapGroups(pairs, "11", (x, y) => mapVector(view, x, y));
      mapGroups(pairs, "12", (x, y) => mapVector(view, x, y));
      break;
    case "DIMENSION":
      mapPoints(pairs, view, POINT_CODES);
      addDegrees(pairs, "50", angle);
      break;
    default:
      break;
  }
}

function tagHandles(pairs: Pair[], known: Set<string>, suffix: string): void {
  for (const pair of pairs) {
    const code = codeOf(pair);
    if (code === "5") {
      pair.value = `${valueOf(pair)}${suffix}`;
      continue;
    }
    if ((code === "330" || code === "340" || code === "360") && known.has(valueOf(pair))) {
      pair.value = `${valueOf(pair)}${suffix}`;
    }
  }
}

function placedModel(records: Record[], views: View[]): Record[] {
  const known = new Set<string>();
  for (const record of records) {
    const handle = record.pairs.find((pair) => isCode(pair, "5"));
    if (handle) known.add(valueOf(handle));
  }
  const out: Record[] = [];
  for (let index = 0; index < views.length; index += 1) {
    const view = views[index]!;
    // The first copy keeps its handles so attributes still find their insert.
    const suffix = index === 0 ? "" : `_${view.id}`;
    for (const record of records) {
      const pairs = clonePairs(record.pairs);
      rewriteEntity(record.type, pairs, view);
      if (suffix) tagHandles(pairs, known, suffix);
      out.push({ type: record.type, pairs, paper: false });
    }
  }
  return out;
}

function identityViewport(pairs: Pair[], view: View): void {
  for (const pair of pairs) {
    if (isCode(pair, "12")) writeNum(pair, view.paperCx);
    else if (isCode(pair, "22")) writeNum(pair, view.paperCy);
    else if (isCode(pair, "45")) writeNum(pair, view.paperHeight);
    else if (isCode(pair, "51")) writeNum(pair, 0);
  }
}

function mapBox(minX: number, minY: number, maxX: number, maxY: number, view: View): { minX: number; minY: number; maxX: number; maxY: number } {
  const corners = [
    mapPoint(view, minX, minY),
    mapPoint(view, minX, maxY),
    mapPoint(view, maxX, minY),
    mapPoint(view, maxX, maxY),
  ];
  let loX = corners[0]![0];
  let loY = corners[0]![1];
  let hiX = loX;
  let hiY = loY;
  for (const [x, y] of corners) {
    if (x < loX) loX = x;
    if (y < loY) loY = y;
    if (x > hiX) hiX = x;
    if (y > hiY) hiY = y;
  }
  return { minX: loX, minY: loY, maxX: hiX, maxY: hiY };
}

function transformHeader(pairs: Pair[], views: View[]): void {
  let variable = "";
  let minX = Number.NaN;
  let minY = Number.NaN;
  let maxX = Number.NaN;
  let maxY = Number.NaN;
  let minXI = -1;
  let minYI = -1;
  let maxXI = -1;
  let maxYI = -1;
  for (let i = 0; i < pairs.length; i += 1) {
    const pair = pairs[i]!;
    if (isCode(pair, "9")) {
      variable = valueOf(pair);
      continue;
    }
    if (isCode(pair, "0")) {
      variable = "";
      continue;
    }
    if (variable === "$EXTMIN" && isCode(pair, "10")) {
      minX = Number(valueOf(pair));
      minXI = i;
    } else if (variable === "$EXTMIN" && isCode(pair, "20")) {
      minY = Number(valueOf(pair));
      minYI = i;
    } else if (variable === "$EXTMAX" && isCode(pair, "10")) {
      maxX = Number(valueOf(pair));
      maxXI = i;
    } else if (variable === "$EXTMAX" && isCode(pair, "20")) {
      maxY = Number(valueOf(pair));
      maxYI = i;
    }
  }
  if (![minX, minY, maxX, maxY].every(Number.isFinite) || minXI < 0 || minYI < 0 || maxXI < 0 || maxYI < 0) return;
  let box: { minX: number; minY: number; maxX: number; maxY: number } | null = null;
  for (const view of views) {
    const next = mapBox(minX, minY, maxX, maxY, view);
    if (!box) box = next;
    else {
      box = {
        minX: Math.min(box.minX, next.minX),
        minY: Math.min(box.minY, next.minY),
        maxX: Math.max(box.maxX, next.maxX),
        maxY: Math.max(box.maxY, next.maxY),
      };
    }
  }
  if (!box) return;
  writeNum(pairs[minXI]!, box.minX);
  writeNum(pairs[minYI]!, box.minY);
  writeNum(pairs[maxXI]!, box.maxX);
  writeNum(pairs[maxYI]!, box.maxY);
}

/** 1 means the saved view is model space. 0 means a layout. Missing is treated as a layout only when a viewport asks for one. */
function tileMode(pairs: Pair[]): number | null {
  let variable = "";
  for (const pair of pairs) {
    if (isCode(pair, "9")) {
      variable = valueOf(pair);
      continue;
    }
    if (isCode(pair, "0")) {
      variable = "";
      continue;
    }
    if (variable === "$TILEMODE" && isCode(pair, "70")) {
      const n = Number(valueOf(pair));
      return Number.isFinite(n) ? n : null;
    }
  }
  return null;
}

function splitEntities(pairs: Pair[]): { before: Pair[]; records: Record[]; after: Pair[] } | null {
  let section = "";
  let entitiesAt = -1;
  for (let i = 0; i < pairs.length - 1; i += 1) {
    if (isCode(pairs[i]!, "0") && valueOf(pairs[i]!) === "SECTION" && isCode(pairs[i + 1]!, "2")) {
      section = valueOf(pairs[i + 1]!);
      if (section === "ENTITIES") {
        entitiesAt = i + 2;
        break;
      }
    }
  }
  if (entitiesAt < 0) return null;
  const records: Record[] = [];
  let i = entitiesAt;
  while (i < pairs.length) {
    if (isCode(pairs[i]!, "0") && valueOf(pairs[i]!) === "ENDSEC") break;
    if (!isCode(pairs[i]!, "0")) return null;
    const type = valueOf(pairs[i]!);
    const body = [pairs[i]!];
    i += 1;
    while (i < pairs.length && !isCode(pairs[i]!, "0")) {
      body.push(pairs[i]!);
      i += 1;
    }
    records.push({ type, pairs: body, paper: paperRecord(body) });
  }
  return { before: pairs.slice(0, entitiesAt), records, after: pairs.slice(i) };
}

/**
 * Move model-space geometry onto each layout viewport.
 * Block definitions stay in block coordinates; an INSERT's point and scale carry the map.
 */
export function placeModelInPaper(source: string): string {
  const lines = linesOf(source);
  const pairs = pairsFrom(lines);
  if (!pairs) return source;
  // Model space is the saved view. A layout viewport in the file must not move it.
  if (tileMode(pairs) === 1) return source;
  const split = splitEntities(pairs);
  if (!split) return source;
  const views = layoutViews(split.records);
  if (views.length === 0 || views.every(isIdentity)) return source;

  const model = split.records.filter((record) => !record.paper && record.type !== "VIEWPORT");
  const paper = split.records.filter((record) => record.paper || record.type === "VIEWPORT");
  for (const record of paper) {
    if (record.type !== "VIEWPORT") continue;
    const id = numAt(record.pairs, "69");
    const view = views.find((item) => item.id === id);
    if (view) identityViewport(record.pairs, view);
  }
  transformHeader(split.before, views);
  const placed = placedModel(model, views);
  const out = [
    ...split.before,
    ...placed.flatMap((record) => record.pairs),
    ...paper.flatMap((record) => record.pairs),
    ...split.after,
  ];
  return formatPairs(out);
}
