/**
 * Invite-only set-password links (security audit C1). See invite-core.ts for the rules.
 * Issuing is CROKPIT-only (checked by the caller). Using a link is public by necessity: the
 * token is the only key, it reveals nothing but the email it was sent to, and it is rate limited.
 */
import { hashPassword } from "better-auth/crypto";
import { getSql } from "@/lib/db";
import { emailIsApproved } from "@/lib/approved-emails";
import { refreshOwners } from "@/lib/owner-store";
import { normalizeEmail, protectedShopEmails, refuseProtectedShopEmail } from "@/lib/shop";
import { resolveChannel, sendSystemMail } from "@/lib/system-mail.server";
import { passwordMismatch } from "./password-match.ts";
import { passwordProblem } from "./reset-core.ts";
import { logAuthEvent, recent, requestBits } from "./reset.server";
import {
  INVITE_BAD_LINK, INVITE_RATE, INVITE_TTL_HOURS,
  consumeInvite, grantEnroll, issueInvite, markInviteUser, peekInvite, type Q,
} from "./invite-core.ts";
import { employeeForInvite } from "../people-roster.ts";
import { revokeAllMfaPasses } from "./mfa-pass-core.ts";

type Sql = Awaited<ReturnType<typeof getSql>>;
const asQ = (sql: Sql): Q => ((text: string, params: unknown[] = []) => sql.query(text, params)) as Q;

export type InviteIssued = { link: string; emailed: boolean; expiresHours: number; email: string };

export async function createEmployeeInvite(shopId: string, issuedBy: string, employeeId: number, req: Request | null): Promise<InviteIssued> {
  const sql = await getSql();
  const { ip, base } = requestBits(req);
  const emp = await employeeForInvite(
    (text, params) => sql.query<{ email: string; name: string; active: boolean }>(text, params),
    employeeId,
    shopId,
  );
  if (!emp) throw new Error("Employee not in this shop.");
  const email = normalizeEmail(emp.email);
  if (!email.includes("@")) throw new Error("Add an email for this person first.");
  if (!emp.active) throw new Error("This person is inactive. Turn them back on first.");
  await refreshOwners();
  const refusal = refuseProtectedShopEmail(email, protectedShopEmails());
  if (refusal) throw new Error(refusal);
  if (!base) throw new Error("The site address isn't set (CROK_PUBLIC_URL). The link can't be made.");
  const { hashEmail } = await import("./reset-core.ts");
  if ((await recent(sql, "invite_issue", "ip", ip, INVITE_RATE.issuePerUser.windowMin)) >= INVITE_RATE.issuePerUser.max) {
    throw new Error("Too many invites in the last hour. Try again later.");
  }
  const perEmail = await sql.query<{ n: number }>(
    `select count(*)::int as n from auth_event_log where event = 'invite_issue' and email_hash = $1 and at > now() - ($2 || ' minutes')::interval`,
    [hashEmail(email), String(INVITE_RATE.issuePerEmail.windowMin)],
  );
  if ((perEmail[0]?.n ?? 0) >= INVITE_RATE.issuePerEmail.max) throw new Error("Too many invites for this person in the last hour. Use the last link.");
  const byUser = await sql.query<{ n: number }>(
    `select count(*)::int as n from employee_invite where issued_by = $1 and created_at > now() - ($2 || ' minutes')::interval`,
    [issuedBy, String(INVITE_RATE.issuePerUser.windowMin)],
  );
  if ((byUser[0]?.n ?? 0) >= INVITE_RATE.issuePerUser.max) throw new Error("Too many invites in the last hour. Try again later.");

  const token = await issueInvite(asQ(sql), { shopId, employeeId, email, issuedBy });
  const link = `${base}/set-password?token=${token}`;
  await logAuthEvent(sql, { event: "invite_issue", userId: issuedBy, email, ip });
  let emailed = false;
  try {
    if ((await resolveChannel("system")).mode !== "off") {
      const how = await sendSystemMail("system", {
        to: email,
        subject: "You're invited to CROK",
        text:
          `Hi ${emp.name || ""},\n\nYou've been added to CROK. Open this link to set your password. It works once and expires in ${INVITE_TTL_HOURS} hours:\n\n${link}\n\n` +
          "Right after that you'll set up an authenticator app (six-digit codes). If you weren't expecting this, ignore it.",
      }, { shopId });
      emailed = how === "sent" || how === "queued";
      await logAuthEvent(sql, { event: "invite_sent", userId: issuedBy, email, ip, detail: how });
    }
  } catch (e) {
    await logAuthEvent(sql, { event: "invite_send_failed", userId: issuedBy, email, ip, detail: (e as Error).message });
  }
  return { link, emailed, expiresHours: INVITE_TTL_HOURS, email };
}

