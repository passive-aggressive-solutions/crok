import { getRequest } from "@tanstack/react-start/server";
import { gateIdentityEnabled } from "./gate-identity.server";
import { auth, authConfigured } from "./server";
import { isDemoMode } from "../demo/demo-core.ts";
import { sessionRowLive } from "./session-live.ts";

/** Demo instance: magic-link sessions count as real auth. */
const sessionAuthOn = () => authConfigured || gateIdentityEnabled() || isDemoMode();

/**
 * Server-side session resolution (server-only).
 *
 * Because this app runs its OWN Better Auth at same-origin `/api/auth/*`, the
 * session cookie is sent with every request to this app — server functions AND
 * SSR loaders included. So we resolve the user straight from the request cookies
 * via `auth.api.getSession` (no client-minted JWT needed). Never trust a
 * client-supplied user id — only the result of this verification.
 */

/** True when a real database is configured server-side. */
const databaseConfigured = Boolean(process.env.DATABASE_URL?.trim());

/** Re-export so callers can branch on it without importing `server.ts`. */
export { authConfigured };

if (databaseConfigured && !authConfigured && !isDemoMode()) {
  console.error(
    "[auth] DATABASE_URL is set but auth is disabled (VITE_AUTH_ENABLED=false) " +
      "— requireUserId() will reject every request (fail closed) rather than " +
      "share one dev user on a real database.",
  );
}

/** Dev fallback user id, used only when auth is disabled (VITE_AUTH_ENABLED=false). */
export const DEV_USER_ID = "dev-user";

/**
 * Thrown by `requireUserId` when the caller has no valid session. Carries
 * `status: 401`; the message is a stable contract — match
 * `err.message === "Unauthorized"` client-side to send the visitor to sign-in.
 */
export class UnauthorizedError extends Error {
  readonly status = 401;
  constructor() {
    super("Unauthorized");
    this.name = "UnauthorizedError";
  }
}

export type VerifiedUser = { id: string; email: string | null };

/** The signed-in person and the sign-in session the authenticator pass belongs to. */
export type VerifiedSession = { userId: string; email: string | null; sessionId: string };

/** True when a real sign-in session can exist (local, broker, or the demo). */
export function sessionsConfigured(): boolean {
  return sessionAuthOn();
}

/**
 * Resolve the signed-in user from the current request, or `null` when auth isn't
 * configured / nobody is signed in. Safe to call from server functions and SSR
 * loaders.
 *
 * `bearerToken` is for the LIVE PREVIEW: the app runs in a partitioned iframe
 * whose cookies don't reach the server, so `authMiddleware` forwards the session
 * as a bearer token, which we present as `Authorization: Bearer …` (the `bearer`
 * plugin resolves it). When deployed no token is passed and the cookie is used.
 */
export async function getVerifiedSession(bearerToken?: string): Promise<VerifiedSession | null> {
  if (!sessionAuthOn()) return null;
  const request = getRequest();
  if (!request) return null;
  let headers = request.headers;
  if (bearerToken) {
    headers = new Headers(request.headers);
    headers.set("Authorization", `Bearer ${bearerToken}`);
  }
  const session = await auth.api.getSession({ headers });
  const userId = session?.user?.id;
  const sessionId = session?.session?.id;
  if (!userId || !sessionId) return null;
  // The signed session_data cookie can outlive the row. A revoked device must
  // look signed out on this request, not like it still needs the authenticator.
  const { getSql } = await import("@/lib/db");
  const sql = await getSql();
  let row: { id: string; expiresAt: string | Date | null } | undefined;
  try {
    const rows = await sql.query<{ id: string; expiresAt: string | Date | null }>(
      `select id, "expiresAt" from "session" where id = $1 and "userId" = $2`,
      [sessionId, userId],
    );
    row = rows[0];
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (/does not exist|42P01/i.test(message)) return null;
    throw err;
  }
  if (!sessionRowLive(row)) return null;
  // A deactivated employee (no active employee row in any shop) is signed out on the next
  // request, even with a live session. Owner and developer emails are exempt.
  const { employmentAllowsLogin } = await import("./employment-lock.server");
  if (!(await employmentAllowsLogin(userId, session.user.email ?? null))) return null;
  return { userId, email: session.user.email ?? null, sessionId };
}

export async function getSessionUser(bearerToken?: string): Promise<VerifiedUser | null> {
  const session = await getVerifiedSession(bearerToken);
  if (!session) return null;
  return { id: session.userId, email: session.email };
}

/**
 * Resolve the current user id for a server function, or throw when unauthorized.
 * Prefer `authMiddleware` (`./middleware`), which calls this for you.
 * - Auth enabled -> the verified session user id; throws
 *   `UnauthorizedError` when signed out. Works in the sandbox preview too (real
 *   sign-in via the baked preview client).
 * - Auth disabled (`VITE_AUTH_ENABLED=false`) + `DATABASE_URL` set -> throw (fail
 *   closed): one shared dev user on a real database would let every visitor
 *   read/write everyone's rows.
 * - Auth disabled + no database -> the shared dev user id.
 */
export async function requireUserId(bearerToken?: string): Promise<string> {
  if (!sessionAuthOn()) {
    if (databaseConfigured) {
      throw new Error(
        "Auth is disabled (VITE_AUTH_ENABLED=false) but DATABASE_URL is set — " +
          "refusing to fall back to the shared dev user against a real database.",
      );
    }
    return DEV_USER_ID;
  }
  const user = await getSessionUser(bearerToken);
  if (!user) throw new UnauthorizedError();
  return user.id;
}
