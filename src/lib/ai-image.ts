import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { shopAccessFor, shopIdFor } from "@/lib/access";
import { requireSealedStore, sealedStoreOrNull, sqlFromQuery } from "@/lib/module-volume";
import { authMiddleware } from "@/lib/auth/middleware";
import {
  AiImageError,
  canConfigureImageFilter,
  listImageModels,
  listImageUsage,
  listImages,
  listJobChoices,
  loadImageCaps,
  loadImageFilter,
  openImageJob,
  ownImageFile,
  readImage,
  refreshImage,
  saveImageCaps,
  saveImageFilter,
  saveImageModel,
  startImage,
  type ImageEnqueue,
  type ImageRemote,
  type ImageSealer,
} from "@/lib/ai-image-core";
import { canManageAi, type AiViewer, type Query } from "@/lib/ai-chat-core";
import { DEMO_AI_CAPS_LOCKED, shopIsDemo } from "@/lib/demo-ai-caps";
import { openAiBody, sealAiBody } from "@/lib/ai-seal";
import { aiShopQuery } from "@/lib/ai-scope";
import { attachShelfFileToJob } from "@/lib/field-jobs";
import { guardFieldJob } from "@/lib/job-guard";
import { storeShopFile } from "@/lib/shelf";

/**
 * Local image server functions. The shop and the user come from the session.
 * The prompt and the png are sealed before they are stored. The usage log
 * does not receive either one.
 */

const sealer: ImageSealer = {
  seal: (plain, ctx) => sealAiBody(plain, ctx),
  open: (sealed, ctx) => openAiBody(sealed, ctx),
};

