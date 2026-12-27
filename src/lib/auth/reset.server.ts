/**
 * Local password reset + email verification through core system mail.
 * Behind CROK_PASSWORD_RESET (off by default). Only accounts that already have a local
 * password (Better Auth "credential" account) can be reset, so Grok-broker sign-in is
 * untouched. A reset never signs anyone in: every session and MFA pass is revoked and the
 * person signs in again, then MFA as usual. The MFA enrollment itself is kept.
 */
import { hashPassword } from "better-auth/crypto";
import { getSql } from "@/lib/db";
import { currentSocketAddress } from "@/lib/client-peer";
import { clientIp } from "@/lib/demo/demo-core";
import { SHOP_ORIGINS, normalizeEmail } from "@/lib/shop";
import { resolveChannel, sendSystemMail } from "@/lib/system-mail.server";
import {
  OWNER_RECOVERY_TTL_MIN, RATE, RESET_TTL_MIN, VERIFY_TTL_MIN,
  hashEmail, hashToken, linkBase, looksLikeToken, newToken, passwordProblem, resetFlagOn,
} from "./reset-core.ts";
import { passwordMismatch } from "./password-match.ts";
import { revokeAllMfaPasses } from "./mfa-pass-core.ts";

type Sql = Awaited<ReturnType<typeof getSql>>;
export type ResetAvailability = "on" | "no-mail" | "off";

export async function resetAvailability(): Promise<ResetAvailability> {
  if (!resetFlagOn(process.env)) return "off";
  const r = await resolveChannel("system");
  return r.mode === "off" ? "no-mail" : "on";
}

export async function logAuthEvent(sql: Sql, e: { event: string; userId?: string | null; email?: string; ip?: string; detail?: string }) {
  try {
    await sql.query(`insert into auth_event_log (event, user_id, email_hash, ip, detail) values ($1,$2,$3,$4,$5)`, [
      e.event, e.userId ?? null, e.email ? hashEmail(e.email) : "", (e.ip ?? "").slice(0, 64), (e.detail ?? "").slice(0, 300),
    ]);
  } catch (err) {
    console.error("[crok-auth] could not write auth_event_log:", (err as Error).message);
  }
}

export async function recent(sql: Sql, event: string, col: "email_hash" | "ip", val: string, windowMin: number): Promise<number> {
  const r = await sql.query<{ n: number }>(
    `select count(*)::int as n from auth_event_log where event = $1 and ${col} = $2 and at > now() - ($3 || ' minutes')::interval`,
    [event, val, String(windowMin)],
  );
  return r[0]?.n ?? 0;
}

export function requestBits(req: Request | null) {
  const ip = clientIp(req?.headers, currentSocketAddress());
  let origin: string | null = null;
  try {
    origin = req ? new URL(req.url).origin : null;
  } catch { /* ignore */ }
  return { ip, base: linkBase(process.env, origin, SHOP_ORIGINS) };
}

async function issue(sql: Sql, purpose: "reset" | "verify" | "owner_recovery", userId: string, email: string, ttlMin: number): Promise<string> {
  // One live token per user and purpose: older ones stop working.
  await sql.query(`update auth_token set used_at = now() where user_id = $1 and purpose = $2 and used_at is null`, [userId, purpose]);
  const token = newToken();
  await sql.query(
    `insert into auth_token (token_hash, purpose, user_id, email, expires_at) values ($1,$2,$3,$4, now() + ($5 || ' minutes')::interval)`,
    [hashToken(token), purpose, userId, email, String(ttlMin)],
  );
  return token;
}

