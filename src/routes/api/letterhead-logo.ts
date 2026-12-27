import { createFileRoute } from "@tanstack/react-router";
import { routeSessionUserId } from "@/lib/auth/route-session.server";
import { authorizeRoute, deniedResponse } from "@/lib/route-guards";

/**
 * Serves one uploaded letterhead logo (print_logos) from the signed-in user's shop,
 * the same scope as the Print options list. Starter logos are static files in /logos.
 * Read only. Private cache with an ETag.
 */
export const Route = createFileRoute("/api/letterhead-logo")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const gate = await authorizeRoute(request, { sessionUserId: routeSessionUserId });
        if (!gate.ok || !gate.userId) return deniedResponse(gate.ok ? 401 : gate.status);
        const id = Number(new URL(request.url).searchParams.get("id"));
        if (!Number.isInteger(id) || id <= 0) return new Response("Bad request", { status: 400 });
        const { shopIdFor } = await import("@/lib/access");
        const { loadLogoBytes } = await import("@/lib/logos");
        const file = await loadLogoBytes(await shopIdFor(gate.userId), id);
        if (!file) return new Response("Not found", { status: 404 });
        const { imageResponse } = await import("@/lib/image-response");
        return imageResponse(request, file);
      },
    },
  },
});
