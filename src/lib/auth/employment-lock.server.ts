/**
 * Server glue for employment-lock-core: is this login still employed somewhere?
 * Used by session validation (verify.server) and by session creation (Better Auth hook).
 */
import { getSql } from "@/lib/db";
import { refreshOwners } from "@/lib/owner-store";
import { isDeveloperEmail, isOwnerEmail } from "@/lib/shop";
import { employmentAllows, normalizedEmail } from "./employment-lock-core.ts";

/** Software owner and developer emails are never locked out. */
export async function exemptFromEmploymentLock(email: string | null | undefined): Promise<boolean> {
  const value = normalizedEmail(email);
  if (!value) return false;
  await refreshOwners();
  return isOwnerEmail(value) || isDeveloperEmail(value);
}

function missingTable(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err);
  return /does not exist|42P01/i.test(message);
}

/** False when every employee row for this login is inactive. */
export async function employmentAllowsLogin(userId: string, email: string | null | undefined): Promise<boolean> {
  if (await exemptFromEmploymentLock(email)) return true;
  const sql = await getSql();
  try {
    return await employmentAllows((text, params) => sql.query(text, params ?? []), userId, email, false);
  } catch (err) {
    if (missingTable(err)) return true;
    throw err;
  }
}

/** Session creation only has the user id. */
export async function sessionUserAllowed(userId: string): Promise<boolean> {
  if (!userId) return false;
  const sql = await getSql();
  let email = "";
  try {
    const rows = await sql.query<{ email: string | null }>(`select email from "user" where id = $1`, [userId]);
    email = rows[0]?.email ?? "";
  } catch (err) {
    if (!missingTable(err)) throw err;
  }
  return employmentAllowsLogin(userId, email);
}
