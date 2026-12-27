/**
 * Open a private industry demo after the prospect confirms the email.
 * The company rows are inserted only from the industry definition.
 */
import { grantEnroll } from "../auth/invite-core.ts";
import { passwordMismatch } from "../auth/password-match.ts";
import { newToken, hashToken, passwordProblem } from "../auth/reset-core.ts";
import {
  DEMO_DAYS,
  DEMO_LIVE_CAP,
  DEMO_LIVE_LOCK,
  DEMO_SIGNUP_HOURS,
  cleanDemoEmail,
  cleanDemoName,
  demoDaysLeft,
  demoRateRefusal,
  demoShopId,
  type Q,
} from "./core.ts";
import { DISPOSABLE_EMAIL_ERROR, isDisposableEmail } from "./disposable-domains.ts";
import { cleanLeadMessage, recordDemoLead } from "./leads.ts";
import { industryDemoById } from "./registry.ts";
import { applyIndustryDemo } from "./seed.ts";
import { ownerEmails } from "../shop.ts";

export type DemoMail = {
  q: Q;
  now: Date;
  ip: string;
  linkBase: string;
  hashPassword: (password: string) => Promise<string>;
  sendMail: (to: string, subject: string, text: string) => Promise<void>;
};

export type DemoStart =
  | { ok: true; message: string }
  | { ok: false; error: string };

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;

async function count(q: Q, sql: string, params: unknown[]): Promise<number> {
  const rows = await q<{ n: number }>(sql, params);
  return Number(rows[0]?.n ?? 0);
}

