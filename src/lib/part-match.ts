/**
 * Part numbers match after uppercasing and removing whitespace and dashes
 * (hyphen, en dash, em dash, and the other horizontal dashes). Slashes and
 * dots stay, so ABC-1/2-R is not ABC-12-R and a 1.5 m cord is not a 15 m cord.
 * 1756-EN2T and 1756EN2T still match. The expression matches the index in
 * migrations/0191_part_match_key_v2.sql.
 *
 * POSIX [[:space:]] does not include NBSP. The extra characters are NBSP,
 * hyphen (U+2010), non-breaking hyphen, figure dash, en dash, em dash,
 * horizontal bar, and minus. The ASCII hyphen is last so it is not a range.
 */
export const PART_MATCH_PATTERN = "[[:space:]\u00a0\u2010\u2011\u2012\u2013\u2014\u2015\u2212-]";

/** SQL expression. `expr` is a column or a `$n` placeholder, never a value. */
export function partMatchExpr(expr: string): string {
  return `upper(regexp_replace(${expr}, '${PART_MATCH_PATTERN}', '', 'g'))`;
}

const PART_MATCH_STRIP = /[\s\u00a0\u2010\u2011\u2012\u2013\u2014\u2015\u2212-]/g;

export function partMatchKey(value: string | null | undefined): string {
  return String(value ?? "").toUpperCase().replace(PART_MATCH_STRIP, "");
}

export type PartCandidate = {
  id: number;
  partNumber: string;
  manufacturer: string;
  unitCost: number;
  listPrice?: number;
  isAssembly?: boolean;
  active?: boolean;
};

export type PartMatch =
  | { status: "none" }
  | { status: "one"; part: PartCandidate }
  | { status: "ambiguous"; parts: PartCandidate[] };

function priced(part: PartCandidate): boolean {
  return (Number(part.unitCost) || 0) > 0 || (Number(part.listPrice) || 0) > 0;
}

function sameName(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

/**
 * Plain parts only. Prefer an active row, then the same manufacturer, then a
 * priced row. One survivor is the match. Several survivors are ambiguous:
 * the import must not create another part.
 */
/** One pass over the catalog. Later lookups are the few rows that share a key. */
export function partMatchIndex(candidates: readonly PartCandidate[]): Map<string, PartCandidate[]> {
  const index = new Map<string, PartCandidate[]>();
  for (const row of candidates) {
    if (row.isAssembly) continue;
    const key = partMatchKey(row.partNumber);
    if (!key) continue;
    const list = index.get(key) ?? [];
    list.push(row);
    index.set(key, list);
  }
  return index;
}

export function chooseIndexedMatch(
  index: Map<string, PartCandidate[]>,
  wanted: { partNumber: string; manufacturer?: string },
): PartMatch {
  const key = partMatchKey(wanted.partNumber);
  if (!key) return { status: "none" };
  return choosePartMatch(index.get(key) ?? [], wanted);
}

export function choosePartMatch(
  candidates: readonly PartCandidate[],
  wanted: { partNumber: string; manufacturer?: string },
): PartMatch {
  const key = partMatchKey(wanted.partNumber);
  if (!key) return { status: "none" };
  let pool = candidates.filter((row) => !row.isAssembly && partMatchKey(row.partNumber) === key);
  const active = pool.filter((row) => row.active !== false);
  if (active.length) pool = active;
  if (!pool.length) return { status: "none" };
  if (pool.length === 1) return { status: "one", part: pool[0]! };
  const manufacturer = (wanted.manufacturer ?? "").trim();
  if (manufacturer) {
    const same = pool.filter((row) => sameName(row.manufacturer, manufacturer));
    if (same.length) pool = same;
  }
  if (pool.length === 1) return { status: "one", part: pool[0]! };
  const withPrice = pool.filter(priced);
  if (withPrice.length) pool = withPrice;
  if (pool.length === 1) return { status: "one", part: pool[0]! };
  return { status: "ambiguous", parts: pool };
}

export type DuplicatePart = PartCandidate & { description?: string };

export type DuplicateGroup = {
  key: string;
  parts: DuplicatePart[];
};

/** Active plain parts that share a match key. The priced row is listed first. */
export function duplicateGroups(parts: readonly DuplicatePart[]): DuplicateGroup[] {
  const groups = new Map<string, DuplicatePart[]>();
  for (const part of parts) {
    if (part.isAssembly || part.active === false) continue;
    const key = partMatchKey(part.partNumber);
    if (!key) continue;
    const list = groups.get(key) ?? [];
    list.push(part);
    groups.set(key, list);
  }
  const out: DuplicateGroup[] = [];
  for (const [key, list] of groups) {
    if (list.length < 2) continue;
    list.sort((a, b) => (priced(b) ? 1 : 0) - (priced(a) ? 1 : 0) || a.id - b.id);
    out.push({ key, parts: list });
  }
  out.sort((a, b) => a.key.localeCompare(b.key));
  return out;
}
