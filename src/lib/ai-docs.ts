import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { shopAccessFor, shopIdFor } from "@/lib/access";
import { AiDocsError, deleteFolder, deleteIndexed, describeNextDrawing, drawingCounts, indexDocument, listAccess, listFolders, listIndexed, listPeople, loadSettings, saveClearance, saveControlled, saveDrawings, saveFolder, saveIndexing } from "@/lib/ai-docs-core";
import { extractForIndex, scanForIndex } from "@/lib/ai-docs-lane.server";
import { convertHeic, pdfPageCount, renderPdfPage } from "@/lib/ai-vision";
import { openAiBody, sealAiBody } from "@/lib/ai-seal";
import { aiShopQuery } from "@/lib/ai-scope";
import { authMiddleware } from "@/lib/auth/middleware";
import { demoChatLane, type GpuLane } from "@/lib/gpu-fairness";
import { ollamaRequest, setOllamaGpuHold } from "@/lib/ollama";

async function armGpuHold(): Promise<void> {
  const { holdGpuLease } = await import("@/lib/gpu-lease-hold");
  setOllamaGpuHold(holdGpuLease);
  const { armLabGpuPause } = await import("@/lib/lab-gpu-hold");
  armLabGpuPause();
}
import type { AiViewer } from "@/lib/ai-chat-core";
import type { Query } from "@/lib/document-shop";

const sealer = {
  seal: (plain: string, ctx: string) => sealAiBody(plain, ctx),
  open: (sealed: string, ctx: string) => openAiBody(sealed, ctx),
};

async function viewerFor(userId: string): Promise<{ viewer: AiViewer; q: Query }> {
  const [me, shopId] = await Promise.all([shopAccessFor(userId), shopIdFor(userId)]);
  return {
    viewer: { shopId, userId, role: me.role, isOwner: me.isOwner, isDeveloper: me.isDeveloper },
    q: aiShopQuery(shopId, userId),
  };
}

function friendly(err: unknown): never {
  if (err instanceof AiDocsError) throw new Error(err.message);
  throw err;
}

async function embedTexts(texts: string[], lane: GpuLane = "prod"): Promise<number[][]> {
  await armGpuHold();
  const data = (await ollamaRequest("/api/embed", { model: "my-embedder", input: texts }, { lane })) as { embeddings?: number[][] };
  if (!data.embeddings || data.embeddings.length !== texts.length) throw new Error("The local embedder did not return a vector.");
  return data.embeddings;
}

export const getAiLibrary = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const { viewer, q } = await viewerFor(context.userId);
    const [settings, folders, documents, people, access, drawings] = await Promise.all([
      loadSettings(q, viewer.shopId),
      listFolders(q, viewer.shopId),
      listIndexed(q, viewer),
      listPeople(q, viewer).catch(friendly),
      listAccess(q, viewer).catch(() => []),
      drawingCounts(q, viewer.shopId).catch(() => ({ queued: 0, done: 0, failed: 0, lastError: "" })),
    ]);
    return { settings, folders, documents, people, access, drawings };
  });

export const saveAiIndexing = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ enabled: z.boolean() }))
  .handler(async ({ context, data }) => {
    const { viewer, q } = await viewerFor(context.userId);
    return saveIndexing(q, viewer, data.enabled).catch(friendly);
  });

export const saveAiDrawings = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ enabled: z.boolean() }))
  .handler(async ({ context, data }) => {
    const { viewer, q } = await viewerFor(context.userId);
    return saveDrawings(q, viewer, data.enabled).catch(friendly);
  });

export const describeAiDrawing = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ modelId: z.string().min(1).max(80) }))
  .handler(async ({ context, data }) => {
    const { viewer, q } = await viewerFor(context.userId);
    const lane = await demoChatLane(q, viewer.shopId);
    const result = await describeNextDrawing(q, viewer, {
      sealer,
      embed: (texts) => embedTexts(texts, lane),
      modelId: data.modelId,
      allowlist: async () => {
        const { gatewayAllowlist } = await import("@/lib/ollama");
        try {
          return await gatewayAllowlist();
        } catch {
          return [];
        }
      },
      describe: async (modelId, imageBase64, prompt) => {
        await armGpuHold();
        const data = (await ollamaRequest(
          "/api/chat",
          {
            model: modelId,
            stream: false,
            messages: [{ role: "user", content: prompt, images: [imageBase64] }],
          },
          { lane },
        )) as { message?: { content?: string } };
        const text = data.message?.content ?? "";
        if (!text.trim()) throw new Error("The vision model returned an empty description.");
        return text;
      },
    }).catch(friendly);
    return result;
  });

export const saveAiControlled = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ enabled: z.boolean() }))
  .handler(async ({ context, data }) => {
    const { viewer, q } = await viewerFor(context.userId);
    return saveControlled(q, viewer, data.enabled).catch(friendly);
  });

export const saveAiFolder = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ path: z.string().max(200), classification: z.string().max(40), indexed: z.boolean(), drawingsEnabled: z.boolean().optional() }))
  .handler(async ({ context, data }) => {
    const { viewer, q } = await viewerFor(context.userId);
    await saveFolder(q, viewer, data).catch(friendly);
    return { folders: await listFolders(q, viewer.shopId) };
  });

export const deleteAiFolder = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ path: z.string().max(200) }))
  .handler(async ({ context, data }) => {
    const { viewer, q } = await viewerFor(context.userId);
    await deleteFolder(q, viewer, data.path).catch(friendly);
    return { ok: true as const };
  });

export const saveAiClearance = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(
    z.object({
      userId: z.string().min(1).max(120),
      usPerson: z.boolean(),
      cuiCleared: z.boolean(),
      earEccns: z.array(z.string().max(32)).max(20),
    }),
  )
  .handler(async ({ context, data }) => {
    const { viewer, q } = await viewerFor(context.userId);
    await saveClearance(q, viewer, data).catch(friendly);
    return { people: await listPeople(q, viewer) };
  });

export const indexAiDocument = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(
    z.object({
      filename: z.string().min(1).max(180),
      folderPath: z.string().max(200),
      classification: z.string().max(40).optional(),
      text: z.string().max(500_000).optional(),
      base64: z.string().max(12_000_000).optional(),
      eccn: z.string().max(32).optional(),
    }),
  )
  .handler(async ({ context, data }) => {
    const { viewer, q } = await viewerFor(context.userId);
    const bytes = data.base64 ? Buffer.from(data.base64, "base64") : null;
    if (bytes && bytes.length > 8_000_000) throw new Error("That file is over 8 MB.");
    const lane = await demoChatLane(q, viewer.shopId);
    const result = await indexDocument(
      q,
      viewer,
      {
        filename: data.filename,
        folderPath: data.folderPath,
        classification: data.classification,
        text: data.text,
        bytes,
        eccn: data.eccn,
        sourceKind: "upload",
      },
      {
        scan: scanForIndex,
        extract: extractForIndex,
        embed: (texts) => embedTexts(texts, lane),
        sealer,
        renderPdfPage,
        pdfPageCount,
        convertHeic,
      },
    ).catch(friendly);
    return result;
  });

export const deleteAiDocument = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ id: z.number().int().positive() }))
  .handler(async ({ context, data }) => {
    const { viewer, q } = await viewerFor(context.userId);
    await deleteIndexed(q, viewer, data.id).catch(friendly);
    return { ok: true as const };
  });