export async function beginIndustryDemo(
  deps: DemoMail,
  input: {
    industryId: string;
    name: string;
    email: string;
    password: string;
    confirmPassword: string;
    /** Optional: "I'd like someone to contact me". */
    wantsContact?: boolean;
    /** Optional plain-text note, 1000 characters at most. */
    message?: string;
  },
): Promise<DemoStart> {
  const email = cleanDemoEmail(input.email);
  const name = cleanDemoName(input.name);
  const demo = industryDemoById(input.industryId);
  if (!demo) return { ok: false, error: "Pick a demo from the list." };
  if (!email) return { ok: false, error: "Enter a valid email address." };
  if (!name) return { ok: false, error: "Enter your name." };
  const mismatch = passwordMismatch(input.password, input.confirmPassword);
  if (mismatch) return { ok: false, error: mismatch };
  const passwordError = passwordProblem(input.password, email);
  if (passwordError) return { ok: false, error: passwordError };
  if (!deps.linkBase) return { ok: false, error: "The site address isn't set, so the confirmation email can't be sent." };
  if (isDisposableEmail(email)) return { ok: false, error: DISPOSABLE_EMAIL_ERROR };
  const note = cleanLeadMessage(input.message);
  if (!note.ok) return { ok: false, error: note.error };
  const wantsContact = input.wantsContact === true;

  const now = deps.now;
  const emailDay = await count(
    deps.q,
    `select count(*)::int as n from demo_signup where lower(email) = $1 and created_at > $2`,
    [email, new Date(now.getTime() - DAY_MS).toISOString()],
  );
  const ipHour = await count(
    deps.q,
    `select count(*)::int as n from demo_signup where ip = $1 and created_at > $2`,
    [deps.ip, new Date(now.getTime() - HOUR_MS).toISOString()],
  );
  const ipDay = await count(
    deps.q,
    `select count(*)::int as n from demo_signup where ip = $1 and created_at > $2`,
    [deps.ip, new Date(now.getTime() - DAY_MS).toISOString()],
  );
  const activeEmail = await count(
    deps.q,
    `select count(*)::int as n from demo_company where lower(owner_email) = $1 and expires_at > $2`,
    [email, now.toISOString()],
  );
  const activeIp = await count(
    deps.q,
    `select count(*)::int as n from demo_company where signup_ip = $1 and expires_at > $2`,
    [deps.ip, now.toISOString()],
  );
  const liveTotal = await count(
    deps.q,
    `select count(*)::int as n from demo_company where expires_at > $1`,
    [now.toISOString()],
  );
  const limited = demoRateRefusal({ emailDay, ipHour, ipDay, activeEmail, activeIp, liveTotal });
  if (limited) return { ok: false, error: limited };

  const seated = await count(
    deps.q,
    `select count(*)::int as n from employees where lower(email) = $1 and active = true`,
    [email],
  );
  if (seated > 0) return { ok: false, error: "This email already has a CROK account. Sign in." };

  const existing = await deps.q<{ id: string; verified: boolean }>(
    `select id, "emailVerified" as verified from "user" where lower(email) = $1 limit 1`,
    [email],
  );
  if (existing[0]?.verified) return { ok: false, error: "This email already has a CROK account. Sign in." };

  let userId = existing[0]?.id ?? "";
  let createdUser = false;
  if (!userId) {
    userId = crypto.randomUUID();
    createdUser = true;
    await deps.q(
      `insert into "user" (id, name, email, "emailVerified", "createdAt", "updatedAt") values ($1, $2, $3, false, $4, $4)`,
      [userId, name, email, now.toISOString()],
    );
  } else {
    await deps.q(`update "user" set name = $2, "updatedAt" = $3 where id = $1`, [userId, name, now.toISOString()]);
  }
  const hash = await deps.hashPassword(input.password);
  const updated = await deps.q(
    `update account set password = $2, "updatedAt" = $3 where "userId" = $1 and "providerId" = 'credential' returning id`,
    [userId, hash, now.toISOString()],
  );
  if (!updated.length) {
    await deps.q(
      `insert into account (id, "accountId", "providerId", "userId", password, "createdAt", "updatedAt")
       values ($1, $2, 'credential', $2, $3, $4, $4)`,
      [crypto.randomUUID(), userId, hash, now.toISOString()],
    );
  }
  await deps.q(`delete from session where "userId" = $1`, [userId]);
  await deps.q(
    `update demo_signup set expires_at = $2 where lower(email) = $1 and verified_at is null and expires_at > $2`,
    [email, now.toISOString()],
  );

  const token = newToken();
  const signupId = (
    await deps.q<{ id: number }>(
      `insert into demo_signup (email, name, industry_id, user_id, token_hash, ip, created_at, expires_at, wants_contact, message)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) returning id`,
      [
        email,
        name,
        demo.id,
        userId,
        hashToken(token),
        deps.ip,
        now.toISOString(),
        new Date(now.getTime() + DEMO_SIGNUP_HOURS * HOUR_MS).toISOString(),
        wantsContact,
        note.value,
      ],
    )
  )[0]?.id;

  try {
    await deps.sendMail(
      email,
      "Confirm your CROK demo",
      `Open this link to confirm ${email} and open your ${demo.label} demo. It works once and expires in 24 hours.\n\n${deps.linkBase}/verify-email?token=${token}\n\nThe authenticator is required the first time you sign in. The company is removed ${DEMO_DAYS} days after it is created. If you didn't ask for this, ignore it.`,
    );
  } catch {
    if (signupId) await deps.q(`update demo_signup set expires_at = $2 where id = $1`, [signupId, now.toISOString()]);
    if (createdUser) await deps.q(`delete from "user" where id = $1 and "emailVerified" = false`, [userId]);
    return { ok: false, error: "The confirmation email could not be sent. Try again later." };
  }

  return {
    ok: true,
    message: `Check ${email} for a confirmation link. The demo opens after you confirm it. The authenticator is required on the first sign-in, and the company is removed ${DEMO_DAYS} days later.`,
  };
}

/**
 * True when this link created the company. False when the link is no good.
 * A confirmed signup is also added to the leads shop's CRM (see leads.ts). That
 * step cannot fail the confirmation, and a second click on the link adds nothing new.
 */
