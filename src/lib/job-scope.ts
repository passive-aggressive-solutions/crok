import { createMiddleware } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { resolveEstimateScope, type EstimateCaller, type EstimateMode } from "@/lib/estimate-scope-core";
import { asLevel, jobsLevel } from "@/lib/job-scope-core";

/** Jobs data scope: core Jobs permission, with the Estimate check while Estimates is visible. */
async function callerFor(userId: string): Promise<EstimateCaller> {
  const [{ shopAccessFor, shopIdFor }, { getSql }, { readModuleOverrides }, { MODULE_REGISTRY, effectiveStatus }] = await Promise.all([
    import("@/lib/access"),
    import("@/lib/db"),
    import("@/lib/module-status"),
    import("@/lib/modules"),
  ]);
  const [me, shopId, sql] = await Promise.all([shopAccessFor(userId), shopIdFor(userId), getSql()]);
  const est = MODULE_REGISTRY.find((m) => m.id === "estimate");
  const estimatesHidden = est ? effectiveStatus(est, await readModuleOverrides(sql)) === "hidden" : true;
  let jobPermission = null;
  if (estimatesHidden && me.employeeId) {
    try {
      const r = await sql.query<{ level: string }>(`select level from job_permission where employee_id = $1`, [me.employeeId]);
      jobPermission = r[0] ? asLevel(r[0].level) : null;
    } catch {
      jobPermission = null; // 0067 not applied yet
    }
  }
  const level = jobsLevel({
    estimateLevel: asLevel(me.access?.estimate),
    jobTabLevel: asLevel(me.access?.job),
    jobPermission,
    estimatesHidden,
  });
  return { userId, shopId, level, isOwner: me.isOwner, isDeveloper: me.isDeveloper };
}

async function scopeFor(userId: string, mode: EstimateMode) {
  return resolveEstimateScope(await callerFor(userId), mode);
}

/**
 * Same rule a job page uses to read an estimate, for callers that only need to
 * know which rows the person may see. sees is false when the role has no
 * estimate access and so reads only its own personal rows.
 */
export async function estimateReadScope(userId: string): Promise<{ dataUserId: string; sees: boolean }> {
  const caller = await callerFor(userId);
  const scope = resolveEstimateScope(caller, "view");
  return { dataUserId: scope.dataUserId, sees: caller.isOwner || caller.isDeveloper || caller.level !== "none" };
}

function scoped(mode: EstimateMode) {
  return createMiddleware({ type: "function" })
    .middleware([authMiddleware])
    .server(async ({ next, context }) => {
      const scope = await scopeFor(context.userId, mode);
      // Same context shape as the estimate scope, so job handlers are unchanged.
      return next({
        context: { userId: scope.dataUserId, actorUserId: scope.actorUserId, estimateCanEdit: scope.canEdit },
      });
    });
}

/** Read the shop's jobs the caller may see. */
export const jobViewMiddleware = scoped("view");
/** Change the shop's jobs; rejects view-only callers. */
export const jobEditMiddleware = scoped("edit");
