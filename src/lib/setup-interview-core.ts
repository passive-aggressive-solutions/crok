/**
 * Installer phase 4: setup interview (pure helpers, no I/O).
 * Browser wizard behind a one-time token minted by `crok setup interview`.
 */
import { createHash, randomBytes } from "node:crypto";
import { passwordProblem } from "./auth/reset-core.ts";

export const SETUP_TOKEN_TTL_HOURS = 24;
export const SETUP_BAD_LINK =
  "This setup link is missing, expired, or already used. On the server run: sudo crok setup interview";
export const SETUP_RATE = {
  perIp: { max: 40, windowMin: 15 },
} as const;

export type SetupStep = "owner" | "passkey" | "company" | "mail" | "done";

export type SetupProgress = {
  complete: boolean;
  hasOwner: boolean;
  companyName: string;
  hasMail: boolean;
  mailSkipped: boolean;
  ownerEmail: string;
  /**
   * The owner chose a passkey instead of a password and has not enrolled one yet.
   * Setup stays on the passkey step until a passkey is saved, so the owner can always sign in.
   */
  ownerNeedsPasskey?: boolean;
};

/** Next step the wizard should show. */
export function nextSetupStep(p: SetupProgress): SetupStep {
  if (p.complete) return "done";
  if (!p.hasOwner) return "owner";
  if (p.ownerNeedsPasskey) return "passkey";
  if (!p.companyName.trim()) return "company";
  if (!p.hasMail && !p.mailSkipped) return "mail";
  return "done";
}

export function newSetupToken(): string {
  return randomBytes(32).toString("base64url");
}

export function hashSetupToken(token: string): string {
  return createHash("sha256").update(`crok-setup-token:${token}`).digest("hex");
}

export function looksLikeSetupToken(t: unknown): t is string {
  return typeof t === "string" && /^[A-Za-z0-9_-]{40,64}$/.test(t);
}

export function validOwnerEmail(email: string): boolean {
  return /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(String(email ?? "").trim());
}

export function ownerProblem(email: string, name: string, password: string): string | null {
  const mail = email.trim().toLowerCase();
  if (!validOwnerEmail(mail)) return "Enter a valid owner email.";
  if (name.trim().length > 120) return "Name is too long.";
  return passwordProblem(password, mail);
}

/** Passwordless owner (passkey at setup): the email and name rules, with no password. */
export function passwordlessOwnerProblem(email: string, name: string): string | null {
  const mail = email.trim().toLowerCase();
  if (!validOwnerEmail(mail)) return "Enter a valid owner email.";
  if (name.trim().length > 120) return "Name is too long.";
  return null;
}

/**
 * The owner passkey ceremony at setup is open only while the setup token is live, setup is not
 * finished, and the setup owner has no password. A passkey already saved is never replaced.
 */
export function ownerPasskeyRefusal(input: { complete: boolean; hasOwner: boolean; ownerHasPassword: boolean }): string | null {
  if (input.complete) return "Setup is already finished. Sign in at /login.";
  if (!input.hasOwner) return "Set the owner first.";
  if (input.ownerHasPassword) return "This owner signs in with a password. Add a passkey later in My settings.";
  return null;
}

export function companyProblem(name: string): string | null {
  const n = name.trim();
  if (!n) return "Enter your company name.";
  if (n.length > 120) return "Company name is too long.";
  return null;
}

/** Refuse the interview when DATABASE_URL isn't a real Postgres. */
export function setupRefusal(env: Record<string, string | undefined>): string | null {
  if (!/^postgres(ql)?:\/\//i.test(String(env.DATABASE_URL ?? "").trim())) {
    return "DATABASE_URL isn't set. Finish: sudo crok setup db";
  }
  return null;
}

export type SetupOwnerRow = { email?: string | null; source?: string | null };

/** A stored owner that is not the sample company. */
export function isRealOwner(row: SetupOwnerRow | null | undefined): boolean {
  const email = String(row?.email ?? "").trim().toLowerCase();
  if (!email.includes("@")) return false;
  if (row?.source === "sample") return false;
  if (email.endsWith("@sample.invalid")) return false;
  return true;
}

/**
 * crok status is complete when the wizard finished, or a real owner is already
 * stored (create-owner / adopt-sample). A sample-only owner still needs setup.
 * The wizard itself stays open until completed_at is set.
 */
export function setupIsComplete(input: {
  completedAt?: Date | string | null;
  owners?: SetupOwnerRow[] | null;
} = {}): boolean {
  if (input.completedAt) return true;
  return (input.owners ?? []).some(isRealOwner);
}
