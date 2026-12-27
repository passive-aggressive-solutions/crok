import { createFileRoute } from "@tanstack/react-router";
import { routeSessionUserId } from "@/lib/auth/route-session.server";
import { authorizeRoute, deniedResponse } from "@/lib/route-guards";

/**
 * Opens a scanned receipt or vendor invoice from the Account screens (inline, so the browser shows
 * the photo or PDF). Signed-in users only, and only when they can view the books and the document
 * belongs to their shop. Nothing is written.
 */
export const Route = createFileRoute("/api/acct-file")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const gate = await authorizeRoute(request, { sessionUserId: routeSessionUserId });
        if (!gate.ok || !gate.userId) return deniedResponse(gate.ok ? 401 : gate.status);
        const id = Number(new URL(request.url).searchParams.get("doc"));
        if (!Number.isInteger(id) || id <= 0) return new Response("Bad request", { status: 400 });
        const [{ shopAccessFor, shopIdFor }, { acctRights, documentVisible }, { screenByNo }, { getSql }, { loadDocumentFile, fileType }] =
          await Promise.all([
            import("@/lib/access"),
            import("@/lib/accounting-core"),
            import("@/lib/screens"),
            import("@/lib/db"),
            import("@/lib/ingest"),
          ]);
        const [me, shopId, sql] = await Promise.all([shopAccessFor(gate.userId), shopIdFor(gate.userId), getSql()]);
        const rights = acctRights({
          level: me.access.account ?? "none",
          role: me.role,
          isOwner: me.isOwner,
          isDeveloper: me.isDeveloper,
          stageNew: screenByNo(1000)?.stage === "new",
        });
        if (!rights.canView) return deniedResponse(403);
        const q = <T,>(text: string, params?: unknown[]) => sql.query<T>(text, params);
        const ok = await documentVisible(q, { userId: gate.userId, shopId, canEdit: false }, id);
        if (!ok) return new Response("Not found", { status: 404 });
        const file = await loadDocumentFile(id);
        if (!file) return new Response("The file is not stored on this scan.", { status: 404 });
        const name = file.filename.replace(/["\r\n\\/]/g, "").slice(0, 180) || "receipt";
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
