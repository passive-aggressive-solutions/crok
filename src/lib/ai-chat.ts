import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { shopAccessFor, shopIdFor } from "@/lib/access";
import { requireSealedStore, sealedStoreOrNull, sqlFromQuery } from "@/lib/module-volume";
import { authMiddleware } from "@/lib/auth/middleware";
import { openAiBody, resealAiIfNeeded, sealAiBody } from "@/lib/ai-seal";
import {
  AiChatError,
  canManageAi,
  createThread,
  deleteModel,
  deleteThread,
  finishStreamTurn,
  getThread,
  listAudit,
  listModels,
  listThreads,
  loadCaps,
  chatMessagesForGateway,
  openTurn,
  readChatImage,
  saveCaps,
  normModel,
  saveModel,
  defaultLocalModel,
  renameModel,
  setDefaultModel,
  sendMessage,
  setThreadModel,
  type AiComplete,
  type AiCompletion,
  type AiSealer,
  type AiTurn,
  type AiViewer,
  type ChatStreamEvent,
  type ModelKindCatalog,
  type OpenTurn,
  type Query,
  type ChatImagePayload,
  type ChatVideoPayload,
} from "@/lib/ai-chat-core";
import { AiDocsError, planAnswer } from "@/lib/ai-docs-core";
import {
  executeChatRoute,
  GrokStop,
  GROK_OWNER_FALLBACK,
  GROK_OWNER_ONLY,
  XAI_AUP_URL,
  XAI_TERMS_URL,
  type GrokTurnMessage,
} from "@/lib/grok-core";
import { loadGrokUsage, readGrokAdmin, saveGrokShop } from "@/lib/grok-shop";
import { aiShopQuery } from "@/lib/ai-scope";
import { usageFromOllama, visibleGpuError } from "@/lib/ai-speed";
import { chatFlightKey, claimChatFlight, releaseChatFlight } from "@/lib/ai-chat-flight";
import { prepareChatGpu } from "@/lib/gpu-fairness";
import { gatewayAllowlist, gpuImageNote, ollamaChatStream, ollamaModelCatalog, ollamaRequest, setOllamaGpuHold } from "@/lib/ollama";
import { DEMO_AI_CAPS_LOCKED, DEMO_AI_MODEL_LOCKED, shopIsDemo } from "@/lib/demo-ai-caps";

async function armGpuHold(): Promise<void> {
  const { holdGpuLease } = await import("@/lib/gpu-lease-hold");
  setOllamaGpuHold(holdGpuLease);
  const { armLabGpuPause } = await import("@/lib/lab-gpu-hold");
  armLabGpuPause();
}
import { modelSeesImages, modelSeesVideo } from "@/lib/ai-vision-check";
import type { AnswerStudio } from "@/lib/ai-cite";
import type { OllamaToolCall } from "@/lib/ai-speed";
import {
  CHAT_STUDIO_OFF,
  CHAT_STUDIO_OWNER_ONLY,
  CHAT_STUDIO_SYSTEM,
  RELOADING_STATUS,
  STUDIO_TOOLS,
  canChangeChatStudio,
  chatStudioOffered,
  dailyCapMessage,
  dailyStudioCaps,
  modelMakesMedia,
  parseStudioSlash,
  pickStudioCall,
  studioFailedText,
  studioInput,
  studioStartedText,
  textOnlyModels,
  toolModels,
  visionFallbackModel,
  type ChatStudioInput,
} from "@/lib/ai-chat-tools-core";

/** Per company, off by default. Read on every turn. */
async function readChatStudio(q: Query, shopId: string): Promise<boolean> {
  try {
    const rows = await q<{ chat_studio: boolean | null }>(`select chat_studio from ai_caps where shop_id = $1`, [shopId]);
    return rows[0]?.chat_studio === true;
  } catch {
    return false;
  }
}

/** A chat tool call or shortcut becomes a normal Studio job owned by this person. */
async function startChatStudio(viewer: AiViewer, q: Query, input: ChatStudioInput): Promise<{ content: string; studio: AnswerStudio[] }> {
  const { startStudioJob } = await import("@/lib/ai-studio");
  const caps = dailyStudioCaps(process.env);
  const limit = input.kind === "video" ? caps.video : caps.image;
  try {
    const job = await startStudioJob(q, viewer, { ...input, seconds: input.seconds ?? 0 }, { dailyCap: { limit, message: dailyCapMessage(input.kind, limit) } });
    return { content: studioStartedText(input.kind, input.prompt), studio: [{ jobId: job.id, kind: input.kind }] };
  } catch (err) {
    const message = err instanceof Error ? err.message : "The GPU gateway did not accept the job.";
    return { content: studioFailedText(input.kind, message), studio: [] };
  }
}

