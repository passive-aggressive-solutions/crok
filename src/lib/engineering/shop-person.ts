/**
 * Company-scoped display names for Vault rows.
 * A raw user id never appears in the UI.
 */
import type { Sql } from "../db.ts";

const USER_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const UNKNOWN_PERSON = "a teammate";
export const UNKNOWN_USER = "Unknown user";

export function looksLikeUserId(value: string): boolean {
  return USER_ID.test(value.trim());
}

/** A safe label, or null when the text is empty or is itself a user id. */
export function shopPersonLabel(name: string | null | undefined): string | null {
  const clean = (name ?? "").trim().replace(/\s+/g, " ").slice(0, 80);
  if (!clean || looksLikeUserId(clean)) return null;
  return clean;
}

export async function loadShopPersonNames(
  sql: Sql,
  shopId: string,
  userIds: readonly (string | null | undefined)[],
): Promise<Map<string, string>> {
  const ids = [...new Set(userIds.map((id) => (id ?? "").trim()).filter(Boolean))];
  const names = new Map<string, string>();
  if (!ids.length) return names;
  const rows = await sql.query<{ user_id: string; name: string | null }>(
    `select e.user_id, e.name
       from employees e
      where e.shop_id = $1
        and e.user_id is not null
        and e.user_id <> ''
        and e.user_id = any($2::text[])`,
    [shopId, ids],
  );
  for (const row of rows) {
    const id = (row.user_id ?? "").trim();
    const label = shopPersonLabel(row.name);
    if (id && label) names.set(id, label);
  }
  return names;
}

export function personDisplayName(
  userId: string | null | undefined,
  names: ReadonlyMap<string, string>,
  unknown: string,
): string | null {
  const id = (userId ?? "").trim();
  if (!id) return null;
  return names.get(id) ?? unknown;
}

export function checkedOutByLabel(
  userId: string | null | undefined,
  names: ReadonlyMap<string, string>,
): string | null {
  return personDisplayName(userId, names, UNKNOWN_PERSON);
}

export function modifiedByLabel(
  userId: string | null | undefined,
  names: ReadonlyMap<string, string>,
): string | null {
  return personDisplayName(userId, names, UNKNOWN_USER);
}
