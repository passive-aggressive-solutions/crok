/** Queues the worker can run. Only workbook commit is wired in this phase. */
export const WORKER_QUEUES = {
  workbookCommit: "workbook-commit",
  proposalPdf: "proposal-pdf",
  ocr: "ocr",
  ai: "ai",
} as const;

export const WORKER_PULSE_NAME = "crok-worker";
export const WORKER_PULSE_FRESH_MS = 20_000;

export type WorkbookCommitJob = {
  batchId: number;
  shopId: string;
  userId: string;
  role: string;
  isOwner: boolean;
  grantId?: string;
};

/** The install asked for the worker. Unset keeps the web process. */
export function importWorkerRequested(flag: string | undefined): boolean {
  const raw = (flag ?? "").trim().toLowerCase();
  return raw === "1" || raw === "true" || raw === "on";
}

export function workerPulseFresh(seenAt: string | Date | null | undefined, now = Date.now(), freshMs = WORKER_PULSE_FRESH_MS): boolean {
  if (seenAt == null || seenAt === "") return false;
  const time = seenAt instanceof Date ? seenAt.getTime() : Date.parse(String(seenAt));
  if (!Number.isFinite(time)) return false;
  return now - time >= 0 && now - time <= freshMs;
}

/** A live worker takes the commit. Anything else stays in the web process. */
export function workbookCommitRoute(requested: boolean, fresh: boolean): "worker" | "process" {
  return requested && fresh ? "worker" : "process";
}
