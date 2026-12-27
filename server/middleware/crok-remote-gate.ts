/**
 * Desk and sign-in remote gate. Careers is answered by crok-careers before
 * this file runs (middleware names sort that way). Machine routes are skipped
 * inside the gate. Report mode, the default, never refuses.
 */
import { socketAddressFrom } from "../../src/lib/client-ip.ts";
import { parseGateMode } from "../../src/lib/ingress-core.ts";
import { refusalPage } from "../../src/lib/remote-gate.ts";
import { handleRemoteGate } from "../../src/lib/remote-gate.server.ts";

interface GateEvent {
  url: URL;
  req: Request;
}

function safeError(err: unknown): string {
  const message = err instanceof Error ? `${err.name}: ${err.message}` : "unknown";
  return message.replace(/[A-Za-z0-9_-]{20,}/g, "[redacted]").slice(0, 180);
}

export default async function crokRemoteGateMiddleware(
  event: GateEvent,
  next: () => unknown | Promise<unknown>,
): Promise<unknown> {
  try {
    const response = await handleRemoteGate({
      url: event.url,
      headers: event.req.headers,
      socketAddress: socketAddressFrom(event),
    });
    if (response) return response;
  } catch (err) {
    console.error(`remote-gate: check failed: ${safeError(err)}`);
    if (parseGateMode(process.env.CROK_REMOTE_GATE).mode === "enforce") return refusalPage();
  }
  return next();
}
