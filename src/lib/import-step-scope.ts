/** Grant scope for an assembly sheet or a price-list sheet. The screen and the server hash the same text. */

export type AssemblyScopeRow = {
  assemblyName: string;
  componentPn: string;
  qty: number;
  notes?: string;
  catalog?: string;
};

export type PriceScopeRow = {
  partNumber: string;
  description?: string;
  uom?: string;
  unitCost: number;
  listPrice?: number;
  manufacturer?: string;
  mfgPart?: string;
  vendor?: string;
  notes?: string;
};

export async function textScope(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  let hex = "";
  for (const b of new Uint8Array(digest)) hex += b.toString(16).padStart(2, "0");
  return hex;
}

export function assemblyImportCanonical(input: {
  rows: readonly AssemblyScopeRow[];
  catalogs?: readonly string[];
  sourceFormat?: string;
}): string {
  return JSON.stringify({
    sourceFormat: input.sourceFormat ?? "crok",
    catalogs: [...(input.catalogs ?? [])].map((name) => name.trim()).filter(Boolean).sort(),
    rows: input.rows.map((row) => ({
      assemblyName: row.assemblyName.trim(),
      componentPn: row.componentPn.trim(),
      qty: row.qty,
      notes: (row.notes || "").trim(),
      catalog: (row.catalog || "").trim(),
    })),
  });
}

export async function assemblyImportScope(input: {
  rows: readonly AssemblyScopeRow[];
  catalogs?: readonly string[];
  sourceFormat?: string;
}): Promise<string> {
  return textScope(assemblyImportCanonical(input));
}

export function priceSubmitCanonical(input: {
  catalog: string;
  filename: string;
  rows: readonly PriceScopeRow[];
}): string {
  return JSON.stringify({
    catalog: input.catalog.trim(),
    filename: input.filename.slice(0, 180),
    rows: input.rows.map((row) => ({
      partNumber: row.partNumber.trim(),
      description: (row.description || "").trim(),
      uom: (row.uom || "ea").trim() || "ea",
      unitCost: row.unitCost,
      listPrice: row.listPrice ?? row.unitCost,
      manufacturer: (row.manufacturer || "").trim(),
      mfgPart: (row.mfgPart || "").trim(),
      vendor: (row.vendor || "").trim(),
      notes: (row.notes || "").trim(),
    })),
  });
}

export async function priceSubmitScope(input: {
  catalog: string;
  filename: string;
  rows: readonly PriceScopeRow[];
}): Promise<string> {
  return textScope(priceSubmitCanonical(input));
}
