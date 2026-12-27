/**
 * dxf-viewer throws away a whole drawing when one entity fails to parse.
 * LibreDWG still writes that entity: a stale ATTRIB, a point with no Y, a bad hatch.
 * Keep every record that parses on its own, and drop the rest.
 * The scene builder then draws what is left.
 */
import DxfParser from "dxf-viewer/src/parser/DxfParser.js";
import { placeModelInPaper } from "./dxf-paper.ts";

export type SanitizedDxf = { ok: boolean; text: string; skipped: number };

type Pair = { code: string; value: string };
type Part = { kind: "raw"; pairs: Pair[] } | { kind: "section"; name: string; pairs: Pair[] };

const MIN_HEADER: Pair[] = [
  { code: "0", value: "SECTION" },
  { code: "2", value: "HEADER" },
  { code: "9", value: "$ACADVER" },
  { code: "1", value: "AC1015" },
  { code: "0", value: "ENDSEC" },
];

function codeOf(pair: Pair): string {
  return pair.code.trim();
}

function valueOf(pair: Pair): string {
  return pair.value.trim();
}

function formatPairs(pairs: Pair[]): string {
  return `${pairs.map((pair) => `${pair.code}\n${pair.value}`).join("\n")}\n`;
}

function documentParses(text: string): boolean {
  try {
    const parsed = new DxfParser().parseSync(text);
    return Boolean(parsed && typeof parsed === "object");
  } catch {
    return false;
  }
}

function linesOf(text: string): string[] {
  const lines = text.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
  if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  return lines;
}

function pairsFrom(lines: string[]): Pair[] | null {
  if (lines.length % 2 !== 0) return null;
  const pairs: Pair[] = [];
  for (let i = 0; i < lines.length; i += 2) {
    const code = lines[i] ?? "";
    if (!/^\s*-?\d+\s*$/.test(code)) return null;
    pairs.push({ code, value: lines[i + 1] ?? "" });
  }
  return pairs;
}

/** Drop a line that split a group, then pair again. A value that is only digits can still mis-pair. */
function repairLines(lines: string[]): string[] {
  const out: string[] = [];
  let expectCode = true;
  for (const line of lines) {
    const isCode = /^\s*-?\d+\s*$/.test(line);
    if (expectCode) {
      if (!isCode) continue;
      out.push(line);
      expectCode = false;
    } else {
      out.push(line);
      expectCode = true;
    }
  }
  if (!expectCode) out.pop();
  return out;
}

function entityEnd(body: Pair[], start: number): number {
  const type = valueOf(body[start]!);
  let j = start + 1;
  const advance = () => {
    while (j < body.length && codeOf(body[j]!) !== "0") j += 1;
  };
  advance();
  if (type !== "POLYLINE") return j;
  while (j < body.length && codeOf(body[j]!) === "0") {
    const next = valueOf(body[j]!);
    if (next !== "VERTEX" && next !== "SEQEND") break;
    j += 1;
    advance();
    if (next === "SEQEND") break;
  }
  return j;
}

function entityParses(chunk: Pair[]): boolean {
  const doc = formatPairs([
    ...MIN_HEADER,
    { code: "0", value: "SECTION" },
    { code: "2", value: "ENTITIES" },
    ...chunk,
    { code: "0", value: "ENDSEC" },
    { code: "0", value: "EOF" },
  ]);
  return documentParses(doc);
}

function filterBody(body: Pair[]): { body: Pair[]; skipped: number } {
  const out: Pair[] = [];
  let skipped = 0;
  let i = 0;
  while (i < body.length) {
    const pair = body[i]!;
    if (codeOf(pair) !== "0") {
      out.push(pair);
      i += 1;
      continue;
    }
    const marker = valueOf(pair);
    if (marker === "ENDSEC" || marker === "ENDBLK" || marker === "EOF" || marker === "SECTION") {
      out.push(pair);
      i += 1;
      continue;
    }
    const end = entityEnd(body, i);
    const chunk = body.slice(i, end);
    if (entityParses(chunk)) out.push(...chunk);
    else skipped += 1;
    i = end;
  }
  return { body: out, skipped };
}

function partsOf(pairs: Pair[]): Part[] {
  const parts: Part[] = [];
  let i = 0;
  while (i < pairs.length) {
    const pair = pairs[i]!;
    const next = pairs[i + 1];
    if (codeOf(pair) === "0" && valueOf(pair) === "SECTION" && next && codeOf(next) === "2") {
      let j = i + 2;
      while (j < pairs.length && !(codeOf(pairs[j]!) === "0" && valueOf(pairs[j]!) === "ENDSEC")) j += 1;
      const end = j < pairs.length ? j + 1 : j;
      parts.push({ kind: "section", name: valueOf(next), pairs: pairs.slice(i, end) });
      i = end;
      continue;
    }
    const raw: Pair[] = [];
    while (i < pairs.length) {
      const current = pairs[i]!;
      const following = pairs[i + 1];
      if (codeOf(current) === "0" && valueOf(current) === "SECTION" && following && codeOf(following) === "2") break;
      raw.push(current);
      i += 1;
    }
    if (raw.length) parts.push({ kind: "raw", pairs: raw });
  }
  return parts;
}

