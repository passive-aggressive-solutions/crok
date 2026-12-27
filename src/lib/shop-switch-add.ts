/**
 * Add a company shop. Permission and field checks run before the grant is spent.
 * The insert runs inside commitMajorStep so a failed insert returns the grant
 * when the caller uses one transaction.
 */
import { commitMajorStep } from "./auth/mfa-methods-core.ts";
import {
  ADD_SHOP_DENIED,
  cleanShopId,
  cleanShopName,
  insertCompanyShop,
  mayAddShop,
  type CompanyShopRow,
  type Q,
  type ShopSwitchActor,
} from "./shop-switch-core.ts";

export async function addCompanyShopFor(
  q: Q,
  actor: ShopSwitchActor,
  input: { name: string; shopId: string },
  env: Record<string, string | undefined>,
  grantId: string,
): Promise<CompanyShopRow> {
  if (!mayAddShop(actor)) throw new Error(ADD_SHOP_DENIED);
  const name = cleanShopName(input.name);
  const shopId = cleanShopId(input.shopId);
  const done = await commitMajorStep(q, actor.userId, "company.add-shop", grantId, env, shopId, () =>
    insertCompanyShop(q, name, shopId),
  );
  return done.value;
}
