/**
 * Title-block tags and the shop map that turns them into vault fields.
 * This file does not start dwg2dxf. The server module does that as a separate process.
 */

export const TITLE_BLOCK_UNAVAILABLE = "title block unavailable";

/** Matches the dwg2dxf output cap. The parser stops there. */
const DXF_PARSE_CAP = 8 * 1024 * 1024;

export const TITLE_FIELDS = ["partNumber", "title", "description", "revision", "material"] as const;
export type TitleField = (typeof TITLE_FIELDS)[number];

export type FieldSource = "" | "csv" | "title" | "props";
export type TitleBlockState = "" | "ok" | "unavailable" | "off" | "skipped";
export type FieldSources = Record<TitleField, FieldSource>;

export const TITLE_FIELD_LABEL: Record<TitleField, string> = {
  partNumber: "Drawing number",
  title: "Title",
  description: "Description",
  revision: "Revision",
  material: "Material",
};

export const SOURCE_LABEL: Record<Exclude<FieldSource, "">, string> = {
  csv: "CSV",
  title: "Title block",
  props: "DWG properties",
};

/** Built-in tags. A saved shop map replaces this list. */
export const DEFAULT_TITLE_TAGS: readonly { tag: string; field: TitleField }[] = [
  { tag: "DWG_NO", field: "partNumber" },
  { tag: "DWGNO", field: "partNumber" },
  { tag: "PART_NO", field: "partNumber" },
  { tag: "TITLE", field: "title" },
  { tag: "DESC", field: "description" },
  { tag: "DESCRIPTION", field: "description" },
  { tag: "REV", field: "revision" },
  { tag: "REVISION", field: "revision" },
  { tag: "MATERIAL", field: "material" },
  { tag: "MATL", field: "material" },
];

const EMPTY_SOURCES: FieldSources = {
  partNumber: "",
  title: "",
  description: "",
  revision: "",
  material: "",
};

const DENIED = "You cannot do that to a drawing.";
const TAG_LIMIT = 40;

export type TitleTag = { tag: string; field: TitleField };

export type TitleDxfRead = { ok: true; dxf: string } | { ok: false; missing: boolean; detail: string };

export type TitleExtract = { attributes: Record<string, string>; properties: Record<string, string> };

export type CsvTitleFields = {
  partNumber: string;
  title: string;
  description: string;
  revision: string;
  material: string;
};

export type FilledTitle = {
  drawingNumber: string;
  title: string;
  description: string;
  revision: string;
  material: string;
  sources: FieldSources;
  titleBlock: TitleBlockState;
};

export function normalizeTag(raw: string): string {
  return raw.trim().toUpperCase().replace(/[\s-]+/g, "_");
}

export function emptySources(): FieldSources {
  return { ...EMPTY_SOURCES };
}

/** Letters, digits, and underscores. The first character is a letter. */
export function cleanTitleTags(rows: readonly { tag?: unknown; field?: unknown }[]): TitleTag[] {
  const out: TitleTag[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    const tag = normalizeTag(String(row.tag ?? ""));
    const field = String(row.field ?? "");
    if (!tag) continue;
    if (!/^[A-Z][A-Z0-9_]{0,63}$/.test(tag)) throw new Error("A tag uses letters, numbers, and underscores.");
    if (!(TITLE_FIELDS as readonly string[]).includes(field)) throw new Error("That field is not on the title block map.");
    if (seen.has(tag)) throw new Error("That tag is already on the map.");
    seen.add(tag);
    out.push({ tag, field: field as TitleField });
  }
  if (out.length > TAG_LIMIT) throw new Error("The tag map is too long.");
  return out;
}

/** Blank text means the built-in tags. `[]` is a shop map with no tags. */
export function parseStoredTags(raw: string): TitleTag[] | null {
  if (!raw.trim()) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return null;
    const out: TitleTag[] = [];
    const seen = new Set<string>();
    for (const row of parsed) {
      if (!row || typeof row !== "object") continue;
      const tag = normalizeTag(String((row as { tag?: unknown }).tag ?? ""));
      const field = String((row as { field?: unknown }).field ?? "");
      if (!/^[A-Z][A-Z0-9_]{0,63}$/.test(tag)) continue;
      if (!(TITLE_FIELDS as readonly string[]).includes(field)) continue;
      if (seen.has(tag)) continue;
      seen.add(tag);
      out.push({ tag, field: field as TitleField });
      if (out.length >= TAG_LIMIT) break;
    }
    return out;
  } catch {
    return null;
  }
}

function valueOf(pairs: { code: number; value: string }[], code: number): string {
  return pairs.find((pair) => pair.code === code)?.value ?? "";
}

/**
 * ATTRIB values that follow an INSERT in ENTITIES, then HEADER $CUSTOMPROPERTY pairs.
 * An ATTDEF in BLOCKS is a template, so it is left out.
 */
