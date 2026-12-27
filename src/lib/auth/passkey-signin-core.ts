/**
 * Passwordless WebAuthn passkey sign-in core (discoverable + email-scoped).
 * Pure database and validation helpers with no framework imports so node --test
 * can verify every security invariant directly against PGLite.
 */
import { createHmac, randomBytes } from "node:crypto";
import type { Q } from "./mfa-methods-core.ts";

/** Sentinel user_id in shop_mfa_challenge for discoverable (email-less) sign-in challenges. */
export const PASSKEY_SIGNIN_DISCOVERABLE_USER = "__passkey_discoverable__";

/** Challenge action stored in shop_mfa_challenge.action for passwordless sign-in. */
export const PASSKEY_SIGNIN_ACTION = "login.passkey-first";

/** Short single-use challenge TTL (5 minutes). */
export const PASSKEY_SIGNIN_CHALLENGE_MS = 5 * 60 * 1000;

export type PasskeyCredentialRecord = {
  id: string;
  userId: string;
  email: string;
  publicKey: string;
  counter: number;
  transports: string;
};

function normEmail(email: string | null | undefined): string {
  return String(email ?? "").trim().toLowerCase();
}

function newChallengeId(): string {
  return randomBytes(18).toString("hex");
}

/**
 * WebAuthn sign-count / clone check.
 * Synced/platform passkeys commonly report counter 0 on every assertion (0 -> 0 is valid).
 * Once an authenticator reports a non-zero counter, every subsequent assertion must advance it;
 * a static or decreasing counter indicates a cloned or replayed authenticator.
 */
export function isValidSignCount(previousCounter: number, newCounter: number): boolean {
  if (!Number.isFinite(previousCounter) || !Number.isFinite(newCounter)) return false;
  if (previousCounter < 0 || newCounter < 0) return false;
  if (previousCounter === 0 && newCounter === 0) return true;
  return newCounter > previousCounter;
}

/**
 * Deterministic decoy credential ID for unknown/unapproved/no-passkey email-scoped option
 * requests, so the response shape and status match an enrolled account without leaking
 * whether the email exists or has a passkey.
 */
export function fakeAllowCredentialId(email: string, secret: string): string {
  return createHmac("sha256", secret || "crok-passkey-decoy")
    .update("passkey-signin-decoy:" + normEmail(email))
    .digest("base64url");
}

/**
 * Returns true when the credential's account email matches an optional email hint.
 * Empty/omitted email (discoverable sign-in) matches any credential.
 */
export function passkeySignInUserMatch(credentialEmail: string, requestedEmail?: string | null): boolean {
  const wanted = normEmail(requestedEmail);
  if (!wanted) return true;
  return normEmail(credentialEmail) === wanted;
}

/** Look up an enrolled passkey and its owning user email by credential ID. */
export async function findPasskeyCredentialById(q: Q, credentialId: string): Promise<PasskeyCredentialRecord | null> {
  const id = String(credentialId ?? "").trim();
  if (!id) return null;
  const rows = await q<{
    id: string;
    user_id: string;
    email: string;
    public_key: string;
    counter: number | string;
    transports: string;
  }>(
    `select k.id, k.user_id, u.email, k.public_key, k.counter, k.transports
       from shop_mfa_passkey k
       join "user" u on u.id = k.user_id
      where k.id = $1
      limit 1`,
    [id],
  );
  const row = rows[0];
  if (!row) return null;
  return {
    id: row.id,
    userId: row.user_id,
    email: row.email,
    publicKey: row.public_key,
    counter: Number(row.counter) || 0,
    transports: row.transports,
  };
}

/** Issue a single-use, short-TTL WebAuthn sign-in challenge in shop_mfa_challenge. */
export async function openPasskeySignInChallenge(
  q: Q,
  input: { userId: string | null; email?: string; challenge: string; now?: number },
): Promise<string> {
  const now = input.now ?? Date.now();
  const id = newChallengeId();
  const userId = input.userId ? input.userId : PASSKEY_SIGNIN_DISCOVERABLE_USER;
  const scope = input.userId ? normEmail(input.email) : "";
  await q(
    `insert into shop_mfa_challenge (id, user_id, kind, action, scope, method, challenge, expires_at)
     values ($1, $2, 'passkey-auth', $3, $4, 'passkey', $5, $6)`,
    [id, userId, PASSKEY_SIGNIN_ACTION, scope, input.challenge, new Date(now + PASSKEY_SIGNIN_CHALLENGE_MS).toISOString()],
  );
  return id;
}

