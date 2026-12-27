/**
 * One estimating parse at a time, off the main thread.
 * Timeout and the worker heap cap are per parse. A third caller hears that
 * another workbook is being read.
 */
import { performance } from "node:perf_hooks";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { assemblyMissJournal, type EstimateModel, type EstimatingMapping, type EstimatingReview, type ExistingPart } from "./estimating-workbook-core.ts";
import { publicReadFailure, readFailureDetail, readFailureLine, readFailureRef } from "./estimating-read-log.ts";
import type { ParseDone, ParseJob, ParseProgressMsg, ParseTiming, ReviewDone } from "./estimating-workbook-parse-worker.ts";
import { ImportError } from "./shared-import-meta.ts";

const PARSE_HEAP_MB = 4096;
const MIN_HEAP_MB = 512;
const MAX_HEAP_MB = 6144;
const DEFAULT_TIMEOUT_MS = 120_000;
const BUSY = "Another workbook is being read. Try again in a moment.";
const SLOW = "That workbook took too long to read.";

export type ParseRequest = {
  bytes: Uint8Array;
  ext: "xlsx" | "xlsb";
  saved: Partial<EstimatingMapping> | null;
  existing: ExistingPart[];
  stallMs?: number;
};

export type ParseOutput = { gz: Uint8Array; model: EstimateModel; timing: ParseTiming };

let parseRuns = 0;
let reviewBuilds = 0;
let active = 0;
let queued = 0;
let chain: Promise<unknown> = Promise.resolve();

export function estimatingParseRuns(): number {
  return parseRuns;
}

export function resetEstimatingParseRuns(): void {
  parseRuns = 0;
}

/** How many review workers this process started. A cache hit does not count. */
export function estimatingReviewBuilds(): number {
  return reviewBuilds;
}

export function resetEstimatingReviewBuilds(): void {
  reviewBuilds = 0;
}

export function estimatingParseTimeoutMs(env: NodeJS.ProcessEnv = process.env): number {
  const raw = (env.CROK_ESTIMATING_PARSE_TIMEOUT_MS || "").trim();
  if (!raw) return DEFAULT_TIMEOUT_MS;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1000 || n > 600_000) return DEFAULT_TIMEOUT_MS;
  return n;
}

/** Old-generation cap for one parse. Unset or outside 512–6144 keeps 4096. */
export function estimatingParseHeapMb(env: NodeJS.ProcessEnv = process.env): number {
  const raw = (env.CROK_ESTIMATING_PARSE_HEAP_MB || "").trim();
  if (!raw) return PARSE_HEAP_MB;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < MIN_HEAP_MB || n > MAX_HEAP_MB) return PARSE_HEAP_MB;
  return n;
}

export function estimatingParseYoungMb(heapMb: number): number {
  return Math.min(256, Math.max(32, Math.floor(heapMb / 4)));
}

export function estimatingParseTimingEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = (env.CROK_ESTIMATING_PARSE_TIMING || "").trim().toLowerCase();
  return raw === "1" || raw === "true";
}

/** Counts and milliseconds only. No sheet names, cell text, or file names. */
export function estimatingParseTimingLine(timing: ParseTiming): string {
  const ms = (n: number) => String(Math.max(0, Math.round(n)));
  return `estimating parse read=${ms(timing.readMs)}ms sheets=${ms(timing.sheetsMs)}ms map=${ms(timing.mapMs)}ms model=${ms(timing.modelMs)}ms extract=${ms(timing.extractMs)}ms gzip=${ms(timing.gzipMs)}ms sheetCount=${Math.max(0, Math.round(timing.sheets))} cells=${Math.max(0, Math.round(timing.cells))}`;
}

const PARSE_STAGES = new Set(["read", "sheets", "map", "model", "extract", "gzip"]);

export type ParseProgress = {
  stage: string;
  sheetsDone: number;
  sheetsTotal: number;
  cells: number;
  elapsedMs: number;
  outcome?: "timeout" | "oom" | "error";
  /** Worker `process.memoryUsage().heapUsed`, in MB. */
  heapMb?: number;
};

/** One journal line. Counts, a stage name, and worker heap used. */
export function estimatingParseProgressLine(progress: ParseProgress): string {
  const stage = PARSE_STAGES.has(progress.stage) ? progress.stage : "read";
  const n = (value: number) => String(Math.max(0, Math.round(Number.isFinite(value) ? value : 0)));
  const heap = Number.isFinite(progress.heapMb) ? ` heapMb=${n(progress.heapMb ?? 0)}` : "";
  const outcome = progress.outcome === "timeout" || progress.outcome === "oom" || progress.outcome === "error" ? ` outcome=${progress.outcome}` : "";
  return `estimating parse stage=${stage} sheetsDone=${n(progress.sheetsDone)} sheetsTotal=${n(progress.sheetsTotal)} cells=${n(progress.cells)} elapsed=${n(progress.elapsedMs)}ms${heap}${outcome}`;
}