/** Always resolves the same way for unknown, broker-only or rate-limited emails. */
export async function requestPasswordReset(rawEmail: string, req: Request | null): Promise<void> {
  if ((await resetAvailability()) !== "on") return;
  const sql = await getSql();
  const email = normalizeEmail(rawEmail);
  const { ip, base } = requestBits(req);
  const limited =
    (await recent(sql, "reset_request", "email_hash", hashEmail(email), RATE.perEmail.windowMin)) >= RATE.perEmail.max ||
    (await recent(sql, "reset_request", "ip", ip, RATE.perIp.windowMin)) >= RATE.perIp.max;
  await logAuthEvent(sql, { event: "reset_request", email, ip, detail: limited ? "rate_limited" : "" });
  if (limited || !email.includes("@") || !base) return;
  const u = await sql.query<{ id: string }>(
    `select u.id from "user" u join account a on a."userId" = u.id and a."providerId" = 'credential'
      where lower(u.email) = $1 limit 1`,
    [email],
  );
  const userId = u[0]?.id;
  if (!userId) return; // no local password: nothing to reset, same reply
  // Deactivated employees get no reset link (same reply). Owner/developer emails pass.
  const { emailIsApproved } = await import("@/lib/approved-emails");
  if (!(await emailIsApproved(email))) {
    await logAuthEvent(sql, { event: "reset_blocked", userId, email, ip, detail: "not_active" });
    return;
  }
  const token = await issue(sql, "reset", userId, email, RESET_TTL_MIN);
  const shop = await sql.query<{ shop_id: string }>(
    `select shop_id from employees where user_id = $1 or (trim(email) <> '' and lower(email) = lower($2)) limit 1`,
    [userId, email],
  );
  try {
    await sendSystemMail("system", {
      to: email,
      subject: "Reset your CROK password",
      text:
        `Someone asked to reset the CROK password for ${email}.\n\nOpen this link to choose a new password. It works once and expires in ${RESET_TTL_MIN} minutes:\n\n${base}/reset-password?token=${token}\n\n` +
        "After the reset you sign in again and use your authenticator as usual. If you didn't ask for this, ignore this email; your password stays the same.",
    }, { shopId: shop[0]?.shop_id ?? "" });
    await logAuthEvent(sql, { event: "reset_sent", userId, email, ip });
  } catch (e) {
    await logAuthEvent(sql, { event: "reset_send_failed", userId, email, ip, detail: (e as Error).message });
  }
}

async function takeToken(sql: Sql, token: string, purposes: string[]) {
  if (!looksLikeToken(token)) return null;
  // Single use: the update claims the row atomically.
  const r = await sql.query<{ user_id: string; email: string; purpose: string }>(
    `update auth_token set used_at = now()
      where token_hash = $1 and purpose = any($2::text[]) and used_at is null and expires_at > now()
      returning user_id, email, purpose`,
    [hashToken(token), purposes],
  );
  return r[0] ?? null;
}

export async function confirmPasswordReset(token: string, password: string, confirmPassword: string, req: Request | null): Promise<{ ok: true } | { ok: false; error: string }> {
  const sql = await getSql();
  if (!resetFlagOn(process.env)) {
    // Owner recovery / owner setup links from the server CLI work even with email reset off.
    const p = await sql.query<{ purpose: string }>(`select purpose from auth_token where token_hash = $1`, [looksLikeToken(token) ? hashToken(token) : ""]);
    if (p[0]?.purpose !== "owner_recovery") return { ok: false, error: "Password reset isn't turned on. Ask your CROK admin." };
  }
  const { ip } = requestBits(req);
  if ((await recent(sql, "reset_confirm", "ip", ip, RATE.confirmPerIp.windowMin)) >= RATE.confirmPerIp.max) {
    await logAuthEvent(sql, { event: "reset_confirm", ip, detail: "rate_limited" });
    return { ok: false, error: "Too many tries. Wait 15 minutes and try again." };
  }
  const hashed = await sql.query<{ email: string }>(`select email from auth_token where token_hash = $1`, [looksLikeToken(token) ? hashToken(token) : ""]);
  const mismatch = passwordMismatch(password, confirmPassword);
  if (mismatch) return { ok: false, error: mismatch };
  const problem = passwordProblem(password, hashed[0]?.email ?? "");
  if (problem) return { ok: false, error: problem }; // token not consumed yet
  const t = await takeToken(sql, token, resetFlagOn(process.env) ? ["reset", "owner_recovery"] : ["owner_recovery"]);
  if (!t) {
    await logAuthEvent(sql, { event: "reset_confirm", ip, detail: "bad_or_expired_token" });
    return { ok: false, error: "That link has expired or was already used. Ask for a new one." };
  }
  if (t.purpose !== "owner_recovery") {
    const { emailIsApproved } = await import("@/lib/approved-emails");
    if (!(await emailIsApproved(t.email))) {
      await logAuthEvent(sql, { event: "reset_confirm", userId: t.user_id, ip, detail: "not_active" });
      return { ok: false, error: "That link has expired or was already used. Ask for a new one." };
    }
  }
  const hash = await hashPassword(password);
  const upd = await sql.query<{ id: string }>(
    `update account set password = $2, "updatedAt" = now() where "userId" = $1 and "providerId" = 'credential' returning id`,
    [t.user_id, hash],
  );
  if (!upd.length) {
    if (t.purpose !== "owner_recovery") {
      await logAuthEvent(sql, { event: "reset_confirm", userId: t.user_id, ip, detail: "no_credential_account" });
      return { ok: false, error: "That link has expired or was already used. Ask for a new one." };
    }
    // Owner recovery may give the owner a first local password.
    await sql.query(
      `insert into account (id, "accountId", "providerId", "userId", password, "createdAt", "updatedAt")
       values ($1, $2, 'credential', $2, $3, now(), now())`,
      [crypto.randomUUID(), t.user_id, hash],
    );
  }
  // Revoke every session and MFA pass. MFA enrollment (shop_mfa) is kept, so MFA stays required.
  await sql.query(`delete from session where "userId" = $1`, [t.user_id]);
  try {
    await revokeAllMfaPasses((text, params) => sql.query(text, params), t.user_id);
  } catch { /* table missing on a fresh install */ }
  await sql.query(`update auth_token set used_at = now() where user_id = $1 and purpose in ('reset','owner_recovery') and used_at is null`, [t.user_id]);
  if (t.purpose === "owner_recovery") {
    const { grantEnroll } = await import("./invite-core.ts");
    await grantEnroll((text, params) => sql.query(text, params), t.user_id, "owner_recovery").catch(() => {});
  }
  await logAuthEvent(sql, { event: "reset_done", userId: t.user_id, email: t.email, ip, detail: t.purpose });
  return { ok: true };
}

