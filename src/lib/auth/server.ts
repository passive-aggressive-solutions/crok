/**
 * Self-hosted Better Auth for THIS app (server-only).
 *
 * Pre-wired for live preview + deploy — do not rewrite this file. To enable
 * local email/password, flip the flag in `./email-password` only (see auth skill).
 *
 * The app runs its own Better Auth at `/api/auth/*`, so the session cookie stays
 * on this app's own origin. Sign-in federates to the shared **Grok auth broker**
 * (`GROK_AUTH_ISSUER`) via the `genericOAuth` plugin — the broker brokers the
 * upstream sign-in methods (Google, X, …) and holds their shared secrets; this
 * app only holds its own client id/secret and names the upstream it wants via
 * each provider's `idp` hint.
 *
 * Tri-mode:
 *   - Deployed: the deployer injects a per-app `GROK_AUTH_*` + `BETTER_AUTH_URL`
 *     + `DATABASE_URL`, so real federated auth is persisted in Postgres.
 *   - Sandbox live preview: no injection -> falls back to the shared **preview
 *     client** (`./preview`) and derives the preview's `https://*.grok-sandbox.com`
 *     origin from the request, so real sign-in works (no demo users). Sessions
 *     and identities persist in the embedded PGLite DB (same DB as app data);
 *     the process restart wipes both. Live-preview iframe clients use a bearer
 *     token (partitioned cookies) — see `client.ts`.
 *   - Off (`VITE_AUTH_ENABLED=false`, the shipped default): no providers;
 *     `requireUserId` resolves a dev user with no database configured, and
 *     throws fail-closed once `DATABASE_URL` is set (see `verify.server.ts`).
 *
 * NEVER import this from client code — it pulls in `pg` + the preview secret +
 * server-only Better Auth internals. The client uses `@/lib/auth/client`;
 * components read the user via `@/lib/auth/use-current-user`; server functions get
 * a verified id via `@/lib/auth/middleware`.
 */
import { betterAuth } from "better-auth";
import { bearer, genericOAuth } from "better-auth/plugins";
import { tanstackStartCookies } from "better-auth/tanstack-start";
import { getCookie } from "@tanstack/react-start/server";
import { randomBytes } from "node:crypto";
import { Pool } from "pg";
import { ensureDbReady, getPglite } from "../db";
import { databaseUrlForClient, pgClientOptions } from "../../../scripts/db-ca.mjs";
import { poolExtra } from "../../../scripts/db-pool.mjs";
import { emailAndPasswordEnabled } from "./email-password";
import { authRateLimit } from "./rate-limit";
import { LOCAL_AUTH, authMode, brokerEnabled } from "./auth-mode";
import { GATE_PROVIDER_ID, gateIdentitySessions } from "./gate-session.server";
import { passkeyFirstSignIn } from "./passkey-first.server";
import { GROK_PROVIDERS } from "./providers";
import { brokerCallbackPath } from "./oauth-callback-path";
import { pgliteDialect } from "./pglite-dialect";
import { isDemoMode } from "../demo/demo-core.ts";
import { demoMagicLinkPlugin } from "../demo/magic-link-config.ts";
import { sendDemoLink } from "../demo/magic-mail.server.ts";
import { startDemoGuards } from "../demo/demo.server.ts";
import { DEVELOPER_EMAILS, LEGACY_OWNER_EMAILS, fallbackOwnerEmails } from "../shop";
import { extraOrigins, publicOrigin } from "../public-origin";
import {
  GROK_ISSUER_DEFAULT,
  PREVIEW_ALLOWED_HOSTS,
  PREVIEW_CLIENT_ID,
  PREVIEW_CLIENT_SECRET,
} from "./preview";

// Demo instance: refuse Neon/production before anything else, then fence outbound calls.
startDemoGuards();
const demoMode = isDemoMode();

// Kick (and share) PGLite bootstrap as soon as the auth server module loads.
// The upload sweep starts here so it does not ride on the next workbook upload,
// and so the client bundle does not pull the parser in through db.ts.
void ensureDbReady().then(() => {
  void import("../estimating-workbook-run.ts")
    .then((mod) => {
      mod.startEstimatingUploadSweep();
    })
    .catch(() => undefined);
  void import("../pipeline-snapshots.ts")
    .then((mod) => {
      mod.startLxcMetricSweep();
    })
    .catch(() => undefined);
});

/**
 * Preview secret must outlive module reloads: PGLite (and its session rows) is
 * stored on `globalThis`, so an HMR re-eval of this file must NOT mint a new
 * signing secret or every existing session becomes invalid mid-dev. Process
 * restart clears both the secret and PGLite together.
 */