function workerLaunch(): { filename: string; execArgv: string[] } {
  const here = dirname(fileURLToPath(import.meta.url));
  const sourceBeside = join(here, "estimating-workbook-parse-worker.ts");
  if (existsSync(sourceBeside)) return { filename: sourceBeside, execArgv: ["--experimental-strip-types"] };
  const fromCwd = join(process.cwd(), "src/lib/estimating-workbook-parse-worker.ts");
  if (existsSync(fromCwd) && !here.includes(`${join(".output", "server")}`)) {
    return { filename: fromCwd, execArgv: ["--experimental-strip-types"] };
  }
  const bundled = [
    join(here, "estimating-parse-worker.mjs"),
    join(process.cwd(), ".output/server/estimating-parse-worker.mjs"),
  ];
  for (const file of bundled) {
    if (existsSync(file)) return { filename: file, execArgv: [] };
  }
  throw new ImportError("Could not read that workbook.");
}

function runWorker(input: ParseRequest, timeoutMs: number): Promise<ParseOutput> {
  parseRuns += 1;
  return new Promise((resolve, reject) => {
    void (async () => {
      const { Worker } = await import("node:worker_threads");
      let launch: { filename: string; execArgv: string[] };
      try {
        launch = workerLaunch();
      } catch (err) {
        reject(err instanceof ImportError ? err : new ImportError("Could not read that workbook."));
        return;
      }
      const job: ParseJob = {
        bytes: input.bytes,
        ext: input.ext,
        saved: input.saved,
        existing: input.existing,
        stallMs: input.stallMs,
      };
      const heapMb = estimatingParseHeapMb();
      const workerStarted = performance.now();
      const worker = new Worker(launch.filename, {
        execArgv: launch.execArgv,
        workerData: job,
        resourceLimits: {
          maxOldGenerationSizeMb: heapMb,
          maxYoungGenerationSizeMb: estimatingParseYoungMb(heapMb),
          stackSizeMb: 4,
        },
        stdout: true,
        stderr: true,
      });
      worker.stdout?.resume();
      worker.stderr?.resume();
      let settled = false;
      let lastProgress: ParseProgressMsg | null = null;
      const elapsedNow = () => Math.max(0, Math.round(performance.now() - workerStarted));
      const logOutcome = (outcome: "timeout" | "oom" | "error") => {
        console.info(
          estimatingParseProgressLine({
            stage: lastProgress?.stage ?? "read",
            sheetsDone: lastProgress?.sheetsDone ?? 0,
            sheetsTotal: lastProgress?.sheetsTotal ?? 0,
            cells: lastProgress?.cells ?? 0,
            elapsedMs: Math.max(lastProgress?.elapsedMs ?? 0, elapsedNow()),
            heapMb: Number.isFinite(lastProgress?.heapMb)
              ? lastProgress?.heapMb
              : Math.max(0, Math.round(process.memoryUsage().heapUsed / (1024 * 1024))),
            outcome,
          }),
        );
      };
      const fail = (
        message: string,
        outcome: "timeout" | "oom" | "error",
        err?: unknown,
      ) => {
        if (settled) return;
        const ref = readFailureRef();
        const detail = readFailureDetail(err ?? new Error(message));
        console.error(
          readFailureLine({
            ref,
            phase: lastProgress?.stage ?? "read",
            ext: input.ext,
            bytes: input.bytes.byteLength,
            chunks: 0,
            elapsedMs: elapsedNow(),
            sheetsDone: lastProgress?.sheetsDone ?? 0,
            name: detail.name,
            message: detail.message || message,
            stack: detail.stack,
            userId: "",
            companyId: "",
          }),
        );
        const wrapped = new ImportError(publicReadFailure(message, ref));
        wrapped.ref = ref;
        wrapped.detail = detail;
        finish(wrapped, undefined, outcome);
      };
      const finish = (err: ImportError | null, value: ParseOutput | undefined, outcome?: "timeout" | "oom" | "error") => {
        if (settled) return;
        settled = true;
        clearTimeout(stallTimer);
        clearTimeout(hardTimer);
        if (outcome) logOutcome(outcome);
        void worker.terminate();
        if (err) reject(err);
        else if (value) resolve(value);
      };
      // A sheet that is still being read resets this. Silence for the whole
      // window, or a hard ceiling, is the stop. A 459-tab book can outlast
      // one fixed window while it keeps reporting sheets.
      const hardMs = Math.max(timeoutMs, Math.min(600_000, timeoutMs * 10));
      let stallTimer = setTimeout(() => fail(SLOW, "timeout"), timeoutMs);
      const hardTimer = setTimeout(() => fail(SLOW, "timeout"), hardMs);
      const bumpStall = () => {
        if (settled) return;
        clearTimeout(stallTimer);
        stallTimer = setTimeout(() => fail(SLOW, "timeout"), timeoutMs);
      };
      worker.on("message", (msg: ParseDone | ParseProgressMsg) => {
        if (msg && "kind" in msg && msg.kind === "progress") {
          lastProgress = msg;
          bumpStall();
          console.info(estimatingParseProgressLine(msg));
          const miss = assemblyMissJournal(msg.miss);
          if (miss) console.info(miss);
          return;
        }
        if (!msg || !("ok" in msg) || msg.ok !== true) {
          const message = msg && "ok" in msg && msg.ok === false ? msg.message : "Could not read that workbook.";
          const detail = msg && "ok" in msg && msg.ok === false ? msg.detail : undefined;
          fail(message || "Could not read that workbook.", "error", detail ? Object.assign(new Error(detail.message), { name: detail.name, stack: detail.stack }) : undefined);
          return;
        }
        if (estimatingParseTimingEnabled()) console.info(estimatingParseTimingLine(msg.timing));
        finish(null, { gz: Uint8Array.from(msg.gz), model: msg.model, timing: msg.timing });
      });
      worker.once("error", (err: Error) => {
        const code = "code" in err ? String((err as { code?: unknown }).code ?? "") : "";
        if (code === "ERR_WORKER_OUT_OF_MEMORY") fail("That workbook is too large to import.", "oom", err);
        else fail("Could not read that workbook.", "error", err);
      });
      worker.once("exit", (code: number, signal: string | null) => {
        if (settled) return;
        if (signal) fail("That workbook is too large to import.", "oom", new Error(signal));
        else if (code && code !== 0) fail("Could not read that workbook.", "error", new Error(`worker exit ${code}`));
      });
    })();
  });
}

