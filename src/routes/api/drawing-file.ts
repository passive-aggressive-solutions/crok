import { createFileRoute } from "@tanstack/react-router";
import { routeSessionUserId } from "@/lib/auth/route-session.server";
import { authorizeRoute, deniedResponse } from "@/lib/route-guards";

/** Signed-in download of one drawing revision. The name is the vault number and revision. */
export const Route = createFileRoute("/api/drawing-file")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const gate = await authorizeRoute(request, { sessionUserId: routeSessionUserId });
        if (!gate.ok || !gate.userId) return deniedResponse(gate.ok ? 401 : gate.status);
        const url = new URL(request.url);
        const drawingId = url.searchParams.get("drawingId")?.trim() ?? "";
        const revisionId = url.searchParams.get("revisionId")?.trim() || null;
        const plot = url.searchParams.get("plot") === "1";
        if (!drawingId || drawingId.length > 40) return new Response("Bad request", { status: 400 });
        if (revisionId && revisionId.length > 40) return new Response("Bad request", { status: 400 });
        const [{ isEngineeringNotFound }, { openDrawingDownload }] = await Promise.all([
          import("@/lib/engineering/gate"),
          import("@/lib/engineering/api"),
        ]);
        try {
          const file = await openDrawingDownload(gate.userId, { drawingId, revisionId, plot });
          if (!file || isEngineeringNotFound(file) || !("bytes" in file)) {
            return new Response("Not found", { status: 404, headers: { "cache-control": "no-store" } });
          }
          const disposition = file.contentDisposition;
          const type = file.contentType;
          return new Response(new Uint8Array(file.bytes), {
            headers: {
              "content-type": type,
              "content-disposition": disposition,
              "content-length": String(file.bytes.length),
              "x-content-type-options": "nosniff",
              "cache-control": "private, no-store",
            },
          });
        } catch (err) {
          const message = err instanceof Error ? err.message : "That drawing was not found.";
          const status = /not found/i.test(message) ? 404 : err instanceof Error && "status" in err && err.status === 403 ? 403 : 400;
          return new Response(message, { status, headers: { "cache-control": "no-store" } });
        }
      },
    },
  },
});
