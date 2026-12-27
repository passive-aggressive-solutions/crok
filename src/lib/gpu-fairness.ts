/**
 * Shared GPU fairness for shop work and demo companies.
 *
 * A live demo_company row is a demo. Shop chat and shop pictures go first.
 * The in-process limiter still has one running call. This module is the
 * server-side cap around that queue.
 *
 * Sister PR #413 (HIGH2) names 20 chats and 5 images for one demo company.
 * Those two constants live here so both changes share them. This file does
 * not require that PR to be merged.
 */
import type { Query } from "./document-shop.ts";

/** Waiting chat calls plus open image jobs one person may hold. */
export const PER_USER_QUEUED_AI = 2;

/**
 * Demo chat calls that may wait in this process. Shop calls keep the rest
 * of CROK_AI_QUEUE_MAX. A demo call already running is not waiting.
 */
export const DEMO_CHAT_QUEUE_MAX = 2;

/**
 * GPU starts every live demo company shares in one America/New_York day.
 * Chat, the helper, images, receipt OCR, bid scoring, and document indexing
 * all count. 60 is three demo companies at the 20-chat ceiling with nothing
 * left over, so a full demo day cannot fill the single GPU.
 */
export const DEMO_FLEET_DAILY_GPU = 60;

/** HIGH2 (#413): chats one demo company may start in a day. */
export const DEMO_COMPANY_DAILY_CHATS = 20;

/** HIGH2 (#413): images one demo company may start in a day. */
export const DEMO_COMPANY_DAILY_IMAGES = 5;

/** Receipt OCR reads one demo company may claim in a day. */
export const DEMO_COMPANY_DAILY_RECEIPT_OCR = 8;

/** Bid scores one demo company may claim in a day. */
export const DEMO_COMPANY_DAILY_BID_OCR = 4;

/** Document index calls (a file embed, or one drawing page) one demo company may start in a day. */
export const DEMO_COMPANY_DAILY_DOC_INDEX = 12;

/**
 * Demo pictures on the GPU at once. They are admitted only when no shop chat
 * and no shop picture is waiting or running. Pictures stay available for a
 * demo (the 5-a-day ceiling) instead of being turned off.
 */
export const DEMO_IMAGE_LANE_MAX = 1;

export const DEMO_GPU_CAP_MESSAGE = "Demo AI is at today's limit. A shop account is not affected.";
export const USER_QUEUE_MESSAGE = "You already have AI work waiting. Try again when it finishes.";
export const DEMO_IMAGE_HELD_MESSAGE = "Demo pictures wait until shop work is clear of the GPU.";

export type GpuKind = "chat" | "image" | "receipt" | "bid" | "index";
export type GpuLane = "prod" | "demo";

export class GpuFairnessError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GpuFairnessError";
  }
}

export function demoShopCap(kind: GpuKind): number {
  switch (kind) {
    case "chat":
      return DEMO_COMPANY_DAILY_CHATS;
    case "image":
      return DEMO_COMPANY_DAILY_IMAGES;
    case "receipt":
      return DEMO_COMPANY_DAILY_RECEIPT_OCR;
    case "bid":
      return DEMO_COMPANY_DAILY_BID_OCR;
    case "index":
      return DEMO_COMPANY_DAILY_DOC_INDEX;
  }
}

/** 0 for a shop, 1 for a live demo company. Shop work sorts first. */
export function demoLaneRankSql(shopExpr: string): string {
  return `case when exists (
    select 1 from demo_company c
    where c.shop_id = ${shopExpr} and c.expires_at > now()
  ) then 1 else 0 end`;
}

/** True when this demo company is already at today's fleet or kind cap. */
export function demoOverCapSql(alias: string, kind: "receipt" | "bid"): string {
  const day = `(now() at time zone 'America/New_York')::date`;
  const cap = demoShopCap(kind);
  return `(
    exists (
      select 1 from demo_company c
      where c.shop_id = ${alias}.shop_id and c.expires_at > now()
    )
    and (
      coalesce((select fleet_count from gpu_demo_day where day = ${day}), 0) >= ${DEMO_FLEET_DAILY_GPU}
      or coalesce((
        select n from gpu_demo_shop_day
        where shop_id = ${alias}.shop_id and day = ${day} and kind = '${kind}'
      ), 0) >= ${cap}
    )
  )`;
}

export function missingFairness(err: unknown): boolean {
  const code = (err as { code?: string }).code;
  if (code === "42P01" || code === "42883" || code === "42703") return true;
  const message = err instanceof Error ? err.message : String(err);
  return /does not exist|undefined_function|undefined_table|undefined_column/i.test(message);
}

export type GpuPrepare = {
  lane: GpuLane;
  queueId: number;
  onStart?: () => Promise<void>;
  release: () => Promise<void>;
  refund: () => Promise<void>;
};

const OPEN_PREPARE: GpuPrepare = {
  lane: "prod",
  queueId: 0,
  release: async () => {},
  refund: async () => {},
};

export async function demoChatLane(q: Query, shopId: string): Promise<GpuLane> {
  try {
    const rows = await q<{ ok: boolean }>(
      `select exists(
         select 1 from demo_company where shop_id = $1 and expires_at > now()
       ) as ok`,
      [shopId],
    );
    return rows[0]?.ok ? "demo" : "prod";
  } catch (err) {
    if (missingFairness(err)) return "prod";
    throw err;
  }
}

