/**
 * What a printed line shows under the part row. Prices are not involved.
 * A description that only repeats the part is omitted. A stored letter L,
 * left from a roll-up link, uses the catalog text when that text is a real
 * description and is omitted otherwise. Wrapping quotes are not printed.
 */
import { stripWrappingQuotes } from "./imported-quotes.ts";

function partKey(value: string): string {
  return value.trim().toLowerCase().replace(/[\s_]+/g, "");
}

/** True when the only differences are case, surrounding space, or underscores. */
export function descriptionDuplicatesPart(description: string, partNumber: string): boolean {
  const desc = partKey(description);
  const part = partKey(partNumber);
  return desc !== "" && desc === part;
}

export function printedLineNote(input: {
  description: string;
  partNumber: string;
  notes?: string;
  catalogDescription?: string;
}): { description: string; notes: string } {
  let description = stripWrappingQuotes(input.description ?? "").trim();
  const notes = stripWrappingQuotes(input.notes ?? "").trim();
  if (description === "L") {
    const catalog = stripWrappingQuotes(input.catalogDescription ?? "").trim();
    description = catalog && catalog !== "L" ? catalog : "";
  }
  if (descriptionDuplicatesPart(description, input.partNumber)) description = "";
  return { description, notes };
}

export type PartCatalog = Readonly<Record<string, string>>;

export function catalogDescription(catalog: PartCatalog | undefined, partNumber: string): string {
  if (!catalog) return "";
  return catalog[partNumber.trim().toLowerCase()] ?? "";
}

type MergeLine = {
  partNumber: string;
  description: string;
  unit: string;
  unitCost: number;
  qty: number;
  notes?: string;
};

function priceKey(value: number): string {
  const n = Number(value);
  if (!Number.isFinite(n)) return "";
  return (Math.round((n + 1e-9) * 100) / 100).toFixed(2);
}

/**
 * Identical printed rows in one section become one row. Quantity is summed.
 * A different part, description, unit, unit price, or note stays on its own row.
 * The stored lines are not changed.
 */
export function mergePrintedLines<T extends MergeLine>(items: readonly T[], catalog?: PartCatalog): T[] {
  const out: T[] = [];
  const index = new Map<string, number>();
  for (const item of items) {
    const printed = printedLineNote({
      description: item.description,
      partNumber: item.partNumber,
      notes: item.notes,
      catalogDescription: catalogDescription(catalog, item.partNumber),
    });
    const key = [
      item.partNumber.trim().toLowerCase(),
      printed.description.trim().toLowerCase(),
      (item.unit ?? "").trim().toLowerCase(),
      priceKey(item.unitCost),
      printed.notes.trim().toLowerCase(),
    ].join("\0");
    const at = index.get(key);
    if (at == null) {
      index.set(key, out.length);
      out.push({ ...item });
      continue;
    }
    const prev = out[at]!;
    out[at] = { ...prev, qty: prev.qty + item.qty };
  }
  return out;
}
