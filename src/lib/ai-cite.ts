/** Citations stored inside a sealed assistant message. The audit log never sees them. */

export type AiCitation = {
  n: number;
  documentId: number;
  chunkId: number;
  filename: string;
  page: number;
  folderPath: string;
};

const MARK = "\u0001crok1";

/** Model and backend that produced this answer. Stored with the sealed text, not in the audit words. */
export type AnswerReceipt = {
  modelId: string;
  backend: "local" | "grok";
};

/** A picture or video job this answer started. The bytes live in My Files; this is only the job id. */
export type AnswerStudio = { jobId: string; kind: "image" | "video" };

const JOB_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function cleanStudio(rows: unknown): AnswerStudio[] {
  if (!Array.isArray(rows)) return [];
  const out: AnswerStudio[] = [];
  for (const row of rows) {
    if (!row || typeof row !== "object") continue;
    const r = row as { jobId?: unknown; kind?: unknown };
    if (typeof r.jobId !== "string" || !JOB_ID.test(r.jobId)) continue;
    if (r.kind !== "image" && r.kind !== "video") continue;
    out.push({ jobId: r.jobId, kind: r.kind });
  }
  return out.slice(0, 4);
}

export function packAnswer(
  text: string,
  citations: AiCitation[],
  receipt?: AnswerReceipt | null,
  studio?: readonly AnswerStudio[] | null,
): string {
  const modelId = receipt?.modelId.trim() ?? "";
  const backend = receipt?.backend === "grok" || receipt?.backend === "local" ? receipt.backend : null;
  const jobs = cleanStudio(studio ?? []);
  if (!citations.length && !(modelId && backend) && !jobs.length) return text;
  return MARK + JSON.stringify({
    text,
    citations,
    ...(modelId && backend ? { modelId, backend } : {}),
    ...(jobs.length ? { studio: jobs } : {}),
  });
}

export function unpackAnswer(raw: string): {
  text: string;
  citations: AiCitation[];
  modelId: string | null;
  backend: "local" | "grok" | null;
  studio: AnswerStudio[];
} {
  const empty = { text: raw, citations: [] as AiCitation[], modelId: null, backend: null, studio: [] as AnswerStudio[] };
  if (!raw.startsWith(MARK)) return empty;
  try {
    const o = JSON.parse(raw.slice(MARK.length)) as { text?: unknown; citations?: unknown; modelId?: unknown; backend?: unknown; studio?: unknown };
    if (typeof o.text !== "string" || !Array.isArray(o.citations)) return empty;
    const citations: AiCitation[] = [];
    for (const row of o.citations) {
      if (!row || typeof row !== "object") continue;
      const c = row as Partial<AiCitation>;
      if (typeof c.filename !== "string" || typeof c.n !== "number") continue;
      citations.push({
        n: c.n,
        documentId: Number(c.documentId) || 0,
        chunkId: Number(c.chunkId) || 0,
        filename: c.filename,
        page: Number(c.page) || 0,
        folderPath: typeof c.folderPath === "string" ? c.folderPath : "",
      });
    }
    const modelId = typeof o.modelId === "string" && o.modelId.trim() ? o.modelId.trim() : null;
    const backend = o.backend === "grok" || o.backend === "local" ? o.backend : null;
    return { text: o.text, citations, modelId, backend: modelId ? backend : null, studio: cleanStudio(o.studio) };
  } catch {
    return empty;
  }
}
