/** Pure helpers for password reset / email verification. No I/O so node --test can import it. */
import { createHash, randomBytes } from "node:crypto";

export const RESET_TTL_MIN = 30;
export const VERIFY_TTL_MIN = 24 * 60;
export const OWNER_RECOVERY_TTL_MIN = 60;
export const RATE = {
  perEmail: { max: 3, windowMin: 15 },
  perIp: { max: 10, windowMin: 15 },
  confirmPerIp: { max: 20, windowMin: 15 },
} as const;

/** The same answer whether or not the account exists (no enumeration). */
export const RESET_REQUEST_REPLY =
  "If that email has a CROK password, a reset link is on its way. It works once and expires in 30 minutes.";

export function newToken(): string {
  return randomBytes(32).toString("base64url");
}
export function hashToken(token: string): string {
  return createHash("sha256").update(`crok-auth-token:${token}`).digest("hex");
}
export function hashEmail(email: string): string {
  return createHash("sha256").update(`crok-auth-email:${email.trim().toLowerCase()}`).digest("hex").slice(0, 32);
}
export function looksLikeToken(t: unknown): t is string {
  return typeof t === "string" && /^[A-Za-z0-9_-]{40,64}$/.test(t);
}

/** Off unless CROK_PASSWORD_RESET=1 (production signs in through the Grok broker today). */
export function resetFlagOn(env: Record<string, string | undefined>): boolean {
  return ["1", "true", "on", "yes"].includes(String(env.CROK_PASSWORD_RESET ?? "").trim().toLowerCase());
}

export function passwordProblem(pw: string, email = ""): string | null {
  if (typeof pw !== "string" || pw.length < 12) return "Use at least 12 characters.";
  if (pw.length > 128) return "Use 128 characters or fewer.";
  if (email && pw.toLowerCase().includes(email.split("@")[0]!.toLowerCase()) && email.split("@")[0]!.length >= 4) return "Don't use your email name in the password.";
  if (new Set(pw).size < 5) return "Use a less repetitive password.";
  return null;
}

/** Public base URL for links. Never trusts the Host header unless it is a known origin. */
export function linkBase(env: Record<string, string | undefined>, requestOrigin: string | null, trusted: readonly string[]): string | null {
  const fixed = (env.CROK_PUBLIC_URL || env.BETTER_AUTH_URL || "").trim().replace(/\/+$/, "");
  if (/^https?:\/\//.test(fixed)) return fixed;
  if (requestOrigin && trusted.includes(requestOrigin)) return requestOrigin;
  return null;
}
