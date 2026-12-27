import { createFileRoute } from "@tanstack/react-router";
import { routeSessionUserId } from "@/lib/auth/route-session.server";
import { canSeeDeploys } from "@/lib/deploys-core";
import { subscribePipelineLive } from "@/lib/pipeline-live-bus";
import { openLiveStream } from "@/lib/pipeline-live-core";
import { refreshRunners, refreshRunnersOnOpen, runnerPollSeconds } from "@/lib/pipeline-runner-refresh.server";
import { loadLiveBoard } from "@/lib/pipeline-live-store";
import { authorizeRoute, deniedResponse } from "@/lib/route-guards";

/**
 * One Server-Sent Events stream for Diagnostics > Deploys > Pipeline > Live.
 * The same people who can see Deploys. Signed-out callers get 401. There is
 * no poll on this route: the browser holds the stream and the server pushes
 * a new board when a webhook or a coder job changes. Opening the stream reads
 * the runners once. POST asks for a runner refresh: a visible Live or Runners
 * page sends it on its visibility-aware cadence. Same seat check as GET.
 */
export const Route = createFileRoute("/api/pipeline-live")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const gate = await authorizeRoute(request, {
          sessionUserId: routeSessionUserId,
          sessionAllowed: async (userId) => {
            const { diagnosticsSeatFor } = await import("@/lib/install-ops.server");
            const seat = await diagnosticsSeatFor(userId);
            return canSeeDeploys(seat);
          },
        });
        if (!gate.ok || !gate.userId) return deniedResponse(gate.ok ? 401 : gate.status);
        const board = await loadLiveBoard();
        const stream = openLiveStream(board, subscribePipelineLive, { signal: request.signal });
        refreshRunnersOnOpen();
        return new Response(stream, {
          headers: {
            "content-type": "text/event-stream",
            "cache-control": "no-cache, no-transform",
            connection: "keep-alive",
            "x-accel-buffering": "no",
        },
        });
      },
      POST: async ({ request }) => {
        const gate = await authorizeRoute(request, {
          sessionUserId: routeSessionUserId,
          sessionAllowed: async (userId) => {
            const { diagnosticsSeatFor } = await import("@/lib/install-ops.server");
            const seat = await diagnosticsSeatFor(userId);
            return canSeeDeploys(seat);
          },
        });
        if (!gate.ok || !gate.userId) return deniedResponse(gate.ok ? 401 : gate.status);
        const result = await refreshRunners();
        return Response.json(
          { ok: true, result, everySeconds: runnerPollSeconds() },
          { headers: { "cache-control": "no-store" } },
        );
      },
    },
  },
});
