/** Pure width math for the adjustable Jobs list / detail split. No DOM, so node:test can cover it. */
export const SPLIT_DEFAULT = 320; // matches the old fixed 20rem column
export const SPLIT_MIN = 220;
export const SPLIT_MAX_FRACTION = 0.6;
export const SPLIT_STEP = 16;
export const SPLIT_STEP_BIG = 64;

/** Largest allowed left width for a given container width (never below the min). */
export function splitMax(containerWidth: number): number {
  if (!Number.isFinite(containerWidth) || containerWidth <= 0) return Number.POSITIVE_INFINITY;
  return Math.max(SPLIT_MIN, Math.floor(containerWidth * SPLIT_MAX_FRACTION));
}

export function clampSplit(width: number, containerWidth: number): number {
  if (!Number.isFinite(width)) return Math.min(SPLIT_DEFAULT, splitMax(containerWidth));
  return Math.round(Math.min(splitMax(containerWidth), Math.max(SPLIT_MIN, width)));
}

/** Parse a stored width; anything junk falls back to the default. */
export function parseStoredSplit(raw: string | null | undefined): number {
  const n = Number(raw);
  return raw != null && raw !== "" && Number.isFinite(n) && n > 0 ? Math.round(n) : SPLIT_DEFAULT;
}

export function splitStorageKey(base: string, userId: number | string | null | undefined): string {
  return `${base}:${userId == null || userId === "" || userId === 0 ? "anon" : userId}`;
}

/** Keyboard resize: returns the new width, or null when the key is not ours. */
export function splitKeyStep(
  key: string,
  shift: boolean,
  width: number,
  containerWidth: number,
): number | null {
  const step = shift ? SPLIT_STEP_BIG : SPLIT_STEP;
  switch (key) {
    case "ArrowLeft":
      return clampSplit(width - step, containerWidth);
    case "ArrowRight":
      return clampSplit(width + step, containerWidth);
    case "Home":
      return clampSplit(SPLIT_MIN, containerWidth);
    case "End":
      {
      const max = splitMax(containerWidth);
      return Number.isFinite(max) ? max : width;
    }
    case "Enter":
      return clampSplit(SPLIT_DEFAULT, containerWidth);
    default:
      return null;
  }
}
