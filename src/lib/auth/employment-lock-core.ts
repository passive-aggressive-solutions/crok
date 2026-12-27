/**
 * Deactivated employees lose sign-in. Pure rules plus queries over a passed-in runner so
 * node --test can drive them on PGlite. Server glue: employment-lock.server.ts.
 *
 * Locked out  = the login has at least one employee row (by user id or email) and none of
 *               them is active. A login with no employee rows at all is a first-run or
 *               broker sign-up and stays with the existing approved-email gate.
 * Exempt      = the software owner and developer emails. They are never locked out.
 * Per shop    = a person active in another shop keeps that shop. The shop they reach is
 *               always an active seat (shopIdFor reads active seats only).
 */

export type Q = <T = Record<string, unknown>>(text: string, params?: unknown[]) => Promise<T[]>;

export type Employment = { total: number; active: number };

/** Every employee row tied to this login, in any shop. */
export const EMPLOYMENT_SQL = `select count(*)::int as total,
       count(*) filter (where active = true)::int as active
  from employees
 where user_id = $1
    or ($2::text <> '' and lower(trim(email)) = $2)`;

export function normalizedEmail(email: string | null | undefined): string {
  return String(email ?? "").trim().toLowerCase();
}

export function lockedOut(state: Employment, exempt: boolean): boolean {
  if (exempt) return false;
  return Number(state.total) > 0 && Number(state.active) === 0;
}

export async function readEmployment(q: Q, userId: string, email: string | null | undefined): Promise<Employment> {
  const rows = await q<{ total: number; active: number }>(EMPLOYMENT_SQL, [userId, normalizedEmail(email)]);
  return { total: Number(rows[0]?.total ?? 0), active: Number(rows[0]?.active ?? 0) };
}

/** True when this login may sign in or keep using a session. */
export async function employmentAllows(
  q: Q,
  userId: string,
  email: string | null | undefined,
  exempt: boolean,
): Promise<boolean> {
  if (exempt) return true;
  return !lockedOut(await readEmployment(q, userId, email), false);
}

async function hasTable(q: Q, name: string): Promise<boolean> {
  const rows = await q<{ ok: boolean }>(`select to_regclass($1) is not null as ok`, [name]);
  return rows[0]?.ok === true;
}

/** Tables the revocation touches (PR body and tests). */
export const REVOKED_TABLES = [
  "session",
  "account",
  "shop_mfa",
  "shop_mfa_ok",
  "shop_mfa_passkey",
  "shop_mfa_challenge",
  "shop_mfa_step",
  "shop_mfa_hold",
  "shop_mfa_method",
  "shop_mfa_offer",
  "auth_enroll_ok",
  "auth_token",
  "verification",
  "employee_invite",
  "windows_seat",
  "windows_launch",
  "api_key",
] as const;

const MFA_TABLES = REVOKED_TABLES.filter((t) => t.startsWith("shop_mfa"));

export type RevokeScope = {
  /** The shop the employee was deactivated in. */
  shopId: string;
  /** employees.id that was deactivated (its invites are always revoked). */
  employeeId: number | null;
  /** The login behind that row, when there is one. */
  userId: string | null;
  email: string;
  /** True when the login has no active employee row left anywhere: revoke everything. */
  everywhere: boolean;
};

/**
 * Revoke sign-in material. Run inside the same transaction as the employees update.
 * This shop, always: pending invites, Windows seats and launch tickets, API keys they made.
 * Everywhere (no active shop left): sessions, password and OAuth links (account), MFA
 * enrollment and passes, enroll grants, reset/verify tokens, Better Auth verification rows,
 * and the shop items above in every shop. Nothing here comes back on reactivation.
 */
export async function revokeSignIn(q: Q, s: RevokeScope): Promise<string[]> {
  const email = normalizedEmail(s.email);
  const shop = s.shopId.trim();
  const userId = (s.userId ?? "").trim();
  const done: string[] = [];
  const run = async (table: string, text: string, params: unknown[]) => {
    if (!(await hasTable(q, table))) return;
    await q(text, params);
    if (!done.includes(table)) done.push(table);
  };

  if (s.employeeId) {
    await run("employee_invite",
      `update employee_invite set revoked_at = now()
        where shop_id = $1 and employee_id = $2 and used_at is null and revoked_at is null`, [shop, s.employeeId]);
  }
  if (email) {
    await run("employee_invite",
      `update employee_invite set revoked_at = now()
        where shop_id = $1 and lower(trim(email)) = $2 and used_at is null and revoked_at is null`, [shop, email]);
    await run("windows_seat", `delete from windows_seat where shop_id = $1 and lower(trim(email)) = $2`, [shop, email]);
  }
  if (userId) {
    await run("windows_launch", `delete from windows_launch where shop_id = $1 and user_id = $2`, [shop, userId]);
    await run("api_key",
      `update api_key set revoked_at = now() where shop_id = $1 and created_by = $2 and revoked_at is null`, [shop, userId]);
  }
  if (!s.everywhere) return done;

  if (email) {
    await run("employee_invite",
      `update employee_invite set revoked_at = now()
        where lower(trim(email)) = $1 and used_at is null and revoked_at is null`, [email]);
    await run("windows_seat", `delete from windows_seat where lower(trim(email)) = $1`, [email]);
    await run("verification", `delete from "verification" where lower("identifier") like '%' || $1 || '%'`, [email]);
  }
  if (userId) {
    await run("session", `delete from "session" where "userId" = $1`, [userId]);
    await run("account", `delete from "account" where "userId" = $1`, [userId]);
    await run("verification", `delete from "verification" where "value" = $1 or "value" like '%"' || $1 || '"%'`, [userId]);
    await run("auth_token", `delete from auth_token where user_id = $1`, [userId]);
    await run("auth_enroll_ok", `delete from auth_enroll_ok where user_id = $1`, [userId]);
    for (const t of MFA_TABLES) await run(t, `delete from ${t} where user_id = $1`, [userId]);
    await run("windows_launch", `delete from windows_launch where user_id = $1`, [userId]);
    await run("api_key", `update api_key set revoked_at = now() where created_by = $1 and revoked_at is null`, [userId]);
  }
  return done;
}

export const OWNER_STAYS = "The owner stays on the door.";

/** Server-side refusal: the owner role, the software owner and developers are never deactivated. */
export function assertMayDeactivate(row: { role: string; email: string }, protectedEmail: (email: string) => boolean): void {
  if (row.role === "owner") throw new Error(OWNER_STAYS);
  if (protectedEmail(normalizedEmail(row.email))) throw new Error(OWNER_STAYS);
}
