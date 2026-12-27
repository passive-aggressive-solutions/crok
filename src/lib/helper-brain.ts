/**
 * Local answers for the crok helper. The shop model stays on this server,
 * and the append-only access log records the model and tool names, never the question.
 * A shop backup request writes a marker for the host job. It does not restore or delete.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { shopAccessFor, shopIdFor } from "@/lib/access";
import { EMBED_MODEL, assertEmbedder, noteAccess } from "@/lib/ai-docs-core";
import { canManageAi, isEmbeddingModel, normModel, type AiViewer } from "@/lib/ai-chat-core";
import { chunkText, stripIndexedText, vecLiteral, vecParse } from "@/lib/ai-extract";
import { newGuardCanary, screenModelAnswer } from "@/lib/ai-guard";
import { aiShopQuery } from "@/lib/ai-scope";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql, withTransaction } from "@/lib/db";
import { BUNDLED_HELP_DOCS } from "@/lib/help/product-doc-text";
import { HELP_CHUNKS_PER_DOC, HELP_DOCS, withBundledHelp } from "@/lib/help/product-docs";
import { SCREEN_HELP } from "@/lib/help/screen-help";
import type { HelpBody } from "@/lib/help/screen-help-types";
import type { HelperBackend } from "@/lib/helper-brain-core";
import {
  CAP_MESSAGE,
  WRITE_REFUSAL,
  buildHelperPrompt,
  chunkVisible,
  helperLog,
  isWriteRequest,
  lookupNeedle,
  modelFailureEvent,
  plannedTools,
  readEstimateHits,
  readJobHits,
  retrieveKnowledge,
  whereSetting,
  completeModalix,
  embeddingsOnRefresh,
  helperAttemptOrder,
  helperBackend,
  helperLlmModel,
  helperReady,
  modalixConfigured,
  resolveHelperModel,
  runHelperBackends,
  compactHelperPrompt,
  type HelperTool,
  type KnowledgeChunk,
  type LookupHit,
} from "@/lib/helper-brain-core";
import { runBackupAsk } from "@/lib/helper-backup";
import { standingAnswer } from "@/lib/merit";
import { BACKUP_HELPER_KNOWLEDGE } from "@/lib/helper-backup-core";
import { canViewJobs, type ShopScope } from "@/lib/job-guard-core";
import { noteChange } from "@/lib/changelog";
import { shopUserIds } from "@/lib/approvals-settings";
import { GpuFairnessError, demoChatLane, prepareChatGpu, reserveDemoGpu } from "@/lib/gpu-fairness";
import { ollamaBaseUrl, ollamaChatStream, ollamaRequest, setOllamaGpuHold } from "@/lib/ollama";

async function armGpuHold(): Promise<void> {
  const { holdGpuLease } = await import("@/lib/gpu-lease-hold");
  setOllamaGpuHold(holdGpuLease);
  const { armLabGpuPause } = await import("@/lib/lab-gpu-hold");
  armLabGpuPause();
}
import { SCREENS, canOpenScreen } from "@/lib/screens";
import type { Query } from "@/lib/document-shop";

const NDJSON = {
  "content-type": "application/x-ndjson; charset=utf-8",
  "cache-control": "no-store",
  "x-accel-buffering": "no",
};

type AskEvent =
  | { type: "delta"; text: string }
  | { type: "replace"; text: string }
  | { type: "fallback" }
  | { type: "refused"; text: string }
  | { type: "confirm"; text: string; kind: "shop-backup" }
  | { type: "error"; text: string }
  | { type: "done" };

function ndjson(events: AskEvent[]): Response {
  return new Response(events.map((event) => JSON.stringify(event)).join("\n") + "\n", { headers: NDJSON });
}

function viewerOf(userId: string, shopId: string, me: Awaited<ReturnType<typeof shopAccessFor>>): AiViewer {
  return { shopId, userId, role: me.role, isOwner: me.isOwner, isDeveloper: me.isDeveloper };
}

function helpBits(body: HelpBody): string {
  return [
    body.purpose,
    body.greeting ?? "",
    ...body.noob.steps.map((step) => step.text),
    ...Object.values(body.noob.fields ?? {}),
    body.noob.done ?? "",
    ...body.novice.tips.map((tip) => tip.text),
    ...body.expert.tips.map((tip) => tip.text),
    ...(body.expert.shortcuts ?? []).map((row) => `${row.keys} ${row.does}`),
  ]
    .filter(Boolean)
    .join("\n")
    .slice(0, 2000);
}

function audienceFor(name: string): "any" | "owner" {
  return /self-host|ci-self|local-ai|coder|virus|app-role|pipeline/i.test(name) ? "owner" : "any";
}

/** Product docs and screen help. Not customer files. */
export function helperCorpus(): KnowledgeChunk[] {
  const chunks: KnowledgeChunk[] = [];
  const dir = join(process.cwd(), "docs");
  let names: string[] = [];
  try {
    names = readdirSync(dir).filter((name) => name.endsWith(".md"));
  } catch {
    names = [];
  }
  const preferred = new Set(HELP_DOCS.map((doc) => doc.file));
  const ordered = [...names.filter((name) => preferred.has(name)), ...names.filter((name) => !preferred.has(name))];
  for (const name of ordered) {
    let raw = "";
    try {
      raw = readFileSync(join(dir, name), "utf8");
    } catch {
      continue;
    }
    const text = stripIndexedText(raw);
    const parts = chunkText(text).slice(0, HELP_CHUNKS_PER_DOC);
    for (const part of parts) {
      chunks.push({
        source: "doc",
        sourceKey: name,
        title: name.replace(/\.md$/, ""),
        body: part.text,
        screenId: "",
        audience: audienceFor(name),
      });
    }
  }
  for (const [screenId, entry] of Object.entries(SCREEN_HELP)) {
    const screen = SCREENS.find((row) => row.id === screenId);
    const bodies: { key: string; body: HelpBody }[] = [{ key: screenId, body: entry }];
    for (const [pane, body] of Object.entries(entry.panes ?? {})) bodies.push({ key: `${screenId}:${pane}`, body });
    for (const item of bodies) {
      chunks.push({
        source: "screen",
        sourceKey: item.key,
        title: screen?.label ?? screenId,
        body: helpBits(item.body),
        screenId,
        audience: "any",
      });
    }
  }
  chunks.push({
    source: "doc",
    sourceKey: "backup-routine",
    title: "Backups",
    body: BACKUP_HELPER_KNOWLEDGE,
    screenId: "",
    audience: "owner",
  });
  return withBundledHelp(chunks, BUNDLED_HELP_DOCS).filter((chunk) => chunk.body.trim());
}

