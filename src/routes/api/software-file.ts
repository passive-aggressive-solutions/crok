import { createFileRoute } from "@tanstack/react-router";
import { routeSessionUserId } from "@/lib/auth/route-session.server";
import { authorizeRoute, deniedResponse } from "@/lib/route-guards";

/** Signed-in download of one software package file. Writes the download log, then returns the bytes. */
export const Route = createFileRoute("/api/software-file")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const gate = await authorizeRoute(request, { sessionUserId: routeSessionUserId });
        if (!gate.ok || !gate.userId) return deniedResponse(gate.ok ? 401 : gate.status);
        const id = Number(new URL(request.url).searchParams.get("id"));
        if (!Number.isInteger(id) || id <= 0) return new Response("Bad request", { status: 400 });
        const [{ shopAccessFor, shopIdFor }, { getSql }, { openSoftwareDownload }] = await Promise.all([
          import("@/lib/access"),
          import("@/lib/db"),
          import("@/lib/software-store"),
        ]);
        const [me, shopId, sql] = await Promise.all([shopAccessFor(gate.userId), shopIdFor(gate.userId), getSql()]);
        try {
          const file = await openSoftwareDownload(
            sql,
            { role: me.role, isOwner: me.isOwner, isDeveloper: me.isDeveloper },
            shopId,
            gate.userId,
            id,
          );
          const name = file.filename.replace(/["\r\n\\]/g, "").slice(0, 180) || "download";
          return new Response(new Uint8Array(file.bytes), {
            headers: {
              "content-type": "application/octet-stream",
              "content-disposition": `attachment; filename="${name}"`,
              "content-length": String(file.bytes.length),
              "x-content-type-options": "nosniff",
              "cache-control": "private, no-store",
            },
          });
        } catch (err) {
          const message = err instanceof Error ? err.message : "Not found";
          const status = message === "Not found" ? 404 : 400;
          return new Response(message, { status });
        }
      },
    },
  },
});
