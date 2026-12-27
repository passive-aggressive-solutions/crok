import { createFileRoute } from "@tanstack/react-router";
import { routeSessionUserId } from "@/lib/auth/route-session.server";
import { authorizeRoute, deniedResponse } from "@/lib/route-guards";

/**
 * Serves one accreditation logo image to signed-in users of the shop that owns it.
 * The library and estimate views link here instead of inlining base64. Read only.
 */
export const Route = createFileRoute("/api/accred-logo")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const gate = await authorizeRoute(request, { sessionUserId: routeSessionUserId });
        if (!gate.ok || !gate.userId) return deniedResponse(gate.ok ? 401 : gate.status);
        const id = Number(new URL(request.url).searchParams.get("id"));
        if (!Number.isInteger(id) || id <= 0) return new Response("Bad request", { status: 400 });
        const { loadAccredLogoBytes } = await import("@/lib/accreditation");
        let file = await loadAccredLogoBytes(gate.userId, id);
        if (!file) return new Response("Not found", { status: 404 });
        if (new URL(request.url).searchParams.get("fit") === "badge") {
          const { preparePrintBadge } = await import("@/lib/note-image-process");
          const small = await preparePrintBadge(file.buf, file.contentType);
          file = { contentType: small.contentType, buf: Buffer.from(small.bytes) };
        }
        const { imageResponse } = await import("@/lib/image-response");
        return imageResponse(request, file);
      },
    },
  },
});
