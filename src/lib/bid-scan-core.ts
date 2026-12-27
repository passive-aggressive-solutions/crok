/**
 * Who may read the text of a scanned bid, and the shop-scoped read.
 * Digest debug and Modalix stay on canSeeDigestDebug (owner, developer, IT).
 * Estimators and chief estimators see scanned bid text only.
 */

export type BidScanAccess = { role: string; isOwner: boolean; isDeveloper: boolean };

export type BidScanActor = BidScanAccess & { shopId: string };

export type BidScanQuery = <T>(text: string, params?: unknown[]) => Promise<T[]>;

export type BidScanRead = { pages: string[]; note: string; tryFile: boolean };

export const BID_SCAN_DENIED = "Scanned bid text is limited to estimators and IT";

const OTHER_SHOP = "That scan is not on this account.";

export function canSeeDigestDebug(access: BidScanAccess) {
  return access.isOwner || access.isDeveloper || access.role === "it" || access.role === "it_admin";
}

export function canSeeBidScanText(access: BidScanAccess) {
  return canSeeDigestDebug(access) || access.role === "estimator" || access.role === "chief_estimator";
}

/** Digest debug stays owner, developer, and IT. */
export function assertDigestDebug(access: BidScanAccess) {
  if (!canSeeDigestDebug(access)) throw new Error("Digest debug is IT only");
}

/** Modalix shadow reads stay owner, developer, and IT. */
export function assertModalixReads(access: BidScanAccess) {
  if (!canSeeDigestDebug(access)) throw new Error("Modalix reads are IT only");
}

function parseStoredPages(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw || "[]") as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.map((page) => String(page)).filter((page) => page.trim().length > 0);
  } catch {
    return [];
  }
}

/**
 * Stored page text for one bid in the caller's shop.
 * A viewer throws. Another shop's bid returns no pages.
 * Empty stored text sets tryFile so the caller can read the PDF once.
 */
export async function readBidScanFor(q: BidScanQuery, actor: BidScanActor, id: number): Promise<BidScanRead> {
  if (!canSeeBidScanText(actor)) throw new Error(BID_SCAN_DENIED);
  const shopId = actor.shopId.trim();
  if (!shopId) return { pages: [], note: OTHER_SHOP, tryFile: false };
  const rows = await q<{ page_text: string }>(
    `select coalesce(page_text, '') as page_text
     from documents where id = $1 and shop_id = $2 and kind = 'bid'`,
    [id, shopId],
  );
  const row = rows[0];
  if (!row) return { pages: [], note: OTHER_SHOP, tryFile: false };
  const stored = parseStoredPages(row.page_text);
  if (stored.length) return { pages: stored, note: "", tryFile: false };
  return { pages: [], note: "", tryFile: true };
}
