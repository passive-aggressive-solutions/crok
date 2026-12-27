/**
 * Software-owner gate for Grok. The email is read from the user table for the
 * signed-in user id. Role, a developer flag, and anything the browser sends
 * are not inputs.
 */
import { isOwnerEmail } from "./shop.ts";

export type GrokAccessQuery = <T = Record<string, unknown>>(text: string, params?: unknown[]) => Promise<T[]>;

export async function canUseGrok(q: GrokAccessQuery, userId: string): Promise<boolean> {
  const id = userId.trim();
  if (!id) return false;
  try {
    const present = await q<{ reg: string | null }>(`select to_regclass('public.user')::text as reg`);
    if (!present[0]?.reg) return false;
    const rows = await q<{ email: string }>(
      `select coalesce("email", '') as email from "user" where id = $1`,
      [id],
    );
    return isOwnerEmail(rows[0]?.email ?? "");
  } catch {
    return false;
  }
}
