/**
 * The estimate's client is a CRM account in that estimate's shop.
 * Free-text names stay on the row until someone picks a link. Nothing here writes.
 */
import { clientKey } from "./crm-core.ts";

export type CrmClientOption = { id: string; name: string };

export type ClientLinkOffer =
  | { kind: "none" }
  | { kind: "one"; account: CrmClientOption }
  | { kind: "many" };

/** Exact name match only. One match is an offer. Several matches are not a guess. */
export function clientLinkOffer(stored: string, accounts: readonly CrmClientOption[]): ClientLinkOffer {
  const key = clientKey(stored);
  if (!key) return { kind: "none" };
  const hits = accounts.filter((row) => clientKey(row.name) === key && row.id);
  if (hits.length === 1) return { kind: "one", account: hits[0] };
  if (hits.length > 1) return { kind: "many" };
  return { kind: "none" };
}

/** Name to show. A resolved CRM account wins. The stored text is the fallback. */
export function shownClientName(stored: string, linkedName: string | null | undefined): string {
  const live = (linkedName ?? "").trim();
  if (live) return live;
  return (stored ?? "").trim();
}

/** True only when the account row is in the estimate's shop. */
export function sameShopClient(accountShopId: string, estimateShopId: string): boolean {
  const shop = estimateShopId.trim();
  return shop !== "" && accountShopId.trim() === shop;
}
