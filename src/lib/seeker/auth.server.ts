/**
 * Job-seeker Better Auth instance, careers host ONLY (server-only).
 *
 * Fully separate from the employee instance in `@/lib/auth/server`:
 *   - own tables: seeker_user / seeker_session / seeker_account / seeker_verification / seeker_mfa
 *   - own secret: SEEKER_AUTH_SECRET (never BETTER_AUTH_SECRET)
 *   - own cookie: crok_seeker (host-only, Secure, HttpOnly, SameSite=Lax)
 *   - own base path: /api/seeker/auth, reachable only through the careers host gate
 *   - email + password with required email verification, TOTP MFA, no OAuth, no account linking
 * An employee session can never authenticate here and a seeker session can never authenticate
 * on the employee app: the tables, secret and cookie names all differ.
 */
import { betterAuth } from "better-auth";
import { twoFactor } from "better-auth/plugins";
import { Pool } from "pg";
import { getPglite } from "../db";
import { databaseUrlForClient, pgClientOptions } from "../../../scripts/db-ca.mjs";
import { poolExtra } from "../../../scripts/db-pool.mjs";
import { pgliteDialect } from "../auth/pglite-dialect";
import { AUTH_RATE_LIMIT_RULES } from "../auth/rate-limit";
import { careersHosts } from "../careers-core";
import { resolveMail } from "../system-mail-core";
import { sendSystemMail } from "../system-mail.server";
import {
  SEEKER_AUTH_BASE_PATH,
  SEEKER_COOKIE,
  SEEKER_COOKIE_NAMES,
  SEEKER_MFA_ISSUER,
  SEEKER_PASSWORD_MAX,
  SEEKER_PASSWORD_MIN,
  SEEKER_SESSION_DAYS,
  seekerAuthConfig,
  seekerTrustedOrigins,
} from "./seeker-core";

const env = (k: string) => process.env[k]?.trim() || undefined;

export function careersBaseUrl(): string {
  return (env("CAREERS_PUBLIC_URL") ?? "https://careers.crok.us.com").replace(/\/+$/, "");
}

async function seekerMail(to: string, subject: string, text: string, logLine: string): Promise<void> {
  if (resolveMail("careers", process.env).mode !== "smtp") {
    console.log(`[crok-careers] ${logLine}`);
    return;
  }
  await sendSystemMail("careers", { to, subject, text });
}

const seekerPools: Pool[] = [];

/** End careers pools on process shutdown. No-op when the careers host never opened one. */
export async function closeSeekerPool(): Promise<void> {
  const pending = seekerPools.splice(0, seekerPools.length);
  await Promise.all(pending.map((pool) => pool.end().catch(() => undefined)));
}

