/**
 * A Better Auth cookie cache can still name a session after its row is gone.
 * The next request must treat that as signed out, not as "enter the authenticator".
 */

export function sessionRowLive(
  row: { id?: string | null; expiresAt?: string | Date | null } | null | undefined,
  now = Date.now(),
): boolean {
  if (!row?.id) return false;
  if (row.expiresAt == null || row.expiresAt === "") return false;
  const expires = new Date(row.expiresAt).getTime();
  return Number.isFinite(expires) && expires > now;
}

/** Unauthorized means the sign-in is gone. The authenticator is only for a live session. */
export function revokedSessionGoesToSignIn(message: string): boolean {
  return message === "Unauthorized";
}
