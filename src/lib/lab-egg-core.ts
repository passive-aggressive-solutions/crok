/** Easter egg click counter. Pure, so node --test can import it. */

/** Shared timing for the hidden hotspot. */
export const EGG_TIMING = {
  /** Clicks needed. */
  clicks: 5,
  /** All of them must fall within this many ms of the first click. */
  totalWindowMs: 8000,
  /** A pause longer than this between clicks starts the count over. */
  idleResetMs: 2500,
} as const;

/**
 * Record one click at `now` (ms). The count starts over when the previous click is more than idleResetMs ago,
 * or when the clicks so far began more than totalWindowMs ago. `fired` is true on the click that completes the
 * pattern, and the list starts over so the next clicks are counted fresh.
 */
export function pushEggClick(times: readonly number[], now: number): { times: number[]; fired: boolean } {
  const last = times[times.length - 1];
  const first = times[0];
  const stale =
    last === undefined ||
    first === undefined ||
    now - last > EGG_TIMING.idleResetMs ||
    now - first > EGG_TIMING.totalWindowMs ||
    now < last;
  const recent = stale ? [now] : [...times, now];
  if (recent.length >= EGG_TIMING.clicks) return { times: [], fired: true };
  return { times: recent, fired: false };
}