function build(secret: string) {
  const databaseUrl = databaseUrlForClient({ ...process.env, DATABASE_URL: env("DATABASE_URL") || "" }) || undefined;
  const database = databaseUrl
    ? new Pool(pgClientOptions(databaseUrl, poolExtra("seeker")))
    : { dialect: pgliteDialect(() => getPglite()), type: "postgres" as const };
  if (database instanceof Pool) seekerPools.push(database);

  return betterAuth({
    appName: "CROK Careers",
    baseURL: careersBaseUrl(),
    basePath: SEEKER_AUTH_BASE_PATH,
    secret,
    database,
    trustedOrigins: seekerTrustedOrigins(careersHosts(process.env), env("CAREERS_PUBLIC_URL")),

    user: { modelName: "seeker_user", deleteUser: { enabled: true } },
    session: {
      modelName: "seeker_session",
      expiresIn: 60 * 60 * 24 * SEEKER_SESSION_DAYS,
      updateAge: 60 * 60 * 24,
      freshAge: 60 * 15,
      cookieCache: { enabled: false },
    },
    account: { modelName: "seeker_account", accountLinking: { enabled: false } },
    verification: { modelName: "seeker_verification" },

    emailAndPassword: {
      enabled: true,
      requireEmailVerification: true,
      minPasswordLength: SEEKER_PASSWORD_MIN,
      maxPasswordLength: SEEKER_PASSWORD_MAX,
      revokeSessionsOnPasswordReset: true,
      resetPasswordTokenExpiresIn: 60 * 30,
      sendResetPassword: async ({ user, url }) => {
        await seekerMail(
          user.email,
          "Reset your careers password",
          `Someone asked to reset the password for your careers account.\n\nOpen this link within 30 minutes to choose a new one:\n\n${url}\n\nIf this wasn't you, ignore this email; your password stays the same.`,
          `seeker reset link for ${user.email}: ${url}`,
        );
      },
    },
    emailVerification: {
      sendOnSignUp: true,
      sendOnSignIn: true,
      autoSignInAfterVerification: false,
      expiresIn: 60 * 60 * 24,
      sendVerificationEmail: async ({ user, url }) => {
        await seekerMail(
          user.email,
          "Confirm your careers account",
          `Hi ${user.name},\n\nConfirm your email to finish creating your careers account:\n\n${url}\n\nThe link expires in 24 hours. If you didn't sign up, ignore this email and the account is never activated.`,
          `seeker verify link for ${user.email}: ${url}`,
        );
      },
    },

    // Better Auth's own limiter on top of ours (recruit_careers_hit); memory is fine per instance.
    // get-session is exempt. Sign-in, sign-up, reset, and two-factor stay strict.
    rateLimit: { enabled: true, window: 60, max: 30, customRules: AUTH_RATE_LIMIT_RULES },

    advanced: {
      useSecureCookies: false,
      disableCSRFCheck: false,
      defaultCookieAttributes: { secure: true, httpOnly: true, sameSite: "lax", path: "/" },
      cookies: {
        session_token: { name: SEEKER_COOKIE_NAMES.session_token },
        session_data: { name: SEEKER_COOKIE_NAMES.session_data },
        account_data: { name: SEEKER_COOKIE_NAMES.account_data },
        dont_remember: { name: SEEKER_COOKIE_NAMES.dont_remember },
        two_factor: { name: SEEKER_COOKIE_NAMES.two_factor },
      },
      // Anything not named above still lands under crok_seeker.*, never better-auth.*.
      cookiePrefix: SEEKER_COOKIE,
      crossSubDomainCookies: { enabled: false },
    },

    plugins: [
      twoFactor({
        issuer: SEEKER_MFA_ISSUER,
        schema: { twoFactor: { modelName: "seeker_mfa" } },
        twoFactorCookieMaxAge: 60 * 10,
        backupCodeOptions: { amount: 10, length: 10 },
      }),
    ],
  });
}

type SeekerAuth = ReturnType<typeof build>;
const g = globalThis as typeof globalThis & { __crokSeekerAuth__?: SeekerAuth };

/** The seeker auth instance, or null when SEEKER_AUTH_SECRET is not set (accounts stay off). */
export function seekerAuth(): SeekerAuth | null {
  const cfg = seekerAuthConfig(process.env);
  if (!cfg) return null;
  g.__crokSeekerAuth__ ??= build(cfg.secret);
  return g.__crokSeekerAuth__;
}

/** Idle-expiry heads-up (sent once, ~30 days before a profile is hidden). */
export async function seekerExpiryMail(_seekerId: string, email: string, expiresAt: Date): Promise<void> {
  const day = expiresAt.toISOString().slice(0, 10);
  await seekerMail(
    email,
    "Your careers profile is about to expire",
    `Your careers profile hasn't been updated in a while. On ${day} it will be hidden from employers, and 30 days after that your profile and resumes are deleted.\n\nTo keep it, sign in and save your profile:\n\n${careersBaseUrl()}/account/profile\n\nIf you're done looking, you don't need to do anything.`,
    `seeker expiry notice for ${email} (expires ${day})`,
  );
}
