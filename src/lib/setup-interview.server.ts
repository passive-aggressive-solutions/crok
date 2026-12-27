/**
 * Installer phase 4: setup interview (DB + mail). Called only behind a live setup token.
 * Refuses to run without a Postgres DATABASE_URL (setupRefusal). Token is single-use after finish; raw value never stored.
 */
import { hashPassword } from "better-auth/crypto";
import { getSql } from "@/lib/db";
import { refreshOwners } from "@/lib/owner-store";
import { normalizeEmail } from "@/lib/shop";
import { SMTP_PRESETS, validFrom, validHost, type SmtpPreset } from "@/lib/system-mail-core";
import { grantEnroll, type Q } from "@/lib/auth/invite-core";
import { passwordMismatch } from "@/lib/auth/password-match";
import { logAuthEvent, recent, requestBits } from "@/lib/auth/reset.server";
import {
  SETUP_BAD_LINK, SETUP_RATE, SETUP_TOKEN_TTL_HOURS,
  companyProblem, hashSetupToken, looksLikeSetupToken, nextSetupStep, ownerPasskeyRefusal, ownerProblem,
  passwordlessOwnerProblem,
  setupRefusal, type SetupProgress, type SetupStep,
} from "@/lib/setup-interview-core";

import type { RegistrationResponseJSON } from "@simplewebauthn/server";

type Sql = Awaited<ReturnType<typeof getSql>>;
const asQ = (sql: Sql): Q => ((text, params = []) => sql.query(text, params)) as Q;

async function stampHome(q: Q, employeeId: number, userId: string) {
  const { assignDefaultHomeOffice } = await import("@/lib/office-locations-core");
  await assignDefaultHomeOffice(q as import("@/lib/accounting-core").Query, employeeId, userId, userId);
}

async function ensureTables(sql: Sql): Promise<void> {
  // Migrations apply on service start; soft-check so a clear error beats a relation error.
  const r = await sql.query<{ n: string | null }>(`select to_regclass('crok_setup')::text as n`);
  if (!r[0]?.n) throw new Error("Setup tables are missing. Run: sudo crok migrate (or restart crok).");
}

export async function readProgress(sql: Sql): Promise<SetupProgress> {
  await ensureTables(sql);
  await refreshOwners();
  const { ownerEmails } = await import("@/lib/shop");
  const owners = ownerEmails();
  const row = (await sql.query<{
    company_name: string; completed_at: Date | null; mail_skipped: boolean; owner_user_id: string;
  }>(`select company_name, completed_at, mail_skipped, owner_user_id from crok_setup where id = 1`))[0];
  let hasMail = false;
  try {
    const m = await sql.query<{ n: number }>(
      `select count(*)::int as n from system_mail_settings where enabled and from_address <> ''`,
    );
    hasMail = Number(m[0]?.n ?? 0) > 0;
  } catch { /* 0063 not applied */ }
  const owner = await ownerSignIn(sql, row?.owner_user_id ?? "");
  return {
    ownerNeedsPasskey: owners.length > 0 && owner != null && !owner.hasPassword && owner.passkeys === 0,
    complete: Boolean(row?.completed_at),
    hasOwner: owners.length > 0,
    companyName: row?.company_name ?? "",
    hasMail,
    mailSkipped: Boolean(row?.mail_skipped),
    ownerEmail: owners[0] ?? "",
  };
}

/** Password and passkey count for the setup owner, or null when setup did not create the owner. */
async function ownerSignIn(sql: Sql, userId: string): Promise<{ hasPassword: boolean; passkeys: number } | null> {
  if (!userId) return null;
  try {
    const r = (await sql.query<{ has_password: boolean; passkeys: number }>(
      `select
         exists (
           select 1 from account a
           where a."userId" = $1 and a."providerId" = 'credential' and coalesce(a.password, '') <> ''
         ) as has_password,
         (select count(*)::int from shop_mfa_passkey k where k.user_id = $1) as passkeys`,
      [userId],
    ))[0];
    return { hasPassword: Boolean(r?.has_password), passkeys: Number(r?.passkeys ?? 0) || 0 };
  } catch {
    return null;
  }
}

async function ipLimited(sql: Sql, ip: string): Promise<boolean> {
  return (await recent(sql, "setup_interview", "ip", ip, SETUP_RATE.perIp.windowMin)) >= SETUP_RATE.perIp.max;
}

