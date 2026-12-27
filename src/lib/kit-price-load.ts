import type { Query } from "./accounting-core.ts";
import { quoteForEstimate, quoteKit, type KitEdge, type KitQuote } from "./kit-price.ts";

type EdgeRow = {
  assembly_id: number;
  component_id: number;
  qty: number;
  part_number: string;
  unit_cost: number | null;
  list_price: number | null;
  customer_supplied: boolean;
};

/** Members under these parts, including nested kits, stopping at a loop or depth 8. */
export async function loadKitEdges(q: Query, owner: string, rootIds: readonly number[]): Promise<KitEdge[]> {
  const roots = [...new Set(rootIds.map((id) => Number(id)).filter((id) => id > 0))];
  if (!roots.length) return [];
  const seen = new Set<number>();
  const edges: KitEdge[] = [];
  let frontier = roots;
  for (let depth = 0; depth < 8 && frontier.length; depth += 1) {
    const rows = await q<EdgeRow>(
      `select m.assembly_id, m.component_id, m.qty, c.part_number, c.unit_cost, c.list_price,
              coalesce(m.customer_supplied, false) as customer_supplied
       from assembly_members m
       join parts c on c.id = m.component_id and c.user_id = m.user_id
       where m.user_id = $1 and m.assembly_id = any($2::int[])`,
      [owner, frontier],
    );
    const next: number[] = [];
    for (const row of rows) {
      edges.push({
        assemblyId: Number(row.assembly_id),
        componentId: Number(row.component_id),
        qty: Number(row.qty) || 0,
        partNumber: row.part_number || "",
        unitCost: row.unit_cost == null || !Number.isFinite(Number(row.unit_cost)) ? null : Number(row.unit_cost),
        listPrice: row.list_price == null || !Number.isFinite(Number(row.list_price)) ? null : Number(row.list_price),
        supplied: row.customer_supplied === true || String(row.customer_supplied) === "t",
      });
      const child = Number(row.component_id);
      if (!seen.has(child)) next.push(child);
    }
    for (const id of frontier) seen.add(id);
    frontier = next.filter((id) => !seen.has(id));
  }
  return edges;
}

export async function quotesForRoots(q: Query, owner: string, rootIds: readonly number[]): Promise<Map<number, KitQuote>> {
  const edges = await loadKitEdges(q, owner, rootIds);
  const out = new Map<number, KitQuote>();
  for (const id of rootIds) out.set(id, quoteKit(id, edges));
  return out;
}

export function flagText(quote: KitQuote, stored = 0): string {
  return quoteForEstimate(stored, stored, quote).flag;
}
