/**
 * Fixed Local AI ceilings for a shop listed in demo_company.
 *
 * The demo signer is seeded as owner (industrial-controls people.prospect),
 * and an owner may manage Local AI. Without this gate they can raise caps
 * to 100000 chats per person and 1000000 per shop, and the same range for
 * images. These ceilings apply instead. A save of caps or of the chat model
 * is refused with an error. It is not ignored.
 *
 * Per person and per shop use the same number, so extra demo accounts do
 * not multiply the day's allowance. A stored cap that is already lower stays
 * lower. A stored cap that is higher, including the table default, counts as
 * this ceiling when the desk reads caps and when a chat or an image is
 * reserved. The reserve functions in migrations/0182_demo_ai_caps.sql use
 * the same numbers.
 *
 *   chats:  20 per person per day, and 20 per shop per day
 *   images:  5 per person per day, and  5 per shop per day
 */

export const DEMO_USER_DAILY_CHATS = 20;
export const DEMO_SHOP_DAILY_CHATS = 20;
export const DEMO_USER_DAILY_IMAGES = 5;
export const DEMO_SHOP_DAILY_IMAGES = 5;

export const DEMO_AI_CAPS_LOCKED = "A demo company cannot change Local AI limits.";
export const DEMO_AI_MODEL_LOCKED = "A demo company cannot change the Local AI model.";

type Rows = <T = Record<string, unknown>>(text: string, params?: unknown[]) => Promise<T[]>;

export type DemoChatCapInput = {
  userDailyRequests: number;
  shopDailyRequests: number;
  userDailyTokens: number | null;
  shopDailyTokens: number | null;
};

export type DemoImageCapInput = {
  userDailyImages: number;
  shopDailyImages: number;
};

/** True when this shop is a row in demo_company. A database without that table is not a demo. */
export async function shopIsDemo(q: Rows, shopId: string): Promise<boolean> {
  try {
    const rows = await q<{ ok: number }>(`select 1 as ok from demo_company where shop_id = $1 limit 1`, [shopId]);
    return rows.length > 0;
  } catch (err) {
    if (demoTableUnreadable(err)) return false;
    throw err;
  }
}

function demoTableUnreadable(err: unknown): boolean {
  const code = err && typeof err === "object" && "code" in err ? String((err as { code?: unknown }).code ?? "") : "";
  if (code === "42P01" || code === "42501") return true;
  const message = err instanceof Error ? err.message : String(err);
  return /demo_company/i.test(message) && /does not exist|permission denied|insufficient/i.test(message);
}

/** Caps the desk and the reserve path actually enforce for this shop. */
export function effectiveDemoChatCaps<T extends DemoChatCapInput>(stored: T, demo: boolean): T {
  if (!demo) return stored;
  return {
    ...stored,
    userDailyRequests: Math.min(stored.userDailyRequests, DEMO_USER_DAILY_CHATS),
    shopDailyRequests: Math.min(stored.shopDailyRequests, DEMO_SHOP_DAILY_CHATS),
  };
}

/** Image caps the desk and the reserve path actually enforce for this shop. */
export function effectiveDemoImageCaps<T extends DemoImageCapInput>(stored: T, demo: boolean): T {
  if (!demo) return stored;
  return {
    ...stored,
    userDailyImages: Math.min(stored.userDailyImages, DEMO_USER_DAILY_IMAGES),
    shopDailyImages: Math.min(stored.shopDailyImages, DEMO_SHOP_DAILY_IMAGES),
  };
}
