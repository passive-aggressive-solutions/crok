import { createFileRoute } from "@tanstack/react-router";
import { routeSessionUserId } from "@/lib/auth/route-session.server";
import { authorizeRoute, deniedResponse } from "@/lib/route-guards";

/**
 * One shop image for a signed-in person in that shop.
 * The proposal and the picker link here. Bytes are not inlined.
 */
export const Route = createFileRoute("/api/note-image")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const gate = await authorizeRoute(request, { sessionUserId: routeSessionUserId });
        if (!gate.ok || !gate.userId) return deniedResponse(gate.ok ? 401 : gate.status);
        const url = new URL(request.url);
        const id = Number(url.searchParams.get("id"));
        const kind = url.searchParams.get("kind") === "thumb" ? "thumb" : "full";
        if (!Number.isInteger(id) || id <= 0) return new Response("Bad request", { status: 400 });
        const { loadNoteImageBytes } = await import("@/lib/note-images");
        const file = await loadNoteImageBytes(gate.userId, id, kind);
        if (!file) return new Response("Not found", { status: 404 });
        const { imageResponse } = await import("@/lib/image-response");
        return imageResponse(request, file);
      },
    },
  },
});
