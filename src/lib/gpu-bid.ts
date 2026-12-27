/**
 * Bid claim and score write. The worker's model call stays outside this file.
 * One lease is held from claim until the score or the failure is stored.
 */
import { claimNextBid } from "./document-shop.ts";
import { labGpuPauseFor } from "./lab-gpu-core.ts";
import { gpuImageWaitSeconds } from "./ai-speed.ts";
import {
  GPU_BID_HOLDER,
  reclaimStaleGpuWork,
  releaseGpuLease,
  retargetGpuLease,
  tryAcquireGpuLease,
  type Query,
} from "./gpu-lease.ts";

export type BidScoreBody = {
  scores?: { lineId?: number; name?: string; score?: number; notes?: string }[];
  summary?: string;
  matched?: string[];
  gaps?: string[];
  pages?: string[];
  error?: string;
  claim?: string;
};

export type BidDoc = {
  id: number;
  user_id: string;
  facts: string;
  score_card_id: number | null;
  project_id: number | null;
  filename: string;
};

export type BidClaim =
  | { empty: true; busyWith: string }
  | {
      empty: false;
      id: number;
      shopId: string;
      userId: string;
      filename: string;
      facts: string;
      fileData: unknown;
      storageKey: string | null;
      scoreCardId: number | null;
      industryId: number | null;
      projectId: number | null;
      claim: string;
    };

