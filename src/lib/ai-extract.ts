/**
 * Local text extract. A PDF text layer is read here. OCRmyPDF stays on the lane.
 * pdf.js reads the underlying ArrayBuffer. A Node Buffer is often a view into a
 * larger pool, so a copy is required or the parse throws and used to be marked needs-OCR.
 */

export function pdfExtractBytes(bytes: Uint8Array): Uint8Array {
  return new Uint8Array(bytes);
}

export async function extractPdfText(bytes: Uint8Array): Promise<{ text: string; needsOcr: boolean }> {
  try {
    const { extractText } = await import("unpdf");
    const extracted = await extractText(pdfExtractBytes(bytes), { mergePages: false });
    const rows = Array.isArray(extracted.text) ? extracted.text : [String(extracted.text ?? "")];
    const text = rows.map((page) => String(page ?? "").trim()).filter(Boolean).join("\f");
    if (text.trim()) return { text, needsOcr: false };
    return { text: "", needsOcr: true };
  } catch (err) {
    const message = err instanceof Error ? err.message : "PDF text extraction failed";
    throw new Error(`Could not read the PDF text layer: ${message}`);
  }
}

const TARGET = 1000;
const MAX = 1200;
const OVERLAP = 160;

export type TextChunk = { text: string; start: number; end: number; page: number };

export function stripIndexedText(raw: string): string {
  return raw
    .replace(/\u0000/g, "")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/javascript:/gi, " ")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** About 800–1,200 characters, split on paragraphs, with a short overlap. */
export function chunkText(raw: string): TextChunk[] {
  const text = stripIndexedText(raw);
  if (!text) return [];
  const pages = text.split("\f");
  const out: TextChunk[] = [];
  let cursor = 0;
  for (let p = 0; p < pages.length; p++) {
    const page = pages[p] ?? "";
    const parts = page.split(/\n\n+/).map((part) => part.trim()).filter(Boolean);
    let buf = "";
    let bufStart = cursor;
    const flush = () => {
      const body = buf.trim();
      if (!body) return;
      const start = bufStart;
      const end = start + body.length;
      const prev = out[out.length - 1];
      const overlapped =
        prev && prev.page === p + 1 && prev.text.length > OVERLAP
          ? `${prev.text.slice(-OVERLAP)}\n${body}`
          : body;
      out.push({ text: overlapped.slice(0, MAX + OVERLAP), start, end, page: p + 1 });
      buf = "";
    };
    for (const part of parts) {
      const pieces = part.length > MAX ? hardSplit(part) : [part];
      for (const piece of pieces) {
        if (!buf) bufStart = cursor;
        const next = buf ? `${buf}\n\n${piece}` : piece;
        if (next.length > MAX && buf.length >= 700) {
          flush();
          buf = piece;
          bufStart = cursor;
        } else if (next.length > MAX) {
          flush();
          buf = piece;
          bufStart = cursor;
          flush();
        } else {
          buf = next;
        }
        cursor += piece.length + 2;
      }
    }
    flush();
    cursor += 1;
  }
  return out;
}

function hardSplit(part: string): string[] {
  const pieces: string[] = [];
  for (let i = 0; i < part.length; i += TARGET) pieces.push(part.slice(i, i + TARGET));
  return pieces;
}

export function cosine(a: number[], b: number[]): number {
  if (!a.length || a.length !== b.length) return -1;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i]! * b[i]!;
    na += a[i]! * a[i]!;
    nb += b[i]! * b[i]!;
  }
  if (na === 0 || nb === 0) return -1;
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}

/** Deterministic stand-in used by tests. Production calls Ollama `my-embedder`. */
export function hashEmbed(text: string, dim = 48): number[] {
  const v = new Array<number>(dim).fill(0);
  for (const raw of text.toLowerCase().split(/[^a-z0-9]+/)) {
    if (raw.length < 2) continue;
    let h = 2166136261;
    for (let i = 0; i < raw.length; i++) h = Math.imul(h ^ raw.charCodeAt(i), 16777619);
    const idx = Math.abs(h) % dim;
    v[idx] = (v[idx] ?? 0) + ((h & 1) === 0 ? 1 : -1);
  }
  return v;
}

