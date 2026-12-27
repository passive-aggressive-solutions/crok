import { getSql } from "@/lib/db";
import { isDeveloperEmail, isOwnerEmail, normalizeEmail } from "@/lib/shop";
import { refreshOwners } from "@/lib/owner-store";

/** Sign-in door: active employee email, or the owner/developer seats. */
export async function emailIsApproved(email: string): Promise<boolean> {
  const value = normalizeEmail(email);
  if (!value || !value.includes("@")) return false;
  await refreshOwners();
  if (isOwnerEmail(value) || isDeveloperEmail(value)) return true;
  const sql = await getSql();
  try {
    const rows = await sql.query<{ n: number }>(
      `select count(*)::int as n from employees
       where lower(trim(email)) = $1 and active = true`,
      [value],
    );
    return Number(rows[0]?.n ?? 0) > 0;
  } catch {
    return false;
  }
}
