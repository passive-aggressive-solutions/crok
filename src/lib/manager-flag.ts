/**
 * Who may approve without the Is manager flag.
 * Owner and Admin already could. The developer seat counts as admin, as it does today.
 * A role whose label is Owner or Admin counts the same way sign-off already treats that label.
 * Everyone else needs the flag, including a supervisor, a project manager, a named person,
 * and a chief estimator.
 */

export const MANAGER_REQUIRED = "Only a manager, or an owner or admin, can approve this.";
export const MANAGER_SIGNOFF = "Only a manager, or an owner or admin, can sign off this estimate.";

export type ManagerActor = {
  role?: string;
  roleLabel?: string;
  isOwner?: boolean;
  isDeveloper?: boolean;
  isManager?: boolean;
};

function norm(value: string | undefined): string {
  return String(value ?? "").trim().toLowerCase().replace(/[\s-]+/g, "_");
}

/** Owner, Admin, or the developer seat. The flag is not required. */
export function approvesWithoutManagerFlag(a: ManagerActor): boolean {
  if (a.isOwner || a.isDeveloper) return true;
  const role = norm(a.role);
  const label = norm(a.roleLabel);
  return role === "owner" || role === "admin" || label === "owner" || label === "admin";
}

/**
 * Call this only after the person already matches the approval rule
 * (their manager, the job's project manager, a listed role, a named person).
 * Owner and Admin pass without the flag. Anyone else must be marked Is manager.
 */
export function canApproveWithManagerFlag(a: ManagerActor): boolean {
  if (approvesWithoutManagerFlag(a)) return true;
  return a.isManager === true;
}