function imageGatewayConfig(env: Record<string, string | undefined>): { base: string; token: string } | null {
  const base = (env.LOCAL_AI_IMAGE_URL || "").trim().replace(/\/+$/, "");
  const token = (env.LOCAL_AI_IMAGE_TOKEN || "").trim();
  if (!/^https?:\/\//i.test(base) || !token) return null;
  return { base, token };
}

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

async function imageFetch(path: string, init: RequestInit, env = process.env, fetchImpl: FetchLike = fetch): Promise<Response> {
  const cfg = imageGatewayConfig(env);
  if (!cfg) throw new AiImageError("Image generation is not set up on this server yet.", 503);
  const headers = new Headers(init.headers);
  headers.set("authorization", `Bearer ${cfg.token}`);
  if (init.body) headers.set("content-type", "application/json");
  try {
    return await fetchImpl(`${cfg.base}${path}`, { ...init, headers });
  } catch (err) {
    throw new AiImageError(`The image server is not answering. ${err instanceof Error ? err.message : err}`, 503);
  }
}

function liveGateway(env = process.env, fetchImpl?: FetchLike) {
  return {
    async disk() {
      const res = await imageFetch("/disk", { method: "GET" }, env, fetchImpl);
      const data = (await res.json().catch(() => ({}))) as { used_ratio?: unknown; free_bytes?: unknown; error?: unknown };
      if (!res.ok) throw new AiImageError(typeof data.error === "string" ? data.error : "The image server is not answering.", 503);
      return { usedRatio: Number(data.used_ratio), freeBytes: Number(data.free_bytes) };
    },
    async allowlist() {
      const res = await imageFetch("/allowlist", { method: "GET" }, env, fetchImpl);
      const data = (await res.json().catch(() => ({}))) as { models?: unknown; error?: unknown };
      if (!res.ok) throw new AiImageError(typeof data.error === "string" ? data.error : "The image server is not answering.", 503);
      return Array.isArray(data.models) ? data.models.map((model) => String(model)) : [];
    },
    async enqueue(body: { model: string; prompt: string; width: number; height: number; steps: number; seed: number }): Promise<ImageEnqueue> {
      const res = await imageFetch("/v1/images", { method: "POST", body: JSON.stringify(body) }, env, fetchImpl);
      const data = (await res.json().catch(() => ({}))) as {
        id?: unknown;
        position?: unknown;
        eta_seconds?: unknown;
        estimate?: unknown;
        error?: unknown;
      };
      if (!res.ok) throw new AiImageError(typeof data.error === "string" ? data.error : "The image server did not accept the job.", res.status);
      return {
        id: String(data.id),
        position: Number(data.position),
        etaSeconds: Number(data.eta_seconds),
        estimate: data.estimate === "measured" ? "measured" : "baseline",
      };
    },
    async status(id: string): Promise<ImageRemote> {
      const res = await imageFetch(`/v1/images/${encodeURIComponent(id)}`, { method: "GET" }, env, fetchImpl);
      const data = (await res.json().catch(() => ({}))) as ImageRemote & { eta_seconds?: number; error?: string };
      if (!res.ok) throw new AiImageError(typeof data.error === "string" ? data.error : "The image server is not answering.", res.status);
      const status = data.status === "running" || data.status === "done" || data.status === "error" ? data.status : "queued";
      return {
        status,
        position: Number(data.position) || 0,
        etaSeconds: Number(data.etaSeconds ?? data.eta_seconds) || 0,
        estimate: data.estimate === "measured" ? "measured" : "baseline",
        seconds: Number(data.seconds) || 0,
        error: typeof data.error === "string" ? data.error : "",
      };
    },
    async png(id: string): Promise<Uint8Array> {
      const res = await imageFetch(`/v1/images/${encodeURIComponent(id)}.png`, { method: "GET" }, env, fetchImpl);
      if (!res.ok) throw new AiImageError("The picture was not ready.", res.status);
      return new Uint8Array(await res.arrayBuffer());
    },
  };
}

async function viewerFor(userId: string): Promise<{ viewer: AiViewer; q: Query }> {
  const [me, shopId] = await Promise.all([shopAccessFor(userId), shopIdFor(userId)]);
  return {
    viewer: { shopId, userId, role: me.role, isOwner: me.isOwner, isDeveloper: me.isDeveloper },
    q: aiShopQuery(shopId, userId),
  };
}

function friendly(err: unknown): never {
  if (err instanceof AiImageError) throw new Error(err.message);
  throw err;
}

const ModelId = z.string().max(80);
const Size = z.object({
  modelId: ModelId,
  prompt: z.string().max(2000),
  width: z.number().int(),
  height: z.number().int(),
  steps: z.number().int(),
  seed: z.number().int().nullable(),
});

export const getAiImageDesk = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const { viewer, q } = await viewerFor(context.userId);
    const [models, caps, filter, images, openJobId] = await Promise.all([
      listImageModels(q, viewer),
      loadImageCaps(q, viewer.shopId),
      loadImageFilter(q, viewer.shopId),
      listImages(q, viewer, sealer),
      openImageJob(q, viewer),
    ]);
    let jobs: { id: number; number: string; name: string }[] = [];
    try {
      jobs = await listJobChoices(q, viewer);
    } catch {
      jobs = [];
    }
    let allowlist: string[] = [];
    let disk: { usedPct: number; warn: boolean; block: boolean } | null = null;
    if (canManageAi(viewer) && imageGatewayConfig(process.env)) {
      try {
        const gw = liveGateway();
        const [modelsOnHost, diskRow] = await Promise.all([gw.allowlist(), gw.disk()]);
        allowlist = modelsOnHost;
        disk = {
          usedPct: Math.round(diskRow.usedRatio * 1000) / 10,
          warn: diskRow.usedRatio >= 0.7,
          block: diskRow.usedRatio >= 0.9,
        };
      } catch {
        allowlist = [];
      }
    }
    return {
      models,
      caps: canManageAi(viewer) ? caps : null,
      filter: canConfigureImageFilter(viewer) ? filter : null,
      filterOn: { blockSexual: filter.blockSexual, blockViolence: filter.blockViolence },
      images,
      jobs,
      openJobId,
      allowlist,
      disk,
      isAdmin: canManageAi(viewer),
      isOwner: canConfigureImageFilter(viewer),
      configured: imageGatewayConfig(process.env) != null,
    };
  });