const globalAuthRef = globalThis as typeof globalThis & {
  __grokAuthPreviewSecret__?: string;
};
function previewAuthSecret(): string {
  globalAuthRef.__grokAuthPreviewSecret__ ??= randomBytes(32).toString("hex");
  return globalAuthRef.__grokAuthPreviewSecret__;
}

/** Read an env var, treating empty/whitespace as unset. */
const env = (key: string): string | undefined => {
  const value = process.env[key]?.trim();
  return value ? value : undefined;
};

const SHOP_PROD_ORIGIN = "https://crok.us.com";

function asOrigin(value: string): string {
  try {
    return new URL(value).origin;
  } catch {
    return value.replace(/\/+$/, "");
  }
}

// Explicit off-switch. The deployer sets `VITE_AUTH_ENABLED=true` when it
// provisions auth; set it to "false" to force auth off everywhere (dev user).
const authDisabled = env("VITE_AUTH_ENABLED") === "false";

// Broker federation creds: the deployer injects a per-app client when deployed;
// otherwise fall back to the shared live-preview client, which the broker accepts
// for any `*.grok-sandbox.com` callback (see `./preview`).
const grokIssuer = env("GROK_AUTH_ISSUER") ?? GROK_ISSUER_DEFAULT;
const grokClientId = env("GROK_AUTH_CLIENT_ID") ?? PREVIEW_CLIENT_ID;
const grokClientSecret = env("GROK_AUTH_CLIENT_SECRET") ?? PREVIEW_CLIENT_SECRET;

/** True when federated sign-in is active (real auth is enforced). */
/** "local" (default): password + required authenticator. "broker" only when CROK_AUTH_MODE=broker. */
export const crokAuthMode = authMode(process.env);
const localMode = crokAuthMode === "local";
const brokerOn = brokerEnabled(process.env);

export const authConfigured =
  !authDisabled && !demoMode && (localMode || Boolean(grokClientId && grokClientSecret));

// This app's own Better Auth origin. When deployed the deployer injects the
// public URL. In the sandbox live preview there's no fixed URL (each preview gets
// a dynamic `*.grok-sandbox.com` host), so we hand Better Auth a dynamic baseURL:
// it derives the origin per-request from the (proxied) host, validated against the
// preview allowlist, which makes the OAuth `redirect_uri` the concrete preview URL
// the broker's preview client accepts.
const rawBaseURL = publicOrigin(process.env);
const explicitBaseURL = rawBaseURL ? asOrigin(rawBaseURL) : undefined;
// Explicit `string[]` (not a readonly tuple) — Better Auth's DynamicBaseURLConfig
// requires a mutable `allowedHosts: string[]`.
const previewAllowedHosts: string[] = [...PREVIEW_ALLOWED_HOSTS];
// Local `npm run dev` (port 8080 contract). Browsers may send Origin as any of
// these for the same server — trusting only `localhost` rejects `127.0.0.1` and
// breaks email/password with "Invalid origin".
const LOCAL_DEV_ORIGINS: string[] = [
  "http://localhost:8080",
  "http://127.0.0.1:8080",
  "http://[::1]:8080",
];
const baseURL = explicitBaseURL ?? {
  // Include loopback hosts so dynamic baseURL resolves for local email/password
  // (not only the preview wildcard).
  allowedHosts: [...previewAllowedHosts, "localhost", "127.0.0.1", "[::1]"],
  // `auto` → trust both http:// and https:// expansions of allowedHosts
  // (preview is https; local dev is http).
  protocol: "auto" as const,
  fallback: "http://localhost:8080",
};

// A self-hosted or production process does not trust sandbox preview hosts.
const allowPreviewHosts = !env("CROK_INSTALL") && env("NODE_ENV") !== "production";

// Origins Better Auth accepts on credentialed POSTs (sign-up/sign-in, etc.).
// Missing entries here surface as FORBIDDEN "Invalid origin".
// The public address comes from CROK_PUBLIC_URL or BETTER_AUTH_URL.
const trustedOrigins: string[] = [
  ...new Set(
    [
      explicitBaseURL,
      SHOP_PROD_ORIGIN,
      "https://estimate.crok.us.com",
      ...extraOrigins(process.env),
      // The shared sandbox live-preview hosts are for previews only, never production.
      ...(allowPreviewHosts
        ? [
            "https://*.grok-sandbox.com",
            ...previewAllowedHosts,
            ...previewAllowedHosts.flatMap((host) => [`https://${host}`, `http://${host}`]),
            ...LOCAL_DEV_ORIGINS,
          ]
        : []),
    ].filter((v): v is string => Boolean(v)),
  ),
];

