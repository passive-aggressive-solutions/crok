import { createMiddleware } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { resolveEstimateScope, type EstimateLevel, type EstimateMode } from "@/lib/estimate-scope-core";

async function scopeFor(userId: string, mode: EstimateMode) {
  const { shopAccessFor, shopIdFor } = await import("@/lib/access");
  const [me, shopId] = await Promise.all([shopAccessFor(userId), shopIdFor(userId)]);
  const raw = String(me.access?.estimate ?? "none");
  const level = (["none", "view", "edit", "admin"].includes(raw) ? raw : "none") as EstimateLevel;
  return resolveEstimateScope(
    { userId, shopId, level, isOwner: me.isOwner, isDeveloper: me.isDeveloper },
    mode,
  );
}

function scoped(mode: EstimateMode) {
  return createMiddleware({ type: "function" })
    .middleware([authMiddleware])
    .server(async ({ next, context }) => {
      const scope = await scopeFor(context.userId, mode);
      // Estimate queries keep using context.userId; it now names the rows' data owner
      // (the shop). actorUserId is the signed-in person for the change log.
      return next({
        context: { userId: scope.dataUserId, actorUserId: scope.actorUserId, estimateCanEdit: scope.canEdit },
      });
    });
}

/** Read the shop's estimates the caller is allowed to see. */
export const estimateViewMiddleware = scoped("view");
/** Change the shop's estimates; rejects view-only callers. */
export const estimateEditMiddleware = scoped("edit");
