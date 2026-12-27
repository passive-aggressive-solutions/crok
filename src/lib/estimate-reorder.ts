/**
 * Order for estimate sections and lines. A reorder changes sort positions only.
 * Money, hours, and quantities stay on the same rows.
 */

export const STALE_ORDER_MESSAGE = "Someone else changed this order. Reload and try again.";

export type SortUpdate = { id: number; sortOrder: number };

/** One estimate line, used to show a shell in the same order as the manual editor. */
export type EstimateLineOrder = {
  lineId: number;
  builderItemId: number | null;
  sectionId: number | null;
  sortOrder: number;
};

export type ReorderPlan =
  | { ok: true; updates: SortUpdate[] }
  | { ok: false; error: string };

export function sameSequence(left: readonly number[], right: readonly number[]): boolean {
  if (left.length !== right.length) return false;
  for (let i = 0; i < left.length; i += 1) {
    if (left[i] !== right[i]) return false;
  }
  return true;
}

function sameSet(left: readonly number[], right: readonly number[]): boolean {
  if (left.length !== right.length) return false;
  const seen = new Set(left);
  if (seen.size !== left.length) return false;
  return right.every((id) => seen.has(id));
}

/** Where a dragged row lands. Null when the list does not change. */
export function dropIndex(
  ids: readonly number[],
  movingId: number,
  overId: number | null,
  place: "before" | "after" | "end",
): number[] | null {
  const from = ids.indexOf(movingId);
  if (from < 0) return null;
  const rest = ids.filter((id) => id !== movingId);
  let index = rest.length;
  if (overId != null && place !== "end") {
    const at = rest.indexOf(overId);
    if (at < 0) return null;
    index = place === "before" ? at : at + 1;
  }
  const next = [...rest];
  next.splice(index, 0, movingId);
  return sameSequence(ids, next) ? null : next;
}

/**
 * Move a block of ids together. The block lands before or after `overId`.
 * Null when the block is empty, contains the target, or the list does not change.
 */
export function moveContiguous(
  order: readonly number[],
  block: readonly number[],
  overId: number,
  place: "before" | "after",
): number[] | null {
  if (block.length === 0 || block.includes(overId)) return null;
  const moving = new Set(block);
  if (moving.size !== block.length) return null;
  const rest = order.filter((id) => !moving.has(id));
  const at = rest.indexOf(overId);
  if (at < 0) return null;
  const next = [...rest];
  next.splice(place === "before" ? at : at + 1, 0, ...block);
  return sameSequence(order, next) ? null : next;
}

/** One step up or down. Null at the ends and when the id is missing. */
export function moveBy(ids: readonly number[], id: number, dir: -1 | 1): number[] | null {
  const from = ids.indexOf(id);
  const to = from + dir;
  if (from < 0 || to < 0 || to >= ids.length) return null;
  return dropIndex(ids, id, ids[to] ?? null, dir < 0 ? "before" : "after");
}

/**
 * Fill the slots that `subset` already occupies, in the new subset order.
 * Every other id stays where it is.
 */
export function reorderSubset(order: readonly number[], subset: readonly number[]): number[] | null {
  if (subset.length === 0) return null;
  const want = new Set(subset);
  if (want.size !== subset.length) return null;
  const current = order.filter((id) => want.has(id));
  if (current.length !== subset.length) return null;
  if (sameSequence(current, subset)) return null;
  let index = 0;
  return order.map((id) => (want.has(id) ? subset[index++]! : id));
}

export function planReorder(
  currentIds: readonly number[],
  expectedIds: readonly number[],
  nextIds: readonly number[],
  missing: string,
): ReorderPlan {
  if (!sameSequence(currentIds, expectedIds)) return { ok: false, error: STALE_ORDER_MESSAGE };
  if (!sameSet(currentIds, nextIds)) return { ok: false, error: missing };
  if (sameSequence(currentIds, nextIds)) return { ok: true, updates: [] };
  return { ok: true, updates: nextIds.map((id, sortOrder) => ({ id, sortOrder })) };
}

type LockRow = { id: number; locked?: boolean };

/** Locked sections keep their places. A stale list is refused before any write. */
export function planSectionReorder(
  sections: readonly LockRow[],
  expectedIds: readonly number[],
  nextIds: readonly number[],
): ReorderPlan {
  const currentIds = sections.map((section) => section.id);
  const plan = planReorder(currentIds, expectedIds, nextIds, "Section not found");
  if (!plan.ok) return plan;
  for (let i = 0; i < sections.length; i += 1) {
    if (!sections[i]?.locked) continue;
    if (nextIds[i] !== sections[i]?.id) return { ok: false, error: "That section is locked." };
  }
  return plan;
}

export function planLineReorder(
  currentIds: readonly number[],
  expectedIds: readonly number[],
  nextIds: readonly number[],
): ReorderPlan {
  return planReorder(currentIds, expectedIds, nextIds, "Line not found");
}

/** Shell rows follow the estimate line they were saved from. Unlinked rows stay after those. */
export function sortShellLinesByEstimate<T extends { itemId: number | null }>(
  lines: readonly T[],
  order: readonly { builderItemId: number | null; sortOrder: number }[],
): T[] {
  const rank = new Map<number, number>();
  for (const row of order) {
    if (row.builderItemId == null) continue;
    const prev = rank.get(row.builderItemId);
    if (prev == null || row.sortOrder < prev) rank.set(row.builderItemId, row.sortOrder);
  }
  return [...lines].sort((a, b) => {
    const left = a.itemId != null && rank.has(a.itemId) ? rank.get(a.itemId)! : Number.MAX_SAFE_INTEGER;
    const right = b.itemId != null && rank.has(b.itemId) ? rank.get(b.itemId)! : Number.MAX_SAFE_INTEGER;
    if (left !== right) return left - right;
    return (a.itemId ?? 0) - (b.itemId ?? 0);
  });
}

/** Builder shells take the section's sort. Shells with no section stay as they are. */
export function shellsFollowSectionOrder(
  sections: readonly { id: number; sortOrder: number }[],
  shells: readonly { id: number; sectionId: number | null; sortOrder: number }[],
): SortUpdate[] {
  const bySection = new Map(sections.map((section) => [section.id, section.sortOrder]));
  const updates: SortUpdate[] = [];
  for (const shell of shells) {
    if (shell.sectionId == null) continue;
    const sortOrder = bySection.get(shell.sectionId);
    if (sortOrder == null || sortOrder === shell.sortOrder) continue;
    updates.push({ id: shell.id, sortOrder });
  }
  return updates;
}

/** Unlock and lock apply to one estimate version. The caller passes that project id. */
export function sectionLockTargets(projectId: number): { projectId: number } {
  if (!Number.isInteger(projectId) || projectId <= 0) {
    throw new Error("Estimate not found");
  }
  return { projectId };
}
