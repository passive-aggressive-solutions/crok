/**
 * One commit request answers `{ done, phase }`. A missing answer, a closed
 * connection, or a network failure is a retry, not a crash. The cursor on the
 * server is what a later call resumes.
 */
import { isClientAbort } from "./client-abort.ts";

export type CommitStep = {
  done: boolean;
  phase: string;
  /** Batch status. Finished only when this is `committed`. */
  status?: string;
  assemblies?: number;
  parts?: number;
  lists?: number;
  offset?: number;
  total?: number;
  /** Rows of the current apply list already activated. */
  row?: number;
  proof?: { method?: unknown; spent?: unknown; action?: unknown; committed?: unknown } | null;
};

const COMMIT_PHASES = ["lists", "rows", "parts", "assemblies", "gvoss", "rates", "customers", "apply", "finish"];

/** Progress poll while a commit is in flight and the cursor has not moved. */
export const COMMIT_POLL_MS = 1500;
/** Commit fetches wait longer than the server apply budget so a slow slice can return. */
export const COMMIT_CLIENT_MS = 60_000;

/**
 * Zero when the commit advanced or finished. Otherwise one wait, so a status
 * check cannot spin. The caller only polls from the in-flight commit.
 */
export function commitPollDelayMs(
  prev: { phase?: string; offset?: number; row?: number } | null | undefined,
  next: { phase?: string; offset?: number; row?: number; done?: boolean } | null | undefined,
): number {
  if (!next?.phase || next.done) return 0;
  if (!prev?.phase) return 0;
  if (prev.phase !== next.phase) return 0;
  if ((prev.offset ?? 0) !== (next.offset ?? 0)) return 0;
  if ((prev.row ?? 0) !== (next.row ?? 0)) return 0;
  return COMMIT_POLL_MS;
}

/** 0–1 from the phase and the offset inside it. Null when the step has no measurable total. */
export function commitProgress(step: { phase?: string; offset?: number; total?: number; done?: boolean } | null | undefined): number | null {
  if (!step?.phase) return null;
  if (commitConfirmed(step) || step.phase === "finish" || step.phase === "committed") return 1;
  const index = COMMIT_PHASES.indexOf(step.phase);
  if (index < 0) return null;
  const span = 1 / (COMMIT_PHASES.length - 1);
  const total = Number(step.total);
  const offset = Number(step.offset);
  if (!Number.isFinite(total) || total <= 0 || !Number.isFinite(offset)) return null;
  const frac = Math.min(1, Math.max(0, offset / total));
  return Math.min(1, index * span + frac * span);
}

export function commitPhaseLabel(phase: string): string {
  if (phase === "lists" || phase === "rows") return "Price lists";
  if (phase === "parts") return "Parts";
  if (phase === "assemblies") return "Assemblies";
  if (phase === "gvoss") return "Assemblies";
  if (phase === "rates") return "Rates";
  if (phase === "customers") return "Customer prices";
  if (phase === "apply") return "Applying price lists";
  if (phase === "finish" || phase === "committed") return "Finishing";
  return phase;
}

function finiteCount(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return undefined;
  return Math.round(value);
}

export function commitStep(value: unknown): CommitStep | null {
  if (!value || typeof value !== "object") return null;
  const wrapped = value as { result?: unknown; data?: unknown };
  const rec = (wrapped.result && typeof wrapped.result === "object"
    ? wrapped.result
    : wrapped.data && typeof wrapped.data === "object" && !("done" in (value as object))
      ? wrapped.data
      : value) as {
      done?: unknown;
      phase?: unknown;
      status?: unknown;
      assemblies?: unknown;
      parts?: unknown;
      lists?: unknown;
      offset?: unknown;
      total?: unknown;
      row?: unknown;
      proof?: CommitStep["proof"];
    };
  if (typeof rec.done !== "boolean") return null;
  if (typeof rec.phase !== "string" || !rec.phase.trim()) return null;
  const step: CommitStep = { done: rec.done, phase: rec.phase.trim() };
  if (typeof rec.status === "string" && rec.status.trim()) step.status = rec.status.trim();
  const assemblies = finiteCount(rec.assemblies);
  const parts = finiteCount(rec.parts);
  const lists = finiteCount(rec.lists);
  const offset = finiteCount(rec.offset);
  const total = finiteCount(rec.total);
  const row = finiteCount(rec.row);
  if (assemblies != null) step.assemblies = assemblies;
  if (parts != null) step.parts = parts;
  if (lists != null) step.lists = lists;
  if (offset != null) step.offset = offset;
  if (total != null) step.total = total;
  if (row != null) step.row = row;
  if (rec.proof && typeof rec.proof === "object") step.proof = rec.proof;
  return step;
}

