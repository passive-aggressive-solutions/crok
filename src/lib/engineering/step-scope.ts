/**
 * Shop-wide vault step-up scopes.
 * The grant is bound to the shop id. Settings, holds, purge, and empty trash
 * all check this same string. A literal "shop" or "hold" does not match.
 */
export function vaultShopScope(shopId: string): string {
  return String(shopId ?? "").trim();
}
