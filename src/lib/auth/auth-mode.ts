/**
 * Which sign-in CROK uses. Pure (no I/O) so node --test can import it.
 *
 *  - "local" (default): email + password and a required authenticator (shop_mfa).
 *    Lockout, rate limits and hardened sessions are on. The installer writes CROK_AUTH_MODE=local.
 *  - "broker": Grok gate identity + the Grok broker button, plus shop email/password.
 *    Only when CROK_AUTH_MODE=broker.
 *
 * Optional during the switch: CROK_AUTH_BROKER=1 shows the broker button while local mode
 * (password + required authenticator) stays the default.
 */
export type AuthMode = "broker" | "local";
type Env = Record<string, string | undefined>;

const on = (v: string | undefined) => ["1", "true", "on", "yes"].includes(String(v ?? "").trim().toLowerCase());

/**
 * Local installs require the authenticator cookie on every server function.
 * Broker mode checks MFA in the shell only. Auth-off dev (no sign-in) has no
 * authenticator to pass, so a missed office ticket must not lock the desk.
 */
export function mfaRequiredForRequests(env: Env): boolean {
  if (authMode(env) !== "local") return false;
  if (String(env.CROK_DEMO_MODE ?? "").trim() === "1") return false;
  if (String(env.VITE_AUTH_ENABLED ?? "").trim() === "false") return false;
  return true;
}

export function authMode(env: Env): AuthMode {
  const m = String(env.CROK_AUTH_MODE ?? "").trim().toLowerCase();
  if (m === "broker") return "broker";
  if (m === "local") return "local";
  return "local";
}

/** Grok broker / gate identity active? Always in broker mode; in local mode only if opted in. */
export function brokerEnabled(env: Env): boolean {
  return authMode(env) === "broker" || on(env.CROK_AUTH_BROKER);
}

export const LOCAL_AUTH = {
  minPasswordLength: 12,
  maxPasswordLength: 128,
  /** Absolute session life and sliding refresh (seconds). */
  sessionExpiresIn: 12 * 60 * 60,
  sessionUpdateAge: 60 * 60,
  /** Sensitive actions need a sign-in this recent (seconds). */
  freshAge: 10 * 60,
  lockout: { fails: 5, windowMin: 15, lockMin: 15 },
  ipLimit: { max: 30, windowMin: 15 },
} as const;

/** Lockout decision from the stored counters. */
export function lockoutState(row: { fails: number; locked_until: string | Date | null } | undefined, now = Date.now()) {
  if (!row) return { locked: false, retryMin: 0 };
  const until = row.locked_until ? new Date(row.locked_until).getTime() : 0;
  if (until > now) return { locked: true, retryMin: Math.max(1, Math.ceil((until - now) / 60_000)) };
  return { locked: false, retryMin: 0 };
}

/**
 * Owners (and developers) can't self-register a password: on installs they come from setup or
 * `crok admin create-owner`; on crok.us.com they sign in with their existing account. Otherwise
 * anyone who knew an owner email that had no password yet could claim it and enter CROKPIT.
 */
export function signUpRefusal(mode: AuthMode, isOwner: boolean): string | null {
  if (!isOwner) return null;
  if (mode === "local") return "The owner account is created during setup. Use the link from `crok admin create-owner`.";
  return "Owner accounts can't be created from this form. Sign in with your existing account.";
}
