/**
 * Invite-only set-password links (security audit C1). No framework imports, so node --test
 * runs it against PGlite. `Q` is any "run SQL, get rows" function.
 *
 * Rules:
 *  - A link is a random token; only its hash is stored. It is bound to one email.
 *  - It works once and expires after INVITE_TTL_HOURS. Re-issuing revokes older links for that email.
 *  - Only accounts that came in through an invite, an owner-recovery link, Google/X sign-in, or the setup interview
 *    may start authenticator setup. A password account someone made for themselves can't.
 */
import { hashToken, looksLikeToken, newToken } from "./reset-core.ts";

export type Q = <T = Record<string, unknown>>(text: string, params?: unknown[]) => Promise<T[]>;

export const INVITE_TTL_HOURS = 72;
export const INVITE_RATE = {
  /** Invites one Owner/Admin may issue per hour. */
  issuePerUser: { max: 30, windowMin: 60 },
  /** Invites for one email per hour (stops mail-bombing one person). */
  issuePerEmail: { max: 5, windowMin: 60 },
  /** Link checks and set-password tries per IP. */
  usePerIp: { max: 20, windowMin: 15 },
} as const;

export const INVITE_BAD_LINK = "That invite link has expired, was already used, or was replaced by a newer one. Ask your CROK owner or admin for a new one.";

const norm = (e: string) => String(e ?? "").trim().toLowerCase();

/** New link for this email. Every earlier unused link for the same email stops working. */
export async function issueInvite(q: Q, a: { shopId: string; employeeId: number | null; email: string; issuedBy: string; ttlHours?: number }): Promise<string> {
  const email = norm(a.email);
  if (!email.includes("@")) throw new Error("That employee has no email.");
  await q(`update employee_invite set revoked_at = now() where lower(email) = $1 and used_at is null and revoked_at is null`, [email]);
  const token = newToken();
  await q(
    `insert into employee_invite (token_hash, shop_id, employee_id, email, issued_by, expires_at)
     values ($1,$2,$3,$4,$5, now() + ($6 || ' hours')::interval)`,
    [hashToken(token), a.shopId, a.employeeId, email, a.issuedBy, String(a.ttlHours ?? INVITE_TTL_HOURS)],
  );
  return token;
}

/** Read-only: the email a live link belongs to, or null. Does not use the link up. */
export async function peekInvite(q: Q, token: string): Promise<{ email: string; shopId: string; employeeId: number | null } | null> {
  if (!looksLikeToken(token)) return null;
  const r = await q<{ email: string; shop_id: string; employee_id: number | null }>(
    `select email, shop_id, employee_id from employee_invite
      where token_hash = $1 and used_at is null and revoked_at is null and expires_at > now()`,
    [hashToken(token)],
  );
  return r[0] ? { email: r[0].email, shopId: r[0].shop_id, employeeId: r[0].employee_id } : null;
}

/**
 * Atomically use the link up. Returns null if it is unknown, expired, revoked, already used,
 * or bound to a different email than `email`.
 */
export async function consumeInvite(q: Q, token: string, email: string): Promise<{ email: string; shopId: string; employeeId: number | null } | null> {
  if (!looksLikeToken(token)) return null;
  const r = await q<{ email: string; shop_id: string; employee_id: number | null }>(
    `update employee_invite set used_at = now()
      where token_hash = $1 and lower(email) = $2 and used_at is null and revoked_at is null and expires_at > now()
      returning email, shop_id, employee_id`,
    [hashToken(token), norm(email)],
  );
  return r[0] ? { email: r[0].email, shopId: r[0].shop_id, employeeId: r[0].employee_id } : null;
}

export async function markInviteUser(q: Q, token: string, userId: string): Promise<void> {
  await q(`update employee_invite set used_user_id = $2 where token_hash = $1`, [hashToken(token), userId]);
}

export async function grantEnroll(q: Q, userId: string, via: "invite" | "owner_recovery" | "social" | "setup"): Promise<void> {
  await q(`insert into auth_enroll_ok (user_id, via) values ($1, $2) on conflict (user_id) do update set via = excluded.via, at = now()`, [userId, via]);
}

/**
 * May this account START authenticator setup? Already-enrolled accounts never reach this.
 * Yes for: an invite or owner-recovery grant, or a Google/X (non-password) login on the account.
 */
export async function mayEnrollMfa(q: Q, userId: string): Promise<boolean> {
  const g = await q<{ n: number }>(`select count(*)::int as n from auth_enroll_ok where user_id = $1`, [userId]);
  if (Number(g[0]?.n ?? 0) > 0) return true;
  const s = await q<{ n: number }>(`select count(*)::int as n from account where "userId" = $1 and "providerId" <> 'credential'`, [userId]);
  return Number(s[0]?.n ?? 0) > 0;
}

export const MFA_NEEDS_INVITE =
  "This account was made without an invite, so it can't set up the authenticator. Ask your CROK owner or admin to send you an invite link.";