export function parseEstimatingOffThread(input: ParseRequest, timeoutMs = estimatingParseTimeoutMs()): Promise<ParseOutput> {
  if (active + queued >= 2) return Promise.reject(new ImportError(BUSY));
  queued += 1;
  const run = chain.then(async () => {
    queued -= 1;
    active += 1;
    try {
      return await runWorker(input, timeoutMs);
    } finally {
      active -= 1;
    }
  });
  chain = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

export type ReviewRequest = {
  gz: Uint8Array;
  mapping: EstimatingMapping;
  existing: ExistingPart[];
};

/**
 * Rebuild one staged workbook off the request thread.
 * Does not join the upload parse queue. The preview cache is what limits this to one build.
 */
export function reviewEstimatingOffThread(
  input: ReviewRequest,
  timeoutMs = estimatingParseTimeoutMs(),
): Promise<{ model: EstimateModel; review: EstimatingReview }> {
  reviewBuilds += 1;
  return new Promise((resolve, reject) => {
    void (async () => {
      const { Worker } = await import("node:worker_threads");
      let launch: { filename: string; execArgv: string[] };
      try {
        launch = workerLaunch();
      } catch (err) {
        reject(err instanceof ImportError ? err : new ImportError("Could not read that workbook."));
        return;
      }
      const heapMb = estimatingParseHeapMb();
      const worker = new Worker(launch.filename, {
        execArgv: launch.execArgv,
        resourceLimits: {
          maxOldGenerationSizeMb: heapMb,
          maxYoungGenerationSizeMb: estimatingParseYoungMb(heapMb),
          stackSizeMb: 4,
        },
        stdout: true,
        stderr: true,
      });
      worker.stdout?.resume();
      worker.stderr?.resume();
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const finish = (err: ImportError | null, value?: { model: EstimateModel; review: EstimatingReview }) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        void worker.terminate();
        if (err) reject(err);
        else if (value) resolve(value);
      };
      timer = setTimeout(() => finish(new ImportError(SLOW)), timeoutMs);
      worker.once("message", (msg: ReviewDone) => {
        if (!msg || msg.ok !== true) {
          const message = msg && msg.ok === false && msg.message ? msg.message : "Could not read that workbook.";
          finish(new ImportError(message));
          return;
        }
        finish(null, { model: msg.model, review: msg.review });
      });
      worker.once("error", () => finish(new ImportError("Could not read that workbook.")));
      worker.once("exit", (code: number) => {
        if (settled) return;
        if (code && code !== 0) finish(new ImportError("Could not read that workbook."));
      });
      const copy = new Uint8Array(input.gz.byteLength);
      copy.set(input.gz);
      worker.postMessage({ kind: "review", gz: copy, mapping: input.mapping, existing: input.existing }, [copy.buffer]);
    })();
  });
}
