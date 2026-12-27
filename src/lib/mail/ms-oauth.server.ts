import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { FetchLike } from "./jmap";

/**
 * Microsoft Entra ID authorization-code flow with PKCE for ME > Inbox
 * (Microsoft 365 mode). Pure apart from node:crypto and an injectable fetch,
 * so every branch is unit-tested with a fake token endpoint.
 *
 * State = base64url(payload).base64url(HMAC-SHA256). The payload binds the
 * CROK user, the company (shop), a one-time nonce and a 10-minute expiry. The
 * PKCE verifier never travels in the URL: it is kept server-side in
 * mail_oauth_pending under the nonce and deleted on first use.
 */

export const MS_GRAPH_SCOPES = ["openid", "profile", "offline_access", "User.Read", "Mail.ReadWrite", "Mail.Send"];
export const STATE_TTL_MS = 10 * 60 * 1000;

export class MsAuthError extends Error {
  /** "consent" | "reconnect" | "throttled" | "config" | "state" | "other" */
  code: string;
  retryAfter?: number;
  constructor(code: string, message: string, retryAfter?: number) {
    super(message);
    this.code = code;
    this.retryAfter = retryAfter;
  }
}

const b64u = (b: Buffer | string) => Buffer.from(b).toString("base64url");

function stateKey(masterKeyB64: string): Buffer {
  // Separate key for state signing, derived from the mail credential key.
  return createHmac("sha256", Buffer.from(masterKeyB64, "base64")).update("crok-mail-oauth-state-v1").digest();
}

export type StatePayload = { u: string; s: string; n: string; exp: number; p: "microsoft" };

export function signState(p: StatePayload, masterKeyB64: string): string {
  const body = b64u(JSON.stringify(p));
  const mac = createHmac("sha256", stateKey(masterKeyB64)).update(body).digest();
  return `${body}.${b64u(mac)}`;
}

/** Verify signature, expiry, and that it belongs to this user + company. Throws MsAuthError("state"). */
export function verifyState(
  state: string,
  masterKeyB64: string,
  expect: { userId: string; shopId: string },
  now = Date.now(),
): StatePayload {
  const [body, mac] = String(state ?? "").split(".");
  if (!body || !mac) throw new MsAuthError("state", "The sign-in link is not valid. Start again from ME > Inbox.");
  const want = createHmac("sha256", stateKey(masterKeyB64)).update(body).digest();
  const got = Buffer.from(mac, "base64url");
  if (got.length !== want.length || !timingSafeEqual(got, want))
    throw new MsAuthError("state", "The sign-in link is not valid. Start again from ME > Inbox.");
  let p: StatePayload;
  try {
    p = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as StatePayload;
  } catch {
    throw new MsAuthError("state", "The sign-in link is not valid.");
  }
  if (p.p !== "microsoft" || typeof p.exp !== "number" || p.exp < now)
    throw new MsAuthError("state", "The sign-in link expired. Start again from ME > Inbox.");
  if (p.u !== expect.userId || p.s !== expect.shopId)
    throw new MsAuthError("state", "This sign-in was started by a different CROK user or company.");
  return p;
}

export function newPkce(): { verifier: string; challenge: string } {
  const verifier = b64u(randomBytes(48));
  return { verifier, challenge: b64u(createHash("sha256").update(verifier).digest()) };
}
export function newNonce(): string {
  return b64u(randomBytes(18));
}

export type MsAppConfig = {
  tenantId: string;
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  /** Lab/test override for the Entra host; production always uses login.microsoftonline.com. */
  loginBase?: string;
};
const loginBase = (app: MsAppConfig) => app.loginBase ?? "https://login.microsoftonline.com";

export function authorizeUrl(app: MsAppConfig, o: { state: string; challenge: string; loginHint?: string; domainHint?: string }): string {
  const u = new URL(`${loginBase(app)}/${encodeURIComponent(app.tenantId)}/oauth2/v2.0/authorize`);
  u.searchParams.set("client_id", app.clientId);
  u.searchParams.set("response_type", "code");
  u.searchParams.set("redirect_uri", app.redirectUri);
  u.searchParams.set("response_mode", "query");
  u.searchParams.set("scope", MS_GRAPH_SCOPES.join(" "));
  u.searchParams.set("state", o.state);
  u.searchParams.set("code_challenge", o.challenge);
  u.searchParams.set("code_challenge_method", "S256");
  u.searchParams.set("prompt", "select_account");
  if (o.loginHint) u.searchParams.set("login_hint", o.loginHint);
  if (o.domainHint) u.searchParams.set("domain_hint", o.domainHint);
  return u.toString();
}

export type MsTokens = {
  accessToken: string;
  refreshToken: string;
  /** epoch ms */
  expiresAt: number;
  tenantId: string;
  objectId: string;
  username: string;
};

