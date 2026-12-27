import { CrossSiteRequestError, assertSameSiteRequest } from "./isolation.server";
import { getSessionUser } from "./verify.server";

/**
 * Signed-in user id for a raw server route (`src/routes/api/*`), or null.
 *
 * Same checks `authMiddleware` applies to server functions: reject scripted
 * cross-site requests, then resolve the Better Auth session from the request
 * cookies. Server-only. Use with `authorizeRoute` from `@/lib/route-guards`.
 */
export async function routeSessionUserId(): Promise<string | null> {
  try {
    assertSameSiteRequest();
  } catch (err) {
    if (err instanceof CrossSiteRequestError) return null;
    throw err;
  }
  const user = await getSessionUser();
  return user?.id ?? null;
}