async function enabledChatModels(q: Query, shopId: string): Promise<string[]> {
  const rows = await q<{ model_id: string }>(
    `select model_id from ai_models where shop_id = $1 and enabled and backend <> 'grok' order by is_default desc, display_name, model_id`,
    [shopId],
  );
  const out: string[] = [];
  for (const row of rows) {
    const id = normModel(row.model_id);
    if (!id || isEmbeddingModel(id) || out.includes(id)) continue;
    out.push(id);
  }
  return out;
}

async function savedHelperSettings(q: Query, shopId: string): Promise<{ modelId: string; backend: HelperBackend }> {
  const rows = await q<{ model_id: string; backend: string | null }>(
    `select model_id, backend from helper_settings where shop_id = $1`,
    [shopId],
  );
  return { modelId: rows[0]?.model_id ?? "", backend: helperBackend(rows[0]?.backend, llmEnv()) };
}

function llmEnv(): Record<string, string | undefined> {
  return {
    HELPER_LLM_URL: process.env.HELPER_LLM_URL,
    HELPER_LLM_MODEL: process.env.HELPER_LLM_MODEL,
    HELPER_LLM_TOKEN: process.env.HELPER_LLM_TOKEN,
    HELPER_LLM_CA: process.env.HELPER_LLM_CA,
    EDGEKIT_VLM_URL: process.env.EDGEKIT_VLM_URL,
    OLLAMA_URL: process.env.OLLAMA_URL,
    LOCAL_AI_URL: process.env.LOCAL_AI_URL,
  };
}

async function helperModelFor(q: Query, shopId: string): Promise<string> {
  const [choices, saved] = await Promise.all([enabledChatModels(q, shopId), savedHelperSettings(q, shopId)]);
  return resolveHelperModel(choices, saved.modelId, helperLlmModel(llmEnv()));
}