/** Map an Entra error response to a user-facing MsAuthError. */
export function mapTokenError(status: number, body: Record<string, unknown>, retryAfter?: string | null): MsAuthError {
  const err = String(body.error ?? "");
  const desc = String(body.error_description ?? "");
  const codes = ((body.error_codes as number[] | undefined) ?? []).map(Number);
  const has = (c: number) => codes.includes(c) || desc.includes(`AADSTS${c}`);
  if (status === 429 || status === 503) {
    const s = Number(retryAfter ?? 0) || 30;
    return new MsAuthError("throttled", `Microsoft is busy. Try again in ${s} seconds.`, s);
  }
  if (err === "consent_required" || has(65001) || has(90094) || has(90095))
    return new MsAuthError("consent", "Your Microsoft 365 admin must approve CROK first (admin consent). Ask them to open Company mail settings.");
  if (has(7000215) || has(7000222) || err === "invalid_client")
    return new MsAuthError("config", "The CROK app's client secret is wrong or expired. Ask your CROK admin to update it in Company mail.");
  if (has(50020) || has(90072) || has(700016))
    return new MsAuthError("config", "That Microsoft account is not in your company's Microsoft 365 tenant.");
  if (err === "invalid_grant" || has(70008) || has(50173) || has(700082) || has(50076) || has(50078) || has(54005))
    return new MsAuthError("reconnect", "Your Microsoft sign-in expired or was revoked. Connect again from ME > Inbox.");
  return new MsAuthError("other", `Microsoft sign-in failed (${err || status}).`);
}

function decodeIdToken(idToken: string | undefined): Record<string, unknown> {
  // Received directly from the Entra token endpoint over TLS, so the claims are
  // trusted for tid/oid/username without separate signature validation.
  if (!idToken) return {};
  try {
    return JSON.parse(Buffer.from(idToken.split(".")[1] ?? "", "base64url").toString("utf8")) as Record<string, unknown>;
  } catch {
    return {};
  }
}

async function tokenCall(app: MsAppConfig, params: Record<string, string>, f: FetchLike, now: number, prev?: MsTokens): Promise<MsTokens> {
  const res = await f(`${loginBase(app)}/${encodeURIComponent(app.tenantId)}/oauth2/v2.0/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: app.clientId, client_secret: app.clientSecret, ...params }).toString(),
  }).catch(() => {
    throw new MsAuthError("other", "CROK could not reach Microsoft sign-in.");
  });
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) throw mapTokenError(res.status, body, res.headers.get("retry-after"));
  const claims = decodeIdToken(body.id_token as string | undefined);
  if (!body.access_token) throw new MsAuthError("other", "Microsoft did not return a token.");
  return {
    accessToken: String(body.access_token),
    // Entra rotates refresh tokens: always keep the newest one; keep the old one only if none came back.
    refreshToken: String(body.refresh_token ?? prev?.refreshToken ?? ""),
    expiresAt: now + Math.max(60, Number(body.expires_in ?? 3600)) * 1000,
    tenantId: String(claims.tid ?? prev?.tenantId ?? ""),
    objectId: String(claims.oid ?? prev?.objectId ?? ""),
    username: String(claims.preferred_username ?? prev?.username ?? ""),
  };
}

export function exchangeCode(app: MsAppConfig, code: string, verifier: string, f: FetchLike, now = Date.now()): Promise<MsTokens> {
  return tokenCall(
    app,
    { grant_type: "authorization_code", code, redirect_uri: app.redirectUri, code_verifier: verifier, scope: MS_GRAPH_SCOPES.join(" ") },
    f,
    now,
  );
}

export function refreshTokens(app: MsAppConfig, prev: MsTokens, f: FetchLike, now = Date.now()): Promise<MsTokens> {
  if (!prev.refreshToken) return Promise.reject(new MsAuthError("reconnect", "Connect your Microsoft mailbox again."));
  return tokenCall(app, { grant_type: "refresh_token", refresh_token: prev.refreshToken, scope: MS_GRAPH_SCOPES.join(" ") }, f, now, prev);
}

/** A configured tenant ID pins which tenant may connect; "organizations"/"common" defer to the domain check. */
export function tenantAllowed(configured: string, tokenTid: string): boolean {
  const c = configured.toLowerCase();
  if (c === "organizations" || c === "common") return !!tokenTid;
  if (/^[0-9a-f-]{36}$/.test(c)) return c === tokenTid.toLowerCase();
  // A *.onmicrosoft.com name cannot be compared to a GUID offline; the email-domain check still applies.
  return !!tokenTid;
}

/**
 * Keeps an access token fresh for one user. `save` persists rotated tokens
 * (sealed) after every refresh; `onRevoked` clears them when Entra says the
 * grant is dead.
 */
export class MsTokenProvider {
  private t: MsTokens;
  private app: MsAppConfig;
  private f: FetchLike;
  private save: (t: MsTokens) => Promise<void>;
  private onRevoked: () => Promise<void>;
  private now: () => number;
  constructor(o: {
    tokens: MsTokens;
    app: MsAppConfig;
    fetch: FetchLike;
    save: (t: MsTokens) => Promise<void>;
    onRevoked: () => Promise<void>;
    now?: () => number;
  }) {
    this.t = o.tokens;
    this.app = o.app;
    this.f = o.fetch;
    this.save = o.save;
    this.onRevoked = o.onRevoked;
    this.now = o.now ?? Date.now;
  }
  async token(force = false): Promise<string> {
    if (!force && this.t.accessToken && this.t.expiresAt - this.now() > 120_000) return this.t.accessToken;
    try {
      this.t = await refreshTokens(this.app, this.t, this.f, this.now());
    } catch (e) {
      if (e instanceof MsAuthError && e.code === "reconnect") await this.onRevoked().catch(() => undefined);
      throw e;
    }
    await this.save(this.t);
    return this.t.accessToken;
  }
}