const databaseUrl = databaseUrlForClient({ ...process.env, DATABASE_URL: env("DATABASE_URL") || "" }) || undefined;

// Static broker OAuth endpoints (skip OIDC discovery on every sign-in / callback).
// Discovery would cost an extra network hop to the broker before the popup can
// even redirect to Google/X — the live-preview popup felt stuck on the app for
// that whole round-trip. These paths match the broker's discovery document.
const issuerBase = grokIssuer.replace(/\/+$/, "");
const grokAuthorizationUrl = `${issuerBase}/api/auth/oauth2/authorize`;
const grokTokenUrl = `${issuerBase}/api/auth/oauth2/token`;
const grokUserInfoUrl = `${issuerBase}/api/auth/oauth2/userinfo`;

// Real Postgres when `DATABASE_URL` is set (deployed apps), else the app's
// embedded PGLite (preview) via a Kysely dialect — so Better Auth persists to the
// SAME DB as app data, including email/password users. Both use the Better Auth
// schema from `migrations/auth/0001_auth.sql`, copied into `migrations/` when
// the app turns sign-in on.
const authPool = databaseUrl ? new Pool(pgClientOptions(databaseUrl, poolExtra("auth"))) : null;
const database = authPool ?? { dialect: pgliteDialect(() => getPglite()), type: "postgres" as const };

/** End the auth pool on process shutdown. No-op on the PGLite preview. */
export async function closeAuthPool(): Promise<void> {
  if (!authPool) return;
  await authPool.end().catch(() => undefined);
}

/** Session token cookie name — also read by the live-preview popup completion page. */
export const SESSION_TOKEN_COOKIE = "__Host-grok-auth.session_token";

// Built separately so the `betterAuth({...})` call stays easy to edit without
// breaking brackets (models often trip on the conditional plugin spread).
const grokOAuthPlugin = authConfigured && brokerOn && Boolean(grokClientId && grokClientSecret)
  ? genericOAuth({
      config: GROK_PROVIDERS.map(({ providerId, idp }) => ({
        providerId,
        clientId: grokClientId as string,
        clientSecret: grokClientSecret as string,
        // Prefer static endpoints over `discoveryUrl` so initiating (and
        // completing) OAuth does not wait on a broker discovery fetch.
        authorizationUrl: grokAuthorizationUrl,
        tokenUrl: grokTokenUrl,
        userInfoUrl: grokUserInfoUrl,
        scopes: ["openid", "profile", "email"],
        // `prompt: "login"` forces the broker to re-authenticate against the
        // upstream on every sign-in instead of silently reusing an existing
        // broker session. Combined with the broker sending Google
        // `prompt=select_account`, the user always gets the account chooser
        // and can pick (or switch) which account to sign in with.
        authorizationUrlParams: { idp, prompt: "login" },
        // 1.6 did not send PKCE. The broker client was registered for that
        // request. 1.7 turns PKCE on unless a provider sets this to false.
        pkce: false,
      })),
    })
  : null;

