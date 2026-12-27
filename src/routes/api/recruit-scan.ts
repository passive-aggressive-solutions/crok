import { createFileRoute } from "@tanstack/react-router";
import { shopAccessFor } from "@/lib/access";
import { routeSessionUserId } from "@/lib/auth/route-session.server";
import { recruitRole } from "@/lib/recruit-core";
import { scanPendingFiles } from "@/lib/recruit-scan.server";
import { authorizeRoute, deniedResponse } from "@/lib/route-guards";

/**
 * Resume virus-scan sweep (`crok-cron-recruit-scan.timer`, hourly). Scans resumes still "not scanned yet".
 * Callers: `crok cron recruit-scan` with `Authorization: Bearer $CRON_SECRET`, or a signed-in Recruit Admin.
 * Does nothing until CLAMAV_URL is set.
 */
export const Route = createFileRoute("/api/recruit-scan")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const gate = await authorizeRoute(request, {
          cronSecret: process.env.CRON_SECRET,
          sessionUserId: routeSessionUserId,
          sessionAllowed: async (userId) => recruitRole(await shopAccessFor(userId)) === "admin",
        });
        if (!gate.ok) return deniedResponse(gate.status);
        const r = await scanPendingFiles(25);
        return Response.json({ ok: true, ...r }, { headers: { "cache-control": "no-store" } });
      },
    },
  },
});