export function vecLiteral(v: number[]): string {
  return `{${v.map((n) => (Number.isFinite(n) ? String(n) : "0")).join(",")}}`;
}

export function vecParse(raw: unknown): number[] {
  if (Array.isArray(raw)) return raw.map((n) => Number(n) || 0);
  if (raw instanceof Float64Array || raw instanceof Float32Array) {
    return Array.from(raw, (n) => n || 0);
  }
  if (typeof raw === "string") {
    return raw
      .replace(/[{}]/g, "")
      .split(",")
      .filter((part) => part.length > 0)
      .map((part) => Number(part) || 0);
  }
  return [];
}

function inflateRaw(slice: Uint8Array): Uint8Array {
  // A static node:zlib import crashes every page: the client route tree evaluates
  // this file through the document library. Inflate only runs on the server.
  if (typeof window !== "undefined") throw new Error("node:zlib is only available on the server.");
  const load = process.getBuiltinModule;
  if (typeof load !== "function") throw new Error("node:zlib is not available in this process.");
  const { inflateRawSync } = load("node:zlib") as typeof import("node:zlib");
  return new Uint8Array(inflateRawSync(slice));
}

export function zipEntry(buf: Uint8Array, wanted: string): Uint8Array | null {
  const b = Buffer.from(buf);
  let i = 0;
  while (i + 30 <= b.length) {
    if (b.readUInt32LE(i) !== 0x04034b50) {
      i += 1;
      continue;
    }
    const flags = b.readUInt16LE(i + 6);
    const method = b.readUInt16LE(i + 8);
    const compSize = b.readUInt32LE(i + 18);
    const nameLen = b.readUInt16LE(i + 26);
    const extraLen = b.readUInt16LE(i + 28);
    const name = b.subarray(i + 30, i + 30 + nameLen).toString("utf8");
    const dataStart = i + 30 + nameLen + extraLen;
    if ((flags & 0x8) !== 0) {
      i += 1;
      continue;
    }
    if (dataStart + compSize > b.length) return null;
    if (name === wanted) {
      const slice = b.subarray(dataStart, dataStart + compSize);
      if (method === 0) return new Uint8Array(slice);
      if (method === 8) return inflateRaw(slice);
      return null;
    }
    i = dataStart + compSize;
  }
  return null;
}

function xmlText(xml: string): string {
  return xml
    .replace(/<w:tab\/?>/g, "\t")
    .replace(/<\/w:p>/g, "\n")
    .replace(/<a:t[^>]*>/g, "")
    .replace(/<\/a:t>/g, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/[ \t]{2,}/g, " ");
}

/** Text, CSV, and Office XML. Null means the lane should try PDF or OCR. */
export function extractLocalText(filename: string, bytes: Uint8Array): { text: string; extractor: string } | null {
  const name = filename.toLowerCase();
  if (/\.(txt|csv|md|text)$/.test(name)) {
    return { text: stripIndexedText(Buffer.from(bytes).toString("utf8")), extractor: "plain" };
  }
  if (name.endsWith(".docx")) {
    const xml = zipEntry(bytes, "word/document.xml");
    if (!xml) return null;
    return { text: stripIndexedText(xmlText(Buffer.from(xml).toString("utf8"))), extractor: "ooxml-docx" };
  }
  if (name.endsWith(".xlsx")) {
    const xml = zipEntry(bytes, "xl/sharedStrings.xml");
    if (!xml) return null;
    return { text: stripIndexedText(xmlText(Buffer.from(xml).toString("utf8"))), extractor: "ooxml-xlsx" };
  }
  if (name.endsWith(".pptx")) {
    const parts: string[] = [];
    for (let n = 1; n <= 40; n++) {
      const xml = zipEntry(bytes, `ppt/slides/slide${n}.xml`);
      if (!xml) continue;
      parts.push(xmlText(Buffer.from(xml).toString("utf8")));
    }
    if (!parts.length) return null;
    return { text: stripIndexedText(parts.join("\n\n")), extractor: "ooxml-pptx" };
  }
  return null;
}
