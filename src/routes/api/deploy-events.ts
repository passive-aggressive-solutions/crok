import { createFileRoute } from "@tanstack/react-router";
import { readMetricsEnv } from "@/lib/pipeline-env";
import { clientRateKey, takeRate, type RateState } from "@/lib/pipeline-live-core";
import { handleStageEvent, stageEventTokenOk } from "@/lib/pipeline-stage-events";
import { authorizeRoute, deniedResponse } from "@/lib/route-guards";

/**
 * Stage start and end events from the deploy scripts (deb build, staging checks, logged-in checks, banner).
 * Machine bearer in CROK_DEPLOY_EVENT_TOKEN. Unset answers 404 and touches nothing.
 * Wrong bearer is 401. Owner and admin sessions do not open this route. More than
 * 60 posts a minute from one address is 429. The token is never logged or returned.
 */
const rates: RateState = new Map();

function tooMany(retryAfterSec: number): Response {
  return Response.json(
    { error: "too many" },
    { status: 429, headers: { "cache-control": "no-store", "retry-after": String(retryAfterSec) } },
  );
}

export const Route = createFileRoute("/api/deploy-events")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const token = readMetricsEnv().deployEventToken;
        if (!token) return handleStageEvent(request, "", async () => "duplicate", Date.now());
        const limit = takeRate(rates, clientRateKey(request.headers), Date.now(), 60, 60_000);
        if (!limit.ok) return tooMany(limit.retryAfterSec);
        const gate = await authorizeRoute(request, {
          deviceTokenOk: (authorization) => stageEventTokenOk(authorization, token),
        });
        if (!gate.ok) return deniedResponse(gate.status);
        const { storeStageEvent } = await import("@/lib/pipeline-stage-events.server");
        return handleStageEvent(request, token, storeStageEvent, Date.now());
      },
    },
  },
});
