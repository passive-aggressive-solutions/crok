/**
 * Library compare picks: A then B, a third pick replaces the oldest,
 * and clearing a pick leaves the other slot as it is.
 */

export type CompareSlots = {
  a: string | null;
  b: string | null;
  aSeq: number;
  bSeq: number;
  seq: number;
};

export type CompareSlotName = "A" | "B";

export function emptyCompareSlots(): CompareSlots {
  return { a: null, b: null, aSeq: 0, bSeq: 0, seq: 0 };
}

export function compareSlotOf(slots: CompareSlots, id: string): CompareSlotName | null {
  if (!id) return null;
  if (slots.a === id) return "A";
  if (slots.b === id) return "B";
  return null;
}

export function toggleComparePick(slots: CompareSlots, id: string): CompareSlots {
  if (!id) return slots;
  if (slots.a === id) return { ...slots, a: null, aSeq: 0 };
  if (slots.b === id) return { ...slots, b: null, bSeq: 0 };
  const seq = slots.seq + 1;
  if (!slots.a) return { ...slots, a: id, aSeq: seq, seq };
  if (!slots.b) return { ...slots, b: id, bSeq: seq, seq };
  if (slots.aSeq <= slots.bSeq) return { ...slots, a: id, aSeq: seq, seq };
  return { ...slots, b: id, bSeq: seq, seq };
}

export function setCompareSlot(slots: CompareSlots, id: string, slot: CompareSlotName): CompareSlots {
  if (!id) return slots;
  const seq = slots.seq + 1;
  if (slot === "A") {
    if (slots.b === id) return { a: id, b: null, aSeq: seq, bSeq: 0, seq };
    return { ...slots, a: id, aSeq: seq, seq };
  }
  if (slots.a === id) return { a: null, b: id, aSeq: 0, bSeq: seq, seq };
  return { ...slots, b: id, bSeq: seq, seq };
}

export function clearCompareSlot(slots: CompareSlots, slot: CompareSlotName): CompareSlots {
  if (slot === "A") return { ...slots, a: null, aSeq: 0 };
  return { ...slots, b: null, bSeq: 0 };
}

export function comparePicksReady(slots: CompareSlots): boolean {
  return Boolean(slots.a && slots.b);
}
