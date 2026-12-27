/**
 * What the browser does when the server says "MFA required" in the middle of a page.
 *
 * The shop lock (MfaGate) checks the pass once when the page opens. A pass lasts 12 hours and
 * belongs to one sign-in, so a tab left open overnight, or a pass that was revoked, makes every
 * later server call answer "MFA required". Before this, each panel just printed that line in red
 * (and some, like Models, sat on "Loading..." forever). Now the first such answer sends the person
 * to the step-up screen (passkey first, then the secure email link, then the authenticator), and
 * the screen returns them to the page they were on. No framework imports, so node --test runs it.
 */

import { mfaHrefFor } from "../post-sign-in.ts";

export const MFA_REQUIRED_MESSAGE = "MFA required";

/** sessionStorage key holding the time (ms) of the last automatic step-up redirect in this tab. */
export const MFA_LAPSE_KEY = "crok.mfaLapseAt";

/** A second redirect inside this window means the step-up screen sent us back: stop and show the error. */
export const MFA_LAPSE_WINDOW_MS = 30_000;

const NO_REDIRECT_PREFIXES = ["/mfa", "/login", "/auth", "/api"];

/** True for the server's "MFA required" answer, however the error was wrapped on the way to the browser. */
export function isMfaRequiredError(err: unknown): boolean {
  if (!err) return false;
  if (typeof err === "string") return err.trim() === MFA_REQUIRED_MESSAGE;
  if (typeof err !== "object") return false;
  const rec = err as { message?: unknown; name?: unknown };
  if (rec.name === "MfaRequiredError") return true;
  return typeof rec.message === "string" && rec.message.trim() === MFA_REQUIRED_MESSAGE;
}

/**
 * Where to send the browser, or null to leave it alone (already on a sign-in screen, or we just
 * redirected and came straight back, which would loop).
 */
export function mfaLapseTarget(input: {
  pathname: string;
  search?: string;
  now: number;
  lastAt?: number | null;
}): string | null {
  const { pathname, now } = input;
  if (NO_REDIRECT_PREFIXES.some((p) => pathname === p || pathname.startsWith(`${p}/`))) return null;
  if (input.lastAt != null && Number.isFinite(input.lastAt) && now - input.lastAt < MFA_LAPSE_WINDOW_MS) return null;
  return mfaHrefFor(pathname, input.search ?? "");
}
