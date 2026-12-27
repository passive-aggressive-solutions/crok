import { createFileRoute } from "@tanstack/react-router";
import { routeSessionUserId } from "@/lib/auth/route-session.server";
import { healthDetailBody, healthResponse, type HealthCaller } from "@/lib/health-access";
import { INSTALL_OPS_DENIED } from "@/lib/install-ops";
import { ingestTokenConfigured, ingestTokenOk, receiptMode } from "@/lib/ingest";
import { RACK } from "@/lib/rack";
import { authorizeRoute, deniedResponse } from "@/lib/route-guards";
import { BUILD_INFO } from "@/lib/build-info.generated";

/**
 * Health and ingest wiring for CROK devices.
 * The device bearer token (INGEST_TOKEN) still receives the full payload.
 * A signed-in session receives it only with Diagnostics access: the install
 * owner, or an Owner/Admin of that owner's shop. Every other signed-in user
 * gets the same refusal as a signed-out caller. There is no open liveness
 * answer: monitors must send the token.
 */
async function sessionInstallOps(userId: string): Promise<boolean> {
  const { assertInstallOps } = await import("@/lib/install-ops.server");
  try {
    await assertInstallOps(userId);
    return true;
  } catch (err) {
    if (err instanceof Error && err.message === INSTALL_OPS_DENIED) return false;
    throw err;
  }
}

export const Route = createFileRoute("/api/health")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const gate = await authorizeRoute(request, {
          deviceTokenOk: ingestTokenOk,
          sessionUserId: routeSessionUserId,
        });
        if (!gate.ok) return deniedResponse(gate.status);
        const caller: HealthCaller =
          gate.via === "device"
            ? { via: "device" }
            : { via: "session", installOps: await sessionInstallOps(gate.userId ?? "") };
        return healthResponse(
          caller,
          healthDetailBody({
            sha: BUILD_INFO.sha,
            buildTime: BUILD_INFO.buildTime,
            crokLan: RACK.crokLan,
            tokenSet: ingestTokenConfigured(),
            modalixReceipts: receiptMode(),
          }),
        );
      },
    },
  },
});
