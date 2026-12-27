/**
 * Who may lock or unlock assemblies.
 * Owner, developer, and chief estimator always can.
 * Estimate admin can, whatever the role name.
 * An estimator can when Estimate is edit.
 * The admin role name is not a grant: Estimate edit is not enough.
 */
export function canLockAssemblies(role: string, access: { estimate?: string | null } | null | undefined): boolean {
  if (role === "developer" || role === "owner" || role === "chief_estimator") return true;
  const est = access?.estimate ?? "none";
  if (est === "admin") return true;
  return role === "estimator" && est === "edit";
}