export const auth = betterAuth({
  baseURL,
  // Deployed apps inject BETTER_AUTH_SECRET. Preview: process-stable secret on
  // globalThis so HMR doesn't invalidate PGLite-backed sessions (see above).
  secret: env("BETTER_AUTH_SECRET") ?? previewAuthSecret(),
  database,

  // CSRF / origin check for credentialed auth POSTs (email sign-up/sign-in, …).
  // See `trustedOrigins` construction above — must cover live preview hosts AND
  // local loopback variants, or clients get "Invalid origin".
  trustedOrigins,

  // get-session is exempt from the per-IP cap. Sign-in, sign-up, password
  // reset, and two-factor keep short windows (see ./rate-limit).
  rateLimit: authRateLimit,

  // Encrypt broker-issued OAuth tokens at rest, and treat the broker's upstreams
  // as trusted first-party identities. The broker owns identity and X emails are
  // synthetic/unverified, so WITHOUT this a login can fail with
  // `account_not_linked` (Better Auth refuses to attach an untrusted, unverified
  // identity to an existing user). Google and X carry DISTINCT emails, so this
  // never merges them into one user — they stay separate identities.
  account: {
    encryptOAuthTokens: true,
    accountLinking: {
      enabled: true,
      trustedProviders: [
        ...GROK_PROVIDERS.map((p) => p.providerId),
        GATE_PROVIDER_ID,
      ],
      // X's synthetic email is never "verified", so don't gate linking on the
      // local user's email-verified state.
      requireLocalEmailVerified: false,
    },
  },

  // Do not cache the session in `session_data`. That cookie kept answering
  // `/get-session` for minutes after the session row was deleted, so a revoked
  // device saw the authenticator instead of sign-in. The session token is still
  // checked against the database on the next request.
  session: localMode
    ? {
        // Local installs: shorter sessions, sliding refresh, fresh sign-in for sensitive actions.
        expiresIn: LOCAL_AUTH.sessionExpiresIn,
        updateAge: LOCAL_AUTH.sessionUpdateAge,
        freshAge: LOCAL_AUTH.freshAge,
        cookieCache: { enabled: false },
      }
    : { cookieCache: { enabled: false } },

  // Local email/password — toggled only via `./email-password` (not a plugin).
  // Hashing is Better Auth's default (scrypt, salted). Local mode raises the length floor.
  ...(emailAndPasswordEnabled
    ? {
        emailAndPassword: localMode
          ? {
              enabled: true,
              minPasswordLength: LOCAL_AUTH.minPasswordLength,
              maxPasswordLength: LOCAL_AUTH.maxPasswordLength,
              revokeSessionsOnPasswordReset: true,
            }
          : { enabled: true },
      }
    : {}),

  // `__Host-` prefixed cookies: the browser REFUSES any same-named cookie that
  // carries a `Domain` attribute, so a sibling `*.grok.me` app cannot "toss" a
  // `Domain=.grok.me` session cookie onto this app. `__Host-` requires Secure +
  // Path=/ + no Domain; Better Auth otherwise uses `__Secure-` (which permits
  // Domain), so we drop its auto prefix (`useSecureCookies: false`) and set
  // Secure + the names ourselves. (Browsers allow Secure cookies on
  // `http://localhost`, so local dev still works.)
  advanced: {
    useSecureCookies: false,
    defaultCookieAttributes: { secure: true, sameSite: "lax", path: "/" },
    cookies: {
      session_token: { name: SESSION_TOKEN_COOKIE },
      session_data: { name: "__Host-grok-auth.session_data" },
      account_data: { name: "__Host-grok-auth.account_data" },
      dont_remember: { name: "__Host-grok-auth.dont_remember" },
    },
  },

  databaseHooks: {
    // Every sign-in path (password, Google/X, gate identity, magic link) makes a session here.
    // A deactivated employee gets none. Owner and developer emails are exempt.
    session: {
      create: {
        before: async (session: { userId: string }) => {
          const { sessionUserAllowed } = await import("./employment-lock.server");
          if (!(await sessionUserAllowed(session.userId))) return false;
        },
      },
    },
    // Demo: every new magic-link user is seated in the demo shop with the demo role.
    ...(demoMode
      ? {
          user: {
            create: {
              after: async (user: { id: string; email: string; name?: string | null }) => {
                const { provisionDemoVisitor } = await import("../demo/provision.server.ts");
                await provisionDemoVisitor(user);
              },
            },
          },
        }
      : {}),
  },

  plugins: [
    // Demo instance only: single-use 30-minute email links (no grok broker, no MFA).
    ...(demoMode
      ? [demoMagicLinkPlugin({ send: sendDemoLink, protectedEmails: [...new Set([...LEGACY_OWNER_EMAILS, ...fallbackOwnerEmails()])].concat(DEVELOPER_EMAILS) })]
      : brokerOn
        ? [gateIdentitySessions()]
        : []),

    // One genericOAuth provider per upstream (when auth is on), all federating
    // to the broker with the SAME client and differing only by the `idp` hint.
    // 1.7 serves those providers on `/callback/:id`. Keep the broker's
    // `/oauth2/callback/:id` redirect URI.
    ...(grokOAuthPlugin ? [grokOAuthPlugin, brokerCallbackPath()] : []),

    // Accept `Authorization: Bearer <session-token>` as an alternative to the
    // cookie. Needed for the LIVE PREVIEW: the app runs in an embedded iframe
    // where cookies are partitioned, so after popup sign-in it authenticates with
    // a bearer token instead (see `client.ts` / the `auth` skill). The hook only
    // fires when an Authorization header is present, so the cookie path
    // (deployed apps) is unaffected.
    bearer(),

    // Passkey-first sign-in (local installs only). Open only for a person with a passkey whose
    // company turned on passkey-only sign-in, or whose account has no password. See
    // passkey-first.server.ts and docs/mfa-step-up.md.
    ...(localMode && !demoMode ? [passkeyFirstSignIn()] : []),

    // Bridges Better Auth's Set-Cookie into TanStack Start responses. MUST be
    // last so it runs after every other plugin's hooks.
    tanstackStartCookies(),
  ],
});

export function readSessionToken(): string | null {
  return getCookie(SESSION_TOKEN_COOKIE) ?? null;
}

// Re-exported for convenience; the array lives in the dependency-free
// `providers.ts` so the client can import it too.
export { GROK_PROVIDERS } from "./providers";
