/**
 * Pure visibility, sharing, and rating rules for globe favorites.
 * Shared across company hosts (company + personal favorites) and personal hosts.
 */
import type { FavoriteAccess, FavoriteVisibility, RatingRow, RatingSummary } from "./types.ts";

export const SHARED_WITH_MAX = 50;
export const SHARED_ID_MAX = 200;

/** Anything but the exact word "personal" is a company favorite, the default. */
export function cleanVisibility(value: unknown): FavoriteVisibility {
  return value === "personal" ? "personal" : "company";
}

/** A text[] read back as its Postgres literal, for drivers that do not parse arrays. */
function parsePgArray(text: string): string[] {
  const body = text.trim();
  if (!body.startsWith("{") || !body.endsWith("}")) return [];
  const inner = body.slice(1, -1);
  if (!inner) return [];
  const out: string[] = [];
  let cur = "";
  let quoted = false;
  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i]!;
    if (ch === "\\" && i + 1 < inner.length) {
      cur += inner[i + 1];
      i += 1;
    } else if (ch === '"') quoted = !quoted;
    else if (ch === "," && !quoted) {
      out.push(cur);
      cur = "";
    } else cur += ch;
  }
  out.push(cur);
  return out;
}

/**
 * A share list as stored: user ids only, trimmed, no blanks, no duplicates,
 * never the creator (who always sees their own), at most SHARED_WITH_MAX.
 */
export function normalizeSharedWith(raw: unknown, createdBy: string): string[] {
  const list = Array.isArray(raw) ? raw : typeof raw === "string" ? parsePgArray(raw) : [];
  const creator = String(createdBy ?? "").trim();
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of list) {
    if (typeof item !== "string") continue;
    const id = item.trim();
    if (!id || id === creator || seen.has(id) || id.length > SHARED_ID_MAX) continue;
    seen.add(id);
    out.push(id);
    if (out.length >= SHARED_WITH_MAX) break;
  }
  return out;
}

/**
 * Who may see a favorite.
 * - company: everyone in the scope.
 * - personal: the person who added it, and the people in its share list. Nobody
 *   else, moderators included, so a personal place stays private.
 */
export function canSeeFavorite(userId: string, fav: FavoriteAccess): boolean {
  if (fav.visibility !== "personal") return true;
  if (!userId) return false;
  return userId === fav.createdBy || fav.sharedWith.includes(userId);
}

/** Filter a list of favorites to those visible to the given user id. */
export function filterVisibleFavorites<T extends FavoriteAccess>(favorites: readonly T[], userId: string): T[] {
  return favorites.filter((fav) => canSeeFavorite(userId, fav));
}

/** Whole stars from 1 to 5, or null. */
export function cleanStars(value: unknown): number | null {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isInteger(n) || n < 1 || n > 5) return null;
  return n;
}

/**
 * Average of every valid rating, rounded to one decimal place. One rating
 * per person counts: if a list ever holds two for the same person, the later
 * one (by updatedAt) wins.
 */
export function summarizeRatings(rows: readonly RatingRow[], me?: string): RatingSummary {
  const latest = new Map<string, RatingRow>();
  for (const row of rows) {
    if (cleanStars(row.stars) == null || !row.userId) continue;
    const prior = latest.get(row.userId);
    if (!prior || String(row.updatedAt ?? "") >= String(prior.updatedAt ?? "")) latest.set(row.userId, row);
  }
  if (!latest.size) return { average: null, count: 0, mine: null };
  let sum = 0;
  let mine: number | null = null;
  for (const row of latest.values()) {
    sum += row.stars;
    if (me && row.userId === me) mine = row.stars;
  }
  return { average: Math.round((sum / latest.size) * 10) / 10, count: latest.size, mine };
}
