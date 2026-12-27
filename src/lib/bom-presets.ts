/**
 * Column presets for an assembly bill of materials.
 * STACK, PlanSwift, Bluebeam, a parent/child sheet, and a generic CROK sheet.
 * Pure: the assembly screen and the shared importer both use it.
 */

export const BOM_PRESETS = {
  crok: {
    label: "CROK / generic",
    assembly: ["assembly", "assembly name", "kit", "kit name"],
    assemblyPn: ["assembly pn", "kit pn", "bom num", "bom number", "bom #", "bomnum"],
    component: ["component", "component pn", "part number", "part", "pn", "sku", "ingredient", "ingredient sku"],
    qty: ["qty", "quantity"],
    notes: ["notes", "note"],
  },
  stack: {
    label: "STACK",
    assembly: ["assembly", "parent", "folder", "takeoff"],
    assemblyPn: ["assembly code"],
    component: ["item code", "cost code", "part number", "label"],
    qty: ["quantity", "takeoff qty", "qty", "count"],
    notes: ["notes", "description"],
  },
  planswift: {
    label: "PlanSwift",
    assembly: ["assembly", "parent", "folder"],
    assemblyPn: ["assembly part"],
    component: ["part number", "item", "name"],
    qty: ["qty", "quantity"],
    notes: ["notes"],
  },
  bluebeam: {
    label: "Bluebeam",
    assembly: ["assembly", "layer", "subject"],
    assemblyPn: ["assembly pn"],
    component: ["label", "part", "part number"],
    qty: ["count", "quantity", "qty"],
    notes: ["comments", "notes"],
  },
  parent: {
    label: "Parent / child",
    assembly: ["parent", "parent description", "parent name"],
    assemblyPn: ["parent pn", "parent part"],
    component: ["child", "child pn", "child part", "component"],
    qty: ["qty", "quantity"],
    notes: ["notes"],
  },
  fishbowl: {
    label: "Fishbowl",
    assembly: ["bom description", "finished good", "description"],
    assemblyPn: ["bom num", "bom number", "bom #", "bomnum"],
    component: ["part number", "part num", "partnumber"],
    qty: ["quantity", "qty"],
    notes: ["part description", "notes"],
  },
  katana: {
    label: "Katana",
    assembly: ["product", "product name", "finished good"],
    assemblyPn: ["product sku", "variant code", "variant"],
    component: ["ingredient sku", "ingredient", "material sku", "material"],
    qty: ["quantity", "qty", "planned quantity"],
    notes: ["notes"],
  },
} as const;

export type BomPresetId = keyof typeof BOM_PRESETS;

export const BOM_PRESET_LIST = (Object.keys(BOM_PRESETS) as BomPresetId[]).map((id) => ({
  id,
  label: BOM_PRESETS[id].label,
}));

const KEYS = ["assembly", "assemblyPn", "component", "qty", "notes"] as const;

function norm(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]/g, "");
}

/** Column index per shared-import field. Null when that preset has no matching header. */
export function bomColumnMap(preset: BomPresetId, headers: string[]): Record<(typeof KEYS)[number], number | null> {
  const spec = BOM_PRESETS[preset];
  const hs = headers.map(norm);
  const used = new Set<number>();
  const out = {} as Record<(typeof KEYS)[number], number | null>;
  for (const key of KEYS) out[key] = null;
  // Exact names first, so "Product SKU" stays the part number and is not swallowed by "product".
  for (const key of KEYS) {
    const names = spec[key].map(norm);
    const idx = hs.findIndex((h, i) => !used.has(i) && !!h && names.includes(h));
    if (idx >= 0) {
      out[key] = idx;
      used.add(idx);
    }
  }
  for (const key of KEYS) {
    if (out[key] != null) continue;
    const names = spec[key].map(norm);
    const idx = hs.findIndex((h, i) => !used.has(i) && !!h && names.some((n) => n.length > 3 && h.includes(n)));
    if (idx >= 0) {
      out[key] = idx;
      used.add(idx);
    }
  }
  return out;
}

/** Same map, with the column ids the assembly screen already uses. */
export function bomSheetMap(preset: BomPresetId, headers: string[]): Record<string, number> {
  const cols = bomColumnMap(preset, headers);
  const map: Record<string, number> = {};
  if (cols.assembly != null) map.assemblyName = cols.assembly;
  if (cols.assemblyPn != null) map.assemblyPn = cols.assemblyPn;
  if (cols.component != null) map.componentPn = cols.component;
  if (cols.qty != null) map.qty = cols.qty;
  if (cols.notes != null) map.notes = cols.notes;
  return map;
}

/** Which preset the shared importer applies for a source format. */
export function bomPresetForFormat(format: string): BomPresetId {
  if (format === "stack" || format === "planswift" || format === "bluebeam" || format === "fishbowl" || format === "katana") return format;
  return "crok";
}
