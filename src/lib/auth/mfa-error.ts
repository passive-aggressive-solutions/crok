/**
 * The server answers "MFA required" when this sign-in has no live authenticator pass (it
 * lasts 12 hours, and a screen that loads data later can find it gone). The screen must
 * offer the normal sign-in check, never leave that text as a dead end.
 */
export const MFA_REQUIRED_MESSAGE = "MFA required";

export function isMfaRequired(error: unknown): boolean {
  return error instanceof Error && error.message.trim() === MFA_REQUIRED_MESSAGE;
}
