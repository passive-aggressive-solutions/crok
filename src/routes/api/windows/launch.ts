import { createFileRoute } from "@tanstack/react-router";
import { routeSessionUserId } from "@/lib/auth/route-session.server";
import { authorizeRoute, deniedResponse } from "@/lib/route-guards";

/**
 * Old Windows handoff.
 * The desktop is drawn in CROK now. This route still requires a CROK session,
 * then returns to the Windows page. It does not open Guacamole's web app.
 */
export const Route = createFileRoute("/api/windows/launch")({
  server: {
    handlers: {
      GET: async ({ request }) => {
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
        return new Response(null, {
          status: 302,
          headers: {
            location: "/apps/windows?desk=1",
            "cache-control": "no-store",
            "referrer-policy": "no-referrer",
          },
        });
      },
    },
  },
});
