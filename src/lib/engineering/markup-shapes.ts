/**
 * Drawing markup, the parts that do not touch a screen or a database.
 * Marks live in drawing coordinates (the numbers in the DXF) and name the entity handle they point at.
 *
 * Every kind has its own shape, line style, and printed label, so a mark is never told apart by color.
 * The paint code uses one dark ink with a light halo. Color could be added later and nothing would depend on it.
 */
import { parseDxfRecords, type DxfRecord } from "./dxf-diff.ts";

export const MARK_KINDS = ["change_text", "delete", "note", "cloud"] as const;
export type MarkKind = (typeof MARK_KINDS)[number];
export type ApplyClass = "auto" | "assisted" | "manual";
export type MarkState = "open" | "accepted" | "rejected" | "conflict" | "orphaned" | "applied" | "skipped";

export type Pt = { x: number; y: number };
export type Box = { minX: number; minY: number; maxX: number; maxY: number };

export type MarkGeometry = {
  /** Text and delete: the box around the target, in drawing units. */
  box?: Box;
  /** Note: where the note sits. */
  at?: Pt;
  /** Note: the point the leader runs to, when the note is dragged away from its target. */
  to?: Pt;
  /** Cloud: the closed outline. */
  points?: Pt[];
};

export type MarkPayload = {
  oldText?: string;
  newText?: string;
  text?: string;
  tag?: string;
  placeInDrawing?: boolean;
};

export type MarkInput = {
  kind: MarkKind;
  handle: string | null;
  entityType: string | null;
  entityLayer: string | null;
  fingerprint: string | null;
  geometry: MarkGeometry;
  payload: MarkPayload;
};

export type MarkView = MarkInput & {
  id: string;
  seq: number;
  applyClass: ApplyClass;
  state: MarkState;
  reviewNote: string;
};

export const MAX_MARKS = 500;
export const MAX_MARK_TEXT = 500;
export const MAX_CLOUD_POINTS = 200;
const COORD_LIMIT = 1e12;

/** What each mark looks like, in words. The legend and the list print these. */
export const MARK_STYLE: Record<
  MarkKind,
  { label: string; badge: string; look: string; dash: number[]; width: number; tool: string }
> = {
  change_text: { label: "CHANGE TEXT", badge: "T", look: "solid underline with square brackets", dash: [], width: 2, tool: "Change text" },
  delete: { label: "DELETE", badge: "X", look: "dashed box with a cross", dash: [6, 3], width: 2, tool: "Delete" },
  note: { label: "NOTE", badge: "N", look: "callout box with a pointer and a dotted leader", dash: [2, 3], width: 1.5, tool: "Note" },
  cloud: { label: "CLOUD", badge: "C", look: "scalloped outline", dash: [], width: 3, tool: "Cloud" },
};

/** A state is always shown with its word. A plain open mark adds nothing. */
export const STATE_WORD: Record<MarkState, string> = {
  open: "",
  accepted: "+ ACCEPTED",
  rejected: "x REJECTED",
  conflict: "! CHANGED SINCE",
  orphaned: "? NOT FOUND",
  applied: "= APPLIED",
  skipped: "- SKIPPED",
};

function clip(text: string, n: number): string {
  return text.length > n ? `${text.slice(0, n - 1)}…` : text;
}

/** The words on a mark and in the list, for example `#3 CHANGE TEXT to "Sheet 2"`. */
export function markLabel(mark: Pick<MarkView, "seq" | "kind" | "payload" | "state">): string {
  const base = `#${mark.seq} ${MARK_STYLE[mark.kind].label}`;
  let detail = "";
  if (mark.kind === "change_text") detail = ` to "${clip(mark.payload.newText ?? "", 24)}"`;
  else if (mark.kind === "note") detail = `: ${clip(mark.payload.text ?? "", 28)}`;
  else if (mark.kind === "cloud") detail = mark.payload.tag ? ` ${clip(mark.payload.tag, 8)}` : "";
  const state = STATE_WORD[mark.state];
  return `${base}${detail}${state ? ` · ${state}` : ""}`;
}

