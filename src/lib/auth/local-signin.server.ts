/**
 * Sign-in guard for every email/password attempt and every passkey-first attempt (crok.us.com and
 * local installs): per-email lockout, per-IP rate limit, owner/developer sign-up refusal, the
 * passkey-only password refusal, and auth_event_log entries.
 */
import { getSql } from "@/lib/db";
import { currentSocketAddress } from "@/lib/client-peer";
import { clientIp } from "@/lib/demo/demo-core";
import { isDeveloperEmail, isOwnerEmail, normalizeEmail } from "@/lib/shop";
import { refreshOwners } from "@/lib/owner-store";
import { logAuthEvent } from "./reset.server";
import { hashEmail } from "./reset-core";
import { LOCAL_AUTH, lockoutState, signUpRefusal, type AuthMode } from "./auth-mode";
import { passwordSignInRefusal } from "./passkey-policy-core.ts";
import { passkeyCounts } from "./passkey-policy.server.ts";

type Sql = Awaited<ReturnType<typeof getSql>>;
const L = LOCAL_AUTH.lockout;

const deny = (status: number, message: string) =>
  Response.json({ message }, { status, headers: { "cache-control": "no-store" } });

async function ipCount(sql: Sql, ip: string): Promise<number> {
  const r = await sql.query<{ n: number }>(
    `select count(*)::int as n from auth_event_log where event in ('signin_ok','signin_failed','signup','passkey_signin_ok','passkey_signin_failed') and ip = $1 and at > now() - ($2 || ' minutes')::interval`,
    [ip, String(LOCAL_AUTH.ipLimit.windowMin)],
  );
  return r[0]?.n ?? 0;
}

/** Check per-email lockout state and log signin_blocked when locked. */
export async function checkEmailLockout(
  sql: Sql,
  email: string,
  ip: string,
): Promise<{ locked: false } | { locked: true; retryMin: number; message: string }> {
  const value = normalizeEmail(email);
  if (!value) return { locked: false };
  const row = (await sql.query<{ fails: number; locked_until: string | null }>(
    `select fails, locked_until from auth_lockout where email_hash = $1`,
    [hashEmail(value)],
  ))[0];
  const st = lockoutState(row);
  if (st.locked) {
    await logAuthEvent(sql, { event: "signin_blocked", email: value, ip, detail: "locked" });
    return {
      locked: true,
      retryMin: st.retryMin,
      message: `Too many failed sign-in attempts. Try again in ${st.retryMin} minutes, or reset your password.`,
    };
  }
  return { locked: false };
}

async function incrementLockout(sql: Sql, emailHash: string): Promise<void> {
  await sql.query(
    `insert into auth_lockout (email_hash, fails, first_fail_at, updated_at) values ($1, 1, now(), now())
     on conflict (email_hash) do update set
       fails = case when auth_lockout.first_fail_at < now() - ($2 || ' minutes')::interval then 1 else auth_lockout.fails + 1 end,
       first_fail_at = case when auth_lockout.first_fail_at < now() - ($2 || ' minutes')::interval then now() else auth_lockout.first_fail_at end,
       locked_until = case when (case when auth_lockout.first_fail_at < now() - ($2 || ' minutes')::interval then 1 else auth_lockout.fails + 1 end) >= $3
                           then now() + ($4 || ' minutes')::interval else auth_lockout.locked_until end,
       updated_at = now()`,
    [emailHash, String(L.windowMin), L.fails, String(L.lockMin)],
  );
}

/** Runs before Better Auth. Returns a response to block, or null to continue. */
export async function beforeLocalSignIn(request: Request, kind: "sign-in" | "sign-up" | "passkey", email: string, mode: AuthMode = "local"): Promise<Response | null> {
  const sql = await getSql();
  const ip = clientIp(request.headers, currentSocketAddress());
  const value = normalizeEmail(email);
  if ((await ipCount(sql, ip)) >= LOCAL_AUTH.ipLimit.max) {
    await logAuthEvent(sql, { event: "signin_blocked", email: value, ip, detail: "ip_rate_limited" });
    return deny(429, "Too many sign-in attempts from here. Wait 15 minutes and try again.");
  }
  if (kind === "sign-up") {
    await refreshOwners();
    const refusal = signUpRefusal(mode, isOwnerEmail(value) || isDeveloperEmail(value));
    if (refusal) {
      await logAuthEvent(sql, { event: "signin_blocked", email: value, ip, detail: "owner_signup_refused" });
      return deny(403, refusal);
    }
  }
  if (value) {
    const lock = await checkEmailLockout(sql, value, ip);
    if (lock.locked) {
      return deny(429, lock.message);
    }
  }
  if (kind === "sign-in") {
    // Passkey-only sign-in (company switch, off by default) or an account with no password.
    // Refused only for a person who already has a passkey, so nobody is locked out.
    const counts = await passkeyCounts(sql, value);
    const refusal = counts ? passwordSignInRefusal(counts) : null;
    if (refusal) {
      await logAuthEvent(sql, { event: "signin_blocked", email: value, ip, detail: "passkey_only" });
      return deny(403, refusal);
    }
  }
  return null;
}

/** Record passkey sign-in audit event and update per-email lockout state. */
export async function recordPasskeySignInOutcome(
  request: Request | undefined,
  input: { ok: boolean; email: string; userId?: string | null; detail: string },
): Promise<void> {
  const sql = await getSql();
  const ip = clientIp(request?.headers, currentSocketAddress());
  const value = normalizeEmail(input.email);
  if (input.ok) {
    if (value) await sql.query(`delete from auth_lockout where email_hash = $1`, [hashEmail(value)]);
    await logAuthEvent(sql, {
      event: "passkey_signin_ok",
      userId: input.userId ?? null,
      email: value,
      ip,
      detail: input.detail,
    });
    return;
  }
  if (value) await incrementLockout(sql, hashEmail(value));
  await logAuthEvent(sql, {
    event: "passkey_signin_failed",
    userId: input.userId ?? null,
    email: value,
    ip,
    detail: input.detail,
  });
}

/** Runs after Better Auth answered. Counts failures and clears them on success. */
export async function afterLocalSignIn(request: Request, kind: "sign-in" | "sign-up" | "passkey", email: string, res: Response): Promise<void> {
  const sql = await getSql();
  const ip = clientIp(request.headers, currentSocketAddress());
  const value = normalizeEmail(email);
  const h = hashEmail(value);
  if (res.ok) {
    if (value) await sql.query(`delete from auth_lockout where email_hash = $1`, [h]);
    await logAuthEvent(sql, { event: kind === "sign-up" ? "signup" : "signin_ok", email: value, ip, ...(kind === "passkey" ? { detail: "passkey" } : {}) });
    return;
  }
  if (kind === "sign-up") {
    await logAuthEvent(sql, { event: "signup", email: value, ip, detail: `failed_${res.status}` });
    return;
  }
  if (value) await incrementLockout(sql, h);
  await logAuthEvent(sql, { event: "signin_failed", email: value, ip, detail: kind === "passkey" ? `passkey_${res.status}` : String(res.status) });
}
