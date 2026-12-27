/**
 * Frame geometry for the estimate builder. Parents contain their children.
 * Siblings of one parent do not overlap. A saved width and height is a
 * minimum the user asked for; the frame still grows to cover its contents.
 * Null size means auto-fit.
 */

export const FRAME_GAP = 8;

export const EMPTY_FRAME = {
  area: { w: 280, h: 180 },
  system: { w: 240, h: 140 },
  zone: { w: 220, h: 120 },
} as const;

export type LayoutKind = "area" | "system" | "zone" | "shell";

export type LayoutNode = {
  id: string;
  kind: LayoutKind;
  refId: number;
  name: string;
  parentId: string | null;
  x: number;
  y: number;
  w: number;
  h: number;
  explicitW: number | null;
  explicitH: number | null;
};

export type ResizeEdge = "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw";

const EDGES: readonly ResizeEdge[] = ["n", "s", "e", "w", "ne", "nw", "se", "sw"];

function roundBox(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.max(-20000, Math.min(20000, Math.round(n)));
}

function childMap(nodes: readonly LayoutNode[]): Map<string, LayoutNode[]> {
  const map = new Map<string, LayoutNode[]>();
  for (const node of nodes) {
    if (!node.parentId) continue;
    const list = map.get(node.parentId);
    if (list) list.push(node);
    else map.set(node.parentId, [node]);
  }
  return map;
}

function shiftSubtree(id: string, dx: number, dy: number, nodes: readonly LayoutNode[], kids: ReadonlyMap<string, LayoutNode[]>): void {
  if (dx === 0 && dy === 0) return;
  const node = nodes.find((row) => row.id === id);
  if (!node) return;
  node.x = roundBox(node.x + dx);
  node.y = roundBox(node.y + dy);
  for (const child of kids.get(id) ?? []) shiftSubtree(child.id, dx, dy, nodes, kids);
}

function overlaps(a: LayoutNode, b: LayoutNode, gap: number): boolean {
  return a.x < b.x + b.w + gap && a.x + a.w + gap > b.x && a.y < b.y + b.h + gap && a.y + a.h + gap > b.y;
}

function fitNode(
  node: LayoutNode,
  kids: readonly LayoutNode[],
  pinned: ReadonlySet<string>,
  pad: number,
  head: number,
  nodes: readonly LayoutNode[],
  childIndex: ReadonlyMap<string, LayoutNode[]>,
): boolean {
  if (node.kind === "shell") return false;
  const min = EMPTY_FRAME[node.kind];
  const before = `${node.x},${node.y},${node.w},${node.h}`;
  if (pinned.has(node.id)) {
    let w = Math.max(min.w, node.w);
    let h = Math.max(min.h, node.h);
    if (node.explicitW != null) w = Math.max(w, node.explicitW);
    if (node.explicitH != null) h = Math.max(h, node.explicitH);
    for (const kid of kids) {
      if (kid.x < node.x + pad && !pinned.has(kid.id)) {
        shiftSubtree(kid.id, node.x + pad - kid.x, 0, nodes, childIndex);
      }
      if (kid.y < node.y + head + pad && !pinned.has(kid.id)) {
        shiftSubtree(kid.id, 0, node.y + head + pad - kid.y, nodes, childIndex);
      }
      w = Math.max(w, kid.x + kid.w + pad - node.x);
      h = Math.max(h, kid.y + kid.h + pad - node.y);
    }
    node.w = roundBox(w);
    node.h = roundBox(h);
    return before !== `${node.x},${node.y},${node.w},${node.h}`;
  }
  let x = node.x;
  let y = node.y;
  if (kids.length) {
    x = Math.min(x, ...kids.map((kid) => kid.x - pad));
    y = Math.min(y, ...kids.map((kid) => kid.y - head - pad));
  }
  let maxX = x + (node.explicitW ?? min.w);
  let maxY = y + (node.explicitH ?? min.h);
  for (const kid of kids) {
    maxX = Math.max(maxX, kid.x + kid.w + pad);
    maxY = Math.max(maxY, kid.y + kid.h + pad);
  }
  if (node.explicitW != null) maxX = Math.max(maxX, x + node.explicitW);
  if (node.explicitH != null) maxY = Math.max(maxY, y + node.explicitH);
  node.x = roundBox(x);
  node.y = roundBox(y);
  node.w = roundBox(Math.max(min.w, maxX - x));
  node.h = roundBox(Math.max(min.h, maxY - y));
  return before !== `${node.x},${node.y},${node.w},${node.h}`;
}