// ---- checks shared by the server and the screen ----

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;

export function cleanMarkText(raw: unknown): string {
  return String(raw ?? "").replace(CONTROL, " ").replace(/\r\n?/g, "\n").trim().slice(0, MAX_MARK_TEXT);
}

function finite(n: unknown): n is number {
  return typeof n === "number" && Number.isFinite(n) && Math.abs(n) < COORD_LIMIT;
}

function cleanPt(raw: unknown): Pt | null {
  const p = raw as Pt | null | undefined;
  return p && finite(p.x) && finite(p.y) ? { x: p.x, y: p.y } : null;
}

function cleanBox(raw: unknown): Box | null {
  const b = raw as Box | null | undefined;
  if (!b || !finite(b.minX) || !finite(b.minY) || !finite(b.maxX) || !finite(b.maxY)) return null;
  return { minX: Math.min(b.minX, b.maxX), minY: Math.min(b.minY, b.maxY), maxX: Math.max(b.minX, b.maxX), maxY: Math.max(b.minY, b.maxY) };
}

/** MTEXT formatting codes (\P, \f, {…}) cannot be rewritten as plain text. */
export function hasTextFormatting(text: string): boolean {
  return /[\\{}]/.test(text);
}

const DELETE_MANUAL = new Set(["DIMENSION", "ATTDEF", "SEQEND", "VERTEX", "VIEWPORT"]);

/** The engine does it (auto), does it after a confirmed warning (assisted), or a CAD person does (manual). */
export function applyClassFor(kind: MarkKind, entityType: string | null, payload: MarkPayload): ApplyClass {
  const type = (entityType ?? "").toUpperCase();
  if (kind === "change_text") {
    if (type === "TEXT" || type === "ATTRIB") return "auto";
    if (type === "MTEXT") return hasTextFormatting(payload.oldText ?? "") ? "manual" : "auto";
    return "manual";
  }
  if (kind === "delete") {
    if (DELETE_MANUAL.has(type)) return "manual";
    if (type === "INSERT") return "assisted";
    return "auto";
  }
  if (kind === "note") return payload.placeInDrawing === true ? "auto" : "manual";
  return "auto";
}

export type MarkCheck = { ok: true; value: MarkInput } | { ok: false; message: string };

