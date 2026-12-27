import { createHmac } from "node:crypto";
import { env } from "@/lib/env.server";

/** Office tickets live 5 minutes: long enough to open an editor, short enough to be useless if leaked. */
const TICKET_TTL_SECONDS = 5 * 60;
const UID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/** True when this server can mint a ticket. Short or missing secrets are "not configured", not an error. */
export function officeAutosaveConfigured(): boolean {
  const secret = env("OFFICE_TICKET_SECRET");
  return Boolean(secret && secret.length >= 32);
}

/**
 * Mint a short-lived ticket that office.crok.us.com (the office container signer) trusts as
 * proof of who the caller is: base64url(JSON{uid,exp}) "." base64url(HMAC-SHA256).
 * The same OFFICE_TICKET_SECRET lives in the office unit environment on the office container.
 */
export function mintOfficeTicket(userId: string): { ticket: string; expiresAt: number } {
  const secret = env("OFFICE_TICKET_SECRET");
  if (!secret || secret.length < 32) throw new Error("Office autosave is not configured.");
  if (!UID_RE.test(userId)) throw new Error("This account id cannot use the office apps.");
  const exp = Math.floor(Date.now() / 1000) + TICKET_TTL_SECONDS;
  const body = Buffer.from(JSON.stringify({ uid: userId, exp })).toString("base64url");
  const sig = createHmac("sha256", secret).update(body).digest("base64url");
  return { ticket: `${body}.${sig}`, expiresAt: exp };
}

/**
 * Admin ticket for the signer's /cubby/admin/* endpoints (transfer a removed
 * user's My Files to the owner, quota overrides). Server-side only: callers must
 * have checked owner/developer rights first. Never sent to a browser.
 */
export function mintOfficeAdminTicket(userId: string): { ticket: string; expiresAt: number } {
  const secret = env("OFFICE_TICKET_SECRET");
  if (!secret || secret.length < 32) throw new Error("Office autosave is not configured.");
  if (!UID_RE.test(userId)) throw new Error("This account id cannot use the office apps.");
  const exp = Math.floor(Date.now() / 1000) + 120;
  const body = Buffer.from(JSON.stringify({ uid: userId, exp, role: "admin" })).toString("base64url");
  const sig = createHmac("sha256", secret).update(body).digest("base64url");
  return { ticket: `${body}.${sig}`, expiresAt: exp };
}
