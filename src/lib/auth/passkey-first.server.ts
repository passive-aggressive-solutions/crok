/**
 * Passwordless WebAuthn passkey sign-in: an enrolled passkey opens a session with no password.
 *
 * Supports both:
 *  - Discoverable (resident) passkey sign-in with no email entered: server looks up the returned
 *    credential ID in shop_mfa_passkey and resolves the account.
 *  - Email-scoped passkey sign-in when an email is entered: passes allowCredentials for enrolled
 *    accounts, or a deterministic decoy credential ID for unknown/unapproved/no-passkey emails so
 *    account existence is never leaked.
 *
 * Zero security bypasses: single-use short-TTL server challenge consumed atomically, full
 * @simplewebauthn verification (RP ID, origin, challenge, cryptographic signature, userVerification
 * required, sign-count/clone check), approved-email and employment-lock enforcement, per-IP and
 * per-email lockout enforcement, real Better Auth session creation, initial MFA pass (shop_mfa_ok)
 * minted for that session, and passkey_signin_ok / passkey_signin_failed audit logging.
 * Step-up MFA (shop_mfa_step) for major deletes, imports, and restores stays intact.
 */
import { randomBytes } from "node:crypto";
import type { BetterAuthPlugin } from "better-auth";
import { APIError, createAuthEndpoint } from "better-auth/api";
import { setSessionCookie } from "better-auth/cookies";
import { z } from "zod";
import type { AuthenticationResponseJSON } from "@simplewebauthn/server";
import { normalizeEmail } from "@/lib/shop";
import { passkeyFirstAllowed } from "./passkey-policy-core.ts";
import {
  PASSKEY_SIGNIN_ACTION,
  consumePasskeySignInChallenge as takeChallenge,
  fakeAllowCredentialId,
  findPasskeyCredentialById,
  openPasskeySignInChallenge,
  passkeySignInUserMatch,
} from "./passkey-signin-core.ts";

export const PASSKEY_FIRST_UNAVAILABLE = "Passkey sign-in is not available for this account. Sign in with your password.";
export const PASSKEY_FIRST_FAILED = "That passkey was not accepted.";
export const PASSKEY_FIRST_ACTION = PASSKEY_SIGNIN_ACTION;
const MFA_COOKIE = "crok_mfa";
const MFA_COOKIE_SEC = 12 * 60 * 60;

const optionsBody = z.object({
  email: z.string().trim().max(320).optional().default(""),
});

const verifyBody = z.object({
  email: z.string().trim().max(320).optional().default(""),
  challengeId: z.string().min(8).max(80),
  response: z.custom<AuthenticationResponseJSON>(
    (value) => Boolean(value) && typeof value === "object" && JSON.stringify(value).length < 16_000,
    PASSKEY_FIRST_FAILED,
  ),
});

type Sql = Awaited<ReturnType<typeof import("@/lib/db").getSql>>;

async function sqlAndQ() {
  const { getSql } = await import("@/lib/db");
  const sql: Sql = await getSql();
  const q = ((text: string, params: unknown[] = []) => sql.query(text, params)) as import("./mfa-methods-core.ts").Q;
  return { sql, q };
}

async function party(request: Request | undefined) {
  const { passkeyRelyingParty } = await import("./mfa-passkey.server.ts");
  const { resolvePasskeySignInOrigin } = await import("./passkey-signin-core.ts");
  const { publicOrigin, extraOrigins } = await import("@/lib/public-origin");
  const { SHOP_ORIGINS } = await import("@/lib/shop");
  // Caddy terminates TLS and proxies plain http, so resolve the browser-facing https origin
  // from the request's own host, x-forwarded-proto, and the configured public/trusted origins.
  const origin = resolvePasskeySignInOrigin({
    requestUrl: request?.url,
    forwardedProto: request?.headers.get("x-forwarded-proto"),
    publicOrigin: publicOrigin(process.env),
    trustedOrigins: [...SHOP_ORIGINS, ...extraOrigins(process.env)],
  });
  return passkeyRelyingParty(origin);
}

