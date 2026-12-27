import { createFileRoute } from "@tanstack/react-router";
import { routeSessionUserId } from "@/lib/auth/route-session.server";
import { authorizeRoute, deniedResponse } from "@/lib/route-guards";

/**
 * Company map basemap, behind sign-in. One Protomaps .pmtiles archive read
 * with HTTP Range requests, plus optional font glyphs for tile labels.
 * Nothing here goes to an outside map service. See docs/company-map.md.
 *
 * GET /api/company-map-tiles                     the archive (Range)
 * GET /api/company-map-tiles?glyph=FONT&range=R  one glyph file (R like 0-255)
 */
export const Route = createFileRoute("/api/company-map-tiles")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const gate = await authorizeRoute(request, { sessionUserId: routeSessionUserId });
        if (!gate.ok || !gate.userId) return deniedResponse(gate.ok ? 401 : gate.status);
        const [{ assertScreen }, { serveCompanyMapTiles }] = await Promise.all([
          import("@/lib/module-access"),
          import("@/lib/company-map-tiles.server"),
        ]);
        try {
          await assertScreen(gate.userId, 785);
        } catch {
          return deniedResponse(403);
        }
        return serveCompanyMapTiles(request, process.env);
      },
    },
  },
});
