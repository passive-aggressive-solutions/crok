/**
 * Core Jobs permission. Pure, no I/O.
 *
 * Jobs (the projects table and its lines, change orders, schedules and attachments) used to be
 * gated only by the caller's Estimate access. Now:
 *  - Estimate module visible (production today): exactly the old check, the Estimate level.
 *    Estimates "adds on top" of Jobs, so nobody's access changes.
 *  - Estimate module hidden: the higher of the Jobs permission (job_permission, migrated from
 *    Estimate access in 0067) and the Job tab grant. Jobs keeps working without Estimates.
 * Scoping is unchanged (resolveEstimateScope): owner/developer full; view = shop rows read-only;
 * edit/admin = shop rows; none = only the caller's own rows. The shop always comes from the
 * caller's own employee row.
 */
import type { EstimateLevel } from "./estimate-scope-core.ts";

export type JobLevel = EstimateLevel;
const RANK: Record<JobLevel, number> = { none: 0, view: 1, edit: 2, admin: 3 };

export function asLevel(raw: unknown): JobLevel {
  const v = String(raw ?? "none");
  return (v in RANK ? v : "none") as JobLevel;
}

export function jobsLevel(opts: {
  estimateLevel: JobLevel;
  jobTabLevel: JobLevel;
  jobPermission: JobLevel | null;
  estimatesHidden: boolean;
}): JobLevel {
  if (!opts.estimatesHidden) return opts.estimateLevel; // old check, unchanged
  const own = opts.jobPermission ?? "none";
  return RANK[own] >= RANK[opts.jobTabLevel] ? own : opts.jobTabLevel;
}
