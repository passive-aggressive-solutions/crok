/**
 * Baseline browser security headers for every CROK response.
 * Stops other sites framing CROK (clickjacking), MIME sniffing, and full-URL referrers.
 * frame-ancestors 'self' still lets a wide-screen split pane frame another CROK page.
 * The careers host never reaches this (crok-careers answers first with its own stricter set).
 * worker-src 'self': only same-origin worker scripts (Vault Compare, the map tiles, crok-sw.js).
 * No blob: and no other origin, so a worker can only run code CROK itself served.
 */
export const SECURITY_HEADERS: Record<string, string> = {
  "x-frame-options": "SAMEORIGIN",
  "content-security-policy": "frame-ancestors 'self'; base-uri 'self'; object-src 'none'; worker-src 'self'",
  "x-content-type-options": "nosniff",
  "referrer-policy": "strict-origin-when-cross-origin",
  "permissions-policy": "camera=(self), microphone=(self), geolocation=(self), payment=()",
};

export function withSecurityHeaders(res: Response): Response {
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) {
    if (!res.headers.has(k)) {
      try {
        res.headers.set(k, v);
      } catch {
        // Immutable headers (e.g. a fetched Response): copy once and retry.
        const copy = new Response(res.body, { status: res.status, statusText: res.statusText, headers: new Headers(res.headers) });
        return withSecurityHeaders(copy);
      }
    }
  }
  return res;
}

export default async function crokSecurityHeaders(_event: unknown, next: () => unknown | Promise<unknown>): Promise<unknown> {
  const result = await next();
  if (!(result instanceof Response)) return result;
  return withSecurityHeaders(result);
}
