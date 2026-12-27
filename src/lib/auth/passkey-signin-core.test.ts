import { before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { createHash, createSign, generateKeyPairSync } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { AuthenticationResponseJSON } from "@simplewebauthn/server";
import {
  PASSKEY_SIGNIN_CHALLENGE_MS,
  PASSKEY_SIGNIN_DISCOVERABLE_USER,
  consumePasskeySignInChallenge,
  fakeAllowCredentialId,
  findPasskeyCredentialById,
  isValidSignCount,
  openPasskeySignInChallenge,
  passkeySignInUserMatch,
  resolvePasskeySignInOrigin,
} from "./passkey-signin-core.ts";
import { authenticationOptions, checkAuthentication } from "./mfa-passkey.server.ts";
import { mfaPassLive, mintMfaPass } from "./mfa-pass-core.ts";
import { employmentAllows } from "./employment-lock-core.ts";
import { lockoutState } from "./auth-mode.ts";
import type { Q } from "./mfa-methods-core.ts";

let q: Q;

const root = join(import.meta.dirname, "..", "..", "..");
const readSrc = (rel: string) => readFileSync(join(root, rel), "utf8");

/** Build a minimal CBOR-encoded COSE EC2 P-256 public key from raw X and Y coordinates (32 bytes each). */
function encodeCoseEc2PublicKey(x: Buffer, y: Buffer): Buffer {
  // CBOR map with 5 entries: { 1: 2 (EC2), 3: -7 (ES256), -1: 1 (P-256), -2: x, -3: y }
  return Buffer.concat([
    Buffer.from([0xa5]),
    Buffer.from([0x01, 0x02]),
    Buffer.from([0x03, 0x26]),
    Buffer.from([0x20, 0x01]),
    Buffer.from([0x21, 0x58, 0x20]), x,
    Buffer.from([0x22, 0x58, 0x20]), y,
  ]);
}

function makeTestPasskey() {
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const jwk = publicKey.export({ format: "jwk" }) as { x: string; y: string };
  const x = Buffer.from(jwk.x, "base64url");
  const y = Buffer.from(jwk.y, "base64url");
  const cosePublicKey = encodeCoseEc2PublicKey(x, y).toString("base64url");
  return { privateKey, cosePublicKey };
}

function signAssertion(input: {
  credentialId: string;
  privateKey: ReturnType<typeof generateKeyPairSync>["privateKey"];
  rpID: string;
  origin: string;
  challenge: string;
  counter: number;
  userVerified?: boolean;
  tamperSignature?: boolean;
}): AuthenticationResponseJSON {
  const rpIdHash = createHash("sha256").update(input.rpID).digest();
  const flags = 0x01 | (input.userVerified === false ? 0x00 : 0x04); // UP | optional UV
  const counterBuf = Buffer.alloc(4);
  counterBuf.writeUInt32BE(input.counter, 0);
  const authenticatorData = Buffer.concat([rpIdHash, Buffer.from([flags]), counterBuf]);

  const clientDataJSON = Buffer.from(
    JSON.stringify({
      type: "webauthn.get",
      challenge: input.challenge,
      origin: input.origin,
      crossOrigin: false,
    }),
    "utf8",
  );
  const clientDataHash = createHash("sha256").update(clientDataJSON).digest();
  const signer = createSign("SHA256");
  signer.update(Buffer.concat([authenticatorData, clientDataHash]));
  signer.end();
  const signature = signer.sign(input.privateKey);
  if (input.tamperSignature) signature[signature.length - 1] ^= 0xff;

  return {
    id: input.credentialId,
    rawId: input.credentialId,
    type: "public-key",
    response: {
      authenticatorData: authenticatorData.toString("base64url"),
      clientDataJSON: clientDataJSON.toString("base64url"),
      signature: signature.toString("base64url"),
    },
    clientExtensionResults: {},
  };
}

before(async () => {
  const { PGlite } = await import("@electric-sql/pglite");
  const db = new PGlite();
  await db.exec(`
    create table "user" (
      id text primary key,
      name text not null,
      email text not null unique,
      "emailVerified" boolean not null default true,
      "createdAt" timestamptz not null default now(),
      "updatedAt" timestamptz not null default now()
    );
    create table "session" (
      id text primary key,
      "expiresAt" timestamptz not null,
      token text not null unique,
      "createdAt" timestamptz not null default now(),
      "updatedAt" timestamptz not null default now(),
      "ipAddress" text,
      "userAgent" text,
      "userId" text not null references "user" (id) on delete cascade
    );
    create table employees (
      id text primary key,
      shop_id text not null default 'shop-1',
      user_id text,
      email text not null,
      active boolean not null default true
    );
  `);
  const migrations = join(root, "migrations");
  await db.exec(readFileSync(join(migrations, "0015_shop_mfa.sql"), "utf8"));
  await db.exec(readFileSync(join(migrations, "0096_mfa_session_pass.sql"), "utf8"));
  await db.exec(readFileSync(join(migrations, "0185_mfa_methods.sql"), "utf8"));
  q = (async (text: string, params: unknown[] = []) => (await db.query(text, params)).rows) as Q;

  await q(`insert into "user" (id, name, email) values ('u-active', 'Alex', 'alex@example.com')`);
  await q(`insert into "user" (id, name, email) values ('u-other', 'Sam', 'sam@example.com')`);
  await q(`insert into "user" (id, name, email) values ('u-locked', 'Pat', 'pat@example.com')`);
  await q(`insert into employees (id, user_id, email, active) values ('e-1', 'u-active', 'alex@example.com', true)`);
  await q(`insert into employees (id, user_id, email, active) values ('e-2', 'u-locked', 'pat@example.com', false)`);
  await q(
    `insert into shop_mfa_passkey (id, user_id, public_key, counter, transports, label)
     values ('cred-active-1', 'u-active', 'pk-placeholder', 5, 'internal', 'Laptop')`,
  );
});

describe("passwordless passkey sign-in core", () => {
  it("issues and atomically consumes a single-use discoverable challenge (no replay)", async () => {
    const now = Date.now();
    const id = await openPasskeySignInChallenge(q, { userId: null, challenge: "chal-discoverable-1", now });

    const stored = await q<{ user_id: string; scope: string }>(`select user_id, scope from shop_mfa_challenge where id = $1`, [id]);
    assert.equal(stored[0]?.user_id, PASSKEY_SIGNIN_DISCOVERABLE_USER);
    assert.equal(stored[0]?.scope, "");

    // Concurrent race: only one caller may consume the challenge.
    const [first, second] = await Promise.all([
      consumePasskeySignInChallenge(q, { challengeId: id, userId: "u-active", email: "alex@example.com", now: now + 1000 }),
      consumePasskeySignInChallenge(q, { challengeId: id, userId: "u-active", email: "alex@example.com", now: now + 1000 }),
    ]);
    const winners = [first, second].filter((r) => r.ok);
    const losers = [first, second].filter((r) => !r.ok);
    assert.equal(winners.length, 1);
    assert.equal(losers.length, 1);
    assert.equal(winners[0]?.ok && winners[0].challenge, "chal-discoverable-1");
    assert.equal(winners[0]?.ok && winners[0].discoverable, true);
    assert.equal(!losers[0]?.ok && losers[0].reason, "expired_or_used");

    // Subsequent replay is rejected.
    const replay = await consumePasskeySignInChallenge(q, {
      challengeId: id,
      userId: "u-active",
      email: "alex@example.com",
      now: now + 2000,
    });
    assert.deepEqual(replay, { ok: false, reason: "expired_or_used" });
  });

  it("rejects expired challenges and cross-user / cross-email challenge use", async () => {
    const now = Date.now();
    const expiredId = await openPasskeySignInChallenge(q, { userId: null, challenge: "chal-expired", now });
    const expired = await consumePasskeySignInChallenge(q, {
      challengeId: expiredId,
      userId: "u-active",
      email: "alex@example.com",
      now: now + PASSKEY_SIGNIN_CHALLENGE_MS + 1000,
    });
    assert.deepEqual(expired, { ok: false, reason: "expired_or_used" });

    // Email-scoped challenge bound to u-active cannot be consumed by u-other.
    const scopedId = await openPasskeySignInChallenge(q, {
      userId: "u-active",
      email: "Alex@Example.com",
      challenge: "chal-scoped-1",
      now,
    });
    const wrongUser = await consumePasskeySignInChallenge(q, {
      challengeId: scopedId,
      userId: "u-other",
      email: "sam@example.com",
      now: now + 1000,
    });
    assert.deepEqual(wrongUser, { ok: false, reason: "expired_or_used" });

    // Email-scoped challenge succeeds for the bound user and email.
    const ok = await consumePasskeySignInChallenge(q, {
      challengeId: scopedId,
      userId: "u-active",
      email: "alex@example.com",
      now: now + 1000,
    });
    assert.deepEqual(ok, { ok: true, challenge: "chal-scoped-1", discoverable: false });
  });

  it("enforces sign-count / clone detection rules", () => {
    assert.equal(isValidSignCount(0, 0), true);
    assert.equal(isValidSignCount(0, 1), true);
    assert.equal(isValidSignCount(5, 6), true);
    assert.equal(isValidSignCount(5, 5), false);
    assert.equal(isValidSignCount(5, 4), false);
    assert.equal(isValidSignCount(5, 0), false);
    assert.equal(isValidSignCount(-1, 1), false);
    assert.equal(isValidSignCount(0, -1), false);
  });

  it("generates deterministic anti-enumeration decoy credential IDs and validates email matching", () => {
    const a1 = fakeAllowCredentialId("nobody@example.com", "test-secret");
    const a2 = fakeAllowCredentialId("  NOBODY@Example.com ", "test-secret");
    const b1 = fakeAllowCredentialId("other@example.com", "test-secret");
    assert.equal(a1, a2);
    assert.notEqual(a1, b1);
    assert.equal(a1.length, 43);

    assert.equal(passkeySignInUserMatch("alex@example.com", ""), true);
    assert.equal(passkeySignInUserMatch("alex@example.com", undefined), true);
    assert.equal(passkeySignInUserMatch("alex@example.com", "ALEX@EXAMPLE.COM"), true);
    assert.equal(passkeySignInUserMatch("alex@example.com", "sam@example.com"), false);
  });

  it("resolves enrolled credentials from shop_mfa_passkey and enforces employment lock + lockout + MFA pass", async () => {
    const cred = await findPasskeyCredentialById(q, "cred-active-1");
    assert.ok(cred);
    assert.equal(cred.userId, "u-active");
    assert.equal(cred.email, "alex@example.com");
    assert.equal(cred.counter, 5);
    assert.equal(await findPasskeyCredentialById(q, "missing-cred"), null);

    // Employment lock rejects inactive employees and allows active ones.
    assert.equal(await employmentAllows(q, "u-active", "alex@example.com", false), true);
    assert.equal(await employmentAllows(q, "u-locked", "pat@example.com", false), false);

    // Lockout blocks while locked_until is in the future.
    const future = new Date(Date.now() + 10 * 60 * 1000).toISOString();
    assert.equal(lockoutState({ fails: 5, locked_until: future }).locked, true);
    assert.equal(lockoutState({ fails: 2, locked_until: null }).locked, false);

    // Session + initial MFA pass creation (shop_mfa_ok) works while leaving step-up grants untouched.
    await q(
      `insert into "session" (id, token, "userId", "expiresAt")
       values ('sess-pk-1', 'tok-pk-1', 'u-active', now() + interval '12 hours')`,
    );
    const passToken = await mintMfaPass(q, "u-active", "sess-pk-1");
    assert.equal(await mfaPassLive(q, "u-active", passToken, "sess-pk-1"), true);
    const stepRows = await q<{ n: number }>(`select count(*)::int as n from shop_mfa_step where user_id = 'u-active'`);
    assert.equal(stepRows[0]?.n, 0);
  });

  it("performs full WebAuthn cryptographic verification (RP ID, origin, challenge, UV, signature, counter)", async () => {
    const rpID = "crok.example.com";
    const origin = "https://crok.example.com";
    const credentialId = "cred-webauthn-real";
    const { privateKey, cosePublicKey } = makeTestPasskey();

    // Discoverable options omit allowCredentials; email-scoped options include allowCredentials.
    const discOpts = await authenticationOptions({ rpID });
    assert.equal(discOpts.userVerification, "required");
    assert.equal(discOpts.allowCredentials, undefined);

    const scopedOpts = await authenticationOptions({ rpID, allow: [{ id: credentialId, transports: "internal" }] });
    assert.equal(scopedOpts.userVerification, "required");
    assert.equal(scopedOpts.allowCredentials?.length, 1);
    assert.equal(scopedOpts.allowCredentials?.[0]?.id, credentialId);

    // Valid assertion with advancing counter succeeds.
    const valid = signAssertion({
      credentialId,
      privateKey,
      rpID,
      origin,
      challenge: discOpts.challenge,
      counter: 6,
      userVerified: true,
    });
    const checked = await checkAuthentication({
      response: valid,
      expectedChallenge: discOpts.challenge,
      expectedOrigin: [origin],
      expectedRPID: rpID,
      credential: { id: credentialId, publicKey: cosePublicKey, counter: 5, transports: "internal" },
    });
    assert.equal(checked.id, credentialId);
    assert.equal(checked.counter, 6);

    // Platform passkey (0 -> 0 counter) succeeds.
    const zeroCounter = signAssertion({
      credentialId,
      privateKey,
      rpID,
      origin,
      challenge: discOpts.challenge,
      counter: 0,
      userVerified: true,
    });
    const checkedZero = await checkAuthentication({
      response: zeroCounter,
      expectedChallenge: discOpts.challenge,
      expectedOrigin: [origin],
      expectedRPID: rpID,
      credential: { id: credentialId, publicKey: cosePublicKey, counter: 0, transports: "internal" },
    });
    assert.equal(checkedZero.counter, 0);

    // Wrong challenge fails.
    await assert.rejects(() =>
      checkAuthentication({
        response: valid,
        expectedChallenge: "wrong-challenge",
        expectedOrigin: [origin],
        expectedRPID: rpID,
        credential: { id: credentialId, publicKey: cosePublicKey, counter: 5, transports: "internal" },
      }),
    );

    // Wrong origin fails.
    await assert.rejects(() =>
      checkAuthentication({
        response: valid,
        expectedChallenge: discOpts.challenge,
        expectedOrigin: ["https://evil.example.com"],
        expectedRPID: rpID,
        credential: { id: credentialId, publicKey: cosePublicKey, counter: 5, transports: "internal" },
      }),
    );

    // Wrong RP ID fails.
    await assert.rejects(() =>
      checkAuthentication({
        response: valid,
        expectedChallenge: discOpts.challenge,
        expectedOrigin: [origin],
        expectedRPID: "other.example.com",
        credential: { id: credentialId, publicKey: cosePublicKey, counter: 5, transports: "internal" },
      }),
    );

    // Missing userVerification (UV=0) fails.
    const noUv = signAssertion({
      credentialId,
      privateKey,
      rpID,
      origin,
      challenge: discOpts.challenge,
      counter: 7,
      userVerified: false,
    });
    await assert.rejects(() =>
      checkAuthentication({
        response: noUv,
        expectedChallenge: discOpts.challenge,
        expectedOrigin: [origin],
        expectedRPID: rpID,
        credential: { id: credentialId, publicKey: cosePublicKey, counter: 5, transports: "internal" },
      }),
    );

    // Tampered signature fails.
    const badSig = signAssertion({
      credentialId,
      privateKey,
      rpID,
      origin,
      challenge: discOpts.challenge,
      counter: 7,
      userVerified: true,
      tamperSignature: true,
    });
    await assert.rejects(() =>
      checkAuthentication({
        response: badSig,
        expectedChallenge: discOpts.challenge,
        expectedOrigin: [origin],
        expectedRPID: rpID,
        credential: { id: credentialId, publicKey: cosePublicKey, counter: 5, transports: "internal" },
      }),
    );

    // Cloned / regressed sign-count (5 -> 5) fails.
    const cloned = signAssertion({
      credentialId,
      privateKey,
      rpID,
      origin,
      challenge: discOpts.challenge,
      counter: 5,
      userVerified: true,
    });
    await assert.rejects(() =>
      checkAuthentication({
        response: cloned,
        expectedChallenge: discOpts.challenge,
        expectedOrigin: [origin],
        expectedRPID: rpID,
        credential: { id: credentialId, publicKey: cosePublicKey, counter: 5, transports: "internal" },
      }),
    );
  });

  it("wires discoverable + email-scoped passkey sign-in through all security gates and /login UI", () => {
    const server = readSrc("src/lib/auth/passkey-first.server.ts");
    assert.match(server, /emailIsApproved/);
    assert.match(server, /employmentAllowsLogin/);
    assert.match(server, /checkEmailLockout/);
    assert.match(server, /recordPasskeySignInOutcome/);
    assert.match(server, /fakeAllowCredentialId/);
    assert.match(server, /mintMfaPass/);

    const local = readSrc("src/lib/auth/local-signin.server.ts");
    assert.match(local, /passkey_signin_ok/);
    assert.match(local, /passkey_signin_failed/);

    const login = readSrc("src/routes/login.tsx");
    assert.match(login, /PublicKeyCredential/);
    assert.match(login, /Sign in with passkey/);
    assert.match(login, /data-testid="passkey-signin-button"/);
  });
});

describe("passkey sign-in origin behind a TLS proxy", () => {
  const trusted = ["https://crok.us.com", "https://estimate.crok.us.com"];

  it("upgrades a proxied http://crok.us.com request with x-forwarded-proto https", () => {
    assert.equal(
      resolvePasskeySignInOrigin({
        requestUrl: "http://crok.us.com/api/auth/passkey-first/options",
        forwardedProto: "https",
      }),
      "https://crok.us.com",
    );
    assert.equal(
      resolvePasskeySignInOrigin({
        requestUrl: "http://crok.us.com/api/auth/passkey-first/options",
        forwardedProto: "https, http",
        trustedOrigins: trusted,
      }),
      "https://crok.us.com",
    );
  });

  it("upgrades an allowlisted http host even without x-forwarded-proto", () => {
    assert.equal(
      resolvePasskeySignInOrigin({
        requestUrl: "http://estimate.crok.us.com/api/auth/passkey-first/verify",
        trustedOrigins: trusted,
      }),
      "https://estimate.crok.us.com",
    );
  });

  it("uses the configured https public origin for a loopback proxy hop", () => {
    assert.equal(
      resolvePasskeySignInOrigin({
        requestUrl: "http://127.0.0.1:3000/api/auth/passkey-first/options",
        publicOrigin: "https://crok.us.com",
      }),
      "https://crok.us.com",
    );
    assert.equal(
      resolvePasskeySignInOrigin({
        requestUrl: "http://localhost:3000/api/auth/passkey-first/options",
        publicOrigin: "https://crok.us.com/",
        trustedOrigins: trusted,
      }),
      "https://crok.us.com",
    );
  });

  it("keeps local http loopback when no https public origin is configured", () => {
    assert.equal(
      resolvePasskeySignInOrigin({ requestUrl: "http://localhost:3000/api/auth/passkey-first/options" }),
      "http://localhost:3000",
    );
    assert.equal(
      resolvePasskeySignInOrigin({
        requestUrl: "http://127.0.0.1:3000/api/auth/passkey-first/options",
        publicOrigin: "http://localhost:3000",
      }),
      "http://127.0.0.1:3000",
    );
  });

  it("keeps a direct https request origin", () => {
    assert.equal(
      resolvePasskeySignInOrigin({ requestUrl: "https://crok.us.com/api/auth/passkey-first/options" }),
      "https://crok.us.com",
    );
  });

  it("never lets an unlisted plain-http host or spoofed forwarded host become https by itself", () => {
    assert.equal(
      resolvePasskeySignInOrigin({
        requestUrl: "http://other.example/api/auth/passkey-first/options",
        publicOrigin: "https://crok.us.com",
        trustedOrigins: trusted,
      }),
      "http://other.example",
    );
    // x-forwarded-host is not an input at all: the resolver only sees the request URL's own host.
    const spoofed = new Request("http://other.example/api/auth/passkey-first/options", {
      headers: { "x-forwarded-host": "evil.example", "x-forwarded-proto": "http" },
    });
    assert.equal(
      resolvePasskeySignInOrigin({
        requestUrl: spoofed.url,
        forwardedProto: spoofed.headers.get("x-forwarded-proto"),
        publicOrigin: "https://crok.us.com",
        trustedOrigins: trusted,
      }),
      "http://other.example",
    );
    const spoofedLoopback = new Request("http://127.0.0.1:3000/api/auth/passkey-first/options", {
      headers: { "x-forwarded-host": "evil.example" },
    });
    assert.equal(
      resolvePasskeySignInOrigin({
        requestUrl: spoofedLoopback.url,
        publicOrigin: "https://crok.us.com",
        trustedOrigins: trusted,
      }),
      "https://crok.us.com",
    );
  });

  it("falls back to the configured public origin when there is no request URL", () => {
    assert.equal(resolvePasskeySignInOrigin({ publicOrigin: "https://crok.us.com" }), "https://crok.us.com");
    assert.equal(resolvePasskeySignInOrigin({}), "");
  });

  it("produces rpID crok.us.com through passkeyRelyingParty for proxied prod requests", async () => {
    const { passkeyRelyingParty } = await import("./mfa-passkey.server.ts");
    const origin = resolvePasskeySignInOrigin({
      requestUrl: "http://crok.us.com/api/auth/passkey-first/options",
      forwardedProto: "https",
      publicOrigin: "https://crok.us.com",
      trustedOrigins: trusted,
    });
    assert.deepEqual(passkeyRelyingParty(origin), { rpID: "crok.us.com", origin: "https://crok.us.com" });
  });
});
