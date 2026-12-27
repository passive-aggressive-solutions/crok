/**
 * Canvas level pins and side-panel docks. Choices stay in localStorage
 * for this user. Nothing here is written to the estimate.
 *
 * A shell sits on top of its zone, system, and area. Those containers are
 * full rectangles, so a grab on the shell was hitting the container and the
 * container drag carried the parents. A grab counts only on a shell tile or
 * a container header. The drag plan then moves that frame and its unpinned
 * descendants, never an ancestor.
 */

export type FrameKind = "area" | "system" | "zone" | "shell";

export type PinRect = { x: number; y: number; w: number; h: number };

export type PinState = {
  ids: string[];
  rects: Record<string, PinRect>;
};

export type PinFrame = PinRect & {
  id: string;
  kind: FrameKind;
  refId: number;
};

export type NestFrame = {
  id: string;
  kind: FrameKind;
  refId: number;
  parentId: string | null;
};

export type StillRef = { kind: FrameKind; id: number };

export type DragPlan = {
  dragId: string;
  kind: FrameKind;
  refId: number;
  /** Grabbed id plus unpinned descendants. Ancestors are never listed. */
  moveIds: string[];
  /** Descendants that stay where they are. Their positions must not be written. */
  still: StillRef[];
};

export type DragHit = { id: string; kind: FrameKind; handle: boolean };

export type DockSide = "library" | "inspector";
export type DockMode = "pinned" | "auto";
export type DockState = { library: DockMode; inspector: DockMode };

export const DOCK_HIDE_MS = 280;
export const DOCK_PEEK_MS = 1800;

const FRAME_KINDS: readonly FrameKind[] = ["area", "system", "zone", "shell"];
const PARENT_KIND: Record<FrameKind, FrameKind | null> = {
  shell: "zone",
  zone: "system",
  system: "area",
  area: null,
};

const ID_RE = /^(area|system|zone|shell)-([1-9]\d*)$/;

export function emptyPins(): PinState {
  return { ids: [], rects: {} };
}

export function pinStorageKey(userId: string, estimateRef: string): string | null {
  const user = userId.trim();
  const ref = estimateRef.trim();
  if (!user || !ref) return null;
  return `crok.builder.level-pins:${user}:${ref}`;
}

export function isFrameKind(value: string): value is FrameKind {
  return (FRAME_KINDS as readonly string[]).includes(value);
}

export function isPinned(state: PinState, id: string): boolean {
  return state.ids.includes(id);
}

function finiteRect(value: unknown): PinRect | null {
  if (!value || typeof value !== "object") return null;
  const row = value as Record<string, unknown>;
  const x = Number(row.x);
  const y = Number(row.y);
  const w = Number(row.w);
  const h = Number(row.h);
  if (![x, y, w, h].every((n) => Number.isFinite(n))) return null;
  if (w <= 0 || h <= 0) return null;
  return { x, y, w, h };
}

function cleanId(value: unknown): string | null {
  if (typeof value !== "string" || !ID_RE.test(value)) return null;
  return value;
}

/** Missing or junk storage means every level is free to move. */
export function parsePins(raw: string | null | undefined): PinState {
  if (!raw) return emptyPins();
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") return emptyPins();
    const row = parsed as Record<string, unknown>;
    const ids = Array.isArray(row.ids) ? row.ids : [];
    const rectsIn = row.rects && typeof row.rects === "object" ? (row.rects as Record<string, unknown>) : {};
    const next: PinState = emptyPins();
    const seen = new Set<string>();
    for (const id of ids) {
      const clean = cleanId(id);
      if (!clean || seen.has(clean)) continue;
      seen.add(clean);
      next.ids.push(clean);
      const rect = finiteRect(rectsIn[clean]);
      if (rect) next.rects[clean] = rect;
    }
    return next;
  } catch {
    return emptyPins();
  }
}

export function readPins(store: Pick<Storage, "getItem">, userId: string, estimateRef: string): PinState {
  const key = pinStorageKey(userId, estimateRef);
  if (!key) return emptyPins();
  try {
    return parsePins(store.getItem(key));
  } catch {
    return emptyPins();
  }
}