async function loadKnowledge(q: Query): Promise<KnowledgeChunk[]> {
  const rows = await q<{
    id: number;
    source: "doc" | "screen";
    source_key: string;
    title: string;
    body: string;
    screen_id: string;
    audience: "any" | "owner";
    embedding: unknown;
  }>(
    `select id, source, source_key, title, body, screen_id, audience, embedding from helper_knowledge`,
  );
  if (!rows.length) return helperCorpus();
  return rows.map((row) => ({
    id: Number(row.id),
    source: row.source,
    sourceKey: row.source_key,
    title: row.title,
    body: row.body,
    screenId: row.screen_id,
    audience: row.audience,
    embedding: vecParse(row.embedding),
  }));
}

function chunkIdsOf(chunks: { id?: number }[]): number[] {
  const ids: number[] = [];
  for (const chunk of chunks) {
    if (chunk.id != null && chunk.id > 0) ids.push(chunk.id);
  }
  return ids;
}

async function settle(
  q: Query,
  shopId: string,
  auditId: number,
  outcome: "ok" | "error" | "busy",
  counts?: { prompt?: number | null; completion?: number | null; promptNs?: number | null; evalNs?: number | null },
): Promise<void> {
  if (outcome === "ok") {
    await q(
      `update ai_audit set outcome = 'ok', prompt_tokens = $3, completion_tokens = $4,
         prompt_eval_duration_ns = $5, eval_duration_ns = $6, feature = 'helper'
       where id = $1 and shop_id = $2 and outcome = 'held'`,
      [auditId, shopId, counts?.prompt ?? null, counts?.completion ?? null, counts?.promptNs ?? null, counts?.evalNs ?? null],
    );
    return;
  }
  await q(`update ai_audit set outcome = $3 where id = $1 and shop_id = $2 and outcome = 'held'`, [auditId, shopId, outcome]);
}

export const getHelperReady = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<{ ready: boolean }> => {
    const shopId = await shopIdFor(context.userId);
    const q = aiShopQuery(shopId, context.userId);
    const [saved, model] = await Promise.all([savedHelperSettings(q, shopId), helperModelFor(q, shopId)]);
    const order = helperAttemptOrder(saved.backend, llmEnv());
    return { ready: helperReady({ backend: saved.backend, ollamaModel: model, configured: order.length > 0 }) };
  });

export const getHelperModelSetting = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const me = await shopAccessFor(context.userId);
    const shopId = await shopIdFor(context.userId);
    const viewer = viewerOf(context.userId, shopId, me);
    if (!canManageAi(viewer)) throw new Error("Only an owner or admin can change Local AI.");
    const q = aiShopQuery(shopId, context.userId);
    const env = llmEnv();
    const [choices, saved] = await Promise.all([enabledChatModels(q, shopId), savedHelperSettings(q, shopId)]);
    return {
      saved: saved.modelId,
      using: resolveHelperModel(choices, saved.modelId, helperLlmModel(env)),
      choices,
      backend: saved.backend,
      modalixConfigured: modalixConfigured(env),
    };
  });

export const setHelperModelSetting = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ modelId: z.string().max(80) }).parse(input))
  .handler(async ({ context, data }) => {
    const me = await shopAccessFor(context.userId);
    const shopId = await shopIdFor(context.userId);
    const viewer = viewerOf(context.userId, shopId, me);
    if (!canManageAi(viewer)) throw new Error("Only an owner or admin can change Local AI.");
    const q = aiShopQuery(shopId, context.userId);
    const choices = await enabledChatModels(q, shopId);
    const modelId = data.modelId.trim() ? normModel(data.modelId) : "";
    if (modelId && !choices.includes(modelId)) throw new Error("That model is not turned on for this shop.");
    await q(
      `insert into helper_settings (shop_id, model_id, updated_by, updated_at)
       values ($1, $2, $3, now())
       on conflict (shop_id) do update set model_id = excluded.model_id, updated_by = excluded.updated_by, updated_at = now()`,
      [shopId, modelId, context.userId],
    );
    await noteAccess(q, {
      shopId,
      userId: context.userId,
      action: "model_enable",
      sourceKind: "helper",
      sourceId: modelId || "default",
      modelId: modelId || resolveHelperModel(choices, "", helperLlmModel(llmEnv())),
    });
    const env = llmEnv();
    return {
      saved: modelId,
      using: resolveHelperModel(choices, modelId, helperLlmModel(env)),
      choices,
      backend: (await savedHelperSettings(q, shopId)).backend,
      modalixConfigured: modalixConfigured(env),
    };
  });

