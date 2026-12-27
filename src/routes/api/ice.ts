import { createFileRoute } from "@tanstack/react-router";
import { routeSessionUserId } from "@/lib/auth/route-session.server";
import { authorizeRoute, deniedResponse } from "@/lib/route-guards";
import { iceResponse } from "@/lib/ice-core";

/** STUN + short-lived TURN credentials for the signed-in user. TURN_SECRET is never returned or logged. */
export const Route = createFileRoute("/api/ice")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const gate = await authorizeRoute(request, { sessionUserId: routeSessionUserId });
        if (!gate.ok || !gate.userId) return deniedResponse(gate.ok ? 401 : gate.status);
        return iceResponse(gate.userId, {
          TURN_SECRET: process.env.TURN_SECRET,
          TURN_URLS: process.env.TURN_URLS,
          STUN_URLS: process.env.STUN_URLS,
        });
      },
    },
  },
});