export function writePins(store: Pick<Storage, "setItem" | "removeItem">, userId: string, estimateRef: string, state: PinState): void {
  const key = pinStorageKey(userId, estimateRef);
  if (!key) return;
  const next = parsePins(JSON.stringify({ v: 1, ids: state.ids, rects: state.rects }));
  try {
    if (next.ids.length === 0) store.removeItem(key);
    else store.setItem(key, JSON.stringify({ v: 1, ids: next.ids, rects: next.rects }));
  } catch {
    /* a full browser store should not block the canvas */
  }
}

export function togglePin(state: PinState, id: string, rect: PinRect): PinState {
  if (!cleanId(id)) return state;
  if (state.ids.includes(id)) {
    const rects = { ...state.rects };
    delete rects[id];
    return { ids: state.ids.filter((row) => row !== id), rects };
  }
  const locked = finiteRect(rect);
  if (!locked) return state;
  return { ids: [...state.ids, id], rects: { ...state.rects, [id]: locked } };
}

export function levelIds(frames: readonly { id: string; kind: FrameKind }[], kind: FrameKind): string[] {
  return frames.filter((frame) => frame.kind === kind).map((frame) => frame.id);
}

export function levelIsPinned(state: PinState, ids: readonly string[]): boolean {
  return ids.length > 0 && ids.every((id) => state.ids.includes(id));
}

/** Pin or unpin every frame of one level that is on the canvas right now. */
export function setLevelPinned(state: PinState, frames: readonly PinFrame[], kind: FrameKind, pinned: boolean): PinState {
  const rows = frames.filter((frame) => frame.kind === kind);
  const drop = new Set(rows.map((frame) => frame.id));
  const ids = state.ids.filter((id) => !drop.has(id));
  const rects = { ...state.rects };
  for (const id of drop) delete rects[id];
  if (!pinned) return { ids, rects };
  for (const frame of rows) {
    const rect = finiteRect(frame);
    if (!rect || !cleanId(frame.id)) continue;
    ids.push(frame.id);
    rects[frame.id] = rect;
  }
  return { ids, rects };
}

/** Pinned frames keep the box they had when they were pinned. */
export function applyLockedRects<T extends { id: string; x: number; y: number; w: number; h: number }>(
  frames: readonly T[],
  state: PinState,
): readonly T[] {
  if (state.ids.length === 0) return frames;
  const pinned = new Set(state.ids);
  let changed = false;
  const next = frames.map((frame) => {
    if (!pinned.has(frame.id)) return frame;
    const rect = state.rects[frame.id];
    if (!rect) return frame;
    if (frame.x === rect.x && frame.y === rect.y && frame.w === rect.w && frame.h === rect.h) return frame;
    changed = true;
    return { ...frame, x: rect.x, y: rect.y, w: rect.w, h: rect.h };
  });
  return changed ? next : frames;
}

function contains(outer: PinRect, inner: { x: number; y: number }): boolean {
  return inner.x >= outer.x - 2 && inner.y >= outer.y - 2 && inner.x <= outer.x + outer.w && inner.y <= outer.y + outer.h;
}

export function parentIdFor(frame: PinFrame, frames: readonly PinFrame[]): string | null {
  const want = PARENT_KIND[frame.kind];
  if (!want) return null;
  let best: { id: string; area: number } | null = null;
  for (const other of frames) {
    if (other.kind !== want || other.id === frame.id) continue;
    if (!contains(other, frame)) continue;
    const area = other.w * other.h;
    if (!best || area < best.area) best = { id: other.id, area };
  }
  return best?.id ?? null;
}

export function nestFrames(frames: readonly PinFrame[]): NestFrame[] {
  return frames.map((frame) => ({
    id: frame.id,
    kind: frame.kind,
    refId: frame.refId,
    parentId: parentIdFor(frame, frames),
  }));
}

/**
 * Top-most hit wins. A container counts only when the pointer is on its
 * header. A shell tile counts across the whole tile. Ancestors under the
 * pointer are ignored once a shell or a header has been chosen.
 */
