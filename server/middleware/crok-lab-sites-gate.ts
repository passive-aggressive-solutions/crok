/**
 * Hidden sample-sites gallery (/lab/sites). Only the software owner may see that it exists.
 *
 * A page route renders its own not-found inside the route, which leaves traces in the HTML (a preload for the
 * route chunk, its head tags). So for anyone who is not the owner, signed out or signed in, this middleware
 * points the request at an address that does not exist before the router runs. The answer is then exactly the
 * plain 404 an unknown address gets. The owner passes through unchanged.
 *
 * Runs before TanStack Start. Only the exact gallery path is touched; the site files under /lab/sites/<variant>/
 * are served by their own owner-gated handler, which already answers a plain 404.
 */
import { isLabGalleryPath, isLabSitesOwner, labGalleryRewrite } from "../../src/lib/lab-sites-core.ts";

interface GateEvent {
  url: URL;
  req: Request;
}

async function callerIsOwner(headers: Headers): Promise<boolean> {
  try {
    const { auth } = await import("../../src/lib/auth/server.ts");
    const { sessionsConfigured } = await import("../../src/lib/auth/verify.server.ts");
    if (!sessionsConfigured()) {
      // Auth off (local preview only, never with a real database): same rule as the route session check.
      const { requireUserId } = await import("../../src/lib/auth/verify.server.ts");
      const { labEmailForUser } = await import("../../src/lib/lab-sites.server.ts");
      return isLabSitesOwner(await labEmailForUser(await requireUserId()));
    }
    const session = await auth.api.getSession({ headers });
    const userId = session?.user?.id;
    const sessionId = session?.session?.id;
    if (!userId || !sessionId) return false;
    const { getSql } = await import("../../src/lib/db.ts");
    const { sessionRowLive } = await import("../../src/lib/auth/session-live.ts");
    const sql = await getSql();
    const rows = await sql.query<{ id: string; expiresAt: string | Date | null }>(
      `select id, "expiresAt" from "session" where id = $1 and "userId" = $2`,
      [sessionId, userId],
    );
    if (!sessionRowLive(rows[0])) return false;
    const { employmentAllowsLogin } = await import("../../src/lib/auth/employment-lock.server.ts");
    if (!(await employmentAllowsLogin(userId, session.user.email ?? null))) return false;
    const { labEmailForUser } = await import("../../src/lib/lab-sites.server.ts");
    return isLabSitesOwner(await labEmailForUser(userId));
  } catch {
    return false;
  }
}

export default async function crokLabSitesGate(
  event: GateEvent,
  next: () => unknown | Promise<unknown>,
): Promise<unknown> {
  const path = event.url?.pathname || "";
  if (isLabGalleryPath(path)) {
    const owner = await callerIsOwner(event.req?.headers ?? new Headers());
    const target = labGalleryRewrite(path, owner);
    if (target) {
      try {
        event.url.pathname = target;
      } catch {
        // Could not rewrite: fall through to the route, whose own gate still answers not found.
      }
    }
  }
  return next();
}
