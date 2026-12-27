/**
 * Job-seeker accounts on the careers host (resume bank MVP, step 1). Pure helpers, no I/O.
 *
 * Seekers are a separate identity pool: their own Better Auth instance, their own tables
 * (seeker_*), their own cookie (crok_seeker). Nothing here may read or write the employee
 * "user"/"session" tables or the employee session cookie, and the employee app never accepts
 * a seeker cookie.
 */
import { passwordMismatch } from "../auth/password-match.ts";
import type { RateRule } from "../careers-core.ts";

type Env = Record<string, string | undefined>;

/** Seeker session cookie. Host-only (no Domain), so it never reaches crok.us.com. */
export const SEEKER_COOKIE = "crok_seeker";
export const SEEKER_COOKIE_NAMES = {
  session_token: SEEKER_COOKIE,
  session_data: `${SEEKER_COOKIE}_data`,
  account_data: `${SEEKER_COOKIE}_acct`,
  dont_remember: `${SEEKER_COOKIE}_dr`,
  two_factor: `${SEEKER_COOKIE}_2fa`,
} as const;

/** Employee cookie names a seeker request must never carry through or set. */
export const EMPLOYEE_COOKIE_PREFIX = "__Host-grok-auth.";

export const SEEKER_AUTH_BASE_PATH = "/api/seeker/auth";
export const SEEKER_MFA_ISSUER = "CROK Careers";
export const SEEKER_PASSWORD_MIN = 12;
export const SEEKER_PASSWORD_MAX = 128;
export const SEEKER_SESSION_DAYS = 14;
export const SEEKER_CONSENT_VERSION = "2026-10-15.seeker.2";

export function seekerConsentText(): string {
  return (
    "I agree to the careers site terms (/terms) and privacy notice (/privacy). My profile starts anonymous and employers see my contact details only after I accept a request. My account is separate from any employer's staff system. " +
    "I can delete my account at any time from My account."
  );
}

/* ---------- Routes ---------- */

export type SeekerRoute =
  | { kind: "account_home" }
  | { kind: "signup" }
  | { kind: "signin" }
  | { kind: "signout" }
  | { kind: "verify_sent" }
  | { kind: "mfa_setup" }
  | { kind: "mfa_verify" }
  | { kind: "forgot" }
  | { kind: "reset" }
  | { kind: "delete" }
  | { kind: "profile" }
  | { kind: "profile_delete" }
  | { kind: "resume_upload" }
  | { kind: "resume_delete" }
  | { kind: "resume_file"; id: number }
  | { kind: "export" }
  | { kind: "inbox" }
  | { kind: "inbox_item"; id: number }
  | { kind: "auth_api"; path: string };

const ACCOUNT_PAGES: Record<string, SeekerRoute["kind"]> = {
  "/account": "account_home",
  "/account/signup": "signup",
  "/account/signin": "signin",
  "/account/signout": "signout",
  "/account/verify-sent": "verify_sent",
  "/account/mfa": "mfa_setup",
  "/account/mfa/verify": "mfa_verify",
  "/account/forgot": "forgot",
  "/account/reset": "reset",
  "/account/delete": "delete",
  "/account/profile": "profile",
  "/account/profile/delete": "profile_delete",
  "/account/resume": "resume_upload",
  "/account/resume/delete": "resume_delete",
  "/account/export": "export",
  "/account/inbox": "inbox",
};

/**
 * Only these Better Auth endpoints are exposed on the careers host. Everything else
 * (admin, list-users, OAuth, etc.) is a 404 even if a plugin would serve it.
 */
export const SEEKER_AUTH_API_ALLOW = new Set([
  "/verify-email",
  "/reset-password", // GET /reset-password/:token callback is matched below
  "/get-session",
]);

