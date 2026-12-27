/**
 * Demo instance (CROK_DEMO_MODE=1): cron and integration endpoints that would reach real
 * services (PID step, price cutover, rack/UPS ingest, GPU queues, mail OAuth) answer 503
 * "disabled in demo". No-op outside demo mode.
 */
import { demoBlockedPath, isDemoMode } from "../../src/lib/demo/demo-core.ts";

export default async function crokDemoMiddleware(
  event: { url: URL },
  next: () => unknown | Promise<unknown>,
): Promise<unknown> {
  if (isDemoMode() && demoBlockedPath(event.url.pathname)) {
    return Response.json(
      { ok: false, error: "Disabled in demo." },
      { status: 503, headers: { "cache-control": "no-store" } },
    );
  }
  return next();
}