/** Tools for one local turn, and what to do when the model asks for one. */
type StudioPlan = {
  run: (calls: OllamaToolCall[]) => Promise<{ content: string; studio: AnswerStudio[] } | null>;
};

function studioPlanFor(viewer: AiViewer, q: Query, attachedImage: string | null): StudioPlan {
  return {
    run: async (calls) => {
      const pick = pickStudioCall(calls, attachedImage);
      if (!pick) return null;
      if (!pick.ok) return { content: studioFailedText("image", pick.message), studio: [] };
      return startChatStudio(viewer, q, pick.input);
    },
  };
}

/** True when a render finished after this chat's last line, so the model is off the card. */
async function modelReloads(q: Query, viewer: AiViewer, threadId: string): Promise<boolean> {
  try {
    const rows = await q<{ n: string | number }>(
      `select count(*) as n from ai_studio_jobs j
        where j.shop_id = $1 and j.user_id = $2 and j.status in ('done', 'failed')
          and j.updated_at > now() - interval '15 minutes'
          and j.updated_at > coalesce(
            (select max(m.created_at) from ai_messages m where m.thread_id = $3 and m.shop_id = $1 and m.user_id = $2),
            'epoch'::timestamptz)`,
      [viewer.shopId, viewer.userId, threadId],
    );
    return Number(rows[0]?.n ?? 0) > 0;
  } catch {
    return false;
  }
}

/**
 * Local AI server functions. The shop and the user always come from the signed-in
 * session. Message text is sealed before it is stored. Indexed excerpts are
 * added only after the server filter. The audit row does not store the words.
 */

const sealer: AiSealer = {
  seal: (plain, ctx) => sealAiBody(plain, ctx),
  open: (sealed, ctx) => openAiBody(sealed, ctx),
  reseal: (sealed, ctx) => resealAiIfNeeded(sealed, ctx),
};

async function viewerFor(userId: string): Promise<{ viewer: AiViewer; q: Query }> {
  const [me, shopId] = await Promise.all([shopAccessFor(userId), shopIdFor(userId)]);
  return {
    viewer: { shopId, userId, role: me.role, isOwner: me.isOwner, isDeveloper: me.isDeveloper },
    q: aiShopQuery(shopId, userId),
  };
}

function friendly(err: unknown): never {
  if (err instanceof AiChatError) throw new Error(err.message);
  throw err;
}

/** Ollama details when the gateway has them. Empty means the name check still applies. */
function modelCatalog(): Promise<ModelKindCatalog> {
  return ollamaModelCatalog();
}

function completionFrom(data: unknown): AiCompletion {
  const row = data && typeof data === "object" ? (data as { message?: { content?: unknown } }) : {};
  const content = typeof row.message?.content === "string" ? row.message.content : "";
  const usage = usageFromOllama(data);
  return {
    content,
    promptTokens: usage.promptTokens,
    completionTokens: usage.completionTokens,
    promptEvalDurationNs: usage.promptEvalDurationNs,
    evalDurationNs: usage.evalDurationNs,
  };
}

async function embedQuestion(text: string): Promise<number[]> {
  await armGpuHold();
  const data = (await callModelOnce(
    () => ollamaRequest("/api/embed", { model: "my-embedder", input: text }),
    new AbortController().signal,
  )) as {
    embeddings?: number[][];
    embedding?: number[];
  };
  const vector = data.embeddings?.[0] ?? data.embedding;
  if (!vector?.length) throw new Error("The local embedder did not return a vector.");
  return vector;
}

async function grokAllowedFor(q: Query, userId: string): Promise<boolean> {
  const { canUseGrok } = await import("@/lib/grok-access");
  return canUseGrok(q, userId);
}

async function modelBackend(viewer: AiViewer, modelId: string): Promise<"local" | "grok"> {
  const q = aiShopQuery(viewer.shopId, viewer.userId);
  const rows = await q<{ backend: string }>(
    `select backend from ai_models where shop_id = $1 and model_id = $2`,
    [viewer.shopId, modelId],
  );
  if (rows[0]?.backend !== "grok") return "local";
  if (!(await grokAllowedFor(q, viewer.userId))) return "local";
  return "grok";
}

