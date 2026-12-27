/**
 * Company-wide part types for the material editor.
 * Types are not price catalogs. A part can be PLC and still live on PARTLIST.
 */

export const INDUSTRIAL_PART_TYPES = [
  "PLC",
  "I/O Module",
  "HMI",
  "Power Supply",
  "Drive/VFD",
  "Motor Starter",
  "Contactor/Relay",
  "Circuit Protection",
  "Terminal Block",
  "Wire/Cable",
  "Enclosure",
  "Network/Comms",
  "Sensor",
  "Pushbutton/Pilot Light",
  "Misc",
] as const;

export type IndustrialPartType = (typeof INDUSTRIAL_PART_TYPES)[number];

/** Filter value for parts with a blank type. Not stored on the part. */
export const UNTYPED_PART_FILTER = "untyped";

/**
 * Editor and list share one track (`.parts-columns` in styles.css).
 * Description takes the flexible column. UOM stays wide enough for the menu.
 * Around a 1280px window the row wraps onto a second line on the same columns.
 */
export const PARTS_COLUMNS = "parts-columns";

export type CatalogMark = {
  name: string;
  /** Short label on the row. The full name is the accessible name. */
  chip: string;
  swatchClass: string;
  stripeClass: string;
};

export const CATALOG_MARKS: readonly CatalogMark[] = [
  { name: "PARTLIST", chip: "PARTLIST", swatchClass: "bg-[#3d7eae]", stripeClass: "border-l-[#3d7eae]" },
  { name: "SpecialPricing", chip: "Special", swatchClass: "bg-[#c4922a]", stripeClass: "border-l-[#c4922a]" },
  { name: "GVOSS All Templates", chip: "GVOSS", swatchClass: "bg-[#3d9a6a]", stripeClass: "border-l-[#3d9a6a]" },
];

export function marksForCatalogs(names: readonly string[]): {
  marks: CatalogMark[];
  extra: string[];
  stripeClass: string;
} {
  const marks: CatalogMark[] = [];
  const extra: string[] = [];
  const seen = new Set<string>();
  for (const raw of names) {
    const name = raw.trim();
    if (!name || seen.has(name)) continue;
    seen.add(name);
    const known = CATALOG_MARKS.find((mark) => mark.name === name);
    if (known) marks.push(known);
    else extra.push(name);
  }
  const count = marks.length + extra.length;
  const stripeClass =
    count === 1 && marks.length === 1 ? marks[0]!.stripeClass : count > 1 ? "border-l-fg" : "border-l-transparent";
  return { marks, extra, stripeClass };
}

export function partTypeNameError(name: string): string | null {
  if (!name) return "Type name is required.";
  if (name.length > 40) return "Type name must be 40 characters or fewer.";
  if (/[\u0000-\u001f]/.test(name)) return "Type name has a character that cannot be stored.";
  const lower = name.toLowerCase();
  if (lower === "assembly" || lower === "untyped") return "That name is reserved.";
  return null;
}

export function normalizePartTypeName(raw: string): string {
  return raw.trim().replace(/\s+/g, " ");
}

/** Owner, Admin, and the platform developer. Same people who retire a catalog. */
export function canDeletePartTypes(me: { role: string; isOwner: boolean; isDeveloper: boolean }): boolean {
  const role = me.role.trim().toLowerCase().replace(/\s+/g, "_");
  return me.isOwner || me.isDeveloper || role === "owner" || role === "admin";
}

/**
 * Create and rename: Owner, Admin, or anyone who can edit parts.
 * Editing parts is the material module at edit or admin, or the estimate
 * module at edit or admin (the material editor lives there).
 */
export function canEditPartTypes(me: {
  role: string;
  isOwner: boolean;
  isDeveloper: boolean;
  access?: Record<string, string | undefined>;
}): boolean {
  if (canDeletePartTypes(me)) return true;
  const material = me.access?.material ?? "none";
  if (material === "edit" || material === "admin") return true;
  const estimate = me.access?.estimate ?? "none";
  return estimate === "edit" || estimate === "admin";
}
