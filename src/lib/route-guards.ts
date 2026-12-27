/**
 * Auth guards for raw server routes (`src/routes/api/*`).
 *
 * Server functions get auth through `authMiddleware`. Raw file routes don't, so
 * each one has to check the caller itself. CROK rule: nothing answers without
 * authentication, LAN included. These helpers keep that check the same everywhere.
 *
 * Pure module: no aliases, no database, no TanStack imports, so `node --test`
 * can import it directly. Each route passes in the real checks it accepts:
 *   - `deviceTokenOk`: the existing INGEST_TOKEN bearer check (`ingestTokenOk`)
 *   - `cronSecret`: the systemd timer's `Authorization: Bearer $CRON_SECRET` (`crok cron`)
 *   - `sessionUserId` (+ optional `sessionAllowed` role check): a signed-in user
 */
import { timingSafeEqual } from "node:crypto";

export type RouteAuthOptions = {
  /** Accept the device/service bearer token (INGEST_TOKEN). */
  deviceTokenOk?: (authorization: string | null) => boolean;
  /** Accept `Authorization: Bearer <secret>`. Unset or empty secret never matches. */
  cronSecret?: string | undefined;
  /** Resolve the signed-in user id, or null. */
  sessionUserId?: () => Promise<string | null>;
  /** Extra role check for a signed-in user. Defaults to allow. */
  sessionAllowed?: (userId: string) => Promise<boolean>;
};

export type RouteAuthResult =
  | { ok: true; via: "device" | "cron" | "session"; userId?: string }
  | { ok: false; status: 401 | 403 };

/** Bearer value from an Authorization header, or null. */
export function bearerValue(authorization: string | null | undefined): string | null {
  if (!authorization) return null;
  const m = /^Bearer\s+(.+)$/i.exec(authorization.trim());
  const v = m?.[1]?.trim();
  return v ? v : null;
}

/** Constant-time compare of a bearer header against a secret. Empty secret never matches. */
export function bearerMatches(
  authorization: string | null | undefined,
  secret: string | undefined,
): boolean {
  const expected = (secret ?? "").trim();
  const got = bearerValue(authorization);
  if (!expected || !got) return false;
  const a = Buffer.from(got);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/**
 * Check a request against the accepted mechanisms, in order: device token, cron
 * secret, session. Returns 401 when nothing matched, 403 when a signed-in user
 * fails `sessionAllowed`. A session lookup that throws counts as signed out.
 */
export async function authorizeRoute(
  request: Request,
  opts: RouteAuthOptions,
): Promise<RouteAuthResult> {
  const authorization = request.headers.get("authorization");
  if (opts.deviceTokenOk && authorization && opts.deviceTokenOk(authorization)) {
    return { ok: true, via: "device" };
  }
  if (opts.cronSecret !== undefined && bearerMatches(authorization, opts.cronSecret)) {
    return { ok: true, via: "cron" };
  }
  if (opts.sessionUserId) {
    let userId: string | null = null;
    try {
      userId = await opts.sessionUserId();
    } catch {
      userId = null;
    }
    if (userId) {
      const allowed = opts.sessionAllowed ? await opts.sessionAllowed(userId) : true;
      return allowed ? { ok: true, via: "session", userId } : { ok: false, status: 403 };
    }
  }
  return { ok: false, status: 401 };
}

/** JSON error response for a failed guard. No details about what would have worked. */
export function deniedResponse(status: 401 | 403): Response {
  return Response.json(
    { error: status === 401 ? "unauthorized" : "forbidden" },
    {
      status,
      headers: {
        "cache-control": "no-store",
        ...(status === 401 ? { "www-authenticate": 'Bearer realm="crok"' } : {}),
      },
    },
  );
}
