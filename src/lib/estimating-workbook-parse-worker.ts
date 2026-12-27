/**
 * One estimating parse. Spawned with node:worker_threads so SheetJS does not
 * run on the server event loop. The message is the gzipped extract and the model.
 * Cell text is not written to stdout.
 */
import { performance } from "node:perf_hooks";
import { parentPort, workerData } from "node:worker_threads";
import { applyTemplate, assemblyMissText, buildEstimate, suggestMapping, type EstimateModel, type EstimatingMapping, type EstimatingReview, type ExistingPart } from "./estimating-workbook-core.ts";
import { extractWorkbook, gzipExtract } from "./estimating-workbook-extract.ts";
import { readEstimatingFile, type ReadTiming } from "./estimating-workbook-read.ts";
import { modelFromExtractGzip } from "./estimating-workbook-review.ts";
import { readFailureDetail } from "./estimating-read-log.ts";
import { ImportError } from "./shared-import-meta.ts";

export type ParseJob = {
  bytes: Uint8Array;
  ext: "xlsx" | "xlsb";
  saved: Partial<EstimatingMapping> | null;
  existing: ExistingPart[];
  stallMs?: number;
};

/** Gzip of the sealed extract, already decrypted. The secret stays on the parent. */
export type ReviewJob = {
  kind: "review";
  gz: Uint8Array;
  mapping: EstimatingMapping;
  existing: ExistingPart[];
};

export type ReviewDone =
  | { ok: true; model: EstimateModel; review: EstimatingReview }
  | { ok: false; message: string };

export function isReviewJob(data: unknown): data is ReviewJob {
  if (!data || typeof data !== "object") return false;
  const row = data as { kind?: unknown; gz?: unknown; mapping?: unknown; existing?: unknown };
  return row.kind === "review" && row.gz instanceof Uint8Array && !!row.mapping && Array.isArray(row.existing);
}

export type ParseTiming = ReadTiming & {
  mapMs: number;
  modelMs: number;
  extractMs: number;
  gzipMs: number;
  sheets: number;
};

export type ParseDone =
  | { ok: true; gz: Uint8Array; model: EstimateModel; timing: ParseTiming }
  | { ok: false; message: string; detail?: { name: string; message: string; stack: string } };

/** Counts only. The parent writes this to the service journal. */
export type ParseProgressMsg = {
  kind: "progress";
  stage: "read" | "sheets" | "map" | "model" | "extract" | "gzip";
  sheetsDone: number;
  sheetsTotal: number;
  cells: number;
  elapsedMs: number;
  heapMb: number;
  /** Sanitized unrecognized-formula histogram. Present on the finished model line. */
  miss?: string;
};

const SAFE = new Set([
  "Could not read that workbook.",
  "That workbook is too large to import.",
  "File storage isn't set up.",
  "Re-upload or Discard.",
]);
const PROGRESS_SHEETS = 8;
const PROGRESS_MS = 5_000;

function heapUsedMb(): number {
  return Math.max(0, Math.round(process.memoryUsage().heapUsed / (1024 * 1024)));
}

function poster(port: { postMessage(msg: ParseProgressMsg): void } | null, started: number) {
  let lastAt = -PROGRESS_MS;
  let lastDone = -PROGRESS_SHEETS;
  let lastStage = "";
  return (stage: ParseProgressMsg["stage"], sheetsDone: number, sheetsTotal: number, cells: number, force: boolean, miss?: string) => {
    const elapsedMs = Math.max(0, Math.round(performance.now() - started));
    const boundary = force || stage !== lastStage;
    if (!boundary && elapsedMs - lastAt < PROGRESS_MS && sheetsDone - lastDone < PROGRESS_SHEETS) return;
    lastAt = elapsedMs;
    lastDone = sheetsDone;
    lastStage = stage;
    port?.postMessage({ kind: "progress", stage, sheetsDone, sheetsTotal, cells, elapsedMs, heapMb: heapUsedMb(), ...(miss ? { miss } : {}) });
  };
}

async function run(job: ParseJob, port: { postMessage(msg: ParseProgressMsg): void } | null): Promise<ParseDone> {
  const started = performance.now();
  const post = poster(port, started);
  post("read", 0, 0, 0, true);
  const stall = Number(job.stallMs) || 0;
  if (stall > 0) await new Promise((resolve) => setTimeout(resolve, Math.min(stall, 30_000)));
  try {
    const read: ReadTiming = { readMs: 0, sheetsMs: 0, cells: 0 };
    const book = await readEstimatingFile(job.bytes, job.ext === "xlsb" ? "xlsb" : "xlsx", read, (sheetsDone, sheetsTotal, cells) => {
      post("read", sheetsDone, sheetsTotal, cells, sheetsDone === 0 || sheetsDone === sheetsTotal);
    });
    job.bytes = new Uint8Array(0);
    const sheets = book.sheets.length;
    post("sheets", sheets, sheets, read.cells, true);
    let mark = performance.now();
    const mapping = job.saved ? applyTemplate(book, job.saved) : suggestMapping(book);
    job.saved = null;
    const mapMs = performance.now() - mark;
    post("map", sheets, sheets, read.cells, true);
    mark = performance.now();
    post("model", sheets, sheets, read.cells, true);
    const model = buildEstimate(book, mapping, Array.isArray(job.existing) ? job.existing : []);
    job.existing = [];
    const modelMs = performance.now() - mark;
    post("model", sheets, sheets, read.cells, true, assemblyMissText(model.counts.assemblyMiss));
    mark = performance.now();
    post("extract", sheets, sheets, read.cells, true);
    const extracted = extractWorkbook(book);
    book.sheets.length = 0;
    const extractMs = performance.now() - mark;
    post("extract", sheets, sheets, read.cells, true);
    mark = performance.now();
    post("gzip", sheets, sheets, read.cells, true);
    const gz = await gzipExtract(extracted);
    const timing: ParseTiming = {
      readMs: read.readMs,
      sheetsMs: read.sheetsMs,
      cells: read.cells,
      mapMs,
      modelMs,
      extractMs,
      gzipMs: performance.now() - mark,
      sheets,
    };
    post("gzip", sheets, sheets, read.cells, true);
    return { ok: true, gz, model, timing };
  } catch (err) {
    const message = err instanceof ImportError && SAFE.has(err.message) ? err.message : "Could not read that workbook.";
    return { ok: false, message, detail: readFailureDetail(err) };
  }
}

function reviewMessage(err: unknown): string {
  const message = err instanceof Error ? err.message : "";
  return SAFE.has(message) ? message : "Could not read that workbook.";
}

function runReview(job: ReviewJob): ReviewDone {
  try {
    const built = modelFromExtractGzip(job.gz, job.mapping, Array.isArray(job.existing) ? job.existing : []);
    job.gz = new Uint8Array(0);
    job.existing = [];
    return { ok: true, model: built.model, review: built.review };
  } catch (err) {
    return { ok: false, message: reviewMessage(err) };
  }
}

const port = parentPort;
if (port && workerData && !isReviewJob(workerData)) {
  void run(workerData as ParseJob, port)
    .then((result) => port.postMessage(result))
    .catch(() => port.postMessage({ ok: false, message: "Could not read that workbook." } satisfies ParseDone));
} else if (port) {
  port.once("message", (data: unknown) => {
    if (!isReviewJob(data)) {
      port.postMessage({ ok: false, message: "Could not read that workbook." } satisfies ReviewDone);
      return;
    }
    try {
      port.postMessage(runReview(data));
    } catch {
      port.postMessage({ ok: false, message: "Could not read that workbook." } satisfies ReviewDone);
    }
  });
}
