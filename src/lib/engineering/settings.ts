/** Vault setting bounds. The migration stores the same numbers. */

/** Null checkout expiry means Off. */
export const CHECKOUT_DEFAULT_SECONDS = 7 * 24 * 60 * 60;
export const CHECKOUT_MIN_SECONDS = 60 * 60;
export const CHECKOUT_MAX_SECONDS = 90 * 24 * 60 * 60;

export const RETENTION_MODES = ["keep_all", "draft_prune", "keep_last_n", "years_after_close"] as const;
export type RetentionMode = (typeof RETENTION_MODES)[number];

export const RETENTION_DEFAULT: RetentionMode = "keep_all";
export const DRAFT_PRUNE_DAYS_DEFAULT = 90;
export const KEEP_LAST_N_DEFAULT = 3;
export const YEARS_AFTER_CLOSE_DEFAULT = 7;

/** 100 MB. A shop setting may raise this up to the hard cap. */
export const DRAWING_MAX_BYTES_DEFAULT = 100 * 1024 * 1024;
/** 2 GB. Larger values are refused even if a row says otherwise. */
export const DRAWING_MAX_BYTES_CAP = 2 * 1024 * 1024 * 1024;

/** The size cap a store or check-in enforces. Missing and out-of-range values use the default, never past the cap. */
export function drawingMaxBytes(stored: number | null | undefined): number {
  if (stored == null || !Number.isInteger(stored) || stored < 1) return DRAWING_MAX_BYTES_DEFAULT;
  return Math.min(stored, DRAWING_MAX_BYTES_CAP);
}

/** Off, or a whole number of seconds from 1 hour through 90 days. */
export function checkoutExpiryAllowed(seconds: number | null): boolean {
  if (seconds === null) return true;
  return Number.isInteger(seconds) && seconds >= CHECKOUT_MIN_SECONDS && seconds <= CHECKOUT_MAX_SECONDS;
}
