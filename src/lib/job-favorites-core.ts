/**
 * Per-person favorite jobs. Stored on user_home_prefs.layout under jobFavorites.
 * No new column. The homepage save copies this key back.
 */

export const JOB_FAVORITES_KEY = "jobFavorites";
export const JOB_FAVORITE_MAX = 200;

export function parseJobFavorites(raw: unknown): number[] {
  const list = Array.isArray(raw) ? raw : [];
  const out: number[] = [];
  for (const item of list) {
    const id = typeof item === "number" ? item : Number(item);
    if (!Number.isInteger(id) || id <= 0 || out.includes(id)) continue;
    out.push(id);
    if (out.length >= JOB_FAVORITE_MAX) break;
  }
  return out;
}

export function toggleJobFavorite(favorites: readonly number[], jobId: number, on?: boolean): number[] {
  const id = Number(jobId);
  if (!Number.isInteger(id) || id <= 0) return parseJobFavorites(favorites);
  const cur = parseJobFavorites(favorites);
  const has = cur.includes(id);
  const next = on == null ? !has : on;
  if (next && has) return cur;
  if (!next) return cur.filter((item) => item !== id);
  return [id, ...cur].slice(0, JOB_FAVORITE_MAX);
}

/** Favorites first, in the saved order. Everyone else keeps the list order. */
export function sortByFavorite<T extends { id: number }>(rows: readonly T[], favorites: readonly number[]): T[] {
  const rank = new Map(parseJobFavorites(favorites).map((id, index) => [id, index]));
  return rows
    .map((row, index) => ({ row, index, rank: rank.has(row.id) ? rank.get(row.id)! : Number.MAX_SAFE_INTEGER }))
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .map((item) => item.row);
}
