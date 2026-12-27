/** Hold this long before a direction or trigger repeats. */
export const REPEAT_DELAY_MS = 400;
/** Gap between repeats after the first hold delay. */
export const REPEAT_EVERY_MS = 140;
/** Hold A this long on a line to duplicate instead of activating. */
export const LONG_PRESS_MS = 480;

export type PressEdge = "down" | "repeat" | "long" | "release-short";

/**
 * One button, one frame. `defer` waits for release (A): a short press
 * reports on the way up, and a long hold reports once at the threshold.
 * Repeat actions report on the way down, then again while held.
 */
export function pressEdge(input: {
  wasDown: boolean;
  down: boolean;
  heldMs: number;
  sinceFireMs: number;
  longSent: boolean;
  repeat: boolean;
  defer: boolean;
}): PressEdge | null {
  const { wasDown, down, heldMs, sinceFireMs, longSent, repeat, defer } = input;
  if (!wasDown && down) return defer ? null : "down";
  if (wasDown && down && defer && !longSent && heldMs >= LONG_PRESS_MS) return "long";
  if (wasDown && !down && defer && !longSent) return "release-short";
  if (wasDown && down && repeat && !defer && heldMs >= REPEAT_DELAY_MS && sinceFireMs >= REPEAT_EVERY_MS) {
    return "repeat";
  }
  return null;
}
