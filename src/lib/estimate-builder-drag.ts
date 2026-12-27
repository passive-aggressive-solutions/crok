/**
 * Canvas drag preview. Pointer moves paint a transform on the next frame.
 * They do not copy node objects, so shells, muscles, and other blocks stay
 * as they were until the drop commits.
 */

export const DRAG_THRESHOLD_PX = 4;

export type DragClock = {
  queued: boolean;
  paint: (() => void) | null;
};

export type DragFrame = {
  id: string;
  kind: "area" | "system" | "zone" | "shell";
  refId: number;
  x: number;
  y: number;
  w: number;
  h: number;
};

export type DragEdge = { id: string; source: string; target: string };

export type DragPaintPlan = {
  paintNodeIds: string[];
  paintEdgeIds: string[];
  idleNodeIds: string[];
};

export function nodeKind(id: string): "shell" | "system" | "zone" | "area" | "muscle" | "item" {
  if (id.startsWith("shell-")) return "shell";
  if (id.startsWith("system-")) return "system";
  if (id.startsWith("zone-")) return "zone";
  if (id.startsWith("area-")) return "area";
  if (id.startsWith("muscle-")) return "muscle";
  return "item";
}

export function refOf(id: string): number {
  const dash = id.indexOf("-");
  return Number(dash < 0 ? id : id.slice(dash + 1));
}

/** Flow-space transform. Layout (top, left, width, scroll) stays put. */
export function dragTransform(x: number, y: number): string {
  return `translate3d(${x}px, ${y}px, 0)`;
}

export function dragPastThreshold(dx: number, dy: number): boolean {
  return dx * dx + dy * dy >= DRAG_THRESHOLD_PX * DRAG_THRESHOLD_PX;
}

export type PointerGesture = "click" | "drag";

/** A press inside the drag threshold opens a shell. Past it, the canvas drags. */
export function pointerGesture(dx: number, dy: number): PointerGesture {
  return dragPastThreshold(dx, dy) ? "drag" : "click";
}

/** Coalesce pointer moves onto one animation frame. The latest paint wins. */
export function queueDragPaint(clock: DragClock, paint: () => void, schedule: (run: () => void) => void): void {
  clock.paint = paint;
  if (clock.queued) return;
  clock.queued = true;
  schedule(() => {
    clock.queued = false;
    const run = clock.paint;
    clock.paint = null;
    run?.();
  });
}

/** Blocks that should slide with a shell or system. The dragged id is not included. */
export function followerIds(input: {
  dragId: string;
  frames: readonly DragFrame[];
  items: readonly { id: number; shellId?: number | null }[];
  muscles: readonly { id: number; shellId: number }[];
}): string[] {
  const kind = nodeKind(input.dragId);
  const ref = refOf(input.dragId);
  const shellIds = new Set<number>();
  if (kind === "shell") shellIds.add(ref);
  if (kind === "system") {
    for (const zone of input.frames) {
      if (zone.kind !== "zone" || systemParent(input.frames, zone) !== ref) continue;
      for (const shell of input.frames) {
        if (shell.kind !== "shell" || zoneParent(input.frames, shell) !== zone.refId) continue;
        shellIds.add(shell.refId);
      }
    }
  }
  const ids: string[] = [];
  if (kind === "system") {
    for (const frame of input.frames) {
      if (frame.kind === "zone" && systemParent(input.frames, frame) === ref) ids.push(frame.id);
      if (frame.kind === "shell" && shellIds.has(frame.refId)) ids.push(frame.id);
    }
  }
  for (const item of input.items) {
    if (item.shellId != null && shellIds.has(item.shellId)) ids.push(String(item.id));
  }
  for (const muscle of input.muscles) {
    if (shellIds.has(muscle.shellId)) ids.push(`muscle-${muscle.id}`);
  }
  return ids;
}

/** Nodes and lines a drag may paint. Everything else stays idle. */
export function paintPlan(input: {
  nodeIds: readonly string[];
  edges: readonly DragEdge[];
  dragId: string;
  followerIds: readonly string[];
}): DragPaintPlan {
  const moving = new Set<string>([input.dragId, ...input.followerIds]);
  return {
    paintNodeIds: input.nodeIds.filter((id) => moving.has(id)),
    paintEdgeIds: input.edges.filter((edge) => moving.has(edge.source) || moving.has(edge.target)).map((edge) => edge.id),
    idleNodeIds: input.nodeIds.filter((id) => !moving.has(id)),
  };
}

/**
 * One commit after drop. Nodes that did not move keep the same object,
 * so a later render can skip them.
 */
export function commitDragPositions<T extends { id: string; x: number; y: number }>(
  nodes: readonly T[],
  movingIds: readonly string[],
  dx: number,
  dy: number,
): readonly T[] {
  if (dx === 0 && dy === 0) return nodes;
  const moving = new Set(movingIds);
  let changed = false;
  const next = nodes.map((node) => {
    if (!moving.has(node.id)) return node;
    changed = true;
    return { ...node, x: node.x + dx, y: node.y + dy };
  });
  return changed ? next : nodes;
}

function zoneParent(frames: readonly DragFrame[], shell: DragFrame): number | null {
  const match = frames.find((row) => row.kind === "zone" && contains(row, shell));
  return match?.refId ?? null;
}

function systemParent(frames: readonly DragFrame[], zone: DragFrame): number | null {
  const match = frames.find((row) => row.kind === "system" && contains(row, zone));
  return match?.refId ?? null;
}

function contains(outer: DragFrame, inner: DragFrame): boolean {
  return inner.x >= outer.x - 2 && inner.y >= outer.y - 2 && inner.x <= outer.x + outer.w && inner.y <= outer.y + outer.h;
}
