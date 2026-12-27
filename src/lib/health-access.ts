/**
 * Who may see the rack and build details on GET /api/health.
 * The device token is unchanged. A signed-in person needs the same
 * Diagnostics access as the install owner or that shop's Owner/Admin.
 * Everyone else gets the signed-out refusal.
 */
import { deniedResponse } from "./route-guards.ts";

export type HealthCaller =
  | { via: "device" }
  | { via: "signed-out" }
  | { via: "session"; installOps: boolean };

export function healthDetailAllowed(caller: HealthCaller): boolean {
  if (caller.via === "device") return true;
  return caller.via === "session" && caller.installOps === true;
}

export const HEALTH_INGEST_PATHS = [
  "/api/gpu",
  "/api/ingest",
  "/api/ups",
  "/api/edgekit-queue",
  "/api/gpu-queue",
] as const;

export type HealthDetail = {
  ok: true;
  app: "crok";
  version: { sha: string; buildTime: string };
  door: "lan";
  crokLan: string;
  ingest: readonly string[];
  tokenSet: boolean;
  modalixReceipts: string;
};

export function healthDetailBody(input: {
  sha: string;
  buildTime: string;
  crokLan: string;
  tokenSet: boolean;
  modalixReceipts: string;
}): HealthDetail {
  return {
    ok: true,
    app: "crok",
    version: { sha: input.sha, buildTime: input.buildTime },
    door: "lan",
    crokLan: input.crokLan,
    ingest: HEALTH_INGEST_PATHS,
    tokenSet: input.tokenSet,
    modalixReceipts: input.modalixReceipts,
  };
}

/** Detail for a device or an install admin. The same 401 a signed-out caller gets otherwise. */
export function healthResponse(caller: HealthCaller, detail: HealthDetail): Response {
  if (!healthDetailAllowed(caller)) return deniedResponse(401);
  return Response.json(detail, { headers: { "cache-control": "no-store" } });
}
