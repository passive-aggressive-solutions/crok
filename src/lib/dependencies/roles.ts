/**
 * Maintenance and outage notices follow shop_roles.rank.
 * Admin is 100. A saved rank at or above that, or the default for Owner and Admin, may switch a module.
 * IT Admin stays unranked in the defaults and is allowed by name.
 */
import { DEFAULT_ROLE_RANK, canonicalRoleKey, defaultRankFor, roleMeetsSlot } from "../contract-review-core.ts";

export type RoleSeat = {
  slug: string;
  label: string;
  /** shop_roles.rank when the row exists. Null when the column is blank. */
  rank: number | null;
  /** True when a shop_roles row was read for this slug. */
  stored: boolean;
  isOwner?: boolean;
};

export function isItAdminSeat(seat: { slug: string; label?: string }): boolean {
  return canonicalRoleKey(seat.slug) === "it_admin" || canonicalRoleKey(seat.label ?? "") === "it_admin";
}

/** A saved number wins. A blank rank uses the built-in default. */
export function maintenanceRank(seat: RoleSeat): number | null {
  if (seat.stored && seat.rank != null && Number.isFinite(seat.rank)) return seat.rank;
  return defaultRankFor(seat.slug, seat.label);
}

export function canSetModuleOffline(seat: RoleSeat): boolean {
  if (seat.isOwner) return true;
  if (isItAdminSeat(seat)) return true;
  return roleMeetsSlot({
    roleKey: canonicalRoleKey(seat.slug),
    rank: maintenanceRank(seat),
    listed: [],
    floor: DEFAULT_ROLE_RANK.admin,
  });
}

export function hearsDependencyNotice(seat: Omit<RoleSeat, "isOwner">): boolean {
  return canSetModuleOffline({ ...seat, isOwner: false });
}