export function seekerRoute(pathname: string): SeekerRoute | null {
  const p = pathname.replace(/\/+$/, "") || "/";
  const page = ACCOUNT_PAGES[p];
  if (page) return { kind: page } as SeekerRoute;
  const file = /^\/account\/resume\/(\d{1,9})$/.exec(p);
  if (file) return { kind: "resume_file", id: Number(file[1]) };
  const inbox = /^\/account\/inbox\/(\d{1,12})$/.exec(p);
  if (inbox) return { kind: "inbox_item", id: Number(inbox[1]) };
  if (p.startsWith(`${SEEKER_AUTH_BASE_PATH}/`)) {
    const rest = p.slice(SEEKER_AUTH_BASE_PATH.length);
    if (SEEKER_AUTH_API_ALLOW.has(rest) || /^\/reset-password\/[A-Za-z0-9_-]{8,200}$/.test(rest)) return { kind: "auth_api", path: rest };
  }
  return null;
}

export function seekerMethodAllowed(r: SeekerRoute, method: string): boolean {
  const m = method.toUpperCase();
  if (m === "GET" || m === "HEAD") return !["signout", "resume_upload", "resume_delete"].includes(r.kind);
  if (m === "POST") return !["verify_sent", "auth_api", "resume_file", "export", "inbox"].includes(r.kind);
  return false;
}

/** Pages a signed-out visitor may open. */
export function seekerRouteIsPublic(kind: SeekerRoute["kind"]): boolean {
  return ["signup", "signin", "verify_sent", "mfa_verify", "forgot", "reset", "auth_api"].includes(kind);
}

/** Only same-site relative paths under /account are allowed as post-sign-in targets. */
export function safeNext(next: string | null | undefined): string {
  const n = (next ?? "").trim();
  if (!/^\/account(\/[A-Za-z0-9/_-]*)?$/.test(n)) return "/account";
  return n;
}

/* ---------- Input checks ---------- */

export function normEmail(e: string | null | undefined): string {
  return (e ?? "").trim().toLowerCase();
}

export function emailOk(e: string): boolean {
  return e.length <= 254 && /^[^\s@<>"]+@[^\s@<>"]+\.[a-z]{2,}$/i.test(e);
}

export type SignupInput = { name: string; email: string; password: string; consent: boolean };
export type SignupCheck = { ok: true; value: SignupInput } | { ok: false; error: string };

export function checkSignup(f: { name?: string | null; email?: string | null; password?: string | null; confirm?: string | null; consent?: string | null }): SignupCheck {
  const name = (f.name ?? "").trim().replace(/\s+/g, " ");
  const email = normEmail(f.email);
  const password = f.password ?? "";
  const confirm = f.confirm ?? "";
  if (name.length < 1 || name.length > 100) return { ok: false, error: "Enter your name (100 characters max)." };
  if (!emailOk(email)) return { ok: false, error: "Enter a valid email address." };
  const mismatch = passwordMismatch(password, confirm);
  if (mismatch) return { ok: false, error: mismatch };
  const pw = passwordProblem(password, email);
  if (pw) return { ok: false, error: pw };
  if (f.consent !== "yes") return { ok: false, error: "Please agree to the terms and privacy notice." };
  return { ok: true, value: { name, email, password, consent: true } };
}

export function passwordProblem(pw: string, email = ""): string | null {
  if (pw.length < SEEKER_PASSWORD_MIN) return `Use at least ${SEEKER_PASSWORD_MIN} characters.`;
  if (pw.length > SEEKER_PASSWORD_MAX) return `Use ${SEEKER_PASSWORD_MAX} characters or fewer.`;
  if (/^(.)\1+$/.test(pw)) return "That password is too easy to guess.";
  const local = email.split("@")[0] ?? "";
  if (local.length >= 4 && pw.toLowerCase().includes(local.toLowerCase())) return "Don't use your email in your password.";
  return null;
}

export function totpCodeOk(c: string | null | undefined): c is string {
  return typeof c === "string" && /^\d{6}$/.test(c.trim());
}

export function backupCodeOk(c: string | null | undefined): c is string {
  return typeof c === "string" && /^[A-Za-z0-9-]{8,24}$/.test(c.trim());
}

/* ---------- Rate limits (stored in recruit_careers_hit) ---------- */

