import { createFileRoute } from "@tanstack/react-router";
import { authorizeRoute, deniedResponse } from "@/lib/route-guards";

/**
 * Nightly Knox drop sweep (`crok-cron-knox-sweep.timer`, 03:40 UTC, and the
 * crok-worker crontab). Deletes the host object, then the row. A second run
 * is a no-op. The log is a count. Callers: `crok cron knox-sweep` with
 * `Authorization: Bearer $CRON_SECRET`.
 */
export const Route = createFileRoute("/api/knox-sweep")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const gate = await authorizeRoute(request, { cronSecret: process.env.CRON_SECRET });
        if (!gate.ok) return deniedResponse(gate.status);
        const { sweepKnoxDrops } = await import("@/lib/knox-drop");
        const { knoxSweepLog } = await import("@/lib/knox-shop");
        const result = await sweepKnoxDrops();
        console.log(knoxSweepLog(result));
        return Response.json(
          { ok: true, removed: result.removed.length, left: result.kept },
          { headers: { "cache-control": "no-store" } },
        );
      },
    },
  },
});