function separateGroup(
  group: readonly LayoutNode[],
  gap: number,
  pinned: ReadonlySet<string>,
  anchorId: string | null,
  nodes: readonly LayoutNode[],
  kids: ReadonlyMap<string, LayoutNode[]>,
): boolean {
  if (group.length < 2) return false;
  let moved = false;
  const ordered = [...group].sort((a, b) => a.y - b.y || a.x - b.x || a.id.localeCompare(b.id));
  const placed: LayoutNode[] = [];
  for (const node of ordered) {
    const fixed = pinned.has(node.id) || node.id === anchorId;
    if (!fixed) {
      let guard = 0;
      while (guard < 40) {
        const hit = placed.find((other) => overlaps(node, other, gap));
        if (!hit) break;
        const nextX = roundBox(hit.x + hit.w + gap);
        if (nextX > node.x) shiftSubtree(node.id, nextX - node.x, 0, nodes, kids);
        else shiftSubtree(node.id, 0, roundBox(hit.y + hit.h + gap - node.y), nodes, kids);
        moved = true;
        guard += 1;
      }
    }
    placed.push(node);
  }
  return moved;
}

/**
 * One settled picture. A second call with the result does not move frames.
 * Pinned frames keep their origin. The anchor (a frame the person is sizing)
 * is not pushed aside.
 */
export function settleLayout(
  input: readonly LayoutNode[],
  options?: { pad?: number; head?: number; gap?: number; pinned?: readonly string[]; anchorId?: string | null },
): LayoutNode[] {
  const pad = options?.pad ?? 16;
  const head = options?.head ?? 26;
  const gap = options?.gap ?? FRAME_GAP;
  const pinned = new Set(options?.pinned ?? []);
  const anchorId = options?.anchorId ?? null;
  const nodes = input.map((node) => ({ ...node }));
  const kids = childMap(nodes);
  const levels: LayoutKind[] = ["zone", "system", "area"];
  for (let pass = 0; pass < 6; pass += 1) {
    let moved = false;
    for (const kind of levels) {
      for (const node of nodes) {
        if (node.kind !== kind) continue;
        if (fitNode(node, kids.get(node.id) ?? [], pinned, pad, head, nodes, kids)) moved = true;
      }
    }
    const groups = new Map<string, LayoutNode[]>();
    for (const node of nodes) {
      if (node.kind === "shell") continue;
      const key = `${node.parentId ?? "canvas"}:${node.kind}`;
      const list = groups.get(key);
      if (list) list.push(node);
      else groups.set(key, [node]);
    }
    for (const group of groups.values()) {
      if (separateGroup(group, gap, pinned, anchorId, nodes, kids)) moved = true;
    }
    if (!moved) break;
  }
  for (const kind of levels) {
    for (const node of nodes) {
      if (node.kind !== kind) continue;
      fitNode(node, kids.get(node.id) ?? [], pinned, pad, head, nodes, kids);
    }
  }
  return nodes;
}

export function frameContains(outer: { x: number; y: number; w: number; h: number }, inner: { x: number; y: number; w: number; h: number }, slop = 1): boolean {
  return (
    inner.x >= outer.x - slop &&
    inner.y >= outer.y - slop &&
    inner.x + inner.w <= outer.x + outer.w + slop &&
    inner.y + inner.h <= outer.y + outer.h + slop
  );
}

export function framesOverlap(a: { x: number; y: number; w: number; h: number }, b: { x: number; y: number; w: number; h: number }, gap = 0): boolean {
  return a.x < b.x + b.w + gap && a.x + a.w + gap > b.x && a.y < b.y + b.h + gap && a.y + a.h + gap > b.y;
}