function prepareAnswer(viewer: AiViewer) {
  return async (history: AiTurn[], next: string, modelId: string) => {
    try {
      const backend = await modelBackend(viewer, modelId);
      return await planAnswer(aiShopQuery(viewer.shopId, viewer.userId), viewer, next, history, {
        embed: embedQuestion,
        allowlist: async () => {
          try {
            return await gatewayAllowlist();
          } catch {
            return [];
          }
        },
        modelId,
        sealer,
        cloud: backend === "grok",
      });
    } catch (err) {
      if (err instanceof AiDocsError) throw new AiChatError(err.message, err.status);
      throw err;
    }
  };
}

/** One model call. A busy card is reported, and a failure is not sent again. */
async function callModelOnce<T>(
  run: () => Promise<T>,
  signal: AbortSignal,
  onWait?: (message: string) => void,
): Promise<T> {
  const note = await gpuImageNote({ signal });
  if (note) onWait?.(note);
  return run();
}

async function firstLocalModel(q: Query, shopId: string): Promise<string | null> {
  return defaultLocalModel(q, shopId);
}

async function localChat(
  q: Query,
  viewer: AiViewer,
  model: string,
  messages: AiTurn[],
  signal: AbortSignal,
  onDelta?: (text: string) => void,
  onWait?: (message: string) => void,
  plan?: StudioPlan | null,
): Promise<AiCompletion> {
  await armGpuHold();
  return callModelOnce(
    async () => {
      const base: unknown[] = messages.some((message) => message.videos?.length) ? chatMessagesForGateway(messages) : messages;
      const outbound = plan ? [{ role: "system", content: CHAT_STUDIO_SYSTEM }, ...base] : base;
      if (onDelta) {
        const body: Record<string, unknown> = { model, messages: outbound };
        if (plan) body.tools = STUDIO_TOOLS;
        const done = await ollamaChatStream("/api/chat", body, onDelta, {
          signal,
          userId: viewer.userId,
          onStatus: onWait,
          prepare: () => prepareChatGpu(q, viewer.shopId, viewer.userId),
        });
        const made = plan && done.toolCalls?.length ? await plan.run(done.toolCalls) : null;
        const said = done.content.trim();
        return {
          content: made ? [said, made.content].filter(Boolean).join("\n\n") : done.content,
          ...(made?.studio.length ? { studio: made.studio } : {}),
          promptTokens: done.promptTokens,
          completionTokens: done.completionTokens,
          promptEvalDurationNs: done.promptEvalDurationNs,
          evalDurationNs: done.evalDurationNs,
          backend: "local" as const,
          feature: "chat" as const,
        };
      }
      return {
        ...completionFrom(
          await ollamaRequest("/api/chat", { model, messages: outbound, stream: false }, {
            userId: viewer.userId,
            prepare: () => prepareChatGpu(q, viewer.shopId, viewer.userId),
          }),
        ),
        backend: "local" as const,
        feature: "chat" as const,
      };
    },
    signal,
    onWait,
  );
}

function plainTurns(messages: AiTurn[]): GrokTurnMessage[] {
  return messages.map((message) => ({ role: message.role, content: typeof message.content === "string" ? message.content : "" }));
}

