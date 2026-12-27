import { demoLaneRankSql, demoOverCapSql, keepDemoClaim, missingFairness } from "./gpu-fairness.ts";
import { MODALIX_FALLBACK_SECONDS, MODALIX_MAX_TRIES } from "./receipt-rules.ts";

/**
 * Shop scope for the receipt and bid queues.
 * One claim returns one shop. A complete that names a different shop changes nothing.
 * An older worker that omits shopId is accepted: the row's own shop is used,
 * and a legacy blank shop_id is still claimed and completed.
 */

export type Query = <T = Record<string, unknown>>(text: string, params?: unknown[]) => Promise<T[]>;

export type ShopGate = "ok" | "missing" | "mismatch";

export function shopIdOk(shopId: string | null | undefined): boolean {
  const s = (shopId ?? "").trim();
  return s.length > 0 && s.length <= 120 && !s.includes("\0");
}

export async function shopGate(q: Query, id: number, shopId: string): Promise<ShopGate> {
  if (!Number.isInteger(id) || id <= 0 || !shopIdOk(shopId)) return "mismatch";
  const rows = await q<{ shop_id: string | null }>(`select shop_id from documents where id = $1`, [id]);
  if (!rows[0]) return "missing";
  return (rows[0].shop_id ?? "").trim() === shopId.trim() ? "ok" : "mismatch";
}

export type ShopResolve =
  | { ok: true; shopId: string }
  | { ok: false; reason: "missing" | "mismatch"; claimedShopId: string };

/**
 * Authorize a queue write.
 * No shopId from the caller uses the row's shop, including a legacy blank one.
 * A named shop that differs from a non-blank row shop is a mismatch.
 * A named shop against a blank row is accepted and does not invent a shop.
 */
export async function resolveDocumentShop(q: Query, id: number, sentShopId: string): Promise<ShopResolve> {
  if (!Number.isInteger(id) || id <= 0) return { ok: false, reason: "missing", claimedShopId: "" };
  const rows = await q<{ shop_id: string | null }>(`select shop_id from documents where id = $1`, [id]);
  if (!rows[0]) return { ok: false, reason: "missing", claimedShopId: "" };
  const rowShop = (rows[0].shop_id ?? "").trim();
  const sent = (sentShopId ?? "").trim();
  if (sent && rowShop && sent !== rowShop) return { ok: false, reason: "mismatch", claimedShopId: rowShop };
  return { ok: true, shopId: rowShop };
}

/** SQL predicate: the row's stored shop, including a legacy blank shop. */
export function matchRowShop(column: string, param: string): string {
  return `btrim(coalesce(${column}, '')) = ${param}`;
}

export type ClaimedDoc = {
  id: number;
  shop_id: string;
  user_id: string;
  filename: string;
  facts?: string;
  file_data: unknown;
  storage_key: string | null;
  score_card_id?: number | null;
  industry_id?: number | null;
  project_id?: number | null;
};

const RETURNING = `id, shop_id, user_id, filename, facts, file_data, storage_key, score_card_id, industry_id, project_id`;

/**
 * Next bid. Shop packets go before demo packets, then oldest id.
 * A demo company already at today's cap is left queued.
 * A blank shop_id is still claimed so an older worker can finish it.
 */
export function claimBidSql(): string {
  return `update documents
     set status = 'ocr', digest_device = 'gpu', updated_at = now()
   where id = (
     select d.id from documents d
      where d.kind = 'bid' and d.status = 'queued'
        and not ${demoOverCapSql("d", "bid")}
      order by ${demoLaneRankSql("d.shop_id")}, d.id
      for update skip locked
      limit 1
   )
   returning ${RETURNING}`;
}

function claimBidSqlPlain(): string {
  return `update documents
     set status = 'ocr', digest_device = 'gpu', updated_at = now()
   where id = (
     select id from documents
      where kind = 'bid' and status = 'queued'
      order by id
      for update skip locked
      limit 1
   )
   returning ${RETURNING}`;
}

async function claimFair(q: Query, fair: string, plain: string): Promise<ClaimedDoc | null> {
  try {
    const rows = await q<ClaimedDoc>(fair);
    return rows[0] ?? null;
  } catch (err) {
    if (!missingFairness(err)) throw err;
    const rows = await q<ClaimedDoc>(plain);
    return rows[0] ?? null;
  }
}

async function settleClaim(q: Query, row: ClaimedDoc | null, kind: "bid" | "receipt"): Promise<ClaimedDoc | null> {
  if (!row) return null;
  const kept = await keepDemoClaim(q, row.shop_id ?? "", kind);
  if (kept) return row;
  if (kind === "bid") {
    await q(`update documents set status = 'queued', digest_device = '', updated_at = now() where id = $1`, [row.id]);
  } else {
    await q(`update documents set status = 'queued', updated_at = now() where id = $1`, [row.id]);
  }
  return null;
}

export async function claimNextBid(q: Query): Promise<ClaimedDoc | null> {
  const row = await claimFair(q, claimBidSql(), claimBidSqlPlain());
  return settleClaim(q, row, "bid");
}

export function claimReceiptSql(live: boolean): string {
  const gate = live
    ? `and (modalix_state = 'passed'
            or modalix_tries >= ${MODALIX_MAX_TRIES}
            or lower(filename) like '%.pdf'
            or updated_at < now() - interval '${MODALIX_FALLBACK_SECONDS} seconds')`
    : "";
  return `update documents
     set status = 'ocr', updated_at = now()
   where id = (
     select d.id from documents d
      where coalesce(d.kind, 'expense') = 'expense'
        and d.status = 'queued'
        ${gate}
        and not ${demoOverCapSql("d", "receipt")}
      order by ${demoLaneRankSql("d.shop_id")}, d.id
      for update skip locked
      limit 1
   )
   returning ${RETURNING}`;
}

function claimReceiptSqlPlain(live: boolean): string {
  const gate = live
    ? `and (modalix_state = 'passed'
            or modalix_tries >= ${MODALIX_MAX_TRIES}
            or lower(filename) like '%.pdf'
            or updated_at < now() - interval '${MODALIX_FALLBACK_SECONDS} seconds')`
    : "";
  return `update documents
     set status = 'ocr', updated_at = now()
   where id = (
     select id from documents
      where coalesce(kind, 'expense') = 'expense'
        and status = 'queued'
        ${gate}
      order by id
      for update skip locked
      limit 1
   )
   returning ${RETURNING}`;
}

export async function claimNextReceipt(q: Query, live: boolean): Promise<ClaimedDoc | null> {
  const row = await claimFair(q, claimReceiptSql(live), claimReceiptSqlPlain(live));
  return settleClaim(q, row, "receipt");
}

export function claimModalixSql(): string {
  return `update documents
     set status = 'ocr', modalix_state = 'claimed', modalix_tries = modalix_tries + 1, updated_at = now()
   where id = (
     select id from documents
      where coalesce(kind, 'expense') = 'expense'
        and status = 'queued'
        and modalix_state not in ('passed', 'kept')
        and modalix_tries < ${MODALIX_MAX_TRIES}
        and lower(filename) not like '%.pdf'
      order by id
      for update skip locked
      limit 1
   )
   returning ${RETURNING}`;
}

export async function claimNextModalix(q: Query): Promise<ClaimedDoc | null> {
  const rows = await q<ClaimedDoc>(claimModalixSql());
  return rows[0] ?? null;
}
