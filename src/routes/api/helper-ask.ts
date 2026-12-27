import { createFileRoute } from "@tanstack/react-router";
import { routeSessionUserId } from "@/lib/auth/route-session.server";
import { authorizeRoute, deniedResponse } from "@/lib/route-guards";

/**
 * Stream one local helper answer. Anonymous callers are refused, including on a LAN.
 * The access log keeps the model and the tool names. It does not keep the question.
 */
export const Route = createFileRoute("/api/helper-ask")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const gate = await authorizeRoute(request, { sessionUserId: routeSessionUserId });
        if (!gate.ok || !gate.userId) return deniedResponse(gate.ok ? 401 : gate.status);
        let body: unknown = {};
        try {
          body = await request.json();
        } catch {
          body = {};
        }
        const { streamHelperAsk } = await import("@/lib/helper-brain");
        return streamHelperAsk(gate.userId, body, request.signal);
      },
    },
  },
});