/** Clean and check a mark from the client. Nothing from the screen is trusted. */
export function checkMarkInput(raw: unknown): MarkCheck {
  const r = (raw ?? {}) as Record<string, unknown>;
  const kind = r.kind as MarkKind;
  if (!(MARK_KINDS as readonly string[]).includes(kind)) return { ok: false, message: "That mark type is not available yet." };
  const handleRaw = r.handle == null || r.handle === "" ? null : String(r.handle).trim();
  if (handleRaw != null && !/^[0-9A-Fa-f]{1,16}$/.test(handleRaw)) return { ok: false, message: "That drawing item has no usable handle." };
  const fingerprint = r.fingerprint == null || r.fingerprint === "" ? null : String(r.fingerprint);
  if (fingerprint != null && !/^[0-9a-f]{16}$/.test(fingerprint)) return { ok: false, message: "That drawing item could not be read." };
  const entityType = r.entityType == null ? null : String(r.entityType).toUpperCase().replace(/[^A-Z0-9_]/g, "").slice(0, 24) || null;
  const entityLayer = r.entityLayer == null ? null : cleanMarkText(r.entityLayer).slice(0, 80) || null;
  const g = (r.geometry ?? {}) as Record<string, unknown>;
  const p = (r.payload ?? {}) as Record<string, unknown>;
  const geometry: MarkGeometry = {};
  const payload: MarkPayload = {};
  if (kind === "change_text" || kind === "delete") {
    if (!handleRaw) return { ok: false, message: "Pick a drawing item first." };
    const box = cleanBox(g.box);
    if (!box) return { ok: false, message: "The mark has no position." };
    geometry.box = box;
  }
  if (kind === "change_text") {
    if (!["TEXT", "MTEXT", "ATTRIB"].includes(entityType ?? "")) return { ok: false, message: "Only text can be changed." };
    const newText = cleanMarkText(p.newText);
    const oldText = cleanMarkText(p.oldText);
    if (!newText) return { ok: false, message: "Type the new text." };
    if (newText === oldText) return { ok: false, message: "The new text is the same as the old text." };
    payload.oldText = oldText;
    payload.newText = newText;
  }
  if (kind === "note") {
    const at = cleanPt(g.at);
    if (!at) return { ok: false, message: "The note has no position." };
    geometry.at = at;
    if (g.to != null) {
      const to = cleanPt(g.to);
      if (!to) return { ok: false, message: "The note leader is not valid." };
      geometry.to = to;
    }
    const text = cleanMarkText(p.text);
    if (!text) return { ok: false, message: "Type the note." };
    payload.text = text;
    payload.placeInDrawing = p.placeInDrawing === true;
  }
  if (kind === "cloud") {
    const list = Array.isArray(g.points) ? (g.points as unknown[]) : [];
    if (list.length < 3 || list.length > MAX_CLOUD_POINTS) return { ok: false, message: "A cloud needs from 3 to 200 corners." };
    const points: Pt[] = [];
    for (const item of list) {
      const pt = cleanPt(item);
      if (!pt) return { ok: false, message: "The cloud outline is not valid." };
      points.push(pt);
    }
    geometry.points = points;
    const tag = cleanMarkText(p.tag).slice(0, 12);
    const text = cleanMarkText(p.text);
    if (tag) payload.tag = tag;
    if (text) payload.text = text;
  }
  return { ok: true, value: { kind, handle: handleRaw, entityType, entityLayer, fingerprint, geometry, payload } };
}

// ---- picking: which drawing item is under the pointer ----

export type PickEntry = {
  handle: string;
  type: string;
  layer: string;
  fingerprint: string;
  box: Box;
  /** Text and attribute value, when the item is text. */
  text: string | null;
  /** Drawn parts for a distance test. */
  segs: number[];
  /** Radius, for a circle: the ring is the target. */
  ring: { x: number; y: number; r: number; start?: number; end?: number } | null;
  point: Pt | null;
};

/** Two 32-bit FNV-1a hashes, 16 hex digits. It tells one entity version from another. It is not a secret. */
export function fingerprintOf(source: string): string {
  let a = 0x811c9dc5;
  let b = 0x01000193 ^ 0xdeadbeef;
  for (let i = 0; i < source.length; i += 1) {
    const c = source.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193) >>> 0;
    b = Math.imul(b ^ (c + i), 0x85ebca6b) >>> 0;
  }
  return a.toString(16).padStart(8, "0") + b.toString(16).padStart(8, "0");
}

function first(r: DxfRecord, code: number): string | undefined {
  return r.pairs.find((pair) => pair.code === code)?.value;
}

function num(r: DxfRecord, code: number, fallback = 0): number {
  const v = Number(first(r, code));
  return Number.isFinite(v) ? v : fallback;
}

function has(r: DxfRecord, code: number): boolean {
  return r.pairs.some((pair) => pair.code === code);
}

function grown(box: Box, x: number, y: number) {
  box.minX = Math.min(box.minX, x);
  box.minY = Math.min(box.minY, y);
  box.maxX = Math.max(box.maxX, x);
  box.maxY = Math.max(box.maxY, y);
}

