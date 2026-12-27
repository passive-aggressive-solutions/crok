/**
 * Shop passkey rules at sign-in. A missing table or column does not block password.
 * The session cookie stays signed by the existing auth setup. This file does not mint one.
 */
import { passkeySignInOffer, type PasskeyCounts } from "./passkey-policy-core.ts";

type Sql = { query<T>(text: string, params?: unknown[]): Promise<T[]> };

type CountRow = { passkeys: number; require_passkeys: boolean; passkey_only?: boolean; has_password?: boolean };

const COUNTS = `select
         (select count(*)::int from shop_mfa_passkey k where k.user_id = u.id) as passkeys,
         coalesce((
           select p.require_passkeys from shop_auth_policy p
           join employees e on e.shop_id = p.shop_id
           where e.user_id = u.id
           limit 1
         ), false) as require_passkeys`;

/** Passkey-only switch and stored password (0282). Read separately so an older schema still answers. */
const EXTRA = `select
         coalesce((
           select p.passkey_only from shop_auth_policy p
           join employees e on e.shop_id = p.shop_id
           where e.user_id = u.id
           limit 1
         ), false) as passkey_only,
         exists (
           select 1 from account a
           where a."userId" = u.id and a."providerId" = 'credential' and coalesce(a.password, '') <> ''
         ) as has_password
       from "user" u`;

async function readCounts(sql: Sql, where: string, value: string): Promise<PasskeyCounts | null> {
  let row: CountRow | undefined;
  try {
    const rows = await sql.query<CountRow>(`${COUNTS} from "user" u where ${where} limit 1`, [value]);
    row = rows[0];
  } catch {
    return null;
  }
  if (!row) return { passkeys: 0, companyRequires: false };
  const counts: PasskeyCounts = { passkeys: Number(row.passkeys) || 0, companyRequires: Boolean(row.require_passkeys) };
  try {
    const extra = (await sql.query<CountRow>(`${EXTRA} where ${where} limit 1`, [value]))[0];
    if (extra) {
      counts.passkeyOnly = Boolean(extra.passkey_only);
      counts.hasPassword = Boolean(extra.has_password);
    }
  } catch {
    // Before 0282 the column is missing. Passkey-only stays off and the password stays.
  }
  return counts;
}

export async function passkeyCounts(sql: Sql, email: string): Promise<PasskeyCounts | null> {
  return readCounts(sql, "lower(u.email) = lower($1)", email);
}

export async function passkeyCountsForUser(sql: Sql, userId: string): Promise<PasskeyCounts | null> {
  return readCounts(sql, "u.id = $1", userId);
}

/** Shop requires a passkey and this person has none. The desk stays shut until they enroll one. */
export async function passkeyEnrollBlocksDesk(sql: Sql, userId: string): Promise<boolean> {
  const counts = await passkeyCountsForUser(sql, userId);
  if (!counts) return false;
  return passkeySignInOffer(counts).second === "enroll";
}
