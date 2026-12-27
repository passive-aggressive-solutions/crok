/**
 * Time screen quarter-hour slots: pure helpers for "fill a range", "toggle one slot" and
 * turning slots back into IN/OUT blocks. No UI, no server calls; the sheet runs the ops.
 */
export const SLOT = 15;

export type Block = { inMin: number; outMin: number };
/** A saved IN/OUT entry on one day. `key` is job + category + cost code + pay + routing, so equal keys may merge. */
export type SlotEntry = Block & { id: number; key: string };

export type SegOp =
  | { kind: "delete"; id: number }
  | { kind: "update"; id: number; inMin: number; outMin: number }
  /** `from` is the entry whose job/category/cost code the new block copies; null = the current picks. */
  | { kind: "create"; inMin: number; outMin: number; from: number | null };

/** Every slot start from `a` through `b` inclusive, in either order. */
export function fillRange(a: number, b: number): number[] {
  const lo = Math.min(a, b);
  const hi = Math.max(a, b);
  const out: number[] = [];
  for (let m = lo; m <= hi; m += SLOT) out.push(m);
  return out;
}

/** Slot starts to contiguous IN/OUT blocks, sorted, duplicates ignored. */
export function slotsToBlocks(slots: Iterable<number>): Block[] {
  const sorted = [...new Set(slots)].sort((x, y) => x - y);
  const blocks: Block[] = [];
  for (const s of sorted) {
    const last = blocks[blocks.length - 1];
    if (last && last.outMin === s) last.outMin = s + SLOT;
    else blocks.push({ inMin: s, outMin: s + SLOT });
  }
  return blocks;
}

/** Blocks back to slot starts (for a block that is not on the grid, the slots it touches). */
export function blocksToSlots(blocks: Block[]): number[] {
  const out = new Set<number>();
  for (const b of blocks) {
    for (let s = Math.floor(b.inMin / SLOT) * SLOT; s < b.outMin; s += SLOT) out.add(s);
  }
  return [...out].sort((x, y) => x - y);
}

/** Flip one slot in a set of slot starts. */
export function toggleSlot(slots: number[], slot: number): number[] {
  return slots.includes(slot) ? slots.filter((s) => s !== slot) : [...slots, slot].sort((x, y) => x - y);
}

export function slotTaken(entries: SlotEntry[], slot: number): boolean {
  return entries.some((e) => slot < e.outMin && e.inMin < slot + SLOT);
}

const byOrder = (op: SegOp) => (op.kind === "delete" ? 0 : op.kind === "update" ? 1 : 2);

/**
 * Fill slots `from` through `to` (inclusive) with the entry `key`.
 * Slots already used by other entries are skipped; new blocks join a neighbouring entry with the same key.
 * Deletes run first, then updates, then creates, so the server never sees an overlap.
 */
export function planFill(entries: SlotEntry[], from: number, to: number, key: string): SegOp[] {
  const free = fillRange(from, to).filter((s) => !slotTaken(entries, s));
  const ops: SegOp[] = [];
  const gone = new Set<number>();
  const edited = new Map<number, Block>();
  for (const b of slotsToBlocks(free)) {
    const left = entries.find((e) => e.key === key && e.outMin === b.inMin && !gone.has(e.id));
    const right = entries.find((e) => e.key === key && e.inMin === b.outMin && !gone.has(e.id));
    if (left && right) {
      gone.add(right.id);
      ops.push({ kind: "delete", id: right.id });
      edited.set(left.id, { inMin: left.inMin, outMin: right.outMin });
    } else if (left) {
      edited.set(left.id, { inMin: left.inMin, outMin: b.outMin });
    } else if (right) {
      edited.set(right.id, { inMin: b.inMin, outMin: right.outMin });
    } else {
      ops.push({ kind: "create", inMin: b.inMin, outMin: b.outMin, from: null });
    }
  }
  for (const [id, b] of edited) ops.push({ kind: "update", id, inMin: b.inMin, outMin: b.outMin });
  return ops.sort((x, y) => byOrder(x) - byOrder(y));
}

/** Add just one slot (double-click an empty slot). */
export function planAddSlot(entries: SlotEntry[], slot: number, key: string): SegOp[] {
  return planFill(entries, slot, slot, key);
}

/**
 * Remove just one slot from whichever entry holds it, splitting the entry in two when the slot is in the middle.
 * Returns [] when the slot is empty.
 */
export function planRemoveSlot(entries: SlotEntry[], slot: number): SegOp[] {
  const hit = entries.find((e) => slot < e.outMin && e.inMin < slot + SLOT);
  if (!hit) return [];
  const leftOut = Math.max(hit.inMin, slot);
  const rightIn = Math.min(hit.outMin, slot + SLOT);
  const hasLeft = leftOut > hit.inMin;
  const hasRight = rightIn < hit.outMin;
  if (!hasLeft && !hasRight) return [{ kind: "delete", id: hit.id }];
  if (hasLeft && hasRight) {
    return [
      { kind: "update", id: hit.id, inMin: hit.inMin, outMin: leftOut },
      { kind: "create", inMin: rightIn, outMin: hit.outMin, from: hit.id },
    ];
  }
  return [hasLeft ? { kind: "update", id: hit.id, inMin: hit.inMin, outMin: leftOut } : { kind: "update", id: hit.id, inMin: rightIn, outMin: hit.outMin }];
}

/** Double-click: remove the slot when it is filled, add it when it is empty. */
export function planToggleSlot(entries: SlotEntry[], slot: number, key: string): SegOp[] {
  return slotTaken(entries, slot) ? planRemoveSlot(entries, slot) : planAddSlot(entries, slot, key);
}

/** The entries as they will look after the ops (used for the live list and totals before the server answers). */
export function applyOps(entries: SlotEntry[], ops: SegOp[], currentKey: string, nextId: () => number): SlotEntry[] {
  let list = entries.map((e) => ({ ...e }));
  for (const op of ops) {
    if (op.kind === "delete") list = list.filter((e) => e.id !== op.id);
    else if (op.kind === "update") list = list.map((e) => (e.id === op.id ? { ...e, inMin: op.inMin, outMin: op.outMin } : e));
    else {
      const src = op.from == null ? null : list.find((e) => e.id === op.from) ?? entries.find((e) => e.id === op.from);
      list.push({ id: nextId(), key: src ? src.key : currentKey, inMin: op.inMin, outMin: op.outMin });
    }
  }
  return list.sort((a, b) => a.inMin - b.inMin);
}
