import type { BetterAuthPlugin } from "better-auth";

/**
 * 1.6 generic OAuth called the broker back at `/api/auth/oauth2/callback/<id>`.
 * 1.7 mounts the handler at `/api/auth/callback/<id>` and builds `redirect_uri`
 * from `callbackPath`. The broker still allows only the 1.6 path, so the
 * provider keeps that path and the auth route rewrites the browser hit onto
 * the new handler. The token exchange uses `callbackPath`, so both sides of
 * the code exchange still name the same redirect URI.
 */
export const LEGACY_OAUTH_CALLBACK_PREFIX = "/api/auth/oauth2/callback/";
const SOCIAL_CALLBACK_PREFIX = "/api/auth/callback/";
const BROKER_CALLBACK_PREFIX = "/oauth2/callback/";

export function brokerCallbackPath(): BetterAuthPlugin {
  return {
    id: "crok-broker-callback-path",
    init(ctx) {
      const socialProviders = ctx.socialProviders.map((provider) => {
        if (!provider.id.startsWith("grok-")) return provider;
        return {
          ...provider,
          callbackPath: `${BROKER_CALLBACK_PREFIX}${provider.id}`,
        };
      });
      return { context: { socialProviders } };
    },
  };
}

/** Point a legacy broker callback at the 1.7 social callback handler. */
export function legacyOAuthCallbackRequest(request: Request): Request {
  const url = new URL(request.url);
  if (!url.pathname.startsWith(LEGACY_OAUTH_CALLBACK_PREFIX)) return request;
  const id = url.pathname.slice(LEGACY_OAUTH_CALLBACK_PREFIX.length);
  if (!/^[A-Za-z0-9._-]+$/.test(id)) return request;
  url.pathname = `${SOCIAL_CALLBACK_PREFIX}${id}`;
  return new Request(url, request);
}
