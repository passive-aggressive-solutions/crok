import { createFileRoute } from "@tanstack/react-router";
import { routeSessionUserId } from "@/lib/auth/route-session.server";
import { authorizeRoute, deniedResponse } from "@/lib/route-guards";

/**
 * One file that belongs to a feedback note. Signed in, and only when the
 * note is on the caller's shop. The body is the file. Nothing about the
 * bytes is written to the log.
 */
export const Route = createFileRoute("/api/feedback-file")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const gate = await authorizeRoute(request, { sessionUserId: routeSessionUserId });
        if (!gate.ok || !gate.userId) return deniedResponse(gate.ok ? 401 : gate.status);
        const id = new URL(request.url).searchParams.get("id")?.trim() ?? "";
        if (!id) return new Response("Bad request", { status: 400 });
        const [{ shopAccessFor, shopIdFor }, { getSql }, feedback, { openFeedbackFile }] = await Promise.all([
          import("@/lib/access"),
          import("@/lib/db"),
          import("@/lib/feedback-core"),
          import("@/lib/feedback-files-core"),
        ]);
        const { FeedbackError, isFeedbackAdmin } = feedback;
        const [me, shopId, sql] = await Promise.all([shopAccessFor(gate.userId), shopIdFor(gate.userId), getSql()]);
        const who = await sql.query<{ name: string | null }>(`select name from "user" where id = $1 limit 1`, [gate.userId]);
        const viewer = {
          userId: gate.userId,
          shopId,
          isAdmin: isFeedbackAdmin(me),
          name: (who[0]?.name || "Someone").trim(),
        };
        try {
          const file = await openFeedbackFile((text, params) => sql.query(text, params), viewer, id);
          if (!file) return new Response("Not found", { status: 404 });
          const name = file.filename.replace(/["\r\n\\]/g, "").slice(0, 180) || "file";
          const known = new Set([
            "image/png",
            "image/jpeg",
            "image/gif",
            "image/webp",
            "application/pdf",
            "text/plain",
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
          ]);
          const type = known.has(file.contentType) ? file.contentType : "application/octet-stream";
          const inline = type.startsWith("image/") || type === "application/pdf";
          return new Response(new Uint8Array(file.bytes), {
            headers: {
              "content-type": type,
              "content-disposition": `${inline ? "inline" : "attachment"}; filename="${name}"`,
              "content-length": String(file.bytes.byteLength),
              "x-content-type-options": "nosniff",
              "content-security-policy": "default-src 'none'; sandbox",
              "referrer-policy": "no-referrer",
              "cache-control": "private, no-store",
            },
          });
        } catch (err) {
          if (err instanceof FeedbackError) return new Response("Bad request", { status: 400 });
          return new Response("Not found", { status: 404 });
        }
      },
    },
  },
});
