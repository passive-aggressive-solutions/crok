/**
 * What an estimate uses for an item that has sub-parts.
 * The stored catalog cost and list stay on the part. A new line, or an
 * explicit re-price, uses this quote instead. Saved lines are left alone.
 *
 * A leaf with no positive cost or list is unpriced. It is named on the quote
 * and left out of the sum, so a missing price is not a silent zero.
 * Customer-supplied members stay on the kit and are left out of the price.
 * Nested sub-parts roll up. A loop stops and is named. Depth stops at 8.
 */

export type KitEdge = {
  assemblyId: number;
  componentId: number;
  qty: number;
  partNumber: string;
  unitCost: number | null;
  listPrice: number | null;
  /** Customer-supplied lines stay on the kit and are left out of the price. */
  supplied?: boolean;
};

export type KitQuote = {
  hasMembers: boolean;
  cost: number;
  list: number;
  unpriced: string[];
  cycles: string[];
};

const MAX_DEPTH = 8;

function positive(value: number | null): value is number {
  return value != null && Number.isFinite(value) && value > 0;
}

export function priceFlag(quote: Pick<KitQuote, "unpriced" | "cycles">): string {
  const parts: string[] = [];
  if (quote.unpriced.length) parts.push(`Unpriced: ${quote.unpriced.join(", ")}`);
  if (quote.cycles.length) parts.push(`Loop: ${quote.cycles.join(", ")}`);
  return parts.join(". ");
}

/**
 * What a new estimate line copies.
 * A stored price above zero is the unit price. That is the assembly's raw-material
 * cell, not the sum of its members. Add-on members stay on the kit and are not
 * added. A blank stored price uses the member sum, and names any unpriced member.
 */
export function quoteForEstimate(
  storedCost: number,
  storedList: number,
  quote: KitQuote | null | undefined,
): { cost: number; list: number; flag: string } {
  if (!quote?.hasMembers) return { cost: storedCost, list: storedList, flag: "" };
  const storedCostOk = storedCost > 0;
  const storedListOk = storedList > 0;
  if (storedCostOk || storedListOk) {
    const parts: string[] = [];
    if (quote.unpriced.length) parts.push(`Using stored price, ${quote.unpriced.length} sub-parts unpriced`);
    if (quote.cycles.length) parts.push(`Loop: ${quote.cycles.join(", ")}`);
    return {
      cost: storedCostOk ? storedCost : quote.cost,
      list: storedListOk ? storedList : quote.list,
      flag: parts.join(". "),
    };
  }
  const parts: string[] = [];
  if (quote.unpriced.length) parts.push(`Unpriced: ${quote.unpriced.join(", ")}`);
  if (quote.cycles.length) parts.push(`Loop: ${quote.cycles.join(", ")}`);
  return { cost: quote.cost, list: quote.list, flag: parts.join(". ") };
}

export function quoteKit(rootId: number, edges: readonly KitEdge[]): KitQuote {
  const kids = new Map<number, KitEdge[]>();
  const info = new Map<number, KitEdge>();
  for (const edge of edges) {
    const list = kids.get(edge.assemblyId) ?? [];
    list.push(edge);
    kids.set(edge.assemblyId, list);
    info.set(edge.componentId, edge);
  }
  if (!(kids.get(rootId)?.length)) {
    return { hasMembers: false, cost: 0, list: 0, unpriced: [], cycles: [] };
  }
  const unpriced = new Set<string>();
  const cycles = new Set<string>();

  function nameOf(id: number, fallback: string): string {
    return info.get(id)?.partNumber || fallback;
  }

  function walk(id: number, stack: number[], depth: number): { cost: number; list: number } {
    const members = kids.get(id) ?? [];
    if (!members.length) {
      const row = info.get(id);
      const name = row?.partNumber || String(id);
      const cost = row ? row.unitCost : null;
      const list = row ? row.listPrice : null;
      if (!positive(cost) || !positive(list)) unpriced.add(name);
      return { cost: positive(cost) ? cost : 0, list: positive(list) ? list : 0 };
    }
    if (stack.includes(id) || depth > MAX_DEPTH) {
      cycles.add(nameOf(id, String(id)));
      return { cost: 0, list: 0 };
    }
    let cost = 0;
    let list = 0;
    const next = [...stack, id];
    for (const member of members) {
      const qty = Number(member.qty);
      if (!Number.isFinite(qty) || qty <= 0) continue;
      if (member.supplied) continue;
      if (next.includes(member.componentId)) {
        cycles.add(member.partNumber || String(member.componentId));
        continue;
      }
      const child = walk(member.componentId, next, depth + 1);
      cost += qty * child.cost;
      list += qty * child.list;
    }
    return { cost, list };
  }

  const totals = walk(rootId, [], 1);
  return {
    hasMembers: true,
    cost: totals.cost,
    list: totals.list,
    unpriced: [...unpriced],
    cycles: [...cycles],
  };
}

/** Cost an estimate line should copy. Items without sub-parts keep their own price. */
export function estimateUnitCost(stored: number, quote: KitQuote | null | undefined): number {
  return quoteForEstimate(stored, stored, quote).cost;
}

export function estimateListPrice(stored: number, quote: KitQuote | null | undefined): number {
  return quoteForEstimate(stored, stored, quote).list;
}