async function completeChat(
  q: Query,
  viewer: AiViewer,
  turn: OpenTurn,
  messages: AiTurn[],
  signal: AbortSignal,
  onDelta?: (text: string) => void,
  onWait?: (message: string) => void,
  plan?: StudioPlan | null,
): Promise<AiCompletion> {
  const allowed = turn.backend === "grok" ? await grokAllowedFor(q, viewer.userId) : false;
  if (turn.backend !== "grok" || !allowed) {
    const model = turn.backend === "grok" ? await firstLocalModel(q, viewer.shopId) : turn.model;
    if (!model) throw new AiChatError(GROK_OWNER_ONLY);
    // Studio tools only ride a turn that was local from the start. A Grok turn never carries them.
    const done = await localChat(q, viewer, model, messages, signal, onDelta, onWait, turn.backend === "local" ? plan : null);
    const notice = [turn.routeNotice, turn.grokFallbackNotice || (turn.backend === "grok" ? GROK_OWNER_FALLBACK : "")].filter(Boolean).join("\n\n");
    if (!notice) return done;
    return {
      ...done,
      notice,
      backend: "local",
      feature: "chat",
      servedModel: model === turn.model ? done.servedModel ?? null : model,
    };
  }
  const { grokRuntimeConfig, xaiChatCompletion } = await import("@/lib/grok.server");
  const [budget, localModelId, cfg, demo] = await Promise.all([
    loadGrokUsage(q, viewer.shopId),
    firstLocalModel(q, viewer.shopId),
    Promise.resolve(grokRuntimeConfig()),
    shopIsDemo(q, viewer.shopId),
  ]);
  let localDone: AiCompletion | null = null;
  try {
    const result = await executeChatRoute(
      {
        backend: "grok",
        modelId: turn.model,
        messages: plainTurns(messages),
        labels: [],
        restricted: turn.restricted,
        hasImages: turn.images.length > 0 || turn.videos.length > 0,
        grokEnabled: budget.enabled && !demo,
        keyConfigured: cfg.keyConfigured,
        allowedModelIds: cfg.allowedModelIds,
        monthTokens: budget.monthTokens,
        monthlyCap: budget.monthlyCap,
        localModelId,
        callerMayUseGrok: true,
      },
      {
        callGrok: (model, outbound) => xaiChatCompletion({
          model,
          messages: outbound,
          signal,
          actor: { q, userId: viewer.userId },
        }),
        callLocal: async (model) => {
          localDone = await localChat(q, viewer, model, messages, signal, onDelta, onWait);
          return {
            content: localDone.content,
            promptTokens: localDone.promptTokens,
            completionTokens: localDone.completionTokens,
            totalTokens: null,
          };
        },
      },
    );
    if (result.backend === "local" && localDone) {
      const answered: AiCompletion = localDone;
      return {
        content: answered.content,
        promptTokens: answered.promptTokens,
        completionTokens: answered.completionTokens,
        promptEvalDurationNs: answered.promptEvalDurationNs,
        evalDurationNs: answered.evalDurationNs,
        backend: "local",
        feature: "chat",
        servedModel: result.modelId === turn.model ? null : result.modelId,
        notice: result.notice,
      };
    }
    if (result.backend === "grok" && onDelta && result.completion.content) onDelta(result.completion.content);
    return {
      content: result.completion.content,
      promptTokens: result.completion.promptTokens,
      completionTokens: result.completion.completionTokens,
      totalTokens: result.completion.totalTokens,
      backend: "grok",
      feature: "chat",
      notice: result.notice,
    };
  } catch (err) {
    if (err instanceof GrokStop && err.capped) {
      await q(
        `update ai_audit set outcome = 'capped' where id = $1 and shop_id = $2 and outcome = 'held'`,
        [turn.auditId, viewer.shopId],
      );
    }
    if (err instanceof GrokStop) throw new AiChatError(err.message);
    throw err;
  }
}

function completeFor(q: Query, viewer: AiViewer): AiComplete {
  return (model, messages, turn) => {
    if (!turn) return localChat(q, viewer, model, messages, new AbortController().signal);
    return completeChat(q, viewer, turn, messages, new AbortController().signal);
  };
}

const Id = z.string().uuid();

export const getAiDesk = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const { assertScreen } = await import("@/lib/module-access");
    await assertScreen(context.userId, 790);
    const { viewer, q } = await viewerFor(context.userId);
    const catalog = await modelCatalog();
    const grokAllowed = await grokAllowedFor(q, viewer.userId);
    const [threads, models, caps, grok, studioOn, demo] = await Promise.all([
      listThreads(q, viewer, sealer),
      listModels(q, viewer, grokAllowed),
      loadCaps(q, viewer),
      loadGrokUsage(q, viewer.shopId),
      readChatStudio(q, viewer.shopId),
      shopIsDemo(q, viewer.shopId),
    ]);
    const textOnly = textOnlyModels(process.env);
    const makers = toolModels(process.env);
    const marked = models.map((model) => ({
      ...model,
      seesImages: model.backend === "grok" ? false : modelSeesImages(model.modelId, catalog[normModel(model.modelId)]?.capabilities, textOnly),
      seesVideo: model.backend === "grok" ? false : modelSeesVideo(model.modelId, catalog[normModel(model.modelId)]?.capabilities, textOnly),
      makesMedia: model.backend !== "grok" && studioOn && !demo && modelMakesMedia(model.modelId, makers),
    }));
    const fallbackId = visionFallbackModel(process.env);
    const fallback = fallbackId ? marked.find((model) => model.enabled && model.backend !== "grok" && normModel(model.modelId) === normModel(fallbackId) && model.seesImages) : undefined;
    return {
      threads,
      models: marked,
      caps: canManageAi(viewer) ? caps : null,
      isAdmin: canManageAi(viewer),
      grok,
      chatStudio: { enabled: studioOn && !demo, canChange: canChangeChatStudio(viewer) && !demo, models: makers },
      visionFallback: fallback ? { modelId: fallback.modelId, displayName: fallback.displayName, seesVideo: fallback.seesVideo === true } : null,
    };
  });

