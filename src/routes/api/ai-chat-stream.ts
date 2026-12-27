import { createFileRoute } from "@tanstack/react-router";
import { routeSessionUserId } from "@/lib/auth/route-session.server";
import { authorizeRoute, deniedResponse } from "@/lib/route-guards";

/**
 * Stream one Local AI reply to its owner.
 * The usage log keeps counts and speed. It does not keep the words.
 */
export const Route = createFileRoute("/api/ai-chat-stream")({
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
        const { streamLocalAiChat } = await import("@/lib/ai-chat");
        return streamLocalAiChat(gate.userId, body, request.signal);
      },
    },
  },
});
