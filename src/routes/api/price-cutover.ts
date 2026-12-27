import { createFileRoute } from "@tanstack/react-router";
import { canApprovePrices, shopAccessFor } from "@/lib/access";
import { routeSessionUserId } from "@/lib/auth/route-session.server";
import { applyDuePriceLists } from "@/lib/price-lists";
import { authorizeRoute, deniedResponse } from "@/lib/route-guards";

/**
 * Daily price-list cutover (`crok-cron-price-cutover.timer`, 04:05 UTC).
 *
 * `crok cron price-cutover` sends GET with `Authorization: Bearer $CRON_SECRET`.
 * That is the only machine caller.
 * A signed-in owner, developer or chief estimator may also run it by hand.
 * Everyone else gets 401/403. Without CRON_SECRET set, the cron gets 401.
 * (Due price lists also apply when a signed-in user opens the price desk.)
 */
export const Route = createFileRoute("/api/price-cutover")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const gate = await authorizeRoute(request, {
          cronSecret: process.env.CRON_SECRET,
          sessionUserId: routeSessionUserId,
          sessionAllowed: async (userId) => canApprovePrices(await shopAccessFor(userId)),
        });
        if (!gate.ok) return deniedResponse(gate.status);
        const r = await applyDuePriceLists();
        return Response.json({ ok: true, ...r }, { headers: { "cache-control": "no-store" } });
      },
    },
  },
});
