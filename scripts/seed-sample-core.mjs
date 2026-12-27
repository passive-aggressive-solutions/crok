/** Pure skip rules for `crok seed-sample`. No database. */

export const SAMPLE_EMAIL_SUFFIX = "@sample.invalid";

/**
 * What a re-run should do.
 * @param {{
 *   demoMode?: boolean,
 *   foreignUsers?: number,
 *   sampleUsers?: number,
 *   realOwnerCount?: number,
 *   ownerSeated?: boolean,
 * }} opts
 * @returns {{ action: "load" | "load-for-owner" | "adopt" | "skip", message?: string }}
 */
export function samplePlan(opts) {
  if (opts.demoMode) return { action: "skip", message: "skipped: demo mode loads its own sample company" };
  const foreign = opts.foreignUsers ?? 0;
  const sample = opts.sampleUsers ?? 0;
  const real = opts.realOwnerCount ?? 0;
  const seated = Boolean(opts.ownerSeated);
  if (sample > 0) {
    if (seated || real === 0) return { action: "skip", message: "skipped: the sample company is already loaded" };
    if (real === 1) return { action: "adopt" };
    return {
      action: "skip",
      message: "skipped: more than one real owner is stored. Seat one with: sudo crok admin adopt-sample --email <email> --confirm <email>",
    };
  }
  if (foreign === 0 && real === 0) return { action: "load" };
  if (real === 1 && foreign === 1) return { action: "load-for-owner" };
  return { action: "skip", message: "skipped: this database already has accounts that are not the sample company" };
}

/**
 * @param {{
 *   demoMode?: boolean,
 *   foreignUsers?: number,
 *   sampleUsers?: number,
 *   realOwnerCount?: number,
 *   ownerSeated?: boolean,
 * }} opts
 * @returns {string | null} a skip message, or null when the database should be seeded or adopted
 */
export function sampleSkipReason(opts) {
  const plan = samplePlan({
    ...opts,
    realOwnerCount: opts.realOwnerCount ?? ((opts.foreignUsers ?? 0) > 0 ? 99 : 0),
    ownerSeated: opts.ownerSeated ?? false,
  });
  return plan.action === "skip" ? plan.message ?? "skipped" : null;
}