/** A text box from its insert point, height, and length. Rotation is ignored, so the box is an estimate. */
function textBox(r: DxfRecord, value: string): Box {
  const h = Math.max(num(r, 40, 2.5), 1e-6);
  const mtext = r.type === "MTEXT";
  const lines = value.split(/\\P|\n/);
  const longest = Math.max(1, ...lines.map((line) => line.length));
  const refWidth = mtext ? num(r, 41, 0) : 0;
  const width = refWidth > 0 ? Math.min(refWidth, longest * h * 0.62) : longest * h * 0.62 * (mtext ? 1 : num(r, 41, 1) || 1);
  const useAlign = !mtext && (num(r, 72, 0) !== 0 || num(r, 73, 0) !== 0) && has(r, 11);
  const x = useAlign ? num(r, 11) : num(r, 10);
  const y = useAlign ? num(r, 21) : num(r, 20);
  const total = h * (mtext ? lines.length * 1.4 : 1);
  let left = x;
  let bottom = y;
  if (mtext) {
    const at = num(r, 71, 1);
    const col = (at - 1) % 3;
    left = col === 0 ? x : col === 1 ? x - width / 2 : x - width;
    const row = Math.floor((at - 1) / 3);
    bottom = row === 0 ? y - total : row === 1 ? y - total / 2 : y;
  } else {
    const hj = num(r, 72, 0);
    if (hj === 1 || hj === 4) left = x - width / 2;
    else if (hj === 2) left = x - width;
    const vj = num(r, 73, 0);
    if (vj === 2) bottom = y - h / 2;
    else if (vj === 3) bottom = y - h;
  }
  return { minX: left, minY: bottom, maxX: left + width, maxY: bottom + total };
}

/** One entry per pickable ENTITIES record. Paper-space items are left out. */
export function buildPickIndex(dxfText: string): PickEntry[] {
  const out: PickEntry[] = [];
  for (const r of parseDxfRecords(dxfText)) {
    if (num(r, 67, 0) === 1) continue;
    const base = { handle: r.handle, type: r.type, layer: r.layer, fingerprint: fingerprintOf(r.geometry) };
    if (!/^[0-9A-Fa-f]{1,16}$/.test(r.handle)) continue;
    const box: Box = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
    const segs: number[] = [];
    let text: string | null = null;
    let ring: PickEntry["ring"] = null;
    let point: Pt | null = null;
    if (r.type === "LINE") {
      const x1 = num(r, 10), y1 = num(r, 20), x2 = num(r, 11), y2 = num(r, 21);
      segs.push(x1, y1, x2, y2);
      grown(box, x1, y1);
      grown(box, x2, y2);
    } else if (r.type === "CIRCLE" || r.type === "ARC") {
      const x = num(r, 10), y = num(r, 20), rad = Math.abs(num(r, 40));
      ring = r.type === "ARC" ? { x, y, r: rad, start: num(r, 50), end: num(r, 51) } : { x, y, r: rad };
      grown(box, x - rad, y - rad);
      grown(box, x + rad, y + rad);
    } else if (r.type === "LWPOLYLINE" || r.type === "POLYLINE") {
      const pts: Pt[] = [];
      for (let i = 0; i < r.pairs.length; i += 1) {
        if (r.pairs[i]!.code !== 10) continue;
        const y = r.pairs.slice(i + 1).find((pair) => pair.code === 20);
        pts.push({ x: Number(r.pairs[i]!.value), y: Number(y?.value ?? 0) });
      }
      for (let i = 0; i + 1 < pts.length; i += 1) segs.push(pts[i]!.x, pts[i]!.y, pts[i + 1]!.x, pts[i + 1]!.y);
      if (pts.length > 2 && (num(r, 70, 0) & 1) === 1) segs.push(pts[pts.length - 1]!.x, pts[pts.length - 1]!.y, pts[0]!.x, pts[0]!.y);
      for (const pt of pts) grown(box, pt.x, pt.y);
    } else if (r.type === "TEXT" || r.type === "MTEXT" || r.type === "ATTRIB") {
      text = (first(r, 1) ?? "").trim();
      Object.assign(box, textBox(r, text));
    } else {
      const useMid = r.type === "DIMENSION" && has(r, 11);
      const x = useMid ? num(r, 11) : num(r, 10);
      const y = useMid ? num(r, 21) : num(r, 20);
      if (has(r, 10) || useMid) {
        point = { x, y };
        grown(box, x, y);
      }
    }
    if (!Number.isFinite(box.minX) || !Number.isFinite(box.maxX)) continue;
    out.push({ ...base, box, text, segs, ring, point });
  }
  return out;
}

