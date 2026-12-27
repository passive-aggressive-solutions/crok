import { createFileRoute } from "@tanstack/react-router";
import { shopAccessFor } from "@/lib/access";
import { routeSessionUserId } from "@/lib/auth/route-session.server";
import { enqueueJob } from "@/lib/job-queue";
import { authorizeRoute, deniedResponse } from "@/lib/route-guards";

/**
 * Nightly public-job fetch. Callers: `crok cron job-feed` with
 * `Authorization: Bearer $CRON_SECRET`, or a signed-in install Owner/Admin.
 * The handler only enqueues crok-worker. It does not fetch boards itself.
 * Public listing pages are on the careers host and do not use this route.
 */
export const Route = createFileRoute("/api/job-feed")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const gate = await authorizeRoute(request, {
          cronSecret: process.env.CRON_SECRET,
          sessionUserId: routeSessionUserId,
          sessionAllowed: async (userId) => {
            try {
              const me = await shopAccessFor(userId);
              return me.installOps === true;
            } catch {
              return false;
            }
          },
        });
        if (!gate.ok) return deniedResponse(gate.status);
        const force = new URL(request.url).searchParams.get("force") === "1";
        try {
          const queued = await enqueueJob("fetch_job_feed", { force }, { maxAttempts: 2, jobKey: force ? "fetch_job_feed_now" : "fetch_job_feed" });
          if (!queued) return Response.json({ ok: false, queued: false }, { status: 503, headers: { "cache-control": "no-store" } });
          return Response.json({ ok: true, queued: true }, { headers: { "cache-control": "no-store" } });
        } catch (err) {
          if ((err as { code?: string }).code === "23505") {
            return Response.json({ ok: true, queued: true }, { headers: { "cache-control": "no-store" } });
          }
          throw err;
        }
      },
    },
  },
});
