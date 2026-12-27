import { createFileRoute } from "@tanstack/react-router";
import { routeSessionUserId } from "@/lib/auth/route-session.server";
import { authorizeRoute, deniedResponse } from "@/lib/route-guards";

/** Decline from a phone notification. Signed-in only. The body is a ring id. */
export const Route = createFileRoute("/api/call-ring")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const gate = await authorizeRoute(request, { sessionUserId: routeSessionUserId });
        if (!gate.ok || !gate.userId) return deniedResponse(gate.ok ? 401 : gate.status);
        let ringId = NaN;
        try {
          const body = (await request.json()) as { action?: unknown; ringId?: unknown };
          if (body.action !== "decline") return new Response("Decline only.", { status: 400 });
          ringId = Number(body.ringId);
        } catch {
          ringId = NaN;
        }
        if (!Number.isInteger(ringId) || ringId <= 0) return new Response("Missing ring.", { status: 400 });
        const { declineRingFor } = await import("@/lib/call-phone-ring");
        const ok = await declineRingFor(gate.userId, ringId);
        return Response.json({ ok });
      },
    },
  },
});