export function seekerSignupRules(ipHash: string, emailHash: string | null): RateRule[] {
  const r: RateRule[] = [
    { bucket: `seeker-signup:ip:${ipHash}`, windowMinutes: 60, max: 5 },
    { bucket: `seeker-signup:ip-day:${ipHash}`, windowMinutes: 1440, max: 20 },
  ];
  if (emailHash) r.push({ bucket: `seeker-signup:email:${emailHash}`, windowMinutes: 1440, max: 3 });
  return r;
}

export function seekerSigninRules(ipHash: string, emailHash: string | null): RateRule[] {
  const r: RateRule[] = [{ bucket: `seeker-signin:ip:${ipHash}`, windowMinutes: 15, max: 20 }];
  if (emailHash) r.push({ bucket: `seeker-signin:email:${emailHash}`, windowMinutes: 15, max: 8 });
  return r;
}

export function seekerMfaRules(ipHash: string): RateRule[] {
  return [{ bucket: `seeker-mfa:ip:${ipHash}`, windowMinutes: 15, max: 10 }];
}

export function seekerUploadRules(seekerId: string): RateRule[] {
  return [
    { bucket: `seeker-upload:${seekerId}`, windowMinutes: 60, max: 10 },
    { bucket: `seeker-upload-day:${seekerId}`, windowMinutes: 1440, max: 30 },
  ];
}

export function seekerExportRules(seekerId: string): RateRule[] {
  return [{ bucket: `seeker-export:${seekerId}`, windowMinutes: 60, max: 10 }];
}

export function seekerMailRules(ipHash: string, emailHash: string): RateRule[] {
  return [
    { bucket: `seeker-mail:ip:${ipHash}`, windowMinutes: 60, max: 5 },
    { bucket: `seeker-mail:email:${emailHash}`, windowMinutes: 60, max: 3 },
  ];
}

/* ---------- Origins / cookies ---------- */

/** Careers origins seeker auth trusts. Only careers hosts, never the employee app. */
export function seekerTrustedOrigins(hosts: string[], publicUrl: string | undefined): string[] {
  const set = new Set<string>();
  for (const h of hosts) if (h) set.add(`https://${h}`);
  if (publicUrl) {
    try {
      set.add(new URL(publicUrl).origin);
    } catch {
      /* ignore */
    }
  }
  return [...set];
}

/** Drop any employee auth cookie from a header so the seeker pool can never see one. */
export function stripEmployeeCookies(cookieHeader: string | null): string {
  if (!cookieHeader) return "";
  return cookieHeader
    .split(";")
    .map((c) => c.trim())
    .filter((c) => c && !c.startsWith(EMPLOYEE_COOKIE_PREFIX) && !c.startsWith("__Secure-better-auth") && !c.startsWith("better-auth"))
    .join("; ");
}

/** True when a Set-Cookie line is one of ours (seeker). Anything else is dropped. */
export function isSeekerSetCookie(line: string): boolean {
  const name = line.split("=")[0]?.trim() ?? "";
  return name === SEEKER_COOKIE || name.startsWith(`${SEEKER_COOKIE}_`) || name.startsWith(`${SEEKER_COOKIE}.`);
}

/** Seeker auth is on only when mail + a secret are configured, so verify/reset links can go out. */
export function seekerAuthConfig(env: Env): { secret: string } | null {
  if (env.CAREERS_SEEKERS_ENABLED?.trim() === "false") return null;
  const secret = env.SEEKER_AUTH_SECRET?.trim();
  if (!secret || secret.length < 32) return null;
  return { secret };
}

/** POSTs must come from a careers origin (in addition to Better Auth's own origin check). */
export function sameOriginPost(origin: string | null, referer: string | null, hosts: string[]): boolean {
  const src = origin && origin !== "null" ? origin : referer;
  if (!src) return false;
  try {
    const u = new URL(src);
    return u.protocol === "https:" && hosts.includes(u.hostname.toLowerCase());
  } catch {
    return false;
  }
}

/** Pull the base32 secret out of an otpauth:// URI so people can type it into an app by hand. */
export function totpSecretFromUri(uri: string): string {
  try {
    return (new URL(uri).searchParams.get("secret") ?? "").replace(/(.{4})/g, "$1 ").trim();
  } catch {
    return "";
  }
}
