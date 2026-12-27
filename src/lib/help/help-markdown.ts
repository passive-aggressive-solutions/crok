/** Plain blocks for an in-app help page. The wording stays in the markdown file. */

export type HelpBlock =
  | { kind: "h1"; text: string }
  | { kind: "h2"; text: string }
  | { kind: "p"; text: string }
  | { kind: "ul"; items: string[] };

/** Headings, paragraphs, and single-level lists. Other lines stay as paragraphs. */
export function helpBlocks(markdown: string): HelpBlock[] {
  const blocks: HelpBlock[] = [];
  let para: string[] = [];
  let list: string[] = [];

  function flushPara(): void {
    if (!para.length) return;
    blocks.push({ kind: "p", text: para.join(" ") });
    para = [];
  }

  function flushList(): void {
    if (!list.length) return;
    blocks.push({ kind: "ul", items: list });
    list = [];
  }

  for (const rawLine of markdown.replaceAll("\r\n", "\n").split("\n")) {
    const line = rawLine.trim();
    if (!line) {
      flushPara();
      flushList();
      continue;
    }
    if (line.startsWith("## ")) {
      flushPara();
      flushList();
      blocks.push({ kind: "h2", text: line.slice(3).trim() });
      continue;
    }
    if (line.startsWith("# ")) {
      flushPara();
      flushList();
      blocks.push({ kind: "h1", text: line.slice(2).trim() });
      continue;
    }
    if (line.startsWith("- ")) {
      flushPara();
      list.push(line.slice(2).trim());
      continue;
    }
    flushList();
    para.push(line);
  }
  flushPara();
  flushList();
  return blocks;
}

/** Title from the first heading, otherwise the file name. */
export function helpDocTitle(file: string, markdown: string): string {
  const heading = helpBlocks(markdown).find((block) => block.kind === "h1");
  if (heading && heading.kind === "h1" && heading.text) return heading.text;
  return file.replace(/\.md$/, "");
}
