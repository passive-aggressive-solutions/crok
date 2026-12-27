import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { authMiddleware, authMiddlewareNoMfa } from "@/lib/auth/middleware";
import { getSql } from "@/lib/db";
import { noteChange } from "@/lib/changelog";
import { totpQrPng, totpQrSvg } from "@/lib/shop-qr";
import { refreshOwners } from "@/lib/owner-store";
import { MFA_NEEDS_INVITE, mayEnrollMfa } from "@/lib/auth/invite-core";
import { groupSecret, otpauthUrl, randomTotpSecret, totpOk } from "@/lib/totp";
import { firstLivePass, mintMfaPass, revokeAllMfaPasses, revokeSessionMfaPass, type Q } from "@/lib/auth/mfa-pass-core";
import { passkeySignInOffer, totpLoginRefusal, type PasskeySecond } from "@/lib/auth/passkey-policy-core";
import { passkeyCounts } from "@/lib/auth/passkey-policy.server";
import type { AuthenticationResponseJSON, RegistrationResponseJSON } from "@simplewebauthn/server";

const COOKIE = "crok_mfa";
/** Pre-rename cookie name. Still accepted, then rewritten as crok_mfa. Remove after the next release. */
const LEGACY_COOKIE = "boss_mfa";
const DAY_SEC = 12 * 60 * 60;
const LOCK_AFTER = 8;
const LOCK_MS = 15 * 60 * 1000;

export type MfaStatus = {
  enrolled: boolean;
  verified: boolean;
  email: string;
  locked: boolean;
  /** First sign-in still needs a default method for deletes, imports, and restores. */
  offerOpen: boolean;
  /** Next step after the password. `enroll` keeps the desk shut until a passkey exists. */
  second: PasskeySecond;
};

function cookieApi() {
  return import("@tanstack/react-start/server");
}

async function readCookie(name: string = COOKIE): Promise<string> {
  try {
    const { getCookie } = await cookieApi();
    return String(getCookie(name) || "");
  } catch {
    return "";
  }
}

async function writeCookie(token: string) {
  try {
    const mod = await cookieApi();
    let https = false;
    try {
      https = mod.getRequestUrl().protocol === "https:";
    } catch {
      const req = mod.getRequest();
      https = Boolean(req && new URL(req.url).protocol === "https:");
    }
    mod.setCookie(COOKIE, token, {
      httpOnly: true,
      path: "/",
      sameSite: "lax",
      maxAge: DAY_SEC,
      secure: https,
    });
  } catch {
    /* preview may still use the returned token */
  }
}

async function clearCookie() {
  try {
    const { deleteCookie } = await cookieApi();
    deleteCookie(COOKIE, { path: "/" });
    deleteCookie(LEGACY_COOKIE, { path: "/" });
  } catch {
    /* ignore */
  }
}

async function userEmail(sql: Awaited<ReturnType<typeof getSql>>, userId: string): Promise<string> {
  await refreshOwners();
  const rows = await sql.query<{ email: string }>(`select email from "user" where id = $1`, [userId]);
  return String(rows[0]?.email || "").toLowerCase();
}

function asQ(sql: Awaited<ReturnType<typeof getSql>>): Q {
  return (text, params) => sql.query(text, params ?? []);
}

async function mintOk(
  sql: Awaited<ReturnType<typeof getSql>>,
  userId: string,
  sessionId: string,
): Promise<string> {
  const token = await mintMfaPass(asQ(sql), userId, sessionId);
  await writeCookie(token);
  return token;
}

type ShopSql = Awaited<ReturnType<typeof getSql>>;

/** Authenticator codes stay for people who have no passkey and whose shop does not require one. */
async function refuseTotpLogin(sql: ShopSql, userId: string): Promise<void> {
  const email = await userEmail(sql, userId);
  const counts = await passkeyCounts(sql, email);
  if (!counts) return;
  const message = totpLoginRefusal(counts);
  if (message) throw new Error(message);
}

async function passkeyParty() {
  const { passkeyRelyingParty } = await import("@/lib/auth/mfa-passkey.server");
  const { publicOrigin } = await import("@/lib/public-origin");
  let origin = "";
  try {
    const { getRequestUrl } = await import("@tanstack/react-start/server");
    origin = getRequestUrl().origin;
  } catch {
    origin = publicOrigin(process.env) ?? "";
  }
  return passkeyRelyingParty(origin);
}

