/**
 * Sample family sample shops. These ids are the whole sample marker:
 * load and remove refuse every other shop, and 10000/10001 are named here only
 * so a test and the remove check can prove they never change.
 */
export const FAMILY_SAMPLE_SHOP_IDS = ["20000", "20001", "20002", "20003", "20004", "20005"] as const;

/** Live company shops that the sample tools must never touch. */
export const PROTECTED_SHOP_IDS = ["10000", "10001"] as const;

export const FAMILY_SAMPLE_SUFFIX = " (Sample)";

export function isFamilySampleShopId(shopId: string): boolean {
  return (FAMILY_SAMPLE_SHOP_IDS as readonly string[]).includes(String(shopId ?? "").trim());
}

/** Company rows the person may see. Only the software owner sees the Family sample shops. */
export function visibleCompanyRows<T extends { shopId: string }>(rows: readonly T[], softwareOwner: boolean): T[] {
  return softwareOwner ? [...rows] : rows.filter((row) => !isFamilySampleShopId(row.shopId));
}

export function visibleCompanyShopIds(ids: readonly string[], softwareOwner: boolean): string[] {
  return softwareOwner ? [...ids] : ids.filter((id) => !isFamilySampleShopId(id));
}
