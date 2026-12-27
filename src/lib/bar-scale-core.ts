/**
 * Stepped scales for the Diagnostics > Cluster guest CPU bars.
 *
 * the owner, 3:05 PM ET: most containers run at 5% or less, so a 0–100% bar looks empty. Each bar
 * uses the smallest fixed scale in [1, 5, 10, 20, 50, 100]% that holds its value, with a small
 * "0–5%" label so the scale is never ambiguous.
 * the owner, 3:07 PM ET: "The can smart flip. we just done want them toggling". So the scale may
 * change on its own when the value really moves, but it must not bounce between two scales:
 * it steps up at once when the value passes the scale, and steps down only after the value has
 * stayed under the next-lower scale for SCALE_STEP_DOWN_POLLS consecutive polls.
 *
 * Pure: no React, no timers. The caller advances the state once per poll.
 */

export const BAR_SCALES = [1, 5, 10, 20, 50, 100] as const;
export type BarScale = (typeof BAR_SCALES)[number];

/** Consecutive polls under the next-lower scale before a bar steps down (8 s polls ≈ 40 s). */
export const SCALE_STEP_DOWN_POLLS = 5;

export type BarScaleState = {
  scale: BarScale;
  /** Consecutive polls whose value fits under the next-lower scale. */
  belowPolls: number;
  /** Id of the last poll applied (e.g. react-query dataUpdatedAt). Repeat polls are ignored. */
  lastPollId: number | null;
};

/** Smallest fixed scale that holds the value. Non-finite or negative values count as 0. */
export function smallestScaleFor(valuePct: number): BarScale {
  const v = Number.isFinite(valuePct) ? Math.max(0, valuePct) : 0;
  for (const s of BAR_SCALES) if (v <= s) return s;
  return 100;
}

/** The fixed scale one step below `scale` (the smallest scale is its own lower bound). */
export function nextLowerScale(scale: BarScale): BarScale {
  const i = BAR_SCALES.indexOf(scale);
  return BAR_SCALES[Math.max(0, i - 1)];
}

/**
 * Advance one bar's scale for a new reading.
 * - First reading: start on the smallest scale that holds it.
 * - Value above the current scale: step up at once to the smallest scale that holds it.
 * - Value under the next-lower scale: count the poll; after SCALE_STEP_DOWN_POLLS in a row,
 *   step down one scale (and start counting again for the scale below that).
 * - Anything else (inside the current scale, above the next-lower one): reset the count.
 * The same pollId twice (re-render, Strict Mode) changes nothing.
 */
export function advanceBarScale(
  prev: BarScaleState | null,
  valuePct: number,
  pollId: number | null = null,
): BarScaleState {
  const wanted = smallestScaleFor(valuePct);
  if (prev == null) return { scale: wanted, belowPolls: 0, lastPollId: pollId };
  if (pollId != null && prev.lastPollId === pollId) return prev;
  if (wanted > prev.scale) return { scale: wanted, belowPolls: 0, lastPollId: pollId };
  const lower = nextLowerScale(prev.scale);
  const v = Number.isFinite(valuePct) ? Math.max(0, valuePct) : 0;
  // Already on the smallest scale, or the value still sits above the next-lower scale.
  if (lower === prev.scale || v > lower) return { scale: prev.scale, belowPolls: 0, lastPollId: pollId };
  const below = prev.belowPolls + 1;
  if (below < SCALE_STEP_DOWN_POLLS) return { scale: prev.scale, belowPolls: below, lastPollId: pollId };
  return { scale: lower, belowPolls: 0, lastPollId: pollId };
}

/** Bar fill width, 0–100, for a value on a given scale. */
export function barFillPct(valuePct: number, scale: number): number {
  if (!Number.isFinite(valuePct) || !(scale > 0)) return 0;
  return Math.min(100, Math.max(0, (valuePct / scale) * 100));
}

/** "0–5%" (en dash). */
export function barScaleLabel(scale: number): string {
  return `0–${scale}%`;
}
