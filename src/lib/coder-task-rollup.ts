/**
 * Roll up failed and cancelled coder jobs in Deploys -> Developer -> Tasks history.
 *
 * Pure presentation helpers: nothing here deletes, hides permanently, or changes
 * stored jobs. Consecutive failed/cancelled jobs collapse into one summary row
 * that can be expanded in place, and the filter pills narrow the same list.
 */

export type CoderTaskFilter = "all" | "passed" | "failed";

export type CoderTaskLike = {
  id: string;
  status: string;
  createdAt: string;
  finishedAt: string | null;
};

export type CoderTaskRollup<T extends CoderTaskLike> = {
  kind: "rollup";
  /** Stable key: the id of the newest job in the run. */
  key: string;
  jobs: T[];
  failed: number;
  cancelled: number;
  /** Newest and oldest stamps in the run (finished time, falling back to created time). */
  newestAt: string;
  oldestAt: string;
};

export type CoderTaskRow<T extends CoderTaskLike> =
  { kind: "job"; key: string; job: T } | CoderTaskRollup<T>;

/** Failed and cancelled jobs are the ones that get rolled up. */
export function isRolledUpCoderStatus(status: string): boolean {
  return status === "failed" || status === "cancelled";
}

export function coderJobStamp(job: CoderTaskLike): string {
  return job.finishedAt || job.createdAt;
}

export function countCoderTasks(jobs: readonly CoderTaskLike[]): {
  all: number;
  passed: number;
  failed: number;
} {
  let passed = 0;
  let failed = 0;
  for (const job of jobs) {
    if (job.status === "succeeded") passed += 1;
    else if (isRolledUpCoderStatus(job.status)) failed += 1;
  }
  return { all: jobs.length, passed, failed };
}

export function filterCoderTasks<T extends CoderTaskLike>(
  jobs: readonly T[],
  filter: CoderTaskFilter,
): T[] {
  if (filter === "passed") return jobs.filter((job) => job.status === "succeeded");
  if (filter === "failed") return jobs.filter((job) => isRolledUpCoderStatus(job.status));
  return [...jobs];
}

/**
 * Build the rows for the history list, keeping the input order (newest first).
 *
 * - "all": every run of 1+ consecutive failed/cancelled jobs becomes one rollup
 *   row; passed jobs and any other status stay as single rows.
 * - "passed": only passed jobs, never rolled up.
 * - "failed": only failed/cancelled jobs, each shown on its own row so the
 *   failure history can be read directly.
 */
export function rollupFailedCoderTasks<T extends CoderTaskLike>(
  jobs: readonly T[],
  filter: CoderTaskFilter = "all",
): CoderTaskRow<T>[] {
  const shown = filterCoderTasks(jobs, filter);
  if (filter !== "all") {
    return shown.map((job) => ({ kind: "job" as const, key: job.id, job }));
  }
  const rows: CoderTaskRow<T>[] = [];
  let run: T[] = [];
  const flush = () => {
    if (!run.length) return;
    const failed = run.filter((job) => job.status === "failed").length;
    const cancelled = run.filter((job) => job.status === "cancelled").length;
    rows.push({
      kind: "rollup",
      key: run[0].id,
      jobs: run,
      failed,
      cancelled,
      newestAt: coderJobStamp(run[0]),
      oldestAt: coderJobStamp(run[run.length - 1]),
    });
    run = [];
  };
  for (const job of shown) {
    if (isRolledUpCoderStatus(job.status)) {
      run.push(job);
    } else {
      flush();
      rows.push({ kind: "job", key: job.id, job });
    }
  }
  flush();
  return rows;
}

/** "1 failed", "3 failed · 1 cancelled", "2 cancelled". */
export function rollupCountLabel(group: { failed: number; cancelled: number }): string {
  const parts: string[] = [];
  if (group.failed) parts.push(`${group.failed} failed`);
  if (group.cancelled) parts.push(`${group.cancelled} cancelled`);
  return parts.join(" · ") || "0 failed";
}

/** Number of rollup rows in a row list. */
export function countRollupRows<T extends CoderTaskLike>(rows: readonly CoderTaskRow<T>[]): number {
  return rows.filter((row) => row.kind === "rollup").length;
}
