/**
 * Cache-Control for the self-hosted origin. Runs first (file name sorts before
 * crok-careers) and always calls next(), then sets the header on the response.
 * A session cookie or Set-Cookie forces private, no-store. Hashed /assets stay
 * immutable. Public HTML also sends Vary: Cookie. Cloudflare can ignore that
 * Vary; the operator bypass rule is in docs/self-host-prod.md.
 */
import { cacheControlFor } from "../../src/lib/cache-policy.ts";
import { isClientAbort } from "../../src/lib/client-abort.ts";

const CLOSE_AFTER = /^\/api\/(?:gpu|gpu-queue|volume-agent|edgekit-queue)(?:\/|$)/;

interface CacheEvent {
  url: URL;
  req: Request;
}

function setCookieJoined(res: Response): string {
  const many = typeof res.headers.getSetCookie === "function" ? res.headers.getSetCookie() : [];
  if (many.length) return many.join("\n");
  return res.headers.get("set-cookie") ?? "";
}

export default async function crokCacheMiddleware(
  event: CacheEvent,
  next: () => unknown | Promise<unknown>,
): Promise<unknown> {
  let result: unknown;
  try {
    result = await next();
  } catch (err) {
    if (!isClientAbort(err)) throw err;
    return new Response(null, { status: 499, headers: { connection: "close" } });
  }
  if (!(result instanceof Response)) return result;
  const value = cacheControlFor({
    method: event.req?.method || "GET",
    path: event.url?.pathname || "/",
    cookie: event.req?.headers.get("cookie") ?? null,
    setCookie: setCookieJoined(result),
    existing: result.headers.get("cache-control"),
  });
  const headers = new Headers(result.headers);
  if (value) headers.set("cache-control", value);
  if (CLOSE_AFTER.test(event.url?.pathname || "")) headers.set("connection", "close");
  if (!value && !CLOSE_AFTER.test(event.url?.pathname || "")) return result;
  if (value && /\bpublic\b/i.test(value) && !/immutable/i.test(value)) {
    const vary = headers.get("vary");
    if (!vary) headers.set("vary", "Cookie");
    else if (!/\bcookie\b/i.test(vary)) headers.set("vary", `${vary}, Cookie`);
  }
  return new Response(result.body, { status: result.status, statusText: result.statusText, headers });
}
