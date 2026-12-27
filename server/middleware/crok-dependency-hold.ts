/**
 * Module routes answer 503 JSON when that module is offline for maintenance
 * or a required dependency is down. Signed-out callers fall through so the
 * route can still answer 401. Diagnostics is not a held module.
 */
import { ensureDependencyPoll, dependencyPollAllowed } from "../../src/lib/dependencies/health.ts";
import { holdResponse, moduleForRequest } from "../../src/lib/dependencies/hold.server.ts";

interface HoldEvent {
  url: URL;
  req?: Request;
}

async function userIdFrom(request: Request | undefined): Promise<string | null> {
  if (!request) return null;
  try {
    const { sessionsConfigured, DEV_USER_ID } = await import("../../src/lib/auth/verify.server.ts");
    if (!sessionsConfigured()) {
      if (process.env.DATABASE_URL?.trim()) return null;
      return DEV_USER_ID;
    }
    const { auth } = await import("../../src/lib/auth/server.ts");
    const session = await auth.api.getSession({ headers: request.headers });
    const id = session?.user?.id;
    return typeof id === "string" && id ? id : null;
  } catch {
    return null;
  }
}

export default async function crokDependencyHold(
  event: HoldEvent,
  next: () => unknown | Promise<unknown>,
): Promise<unknown> {
  const path = event.url?.pathname || "/";
  const moduleId = moduleForRequest(path);
  if (!moduleId) return next();
  if (dependencyPollAllowed()) ensureDependencyPoll();
  const userId = await userIdFrom(event.req);
  if (!userId) return next();
  const held = await holdResponse(moduleId, userId);
  if (held) return held;
  return next();
}
