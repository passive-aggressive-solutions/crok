/**
 * Codes on a tab list (Labor, Equipment, and the rest).
 * A blank code gets the next free one for that shop and tab.
 * Two rows in the same shop and tab cannot share a code.
 */

export function codePrefix(section: string): string {
  return (section.replace(/[^A-Za-z]/g, "").slice(0, 3) || "ITM").toUpperCase();
}

export function tabCodeKey(code: string): string {
  return code.trim().toUpperCase();
}

export function nextTabCode(section: string, taken: string[]): string {
  const prefix = codePrefix(section);
  const used = new Set(taken.map(tabCodeKey).filter(Boolean));
  for (let n = 1; n < 100000; n += 1) {
    const code = `${prefix}-${String(n).padStart(3, "0")}`;
    if (!used.has(code)) return code;
  }
  return `${prefix}-${taken.length + 1}`;
}

export function resolveTabCode(input: {
  section: string;
  code: string;
  taken: { id: number; code: string }[];
  selfId?: number;
}): { code: string } | { error: string } {
  const typed = input.code.trim();
  const others = input.taken.filter((row) => row.id !== input.selfId);
  if (!typed) return { code: nextTabCode(input.section, others.map((row) => row.code)) };
  const key = tabCodeKey(typed);
  if (others.some((row) => tabCodeKey(row.code) === key)) {
    return { error: `${input.section} already has code ${typed}.` };
  }
  return { code: typed };
}

/** Keep the earliest row's code. Later duplicates in the same shop and tab get a new one. */
export function repairDuplicateTabCodes(
  rows: { id: number; userId: string; section: string; code: string }[],
): { id: number; code: string }[] {
  const sorted = [...rows].sort((a, b) => a.id - b.id);
  const seen = new Map<string, Set<string>>();
  const changes: { id: number; code: string }[] = [];
  for (const row of sorted) {
    const key = tabCodeKey(row.code);
    if (!key) continue;
    const bucket = `${row.userId}\n${row.section}`;
    const used = seen.get(bucket) ?? new Set<string>();
    seen.set(bucket, used);
    if (!used.has(key)) {
      used.add(key);
      continue;
    }
    const code = nextTabCode(row.section, [...used]);
    used.add(tabCodeKey(code));
    changes.push({ id: row.id, code });
  }
  return changes;
}

/** The rate for the row the person picked. Codes can collide; the id cannot. */
export function tabItemById<T extends { id: number }>(items: T[], id: number | null | undefined): T | null {
  if (id == null || !Number.isFinite(id)) return null;
  return items.find((item) => item.id === id) ?? null;
}
