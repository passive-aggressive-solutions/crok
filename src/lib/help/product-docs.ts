/**
 * In-app help pages. The words live in docs/*.md. The server bundle inlines
 * those files, and the .deb also copies them next to the app so a runtime
 * read of docs/ still finds them.
 */
import { chunkText, stripIndexedText } from "../ai-extract.ts";
import { helpDocTitle } from "./help-markdown.ts";

export type HelpDoc = {
  id: string;
  /** Basename of the single source file under docs/. */
  file: string;
};

export const HELP_DOCS: readonly HelpDoc[] = [
  { id: "estimate-builder-walkthrough", file: "estimate-builder-walkthrough.md" },
  { id: "manufacturing-helper", file: "manufacturing-helper.md" },
];

/** How many chunks of one product doc the helper keeps. Three cut the manufacturing helper off. */
export const HELP_CHUNKS_PER_DOC = 24;

/** Repo path. The package installs the same relative path under /opt/crok/app. */
export function helpDocRepoPath(doc: HelpDoc): string {
  return `docs/${doc.file}`;
}

export type HelpIndexChunk = {
  source: "doc";
  sourceKey: string;
  title: string;
  body: string;
  screenId: string;
  audience: "any" | "owner";
};

/** Same slice the helper uses for a product doc. */
export function helpDocChunks(file: string, raw: string): HelpIndexChunk[] {
  const doc = HELP_DOCS.find((row) => row.file === file);
  if (!doc) return [];
  const text = stripIndexedText(raw);
  if (!text) return [];
  return chunkText(text)
    .slice(0, HELP_CHUNKS_PER_DOC)
    .filter((part) => part.text.trim())
    .map((part) => ({
      source: "doc" as const,
      sourceKey: doc.file,
      title: helpDocTitle(doc.file, raw),
      body: part.text,
      screenId: "",
      audience: "any" as const,
    }));
}

/**
 * Disk chunks win when the file was already read. The inlined copy fills a
 * package whose working directory has no docs folder.
 */
export function withBundledHelp<T extends { sourceKey: string }>(
  chunks: readonly T[],
  bundled: Readonly<Record<string, string>>,
): Array<T | HelpIndexChunk> {
  const have = new Set(chunks.map((chunk) => chunk.sourceKey));
  const extra: HelpIndexChunk[] = [];
  for (const doc of HELP_DOCS) {
    if (have.has(doc.file)) continue;
    const raw = bundled[doc.file];
    if (!raw?.trim()) continue;
    extra.push(...helpDocChunks(doc.file, raw));
  }
  return [...chunks, ...extra];
}
