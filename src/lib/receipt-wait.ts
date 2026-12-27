/**
 * Receipt waiting room: maps real document status to what the user sees while
 * a receipt is uploaded, waits in line and gets read. Pure functions only, so
 * the copy and step logic are unit tested (receipt-wait.test.ts).
 *
 * Status truth (src/lib/ingest.ts): queued -> ocr -> extracted. The reader
 * pulls text, totals and the job in one pass, so "Reading receipt",
 * "Pulling out totals" and "Matching to job" light up together while a
 * receipt is in `ocr`. Nothing here invents progress.
 */

export type WaitPhase = "uploading" | "queued" | "retrying" | "reading" | "ready" | "failed";

export type StepState = "done" | "active" | "todo" | "failed";

export const WAIT_STEPS = [
  "Uploading",
  "Queued",
  "Reading receipt",
  "Pulling out totals",
  "Matching to job",
  "Done",
] as const;

export type WaitInput = {
  /** Document status from listDocuments, or "uploading" for the local file still in flight. */
  status: string;
  /** Times the reader failed and put it back in line (0 when unknown). */
  readErrors?: number;
  /** Server summary on the facts JSON; "Could not read ..." marks a give-up. */
  summary?: string;
  /** A manual "Read" / "Try again" for this receipt failed in this session. */
  readFailed?: boolean;
};

const GAVE_UP = /^could not read\b/i;

export function waitPhase(input: WaitInput): WaitPhase {
  if (input.readFailed) return "failed";
  switch (input.status) {
    case "uploading":
      return "uploading";
    case "queued":
      return (input.readErrors ?? 0) > 0 ? "retrying" : "queued";
    case "ocr":
      return "reading";
    case "extracted":
    case "posted":
      return GAVE_UP.test((input.summary ?? "").trim()) ? "failed" : "ready";
    case "rejected":
      return "failed";
    default:
      return "queued";
  }
}

export function isWaiting(phase: WaitPhase): boolean {
  return phase === "uploading" || phase === "queued" || phase === "retrying" || phase === "reading";
}

/** One state per WAIT_STEPS entry. */
export function stepStates(phase: WaitPhase): StepState[] {
  const n = WAIT_STEPS.length;
  const fill = (doneUpTo: number, active: number[], failedAt = -1): StepState[] =>
    Array.from({ length: n }, (_, i) => {
      if (i === failedAt) return "failed";
      if (i < doneUpTo) return "done";
      if (active.includes(i)) return "active";
      return "todo";
    });
  switch (phase) {
    case "uploading":
      return fill(0, [0]);
    case "queued":
    case "retrying":
      return fill(1, [1]);
    case "reading":
      return fill(2, [2, 3, 4]);
    case "ready":
      return fill(n, []);
    case "failed":
      return fill(2, [], 2);
  }
}

/** Short, stable status for screen readers (aria-live). Changes only when the real status does. */
export function statusLabel(phase: WaitPhase): string {
  switch (phase) {
    case "uploading":
      return "Uploading";
    case "queued":
      return "In line";
    case "retrying":
      return "Back in line for a second read";
    case "reading":
      return "Reading receipt";
    case "ready":
      return "Read and ready to accept";
    case "failed":
      return "Could not read this receipt";
  }
}

export const WAIT_MESSAGES: Record<WaitPhase, readonly string[]> = {
  uploading: [
    "Sending your receipt securely.",
    "Packing it up carefully.",
    "Almost there. Hang tight.",
  ],
  queued: [
    "Your receipt is in line. We'll take it from here.",
    "You can keep working. It stays in line if you leave.",
    "Saving you the data entry, one receipt at a time.",
    "Nothing to do here. We'll call you when it's read.",
  ],
  retrying: [
    "The first read was fuzzy. Taking a second, closer look.",
    "Smoothing out the wrinkles and trying again.",
    "Still in line. Second reads are usually the charm.",
  ],
  reading: [
    "Reading the fine print so you don't have to.",
    "Pulling out the vendor, date and total.",
    "Checking the math on the tax and the total.",
    "Matching this expense to the job.",
    "Almost done. Lining up the numbers for you.",
  ],
  ready: ["All set. Give it a quick look and accept."],
  failed: ["This one fought back. Try again, or type the total from the photo."],
};

/** Rotating message: advances every `everyMs`, offset per receipt so cards don't flip in lockstep. */
export function waitMessage(phase: WaitPhase, elapsedMs: number, seed = 0, everyMs = 4500): string {
  const list = WAIT_MESSAGES[phase];
  const step = Math.max(0, Math.floor(elapsedMs / everyMs));
  const i = (step + Math.abs(Math.trunc(seed))) % list.length;
  return list[i]!;
}

/** "You're next" / "1 ahead of you" / "3 ahead of you"; null when the server did not say. */
export function queueLine(ahead: number | null | undefined): string | null {
  if (ahead == null || !Number.isFinite(ahead) || ahead < 0) return null;
  const n = Math.floor(ahead);
  if (n === 0) return "You're next";
  return `${n} ahead of you`;
}

/** 0:07, 2:41, 1:03:09. Negative (clock skew) clamps to 0:00. */
export function formatElapsed(ms: number): string {
  const total = Math.max(0, Math.floor((Number.isFinite(ms) ? ms : 0) / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const ss = String(s).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}

/** Extra reassurance once a wait runs long. */
export function slowHint(phase: WaitPhase, elapsedMs: number): string | null {
  if ((phase === "queued" || phase === "retrying") && elapsedMs > 3 * 60_000) {
    return "The readers are busy right now. It's safe to leave; your spot is saved.";
  }
  if (phase === "reading" && elapsedMs > 90_000) {
    return "Long or faint receipt. Still on it.";
  }
  return null;
}
