import { createFileRoute } from "@tanstack/react-router";
import { routeSessionUserId } from "@/lib/auth/route-session.server";
import { requireModuleRead } from "@/lib/module-access";
import { authorizeRoute, deniedResponse } from "@/lib/route-guards";

/** Signed-in download of one chat attachment. The caller must already be able to see the message. */
export const Route = createFileRoute("/api/chat-file")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const gate = await authorizeRoute(request, { sessionUserId: routeSessionUserId });
        if (!gate.ok || !gate.userId) return deniedResponse(gate.ok ? 401 : gate.status);
        try {
          await requireModuleRead(gate.userId, "chat", "Chat");
        } catch (err) {
          const message = err instanceof Error ? err.message : "This screen is off for your role.";
          return new Response(message, { status: 403 });
        }
        const id = Number(new URL(request.url).searchParams.get("id"));
        if (!Number.isInteger(id) || id <= 0) return new Response("Bad request", { status: 400 });
        const [{ actorFor }, { getSql }, { openChatAttachment }] = await Promise.all([
          import("@/lib/chat-channels"),
          import("@/lib/db"),
          import("@/lib/chat-files"),
        ]);
        const [{ actor }, sql] = await Promise.all([actorFor(gate.userId), getSql()]);
        try {
          const file = await openChatAttachment(sql, actor, id);
          const name = file.filename.replace(/["\r\n\\]/g, "").slice(0, 180) || "download";
          const type = /^[\w.+-]+\/[\w.+-]+$/.test(file.contentType) ? file.contentType : "application/octet-stream";
          return new Response(new Uint8Array(file.bytes), {
            headers: {
              "content-type": type,
              "content-disposition": `attachment; filename="${name}"`,
              "content-length": String(file.bytes.length),
              "x-content-type-options": "nosniff",
              "cache-control": "private, no-store",
            },
          });
        } catch (err) {
          const message = err instanceof Error ? err.message : "File not found.";
          const status = /not found/i.test(message) ? 404 : 400;
          return new Response(message, { status });
        }
      },
    },
  },
});
