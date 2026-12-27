/**
 * Where a signed-in person lands when nothing more specific was asked.
 * The old shop desk at "/" is gone. /me is the homepage.
 */
export const SIGNED_IN_HOME = "/me";

/** Query keys that mean "go here after sign-in", in priority order. */
const RETURN_KEYS = ["next", "return-to", "return_to", "returnTo"] as const;

const BLOCKED_PATHS = new Set(["/", "/login", "/mfa", "/auth/popup"]);

/**
 * A same-origin path a person may return to. Null when the value is missing,
 * off-site, or the old desk / sign-in pages (those would loop or reopen "/").
 */
export function safeReturnPath(raw: string | null | undefined): string | null {
  if (raw == null) return null;
  let value = raw.trim();
  if (!value) return null;
  try {
    value = decodeURIComponent(value);
  } catch {
    return null;
  }
  value = value.trim();
  if (!value.startsWith("/") || value.startsWith("//") || value.includes("\\")) return null;
  if (/[\u0000-\u001f\u007f]/.test(value)) return null;
  let url: URL;
  try {
    url = new URL(value, "https://crok.us.com");
  } catch {
    return null;
  }
  if (url.origin !== "https://crok.us.com") return null;
  if (url.username || url.password) return null;
  const path = url.pathname.length > 1 ? url.pathname.replace(/\/+$/, "") : url.pathname;
  if (BLOCKED_PATHS.has(path)) return null;
  return `${path}${url.search}${url.hash}`;
}

/** First safe next / return-to value, otherwise /me. */
export function postSignInDestination(search: string): string {
  const params = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  for (const key of RETURN_KEYS) {
    const hit = safeReturnPath(params.get(key));
    if (hit) return hit;
  }
  return SIGNED_IN_HOME;
}

/** Sign-in URL that keeps a return path when one was asked for. */
export function signInHref(search: string): string {
  const dest = postSignInDestination(search);
  if (dest === SIGNED_IN_HOME) return "/login";
  return `/login?next=${encodeURIComponent(dest)}`;
}

/** Authenticator URL that keeps the same return path. */
export function mfaHref(search: string): string {
  const dest = postSignInDestination(search);
  if (dest === SIGNED_IN_HOME) return "/mfa";
  return `/mfa?next=${encodeURIComponent(dest)}`;
}

/** Sign-in URL that returns to the page the person was opening. */
export function signInHrefFor(pathname: string, search = ""): string {
  const here = safeReturnPath(`${pathname}${search}`);
  if (!here || here === SIGNED_IN_HOME) return "/login";
  return `/login?next=${encodeURIComponent(here)}`;
}

/** Authenticator URL that returns to the page that asked for it. */
export function mfaHrefFor(pathname: string, search = ""): string {
  const here = safeReturnPath(`${pathname}${search}`);
  if (!here || here === SIGNED_IN_HOME) return "/mfa";
  return `/mfa?next=${encodeURIComponent(here)}`;
}
