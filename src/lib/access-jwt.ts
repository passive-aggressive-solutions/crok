/**
 * Cloudflare Access JWT on Cf-Access-Jwt-Assertion.
 * Keys come from the team certs endpoint and are cached, with one refetch
 * when the token names a kid the cache does not have yet.
 */
import { importJWK, jwtVerify, type JWK, type JWTVerifyGetKey } from "jose";

export const ACCESS_JWT_HEADER = "cf-access-jwt-assertion";
const JWKS_TTL_MS = 10 * 60 * 1000;

export type AccessJwks = { keys: JWK[] };
export type AccessJwksFetch = (url: string) => Promise<AccessJwks | null>;

type CacheEntry = { jwks: AccessJwks; fetchedAt: number };
const cache = new Map<string, CacheEntry>();

export function resetAccessJwksCache(): void {
  cache.clear();
}

/** Team host only, for example `team.cloudflareaccess.com`. A scheme is stripped. */
export function normalizeAccessTeamDomain(raw: string | undefined): string {
  let value = String(raw ?? "").trim().toLowerCase();
  value = value.replace(/^https?:\/\//, "").replace(/\/.*$/, "").replace(/\.$/, "");
  if (!/^[a-z0-9.-]+$/.test(value)) return "";
  if (!value.endsWith(".cloudflareaccess.com")) return "";
  if (value.includes("..") || value.startsWith(".")) return "";
  return value;
}

export function accessIssuer(teamDomain: string): string {
  const host = normalizeAccessTeamDomain(teamDomain);
  return host ? `https://${host}` : "";
}

export function accessCertsUrl(teamDomain: string): string {
  const host = normalizeAccessTeamDomain(teamDomain);
  return host ? `https://${host}/cdn-cgi/access/certs` : "";
}

export function allowedAccessCertsUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return (
      parsed.protocol === "https:" &&
      parsed.hostname.endsWith(".cloudflareaccess.com") &&
      parsed.pathname === "/cdn-cgi/access/certs" &&
      parsed.username === "" &&
      parsed.search === ""
    );
  } catch {
    return false;
  }
}

function findKey(jwks: AccessJwks, kid: string): JWK | undefined {
  if (!kid) return undefined;
  return jwks.keys.find((key) => key.kty === "RSA" && key.kid === kid && (!key.alg || key.alg === "RS256"));
}

export function accessKeyResolver(
  url: string,
  fetchJwks: AccessJwksFetch,
  now: () => number = Date.now,
): JWTVerifyGetKey {
  return async (protectedHeader) => {
    const kid = typeof protectedHeader.kid === "string" ? protectedHeader.kid : "";
    let entry = cache.get(url);
    if (!entry || now() - entry.fetchedAt > JWKS_TTL_MS) {
      const jwks = await fetchJwks(url);
      if (jwks) {
        entry = { jwks, fetchedAt: now() };
        cache.set(url, entry);
      }
    }
    let key = entry ? findKey(entry.jwks, kid) : undefined;
    if (!key) {
      const jwks = await fetchJwks(url);
      if (jwks) {
        entry = { jwks, fetchedAt: now() };
        cache.set(url, entry);
        key = findKey(jwks, kid);
      }
    }
    if (!key) throw new Error("no Cloudflare Access key matches this token");
    return importJWK(key, "RS256");
  };
}

export async function fetchAccessJwks(url: string): Promise<AccessJwks | null> {
  if (!allowedAccessCertsUrl(url)) return null;
  try {
    const res = await fetch(url, {
      headers: { accept: "application/json" },
      redirect: "manual",
      signal: AbortSignal.timeout(3000),
    });
    if (!res.ok) return null;
    const body = (await res.json()) as AccessJwks;
    return Array.isArray(body?.keys) ? { keys: body.keys } : null;
  } catch {
    return null;
  }
}

export async function verifyAccessJwt(
  token: string,
  options: { issuer: string; audience: string; getKey: JWTVerifyGetKey },
): Promise<"ok" | "invalid"> {
  const value = token.trim();
  if (!value || value.length > 12000 || !options.issuer || !options.audience) return "invalid";
  try {
    await jwtVerify(value, options.getKey, {
      algorithms: ["RS256"],
      issuer: options.issuer,
      audience: options.audience,
      clockTolerance: 0,
    });
    return "ok";
  } catch {
    return "invalid";
  }
}