export const saveAiImageModel = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ modelId: ModelId, enabled: z.boolean() }))
  .handler(async ({ context, data }) => {
    const { viewer, q } = await viewerFor(context.userId);
    if (!canManageAi(viewer)) throw new Error("Only an owner or admin can change image models.");
    if (!imageGatewayConfig(process.env)) throw new Error("Image generation is not set up on this server yet.");
    const allowlist = await liveGateway().allowlist().catch(friendly);
    const models = await saveImageModel(q, viewer, data, allowlist).catch(friendly);
    return { models };
  });

export const saveAiImageCaps = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ userDailyImages: z.number().int(), shopDailyImages: z.number().int() }))
  .handler(async ({ context, data }) => {
    const { viewer, q } = await viewerFor(context.userId);
    if (!canManageAi(viewer)) throw new Error("Only an owner or admin can change image models.");
    if (await shopIsDemo(q, viewer.shopId)) throw new Error(DEMO_AI_CAPS_LOCKED);
    return saveImageCaps(q, viewer, data).catch(friendly);
  });

export const saveAiImageFilter = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ blockSexual: z.boolean(), blockViolence: z.boolean(), extraTerms: z.string().max(2000) }))
  .handler(async ({ context, data }) => {
    const { viewer, q } = await viewerFor(context.userId);
    return saveImageFilter(q, viewer, data).catch(friendly);
  });

export const startAiImage = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(Size)
  .handler(async ({ context, data }) => {
    const { viewer, q } = await viewerFor(context.userId);
    await requireSealedStore(sqlFromQuery(q), "local-ai", viewer.shopId);
    const { beginImageLease, settleImageLease } = await import("@/lib/gpu-lease-hold");
    const gate = await beginImageLease();
    if (!gate.ok) throw new Error(`waiting for GPU (busy with ${gate.busyWith})`);
    try {
      return await startImage(q, viewer, data, sealer, liveGateway()).catch(friendly);
    } finally {
      await settleImageLease();
    }
  });

export const pollAiImage = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ id: z.string().uuid() }))
  .handler(async ({ context, data }) => {
    const { viewer, q } = await viewerFor(context.userId);
    const blobs = await requireSealedStore(sqlFromQuery(q), "local-ai", viewer.shopId);
    try {
      return await refreshImage(q, viewer, data.id, sealer, liveGateway(), blobs).catch(friendly);
    } finally {
      const { settleImageLease } = await import("@/lib/gpu-lease-hold");
      await settleImageLease();
    }
  });

export const readAiImage = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator(z.object({ id: z.string().uuid() }))
  .handler(async ({ context, data }) => {
    const { viewer, q } = await viewerFor(context.userId);
    const blobs = await sealedStoreOrNull(sqlFromQuery(q), "local-ai", viewer.shopId);
    return readImage(q, viewer, data.id, sealer, blobs).catch(friendly);
  });

export const getAiImageUsage = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const { viewer, q } = await viewerFor(context.userId);
    return { rows: await listImageUsage(q, viewer).catch(friendly) };
  });

export const saveAiImageToJob = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ imageId: z.string().uuid(), jobId: z.number().int() }))
  .handler(async ({ context, data }) => {
    const { viewer, q } = await viewerFor(context.userId);
    const blobs = await sealedStoreOrNull(sqlFromQuery(q), "local-ai", viewer.shopId);
    const file = await ownImageFile(q, viewer, data.imageId, sealer, blobs).catch(friendly);
    await guardFieldJob(context.userId, data.jobId, "edit");
    const shelfId = await storeShopFile({
      userId: context.userId,
      shopId: viewer.shopId,
      filename: file.filename,
      contentType: file.contentType,
      bytes: Buffer.from(file.bytes),
      docClass: "Record",
      fieldJobId: data.jobId,
    });
    const placed = await attachShelfFileToJob({
      userId: context.userId,
      jobId: data.jobId,
      shelfId,
      filename: file.filename,
      size: file.bytes.byteLength,
      contentType: file.contentType,
    });
    return { ok: true as const, folder: placed.folder, number: placed.number, filename: placed.filename };
  });