export const getAiThread = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator(z.object({ id: Id }))
  .handler(async ({ context, data }) => {
    const { viewer, q } = await viewerFor(context.userId);
    return getThread(q, viewer, data.id, sealer).catch(friendly);
  });

export const createAiThread = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ modelId: z.string().max(80).optional() }))
  .handler(async ({ context, data }) => {
    const { viewer, q } = await viewerFor(context.userId);
    const catalog = await modelCatalog();
    const grokAllowed = await grokAllowedFor(q, viewer.userId);
    return createThread(q, viewer, data.modelId ?? "", catalog, grokAllowed).catch(friendly);
  });

export const deleteAiThread = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ id: Id }))
  .handler(async ({ context, data }) => {
    const { viewer, q } = await viewerFor(context.userId);
    await deleteThread(q, viewer, data.id).catch(friendly);
    return { ok: true as const };
  });

export const setAiThreadModel = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ id: Id, modelId: z.string().min(1).max(80) }))
  .handler(async ({ context, data }) => {
    const { viewer, q } = await viewerFor(context.userId);
    const catalog = await modelCatalog();
    const grokAllowed = await grokAllowedFor(q, viewer.userId);
    await setThreadModel(q, viewer, data.id, data.modelId, catalog, grokAllowed).catch(friendly);
    return { ok: true as const };
  });

/**
 * Stream one reply. Counts on the final event come from Ollama.
 * The usage log records those counts and durations, not the text.
 */
const imageField = z.object({
  name: z.string().max(180).optional(),
  base64: z.string().min(1).max(12_000_000),
});

const videoField = z.object({
  name: z.string().max(180).optional(),
  type: z.string().max(80).optional(),
  base64: z.string().min(1).max(90_000_000),
});

const chatBody = z.object({
  threadId: Id,
  text: z.string().max(8000).optional(),
  images: z.array(imageField).max(4).optional(),
  video: videoField.optional(),
});

async function acceptVideos(raw: { name?: string; type?: string; base64: string } | undefined): Promise<ChatVideoPayload[]> {
  if (!raw) return [];
  const { AiVisionError, base64ToBytes, prepareChatVideo } = await import("@/lib/ai-vision");
  const { scanForIndex } = await import("@/lib/ai-docs-lane.server");
  try {
    const prepared = await prepareChatVideo(
      { name: raw.name || "clip", type: raw.type ?? "", bytes: base64ToBytes(raw.base64) },
      { scan: scanForIndex },
    );
    return [prepared];
  } catch (err) {
    if (err instanceof AiVisionError) throw new AiChatError(err.message);
    throw err;
  }
}

async function acceptImages(raw: { name?: string; base64: string }[] | undefined): Promise<ChatImagePayload[]> {
  if (!raw?.length) return [];
  const { AiVisionError, base64ToBytes, convertHeic, pdfPageCount, prepareChatImages, renderPdfPage } = await import("@/lib/ai-vision");
  const { scanForIndex } = await import("@/lib/ai-docs-lane.server");
  try {
    return await prepareChatImages(
      raw.map((file, index) => ({ name: file.name || `image-${index + 1}`, bytes: base64ToBytes(file.base64) })),
      { scan: scanForIndex, convertHeic, renderPdfPage, pdfPageCount },
    );
  } catch (err) {
    if (err instanceof AiVisionError) throw new AiChatError(err.message);
    throw err;
  }
}