/** Peek a live (unused, unexpired) setup token. Does not consume it. */
async function peekToken(sql: Sql, token: string): Promise<boolean> {
  if (!looksLikeSetupToken(token)) return false;
  const r = await sql.query<{ n: number }>(
    `select count(*)::int as n from crok_setup_token
     where token_hash = $1 and used_at is null and expires_at > now()`,
    [hashSetupToken(token)],
  );
  return Number(r[0]?.n ?? 0) > 0;
}

async function requireLiveToken(sql: Sql, token: string, ip: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const refusal = setupRefusal(process.env);
  if (refusal) return { ok: false, error: refusal };
  if (await ipLimited(sql, ip)) return { ok: false, error: "Too many tries. Wait 15 minutes and try again." };
  if (!(await peekToken(sql, token))) {
    await logAuthEvent(sql, { event: "setup_interview", ip, detail: "bad_or_expired_token" });
    return { ok: false, error: SETUP_BAD_LINK };
  }
  return { ok: true };
}

export type SetupStatusView = {
  ok: true;
  step: SetupStep;
  progress: SetupProgress;
} | { ok: false; error: string };

export async function getSetupStatus(token: string, req: Request | null): Promise<SetupStatusView> {
  const sql = await getSql();
  const { ip } = requestBits(req);
  const gate = await requireLiveToken(sql, token, ip);
  if (!gate.ok) return gate;
  const progress = await readProgress(sql);
  return { ok: true, step: nextSetupStep(progress), progress };
}

export async function submitOwner(
  token: string,
  input: { email: string; name: string; password: string; confirmPassword: string; passwordless?: boolean },
  req: Request | null,
): Promise<{ ok: true; email: string; step: SetupStep } | { ok: false; error: string }> {
  const sql = await getSql();
  const q = asQ(sql);
  const { ip } = requestBits(req);
  const gate = await requireLiveToken(sql, token, ip);
  if (!gate.ok) return gate;
  const progress = await readProgress(sql);
  if (progress.complete) return { ok: false, error: "Setup is already finished. Sign in at /login." };
  if (progress.hasOwner) return { ok: false, error: "An owner is already set. Continue with the next step." };
  const passwordless = input.passwordless === true;
  if (!passwordless) {
    const mismatch = passwordMismatch(input.password, input.confirmPassword);
    if (mismatch) return { ok: false, error: mismatch };
  }
  const problem = passwordless
    ? passwordlessOwnerProblem(input.email, input.name)
    : ownerProblem(input.email, input.name, input.password);
  if (problem) return { ok: false, error: problem };
  const email = normalizeEmail(input.email);
  const name = (input.name.trim() || email.split("@")[0]!).slice(0, 120);

  try {
    const claimed = await sql.query<{ email: string }>(
      `insert into shop_owner (email, source) select $1, 'setup' where not exists (select 1 from shop_owner) returning email`,
      [email],
    );
    if (!claimed.length) {
      return { ok: false, error: "An owner was set at the same time. Refresh and continue." };
    }
    let userId = (await sql.query<{ id: string }>(`select id from "user" where lower(email) = $1 limit 1`, [email]))[0]?.id;
    if (!userId) {
      userId = crypto.randomUUID();
      await sql.query(
        `insert into "user" (id, name, email, "emailVerified", "createdAt", "updatedAt") values ($1,$2,$3,true,now(),now())`,
        [userId, name, email],
      );
    } else {
      await sql.query(`update "user" set name = $2, "emailVerified" = true, "updatedAt" = now() where id = $1`, [userId, name]);
    }
    // Passwordless owner: no password is stored. The next step enrolls the owner passkey.
    if (!passwordless) {
      const hash = await hashPassword(input.password);
      const upd = await sql.query(
        `update account set password = $2, "updatedAt" = now() where "userId" = $1 and "providerId" = 'credential' returning id`,
        [userId, hash],
      );
      if (!upd.length) {
        await sql.query(
          `insert into account (id, "accountId", "providerId", "userId", password, "createdAt", "updatedAt")
           values ($1,$2,'credential',$2,$3,now(),now())`,
          [crypto.randomUUID(), userId, hash],
        );
      }
    }
    // Owner employee row (shop_id = user id, same as seedShop). Access comes from isOwnerEmail.
    const emp = await sql.query<{ id: number }>(
      `select id from employees where shop_id = $1 and (user_id = $1 or lower(email) = $2) limit 1`,
      [userId, email],
    );
    if (!emp[0]) {
      const created = await sql.query<{ id: number }>(
        `insert into employees (shop_id, user_id, name, email, role, active) values ($1,$1,$2,$3,'owner',true) returning id`,
        [userId, name, email],
      );
      if (created[0]) await stampHome(q, created[0].id, userId);
    } else {
      await sql.query(
        `update employees set user_id = $1, name = $2, email = $3, role = 'owner', active = true where id = $4`,
        [userId, name, email, emp[0].id],
      );
      await stampHome(q, emp[0].id, userId);
    }
    await grantEnroll(q, userId, "setup");
    await sql.query(
      `insert into crok_setup (id, owner_user_id, updated_at) values (1,$1,now())
       on conflict (id) do update set owner_user_id = excluded.owner_user_id, updated_at = now()`,
      [userId],
    );
    await logAuthEvent(sql, { event: "setup_owner", userId, email, ip, detail: passwordless ? "created_passwordless" : "created" });
    await refreshOwners(true);
  } catch (e) {
    return { ok: false, error: String((e as Error).message ?? e).slice(0, 300) };
  }
  const next = await readProgress(sql);
  return { ok: true, email, step: nextSetupStep(next) };
}

