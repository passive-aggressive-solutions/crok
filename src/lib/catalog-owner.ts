import { shopIdFor } from "@/lib/access";

/** Shop catalog lives on the owner shop_id, not each employee’s auth id. */
export async function catalogOwner(userId: string): Promise<string> {
  return shopIdFor(userId);
}