function segDist(px: number, py: number, x1: number, y1: number, x2: number, y2: number): number {
  const dx = x2 - x1, dy = y2 - y1;
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / len2));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

function boxDist(box: Box, x: number, y: number): number {
  const dx = Math.max(box.minX - x, 0, x - box.maxX);
  const dy = Math.max(box.minY - y, 0, y - box.maxY);
  return Math.hypot(dx, dy);
}

function angleIn(a: number, start: number, end: number): boolean {
  const norm = (v: number) => ((v % 360) + 360) % 360;
  const s = norm(start), e = norm(end), x = norm(a);
  return s <= e ? x >= s && x <= e : x >= s || x <= e;
}

/** Distance from a drawing point to the item, in drawing units. Text counts as its box. */
export function entryDistance(entry: PickEntry, x: number, y: number): number {
  if (entry.text != null) return boxDist(entry.box, x, y);
  let best = Infinity;
  for (let i = 0; i + 3 < entry.segs.length; i += 4) {
    best = Math.min(best, segDist(x, y, entry.segs[i]!, entry.segs[i + 1]!, entry.segs[i + 2]!, entry.segs[i + 3]!));
  }
  if (entry.ring) {
    const { x: cx, y: cy, r, start, end } = entry.ring;
    const d = Math.hypot(x - cx, y - cy);
    if (start === undefined || end === undefined || angleIn((Math.atan2(y - cy, x - cx) * 180) / Math.PI, start, end)) {
      best = Math.min(best, Math.abs(d - r));
    } else {
      for (const a of [start, end]) {
        const rad = (a * Math.PI) / 180;
        best = Math.min(best, Math.hypot(x - (cx + r * Math.cos(rad)), y - (cy + r * Math.sin(rad))));
      }
    }
  }
  if (entry.point) best = Math.min(best, Math.hypot(x - entry.point.x, y - entry.point.y));
  return best;
}

export type PickWant = "text" | "any";

/** The nearest item within `tol` drawing units. Hidden layers are skipped. Smaller items win a tie. */
export function pickEntry(
  index: readonly PickEntry[],
  x: number,
  y: number,
  tol: number,
  want: PickWant,
  hiddenLayers?: ReadonlySet<string>,
): PickEntry | null {
  let best: PickEntry | null = null;
  let bestD = Infinity;
  let bestArea = Infinity;
  for (const entry of index) {
    if (want === "text" && entry.text == null) continue;
    if (hiddenLayers?.has(entry.layer)) continue;
    const d = entryDistance(entry, x, y);
    if (d > tol) continue;
    const area = (entry.box.maxX - entry.box.minX) * (entry.box.maxY - entry.box.minY);
    if (d < bestD - 1e-9 || (Math.abs(d - bestD) <= 1e-9 && area < bestArea)) {
      best = entry;
      bestD = d;
      bestArea = area;
    }
  }
  return best;
}

export function growBox(box: Box, by: number): Box {
  return { minX: box.minX - by, minY: box.minY - by, maxX: box.maxX + by, maxY: box.maxY + by };
}

export function rectPoints(a: Pt, b: Pt): Pt[] {
  return [
    { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y) },
    { x: Math.max(a.x, b.x), y: Math.min(a.y, b.y) },
    { x: Math.max(a.x, b.x), y: Math.max(a.y, b.y) },
    { x: Math.min(a.x, b.x), y: Math.max(a.y, b.y) },
  ];
}

// ---- painting ----

export type ViewProjector = {
  toScreen: (x: number, y: number) => Pt;
  toWorld: (px: number, py: number) => Pt;
};