/** Assemblies in the commit reply. A missing count is 0, not the on-screen preview. */
export function committedAssemblyCount(step: { assemblies?: unknown } | null | undefined): number {
  const n = Number(step?.assemblies);
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.round(n);
}

export function commitRetryDelayMs(attempt: number): number {
  const n = Math.max(1, Math.trunc(attempt) || 1);
  return Math.min(8_000, 400 * 2 ** Math.min(n - 1, 5));
}

export function commitRetryable(err: unknown): boolean {
  if (isClientAbort(err)) return true;
  if (!err || typeof err !== "object") return false;
  const message = String((err as { message?: unknown }).message ?? "");
  return /network|failed to fetch|load failed|timeout|timed out|aborted|econnreset|socket|import did not answer/i.test(message);
}

export function commitFailureText(err: unknown): string {
  if (isClientAbort(err)) return "The connection closed before the import finished. Run it again to continue.";
  if (err instanceof Error && err.message.trim()) return err.message;
  return "The import did not answer. Run it again to continue.";
}

const MISSING = "The import did not answer. Run it again to continue.";

/**
 * The import is finished only when the server has committed the batch.
 * `done: true` while phase is still apply, or while status is still committing,
 * is not finished. `which` and `catalogAt` are not a done signal.
 */
export function commitConfirmed(step: { done?: boolean; phase?: string; status?: string } | null | undefined): boolean {
  if (!step || step.done !== true || step.status !== "committed") return false;
  return step.phase === "finish" || step.phase === "committed";
}

/** The commit loop can stop. Undone and discarded are terminal, but they are not a successful import. */
export function commitTerminal(step: { done?: boolean; phase?: string; status?: string } | null | undefined): boolean {
  if (commitConfirmed(step)) return true;
  return step?.done === true && (step.phase === "undone" || step.phase === "discarded");
}

/** Calls `pull` until the server says the batch is committed. Retries a dropped reply. */
export async function runCommitLoop(opts: {
  pull: () => Promise<unknown>;
  maxSteps?: number;
  maxRetries?: number;
  sleep?: (ms: number) => Promise<void>;
  onStep?: (step: CommitStep) => void;
}): Promise<CommitStep> {
  const maxSteps = opts.maxSteps ?? 200;
  const maxRetries = opts.maxRetries ?? 6;
  const sleep = opts.sleep ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)));
  let steps = 0;
  let retries = 0;
  let previous: CommitStep | null = null;
  while (steps < maxSteps) {
    let raw: unknown;
    try {
      raw = await opts.pull();
    } catch (err) {
      if (!commitRetryable(err) || retries >= maxRetries) throw new Error(commitFailureText(err));
      retries += 1;
      await sleep(commitRetryDelayMs(retries));
      continue;
    }
    const step = commitStep(raw);
    if (!step) {
      if (retries >= maxRetries) throw new Error(MISSING);
      retries += 1;
      await sleep(commitRetryDelayMs(retries));
      continue;
    }
    retries = 0;
    steps += 1;
    opts.onStep?.(step);
    if (commitTerminal(step)) return step;
    const delay = commitPollDelayMs(previous, step);
    previous = step;
    if (delay > 0) await sleep(delay);
  }
  throw new Error("The import stopped before it finished. Run it again to continue.");
}
