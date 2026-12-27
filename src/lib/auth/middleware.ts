import { createMiddleware } from "@tanstack/react-start";

/**
 * Auth middleware for server functions — the standard way to get the caller's
 * verified user id. When deployed the session cookie is same-origin and rides
 * along automatically. In the live preview the client also forwards the bearer
 * token (partitioned cookies) via the `.client` hook below — call sites do not
 * thread it themselves.
 *
 *   import { createServerFn } from "@tanstack/react-start";
 *   import { getSql } from "@/lib/db";
 *   import { authMiddleware } from "@/lib/auth/middleware";
 *
 *   export const listTodos = createServerFn({ method: "GET" })
 *     .middleware([authMiddleware])
 *     .handler(async ({ context }) => {
 *       const sql = await getSql();
 *       return sql`select * from todos where user_id = ${context.userId}`;
 *     });
 *
 * Signed out with auth on (live preview included) -> throws `UnauthorizedError`
 * (see `verify.server.ts`). With auth disabled (`VITE_AUTH_ENABLED=false`, the
 * shipped default) it resolves the shared dev user — but throws instead when a
 * `DATABASE_URL` is also set, so an app without sign-in must not use this at
 * all. On the auth-on path, use it on every server function that touches
 * per-user data and scope every query by `context.userId`.
 */
/**
 * Signed in, MFA not yet required. ONLY for the MFA screens (status, enrol, verify) that a
 * signed-in person must reach before passing MFA. Everything else uses authMiddleware.
 */
export const authMiddlewareNoMfa = createMiddleware({ type: "function" })
  .client(async ({ next }) => {
    // Live preview (partitioned iframe): the session rides a bearer token, not a
    // cookie, so forward it to the server. Null when deployed (cookie auth), so
    // this is a no-op there.
    const { getBearerToken } = await import("./client");
    return next({ sendContext: { bearerToken: getBearerToken() ?? undefined } });
  })
  .server(async ({ next, context }) => {
    // ONLY import `*.server` modules here. This file is dual client/server
    // (bearer hook on the client). A plain `./isolation` path was renamed to
    // `isolation.server.ts` — keep this import in sync so image `tsc` resolves
    // it, and so Vite does not ship `@tanstack/react-start/server` to the browser.
    const { assertSameSiteRequest } = await import("./isolation.server");
    const { requireUserId, getVerifiedSession, sessionsConfigured, UnauthorizedError } = await import(
      "./verify.server"
    );
    // Reject scripted cross-site/sibling requests before touching per-user data.
    assertSameSiteRequest();
    if (!sessionsConfigured()) {
      const userId = await requireUserId(context.bearerToken);
      return next({ context: { userId, sessionId: "" } });
    }
    const session = await getVerifiedSession(context.bearerToken);
    if (!session) throw new UnauthorizedError();
    return next({ context: { userId: session.userId, sessionId: session.sessionId } });
  });

export const authMiddleware = createMiddleware({ type: "function" })
  .client(async ({ next }) => {
    // Live preview (partitioned iframe): the session rides a bearer token, not a
    // cookie, so forward it to the server. Null when deployed (cookie auth), so
    // this is a no-op there.
    const { getBearerToken } = await import("./client");
    // The tab's remembered MFA pass. The server accepts it when the crok_mfa cookie is missing,
    // exactly as the shop lock screen does.
    const { rememberedMfaToken } = await import("./mfa-remembered");
    return next({ sendContext: { bearerToken: getBearerToken() ?? undefined, mfaToken: rememberedMfaToken() } });
  })
  .server(async ({ next, context }) => {
    // ONLY import `*.server` modules here. This file is dual client/server
    // (bearer hook on the client). A plain `./isolation` path was renamed to
    // `isolation.server.ts` — keep this import in sync so image `tsc` resolves
    // it, and so Vite does not ship `@tanstack/react-start/server` to the browser.
    const { assertSameSiteRequest } = await import("./isolation.server");
    const { requireUserId, getVerifiedSession, sessionsConfigured, UnauthorizedError } = await import(
      "./verify.server"
    );
    // Reject scripted cross-site/sibling requests before touching per-user data.
    assertSameSiteRequest();
    const { assertMfaPassed } = await import("./mfa-enforce.server");
    if (!sessionsConfigured()) {
      const userId = await requireUserId(context.bearerToken);
      await assertMfaPassed(userId, "", context.mfaToken);
      const { refuseServerFn } = await import("@/lib/dependencies/hold.server");
      await refuseServerFn(userId);
      return next({ context: { userId, sessionId: "" } });
    }
    const session = await getVerifiedSession(context.bearerToken);
    if (!session) throw new UnauthorizedError();
    // Showcase sessions: verify link is still active, enforce global read-only, bypass MFA.
    const { showcaseSessionForUser } = await import("@/lib/showcase.server");
    const showcaseState = await showcaseSessionForUser(session.userId);
    if (showcaseState.kind === "invalid") throw new UnauthorizedError();
    if (showcaseState.kind === "active") {
      const { getRequest, setResponseStatus } = await import("@tanstack/react-start/server");
      const { isMutatingMethod, isShowcaseAllowedMutationPath, SHOWCASE_READ_ONLY_MESSAGE } = await import(
        "@/lib/showcase-core"
      );
      const req = getRequest();
      const pathname = req ? new URL(req.url).pathname : "";
      if (req && isMutatingMethod(req.method) && !isShowcaseAllowedMutationPath(pathname)) {
        setResponseStatus(403);
        const err = new Error(SHOWCASE_READ_ONLY_MESSAGE) as Error & { status?: number };
        err.status = 403;
        throw err;
      }
    } else {
      // Local sign-in (installs): MFA is enforced on the server too. No-op in broker mode.
      await assertMfaPassed(session.userId, session.sessionId, context.mfaToken);
    }
    const { refuseServerFn } = await import("@/lib/dependencies/hold.server");
    await refuseServerFn(session.userId);
    return next({ context: { userId: session.userId, sessionId: session.sessionId } });
  });
