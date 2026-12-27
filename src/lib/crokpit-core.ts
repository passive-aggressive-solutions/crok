import { isOwnerEmail } from "./shop.ts";

/** Message shown when someone opens CROKPIT without being allowed in. The tile stays hidden for them. */
export const CROKPIT_LOCKED_MESSAGE = "CROKPIT is for the owner only.";

/**
 * Only the shop owner email(s) (shop_owner table, else the fallback owner) may enter CROKPIT for now. Roles in the
 * database (owner, developer, admin, it_admin) do not open it: this is checked by
 * signed-in email so nobody can promote themselves through a role row.
 */
export function canEnterCrokpit(email: string | null | undefined): boolean {
  return isOwnerEmail(String(email ?? ""));
}

export class CrokpitLockedError extends Error {
  constructor() {
    super(CROKPIT_LOCKED_MESSAGE);
    this.name = "CrokpitLockedError";
  }
}

export function assertCrokpitEmail(email: string | null | undefined): void {
  if (!canEnterCrokpit(email)) throw new CrokpitLockedError();
}