/** Resolve an approved, employed user ID for an email-scoped passkey options request, or null. */
async function eligibleUserForEmail(sql: Sql, email: string): Promise<string | null> {
  const value = normalizeEmail(email);
  if (!value || !value.includes("@")) return null;
  const { emailIsApproved } = await import("@/lib/approved-emails");
  if (!(await emailIsApproved(value))) return null;
  const rows = await sql.query<{ id: string }>(`select id from "user" where lower(email) = lower($1) limit 1`, [value]);
  const userId = rows[0]?.id ?? null;
  if (!userId) return null;
  const { employmentAllowsLogin } = await import("./employment-lock.server");
  if (!(await employmentAllowsLogin(userId, value))) return null;
  return userId;
}

export function passkeyFirstSignIn(): BetterAuthPlugin {
  return {
    id: "crok-passkey-first",
    endpoints: {
      passkeyFirstOptions: createAuthEndpoint(
        "/passkey-first/options",
        { method: "POST", body: optionsBody },
        async (ctx) => {
          const { sql, q } = await sqlAndQ();
          const where = await party(ctx.request);
          const { authenticationOptions } = await import("./mfa-passkey.server.ts");
          const email = normalizeEmail(ctx.body.email);

          // Discoverable (resident) passkey flow: no email required.
          if (!email) {
            const options = await authenticationOptions({ rpID: where.rpID });
            const challengeId = await openPasskeySignInChallenge(q, {
              userId: null,
              challenge: options.challenge,
            });
            return ctx.json({ challengeId, options });
          }

          // Email-scoped flow: pass allowCredentials only for approved, employed accounts with
          // enrolled passkeys; otherwise return a decoy challenge with identical shape/status.
          const userId = await eligibleUserForEmail(sql, email);
          if (userId) {
            const { passkeysFor } = await import("./mfa-methods-core.ts");
            const keys = await passkeysFor(q, userId);
            if (keys.length > 0) {
              const options = await authenticationOptions({ rpID: where.rpID, allow: keys });
              const challengeId = await openPasskeySignInChallenge(q, {
                userId,
                email,
                challenge: options.challenge,
              });
              return ctx.json({ challengeId, options });
            }
          }

          const decoyId = fakeAllowCredentialId(email, process.env.BETTER_AUTH_SECRET || "crok-passkey-decoy");
          const options = await authenticationOptions({ rpID: where.rpID, allow: [{ id: decoyId }] });
          return ctx.json({ challengeId: randomBytes(18).toString("hex"), options });
        },
      ),
      passkeyFirstVerify: createAuthEndpoint(
        "/passkey-first/verify",
        { method: "POST", body: verifyBody },
        async (ctx) => {
          const { sql, q } = await sqlAndQ();
          const { checkEmailLockout, recordPasskeySignInOutcome } = await import("./local-signin.server.ts");
          const { clientIp } = await import("@/lib/demo/demo-core");
          const { currentSocketAddress } = await import("@/lib/client-peer");
          const ip = clientIp(ctx.request?.headers, currentSocketAddress());
          const requestedEmail = normalizeEmail(ctx.body.email);
          const response = ctx.body.response;

          const cred = await findPasskeyCredentialById(q, response.id);
          if (!cred || !passkeySignInUserMatch(cred.email, requestedEmail)) {
            await recordPasskeySignInOutcome(ctx.request, {
              ok: false,
              email: requestedEmail,
              detail: !cred ? "unknown_credential" : "email_mismatch",
            }).catch(() => {});
            throw new APIError("UNAUTHORIZED", { message: PASSKEY_FIRST_FAILED });
          }

          const resolvedEmail = normalizeEmail(cred.email);
          const lock = await checkEmailLockout(sql, resolvedEmail, ip);
          if (lock.locked) {
            throw new APIError("TOO_MANY_REQUESTS", { message: lock.message });
          }

          const { emailIsApproved } = await import("@/lib/approved-emails");
          const { employmentAllowsLogin } = await import("./employment-lock.server");
          const { demoSignInRefusal } = await import("@/lib/industry-demo/signup.ts");
          const approved = await emailIsApproved(resolvedEmail);
          const employed = approved ? await employmentAllowsLogin(cred.userId, resolvedEmail) : false;
          const demoBlocked = employed ? await demoSignInRefusal(q, resolvedEmail, new Date()) : null;
          if (!approved || !employed || demoBlocked) {
            await recordPasskeySignInOutcome(ctx.request, {
              ok: false,
              email: resolvedEmail,
              userId: cred.userId,
              detail: !approved ? "unapproved" : !employed ? "employment_locked" : "demo_refused",
            }).catch(() => {});
            throw new APIError("UNAUTHORIZED", { message: PASSKEY_FIRST_FAILED });
          }

          // Consume the single-use challenge atomically so replay or concurrent reuse is impossible.
          const taken = await takeChallenge(q, {
            challengeId: ctx.body.challengeId,
            userId: cred.userId,
            email: resolvedEmail,
          });
          if (!taken.ok) {
            await recordPasskeySignInOutcome(ctx.request, {
              ok: false,
              email: resolvedEmail,
              userId: cred.userId,
              detail: taken.reason,
            }).catch(() => {});
            throw new APIError("UNAUTHORIZED", { message: PASSKEY_FIRST_FAILED });
          }

          const where = await party(ctx.request);
          const { checkAuthentication } = await import("./mfa-passkey.server.ts");
          let checked: { id: string; counter: number };
          try {
            checked = await checkAuthentication({
              response,
              expectedChallenge: taken.challenge,
              expectedOrigin: [where.origin],
              expectedRPID: where.rpID,
              credential: cred,
            });
          } catch {
            await recordPasskeySignInOutcome(ctx.request, {
              ok: false,
              email: resolvedEmail,
              userId: cred.userId,
              detail: "webauthn_failed",
            }).catch(() => {});
            throw new APIError("UNAUTHORIZED", { message: PASSKEY_FIRST_FAILED });
          }

          const { bumpPasskeyCounter } = await import("./mfa-methods-core.ts");
          await bumpPasskeyCounter(q, checked.id, checked.counter);

          const user = await ctx.context.internalAdapter.findUserById(cred.userId);
          if (!user) {
            await recordPasskeySignInOutcome(ctx.request, {
              ok: false,
              email: resolvedEmail,
              userId: cred.userId,
              detail: "user_missing",
            }).catch(() => {});
            throw new APIError("UNAUTHORIZED", { message: PASSKEY_FIRST_FAILED });
          }

          const session = await ctx.context.internalAdapter.createSession(user.id);
          if (!session) {
            await recordPasskeySignInOutcome(ctx.request, {
              ok: false,
              email: resolvedEmail,
              userId: user.id,
              detail: "session_refused",
            }).catch(() => {});
            throw new APIError("INTERNAL_SERVER_ERROR", { message: "Could not start the session. Try again." });
          }

          await setSessionCookie(ctx, { session, user });
          const { mintMfaPass } = await import("./mfa-pass-core.ts");
          const pass = await mintMfaPass(q, user.id, session.id);
          ctx.setCookie(MFA_COOKIE, pass, {
            httpOnly: true,
            path: "/",
            sameSite: "lax",
            maxAge: MFA_COOKIE_SEC,
            secure: where.origin.startsWith("https:"),
          });

          const { passkeyCounts } = await import("./passkey-policy.server.ts");
          const counts = await passkeyCounts(sql, resolvedEmail);
          const modeDetail = counts && passkeyFirstAllowed(counts)
            ? (taken.discoverable ? "passkey_only_discoverable" : "passkey_only")
            : (taken.discoverable ? "discoverable" : "email_scoped");
          await recordPasskeySignInOutcome(ctx.request, {
            ok: true,
            email: resolvedEmail,
            userId: user.id,
            detail: modeDetail,
          }).catch(() => {});

          const { noteChange } = await import("@/lib/changelog");
          await noteChange(user.id, "security", "{who} signed in with a passkey.").catch(() => {});
          return ctx.json({ ok: true as const, token: pass });
        },
      ),
    },
  } satisfies BetterAuthPlugin;
}
