import { createFileRoute } from "@tanstack/react-router";
import { routeSessionUserId } from "@/lib/auth/route-session.server";
import { authorizeRoute, deniedResponse } from "@/lib/route-guards";
import { tokenHttpResponse } from "@/lib/rtc-core";

/**
 * Short-lived LiveKit token for a group thread.
 * Signed-in only. The caller must be a member of the thread and of its shop.
 * Another shop's owner or admin is refused. The API secret is never returned.
 */
export const Route = createFileRoute("/api/rtc/token")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const gate = await authorizeRoute(request, { sessionUserId: routeSessionUserId });
        if (!gate.ok || !gate.userId) return deniedResponse(gate.ok ? 401 : gate.status);
        let conversationId = NaN;
        try {
          const body = (await request.json()) as { conversationId?: unknown };
          conversationId = Number(body?.conversationId);
        } catch {
          conversationId = NaN;
        }
        if (!Number.isInteger(conversationId) || conversationId <= 0) {
          return tokenHttpResponse({ ok: false, status: 403, error: "Missing thread." }, "");
        }
        const { issueGroupToken } = await import("@/lib/rtc.server");
        return issueGroupToken(gate.userId, conversationId);
      },
    },
  },
});