function sectionBody(section: Pair[]): Pair[] {
  if (section.length < 3) return [];
  const end = codeOf(section[section.length - 1]!) === "0" && valueOf(section[section.length - 1]!) === "ENDSEC" ? section.length - 1 : section.length;
  return section.slice(2, end);
}

function wrapSection(name: string, body: Pair[]): Pair[] {
  return [
    { code: "0", value: "SECTION" },
    { code: "2", value: name },
    ...body,
    { code: "0", value: "ENDSEC" },
  ];
}

function headerParses(section: Pair[]): boolean {
  return documentParses(formatPairs([...section, { code: "0", value: "EOF" }]));
}

function assemble(parts: Part[]): string {
  const pairs: Pair[] = [];
  for (const part of parts) {
    if (part.kind === "raw") {
      for (const pair of part.pairs) {
        if (codeOf(pair) === "0" && valueOf(pair) === "EOF") continue;
        pairs.push(pair);
      }
      continue;
    }
    pairs.push(...part.pairs);
  }
  pairs.push({ code: "0", value: "EOF" });
  return formatPairs(pairs);
}

function withMinimalHeader(parts: Part[]): Part[] {
  let replaced = false;
  const next = parts.flatMap((part) => {
    if (part.kind === "section" && part.name === "HEADER") {
      replaced = true;
      return [{ kind: "section" as const, name: "HEADER", pairs: MIN_HEADER }];
    }
    if (part.kind === "section" && (part.name === "TABLES" || part.name === "OBJECTS" || part.name === "CLASSES")) return [];
    return [part];
  });
  if (!replaced) next.unshift({ kind: "section", name: "HEADER", pairs: MIN_HEADER });
  return next;
}

/**
 * LibreDWG 0.13 writes a layer's group 62 color as a negative index even when the layer is on,
 * and it sets group 70 bit 1 (frozen) on layers the drawing still shows.
 * The viewer treats a negative color as "off" and drops a frozen layer.
 * A file that is not from LibreDWG keeps a negative color and a frozen bit, which really do mean off.
 */
function correctLibredwgLayers(source: string): string {
  const lines = linesOf(source);
  const pairs = pairsFrom(lines);
  if (!pairs) return source;
  if (!pairs.some((pair) => codeOf(pair) === "999" && valueOf(pair).startsWith("LibreDWG"))) return source;
  let inLayer = false;
  let changed = false;
  const next = pairs.map((pair) => {
    if (codeOf(pair) === "0") {
      inLayer = valueOf(pair) === "LAYER";
      return pair;
    }
    if (!inLayer) return pair;
    if (codeOf(pair) === "62") {
      const color = Number(valueOf(pair));
      if (!Number.isFinite(color) || color >= 0) return pair;
      changed = true;
      return { code: pair.code, value: String(Math.abs(color)) };
    }
    if (codeOf(pair) === "70") {
      const flags = Number(valueOf(pair));
      if (!Number.isFinite(flags) || (flags & 1) === 0) return pair;
      changed = true;
      return { code: pair.code, value: String(flags & ~1) };
    }
    return pair;
  });
  return changed ? formatPairs(next) : source;
}

function ready(text: string, skipped: number): SanitizedDxf {
  return { ok: true, text: placeModelInPaper(text), skipped };
}

export function sanitizeDxfForViewer(source: string): SanitizedDxf {
  const corrected = correctLibredwgLayers(source);
  if (documentParses(corrected)) return ready(corrected, 0);
  let lines = linesOf(source);
  let pairs = pairsFrom(lines);
  if (!pairs) {
    lines = repairLines(lines);
    pairs = pairsFrom(lines);
  }
  if (!pairs) return { ok: false, text: source, skipped: 0 };

  let skipped = 0;
  const parts = partsOf(pairs).map((part) => {
    if (part.kind !== "section") return part;
    if (part.name === "HEADER") {
      if (headerParses(part.pairs)) return part;
      return { kind: "section" as const, name: "HEADER", pairs: MIN_HEADER };
    }
    if (part.name !== "ENTITIES" && part.name !== "BLOCKS") return part;
    const filtered = filterBody(sectionBody(part.pairs));
    skipped += filtered.skipped;
    return { kind: "section" as const, name: part.name, pairs: wrapSection(part.name, filtered.body) };
  });

  const rebuilt = assemble(parts);
  if (documentParses(rebuilt)) return ready(rebuilt, skipped);
  const plain = assemble(withMinimalHeader(parts));
  if (documentParses(plain)) return ready(plain, skipped);
  return { ok: false, text: plain, skipped };
}
