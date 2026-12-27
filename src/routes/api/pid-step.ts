import { createFileRoute } from "@tanstack/react-router";
import { routeSessionUserId } from "@/lib/auth/route-session.server";
import { canEnterCrokpit } from "@/lib/crokpit-core";
import { getSql } from "@/lib/db";
import { refreshOwners } from "@/lib/owner-store";
import { runPidStep } from "@/lib/pid";
import { authorizeRoute, deniedResponse } from "@/lib/route-guards";

/**
 * Hourly PID controller step (`crok-cron-pid-step.timer`, minute 0).
 *
 * `crok cron pid-step` sends GET with `Authorization: Bearer $CRON_SECRET`. A signed-in CROKPIT
 * owner may also run it by hand. Everyone else gets 401/403; without CRON_SECRET the cron
 * gets 401. Samples are keyed by the hour, so extra calls in the same hour do nothing.
 */
export const Route = createFileRoute("/api/pid-step")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const gate = await authorizeRoute(request, {
          cronSecret: process.env.CRON_SECRET,
          sessionUserId: routeSessionUserId,
          sessionAllowed: async (userId) => {
            await refreshOwners();
            const sql = await getSql();
            const rows = await sql.query<{ email: string }>(`select coalesce(email, '') as email from "user" where id = $1`, [userId]);
            return canEnterCrokpit(rows[0]?.email ?? "");
          },
        });
        if (!gate.ok) return deniedResponse(gate.status);
        const r = await runPidStep(await getSql());
        return Response.json(r, { status: r.ok ? 200 : 503, headers: { "cache-control": "no-store" } });
      },
    },
  },
});
