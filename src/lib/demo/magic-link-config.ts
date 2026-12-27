/**
 * Demo magic-link plugin factory. Only imports Better Auth, so tests can run it against the
 * memory adapter. Links are single-use (Better Auth deletes the token on first verify) and
 * expire after MAGIC_LINK_TTL_MIN (30) minutes. Requests are limited per email and per client IP.
 */
import { APIError } from "better-auth/api";
import { magicLink } from "better-auth/plugins/magic-link";
import { currentSocketAddress } from "../client-peer.ts";
import { MAGIC_LINK_TTL_SEC, RateLimiter, clientIp, demoEmailRefusal } from "./demo-core.ts";

export type SendDemoLink = (to: string, url: string) => Promise<void>;

export function demoMagicLinkPlugin(opts: {
  send: SendDemoLink;
  protectedEmails: readonly string[];
  perEmail?: RateLimiter;
  perIp?: RateLimiter;
}) {
  const perEmail = opts.perEmail ?? new RateLimiter(3, 15 * 60_000);
  const perIp = opts.perIp ?? new RateLimiter(10, 15 * 60_000);
  return magicLink({
    expiresIn: MAGIC_LINK_TTL_SEC,
    allowedAttempts: 1,
    storeToken: "hashed",
    async sendMagicLink({ email, url }, ctx) {
      const refusal = demoEmailRefusal(email, opts.protectedEmails);
      if (refusal) throw new APIError("BAD_REQUEST", { message: refusal });
      const ip = clientIp(ctx?.request?.headers ?? ctx?.headers, currentSocketAddress());
      if (!perIp.take(`ip:${ip}`) || !perEmail.take(`email:${email.trim().toLowerCase()}`)) {
        throw new APIError("TOO_MANY_REQUESTS", {
          message: "Too many sign-in links requested. Try again in 15 minutes.",
        });
      }
      await opts.send(email, url);
    },
  });
}
