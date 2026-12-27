/**
 * Reports and payroll still run inside the request. They use the long
 * statement-timeout pool (default 120s, CROK_DB_LONG_STATEMENT_TIMEOUT_MS)
 * so they are not cut off by the 30s main pool.
 *
 * They are not on the job queue yet. When one moves, enqueue it with
 * enqueueJob from job-queue.ts, put shopId on the payload, and keep the same
 * shop checks the request handler already does. Do not give the worker a
 * client-supplied user id.
 */
import { getLongSql } from "@/lib/db";

export const LONG_JOB_KINDS = ["report", "payroll"] as const;

export function longJobSql(): ReturnType<typeof getLongSql> {
  return getLongSql();
}