export function parseTitleBlock(dxf: string): TitleExtract {
  const attributes: Record<string, string> = {};
  const properties: Record<string, string> = {};
  if (!dxf || dxf.length > DXF_PARSE_CAP) return { attributes, properties };
  const lines = dxf.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
  const pairs: { code: number; value: string }[] = [];
  for (let i = 0; i + 1 < lines.length; i += 2) {
    const code = Number(lines[i]!.trim());
    if (!Number.isFinite(code)) continue;
    pairs.push({ code, value: lines[i + 1] ?? "" });
  }

  let section = "";
  let insertDepth = 0;
  let entityType = "";
  let entitySection = "";
  let entity: { code: number; value: string }[] = [];
  let propMode: "" | "tag" | "value" = "";
  let pendingTag = "";

  function takeAttrib(): void {
    if (entityType !== "ATTRIB" || insertDepth < 1 || entitySection !== "ENTITIES") return;
    const tag = normalizeTag(valueOf(entity, 2));
    const text = (valueOf(entity, 1) || valueOf(entity, 3)).trim().slice(0, 200);
    if (tag && text && !attributes[tag]) attributes[tag] = text;
  }

  function finishEntity(): void {
    takeAttrib();
    if (entityType === "INSERT" && entitySection === "ENTITIES") insertDepth += 1;
    else if (entityType === "SEQEND" && insertDepth > 0) insertDepth -= 1;
  }

  for (const pair of pairs) {
    if (section === "HEADER" && pair.code === 9) {
      const name = pair.value.trim().toUpperCase();
      propMode = name === "$CUSTOMPROPERTYTAG" ? "tag" : name === "$CUSTOMPROPERTY" ? "value" : "";
    } else if (section === "HEADER" && propMode && (pair.code === 1 || pair.code === 3)) {
      const text = pair.value.trim().slice(0, 200);
      if (propMode === "tag") pendingTag = normalizeTag(text);
      else if (pendingTag && text && !properties[pendingTag]) {
        properties[pendingTag] = text;
        pendingTag = "";
      } else if (!pendingTag && text.includes("=")) {
        const eq = text.indexOf("=");
        const key = normalizeTag(text.slice(0, eq));
        const value = text.slice(eq + 1).trim().slice(0, 200);
        if (key && value && !properties[key]) properties[key] = value;
      }
      propMode = "";
    } else if (propMode && pair.code !== 9) propMode = "";

    if (pair.code !== 0) {
      entity.push(pair);
      if (entityType === "SECTION" && pair.code === 2) section = pair.value.trim().toUpperCase();
      continue;
    }
    finishEntity();
    entityType = pair.value.trim().toUpperCase();
    entity = [pair];
    if (entityType === "ENDSEC") {
      section = "";
      insertDepth = 0;
    }
    entitySection = section;
  }
  finishEntity();
  return { attributes, properties };
}

function fromBag(tags: readonly TitleTag[], bag: Record<string, string>, field: TitleField): string {
  for (const row of tags) {
    if (row.field !== field) continue;
    const want = normalizeTag(row.tag);
    for (const [key, value] of Object.entries(bag)) {
      const text = value.trim().slice(0, 200);
      if (text && normalizeTag(key) === want) return text;
    }
  }
  return "";
}

/** CSV text stays. Title-block ATTRIB fills a blank, then a DWG custom property. */
export function fillFromTitleBlock(input: {
  csv: CsvTitleFields;
  attributes: Record<string, string>;
  properties: Record<string, string>;
  tags: readonly TitleTag[];
  titleBlock: TitleBlockState;
}): FilledTitle {
  const useDrawing = input.titleBlock === "ok";
  const attributes = useDrawing ? input.attributes : {};
  const properties = useDrawing ? input.properties : {};
  function pick(field: TitleField, csvValue: string): { value: string; source: FieldSource } {
    const csv = csvValue.trim().slice(0, 200);
    if (csv) return { value: csv, source: "csv" };
    if (!useDrawing) return { value: "", source: "" };
    const fromTitle = fromBag(input.tags, attributes, field);
    if (fromTitle) return { value: fromTitle, source: "title" };
    const fromProps = fromBag(input.tags, properties, field);
    if (fromProps) return { value: fromProps, source: "props" };
    return { value: "", source: "" };
  }
  const partNumber = pick("partNumber", input.csv.partNumber);
  const title = pick("title", input.csv.title);
  const description = pick("description", input.csv.description);
  const revision = pick("revision", input.csv.revision);
  const material = pick("material", input.csv.material);
  return {
    drawingNumber: partNumber.value,
    title: title.value,
    description: description.value,
    revision: revision.value,
    material: material.value,
    sources: {
      partNumber: partNumber.source,
      title: title.source,
      description: description.source,
      revision: revision.source,
      material: material.source,
    },
    titleBlock: input.titleBlock,
  };
}

/** A CSV property named Material or Matl. The column map already stored it on the row. */
export function materialFromProperties(properties: Record<string, string>): string {
  for (const [key, value] of Object.entries(properties)) {
    if (key.startsWith("_")) continue;
    const tag = normalizeTag(key);
    const text = value.trim().slice(0, 200);
    if (text && (tag === "MATERIAL" || tag === "MATL")) return text;
  }
  return "";
}

export function readImportMeta(raw: string): { sources: FieldSources; titleBlock: TitleBlockState; material: string } {
  const fallback = { sources: emptySources(), titleBlock: "" as TitleBlockState, material: "" };
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return fallback;
    const row = parsed as Record<string, unknown>;
    const sources = emptySources();
    const rawSources = row._sources;
    if (rawSources && typeof rawSources === "object" && !Array.isArray(rawSources)) {
      for (const field of TITLE_FIELDS) {
        const value = (rawSources as Record<string, unknown>)[field];
        sources[field] = value === "csv" || value === "title" || value === "props" ? value : "";
      }
    }
    const flag = row._titleBlock;
    const titleBlock: TitleBlockState =
      flag === "ok" || flag === "unavailable" || flag === "off" || flag === "skipped" ? flag : "";
    const material = typeof row._material === "string" ? row._material.slice(0, 200) : "";
    return { sources, titleBlock, material };
  } catch {
    return fallback;
  }
}

/** Shop properties for the revision row. Planning notes stay on the import file. */
export function publicProperties(raw: string): string {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return "{}";
    const out: Record<string, string> = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (key.startsWith("_") || typeof value !== "string" || !value) continue;
      out[key] = value;
    }
    return JSON.stringify(out);
  } catch {
    return "{}";
  }
}

