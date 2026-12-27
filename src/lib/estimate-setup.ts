import { shopAccessFor, shopIdFor } from "@/lib/access";
import { canEditEstimateSetup, ESTIMATE_SETUP_READ_ONLY } from "@/lib/estimate-setup-core";

/** Shop id estimates already use. Callers never send a shop id. */
export async function estimateSetupShop(userId: string): Promise<string> {
  return shopIdFor(userId);
}

/** Owner, admin, developer, or estimate admin. Returns the shop id. */
export async function assertCanEditEstimateSetup(userId: string): Promise<string> {
  const [shopId, me] = await Promise.all([shopIdFor(userId), shopAccessFor(userId)]);
  if (!canEditEstimateSetup(me)) throw new Error(ESTIMATE_SETUP_READ_ONLY);
  return shopId;
}
