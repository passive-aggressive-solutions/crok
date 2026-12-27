/**
 * Roll-up state for the company output cards.
 * Stored per user in localStorage. Missing or junk storage means every card is open.
 */

export const PID_CARDS = [
  "status",
  "graph",
  "drivers",
  "tuning",
  "whatif",
  "changelog",
  "people-note",
  "people-grid",
  "people-score",
] as const;

export type PidCardId = (typeof PID_CARDS)[number];

const KNOWN = new Set<string>(PID_CARDS);

export function pidCardStorageKey(userId: string): string {
  return `crok.pid-cockpit.cards:${userId}`;
}

export function cardBodyId(id: PidCardId): string {
  return `pid-card-body-${id}`;
}

export function isPidCardId(id: string): id is PidCardId {
  return KNOWN.has(id);
}

/** Known card ids, in screen order. Anything else is dropped. */
export function normalizeCollapsed(ids: readonly string[]): PidCardId[] {
  const have = new Set(ids);
  return PID_CARDS.filter((id) => have.has(id));
}

export function parseCollapsedCards(raw: string | null | undefined): PidCardId[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const ids = parsed.filter((id): id is string => typeof id === "string");
    return normalizeCollapsed(ids);
  } catch {
    return [];
  }
}

export function cardIsOpen(collapsed: readonly string[], id: PidCardId): boolean {
  return !collapsed.includes(id);
}

export function toggleCollapsedCard(collapsed: readonly string[], id: PidCardId): PidCardId[] {
  const next = collapsed.includes(id) ? collapsed.filter((row) => row !== id) : [...collapsed, id];
  return normalizeCollapsed(next);
}

/** Writes this user's collapsed ids. An empty list removes the key so the default stays expanded. */
export function persistCollapsedCards(
  store: Pick<Storage, "setItem" | "removeItem">,
  userId: string,
  collapsed: readonly string[],
): PidCardId[] {
  const next = normalizeCollapsed(collapsed);
  const key = pidCardStorageKey(userId);
  if (next.length === 0) store.removeItem(key);
  else store.setItem(key, JSON.stringify(next));
  return next;
}