export async function streamLocalAiChat(userId: string, body: unknown, signal: AbortSignal): Promise<Response> {
  const parsed = chatBody.safeParse(body);
  if (!parsed.success) {
    const text = body && typeof body === "object" && "text" in body && typeof body.text === "string" ? body.text : "";
    const video = body && typeof body === "object" && "video" in body ? (body as { video?: { base64?: unknown } }).video : undefined;
    const tooBig = video && typeof video.base64 === "string" && video.base64.length > 90_000_000;
    const message = tooBig ? "That video is over 64 MB." : text.length > 8000 ? "That message is too long." : "That chat was not found.";
    return Response.json({ error: message }, { status: tooBig ? 413 : 400 });
  }
  const flight = chatFlightKey(userId, parsed.data.threadId);
  if (!claimChatFlight(flight)) {
    return Response.json({ error: "That message is already running." }, { status: 409 });
  }
  let turn: OpenTurn;
  let plan: StudioPlan | null = null;
  let reloads = false;
  let imageBlobs: Awaited<ReturnType<typeof requireSealedStore>> | null = null;
  let viewer: Awaited<ReturnType<typeof viewerFor>>["viewer"];
  let q: Awaited<ReturnType<typeof viewerFor>>["q"];
  try {
    const session = await viewerFor(userId);
    viewer = session.viewer;
    q = session.q;
    const catalog = await modelCatalog();
    const images = await acceptImages(parsed.data.images);
    const videos = await acceptVideos(parsed.data.video);
    if (images.length) imageBlobs = await requireSealedStore(sqlFromQuery(q), "local-ai", viewer.shopId);
    const grokAllowed = await grokAllowedFor(q, viewer.userId);
    const slash = parseStudioSlash(parsed.data.text ?? "");
    // A /image or /video shortcut runs no model, so it skips document lookup too.
    turn = await openTurn(
      q,
      viewer,
      parsed.data.threadId,
      parsed.data.text ?? "",
      sealer,
      catalog,
      slash ? undefined : prepareAnswer(viewer),
      images,
      grokAllowed,
      videos,
      { textOnly: textOnlyModels(process.env), fallback: visionFallbackModel(process.env) },
    );
    const [studioOn, demo] = await Promise.all([readChatStudio(q, viewer.shopId), shopIsDemo(q, viewer.shopId)]);
    const attached = images[0]?.base64 ?? null;
    if (slash) {
      if (!studioOn || demo) {
        turn.settled = CHAT_STUDIO_OFF;
      } else if (!slash.prompt) {
        turn.settled = `Write what to make after /${slash.kind}.`;
      } else {
        const pick = studioInput(slash.kind, { prompt: slash.prompt, use_attached_image: slash.kind === "video" && Boolean(attached) }, attached);
        const made = pick.ok ? await startChatStudio(viewer, q, pick.input) : { content: studioFailedText(slash.kind, pick.message), studio: [] };
        turn.settled = made.content;
        turn.settledStudio = made.studio;
      }
    } else if (
      chatStudioOffered({
        enabled: studioOn,
        backend: turn.backend,
        restricted: turn.restricted,
        citations: turn.citations.length,
        demo,
        settled: Boolean(turn.settled),
        modelId: turn.model,
        models: toolModels(process.env),
      })
    ) {
      plan = studioPlanFor(viewer, q, attached);
    }
    reloads = !turn.settled && (await modelReloads(q, viewer, turn.threadId));
  } catch (err) {
    releaseChatFlight(flight);
    const raw = err instanceof Error ? err.message : "";
    const shown = visibleGpuError(raw);
    const message = err instanceof AiChatError ? err.message : shown || "The model did not answer.";
    const status = err instanceof AiChatError ? err.status : shown ? 503 : 400;
    return Response.json({ error: message }, { status });
  }
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      const emit = (event: ChatStreamEvent) => {
        try {
          controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
        } catch {
          /* The watcher went away. The model call still settles. */
        }
      };
      try {
        if (reloads) emit({ type: "status", message: RELOADING_STATUS });
        await finishStreamTurn(
          q,
          viewer,
          turn,
          sealer,
          (model, messages, onDelta) =>
            completeChat(q, viewer, { ...turn, model }, messages, signal, onDelta, (message) => emit({ type: "status", message }), plan),
          emit,
          imageBlobs,
        );
      } finally {
        releaseChatFlight(flight);
        try {
          controller.close();
        } catch {
          /* already closed */
        }
      }
    },
  });
  return new Response(stream, {
    headers: {
      "content-type": "application/x-ndjson; charset=utf-8",
      "cache-control": "no-store",
      "x-accel-buffering": "no",
    },
  });
}

export const sendAiMessage = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(chatBody)
  .handler(async ({ context, data }) => {
    const flight = chatFlightKey(context.userId, data.threadId);
    if (!claimChatFlight(flight)) throw new Error("That message is already running.");
    try {
      const { viewer, q } = await viewerFor(context.userId);
      const catalog = await modelCatalog();
      const images = await acceptImages(data.images).catch(friendly);
      const videos = await acceptVideos(data.video).catch(friendly);
      const blobs = images.length ? await requireSealedStore(sqlFromQuery(q), "local-ai", viewer.shopId).catch(friendly) : null;
      const grokAllowed = await grokAllowedFor(q, viewer.userId);
      const messages = await sendMessage(
        q,
        viewer,
        data.threadId,
        data.text ?? "",
        sealer,
        completeFor(q, viewer),
        catalog,
        prepareAnswer(viewer),
        images,
        blobs,
        grokAllowed,
        videos,
      ).catch(friendly);
      return { messages };
    } finally {
      releaseChatFlight(flight);
    }
  });

