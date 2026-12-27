import { createFileRoute } from "@tanstack/react-router";
import { routeSessionUserId } from "@/lib/auth/route-session.server";
import { getSql } from "@/lib/db";
import { readLabGpuEnabled } from "@/lib/lab-gpu-core";
import { readPatchNotice } from "@/lib/patch-notice-core";
import { authorizeRoute, deniedResponse } from "@/lib/route-guards";
import { shellNoticePayload, timeEnteredOn } from "@/lib/shell-notices";

/**
 * Signed-in header poll. Patch state ignores the clock. Timesheet hours are
 * decided on the device. This route does not write.
 */
export const Route = createFileRoute("/api/shell-notices")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const gate = await authorizeRoute(request, { sessionUserId: routeSessionUserId });
        if (!gate.ok || !gate.userId) return deniedResponse(gate.ok ? 401 : gate.status);
        const day = new URL(request.url).searchParams.get("day") ?? "";
        const headers = { "cache-control": "no-store" };
        try {
          const sql = await getSql();
          const q = <T>(text: string, params?: unknown[]) => sql.query<T>(text, params ?? []);
          const patch = await readPatchNotice(q, new Date());
          const timesheetEntered = await timeEnteredOn(q, gate.userId, day);
          const labGpuOn = await readLabGpuEnabled(q).catch(() => false);
          return Response.json(shellNoticePayload(patch, timesheetEntered, labGpuOn), { headers });
        } catch {
          return Response.json(shellNoticePayload({ on: false, expiresAt: null }, null), { headers });
        }
      },
    },
  },
});