/**
 * Atomically consume a single-use passkey sign-in challenge.
 * Accepts either a challenge bound specifically to this userId or a discoverable challenge.
 * Concurrent or replayed calls with the same challengeId can never succeed twice.
 */
export async function consumePasskeySignInChallenge(
  q: Q,
  input: { challengeId: string; userId: string; email: string; now?: number },
): Promise<{ ok: true; challenge: string; discoverable: boolean } | { ok: false; reason: "expired_or_used" | "email_mismatch" }> {
  const now = input.now ?? Date.now();
  const rows = await q<{ challenge: string; user_id: string; scope: string }>(
    `update shop_mfa_challenge
        set used_at = $4
      where id = $1
        and kind = 'passkey-auth'
        and action = $2
        and (user_id = $3 or user_id = $5)
        and used_at is null
        and expires_at > $4
      returning challenge, user_id, scope`,
    [input.challengeId, PASSKEY_SIGNIN_ACTION, input.userId, new Date(now).toISOString(), PASSKEY_SIGNIN_DISCOVERABLE_USER],
  );
  const row = rows[0];
  if (!row) return { ok: false, reason: "expired_or_used" };
  if (row.scope && row.scope !== normEmail(input.email)) {
    return { ok: false, reason: "email_mismatch" };
  }
  return {
    ok: true,
    challenge: row.challenge,
    discoverable: row.user_id === PASSKEY_SIGNIN_DISCOVERABLE_USER,
  };
}

export type PasskeySignInOriginInput = {
  /** The request URL as the app server saw it (behind Caddy this is usually plain http). */
  requestUrl?: string | null;
  /** Raw `x-forwarded-proto` header value, if any. Only the scheme is ever read from proxy headers. */
  forwardedProto?: string | null;
  /** Configured public origin (`publicOrigin(process.env)`: CROK_PUBLIC_URL, then BETTER_AUTH_URL). */
  publicOrigin?: string | null;
  /** Allowlisted https origins (SHOP_ORIGINS plus CROK_TRUSTED_ORIGINS). */
  trustedOrigins?: readonly string[];
};

function parseUrl(value: string | null | undefined): URL | null {
  if (!value) return null;
  try {
    return new URL(value);
  } catch {
    return null;
  }
}

function isLoopbackHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return host === "localhost" || host === "127.0.0.1" || host === "[::1]" || host === "::1";
}

function hostPort(url: URL): string {
  return url.host.toLowerCase();
}

/**
 * Resolve the browser-facing origin for passwordless passkey sign-in behind a TLS-terminating proxy.
 *
 * - A direct https request keeps its own origin.
 * - A plain-http request whose own host is an allowlisted https origin (public origin or trusted
 *   origins), or that carries `x-forwarded-proto: https` for its own host, is upgraded to https on
 *   that same host.
 * - A plain-http loopback request (proxy hop to 127.0.0.1 / localhost) uses the configured https
 *   public origin when there is one; otherwise it stays the local http origin.
 * - `x-forwarded-host` is never read, so a spoofed host can never pick the RP ID or origin.
 */
export function resolvePasskeySignInOrigin(input: PasskeySignInOriginInput): string {
  const configured = parseUrl(input.publicOrigin?.trim());
  const configuredHttps = configured && configured.protocol === "https:" ? configured : null;
  const request = parseUrl(input.requestUrl);
  if (!request) return configured?.origin ?? "";
  if (request.protocol === "https:") return request.origin;
  if (request.protocol !== "http:") return request.origin;

  const allow = new Map<string, string>();
  for (const raw of [...(input.trustedOrigins ?? []), configuredHttps?.origin ?? ""]) {
    const url = parseUrl(raw);
    if (url && url.protocol === "https:") allow.set(hostPort(url), url.origin);
  }

  if (isLoopbackHost(request.hostname)) {
    return configuredHttps ? configuredHttps.origin : request.origin;
  }

  const listed = allow.get(hostPort(request));
  if (listed) return listed;

  const proto = String(input.forwardedProto ?? "").split(",")[0]?.trim().toLowerCase();
  if (proto === "https") {
    const upgraded = new URL(request.origin);
    upgraded.protocol = "https:";
    return upgraded.origin;
  }
  return request.origin;
}