export const getAiChatImage = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator(z.object({ id: z.number().int().positive() }))
  .handler(async ({ context, data }) => {
    const { viewer, q } = await viewerFor(context.userId);
    const blobs = await sealedStoreOrNull(sqlFromQuery(q), "local-ai", viewer.shopId);
    return readChatImage(q, viewer, data.id, sealer, blobs).catch(friendly);
  });

export const getAiAllowlist = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const { viewer } = await viewerFor(context.userId);
    if (!canManageAi(viewer)) throw new Error("Only an owner or admin can change Local AI.");
    const [models, catalog] = await Promise.all([gatewayAllowlist(), modelCatalog()]);
    return { models, catalog };
  });

export const saveAiModel = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ displayName: z.string().max(60), modelId: z.string().max(80), enabled: z.boolean() }))
  .handler(async ({ context, data }) => {
    const { viewer, q } = await viewerFor(context.userId);
    if (!canManageAi(viewer)) throw new Error("Only an owner or admin can change Local AI.");
    if (await shopIsDemo(q, viewer.shopId)) throw new Error(DEMO_AI_MODEL_LOCKED);
    const [allowlist, catalog] = await Promise.all([gatewayAllowlist(), modelCatalog()]);
    await saveModel(q, viewer, data, allowlist, catalog[normModel(data.modelId)]).catch(friendly);
    return { models: await listModels(q, viewer, await grokAllowedFor(q, viewer.userId)) };
  });

export const renameAiModel = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ modelId: z.string().min(1).max(80), displayName: z.string().max(60) }))
  .handler(async ({ context, data }) => {
    const { viewer, q } = await viewerFor(context.userId);
    if (!canManageAi(viewer)) throw new Error("Only an owner or admin can change Local AI.");
    if (await shopIsDemo(q, viewer.shopId)) throw new Error(DEMO_AI_MODEL_LOCKED);
    await renameModel(q, viewer, data.modelId, data.displayName).catch(friendly);
    return { models: await listModels(q, viewer, await grokAllowedFor(q, viewer.userId)) };
  });

export const setDefaultAiModel = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ modelId: z.string().min(1).max(80) }))
  .handler(async ({ context, data }) => {
    const { viewer, q } = await viewerFor(context.userId);
    if (!canManageAi(viewer)) throw new Error("Only an owner or admin can change Local AI.");
    if (await shopIsDemo(q, viewer.shopId)) throw new Error(DEMO_AI_MODEL_LOCKED);
    await setDefaultModel(q, viewer, data.modelId).catch(friendly);
    return { models: await listModels(q, viewer, await grokAllowedFor(q, viewer.userId)) };
  });

export const deleteAiModel = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ modelId: z.string().max(80) }))
  .handler(async ({ context, data }) => {
    const { viewer, q } = await viewerFor(context.userId);
    const grokAllowed = await grokAllowedFor(q, viewer.userId);
    await deleteModel(q, viewer, data.modelId, grokAllowed).catch(friendly);
    return { models: await listModels(q, viewer, grokAllowed) };
  });

/** Owner toggle: Let chat make images and video (experimental). Per company, off by default. */
export const saveChatStudio = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ enabled: z.boolean() }))
  .handler(async ({ context, data }) => {
    const { viewer, q } = await viewerFor(context.userId);
    if (!canChangeChatStudio(viewer)) throw new Error(CHAT_STUDIO_OWNER_ONLY);
    if (data.enabled && (await shopIsDemo(q, viewer.shopId))) throw new Error(DEMO_AI_CAPS_LOCKED);
    const before = await readChatStudio(q, viewer.shopId);
    await q(
      `insert into ai_caps (shop_id, chat_studio, updated_by, updated_at)
       values ($1, $2, $3, now())
       on conflict (shop_id) do update set chat_studio = excluded.chat_studio, updated_by = excluded.updated_by, updated_at = now()`,
      [viewer.shopId, data.enabled, viewer.userId],
    );
    if (before !== data.enabled) {
      const { noteChange } = await import("@/lib/changelog");
      await noteChange(
        viewer.userId,
        "ai",
        data.enabled ? "{who} let chat make images and video (experimental)." : "{who} turned off making images and video from chat.",
      );
    }
    return { enabled: data.enabled };
  });

