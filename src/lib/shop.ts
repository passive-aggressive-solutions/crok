/**
 * Fallback owner for installs whose setup has not recorded an owner yet (the shop_owner
 * table is empty or missing). No owner email is built in: the list is empty unless
 * CROK_OWNER_EMAILS is set. Installs set the owner during setup (see owner-store.ts)
 * or with CROK_OWNER_EMAILS.
 */
export const LEGACY_OWNER_EMAILS: readonly string[] = [];

function envOwners(): string[] {
  const raw = typeof process !== "undefined" ? process.env?.CROK_OWNER_EMAILS ?? "" : "";
  return raw.split(",").map((e) => e.trim().toLowerCase()).filter((e) => e.includes("@"));
}

/** Owner(s) used when none are stored: CROK_OWNER_EMAILS if set, else none. */
export function fallbackOwnerEmails(): string[] {
  const env = envOwners();
  if (env.length) return env;
  // Local sign-in (installs): no built-in owner. The owner comes from setup / crok admin create-owner.
  if (typeof process !== "undefined" && localAuthMode(process.env ?? {})) return [];
  return [...LEGACY_OWNER_EMAILS];
}

function localAuthMode(env: Record<string, string | undefined>): boolean {
  return String(env.CROK_AUTH_MODE ?? "").trim().toLowerCase() !== "broker";
}

let currentOwners: string[] | null = null;

/** Replace the owner list (called by owner-store.ts after reading shop_owner). Empty = fallback. */
export function setOwnerEmails(emails: readonly string[]): void {
  const clean = [...new Set(emails.map(normalizeEmail).filter((e) => e.includes("@")))];
  currentOwners = clean.length ? clean : null;
}

/** Shop owner emails always have a seat and full access. */
export function ownerEmails(): string[] {
  return currentOwners ?? fallbackOwnerEmails();
}

/** Software developer seats — see every module, including ones not launched. */
export const DEVELOPER_EMAILS = ["dev@example.com"] as const;

export const SHOP_ORIGINS = [
  "https://crok.us.com",
  "https://estimate.crok.us.com",
] as const;

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function isOwnerEmail(email: string): boolean {
  return ownerEmails().includes(normalizeEmail(email));
}

export function isDeveloperEmail(email: string): boolean {
  return (DEVELOPER_EMAILS as readonly string[]).includes(normalizeEmail(email));
}

/** Install-owner and developer addresses. Directory import and invites both refuse this set. */
export function protectedShopEmails(): string[] {
  return [...new Set([...ownerEmails(), ...DEVELOPER_EMAILS].map(normalizeEmail).filter((email) => email.includes("@")))];
}

export const PROTECTED_SHOP_EMAIL = "That address belongs to the install and cannot be added here.";

/** Null when this address may be imported or invited. The same set for both. */
export function refuseProtectedShopEmail(
  email: string,
  protectedEmails: readonly string[] = protectedShopEmails(),
): string | null {
  const value = normalizeEmail(email);
  if (!value.includes("@")) return null;
  if (protectedEmails.map(normalizeEmail).includes(value)) return PROTECTED_SHOP_EMAIL;
  return null;
}

export function asOrigin(value: string): string {
  try {
    return new URL(value).origin;
  } catch {
    return value.replace(/\/+$/, "");
  }
}