/** The part of the 2D canvas the painter needs, so a test can record the calls. */
export type MarkCanvas = {
  fillStyle: string | CanvasGradient | CanvasPattern;
  strokeStyle: string | CanvasGradient | CanvasPattern;
  lineWidth: number;
  font: string;
  textBaseline: CanvasTextBaseline;
  textAlign: CanvasTextAlign;
  save: () => void;
  restore: () => void;
  setLineDash: (segments: number[]) => void;
  beginPath: () => void;
  moveTo: (x: number, y: number) => void;
  lineTo: (x: number, y: number) => void;
  quadraticCurveTo: (cx: number, cy: number, x: number, y: number) => void;
  closePath: () => void;
  stroke: () => void;
  fill: () => void;
  fillRect: (x: number, y: number, w: number, h: number) => void;
  strokeRect: (x: number, y: number, w: number, h: number) => void;
  fillText: (text: string, x: number, y: number) => void;
  measureText: (text: string) => { width: number };
};

const INK = "#111111";
const HALO = "#ffffff";
const FONT = "600 11px system-ui, sans-serif";

function screenBox(box: Box, project: ViewProjector["toScreen"], pad: number) {
  const a = project(box.minX, box.minY);
  const b = project(box.maxX, box.maxY);
  return { x1: Math.min(a.x, b.x) - pad, y1: Math.min(a.y, b.y) - pad, x2: Math.max(a.x, b.x) + pad, y2: Math.max(a.y, b.y) + pad };
}

function labelBox(ctx: MarkCanvas, text: string, x: number, y: number) {
  ctx.save();
  ctx.setLineDash([]);
  ctx.font = FONT;
  ctx.textBaseline = "middle";
  ctx.textAlign = "left";
  const w = ctx.measureText(text).width + 8;
  const h = 16;
  const top = y - h;
  ctx.fillStyle = HALO;
  ctx.fillRect(x, top, w, h);
  ctx.lineWidth = 1;
  ctx.strokeStyle = INK;
  ctx.strokeRect(x, top, w, h);
  ctx.fillStyle = INK;
  ctx.fillText(text, x + 4, top + h / 2 + 0.5);
  ctx.restore();
}

function badge(ctx: MarkCanvas, kind: MarkKind, x: number, y: number) {
  const s = 14;
  ctx.save();
  ctx.setLineDash([]);
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = INK;
  ctx.fillStyle = HALO;
  ctx.fillRect(x, y, s, s);
  ctx.strokeRect(x, y, s, s);
  ctx.fillStyle = INK;
  ctx.font = "700 10px system-ui, sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(MARK_STYLE[kind].badge, x + s / 2, y + s / 2 + 0.5);
  ctx.restore();
}

/** Scalloped outline: each edge is a run of small outward arcs. Returns the path in screen points. */
export function cloudScallops(points: readonly Pt[], arc = 14): { from: Pt; ctrl: Pt; to: Pt }[] {
  if (points.length < 3) return [];
  let area = 0;
  for (let i = 0; i < points.length; i += 1) {
    const a = points[i]!, b = points[(i + 1) % points.length]!;
    area += a.x * b.y - b.x * a.y;
  }
  // In screen space y points down, so a positive sum is clockwise and the outward normal flips.
  const sign = area >= 0 ? 1 : -1;
  const out: { from: Pt; ctrl: Pt; to: Pt }[] = [];
  for (let i = 0; i < points.length; i += 1) {
    const a = points[i]!, b = points[(i + 1) % points.length]!;
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    if (len < 1e-6) continue;
    const n = Math.max(1, Math.round(len / arc));
    const nx = (sign * (b.y - a.y)) / len, ny = (sign * -(b.x - a.x)) / len;
    const bulge = Math.min(arc, len / n) * 0.55;
    for (let k = 0; k < n; k += 1) {
      const t0 = k / n, t1 = (k + 1) / n;
      const from = { x: a.x + (b.x - a.x) * t0, y: a.y + (b.y - a.y) * t0 };
      const to = { x: a.x + (b.x - a.x) * t1, y: a.y + (b.y - a.y) * t1 };
      out.push({ from, to, ctrl: { x: (from.x + to.x) / 2 + nx * bulge * 2, y: (from.y + to.y) / 2 + ny * bulge * 2 } });
    }
  }
  return out;
}