const passkeyCredential = z.custom<RegistrationResponseJSON>(
  (value) => Boolean(value) && typeof value === "object" && JSON.stringify(value).length < 16_000,
  "That passkey response was not accepted.",
);

const passkeyAssertion = z.custom<AuthenticationResponseJSON>(
  (value) => Boolean(value) && typeof value === "object" && JSON.stringify(value).length < 16_000,
  "That passkey response was not accepted.",
);

export const mfaStatus = createServerFn({ method: "GET" })
  .middleware([authMiddlewareNoMfa])
  .inputValidator(z.object({ token: z.string().optional() }).optional())
  .handler(async ({ context, data }): Promise<MfaStatus> => {
    const sql = await getSql();
    const email = await userEmail(sql, context.userId);
    // Demo instance: the single-use email link is the whole sign-in (no authenticator).
    if (process.env.CROK_DEMO_MODE?.trim() === "1") {
      return { enrolled: true, verified: true, email, locked: false, offerOpen: false, second: "authenticator" };
    }
    const row = (
      await sql.query<{ enabled: boolean; locked_until: string | null }>(
        `select enabled, locked_until from shop_mfa where user_id = $1`,
        [context.userId],
      )
    )[0];
    const cookie = await readCookie();
    const legacyCookie = await readCookie(LEGACY_COOKIE);
    const header = (data?.token || "").trim();
    const sessionId = context.sessionId;
    const q = asQ(sql);
    const live = await firstLivePass(q, context.userId, sessionId, [cookie, legacyCookie, header]);
    const verified = live !== null;
    // A pass found only in the old cookie or this tab's memory moves to the new cookie; nobody is re-prompted.
    if (live && live !== cookie) await writeCookie(live);
    if (legacyCookie) {
      try {
        const { deleteCookie } = await cookieApi();
        if (verified) deleteCookie(LEGACY_COOKIE, { path: "/" });
      } catch {
        /* ignore */
      }
    }
    const locked = row?.locked_until ? new Date(row.locked_until).getTime() > Date.now() : false;
    let offerOpen = false;
    if (verified && row?.enabled) {
      try {
        const offered = await sql.query<{ user_id: string }>(
          `select user_id from shop_mfa_offer where user_id = $1`,
          [context.userId],
        );
        offerOpen = offered.length === 0;
      } catch {
        offerOpen = false;
      }
    }
    const counts = await passkeyCounts(sql, email);
    const second = counts ? passkeySignInOffer(counts).second : "authenticator";
    return {
      enrolled: Boolean(row?.enabled),
      // A required passkey that is not enrolled yet does not open the desk, even with an authenticator pass.
      verified: verified && second !== "enroll",
      email,
      locked,
      offerOpen,
      second,
    };
  });

export const mfaBeginEnroll = createServerFn({ method: "POST" })
  .middleware([authMiddlewareNoMfa])
  .handler(async ({ context }) => {
    const sql = await getSql();
    await refuseTotpLogin(sql, context.userId);
    const existing = (
      await sql.query<{ enabled: boolean; secret: string }>(
        `select enabled, secret from shop_mfa where user_id = $1`,
        [context.userId],
      )
    )[0];
    if (existing?.enabled) {
      throw new Error("Authenticator is already on this account. Sign in with the six-digit code.");
    }
    if (!(await mayEnrollMfa((text, params) => sql.query(text, params), context.userId))) throw new Error(MFA_NEEDS_INVITE);
    let secret = String(existing?.secret || "")
      .replace(/[\s-]/g, "")
      .toUpperCase();
    if (!secret) {
      secret = randomTotpSecret();
      await sql.query(
        `insert into shop_mfa (user_id, secret, enabled, fails, locked_until, enrolled_at, updated_at)
         values ($1, $2, false, 0, null, null, now())
         on conflict (user_id) do update set
           secret = case
             when shop_mfa.enabled then shop_mfa.secret
             when coalesce(shop_mfa.secret, '') <> '' then shop_mfa.secret
             else excluded.secret
           end,
           enabled = shop_mfa.enabled,
           updated_at = now()`,
        [context.userId, secret],
      );
      const stored = (
        await sql.query<{ secret: string }>(`select secret from shop_mfa where user_id = $1`, [
          context.userId,
        ])
      )[0];
      secret = String(stored?.secret || secret);
    }
    const email = (await userEmail(sql, context.userId)) || "shop@crok";
    const url = otpauthUrl({ email, secret });
    const [svg, png] = await Promise.all([totpQrSvg(url), totpQrPng(url)]);
    return {
      secret,
      grouped: groupSecret(secret),
      compact: secret,
      url,
      email,
      svg,
      png,
    };
  });