function parseFacts(raw: string): Record<string, unknown> {
  try {
    const v = JSON.parse(raw || "{}") as unknown;
    return v && typeof v === "object" ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export function claimToken(): string {
  return crypto.randomUUID().replace(/-/g, "");
}

/** Stamp a claim token onto the packet. A later complete without it is ignored. */
export async function stampGpuClaim(q: Query, id: number, factsRaw: string): Promise<string> {
  const facts = parseFacts(factsRaw);
  const claim = claimToken();
  facts.gpuClaim = claim;
  await q(`update documents set facts = $1 where id = $2`, [JSON.stringify(facts), id]);
  return claim;
}

/** "ok" when the packet has no token yet, or the caller presented the current one. */
export async function gpuClaimDecision(q: Query, id: number, claim: string | undefined): Promise<"ok" | "ignore"> {
  const rows = await q<{ facts: string }>(`select facts from documents where id = $1`, [id]);
  if (!rows[0]) return "ignore";
  const expected = String(parseFacts(rows[0].facts).gpuClaim || "");
  if (!expected) return "ok";
  return claim && claim === expected ? "ok" : "ignore";
}

function clipPages(rows: unknown): string[] {
  if (!Array.isArray(rows)) return [];
  const out: string[] = [];
  let total = 0;
  for (const row of rows) {
    if (out.length >= 250) break;
    const text = String(row).replace(/\u0000/g, "").trim().slice(0, 20000);
    if (!text) continue;
    if (total + text.length > 1_500_000) {
      out.push("[truncated]");
      break;
    }
    out.push(text);
    total += text.length;
  }
  return out;
}

/**
 * Claim the oldest queued bid and hold the GPU lease. Empty when the card
 * lease is already held, or when nothing is queued (the lease is released).
 */
export async function claimBidDocument(q: Query): Promise<BidClaim> {
  const paused = await labGpuPauseFor(q, "ocr");
  if (paused) return { empty: true, busyWith: paused };
  await reclaimStaleGpuWork(q);
  const lease = await tryAcquireGpuLease(q, {
    holder: GPU_BID_HOLDER,
    purpose: "bid scoring",
    jobRef: "bid:pending",
  });
  if (!lease.ok) return { empty: true, busyWith: lease.busyWith };
  try {
    const row = await claimNextBid(q);
    if (!row) {
      await releaseGpuLease(q, GPU_BID_HOLDER);
      return { empty: true, busyWith: "" };
    }
    const factsRaw = String(row.facts || "");
    const claim = await stampGpuClaim(q, Number(row.id), factsRaw);
    const name = String(parseFacts(factsRaw).bidName || row.filename || "").trim();
    await retargetGpuLease(q, GPU_BID_HOLDER, {
      purpose: name ? `bid scoring: ${name}` : "bid scoring",
      jobRef: `bid:${row.id}`,
    });
    return {
      empty: false,
      id: Number(row.id),
      shopId: row.shop_id,
      userId: row.user_id,
      filename: row.filename,
      facts: factsRaw,
      fileData: row.file_data,
      storageKey: row.storage_key,
      scoreCardId: row.score_card_id ?? null,
      industryId: row.industry_id ?? null,
      projectId: row.project_id ?? null,
      claim,
    };
  } catch (err) {
    await releaseGpuLease(q, GPU_BID_HOLDER);
    throw err;
  }
}

export type BidApply = { release: boolean; scored: boolean; bidName: string };

/**
 * Store a model score, or mark the packet failed. A stale claim token does
 * not write and does not drop the lease the current holder still has.
 */
export async function applyGpuBidResult(q: Query, doc: BidDoc, body: BidScoreBody): Promise<BidApply> {
  const expected = String(parseFacts(doc.facts).gpuClaim || "");
  if (expected && body.claim !== expected) return { release: false, scored: false, bidName: "" };
  const prior = parseFacts(doc.facts);
  const bidName = String(prior.bidName || doc.filename || "");
  if (body.error) {
    const msg = String(body.error).slice(0, 500);
    if (gpuImageWaitSeconds(msg) != null) {
      await q(
        `update documents
            set status = 'queued', ocr_text = $1, digest_device = 'gpu', updated_at = now()
          where id = $2`,
        [msg, doc.id],
      );
      return { release: true, scored: false, bidName };
    }
    await q(
      `update documents
          set status = 'rejected', ocr_text = $1, digest_device = 'gpu', updated_at = now()
        where id = $2`,
      [msg, doc.id],
    );
    return { release: true, scored: false, bidName };
  }
  const summary = String(body.summary || prior.summary || "").slice(0, 500);
  const clipList = (rows: unknown) =>
    (Array.isArray(rows) ? rows : [])
      .map((row) => String(row).replace(/\s+/g, " ").trim())
      .filter(Boolean)
      .slice(0, 12)
      .map((row) => row.slice(0, 240));
  const matched = clipList(body.matched);
  const gaps = clipList(body.gaps);
  const pages = clipPages(body.pages);
  const incoming = Array.isArray(body.scores) ? body.scores : [];
  const facts: Record<string, unknown> = {
    ...prior,
    summary,
    matched,
    gaps,
    docKind: "bid-packet",
    overall: 0,
  };
  await q(
    `update documents
       set status = 'extracted', facts = $1, ocr_text = $2, page_text = $3, digest_device = 'gpu', updated_at = now()
     where id = $4`,
    [JSON.stringify(facts), summary, JSON.stringify(pages), doc.id],
  );
  if (!doc.score_card_id) return { release: true, scored: true, bidName };
  const lines = await q<{ id: number; name: string; weight: number }>(
    `select id, name, weight from score_card_lines where card_id = $1 order by sort_order, id`,
    [doc.score_card_id],
  );
  let review = await q<{ id: number }>(
    `select id from bid_reviews where document_id = $1 and user_id = $2 order by id desc limit 1`,
    [doc.id, doc.user_id],
  );
  if (!review[0]) {
    review = await q<{ id: number }>(
      `insert into bid_reviews (user_id, project_id, card_id, document_id, overall, status, title, client)
       values ($1, $2, $3, $4, 0, 'draft', $5, $6) returning id`,
      [doc.user_id, doc.project_id, doc.score_card_id, doc.id, bidName || doc.filename, String(prior.client || "")],
    );
    for (const line of lines) {
      await q(
        `insert into bid_review_scores (user_id, review_id, line_id, score) values ($1, $2, $3, 0)`,
        [doc.user_id, review[0]?.id, line.id],
      );
    }
  }
  const reviewId = review[0]?.id;
  if (!reviewId) return { release: true, scored: true, bidName };
  for (const line of lines) {
    const hit =
      incoming.find((s) => Number(s.lineId) === Number(line.id)) ||
      incoming.find((s) => (s.name || "").trim().toLowerCase() === line.name.trim().toLowerCase());
    const score = Math.min(10, Math.max(0, Number(hit?.score) || 0));
    const notes = String(hit?.notes || "").slice(0, 240);
    await q(
      `update bid_review_scores set score = $1, notes = $2
        where review_id = $3 and line_id = $4 and user_id = $5`,
      [score, notes, reviewId, line.id, doc.user_id],
    );
  }
  const weights = await q<{ weight: number; score: number }>(
    `select l.weight, s.score
       from bid_review_scores s
       join score_card_lines l on l.id = s.line_id
      where s.review_id = $1`,
    [reviewId],
  );
  const wsum = weights.reduce((sum, row) => sum + Number(row.weight), 0) || 1;
  const overall = weights.reduce((sum, row) => sum + Number(row.score) * Number(row.weight), 0) / wsum;
  facts.overall = Math.round(overall * 10) / 10;
  await q(`update documents set facts = $1 where id = $2`, [JSON.stringify(facts), doc.id]);
  await q(
    `update bid_reviews set overall = $1, notes = $2, status = 'scored' where id = $3`,
    [facts.overall, summary, reviewId],
  );
  return { release: true, scored: true, bidName };
}
