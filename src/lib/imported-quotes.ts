/**
 * Excel sometimes stores the quotes that wrapped a cell as part of the text.
 * The pair can span lines and paragraphs: an opening quote at the start of
 * the first paragraph, a closing quote at the end of a later paragraph, and
 * an extra closing quote at the end of another paragraph. An inch mark such
 * as 1'-7" and a quote inside a word stay.
 */

function inchAtEnd(body: string): boolean {
  if (!body.endsWith('"')) return false;
  const before = body.at(-2);
  return before != null && /\d/.test(before);
}

/** One line. A cell quote sits at the start or the end, not inside the words. */
function stripLine(line: string): string {
  const match = /^(\s*)([\s\S]*?)(\s*)$/.exec(line);
  if (!match) return line;
  const lead = match[1] ?? "";
  let body = match[2] ?? "";
  const trail = match[3] ?? "";
  if (body.length >= 2 && body.startsWith('"') && body.endsWith('"') && !inchAtEnd(body)) {
    body = body.slice(1, -1);
  } else {
    if (body.startsWith('"')) body = body.slice(1);
    if (body.endsWith('"') && !inchAtEnd(body) && !body.endsWith('""')) body = body.slice(0, -1);
  }
  return lead + body.replace(/""/g, '"') + trail;
}

/** Drop cell-wrapping quotes. Inch marks and quotes inside a sentence stay. */
export function stripWrappingQuotes(value: string): string {
  const text = String(value ?? "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  if (!text.includes('"')) return text;
  return text.split("\n").map(stripLine).join("\n");
}