export const mfaConfirmEnroll = createServerFn({ method: "POST" })
  .middleware([authMiddlewareNoMfa])
  .inputValidator(z.object({ code: z.string().min(6).max(8) }))
  .handler(async ({ context, data }) => {
    const sql = await getSql();
    await refuseTotpLogin(sql, context.userId);
    const row = (
      await sql.query<{ secret: string; enabled: boolean }>(
        `select secret, enabled from shop_mfa where user_id = $1`,
        [context.userId],
      )
    )[0];
    if (!row) throw new Error("Start enrollment first.");
    if (row.enabled) throw new Error("Already enrolled.");
    if (!(await mayEnrollMfa((text, params) => sql.query(text, params), context.userId))) throw new Error(MFA_NEEDS_INVITE);
    if (!(await totpOk(row.secret, data.code))) {
      throw new Error(
        "That code is wrong. Delete the old Proton entry. Type the letters on this page — letter O, not zero. SHA-1 / 6 digits / 30 seconds.",
      );
    }
    await sql.query(
      `update shop_mfa set enabled = true, fails = 0, locked_until = null, enrolled_at = now(), updated_at = now()
       where user_id = $1`,
      [context.userId],
    );
    const { recordTotpMethod } = await import("@/lib/auth/mfa-methods-core");
    await recordTotpMethod(asQ(sql), context.userId);
    const token = await mintOk(sql, context.userId, context.sessionId);
    await noteChange(context.userId, "security", "{who} turned on the authenticator.");
    return { ok: true as const, token };
  });

export const mfaVerify = createServerFn({ method: "POST" })
  .middleware([authMiddlewareNoMfa])
  .inputValidator(z.object({ code: z.string().min(6).max(8) }))
  .handler(async ({ context, data }) => {
    const sql = await getSql();
    await refuseTotpLogin(sql, context.userId);
    const row = (
      await sql.query<{ secret: string; enabled: boolean; fails: number; locked_until: string | null }>(
        `select secret, enabled, fails, locked_until from shop_mfa where user_id = $1`,
        [context.userId],
      )
    )[0];
    if (!row?.enabled) throw new Error("This account has no authenticator yet.");
    if (row.locked_until && new Date(row.locked_until).getTime() > Date.now()) {
      throw new Error("Too many bad codes. Wait 15 minutes.");
    }
    if (!(await totpOk(row.secret, data.code))) {
      const fails = Number(row.fails || 0) + 1;
      const lock = fails >= LOCK_AFTER ? new Date(Date.now() + LOCK_MS).toISOString() : null;
      await sql.query(`update shop_mfa set fails = $2, locked_until = $3, updated_at = now() where user_id = $1`, [
        context.userId,
        fails,
        lock,
      ]);
      if (lock) throw new Error("Too many bad codes. Wait 15 minutes.");
      throw new Error("That code is wrong.");
    }
    await sql.query(`update shop_mfa set fails = 0, locked_until = null, updated_at = now() where user_id = $1`, [
      context.userId,
    ]);
    const token = await mintOk(sql, context.userId, context.sessionId);
    await noteChange(context.userId, "security", "{who} signed in.");
    return { ok: true as const, token };
  });

export const acceptMfaEmailLink = createServerFn({ method: "POST" })
  .middleware([authMiddlewareNoMfa])
  .inputValidator(z.object({ token: z.string().min(20).max(128) }))
  .handler(async ({ context, data }) => {
    const sql = await getSql();
    const { acceptEmailLink } = await import("@/lib/auth/mfa-methods-core");
    const accepted = await acceptEmailLink(asQ(sql), context.userId, data.token.trim());
    if (!accepted.ok) throw new Error(accepted.message);
    return { ok: true as const };
  });