export async function requestEmailVerification(userId: string, req: Request | null): Promise<string> {
  if ((await resetAvailability()) !== "on") return "Email checks aren't set up yet. Ask your CROK admin.";
  const sql = await getSql();
  const { ip, base } = requestBits(req);
  const u = await sql.query<{ email: string; verified: boolean }>(`select email, "emailVerified" as verified from "user" where id = $1`, [userId]);
  const email = normalizeEmail(u[0]?.email ?? "");
  if (!email) return "No email on this account.";
  if (u[0]?.verified) return "Your email is already confirmed.";
  if ((await recent(sql, "verify_request", "email_hash", hashEmail(email), RATE.perEmail.windowMin)) >= RATE.perEmail.max) {
    await logAuthEvent(sql, { event: "verify_request", userId, email, ip, detail: "rate_limited" });
    return "Too many requests. Wait 15 minutes and try again.";
  }
  await logAuthEvent(sql, { event: "verify_request", userId, email, ip });
  if (!base) return "The site address isn't set (CROK_PUBLIC_URL). Ask your CROK admin.";
  const token = await issue(sql, "verify", userId, email, VERIFY_TTL_MIN);
  await sendSystemMail("system", {
    to: email,
    subject: "Confirm your CROK email",
    text: `Open this link to confirm ${email} for CROK. It works once and expires in 24 hours:\n\n${base}/verify-email?token=${token}\n\nIf you didn't ask for this, ignore it.`,
  });
  return `Check ${email} for a confirmation link.`;
}

export async function confirmEmailVerification(token: string, req: Request | null): Promise<boolean> {
  if (!resetFlagOn(process.env)) return false;
  const sql = await getSql();
  const { ip } = requestBits(req);
  const t = await takeToken(sql, token, ["verify"]);
  if (!t) {
    await logAuthEvent(sql, { event: "verify_confirm", ip, detail: "bad_or_expired_token" });
    return false;
  }
  // Only if the account still has the same email it was sent to.
  const r = await sql.query(`update "user" set "emailVerified" = true, "updatedAt" = now() where id = $1 and lower(email) = $2 returning id`, [t.user_id, t.email]);
  await logAuthEvent(sql, { event: "verify_done", userId: t.user_id, email: t.email, ip, detail: r.length ? "" : "email_changed" });
  return r.length > 0;
}

export { OWNER_RECOVERY_TTL_MIN };