export function grabbedFrameId(hitsTopFirst: readonly DragHit[]): string | null {
  for (const hit of hitsTopFirst) {
    if (hit.kind === "shell" || hit.handle) return hit.id;
  }
  return null;
}

export function dragPlan(input: { dragId: string; frames: readonly NestFrame[]; pinned: readonly string[] }): DragPlan | null {
  const node = input.frames.find((frame) => frame.id === input.dragId);
  if (!node) return null;
  if (input.pinned.includes(node.id)) return null;
  const children = new Map<string, NestFrame[]>();
  for (const frame of input.frames) {
    if (!frame.parentId) continue;
    const list = children.get(frame.parentId);
    if (list) list.push(frame);
    else children.set(frame.parentId, [frame]);
  }
  const pinned = new Set(input.pinned);
  const moveIds = [node.id];
  const still: StillRef[] = [];
  const seen = new Set<string>([node.id]);
  const holdTree = (id: string) => {
    const frame = input.frames.find((row) => row.id === id);
    if (!frame || seen.has(id)) return;
    seen.add(id);
    still.push({ kind: frame.kind, id: frame.refId });
    for (const child of children.get(id) ?? []) holdTree(child.id);
  };
  const walk = (id: string) => {
    for (const child of children.get(id) ?? []) {
      if (seen.has(child.id)) continue;
      if (pinned.has(child.id)) {
        holdTree(child.id);
        continue;
      }
      seen.add(child.id);
      moveIds.push(child.id);
      walk(child.id);
    }
  };
  walk(node.id);
  return { dragId: node.id, kind: node.kind, refId: node.refId, moveIds, still };
}

/**
 * Rows a commit must not update. A shell drop repacks every shell, so a
 * pinned shell outside the drag is listed too. Container drags only risk
 * their own descendants, which `dragPlan` already held back.
 */
export function stillForCommit(plan: DragPlan, frames: readonly NestFrame[], pinned: readonly string[]): StillRef[] {
  if (plan.kind !== "shell") return plan.still;
  const pinnedIds = new Set(pinned);
  const still: StillRef[] = [];
  for (const frame of frames) {
    if (frame.kind !== "shell" || frame.id === plan.dragId || !pinnedIds.has(frame.id)) continue;
    still.push({ kind: "shell", id: frame.refId });
  }
  return still;
}

export function emptyDocks(): DockState {
  return { library: "pinned", inspector: "pinned" };
}

export function dockStorageKey(userId: string): string | null {
  const user = userId.trim();
  if (!user) return null;
  return `crok.builder.docks:${user}`;
}

function dockMode(value: unknown): DockMode | null {
  return value === "pinned" || value === "auto" ? value : null;
}

export function parseDocks(raw: string | null | undefined): DockState {
  const base = emptyDocks();
  if (!raw) return base;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") return base;
    const row = parsed as Record<string, unknown>;
    return {
      library: dockMode(row.library) ?? base.library,
      inspector: dockMode(row.inspector) ?? base.inspector,
    };
  } catch {
    return base;
  }
}

export function readDocks(store: Pick<Storage, "getItem">, userId: string): DockState {
  const key = dockStorageKey(userId);
  if (!key) return emptyDocks();
  try {
    return parseDocks(store.getItem(key));
  } catch {
    return emptyDocks();
  }
}

export function writeDocks(store: Pick<Storage, "setItem" | "removeItem">, userId: string, state: DockState): void {
  const key = dockStorageKey(userId);
  if (!key) return;
  const next = parseDocks(JSON.stringify(state));
  try {
    if (next.library === "pinned" && next.inspector === "pinned") store.removeItem(key);
    else store.setItem(key, JSON.stringify({ v: 1, library: next.library, inspector: next.inspector }));
  } catch {
    /* ignore a full store */
  }
}

export function setDockMode(state: DockState, side: DockSide, mode: DockMode): DockState {
  if (state[side] === mode) return state;
  return { ...state, [side]: mode };
}