export const mfaClear = createServerFn({ method: "POST" })
  .middleware([authMiddlewareNoMfa])
  .handler(async ({ context }) => {
    const sql = await getSql();
    // This device is signing out. Only this session's pass is cleared.
    // The other devices keep their own passes until they sign out, or someone
    // uses Sign out everywhere / an admin reset.
    await revokeSessionMfaPass(asQ(sql), context.userId, context.sessionId);
    await clearCookie();
    return { ok: true as const };
  });

export const listMfaPeople = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const { assertDiagnosticsRead } = await import("@/lib/install-ops.server");
    await assertDiagnosticsRead(context.userId);
    const sql = await getSql();
    const { isShowcaseRead } = await import("@/lib/showcase.server");
    if (await isShowcaseRead(context.userId)) {
      const { shopIdFor } = await import("@/lib/access");
      const { maskMfaPersonForShowcase } = await import("@/lib/showcase-core");
      const shopId = await shopIdFor(context.userId);
      const rows = await sql.query<{ id: number; name: string; email: string }>(
        `select id, name, email from employees where active = true and shop_id = $1 and role <> 'showcase' order by name`,
        [shopId],
      );
      return rows.map((r) => {
        const masked = maskMfaPersonForShowcase({ email: r.email, enrolledAt: null });
        return {
          userId: `emp-${r.id}`,
          email: masked.email,
          name: r.name,
          enrolled: false,
          pending: false,
          enrolledAt: null,
        };
      });
    }
    // Read-only: this list never writes. (It used to backfill enrolled_at and remove a
    // stale user@northline.local login on every load; the backfill is now computed below.)
    const rows = await sql.query<{
      id: string;
      email: string;
      name: string;
      enabled: boolean | null;
      enrolled_at: string | null;
      updated_at: string | null;
    }>(
      `select u.id, u.email, u.name, m.enabled,
              case when m.enabled then coalesce(m.enrolled_at, m.updated_at) else m.enrolled_at end as enrolled_at,
              m.updated_at
       from "user" u
       left join shop_mfa m on m.user_id = u.id
       order by u.email`,
    );
    return rows.map((r) => ({
      userId: r.id,
      email: r.email,
      name: r.name,
      enrolled: Boolean(r.enabled),
      pending: r.enabled === false,
      enrolledAt: r.enrolled_at ? String(r.enrolled_at) : r.enabled === false && r.updated_at ? String(r.updated_at) : null,
    }));
  });

export const resetMfa = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .inputValidator(z.object({ userId: z.string().min(1) }))
  .handler(async ({ context, data }) => {
    const { assertInstallOps, diagnosticsSeatFor } = await import("@/lib/install-ops.server");
    const { diagnosticsWrite } = await import("@/lib/install-ops");
    const seat = await diagnosticsSeatFor(context.userId);
    // Software owner, IT admin, and developer reset from Diagnostics. A business owner uses the install-ops check.
    if (!diagnosticsWrite(seat)) await assertInstallOps(context.userId);
    const sql = await getSql();
    const target = (await userEmail(sql, data.userId)) || "an account";
    await revokeAllMfaPasses(asQ(sql), data.userId);
    await sql.query(`delete from shop_mfa where user_id = $1`, [data.userId]);
    const { clearUserMfaMethods } = await import("@/lib/auth/mfa-methods-core");
    await clearUserMfaMethods(asQ(sql), data.userId);
    await noteChange(context.userId, "security", `{who} reset the authenticator for ${target}.`);
    return { ok: true as const };
  });

async function requireSecond(sql: ShopSql, userId: string, second: PasskeySecond): Promise<void> {
  const email = await userEmail(sql, userId);
  const counts = await passkeyCounts(sql, email);
  const actual = counts ? passkeySignInOffer(counts).second : "authenticator";
  if (actual !== second) throw new Error(totpLoginRefusal(counts ?? { passkeys: 0, companyRequires: false }) ?? "That step is not the next one.");
}

/** Password is done. This person already has a passkey, so the desk opens only after it. */
export const mfaBeginPasskey = createServerFn({ method: "POST" })
  .middleware([authMiddlewareNoMfa])
  .handler(async ({ context }) => {
    const sql = await getSql();
    await requireSecond(sql, context.userId, "passkey");
    const { passkeysFor, openChallenge } = await import("@/lib/auth/mfa-methods-core");
    const q = asQ(sql);
    const keys = await passkeysFor(q, context.userId);
    if (!keys.length) throw new Error("Enroll a passkey before using it here.");
    const where = await passkeyParty();
    const { authenticationOptions } = await import("@/lib/auth/mfa-passkey.server");
    const options = await authenticationOptions({ rpID: where.rpID, allow: keys });
    const challengeId = await openChallenge(q, context.userId, "passkey-auth", "login.passkey", "", options.challenge, "passkey");
    return { challengeId, options };
  });