async function ipLimited(sql: Sql, ip: string): Promise<boolean> {
  return (await recent(sql, "invite_use", "ip", ip, INVITE_RATE.usePerIp.windowMin)) >= INVITE_RATE.usePerIp.max;
}

/** For the set-password page: is this link live, and for which email? */
export async function checkInvite(token: string, req: Request | null): Promise<{ ok: true; email: string } | { ok: false; error: string }> {
  const sql = await getSql();
  const { ip } = requestBits(req);
  if (await ipLimited(sql, ip)) return { ok: false, error: "Too many tries. Wait 15 minutes and try again." };
  const inv = await peekInvite(asQ(sql), token);
  if (!inv) {
    await logAuthEvent(sql, { event: "invite_use", ip, detail: "bad_or_expired_token" });
    return { ok: false, error: INVITE_BAD_LINK };
  }
  return { ok: true, email: inv.email };
}

/**
 * Set the first password from an invite. Uses the link up, then: makes (or reuses) the login
 * for that email, sets its password, signs out every session, wipes an unfinished authenticator
 * setup (it may belong to whoever made the account) and allows MFA setup. Never signs anyone in.
 */
export async function acceptInvite(token: string, email: string, password: string, confirmPassword: string, req: Request | null): Promise<{ ok: true; email: string } | { ok: false; error: string }> {
  const sql = await getSql();
  const q = asQ(sql);
  const { ip } = requestBits(req);
  if (await ipLimited(sql, ip)) return { ok: false, error: "Too many tries. Wait 15 minutes and try again." };
  const mail = normalizeEmail(email);
  await refreshOwners();
  const refusal = refuseProtectedShopEmail(mail, protectedShopEmails());
  if (refusal) return { ok: false, error: refusal };
  const mismatch = passwordMismatch(password, confirmPassword);
  if (mismatch) return { ok: false, error: mismatch };
  const problem = passwordProblem(password, mail);
  if (problem) return { ok: false, error: problem }; // link not used up yet
  if (!(await emailIsApproved(mail))) {
    await logAuthEvent(sql, { event: "invite_use", email: mail, ip, detail: "not_active_employee" });
    return { ok: false, error: INVITE_BAD_LINK };
  }
  const inv = await consumeInvite(q, token, mail);
  if (!inv) {
    await logAuthEvent(sql, { event: "invite_use", email: mail, ip, detail: "bad_or_expired_token" });
    return { ok: false, error: INVITE_BAD_LINK };
  }
  const hash = await hashPassword(password);
  let userId = (await sql.query<{ id: string }>(`select id from "user" where lower(email) = $1 limit 1`, [inv.email]))[0]?.id;
  if (!userId) {
    userId = crypto.randomUUID();
    const name = inv.employeeId
      ? (await sql.query<{ name: string }>(`select name from employees where id = $1`, [inv.employeeId]))[0]?.name
      : "";
    await sql.query(
      `insert into "user" (id, name, email, "emailVerified", "createdAt", "updatedAt") values ($1, $2, $3, true, now(), now())`,
      [userId, (name || inv.email.split("@")[0]!).slice(0, 120), inv.email],
    );
  } else {
    // The invite went to this inbox, so the email is proven.
    await sql.query(`update "user" set "emailVerified" = true, "updatedAt" = now() where id = $1`, [userId]);
  }
  const upd = await sql.query(`update account set password = $2, "updatedAt" = now() where "userId" = $1 and "providerId" = 'credential' returning id`, [userId, hash]);
  if (!upd.length) {
    await sql.query(
      `insert into account (id, "accountId", "providerId", "userId", password, "createdAt", "updatedAt") values ($1, $2, 'credential', $2, $3, now(), now())`,
      [crypto.randomUUID(), userId, hash],
    );
  }
  await sql.query(`delete from session where "userId" = $1`, [userId]);
  try {
    await revokeAllMfaPasses((text, params) => sql.query(text, params), userId);
    await sql.query(`delete from shop_mfa where user_id = $1 and enabled = false`, [userId]);
  } catch { /* tables missing on a fresh install */ }
  if (inv.employeeId) await sql.query(`update employees set user_id = $1 where id = $2 and user_id is null`, [userId, inv.employeeId]).catch(() => {});
  await markInviteUser(q, token, userId);
  await grantEnroll(q, userId, "invite");
  await logAuthEvent(sql, { event: "invite_done", userId, email: inv.email, ip });
  return { ok: true, email: inv.email };
}