export async function submitCompany(
  token: string,
  companyName: string,
  req: Request | null,
): Promise<{ ok: true; step: SetupStep } | { ok: false; error: string }> {
  const sql = await getSql();
  const { ip } = requestBits(req);
  const gate = await requireLiveToken(sql, token, ip);
  if (!gate.ok) return gate;
  const progress = await readProgress(sql);
  if (progress.complete) return { ok: false, error: "Setup is already finished." };
  if (!progress.hasOwner) return { ok: false, error: "Set the owner first." };
  const problem = companyProblem(companyName);
  if (problem) return { ok: false, error: problem };
  const name = companyName.trim().slice(0, 120);
  await sql.query(
    `insert into crok_setup (id, company_name, updated_at) values (1,$1,now())
     on conflict (id) do update set company_name = excluded.company_name, updated_at = now()`,
    [name],
  );
  await logAuthEvent(sql, { event: "setup_company", email: progress.ownerEmail, ip, detail: name.slice(0, 80) });
  const next = await readProgress(sql);
  return { ok: true, step: nextSetupStep(next) };
}

export type SetupMailInput = {
  skip?: boolean;
  preset?: string;
  host?: string;
  port?: number;
  username?: string;
  password?: string;
  fromAddress?: string;
};

export async function submitMail(
  token: string,
  data: SetupMailInput,
  req: Request | null,
): Promise<{ ok: true; step: SetupStep } | { ok: false; error: string }> {
  const sql = await getSql();
  const { ip } = requestBits(req);
  const gate = await requireLiveToken(sql, token, ip);
  if (!gate.ok) return gate;
  const progress = await readProgress(sql);
  if (progress.complete) return { ok: false, error: "Setup is already finished." };
  if (!progress.hasOwner) return { ok: false, error: "Set the owner first." };
  if (progress.ownerNeedsPasskey) return { ok: false, error: "Add the owner passkey first." };
  if (!progress.companyName.trim()) return { ok: false, error: "Set the company name first." };

  const ownerUserId = (await sql.query<{ owner_user_id: string }>(`select owner_user_id from crok_setup where id = 1`))[0]?.owner_user_id
    || (await sql.query<{ id: string }>(`select id from "user" where lower(email) = $1 limit 1`, [progress.ownerEmail]))[0]?.id
    || "";

  if (data.skip) {
    await sql.query(
      `update crok_setup set mail_skipped = true, updated_at = now() where id = 1`,
    );
    await logAuthEvent(sql, { event: "setup_mail", email: progress.ownerEmail, ip, detail: "skipped" });
    const next = await readProgress(sql);
    return { ok: true, step: nextSetupStep(next) };
  }

  const preset = (data.preset && data.preset in SMTP_PRESETS ? data.preset : "custom") as SmtpPreset;
  const host = (data.host ?? SMTP_PRESETS[preset].host ?? "").trim();
  const port = Number(data.port ?? SMTP_PRESETS[preset].port ?? 587);
  const username = (data.username ?? "").trim();
  const fromAddress = (data.fromAddress ?? "").trim();
  if (!validHost(host)) return { ok: false, error: "Enter the SMTP server name, like smtp-relay.brevo.com." };
  if (!validFrom(fromAddress)) return { ok: false, error: 'Enter a From address, like "Your Company <no-reply@example.com>".' };
  if (!Number.isInteger(port) || port < 1 || port > 65535) return { ok: false, error: "Port must be 1–65535." };

  const shopId = ownerUserId || progress.ownerEmail;
  const { sealSecret, resealIfNeeded } = await import("@/lib/system-mail-secret");
  let sealed = data.password ? sealSecret(data.password) : "";
  if (!sealed) {
    try {
      const prev = (await sql.query<{ password_sealed: string }>(
        `select password_sealed from system_mail_settings where shop_id = $1`,
        [shopId],
      ))[0]?.password_sealed;
      const next = prev ? resealIfNeeded(prev) : null;
      if (next) sealed = next;
    } catch {
      /* keep the stored blob when it cannot be read */
    }
  }
  await sql.query(
    `insert into system_mail_settings (shop_id, preset, host, port, username, password_sealed, from_address, enabled, updated_by, updated_at)
     values ($1,$2,$3,$4,$5,$6,$7,true,$8,now())
     on conflict (shop_id) do update set preset = excluded.preset, host = excluded.host, port = excluded.port,
       username = excluded.username,
       password_sealed = case when $6 = '' then system_mail_settings.password_sealed else excluded.password_sealed end,
       from_address = excluded.from_address, enabled = true, updated_by = excluded.updated_by, updated_at = now()`,
    [shopId, preset, host, port, username, sealed, fromAddress, ownerUserId || "setup"],
  );
  await sql.query(`update crok_setup set mail_skipped = false, updated_at = now() where id = 1`);
  await logAuthEvent(sql, { event: "setup_mail", email: progress.ownerEmail, ip, detail: "saved" });
  const next = await readProgress(sql);
  return { ok: true, step: nextSetupStep(next) };
}

