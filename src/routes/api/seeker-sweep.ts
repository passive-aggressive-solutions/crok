import { createFileRoute } from "@tanstack/react-router";
import { authorizeRoute, deniedResponse } from "@/lib/route-guards";

/**
 * Careers resume bank sweep (hourly cron): virus-scan quarantined seeker resumes, apply
 * idle expiry (warn 30 days before, hide at 12 months idle, delete profile data 30 days later),
 * and expire past-due talent contact requests (14 days).
 * Callers: `crok cron seeker-sweep` with `Authorization: Bearer $CRON_SECRET`.
 */
export const Route = createFileRoute("/api/seeker-sweep")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const gate = await authorizeRoute(request, { cronSecret: process.env.CRON_SECRET });
        if (!gate.ok) return deniedResponse(gate.status);
        const { seekerSweep } = await import("@/lib/seeker/profile.server");
        const { seekerExpiryMail } = await import("@/lib/seeker/auth.server");
        const { expireContactRequests } = await import("@/lib/talent-contact");
        const r = await seekerSweep({ warn: seekerExpiryMail });
        const expiredContacts = await expireContactRequests().catch(() => 0);
        return Response.json({ ok: true, ...r, expiredContacts }, { headers: { "cache-control": "no-store" } });
      },
    },
  },
});