export const mfaFinishPasskey = createServerFn({ method: "POST" })
  .middleware([authMiddlewareNoMfa])
  .inputValidator(z.object({ challengeId: z.string().min(8).max(80), response: passkeyAssertion }))
  .handler(async ({ context, data }) => {
    const sql = await getSql();
    await requireSecond(sql, context.userId, "passkey");
    const { peekChallenge, takeChallenge, passkeysFor, bumpPasskeyCounter } = await import("@/lib/auth/mfa-methods-core");
    const q = asQ(sql);
    const pending = await peekChallenge(q, context.userId, data.challengeId, "passkey-auth");
    if ("ok" in pending) throw new Error(pending.message);
    const keys = await passkeysFor(q, context.userId);
    const key = keys.find((item) => item.id === data.response.id);
    if (!key) throw new Error("That passkey is not on this account.");
    const where = await passkeyParty();
    const { checkAuthentication } = await import("@/lib/auth/mfa-passkey.server");
    const checked = await checkAuthentication({
      response: data.response,
      expectedChallenge: pending.challenge,
      expectedOrigin: [where.origin],
      expectedRPID: where.rpID,
      credential: key,
    });
    const taken = await takeChallenge(q, context.userId, data.challengeId, "passkey-auth");
    if ("ok" in taken) throw new Error(taken.message);
    await bumpPasskeyCounter(q, checked.id, checked.counter);
    const token = await mintOk(sql, context.userId, context.sessionId);
    await noteChange(context.userId, "security", "{who} confirmed a passkey.");
    return { ok: true as const, token };
  });

/** Shop requires a passkey and this person has none. Enrollment is the step that opens the desk. */
export const mfaBeginPasskeyEnroll = createServerFn({ method: "POST" })
  .middleware([authMiddlewareNoMfa])
  .handler(async ({ context }) => {
    const sql = await getSql();
    await requireSecond(sql, context.userId, "enroll");
    const { passkeysFor, openChallenge } = await import("@/lib/auth/mfa-methods-core");
    const q = asQ(sql);
    const where = await passkeyParty();
    const { registrationOptions } = await import("@/lib/auth/mfa-passkey.server");
    const options = await registrationOptions({
      rpID: where.rpID,
      userId: context.userId,
      email: await userEmail(sql, context.userId),
      exclude: await passkeysFor(q, context.userId),
    });
    const challengeId = await openChallenge(q, context.userId, "passkey-reg", "login.enroll", "", options.challenge, "");
    return { challengeId, options };
  });

export const mfaFinishPasskeyEnroll = createServerFn({ method: "POST" })
  .middleware([authMiddlewareNoMfa])
  .inputValidator(z.object({ challengeId: z.string().min(8).max(80), response: passkeyCredential }))
  .handler(async ({ context, data }) => {
    const sql = await getSql();
    await requireSecond(sql, context.userId, "enroll");
    const { peekChallenge, takeChallenge, savePasskey } = await import("@/lib/auth/mfa-methods-core");
    const q = asQ(sql);
    const pending = await peekChallenge(q, context.userId, data.challengeId, "passkey-reg");
    if ("ok" in pending) throw new Error(pending.message);
    const where = await passkeyParty();
    const { checkRegistration } = await import("@/lib/auth/mfa-passkey.server");
    const cred = await checkRegistration({
      response: data.response,
      expectedChallenge: pending.challenge,
      expectedOrigin: [where.origin],
      expectedRPID: where.rpID,
    });
    const taken = await takeChallenge(q, context.userId, data.challengeId, "passkey-reg");
    if ("ok" in taken) throw new Error(taken.message);
    await savePasskey(q, context.userId, cred, true);
    const token = await mintOk(sql, context.userId, context.sessionId);
    await noteChange(context.userId, "security", "{who} enrolled a passkey.");
    return { ok: true as const, token };
  });