export const saveAiCaps = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(
    z.object({
      userDailyRequests: z.number().int(),
      shopDailyRequests: z.number().int(),
      userDailyTokens: z.number().int().nullable(),
      shopDailyTokens: z.number().int().nullable(),
    }),
  )
  .handler(async ({ context, data }) => {
    const { viewer, q } = await viewerFor(context.userId);
    if (!canManageAi(viewer)) throw new Error("Only an owner or admin can change Local AI.");
    if (await shopIsDemo(q, viewer.shopId)) throw new Error(DEMO_AI_CAPS_LOCKED);
    return saveCaps(q, viewer, data).catch(friendly);
  });

export const getAiAudit = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const { viewer, q } = await viewerFor(context.userId);
    const [rows, grok] = await Promise.all([
      listAudit(q, viewer).catch(friendly),
      loadGrokUsage(q, viewer.shopId),
    ]);
    return { rows, grok };
  });

export const getGrokSettings = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const { assertScreen } = await import("@/lib/module-access");
    await assertScreen(context.userId, 790);
    const { viewer, q } = await viewerFor(context.userId);
    const canChange = await grokAllowedFor(q, viewer.userId);
    if (!canChange && !canManageAi(viewer)) throw new Error("Only an owner or admin can open Grok settings.");
    const { grokRuntimeConfig } = await import("@/lib/grok.server");
    const cfg = grokRuntimeConfig();
    const admin = await readGrokAdmin(q, viewer).catch(friendly);
    return {
      ...admin,
      canChange,
      catalog: cfg.allowedModelIds,
      keyConfigured: cfg.keyConfigured,
      termsUrl: XAI_TERMS_URL,
      aupUrl: XAI_AUP_URL,
    };
  });

export const saveGrokSettings = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(
    z.object({
      enabled: z.boolean(),
      acknowledged: z.boolean(),
      modelIds: z.array(z.string().max(80)).max(20),
      monthlyCap: z.number().int().nullable(),
      grantId: z.string().max(80).optional(),
    }),
  )
  .handler(async ({ context, data }) => {
    const { assertScreen } = await import("@/lib/module-access");
    await assertScreen(context.userId, 790);
    const { viewer, q } = await viewerFor(context.userId);
    if (!(await grokAllowedFor(q, viewer.userId))) throw new Error(GROK_OWNER_ONLY);
    if (data.enabled && (await shopIsDemo(q, viewer.shopId))) throw new Error("A demo company cannot turn on Grok.");
    const { grokRuntimeConfig } = await import("@/lib/grok.server");
    const cfg = grokRuntimeConfig();
    const before = await readGrokAdmin(q, viewer).catch(friendly);
    const turningOn = data.enabled && !before.enabled;
    if (turningOn && !data.acknowledged) throw new Error("Acknowledge xAI's terms before turning Grok on.");
    const { inShopTransaction } = await import("@/lib/shop-tx");
    const { commitMajorStep } = await import("@/lib/auth/mfa-methods-core");
    await inShopTransaction(async (tx) => {
      await tx(`select set_config('crok.shop_id', $1, true), set_config('crok.user_id', $2, true)`, [viewer.shopId, viewer.userId]);
      const write = () => saveGrokShop(tx, viewer, data, cfg.allowedModelIds);
      if (turningOn) {
        await commitMajorStep(tx, viewer.userId, "ai.grok", data.grantId ?? "", process.env, viewer.shopId, write);
      } else {
        await write();
      }
    }).catch(friendly);
    const admin = await readGrokAdmin(q, viewer).catch(friendly);
    const { noteChange } = await import("@/lib/changelog");
    if (before.enabled !== admin.enabled) {
      await noteChange(
        viewer.userId,
        "grok",
        admin.enabled ? "{who} turned Grok on for this company." : "{who} turned Grok off for this company.",
      );
    }
    if (before.modelIds.join("\n") !== admin.modelIds.join("\n")) {
      await noteChange(viewer.userId, "grok", "{who} changed which Grok models this company may use.");
    }
    if (before.monthlyCap !== admin.monthlyCap) await noteChange(viewer.userId, "grok", "{who} changed the Grok monthly token cap.");
    const { grokRuntimeConfig: again } = await import("@/lib/grok.server");
    const next = again();
    return { ...admin, canChange: true, catalog: next.allowedModelIds, keyConfigured: next.keyConfigured };
  });
