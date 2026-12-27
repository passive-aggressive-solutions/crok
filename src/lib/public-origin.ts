/**
 * Public site address for sign-in, mail, and reset links.
 * `CROK_PUBLIC_URL` wins, then `BETTER_AUTH_URL`. Nothing is inferred from a host platform.
 */
export function publicOrigin(env: Record<string, string | undefined>): string | undefined {
  const raw = (env.CROK_PUBLIC_URL || env.BETTER_AUTH_URL || "").trim();
  if (!raw) return undefined;
  try {
    return new URL(raw).origin;
  } catch {
    return raw.replace(/\/+$/, "");
  }
}

/** Extra sign-in origins from `CROK_TRUSTED_ORIGINS` (comma-separated absolute URLs). */
export function extraOrigins(env: Record<string, string | undefined>): string[] {
  return (env.CROK_TRUSTED_ORIGINS || "")
    .split(",")
    .map((s) => s.trim())
    .filter((s) => /^https?:\/\//i.test(s))
    .map((s) => {
      try {
        return new URL(s).origin;
      } catch {
        return s.replace(/\/+$/, "");
      }
    });
}
