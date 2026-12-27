/**
 * Per-company showcase links (/showcase/<token>) and global read-only guardrail.
 *
 * 1. Handles GET /showcase/<token> before the remote gate: validates the link,
 *    logs the visit, mints (or reuses) a throwaway guest session locked strictly
 *    to link.shop_id, sets the signed session cookie, and redirects to /.
 * 2. Blocks all mutating HTTP requests (POST, PUT, PATCH, DELETE) from active
 *    showcase sessions (except /api/auth/sign-out) with 403 "Showcase mode is read-only".
 * 3. Rejects expired or revoked showcase sessions immediately with 401.
 * 4. Blocks /import for showcase sessions.
 */
import {
  SHOWCASE_HEADERS,
  SHOWCASE_IMPORT_BLOCKED_MESSAGE,
  SHOWCASE_READ_ONLY_MESSAGE,
  isMutatingMethod,
  isShowcaseAllowedMutationPath,
  isShowcasePath,
  parseShowcasePath,
  validateShowcaseEntry,
} from "../../src/lib/showcase-core.ts";
import { socketAddressFrom, trustedClientIp } from "../../src/lib/client-ip.ts";
import { hasSessionCookie } from "../../src/lib/remote-gate.ts";
import type { RateState } from "../../src/lib/pipeline-live-core.ts";

interface ShowcaseEvent {
  url: URL;
  req: Request;
}

const rate: RateState = new Map();

function plainShowcasePage(status: number, message: string): Response {
  const safe = message.replace(/[<>&"]/g, "");
  const html = `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>Showcase</title>
<body style="margin:2rem;font-family:sans-serif;background:#1c1f22;color:#e8e6e3">
<p>${safe}</p>
</body>
</html>
`;
  return new Response(html, {
    status,
    headers: {
      "content-type": "text/html; charset=utf-8",
      ...SHOWCASE_HEADERS,
    },
  });
}

export default async function crokLinkShowcaseMiddleware(
  event: ShowcaseEvent,
  next: () => unknown | Promise<unknown>,
): Promise<unknown> {
  const path = event.url?.pathname || "";

  // 1. Entry point: /showcase/<token>
  if (isShowcasePath(path)) {
    const method = (event.req.method || "GET").toUpperCase();
    if (method !== "GET" && method !== "HEAD") {
      return plainShowcasePage(405, "Method not allowed.");
    }
    const parsed = parseShowcasePath(path);
    if (!parsed) {
      return plainShowcasePage(404, "Showcase link not found.");
    }
    try {
      const { dbShowcaseStore, createShowcaseGuestSession } = await import("../../src/lib/showcase.server.ts");
      const ip = trustedClientIp(event.req.headers, socketAddressFrom(event));
      const userAgent = event.req.headers.get("user-agent") ?? "";
      const result = await validateShowcaseEntry({
        token: parsed.token,
        ip,
        userAgent,
        now: new Date(),
        store: dbShowcaseStore(),
        rate,
      });
      if (!result.ok) {
        return plainShowcasePage(result.status, result.message);
      }
      const proto = event.req.headers.get("x-forwarded-proto") || event.url.protocol.replace(/:$/, "");
      const secure = proto === "https";
      const guest = await createShowcaseGuestSession({
        linkId: result.link.id,
        shopId: result.link.shopId,
        linkExpiresAt: result.link.expiresAt ?? new Date(Date.now() + 3_600_000),
        requestHeaders: event.req.headers,
        secure,
      });
      const headers = new Headers({
        location: "/",
        ...SHOWCASE_HEADERS,
      });
      if (guest.setCookie) {
        headers.append("set-cookie", guest.setCookie);
      }
      return new Response(null, { status: 302, headers });
    } catch {
      console.error("[crok-link-showcase] entry failed");
      return plainShowcasePage(500, "Could not open showcase link.");
    }
  }

  // 2. Global read-only & /import guardrail for active showcase sessions.
  const isMutation = isMutatingMethod(event.req.method) && !isShowcaseAllowedMutationPath(path);
  const isImportPath = path === "/import" || path.startsWith("/import/");
  if (isMutation || isImportPath) {
    const cookie = event.req.headers.get("cookie") ?? "";
    const authHeader = event.req.headers.get("authorization") ?? "";
    if (hasSessionCookie(cookie) || authHeader.startsWith("Bearer ")) {
      try {
        const { auth } = await import("../../src/lib/auth/server.ts");
        const session = await auth.api.getSession({ headers: event.req.headers }).catch(() => null);
        const userId = session?.user?.id;
        if (userId) {
          const { showcaseSessionForUser } = await import("../../src/lib/showcase.server.ts");
          const state = await showcaseSessionForUser(userId);
          if (state.kind === "invalid") {
            return Response.json(
              { ok: false, error: "Showcase session expired or revoked." },
              { status: 401, headers: SHOWCASE_HEADERS },
            );
          }
          if (state.kind === "active") {
            if (isImportPath) {
              return Response.json(
                { ok: false, error: SHOWCASE_IMPORT_BLOCKED_MESSAGE },
                { status: 403, headers: SHOWCASE_HEADERS },
              );
            }
            return Response.json(
              { ok: false, error: SHOWCASE_READ_ONLY_MESSAGE },
              { status: 403, headers: SHOWCASE_HEADERS },
            );
          }
        }
      } catch {
        // Fall through to server-function middleware guards if session probe fails here.
      }
    }
  }

  return next();
}
