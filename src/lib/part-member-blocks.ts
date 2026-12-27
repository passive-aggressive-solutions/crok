/**
 * Where a catalog sub-part sits inside an assembly block.
 * A new row takes the first unlocked shop block. A locked block is left as stored.
 */
import type { BlockMode } from "./assembly-block-core.ts";

export type MemberBlockChoice = {
  id: number;
  name: string;
  mode: BlockMode;
  locked?: boolean;
  manual?: boolean;
};

export function orderMemberBlocks<T extends MemberBlockChoice>(blocks: readonly T[]): T[] {
  const rank = (mode: string) => (mode === "shop" ? 0 : mode === "rate" ? 1 : 2);
  return [...blocks].sort((a, b) => rank(a.mode) - rank(b.mode) || a.id - b.id);
}

/** First unlocked shop block, then any other unlocked block. */
export function defaultMemberBlockId(blocks: readonly MemberBlockChoice[]): number | null {
  const open = orderMemberBlocks(blocks).filter((block) => block.locked !== true);
  const shop = open.find((block) => block.mode === "shop");
  return (shop ?? open[0])?.id ?? null;
}

export type PriorMember = {
  componentId: number;
  blockId: number | null;
  qty: number;
  supplied: boolean;
  manual: boolean;
  sortOrder: number;
};

export type PlannedMember = {
  componentId: number;
  qty: number;
  supplied: boolean;
  blockId: number | null;
  manual: boolean;
  sortOrder: number;
};

function sameQty(a: number, b: number): boolean {
  return Math.abs(Number(a) - Number(b)) < 1e-9;
}

/**
 * The editor assigns a block and marks a new row manual.
 * A save that is not the editor keeps the stored block, flag, and order.
 */
export function planMemberWrites(input: {
  blocks: readonly MemberBlockChoice[];
  prior: readonly PriorMember[];
  rows: readonly { componentId: number; qty: number; supplied?: boolean; blockId?: number | null; sortOrder?: number }[];
  editor: boolean;
}): PlannedMember[] {
  const prior = new Map(input.prior.map((row) => [row.componentId, row]));
  const valid = new Set(input.blocks.map((block) => block.id));
  const fallback = input.blocks.length ? defaultMemberBlockId(input.blocks) : null;
  return input.rows.map((row, index) => {
    const old = prior.get(row.componentId) ?? null;
    const requested = row.blockId != null && valid.has(row.blockId) ? row.blockId : null;
    if (!input.editor) {
      return {
        componentId: row.componentId,
        qty: row.qty,
        supplied: old?.supplied === true,
        blockId: old?.blockId ?? null,
        manual: old?.manual === true,
        sortOrder: old?.sortOrder ?? index,
      };
    }
    if (old) {
      return {
        componentId: row.componentId,
        qty: row.qty,
        supplied: row.supplied === true,
        blockId: requested ?? old.blockId,
        manual: old.manual === true,
        sortOrder: row.sortOrder ?? old.sortOrder,
      };
    }
    return {
      componentId: row.componentId,
      qty: row.qty,
      supplied: row.supplied === true,
      blockId: requested ?? fallback,
      manual: true,
      sortOrder: row.sortOrder ?? index,
    };
  });
}

/** True when a locked block's members would change, or a row would move onto one. */
export function lockedBlockTouched(
  prior: readonly (PriorMember & { locked?: boolean })[],
  planned: readonly PlannedMember[],
  lockedIds: readonly number[],
): boolean {
  const locked = new Set(lockedIds.filter((id) => Number.isInteger(id)));
  const priorBy = new Map(prior.map((row) => [row.componentId, row]));
  const nextBy = new Map(planned.map((row) => [row.componentId, row]));
  for (const row of prior) {
    const held = row.locked === true || (row.blockId != null && locked.has(row.blockId));
    if (!held) continue;
    const next = nextBy.get(row.componentId);
    if (!next) return true;
    if (next.blockId !== row.blockId) return true;
    if (next.supplied !== row.supplied) return true;
    if (!sameQty(next.qty, row.qty)) return true;
    if (next.sortOrder !== row.sortOrder) return true;
  }
  for (const row of planned) {
    if (row.blockId == null || !locked.has(row.blockId)) continue;
    const old = priorBy.get(row.componentId);
    if (!old || old.blockId !== row.blockId) return true;
    if (old.supplied !== row.supplied || !sameQty(old.qty, row.qty) || old.sortOrder !== row.sortOrder) return true;
  }
  return false;
}
