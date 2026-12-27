/**
 * LAN-only mode (src/lib/lan-only-core.ts). Off by default: every request goes on.
 * When an owner turns it on, a request from outside the allowed networks gets
 * a 403 before any page, API, or server function runs. This machine's own
 * console (loopback, no forwarding headers) is always allowed, and
 * CROK_LAN_ONLY=off in the service environment forces the mode off.
 * Runs first (middleware names sort that way).
 */
import { socketAddressFrom } from "../../src/lib/client-ip.ts";
import { lanOnlyRefusal } from "../../src/lib/lan-only-core.ts";
import { lanOnlyDecisionFor } from "../../src/lib/lan-only.server.ts";

interface LanOnlyEvent {
  url: URL;
  req: Request;
}

export default async function crokLanOnly(event: LanOnlyEvent, next: () => unknown | Promise<unknown>): Promise<unknown> {
  let allowed = true;
  try {
    allowed = (await lanOnlyDecisionFor(event.req.headers, socketAddressFrom(event))).allowed;
  } catch (err) {
    // The setting read already falls back to its last value. A throw here is a bug: log it and let the request on.
    console.error("lan-only: check failed", err instanceof Error ? err.name : "unknown");
  }
  if (allowed) return next();
  return lanOnlyRefusal(event.req.headers.get("accept"), event.url?.pathname || "/");
}
