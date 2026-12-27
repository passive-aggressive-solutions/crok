import { createFileRoute } from "@tanstack/react-router";
import { routeSessionUserId } from "@/lib/auth/route-session.server";
import { authorizeRoute, deniedResponse } from "@/lib/route-guards";

/**
 * Opens a receipt photo from an approval card. Signed-in users only, and only when they may
 * decide that receipt (supervisor, owner, admin, or the person who sent it). Nothing is written.
 */
export const Route = createFileRoute("/api/approval-file")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const gate = await authorizeRoute(request, { sessionUserId: routeSessionUserId });
        if (!gate.ok || !gate.userId) return deniedResponse(gate.ok ? 401 : gate.status);
        const id = Number(new URL(request.url).searchParams.get("doc"));
        if (!Number.isInteger(id) || id <= 0) return new Response("Bad request", { status: 400 });
        const [{ approverWithLabel }, { shopAccessFor, shopIdFor }, { approvalDocumentVisible }, { getSql }, { loadDocumentFile, fileType }] =
          await Promise.all([
            import("@/lib/approval-actor"),
            import("@/lib/access"),
            import("@/lib/approvals-core"),
            import("@/lib/db"),
            import("@/lib/ingest"),
          ]);
        const [me, shopId, sql] = await Promise.all([shopAccessFor(gate.userId), shopIdFor(gate.userId), getSql()]);
        const q = <T,>(text: string, params?: unknown[]) => sql.query<T>(text, params);
        const vis = await approvalDocumentVisible(q, await approverWithLabel(q, gate.userId, shopId, me), id);
        if (!vis.ok) return new Response("Not found", { status: 404 });
        const file = await loadDocumentFile(id);
        if (!file) return new Response("The file is not stored on this scan.", { status: 404 });
        const name = (vis.filename || file.filename).replace(/["\r\n\\/]/g, "").slice(0, 180) || "receipt";
        return new Response(new Uint8Array(file.buf), {
          headers: {
            "content-type": fileType(file.filename) || "application/octet-stream",
            "content-disposition": `inline; filename="${name}"`,
            "content-length": String(file.buf.length),
            "x-content-type-options": "nosniff",
            "cache-control": "private, no-store",
          },
        });
      },
    },
  },
});