async function takeDemoGpu(q: Query, shopId: string, kind: GpuKind): Promise<"prod" | "ok" | "fleet" | "shop"> {
  const rows = await q<{ result: string }>(
    `select gpu_demo_take($1, $2, $3, $4) as result`,
    [shopId, kind, DEMO_FLEET_DAILY_GPU, demoShopCap(kind)],
  );
  const result = rows[0]?.result;
  if (result === "prod" || result === "ok" || result === "fleet" || result === "shop") return result;
  throw new GpuFairnessError(DEMO_GPU_CAP_MESSAGE);
}

async function admitQueue(
  q: Query,
  userId: string,
  shopId: string,
  kind: "chat" | "image",
  lane: GpuLane,
): Promise<number | "user" | "held"> {
  const rows = await q<{ result: string }>(
    `select gpu_queue_admit($1, $2, $3, $4, $5, $6) as result`,
    [userId, shopId, kind, lane, PER_USER_QUEUED_AI, DEMO_IMAGE_LANE_MAX],
  );
  const result = rows[0]?.result ?? "";
  if (result === "user" || result === "held") return result;
  const id = Number(result);
  if (!Number.isInteger(id) || id <= 0) throw new GpuFairnessError(USER_QUEUE_MESSAGE);
  return id;
}

function prepareFrom(
  q: Query,
  shopId: string,
  kind: "chat" | "image",
  lane: GpuLane,
  queueId: number,
  took: boolean,
): GpuPrepare {
  return {
    lane,
    queueId,
    onStart: async () => {
      if (queueId <= 0) return;
      try {
        await q(`select gpu_queue_running($1)`, [queueId]);
      } catch (err) {
        if (!missingFairness(err)) throw err;
      }
    },
    release: async () => {
      if (queueId <= 0) return;
      await q(`select gpu_queue_release($1)`, [queueId]);
    },
    refund: async () => {
      if (queueId > 0) await q(`select gpu_queue_release($1)`, [queueId]);
      if (took) await q(`select gpu_demo_refund($1, $2)`, [shopId, kind]);
    },
  };
}

async function prepareKind(q: Query, shopId: string, userId: string, kind: "chat" | "image"): Promise<GpuPrepare> {
  const lane = await demoChatLane(q, shopId);
  let queueId = 0;
  try {
    const admitted = await admitQueue(q, userId, shopId, kind, lane);
    if (admitted === "user") throw new GpuFairnessError(USER_QUEUE_MESSAGE);
    if (admitted === "held") throw new GpuFairnessError(DEMO_IMAGE_HELD_MESSAGE);
    queueId = admitted;
    const taken = await takeDemoGpu(q, shopId, kind);
    if (taken === "fleet" || taken === "shop") {
      await q(`select gpu_queue_release($1)`, [queueId]);
      throw new GpuFairnessError(DEMO_GPU_CAP_MESSAGE);
    }
    return prepareFrom(q, shopId, kind, lane, queueId, taken === "ok");
  } catch (err) {
    if (err instanceof GpuFairnessError) throw err;
    if (missingFairness(err)) return OPEN_PREPARE;
    throw err;
  }
}

/** Take a chat or helper slot. A missing fairness migration lets the call through. */
export function prepareChatGpu(q: Query, shopId: string, userId: string): Promise<GpuPrepare> {
  return prepareKind(q, shopId, userId, "chat");
}

/** Take an image slot, or refuse a demo picture while shop work holds the GPU. */
export function prepareImageGpu(q: Query, shopId: string, userId: string): Promise<GpuPrepare> {
  return prepareKind(q, shopId, userId, "image");
}

/**
 * Count one demo index, receipt, or bid start. Shop companies are not counted.
 * A database that has not applied 0183 does not block the call.
 */
export async function reserveDemoGpu(q: Query, shopId: string, kind: "index" | "receipt" | "bid"): Promise<void> {
  try {
    const taken = await takeDemoGpu(q, shopId, kind);
    if (taken === "fleet" || taken === "shop") throw new GpuFairnessError(DEMO_GPU_CAP_MESSAGE);
  } catch (err) {
    if (err instanceof GpuFairnessError) throw err;
    if (missingFairness(err)) return;
    throw err;
  }
}

/**
 * After a receipt or bid row is claimed: keep it when the demo cap allows.
 * False means the caller should put the row back to queued.
 */
export async function keepDemoClaim(q: Query, shopId: string, kind: "receipt" | "bid"): Promise<boolean> {
  try {
    const taken = await takeDemoGpu(q, shopId, kind);
    return taken === "prod" || taken === "ok";
  } catch (err) {
    if (err instanceof GpuFairnessError) return false;
    if (missingFairness(err)) return true;
    throw err;
  }
}

export async function releaseImageJob(q: Query, jobId: string): Promise<void> {
  try {
    await q(`select gpu_queue_release_job($1::uuid)`, [jobId]);
  } catch (err) {
    if (missingFairness(err)) return;
    throw err;
  }
}

/** Jobs ahead of this receipt once shop work is served before demo work. */
export function receiptQueueAheadSql(): string {
  const ahead = demoLaneRankSql("q.shop_id");
  const mine = demoLaneRankSql("d.shop_id");
  return `select count(*)::int from documents q
    where q.status = 'queued' and coalesce(q.kind, 'expense') = 'expense'
      and (
        ${ahead} < ${mine}
        or (${ahead} = ${mine} and q.id < d.id)
      )`;
}
