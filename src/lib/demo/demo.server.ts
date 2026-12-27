/**
 * Demo-mode runtime guards (server-only).
 *
 * - `startDemoGuards()` refuses to run demo mode against Neon/production and, in demo mode,
 *   wraps global fetch so outbound calls can only reach loopback (plus DEMO_ALLOWED_HOSTS).
 * - `assertLiveSideEffect(what)` throws "disabled in demo" for code paths that would touch a
 *   real service (mail, Cloudflare, payments, Proxmox, Windows, rack/PID crons).
 */
import { DemoDisabledError, assertDemoSafe, isDemoMode, outboundAllowed } from "./demo-core.ts";

const g = globalThis as typeof globalThis & { __crokDemoGuards__?: boolean };

export function startDemoGuards(env: Record<string, string | undefined> = process.env): void {
  if (!isDemoMode(env)) return;
  assertDemoSafe(env);
  if (g.__crokDemoGuards__) return;
  g.__crokDemoGuards__ = true;
  const allow = (env.DEMO_ALLOWED_HOSTS ?? "").split(",");
  const realFetch = globalThis.fetch.bind(globalThis);
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (!outboundAllowed(url, allow)) {
      let host = url;
      try {
        host = new URL(url).hostname;
      } catch {
        /* keep raw */
      }
      throw new DemoDisabledError(`Outbound call to ${host}`);
    }
    return realFetch(input as RequestInfo, init);
  }) as typeof fetch;
  console.log("[crok-demo] demo mode on: outbound calls limited to loopback");
}

export function assertLiveSideEffect(what: string, env: Record<string, string | undefined> = process.env): void {
  if (isDemoMode(env)) throw new DemoDisabledError(what);
}

export { isDemoMode };