function strokeWithHalo(ctx: MarkCanvas, width: number, dash: number[], draw: () => void) {
  ctx.setLineDash([]);
  ctx.strokeStyle = HALO;
  ctx.lineWidth = width + 3;
  draw();
  ctx.setLineDash(dash);
  ctx.strokeStyle = INK;
  ctx.lineWidth = width;
  draw();
}

export type PaintOptions = { selectedId?: string | null; hoverBox?: Box | null; pendingRect?: { a: Pt; b: Pt } | null };

/** Paint every mark. Each kind has its own outline, dash, badge, and label. */
export function paintMarks(ctx: MarkCanvas, marks: readonly MarkView[], view: ViewProjector, opts: PaintOptions = {}): void {
  const project = view.toScreen;
  if (opts.hoverBox) {
    const r = screenBox(opts.hoverBox, project, 3);
    ctx.save();
    strokeWithHalo(ctx, 1.5, [1, 3], () => ctx.strokeRect(r.x1, r.y1, r.x2 - r.x1, r.y2 - r.y1));
    ctx.restore();
  }
  for (const mark of marks) {
    const selected = mark.id === opts.selectedId;
    const style = MARK_STYLE[mark.kind];
    const width = style.width + (selected ? 1.5 : 0);
    ctx.save();
    let tag = { x: 0, y: 0 };
    if ((mark.kind === "change_text" || mark.kind === "delete") && mark.geometry.box) {
      const r = screenBox(mark.geometry.box, project, 3);
      const w = Math.max(r.x2 - r.x1, 8), h = Math.max(r.y2 - r.y1, 8);
      if (mark.kind === "change_text") {
        strokeWithHalo(ctx, width, [], () => {
          ctx.beginPath();
          ctx.moveTo(r.x1, r.y2);
          ctx.lineTo(r.x1 + w, r.y2);
          ctx.moveTo(r.x1 + 5, r.y1);
          ctx.lineTo(r.x1, r.y1);
          ctx.lineTo(r.x1, r.y1 + h);
          ctx.lineTo(r.x1 + 5, r.y1 + h);
          ctx.moveTo(r.x1 + w - 5, r.y1);
          ctx.lineTo(r.x1 + w, r.y1);
          ctx.lineTo(r.x1 + w, r.y1 + h);
          ctx.lineTo(r.x1 + w - 5, r.y1 + h);
          ctx.stroke();
        });
      } else {
        strokeWithHalo(ctx, width, style.dash, () => ctx.strokeRect(r.x1, r.y1, w, h));
        strokeWithHalo(ctx, 1.5, [], () => {
          ctx.beginPath();
          ctx.moveTo(r.x1, r.y1);
          ctx.lineTo(r.x1 + w, r.y1 + h);
          ctx.moveTo(r.x1 + w, r.y1);
          ctx.lineTo(r.x1, r.y1 + h);
          ctx.stroke();
        });
      }
      tag = { x: r.x1, y: r.y1 };
    } else if (mark.kind === "cloud" && mark.geometry.points) {
      const pts = mark.geometry.points.map((p) => project(p.x, p.y));
      const scallops = cloudScallops(pts);
      strokeWithHalo(ctx, width, [], () => {
        ctx.beginPath();
        scallops.forEach((s, i) => {
          if (i === 0) ctx.moveTo(s.from.x, s.from.y);
          ctx.quadraticCurveTo(s.ctrl.x, s.ctrl.y, s.to.x, s.to.y);
        });
        ctx.closePath();
        ctx.stroke();
      });
      tag = { x: Math.min(...pts.map((p) => p.x)), y: Math.min(...pts.map((p) => p.y)) };
    } else if (mark.kind === "note" && mark.geometry.at) {
      const at = project(mark.geometry.at.x, mark.geometry.at.y);
      const text = clip(mark.payload.text ?? "", 40);
      ctx.font = FONT;
      const w = Math.max(60, ctx.measureText(text).width + 12);
      const bx = at.x + 12, by = at.y - 34, h = 24;
      if (mark.geometry.to) {
        const to = project(mark.geometry.to.x, mark.geometry.to.y);
        strokeWithHalo(ctx, 1.5, style.dash, () => {
          ctx.beginPath();
          ctx.moveTo(bx, by + h);
          ctx.lineTo(to.x, to.y);
          ctx.stroke();
        });
        strokeWithHalo(ctx, 1.5, [], () => {
          ctx.beginPath();
          ctx.moveTo(to.x - 4, to.y);
          ctx.lineTo(to.x + 4, to.y);
          ctx.moveTo(to.x, to.y - 4);
          ctx.lineTo(to.x, to.y + 4);
          ctx.stroke();
        });
      }
      ctx.setLineDash([]);
      ctx.fillStyle = HALO;
      ctx.strokeStyle = INK;
      ctx.lineWidth = width;
      ctx.beginPath();
      ctx.moveTo(bx, by);
      ctx.lineTo(bx + w, by);
      ctx.lineTo(bx + w, by + h);
      ctx.lineTo(bx + 14, by + h);
      ctx.lineTo(at.x, at.y);
      ctx.lineTo(bx + 4, by + h);
      ctx.lineTo(bx, by + h);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = INK;
      ctx.font = FONT;
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.fillText(text, bx + 6, by + h / 2 + 0.5);
      tag = { x: bx, y: by - 16 };
    } else {
      ctx.restore();
      continue;
    }
    if (selected) {
      // Selected: corner handles. A thicker line alone would be easy to miss.
      for (const [hx, hy] of [[tag.x, tag.y + 16], [tag.x + 40, tag.y + 16]] as const) {
        ctx.fillStyle = INK;
        ctx.fillRect(hx - 2, hy - 2, 4, 4);
      }
    }
    badge(ctx, mark.kind, tag.x, tag.y - 16);
    labelBox(ctx, `${selected ? "> " : ""}${markLabel(mark)}`, tag.x + 16, tag.y);
    ctx.restore();
  }
  if (opts.pendingRect) {
    const a = project(opts.pendingRect.a.x, opts.pendingRect.a.y);
    const b = project(opts.pendingRect.b.x, opts.pendingRect.b.y);
    ctx.save();
    strokeWithHalo(ctx, 2, [4, 4], () => ctx.strokeRect(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.abs(b.x - a.x), Math.abs(b.y - a.y)));
    ctx.restore();
  }
}

