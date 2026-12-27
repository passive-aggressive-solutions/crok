import { createFileRoute } from "@tanstack/react-router";
import { routeSessionUserId } from "@/lib/auth/route-session.server";
import { authorizeRoute, deniedResponse } from "@/lib/route-guards";

/**
 * Same-origin Guacamole tunnel.
 * The browser never receives a Guacamole pass. This route checks the CROK session first.
 */
export const Route = createFileRoute("/api/windows/tunnel/$ticket")({
  server: {
    handlers: {
      GET: ({ request, params }) => handle(request, params.ticket),
      POST: ({ request, params }) => handle(request, params.ticket),
    },
  },
});

async function handle(request: Request, ticket: string): Promise<Response> {
  const gate = await authorizeRoute(request, { sessionUserId: routeSessionUserId });
  if (!gate.ok || !gate.userId) {
    const { sessionsConfigured, requireUserId, UnauthorizedError } = await import("@/lib/auth/verify.server");
    if (sessionsConfigured()) return deniedResponse(gate.ok ? 401 : gate.status);
    try {
      await requireUserId();
    } catch (err) {
      if (err instanceof UnauthorizedError) return deniedResponse(401);
      throw err;
    }
  }
  const { proxyWindowsTunnel } = await import("@/lib/windows-session.server");
  return proxyWindowsTunnel(request, ticket);
}
