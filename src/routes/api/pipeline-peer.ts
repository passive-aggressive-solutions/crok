import { createFileRoute } from "@tanstack/react-router";
import { readMetricsEnv } from "@/lib/pipeline-env";
import { handlePipelinePeer, peerTokenOk } from "@/lib/pipeline-peer";
import { authorizeRoute, deniedResponse } from "@/lib/route-guards";

/**
 * Machine bearer for the other CROK instance. Owner and admin sessions do not
 * open this route. An unset token answers 404 and does not touch the database.
 * A set token is checked with authorizeRoute before any row is read.
 */
export const Route = createFileRoute("/api/pipeline-peer")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const env = readMetricsEnv();
        if (!env.peerToken) return handlePipelinePeer(request, "", async () => []);
        const gate = await authorizeRoute(request, {
          deviceTokenOk: (authorization) => peerTokenOk(authorization, env.peerToken),
        });
        if (!gate.ok) return deniedResponse(gate.status);
        const { localPeerRows } = await import("@/lib/pipeline.server");
        return handlePipelinePeer(request, env.peerToken, localPeerRows);
      },
    },
  },
});