export const setHelperBackend = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ backend: z.enum(["modalix", "ollama"]) }).parse(input))
  .handler(async ({ context, data }) => {
    const me = await shopAccessFor(context.userId);
    const shopId = await shopIdFor(context.userId);
    const viewer = viewerOf(context.userId, shopId, me);
    if (!canManageAi(viewer)) throw new Error("Only an owner or admin can change Local AI.");
    if (data.backend === "modalix" && !modalixConfigured(llmEnv())) {
      throw new Error("That helper box is not configured.");
    }
    const q = aiShopQuery(shopId, context.userId);
    await q(
      `insert into helper_settings (shop_id, model_id, backend, updated_by, updated_at)
       values ($1, '', $2, $3, now())
       on conflict (shop_id) do update set backend = excluded.backend, updated_by = excluded.updated_by, updated_at = now()`,
      [shopId, data.backend, context.userId],
    );
    await noteAccess(q, {
      shopId,
      userId: context.userId,
      action: "model_enable",
      sourceKind: "helper",
      sourceId: `backend:${data.backend}`,
      modelId: helperLlmModel(llmEnv()),
    });
    return { backend: data.backend };
  });

export const refreshHelperIndex = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const me = await shopAccessFor(context.userId);
    const shopId = await shopIdFor(context.userId);
    const viewer = viewerOf(context.userId, shopId, me);
    if (!canManageAi(viewer)) throw new Error("Only an owner or admin can change Local AI.");
    const q = aiShopQuery(shopId, context.userId);
    const saved = await savedHelperSettings(q, shopId);
    if (!embeddingsOnRefresh(saved.backend)) {
      throw new Error("Word ranking is on. Index refresh uses the GPU embedder, so it stays off while the helper uses the optional box.");
    }
    if (!ollamaBaseUrl(process.env)) throw new Error("The local embedder is not configured. Written hints still work.");
    await armGpuHold();
    assertEmbedder(EMBED_MODEL);
    const lane = await demoChatLane(q, shopId);
    try {
      await reserveDemoGpu(q, shopId, "index");
    } catch (err) {
      if (err instanceof GpuFairnessError) throw new Error(err.message);
      throw err;
    }
    const corpus = helperCorpus().slice(0, 120);
    const vectors: number[][] = [];
    for (let i = 0; i < corpus.length; i += 16) {
      const batch = corpus.slice(i, i + 16);
      const data = (await ollamaRequest("/api/embed", { model: EMBED_MODEL, input: batch.map((chunk) => chunk.body) }, { lane })) as {
        embeddings?: number[][];
      };
      if (!data.embeddings || data.embeddings.length !== batch.length) {
        throw new Error("The local embedder did not return a vector. Written hints still work.");
      }
      vectors.push(...data.embeddings);
    }
    const sql = await getSql();
    await withTransaction(async (tx) => {
      await tx.query(`delete from helper_knowledge`);
      for (let i = 0; i < corpus.length; i += 1) {
        const chunk = corpus[i]!;
        const screen = SCREENS.find((row) => row.id === chunk.screenId);
        await tx.query(
          `insert into helper_knowledge (source, source_key, chunk_no, title, body, screen_id, screen_no, audience, embedding)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9::double precision[])`,
          [chunk.source, chunk.sourceKey, i, chunk.title, chunk.body, chunk.screenId, screen?.no ?? 0, chunk.audience, vecLiteral(vectors[i] ?? [])],
        );
      }
    });
    await noteAccess(q, {
      shopId,
      userId: context.userId,
      action: "index_setting",
      sourceKind: "helper",
      sourceId: "refresh",
      modelId: EMBED_MODEL,
    });
    return { chunks: corpus.length };
  });