export async function testMail(
  token: string,
  to: string,
  req: Request | null,
): Promise<{ ok: boolean; message: string }> {
  const sql = await getSql();
  const { ip } = requestBits(req);
  const gate = await requireLiveToken(sql, token, ip);
  if (!gate.ok) return { ok: false, message: gate.error };
  const progress = await readProgress(sql);
  if (!progress.hasOwner) return { ok: false, message: "Set the owner first." };
  const ownerUserId = (await sql.query<{ owner_user_id: string }>(`select owner_user_id from crok_setup where id = 1`))[0]?.owner_user_id || "";
  const shopId = ownerUserId || progress.ownerEmail;
  const { sendSystemMail } = await import("@/lib/system-mail.server");
  try {
    const st = await sendSystemMail("system", {
      to: to.trim().toLowerCase(),
      subject: "CROK system mail test",
      text: "This is a test from the CROK setup interview. If you got it, password resets and invites can reach your people.",
    }, { shopId, immediate: true });
    const message = st === "logged" ? "Written to the server log (log-only mode)." : `Sent to ${to.trim().toLowerCase()}.`;
    await sql.query(
      `update system_mail_settings set last_test_at = now(), last_test_ok = true, last_test_message = $2 where shop_id = $1`,
      [shopId, message],
    ).catch(() => {});
    return { ok: true, message };
  } catch (e) {
    const message = String((e as Error).message ?? e).slice(0, 300);
    await sql.query(
      `update system_mail_settings set last_test_at = now(), last_test_ok = false, last_test_message = $2 where shop_id = $1`,
      [shopId, message],
    ).catch(() => {});
    return { ok: false, message };
  }
}

export async function finishSetup(
  token: string,
  req: Request | null,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const sql = await getSql();
  const { ip } = requestBits(req);
  const gate = await requireLiveToken(sql, token, ip);
  if (!gate.ok) return gate;
  const progress = await readProgress(sql);
  if (progress.complete) {
    await burnToken(sql, token);
    return { ok: true };
  }
  if (!progress.hasOwner) return { ok: false, error: "Set the owner first." };
  if (progress.ownerNeedsPasskey) return { ok: false, error: "Add the owner passkey first." };
  if (!progress.companyName.trim()) return { ok: false, error: "Set the company name first." };
  // Mail is optional (skip or configure).
  await sql.query(`update crok_setup set completed_at = now(), updated_at = now() where id = 1`);
  await burnToken(sql, token);
  await logAuthEvent(sql, { event: "setup_complete", email: progress.ownerEmail, ip, detail: "ok" });
  return { ok: true };
}

async function burnToken(sql: Sql, token: string): Promise<void> {
  if (!looksLikeSetupToken(token)) return;
  await sql.query(`update crok_setup_token set used_at = now() where token_hash = $1 and used_at is null`, [
    hashSetupToken(token),
  ]);
}