/** The mark under a screen point, for select and right-click. Newest on top. */
export function markAtScreen(marks: readonly MarkView[], view: ViewProjector, px: number, py: number, slop = 8): MarkView | null {
  for (let i = marks.length - 1; i >= 0; i -= 1) {
    const mark = marks[i]!;
    let box: { x1: number; y1: number; x2: number; y2: number } | null = null;
    if (mark.geometry.box) box = screenBox(mark.geometry.box, view.toScreen, slop);
    else if (mark.geometry.points?.length) {
      const pts = mark.geometry.points.map((p) => view.toScreen(p.x, p.y));
      box = {
        x1: Math.min(...pts.map((p) => p.x)) - slop,
        y1: Math.min(...pts.map((p) => p.y)) - slop,
        x2: Math.max(...pts.map((p) => p.x)) + slop,
        y2: Math.max(...pts.map((p) => p.y)) + slop,
      };
    } else if (mark.geometry.at) {
      const at = view.toScreen(mark.geometry.at.x, mark.geometry.at.y);
      box = { x1: at.x - slop, y1: at.y - 40, x2: at.x + 180, y2: at.y + slop };
    }
    if (box && px >= box.x1 && px <= box.x2 && py >= box.y1 && py <= box.y2) return mark;
  }
  return null;
}
