import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, type KeyObject } from "node:crypto";
import { SignJWT, exportJWK, type JWK } from "jose";
import {
  accessCertsUrl,
  accessIssuer,
  accessKeyResolver,
  allowedAccessCertsUrl,
  fetchAccessJwks,
  normalizeAccessTeamDomain,
  resetAccessJwksCache,
  verifyAccessJwt,
  type AccessJwks,
} from "./access-jwt.ts";

const TEAM = "test-team.cloudflareaccess.com";
const ISSUER = `https://${TEAM}`;
const AUD = "aud-test-0123456789abcdef";

type TestKey = { privateKey: KeyObject; jwk: JWK; kid: string };

async function makeKey(kid: string): Promise<TestKey> {
  const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const jwk = await exportJWK(publicKey);
  return { privateKey, kid, jwk: { ...jwk, alg: "RS256", use: "sig", kid } };
}

async function signToken(
  key: TestKey,
  options: { issuer?: string; audience?: string; exp?: number; omitExp?: boolean } = {},
): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const exp = options.exp ?? now + 300;
  const jwt = new SignJWT({ sub: "person-1" })
    .setProtectedHeader({ alg: "RS256", kid: key.kid })
    .setIssuer(options.issuer ?? ISSUER)
    .setAudience(options.audience ?? AUD)
    .setIssuedAt(exp < now ? exp - 30 : now - 10);
  if (!options.omitExp) jwt.setExpirationTime(options.exp ?? now + 300);
  return jwt.sign(key.privateKey);
}

function staticJwks(keys: JWK[]): { fetchImpl: (url: string) => Promise<AccessJwks | null>; calls: () => number } {
  let count = 0;
  return {
    fetchImpl: async () => {
      count += 1;
      return { keys };
    },
    calls: () => count,
  };
}

describe("Cloudflare Access team", () => {
  it("accepts a team host and rejects anything else", () => {
    assert.equal(normalizeAccessTeamDomain(`https://${TEAM}/cdn-cgi/access/certs`), TEAM);
    assert.equal(accessIssuer(TEAM), ISSUER);
    assert.equal(accessCertsUrl(TEAM), `${ISSUER}/cdn-cgi/access/certs`);
    assert.equal(normalizeAccessTeamDomain("example.test"), "");
    assert.equal(normalizeAccessTeamDomain("https://127.0.0.1"), "");
    assert.equal(accessCertsUrl("example.test"), "");
    assert.equal(allowedAccessCertsUrl(accessCertsUrl(TEAM)), true);
    assert.equal(allowedAccessCertsUrl("http://test-team.cloudflareaccess.com/cdn-cgi/access/certs"), false);
    assert.equal(allowedAccessCertsUrl("https://example.test/cdn-cgi/access/certs"), false);
  });
});

describe("verifyAccessJwt", () => {
  it("accepts a valid token and rejects a missing one", async () => {
    const key = await makeKey("k1");
    const token = await signToken(key);
    const getKey = accessKeyResolver(accessCertsUrl("valid-team.cloudflareaccess.com"), staticJwks([key.jwk]).fetchImpl);
    assert.equal(await verifyAccessJwt(token, { issuer: ISSUER, audience: AUD, getKey }), "ok");
    assert.equal(await verifyAccessJwt("", { issuer: ISSUER, audience: AUD, getKey }), "invalid");
    assert.equal(await verifyAccessJwt("   ", { issuer: ISSUER, audience: AUD, getKey }), "invalid");
  });

  it("rejects an expired token", async () => {
    const key = await makeKey("k1");
    const now = Math.floor(Date.now() / 1000);
    const token = await signToken(key, { exp: now - 60 });
    const getKey = accessKeyResolver(accessCertsUrl("expired-team.cloudflareaccess.com"), staticJwks([key.jwk]).fetchImpl);
    assert.equal(await verifyAccessJwt(token, { issuer: ISSUER, audience: AUD, getKey }), "invalid");
  });

  it("rejects the wrong audience", async () => {
    const key = await makeKey("k1");
    const token = await signToken(key, { audience: "aud-other" });
    const getKey = accessKeyResolver(accessCertsUrl("audience-team.cloudflareaccess.com"), staticJwks([key.jwk]).fetchImpl);
    assert.equal(await verifyAccessJwt(token, { issuer: ISSUER, audience: AUD, getKey }), "invalid");
  });

  it("rejects a token signed by a key that is not in the set", async () => {
    const key = await makeKey("k1");
    const other = await makeKey("k-other");
    const token = await signToken(other);
    const getKey = accessKeyResolver(accessCertsUrl("signer-team.cloudflareaccess.com"), staticJwks([key.jwk]).fetchImpl);
    assert.equal(await verifyAccessJwt(token, { issuer: ISSUER, audience: AUD, getKey }), "invalid");
  });

  it("refetches when the token names a kid the cache does not have yet", async () => {
    resetAccessJwksCache();
    const first = await makeKey("k1");
    const next = await makeKey("k2");
    let keys = [first.jwk];
    let calls = 0;
    const fetchImpl = async (): Promise<AccessJwks> => {
      calls += 1;
      return { keys: [...keys] };
    };
    const url = accessCertsUrl("rotate-team.cloudflareaccess.com");
    const getKey = accessKeyResolver(url, fetchImpl);
    const current = await signToken(first);
    assert.equal(await verifyAccessJwt(current, { issuer: ISSUER, audience: AUD, getKey }), "ok");
    assert.equal(calls, 1);
    assert.equal(await verifyAccessJwt(current, { issuer: ISSUER, audience: AUD, getKey }), "ok");
    assert.equal(calls, 1);
    keys = [first.jwk, next.jwk];
    const rotated = await signToken(next);
    assert.equal(await verifyAccessJwt(rotated, { issuer: ISSUER, audience: AUD, getKey }), "ok");
    assert.equal(calls, 2);
    resetAccessJwksCache();
  });

  it("does not fetch a URL that is not the team certs endpoint", async () => {
    assert.equal(await fetchAccessJwks("https://example.test/cdn-cgi/access/certs"), null);
    assert.equal(await fetchAccessJwks("http://test-team.cloudflareaccess.com/cdn-cgi/access/certs"), null);
  });
});