async function setupPasskeyParty(req: Request | null) {
  const { passkeyRelyingParty } = await import("@/lib/auth/mfa-passkey.server");
  let origin = "";
  try {
    origin = req ? new URL(req.url).origin : "";
  } catch {
    origin = "";
  }
  if (!origin) {
    const { publicOrigin } = await import("@/lib/public-origin");
    origin = publicOrigin(process.env) ?? "";
  }
  return passkeyRelyingParty(origin);
}

async function setupOwnerForPasskey(sql: Sql): Promise<{ ok: true; userId: string; email: string } | { ok: false; error: string }> {
  const progress = await readProgress(sql);
  const row = (await sql.query<{ owner_user_id: string }>(`select owner_user_id from crok_setup where id = 1`))[0];
  const userId = row?.owner_user_id || "";
  const owner = await ownerSignIn(sql, userId);
  const refusal = ownerPasskeyRefusal({
    complete: progress.complete,
    hasOwner: progress.hasOwner && Boolean(userId),
    ownerHasPassword: owner == null ? true : owner.hasPassword,
  });
  if (refusal) return { ok: false, error: refusal };
  return { ok: true, userId, email: progress.ownerEmail };
}

/**
 * Passwordless owner enrollment, step 1: WebAuthn registration options for the setup owner.
 * Behind the live setup token only. User verification is required.
 */
export async function beginOwnerPasskey(
  token: string,
  req: Request | null,
): Promise<{ ok: true; challengeId: string; options: unknown } | { ok: false; error: string }> {
  const sql = await getSql();
  const { ip } = requestBits(req);
  const gate = await requireLiveToken(sql, token, ip);
  if (!gate.ok) return gate;
  const owner = await setupOwnerForPasskey(sql);
  if (!owner.ok) return owner;
  try {
    const where = await setupPasskeyParty(req);
    const { passkeysFor, openChallenge } = await import("@/lib/auth/mfa-methods-core");
    const { registrationOptions } = await import("@/lib/auth/mfa-passkey.server");
    const q = asQ(sql) as unknown as import("@/lib/auth/mfa-methods-core").Q;
    const options = await registrationOptions({
      rpID: where.rpID,
      userId: owner.userId,
      email: owner.email,
      exclude: await passkeysFor(q, owner.userId),
    });
    const challengeId = await openChallenge(q, owner.userId, "passkey-reg", "setup.owner-passkey", "", options.challenge, "");
    return { ok: true, challengeId, options };
  } catch (e) {
    return { ok: false, error: String((e as Error).message ?? e).slice(0, 300) };
  }
}

/** Passwordless owner enrollment, step 2: verify and save the owner passkey. Existing passkeys stay. */
export async function finishOwnerPasskey(
  token: string,
  challengeId: string,
  response: RegistrationResponseJSON,
  req: Request | null,
): Promise<{ ok: true; step: SetupStep } | { ok: false; error: string }> {
  const sql = await getSql();
  const { ip } = requestBits(req);
  const gate = await requireLiveToken(sql, token, ip);
  if (!gate.ok) return gate;
  const owner = await setupOwnerForPasskey(sql);
  if (!owner.ok) return owner;
  try {
    const where = await setupPasskeyParty(req);
    const { peekChallenge, takeChallenge, savePasskey } = await import("@/lib/auth/mfa-methods-core");
    const { checkRegistration } = await import("@/lib/auth/mfa-passkey.server");
    const q = asQ(sql) as unknown as import("@/lib/auth/mfa-methods-core").Q;
    const pending = await peekChallenge(q, owner.userId, challengeId, "passkey-reg");
    if ("ok" in pending) return { ok: false, error: pending.message };
    if (pending.action !== "setup.owner-passkey") return { ok: false, error: "That passkey was not accepted." };
    const cred = await checkRegistration({
      response,
      expectedChallenge: pending.challenge,
      expectedOrigin: [where.origin],
      expectedRPID: where.rpID,
    });
    const taken = await takeChallenge(q, owner.userId, challengeId, "passkey-reg");
    if ("ok" in taken) return { ok: false, error: taken.message };
    await savePasskey(q, owner.userId, cred, true);
    await logAuthEvent(sql, { event: "setup_owner", userId: owner.userId, email: owner.email, ip, detail: "passkey_enrolled" });
  } catch (e) {
    return { ok: false, error: String((e as Error).message ?? e).slice(0, 300) };
  }
  return { ok: true, step: nextSetupStep(await readProgress(sql)) };
}
