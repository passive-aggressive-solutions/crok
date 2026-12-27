/**
 * Cache-Control for the self-hosted origin. Cloudflare may cache a response
 * we mark public. A session cookie or Set-Cookie always forces private/no-store.
 */

export const PUBLIC_LISTING_CACHE = "public, s-maxage=300, stale-while-revalidate=600";
export const PRIVATE_NO_STORE = "private, no-store";
export const IMMUTABLE_ASSET = "public, max-age=31536000, immutable";

const SESSION_RE =
  /(?:^|;\s*)(?:__Host-grok-auth\.session_token|__Host-grok-auth\.session_data|__Host-grok_gate_session|crok_seeker|better-auth\.session_token)=([^;\s]+)/;

export function hasSessionCookie(cookie: string | null | undefined): boolean {
  if (!cookie) return false;
  const m = SESSION_RE.exec(cookie);
  return Boolean(m && m[1] && m[1] !== '""');
}

export function hasSetCookie(setCookie: string | null | undefined): boolean {
  return Boolean(setCookie && setCookie.trim());
}

/** Hashed build output. Not the document, not an API. */
export function isImmutableAsset(path: string): boolean {
  if (path.startsWith("/assets/")) return true;
  return /\/[^/]+\.[0-9a-f]{8,}\.(?:js|mjs|css|woff2?|png|svg|webp|ico|gif)$/i.test(path);
}

/**
 * The Cache-Control value to set. `null` means leave the response's header alone
 * (a careers listing that already chose a public policy).
 */
export function cacheControlFor(input: {
  method: string;
  path: string;
  cookie: string | null;
  setCookie: string | null;
  existing: string | null;
}): string | null {
  const path = input.path || "/";
  if (hasSetCookie(input.setCookie)) return PRIVATE_NO_STORE;
  if (isImmutableAsset(path)) return IMMUTABLE_ASSET;
  if (hasSessionCookie(input.cookie)) return PRIVATE_NO_STORE;
  const existing = input.existing ?? "";
  if (/no-store/i.test(existing)) return /private/i.test(existing) ? null : PRIVATE_NO_STORE;
  const method = input.method.toUpperCase();
  if ((method === "GET" || method === "HEAD") && path === "/") return PUBLIC_LISTING_CACHE;
  if (/\bpublic\b/i.test(existing)) return null;
  if (/\bprivate\b/i.test(existing) && /no-store/i.test(existing)) return null;
  return PRIVATE_NO_STORE;
}