export async function streamHelperAsk(userId: string, body: unknown, signal: AbortSignal): Promise<Response> {
  const parsed = z
    .object({
      text: z.string().min(1).max(500),
      screenId: z.string().max(80).optional(),
      confirm: z.literal("shop-backup").optional(),
    })
    .safeParse(body);
  if (!parsed.success) return Response.json({ error: "Ask in a short question." }, { status: 400 });
  const text = parsed.data.text.trim();
  const screenId = (parsed.data.screenId ?? "").replace(/[^a-z0-9:-]/gi, "").slice(0, 40);
  const me = await shopAccessFor(userId);
  const shopId = await shopIdFor(userId);
  const q = aiShopQuery(shopId, userId);
  const viewer = viewerOf(userId, shopId, me);
  const openScreens = new Set(
    SCREENS.filter((screen) =>
      canOpenScreen(
        {
          isOwner: me.isOwner,
          isDeveloper: me.isDeveloper,
          access: me.access,
          grants: me.grants,
          installOps: me.installOps,
          role: me.role,
        },
        screen,
      ),
    ).map((screen) => screen.id),
  );
  const owner = canManageAi(viewer);

  if (isWriteRequest(text)) {
    await noteAccess(q, {
      shopId,
      userId,
      action: "query",
      sourceKind: "helper",
      sourceId: helperLog({ model: "", tools: [], screenId, question: text }).sourceId.replace("none", "refused"),
      modelId: "",
    });
    return ndjson([{ type: "refused", text: WRITE_REFUSAL }]);
  }

  const backup = await runBackupAsk({
    text,
    confirm: parsed.data.confirm === "shop-backup",
    operator: owner,
    userSlug: userId,
    note: (sentence) => noteChange(userId, "backup", sentence),
  });
  if (backup) {
    await noteAccess(q, {
      shopId,
      userId,
      action: "query",
      sourceKind: "helper",
      sourceId: backup.sourceId,
      modelId: "",
    });
    if (backup.type === "confirm") return ndjson([{ type: "confirm", text: backup.text, kind: "shop-backup" }]);
    if (backup.type === "refused") return ndjson([{ type: "refused", text: backup.text }]);
    return ndjson([{ type: "replace", text: backup.text }, { type: "done" }]);
  }

  const wiki = await standingAnswer(shopId, userId, screenId, text).catch(() => null);
  if (wiki) {
    await noteAccess(q, { shopId, userId, action: "query", sourceKind: "helper", sourceId: "helper:wiki", modelId: "" });
    return ndjson([{ type: "replace", text: wiki }, { type: "done" }]);
  }

  const env = llmEnv();
  const saved = await savedHelperSettings(q, shopId);
  const order = helperAttemptOrder(saved.backend, env);
  const gatewayModel = await helperModelFor(q, shopId);
  const primary = order[0];
  const model = primary === "modalix" ? helperLlmModel(env) : gatewayModel;
  if (!primary || !model || !helperReady({ backend: primary, ollamaModel: gatewayModel, configured: order.length > 0 })) {
    await noteAccess(q, { shopId, userId, action: "query", sourceKind: "helper", sourceId: "helper:fallback", modelId: "" });
    return ndjson([{ type: "fallback" }]);
  }

  const held = await q<{ id: number | string | null }>(`select ai_reserve_request($1, $2, $3::uuid, $4) as id`, [
    shopId,
    userId,
    null,
    model,
  ]);
  const auditId = held[0]?.id == null ? null : Number(held[0].id);
  if (auditId == null || !Number.isFinite(auditId)) {
    await q(`insert into ai_audit (shop_id, user_id, thread_id, model_id, outcome) values ($1, $2, null, $3, 'capped')`, [
      shopId,
      userId,
      model,
    ]);
    await noteAccess(q, { shopId, userId, action: "query", sourceKind: "helper", sourceId: "helper:capped", modelId: model });
    return ndjson([{ type: "error", text: CAP_MESSAGE }]);
  }

  const sql = await getSql();
  const plain: Query = (statement, params) => sql.query(statement, params);
  const scope: ShopScope = { shopId, users: await shopUserIds(plain, { shopId, userId }), bypass: false };
  const wanted = plannedTools(text).filter((tool) => toolAllowed(tool, me, openScreens));
  const lookups: LookupHit[] = [];
  const needle = lookupNeedle(text);
  if (wanted.includes("find_job")) {
    const lines = await readJobHits(plain, scope, needle).catch(() => []);
    lookups.push({ tool: "find_job", lines });
  }
  if (wanted.includes("estimate_status")) {
    const lines = await readEstimateHits(plain, scope, needle).catch(() => []);
    lookups.push({ tool: "estimate_status", lines });
  }
  if (wanted.includes("where_setting")) {
    lookups.push({ tool: "where_setting", lines: whereSetting(text, openScreens) });
  }
  const used = lookups.filter((hit) => hit.lines.length).map((hit) => hit.tool);
  const log = helperLog({ model, tools: used, screenId, question: text });
  const knowledge = (await loadKnowledge(q).catch(() => helperCorpus())).filter((chunk) =>
    chunkVisible(chunk, { openScreens, owner }),
  );
  const picked = retrieveKnowledge(text, knowledge, null, primary === "modalix" ? 3 : 4);
  await noteAccess(q, {
    shopId,
    userId,
    action: "query",
    sourceKind: "helper",
    sourceId: log.sourceId,
    modelId: model,
    chunkIds: chunkIdsOf(picked),
  });
  if (picked.length) {
    await noteAccess(q, {
      shopId,
      userId,
      action: "retrieve",
      sourceKind: "helper",
      sourceId: log.sourceId,
      modelId: model,
      chunkIds: chunkIdsOf(picked),
    });
  }

  const screen = SCREENS.find((row) => row.id === screenId);
  const canary = newGuardCanary();
  const compact = compactHelperPrompt({
    role: me.role,
    screenLabel: screen?.label ?? "This screen",
    openLabels: SCREENS.filter((row) => openScreens.has(row.id)).map((row) => row.label),
    chunks: picked,
    lookups,
    question: text,
  });
  const gatewayPrompt = buildHelperPrompt({
    role: me.role,
    screenLabel: screen?.label ?? "This screen",
    openLabels: SCREENS.filter((row) => openScreens.has(row.id)).map((row) => row.label),
    chunks: picked,
    lookups,
    question: text,
    canary,
  });
  const modalixMessages = [
    { role: "system", content: compact.system },
    { role: "user", content: compact.user },
  ];

  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      const emit = (event: AskEvent) => {
        try {
          controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
        } catch {
          /* The watcher went away. The model call still settles. */
        }
      };
      let full = "";
      try {
        const done = await runHelperBackends(
          order,
          async (backend) => {
            if (backend === "modalix") {
              return {
                content: await completeModalix({
                  env,
                  messages: modalixMessages,
                  signal,
                  onDelta: (delta) => {
                    full += delta;
                    emit({ type: "delta", text: delta });
                  },
                }),
                promptTokens: null,
                completionTokens: null,
                promptEvalDurationNs: null,
                evalDurationNs: null,
              };
            }
            await armGpuHold();
            return ollamaChatStream(
              "/api/chat",
              { model: gatewayModel, messages: [{ role: "user", content: gatewayPrompt }] },
              (delta) => {
                full += delta;
                emit({ type: "delta", text: delta });
              },
              {
                signal,
                userId,
                prepare: () => prepareChatGpu(q, shopId, userId),
              },
            );
          },
          () => full.length > 0,
        );
        const screened = screenModelAnswer(done.content || full, {
          sources: picked.map((chunk) => chunk.body),
          question: text,
          canary,
        });
        if (!screened.trim()) {
          await settle(q, shopId, auditId, "error");
          emit({ type: "fallback" });
        } else {
          if (screened !== (done.content || full)) emit({ type: "replace", text: screened });
          await settle(q, shopId, auditId, "ok", {
            prompt: done.promptTokens,
            completion: done.completionTokens,
            promptNs: done.promptEvalDurationNs,
            evalNs: done.evalDurationNs,
          });
          emit({ type: "done" });
        }
      } catch (err) {
        const failure = modelFailureEvent(err);
        const queued = err instanceof Error && (err.name === "AiBusyError" || err.name === "AiUserQueueError" || err.name === "GpuFairnessError");
        await settle(q, shopId, auditId, queued ? "busy" : "error").catch(() => undefined);
        emit(failure);
      } finally {
        try {
          controller.close();
        } catch {
          /* already closed */
        }
      }
    },
  });
  return new Response(stream, { headers: NDJSON });
}

function toolAllowed(
  tool: HelperTool,
  me: Awaited<ReturnType<typeof shopAccessFor>>,
  openScreens: ReadonlySet<string>,
): boolean {
  if (tool === "find_job") {
    return canViewJobs({ role: me.role, isOwner: me.isOwner, isDeveloper: me.isDeveloper, access: me.access });
  }
  if (tool === "estimate_status") {
    return openScreens.has("estimates") || openScreens.has("estimate-desk") || openScreens.has("new-estimate");
  }
  if (tool === "backup_status") return false;
  return true;
}
