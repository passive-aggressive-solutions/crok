/**
 * A description-only $0 line is how the estimate gained qty-1 copies.
 * Add line used to fall back to the section header (the first line's
 * description) with the form defaults: qty 1, unit ea, cost 0, no part
 * number. That is rejected here. A $0 line that names a catalog part is a
 * warning: the copy still carries the number, and the price is the flag.
 */
import type { Query } from "./accounting-core.ts";
import { money } from "./money.ts";
import { groupOf } from "./sections.ts";

export type PriceHit = {
  description: string;
  partNumber: string;
  unitCost: number;
  isAssembly: boolean;
};

export type ZeroCostInput = {
  section: string;
  description: string;
  partNumber: string;
  unitCost: number;
  qty: number;
  catalog: readonly PriceHit[];
  pricedSiblings: readonly { description: string; unitCost: number }[];
};

export type ZeroCostVerdict = { error: string | null; warning: string | null };

function sameText(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

export function zeroCostProblem(input: ZeroCostInput): ZeroCostVerdict {
  const description = input.description.trim();
  const partNumber = input.partNumber.trim();
  const cost = Number(input.unitCost);
  if (!description) return { error: "Type a description.", warning: null };
  if (!Number.isFinite(cost) || cost !== 0) return { error: null, warning: null };
  const material = input.section === "" || groupOf(input.section) === "Material";
  if (!material) return { error: null, warning: null };

  const priced = input.catalog.filter((hit) => Number(hit.unitCost) > 0 && sameText(hit.description, description));
  const byPart = partNumber
    ? input.catalog.find((hit) => Number(hit.unitCost) > 0 && sameText(hit.partNumber, partNumber))
    : undefined;
  const sibling = input.pricedSiblings.some((row) => Number(row.unitCost) > 0 && sameText(row.description, description));

  if (!partNumber && (priced.length > 0 || sibling)) {
    const hit = priced[0];
    if (hit) {
      const kind = hit.isAssembly ? "assembly" : "part";
      const name = hit.partNumber ? ` ${hit.partNumber}` : "";
      return {
        error: `${description} matches catalog ${kind}${name} at ${money(hit.unitCost).toFixed(2)}. Pick it from the list so the part number and cost are saved. A $0 line with only that description was not added.`,
        warning: null,
      };
    }
    const qty = Number(input.qty) || 1;
    return {
      error: `${description} is already on this estimate with a price. A $0 copy (qty ${qty}) was not added.`,
      warning: null,
    };
  }

  if (byPart) {
    return {
      error: null,
      warning: `${description || partNumber} was saved at $0. Catalog ${byPart.partNumber} is ${money(byPart.unitCost).toFixed(2)}.`,
    };
  }
  return { error: null, warning: null };
}

type PartRow = { description: string; part_number: string; unit_cost: number; is_assembly?: boolean };

async function catalogHits(q: Query, shopId: string, description: string, partNumber: string): Promise<PriceHit[]> {
  const rows = await q<PartRow>(
    `select description, part_number, unit_cost
       from parts
      where user_id = $1
        and coalesce(unit_cost, 0) > 0
        and (
          lower(btrim(description)) = lower(btrim($2))
          or ($3 <> '' and lower(btrim(part_number)) = lower(btrim($3)))
        )`,
    [shopId, description, partNumber],
  );
  return rows.map((row) => ({
    description: row.description ?? "",
    partNumber: row.part_number ?? "",
    unitCost: Number(row.unit_cost) || 0,
    isAssembly: Boolean(row.is_assembly),
  }));
}

/** Throws when this add would file the qty-1 $0 description copy. Returns a warning for a named part at $0. */
export async function assertEstimateLineAdd(
  q: Query,
  shopId: string,
  projectId: number,
  line: { section: string; description: string; partNumber: string; unitCost: number; qty: number },
): Promise<string | null> {
  const description = line.description.trim();
  const partNumber = line.partNumber.trim();
  if (!description) throw new Error("Type a description.");
  if (Number(line.unitCost) !== 0) return null;
  if (line.section !== "" && groupOf(line.section) !== "Material") return null;
  const [catalog, siblings] = await Promise.all([
    catalogHits(q, shopId, description, partNumber),
    q<{ description: string; unit_cost: number }>(
      `select description, unit_cost from line_items
        where project_id = $1
          and coalesce(unit_cost, 0) > 0
          and lower(btrim(description)) = lower(btrim($2))
        limit 5`,
      [projectId, description],
    ),
  ]);
  const verdict = zeroCostProblem({
    section: line.section,
    description,
    partNumber,
    unitCost: line.unitCost,
    qty: line.qty,
    catalog,
    pricedSiblings: siblings.map((row) => ({ description: row.description, unitCost: Number(row.unit_cost) || 0 })),
  });
  if (verdict.error) throw new Error(verdict.error);
  return verdict.warning;
}

/** Move-from-estimate warning. The line is still copied. */
export async function zeroCostCopyWarning(
  q: Query,
  shopId: string,
  line: { description: string; partNumber: string; unitCost: number },
): Promise<string | null> {
  if (Number(line.unitCost) > 0) return null;
  const partNumber = line.partNumber.trim();
  const description = line.description.trim();
  if (!partNumber && !description) return null;
  let catalog: PriceHit[] = [];
  try {
    catalog = await catalogHits(q, shopId, description, partNumber);
  } catch {
    return null;
  }
  const verdict = zeroCostProblem({
    section: "Material",
    description: description || partNumber,
    partNumber,
    unitCost: 0,
    qty: 1,
    catalog,
    pricedSiblings: [],
  });
  return verdict.warning || verdict.error;
}