export async function confirmIndustryDemo(
  q: Q,
  token: string,
  now: Date,
  opts: { owners?: readonly string[] } = {},
): Promise<boolean> {
  if (!/^[A-Za-z0-9_-]{40,64}$/.test(token)) return false;
  const rows = await q<{
    id: number;
    email: string;
    name: string;
    industry_id: string;
    user_id: string;
    ip: string;
    created_at: string | Date;
    expires_at: string | Date;
    verified_at: string | Date | null;
    wants_contact: boolean;
    message: string;
  }>(
    `select id, email, name, industry_id, user_id, ip, created_at, expires_at, verified_at, wants_contact, message
       from demo_signup where token_hash = $1`,
    [hashToken(token)],
  );
  const row = rows[0];
  if (!row) return false;
  const owners = opts.owners ?? ownerEmails();
  const addLead = async (verifiedAt: Date) =>
    recordDemoLead(
      q,
      {
        signupId: Number(row.id),
        email: row.email,
        name: row.name,
        industryId: row.industry_id,
        wantsContact: row.wants_contact === true,
        message: String(row.message ?? ""),
        signedUpAt: new Date(row.created_at),
        verifiedAt,
      },
      owners,
    );
  if (row.verified_at) {
    await addLead(new Date(row.verified_at));
    return true;
  }
  if (new Date(row.expires_at).getTime() <= now.getTime()) return false;
  const demo = industryDemoById(row.industry_id);
  if (!demo) return false;

  const shopId = demoShopId(demo.id, row.user_id);
  const have = await q<{ shop_id: string }>(`select shop_id from demo_company where owner_user_id = $1`, [row.user_id]);
  if (!have.length) {
    await q(`select pg_advisory_xact_lock($1::bigint)`, [DEMO_LIVE_LOCK]);
    const live = await count(q, `select count(*)::int as n from demo_company where expires_at > $1`, [now.toISOString()]);
    if (live >= DEMO_LIVE_CAP) return false;
    await applyIndustryDemo(q, demo, { userId: row.user_id, name: row.name, email: row.email }, shopId);
    await q(
      `insert into demo_company (shop_id, industry_id, owner_user_id, owner_email, signup_ip, created_at, expires_at)
       values ($1, $2, $3, $4, $5, $6, $7)`,
      [shopId, demo.id, row.user_id, row.email, row.ip, now.toISOString(), new Date(now.getTime() + DEMO_DAYS * DAY_MS).toISOString()],
    );
  }
  await q(`update "user" set "emailVerified" = true, "updatedAt" = $2 where id = $1 and lower(email) = $3`, [
    row.user_id,
    now.toISOString(),
    row.email,
  ]);
  await grantEnroll(q, row.user_id, "invite");
  await q(`delete from session where "userId" = $1`, [row.user_id]);
  await q(`update demo_signup set verified_at = $2 where id = $1 and verified_at is null`, [row.id, now.toISOString()]);
  await addLead(now);
  return true;
}

/** Why sign-in must stop, or null when this address is not waiting on a demo link. */
export async function demoSignInRefusal(q: Q, email: string, now: Date): Promise<string | null> {
  const value = cleanDemoEmail(email);
  if (!value) return null;
  let rows: { verified_at: string | Date | null; expires_at: string | Date }[] = [];
  try {
    rows = await q(
      `select verified_at, expires_at from demo_signup where lower(email) = $1 order by id desc limit 1`,
      [value],
    );
  } catch {
    return null;
  }
  const row = rows[0];
  if (!row || row.verified_at) return null;
  if (new Date(row.expires_at).getTime() <= now.getTime()) {
    return "That confirmation link has expired. Request a new demo from the home page.";
  }
  return "Confirm your email before signing in. The link is in your inbox.";
}

export async function industryDemoForUser(
  q: Q,
  userId: string,
  now: Date,
): Promise<{ label: string; days: number; expiresAt: string } | null> {
  const rows = await q<{ industry_id: string; expires_at: string | Date }>(
    `select c.industry_id, c.expires_at
       from demo_company c
       join employees e on e.shop_id = c.shop_id and e.user_id = $1 and e.active = true
      order by c.expires_at
      limit 1`,
    [userId],
  );
  const row = rows[0];
  if (!row) return null;
  const demo = industryDemoById(row.industry_id);
  const expires = new Date(row.expires_at);
  return {
    label: demo?.label ?? "demo",
    days: demoDaysLeft(expires, now),
    expiresAt: expires.toISOString(),
  };
}
