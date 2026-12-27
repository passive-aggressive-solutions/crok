import { createFileRoute } from "@tanstack/react-router";
import { authorizeRoute, deniedResponse } from "@/lib/route-guards";

/**
 * Hardware telemetry retention (hourly cron): raw power / sentinel rows older than 7 days and
 * per-minute rollup rows older than 90 days. Moved off the 5-second ingest path.
 * Callers: `crok cron telemetry-prune` with `Authorization: Bearer $CRON_SECRET`.
 */
export const Route = createFileRoute("/api/telemetry-prune")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const gate = await authorizeRoute(request, { cronSecret: process.env.CRON_SECRET });
        if (!gate.ok) return deniedResponse(gate.status);
        const { pruneTelemetry } = await import("@/lib/telemetry");
        const { purgeRemoteGateAudit } = await import("@/lib/remote-gate");
        const { getSql } = await import("@/lib/db");
        const r = await pruneTelemetry();
        const sql = await getSql();
        const remoteGatePurged = await purgeRemoteGateAudit(
          (text, params) => sql.query(text, params ?? []),
          process.env.CROK_REMOTE_GATE_KEEP_DAYS,
        );
        return Response.json({ ok: true, ...r, remoteGatePurged }, { headers: { "cache-control": "no-store" } });
      },
    },
  },
});
