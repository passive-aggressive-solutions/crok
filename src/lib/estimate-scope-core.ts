/**
 * Who owns the estimate rows a caller works on.
 *
 * Estimates (the `projects` table and its children) are stored under the shop's data
 * owner id, which is the shop id (the owner's user id). Before this, every query used the
 * caller's own user id, so an employee signed in on their own account saw zero estimates.
 *
 * Rules:
 * - Owner / developer: the shop's estimates, full edit.
 * - Estimate access "view": the shop's estimates, read-only.
 * - Estimate access "edit" / "admin": the shop's estimates, can change them.
 * - Estimate access "none": only their own personal rows (the old behavior), so nothing
 *   from the shop leaks to them.
 * The shop id always comes from the caller's own employee row on the server; a caller can
 * never name another shop.
 */
export type EstimateLevel = "none" | "view" | "edit" | "admin";
export type EstimateMode = "view" | "edit";

export type EstimateCaller = {
  userId: string;
  shopId: string;
  level: EstimateLevel;
  isOwner: boolean;
  isDeveloper: boolean;
};

export type EstimateScope = {
  /** user_id the estimate rows live under. */
  dataUserId: string;
  /** The signed-in person, for change-log entries. */
  actorUserId: string;
  canEdit: boolean;
  shared: boolean;
};

export const ESTIMATE_READ_ONLY_MESSAGE = "You can view estimates but not change them. Ask the owner for edit access.";

export function resolveEstimateScope(caller: EstimateCaller, mode: EstimateMode): EstimateScope {
  const full = caller.isOwner || caller.isDeveloper;
  const level: EstimateLevel = full ? "admin" : caller.level;
  if (level === "none" || !caller.shopId) {
    return { dataUserId: caller.userId, actorUserId: caller.userId, canEdit: true, shared: false };
  }
  const canEdit = level === "edit" || level === "admin";
  if (mode === "edit" && !canEdit) throw new Error(ESTIMATE_READ_ONLY_MESSAGE);
  return { dataUserId: caller.shopId, actorUserId: caller.userId, canEdit, shared: caller.shopId !== caller.userId };
}
