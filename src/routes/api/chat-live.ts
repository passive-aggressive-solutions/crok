import { createFileRoute } from "@tanstack/react-router";
import { CrossSiteRequestError, assertSameSiteRequest } from "@/lib/auth/isolation.server";
import { requireUserId } from "@/lib/auth/verify.server";
import { subscribeChatLive } from "@/lib/chat-live-bus";
import { refuseAnonymousLive } from "@/lib/chat-live-core";
import { requireModuleRead } from "@/lib/module-access";
import { authorizeRoute, deniedResponse } from "@/lib/route-guards";

/** Same person authMiddleware would resolve. Signed out stays null, including on the LAN. */
async function liveUserId(): Promise<string | null> {
  try {
    assertSameSiteRequest();
  } catch (err) {
    if (err instanceof CrossSiteRequestError) return null;
    throw err;
  }
  try {
    return await requireUserId();
  } catch {
    return null;
  }
}

/**
 * One Server-Sent Events stream per signed-in person.
 * A comment line every 15 seconds keeps proxies from treating the stream as idle.
 * Anonymous callers, including on the LAN, get 401 before any event.
 */
export const Route = createFileRoute("/api/chat-live")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const gate = await authorizeRoute(request, { sessionUserId: liveUserId });
        if (!gate.ok || !gate.userId) return deniedResponse(gate.ok ? 401 : gate.status);
        try {
          await requireModuleRead(gate.userId, "chat", "Chat");
        } catch (err) {
          const message = err instanceof Error ? err.message : "This screen is off for your role.";
          return new Response(message, { status: 403 });
        }
        refuseAnonymousLive(gate.userId);
        const userId = gate.userId;
        let closed = false;
        const encoder = new TextEncoder();
        const stream = new ReadableStream({
          async start(controller) {
            const send = (chunk: string) => {
              if (closed) return;
              try {
                controller.enqueue(encoder.encode(chunk));
              } catch {
                closed = true;
              }
            };
            send(`retry: 1000\n\n`);
            const { actorFor } = await import("@/lib/chat-channels");
            const { deliverLive } = await import("@/lib/chat-live");
            const { getSql } = await import("@/lib/db");
            const sql = await getSql();
            const off = subscribeChatLive((event) => {
              void (async () => {
                try {
                  const { actor } = await actorFor(userId);
                  const frame = await deliverLive(sql, actor, event);
                  if (!frame) return;
                  send(`data: ${JSON.stringify(frame)}\n\n`);
                } catch {
                  /* drop this event */
                }
              })();
            });
            const ping = setInterval(() => send(`: ping\n\n`), 15_000);
            if (typeof ping.unref === "function") ping.unref();
            const stop = () => {
              if (closed) return;
              closed = true;
              clearInterval(ping);
              off();
              try {
                controller.close();
              } catch {
                /* already closed */
              }
            };
            request.signal.addEventListener("abort", stop);
          },
        });
        return new Response(stream, {
          headers: {
            "content-type": "text/event-stream",
            "cache-control": "no-cache, no-transform",
            connection: "keep-alive",
            "x-accel-buffering": "no",
          },
        });
      },
    },
  },
});