/** The box under a drop. Same parent kind, smallest frame, not the frame being moved. */
export function reparentTarget(input: {
  kind: "system" | "zone" | "shell";
  x: number;
  y: number;
  selfId: string;
  frames: readonly { id: string; kind: string; refId: number; x: number; y: number; w: number; h: number }[];
}): number | null {
  const want = input.kind === "shell" ? "zone" : input.kind === "zone" ? "system" : "area";
  let best: { id: number; area: number } | null = null;
  for (const frame of input.frames) {
    if (frame.kind !== want || frame.id === input.selfId) continue;
    if (input.x < frame.x || input.y < frame.y || input.x > frame.x + frame.w || input.y > frame.y + frame.h) continue;
    const area = frame.w * frame.h;
    if (!best || area < best.area) best = { id: frame.refId, area };
  }
  return best?.id ?? null;
}

export function isResizeEdge(value: string): value is ResizeEdge {
  return (EDGES as readonly string[]).includes(value);
}

/**
 * Drag one edge or corner. The opposite edge stays put. The box cannot
 * shrink below minW or minH.
 */
export function resizeFrame(input: {
  edge: ResizeEdge;
  box: { x: number; y: number; w: number; h: number };
  dx: number;
  dy: number;
  minW: number;
  minH: number;
}): { x: number; y: number; w: number; h: number } {
  const minW = Math.max(1, input.minW);
  const minH = Math.max(1, input.minH);
  let { x, y, w, h } = input.box;
  const east = x + w;
  const south = y + h;
  const edge = input.edge;
  if (edge.includes("e")) w = Math.max(minW, w + input.dx);
  if (edge.includes("s")) h = Math.max(minH, h + input.dy);
  if (edge.includes("w")) {
    const nextW = Math.max(minW, w - input.dx);
    x = east - nextW;
    w = nextW;
  }
  if (edge.includes("n")) {
    const nextH = Math.max(minH, h - input.dy);
    y = south - nextH;
    h = nextH;
  }
  return { x: roundBox(x), y: roundBox(y), w: roundBox(w), h: roundBox(h) };
}

/** Grow a box until every child sits inside the padding. Never shrinks. */
export function clampToContents(
  box: { x: number; y: number; w: number; h: number },
  children: readonly { x: number; y: number; w: number; h: number }[],
  pad: number,
  head: number,
  minW: number,
  minH: number,
): { x: number; y: number; w: number; h: number } {
  let x = box.x;
  let y = box.y;
  let w = Math.max(box.w, minW);
  let h = Math.max(box.h, minH);
  for (const child of children) {
    const left = child.x - pad;
    const top = child.y - head - pad;
    const right = child.x + child.w + pad;
    const bottom = child.y + child.h + pad;
    if (left < x) {
      w += x - left;
      x = left;
    }
    if (top < y) {
      h += y - top;
      y = top;
    }
    if (x + w < right) w = right - x;
    if (y + h < bottom) h = bottom - y;
  }
  return { x: roundBox(x), y: roundBox(y), w: roundBox(Math.max(minW, w)), h: roundBox(Math.max(minH, h)) };
}

/** How small a frame may be while it still holds these children. */
export function contentMinimum(
  children: readonly { x: number; y: number; w: number; h: number }[],
  pad: number,
  head: number,
  empty: { w: number; h: number },
): { minW: number; minH: number } {
  if (!children.length) return { minW: empty.w, minH: empty.h };
  const minX = Math.min(...children.map((child) => child.x - pad));
  const minY = Math.min(...children.map((child) => child.y - head - pad));
  const maxX = Math.max(...children.map((child) => child.x + child.w + pad));
  const maxY = Math.max(...children.map((child) => child.y + child.h + pad));
  return {
    minW: roundBox(Math.max(empty.w, maxX - minX)),
    minH: roundBox(Math.max(empty.h, maxY - minY)),
  };
}
