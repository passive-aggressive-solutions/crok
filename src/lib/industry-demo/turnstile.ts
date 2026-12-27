/**
 * Industry-demo captcha. Same rule as careers: the check is on only when both
 * the site key and the matching key are set. A missing pair leaves local installs
 * unchanged. When the pair is set, a bad or missing answer fails closed.
 * The check value is posted only to Cloudflare siteverify. It is not logged.
 */
import {
  TURNSTILE_VERIFY_URL,
  normalizeHost,
  turnstileTokenOk,
  turnstileVerified,
} from "../careers-core.ts";
import { SHOP_ORIGINS } from "../shop.ts";

export const DEMO_TURNSTILE_ERROR = "Please complete the check and try again.";

type Env = Record<string, string | undefined>;

export type TurnstileFetch = (
  url: string,
  init: { method: string; body: URLSearchParams; signal?: AbortSignal },
) => Promise<{ ok: boolean; status?: number; json: () => Promise<unknown> }>;

/** On only when BOTH DEMO_TURNSTILE_SITE_KEY and DEMO_TURNSTILE_SECRET_KEY are set. */
export function demoTurnstileConfig(env: Env = process.env): { siteKey: string; secret: string } | null {
  const siteKey = env.DEMO_TURNSTILE_SITE_KEY?.trim() ?? "";
  const secret = env.DEMO_TURNSTILE_SECRET_KEY?.trim() ?? "";
  return siteKey && secret ? { siteKey, secret } : null;
}

/** Public widget key, or null when the check is off. Never the matching key. */
export function demoTurnstileSiteKey(env: Env = process.env): string | null {
  return demoTurnstileConfig(env)?.siteKey ?? null;
}

/** Hostnames Cloudflare may report for this shop. A request host is not added by itself. */
export function demoTurnstileHosts(env: Env = process.env): string[] {
  const hosts = new Set<string>();
  for (const origin of SHOP_ORIGINS) {
    try {
      hosts.add(normalizeHost(new URL(origin).hostname));
    } catch {
      // A bad built-in origin is skipped.
    }
  }
  for (const key of ["BETTER_AUTH_URL", "CROK_PUBLIC_URL"] as const) {
    const raw = env[key]?.trim();
    if (!raw) continue;
    try {
      hosts.add(normalizeHost(new URL(raw).hostname));
    } catch {
      // A bad public URL does not widen the list.
    }
  }
  hosts.delete("");
  return [...hosts];
}

/**
 * True when the check is off, or Cloudflare accepts the answer for one of our hosts.
 * A configured check with no answer, a failed call, or another hostname fails closed.
 */
export async function verifyDemoTurnstile(opts: {
  env: Env;
  token: string;
  ip: string;
  fetchImpl?: TurnstileFetch;
}): Promise<{ ok: true } | { ok: false; error: string }> {
  const cfg = demoTurnstileConfig(opts.env);
  if (!cfg) return { ok: true };
  if (!turnstileTokenOk(opts.token)) return { ok: false, error: DEMO_TURNSTILE_ERROR };
  const fetchImpl = opts.fetchImpl ?? ((url, init) => fetch(url, init));
  try {
    const body = new URLSearchParams({ secret: cfg.secret, response: opts.token });
    if (opts.ip && opts.ip !== "unknown") body.set("remoteip", opts.ip);
    const response = await fetchImpl(TURNSTILE_VERIFY_URL, {
      method: "POST",
      body,
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) return { ok: false, error: DEMO_TURNSTILE_ERROR };
    if (!turnstileVerified(await response.json(), demoTurnstileHosts(opts.env))) {
      return { ok: false, error: DEMO_TURNSTILE_ERROR };
    }
    return { ok: true };
  } catch (err) {
    console.error("[crok-demo] captcha check failed:", err instanceof Error ? err.message : "error");
    return { ok: false, error: DEMO_TURNSTILE_ERROR };
  }
}
