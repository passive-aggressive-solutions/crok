import { createFileRoute } from "@tanstack/react-router";
import { authorizeRoute, deniedResponse } from "@/lib/route-guards";

/**
 * Daily removal of industry demos whose 14 days are up, and of demo
 * signups that expired before the email was confirmed
 * (`crok-cron-demo-wipe.timer`, 04:20 UTC, and the crok-worker crontab).
 * A second run is a no-op. Callers: `crok cron demo-wipe` with
 * `Authorization: Bearer $CRON_SECRET`.
 */
export const Route = createFileRoute("/api/demo-wipe")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const gate = await authorizeRoute(request, { cronSecret: process.env.CRON_SECRET });
        if (!gate.ok) return deniedResponse(gate.status);
        const { getSql, withTransaction } = await import("@/lib/db");
        const { wipeExpiredIndustryDemos } = await import("@/lib/industry-demo/wipe.ts");
        const sql = await getSql();
        const result = await withTransaction((tx) =>
          wipeExpiredIndustryDemos((text, params) => tx.query(text, params), new Date()),
        );
        console.log(`[demo-wipe] removed ${result.wiped.length}; left ${result.kept}; purged ${result.purged}`);
        return Response.json(
          { ok: true, removed: result.wiped.length, left: result.kept, purged: result.purged },
          { headers: { "cache-control": "no-store" } },
        );
      },
    },
  },
});
