/**
 * Local AI chat. Every read of a thread or message is scoped to the signed-in
 * user and their shop. Owner and Admin can edit models and caps and can read
 * the audit, except a shop in demo_company: that shop keeps the fixed demo
 * ceilings and cannot change models or caps. They cannot read message bodies,
 * including their own bypass.
 * Prompts are the conversation only until a caller supplies retrieved excerpts.
 * Message text stays sealed. The audit row does not store it.
 *
 * Generation speed is counts and durations (eval_count, eval_duration, and the
 * prompt_eval pair). Those may sit on the message row and on the usage log.
 * The words stay sealed. The log never receives them.
 */
import {
  averageTokensPerSecond,
  generationSpeed,
  promptFigures,
  visibleGpuError,
  readCount,
  type GenCounts,
  type PromptFigures,
  type SpeedFigures,
} from "./ai-speed.ts";

import { packAnswer, unpackAnswer, type AiCitation, type AnswerStudio } from "./ai-cite.ts";
import { IMAGE_FENCE, modelSeesImages, modelSeesVideo, screenVisionAnswer, VIDEO_FENCE, VIDEO_MODEL_MSG } from "./ai-vision-check.ts";
import { newGuardCanary, screenModelAnswer, type AnswerGuard } from "./ai-guard.ts";
import { volumeRequiredMessage } from "./module-files.ts";
import {
  DEMO_AI_CAPS_LOCKED,
  DEMO_AI_MODEL_LOCKED,
  effectiveDemoChatCaps,
  shopIsDemo,
} from "./demo-ai-caps.ts";
import { GROK_OWNER_FALLBACK, GROK_OWNER_ONLY } from "./grok-owner.ts";

export type Query = <T = Record<string, unknown>>(text: string, params?: unknown[]) => Promise<T[]>;

export type AiViewer = {
  shopId: string;
  userId: string;
  role: string;
  isOwner: boolean;
  isDeveloper: boolean;
};

export class AiChatError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.name = "AiChatError";
    this.status = status;
  }
}

export type AiSealer = {
  seal: (plain: string, context: string) => string;
  open: (sealed: string, context: string) => string;
  /** Null when the stored body should stay as it is. A string replaces that row. */
  reseal?: (sealed: string, context: string) => string | null;
};

export type AiTurn = {
  role: "user" | "assistant";
  content: string;
  images?: string[];
  /** One short clip on this turn. The gateway sees it as a video_url part. */
  videos?: ChatVideoPayload[];
  /** Live citations from an earlier answer. Stripped before the model sees the turn. */
  citations?: AiCitation[];
};

export type ChatImagePayload = { mime: string; base64: string };
export type ChatVideoPayload = { mime: string; base64: string };

/** Ollama messages. A clip becomes an OpenAI video_url part. Text-only turns stay strings. */
export function chatMessagesForGateway(messages: AiTurn[]): Record<string, unknown>[] {
  return messages.map((message) => {
    const videos = message.videos ?? [];
    const row: Record<string, unknown> = { role: message.role };
    if (message.images?.length) row.images = message.images;
    if (!videos.length) {
      row.content = message.content;
      return row;
    }
    const parts: Record<string, unknown>[] = [];
    if (message.content) parts.push({ type: "text", text: message.content });
    for (const video of videos) {
      parts.push({
        type: "video_url",
        video_url: { url: `data:${video.mime};base64,${video.base64}` },
      });
    }
    row.content = parts;
    return row;
  });
}

const TEXT_ONLY_MODEL = "This model reads text only, and no picture-reading model is turned on. Pick a model marked Reads images.";

export type AiCompletion = {
  content: string;
  promptTokens: number | null;
  completionTokens: number | null;
  /** Ollama prompt_eval_duration, nanoseconds. Null when the server did not send it. */
  promptEvalDurationNs?: number | null;
  /** Ollama eval_duration, nanoseconds. Null when the server did not send it. */
  evalDurationNs?: number | null;
  /** xAI usage.total_tokens. Null for a local call. */
  totalTokens?: number | null;
  feature?: "chat" | "helper" | "docs" | "image" | null;
  backend?: "local" | "grok" | null;
  /** Set when a fallback answered with a different model than the one on the chat. */
  servedModel?: string | null;
  /** Shown above the answer. Not model text, so the answer guard does not see it. */
  notice?: string | null;
  /** Studio jobs this answer started. Stored inside the sealed answer. */
  studio?: AnswerStudio[];
};

export type AiComplete = (model: string, messages: AiTurn[], turn?: OpenTurn) => Promise<AiCompletion>;

const NOT_FOUND = "That chat was not found.";

/** Shown when a stored answer cites a document this person can no longer read. */
export const STORED_SOURCE_REMOVED =
  "An earlier answer was removed because a cited document is no longer available to you.";

const LABEL_OK = `(
     %s in ('public', 'internal')
     or (%s = 'cui' and $3::boolean)
     or (%s = 'cui_sp_expt' and $3::boolean and $4::boolean)
     or (%s = 'itar' and $4::boolean)
     or (%s = 'ear' and d.eccn <> '' and d.eccn = any($5::text[]))
   )`;

function labelOk(column: string): string {
  return LABEL_OK.replaceAll("%s", column);
}

function textArray(values: string[]): string {
  if (!values.length) return "{}";
  return `{${values.map((v) => `"${v.replace(/"/g, "")}"`).join(",")}}`;
}

/**
 * Document ids from this list that the person may still read.
 * Null when the library tables are not installed, so a chat-only database
 * keeps the stored answer. The same gates as retrieval: live label, folder,
 * controlled indexing, and clearance.
 */
export async function citedDocumentsAllowed(q: Query, v: AiViewer, ids: number[]): Promise<Set<number> | null> {
  const clean = [...new Set(ids.map((id) => Number(id)).filter((id) => Number.isInteger(id) && id > 0))];
  if (!clean.length) return new Set();
  const present = await q<{ name: string | null }>(`select to_regclass('public.ai_documents')::text as name`);
  if (!present[0]?.name) return null;
  const person = await q<{ us_person: boolean; cui_cleared: boolean }>(
    `select us_person, cui_cleared from ai_person where shop_id = $1 and user_id = $2`,
    [v.shopId, v.userId],
  );
  const grants = await q<{ eccn: string }>(`select eccn from ai_ear_grants where shop_id = $1 and user_id = $2 order by eccn`, [
    v.shopId,
    v.userId,
  ]);
  const rows = await q<{ id: number }>(
    `select d.id
       from ai_documents d
       join ai_folders f on f.shop_id = d.shop_id and f.path = d.folder_path
       join ai_shop_settings s on s.shop_id = d.shop_id
      where d.shop_id = $1
        and d.id in (${clean.join(",")})
        and d.status = 'indexed'
        and d.xero_sourced = false
        and s.indexing_enabled
        and f.indexed
        and (d.acl = 'shop' or d.owner_user_id = $2)
        and (
          s.controlled_indexing
          or (d.classification in ('public', 'internal') and f.classification in ('public', 'internal'))
        )
        and ${labelOk("d.classification")}
        and ${labelOk("f.classification")}`,
    [v.shopId, v.userId, Boolean(person[0]?.cui_cleared), Boolean(person[0]?.us_person), textArray(grants.map((g) => g.eccn))],
  );
  return new Set(rows.map((row) => Number(row.id)));
}
const OVER_LIMIT = "You've reached today's Local AI limit. Ask an owner if you need more.";
const BUSY = "AI is busy, try again shortly";
const TEXT_MAX = 8000;
const HISTORY_MAX = 40;

export const DEFAULT_CAPS = {
  userDailyRequests: 40,
  shopDailyRequests: 400,
  userDailyTokens: null as number | null,
  shopDailyTokens: null as number | null,
};

export type AiCaps = typeof DEFAULT_CAPS;

export function canManageAi(v: Pick<AiViewer, "role" | "isOwner" | "isDeveloper">): boolean {
  if (v.isOwner || v.isDeveloper) return true;
  const role = (v.role || "").trim().toLowerCase();
  return role === "owner" || role === "admin";
}

/** A Grok id has no Ollama tag. A colon would become a local model name. */
export function normGrokModel(raw: string): string {
  const id = raw.trim();
  if (!id || id.includes(":") || id.length > 80) return "";
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(id)) return "";
  return id;
}

/** Gateway style: a bare name means the :latest tag. */
export function normModel(raw: string): string {
  const s = raw.trim();
  if (!/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,79}$/.test(s)) return "";
  return s.includes(":") ? s : `${s}:latest`;
}

/** An empty allowlist means the gateway did not restrict models. */
export function modelOnAllowlist(modelId: string, allowlist: string[]): boolean {
  const id = normModel(modelId);
  if (!id) return false;
  if (allowlist.length === 0) return true;
  return allowlist.some((m) => normModel(m) === id);
}

/** Families and capabilities from Ollama `/api/tags` or `/api/show`, when the gateway has them. */
export type ModelKindInfo = {
  families?: readonly string[] | null;
  capabilities?: readonly string[] | null;
};

export type ModelKindCatalog = Record<string, ModelKindInfo>;

function kindWords(values: readonly string[] | null | undefined): string[] {
  if (!values) return [];
  return values.map((value) => value.trim().toLowerCase()).filter(Boolean);
}

/**
 * Embedding models are not chat models.
 * Capabilities and families win when the gateway or Ollama sent them
 * (`embedding` vs `completion`). Otherwise the name is the check. `my-embedder` is the shop embedder.
 */
export function isEmbeddingModel(modelId: string, info?: ModelKindInfo | null): boolean {
  const caps = kindWords(info?.capabilities);
  if (caps.includes("embedding") && !caps.includes("completion")) return true;
  if (caps.includes("completion")) return false;
  const families = kindWords(info?.families);
  if (families.some((family) => family === "embedding" || /embed/.test(family))) return true;
  return /embed/i.test(modelId);
}

/** Chat models from a known gateway allowlist, in that order, without embedders. */
export function chatModelChoices(allowlist: string[], catalog?: ModelKindCatalog): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of allowlist) {
    const id = normModel(raw);
    if (!id || isEmbeddingModel(id, catalog?.[id]) || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

/** `wait` until the allowlist is known. Free text only when that list is empty. */
export function modelIdField(allowlist: string[] | null | undefined): "wait" | "text" | "select" {
  if (!allowlist) return "wait";
  return allowlist.length === 0 ? "text" : "select";
}

/** A blank display name takes the model id. A typed name is kept, cut at 60. */
export function displayNameForModel(displayName: string, modelId: string): string {
  const typed = displayName.trim();
  if (typed) return typed.slice(0, 60);
  return normModel(modelId).slice(0, 60);
}

/**
 * The model a new chat opens on. The marked default when it is enabled and
 * local, otherwise the first enabled local model in the list (display name,
 * then model id, from listModels).
 */
export function preferredChatModelId(
  models: readonly { modelId: string; enabled: boolean; backend: "local" | "grok"; isDefault?: boolean }[],
): string {
  const local = models.filter((model) => model.enabled && model.backend !== "grok");
  return (local.find((model) => model.isDefault) ?? local[0])?.modelId ?? "";
}

export const CHOOSE_MODEL_ID = "Choose a model id.";
export const ASK_OWNER_FOR_MODEL = "Ask your owner to turn on a model.";

/** Chat tab copy when the shop has no enabled model. Owners get a way to the Models tab. */
export function noEnabledModelsNote(canManage: boolean): { message: string; openModels: boolean } {
  if (canManage) return { message: "No model is turned on.", openModels: true };
  return { message: ASK_OWNER_FOR_MODEL, openModels: false };
}

const NOT_A_CHAT_MODEL = "That model cannot be used for chat.";

function needManage(v: AiViewer) {
  if (!canManageAi(v)) throw new AiChatError("Only an owner or admin can change Local AI.", 403);
}

function bodyContext(v: AiViewer, threadId: string): string {
  return `${v.shopId}:${v.userId}:${threadId}`;
}

export type AiThread = { id: string; title: string; modelId: string; updatedAt: string };
export type AiMessage = {
  id: number;
  role: "user" | "assistant";
  text: string;
  createdAt: string;
  /** Server generation speed. Null on your own lines, and when Ollama sent no duration. */
  speed: SpeedFigures | null;
  /** Prompt eval counts, for a title. Not the reply text. */
  prompt: PromptFigures | null;
  citations?: AiCitation[];
  /** Sealed images on this line. Bytes load only when the owner opens one. */
  images?: { id: number; mime: string }[];
  /** Model that wrote this answer, recorded with the sealed text. */
  servedModel?: string | null;
  /** Backend that wrote this answer. */
  backend?: "local" | "grok" | null;
  /** Studio pictures or videos this answer started. Shown as live cards. */
  studio?: AnswerStudio[];
};
export type AiModel = {
  displayName: string;
  modelId: string;
  enabled: boolean;
  backend: "local" | "grok";
  /** The shop's marked chat default. At most one enabled local model. */
  isDefault: boolean;
  /** Shop average tok/s from the usage log. Only filled for an owner or admin. */
  avgTokensPerSecond: number | null;
  /** True when this model can take an image. Filled on the desk from Ollama, or from the model id. */
  seesImages?: boolean;
  /** True when this model can take a short video. Same vision mark, or a video capability. */
  seesVideo?: boolean;
  /** True when chat may start Studio pictures and video on this model (company switch on, tool-capable id). */
  makesMedia?: boolean;
};
export type AiAuditRow = {
  id: number;
  userId: string;
  threadId: string | null;
  modelId: string;
  promptTokens: number | null;
  completionTokens: number | null;
  totalTokens: number | null;
  feature: string;
  backend: string;
  promptEvalDurationNs: number | null;
  evalDurationNs: number | null;
  outcome: string;
  createdAt: string;
};

function titleContext(shopId: string, userId: string, threadId: string): string {
  return `title:${shopId}:${userId}:${threadId}`;
}

/** Open a sealed title. A leftover plaintext title is sealed on this read. */
async function plainTitle(q: Query, v: AiViewer, threadId: string, stored: string, sealer: AiSealer): Promise<string> {
  const raw = stored.trim();
  if (!raw) return "";
  const ctx = titleContext(v.shopId, v.userId, threadId);
  if (raw.startsWith("a1.")) {
    try {
      return sealer.open(raw, ctx);
    } catch {
      return "";
    }
  }
  try {
    const sealed = sealer.seal(raw, ctx);
    await q(`update ai_threads set title = $1 where id = $2 and shop_id = $3 and user_id = $4 and title = $5`, [
      sealed,
      threadId,
      v.shopId,
      v.userId,
      stored,
    ]);
  } catch {
    /* The next read can seal it. The caller still shows the words to the owner. */
  }
  return raw;
}

export async function listThreads(q: Query, v: AiViewer, sealer: AiSealer): Promise<AiThread[]> {
  const rows = await q<{ id: string; title: string; model_id: string; updated_at: string }>(
    `select id::text, title, model_id, updated_at::text from ai_threads
     where shop_id = $1 and user_id = $2 order by updated_at desc, id desc limit 100`,
    [v.shopId, v.userId],
  );
  const out: AiThread[] = [];
  for (const r of rows) {
    const title = (await plainTitle(q, v, r.id, r.title, sealer)) || "New chat";
    out.push({ id: r.id, title, modelId: r.model_id, updatedAt: r.updated_at });
  }
  return out;
}

export async function createThread(
  q: Query,
  v: AiViewer,
  modelId = "",
  catalog?: ModelKindCatalog,
  grokAllowed = false,
): Promise<AiThread> {
  const requested = modelId.trim();
  const chosen = requested || (await defaultLocalModel(q, v.shopId)) || "";
  const model = chosen ? await enabledModel(q, v, chosen, catalog, grokAllowed) : "";
  const rows = await q<{ id: string; updated_at: string }>(
    `insert into ai_threads (shop_id, user_id, title, model_id) values ($1, $2, '', $3) returning id::text, updated_at::text`,
    [v.shopId, v.userId, model],
  );
  return { id: rows[0].id, title: "New chat", modelId: model, updatedAt: rows[0].updated_at };
}

async function ownThread(q: Query, v: AiViewer, threadId: string): Promise<{ id: string; title: string; model_id: string }> {
  const rows = await q<{ id: string; title: string; model_id: string }>(
    `select id::text, title, model_id from ai_threads where id = $1 and shop_id = $2 and user_id = $3`,
    [threadId, v.shopId, v.userId],
  );
  if (!rows[0]) throw new AiChatError(NOT_FOUND, 404);
  return rows[0];
}

function countsFromRow(row: {
  prompt_tokens: unknown;
  completion_tokens: unknown;
  prompt_eval_duration_ns: unknown;
  eval_duration_ns: unknown;
}): GenCounts {
  return {
    promptTokens: readCount(row.prompt_tokens),
    promptEvalDurationNs: readCount(row.prompt_eval_duration_ns),
    completionTokens: readCount(row.completion_tokens),
    evalDurationNs: readCount(row.eval_duration_ns),
  };
}

export async function getThread(q: Query, v: AiViewer, threadId: string, sealer: AiSealer): Promise<{ thread: AiThread; messages: AiMessage[] }> {
  const thread = await ownThread(q, v, threadId);
  const rows = await q<{
    id: number;
    role: "user" | "assistant";
    body_sealed: string;
    created_at: string;
    prompt_tokens: unknown;
    completion_tokens: unknown;
    prompt_eval_duration_ns: unknown;
    eval_duration_ns: unknown;
  }>(
    `select id, role, body_sealed, created_at::text, prompt_tokens, completion_tokens, prompt_eval_duration_ns, eval_duration_ns
     from ai_messages
     where thread_id = $1 and shop_id = $2 and user_id = $3 order by id`,
    [thread.id, v.shopId, v.userId],
  );
  const ctx = bodyContext(v, thread.id);
  const imageRows = await q<{ id: number; message_id: number; mime: string }>(
    `select id, message_id, mime from ai_message_images
      where thread_id = $1 and shop_id = $2 and user_id = $3 and message_id is not null
      order by id`,
    [thread.id, v.shopId, v.userId],
  );
  const imagesByMessage = new Map<number, { id: number; mime: string }[]>();
  for (const row of imageRows) {
    const list = imagesByMessage.get(Number(row.message_id)) ?? [];
    list.push({ id: Number(row.id), mime: row.mime });
    imagesByMessage.set(Number(row.message_id), list);
  }
  const messages: AiMessage[] = [];
  for (const r of rows) {
    let text = "";
    try {
      text = sealer.open(r.body_sealed, ctx);
    } catch {
      text = "This message could not be opened.";
      messages.push({
        id: Number(r.id),
        role: r.role,
        text,
        createdAt: r.created_at,
        speed: null,
        prompt: null,
        servedModel: null,
        backend: null,
      });
      continue;
    }
    try {
      const next = sealer.reseal?.(r.body_sealed, ctx) ?? null;
      if (next && next !== r.body_sealed) {
        await q(
          `update ai_messages set body_sealed = $1 where id = $2 and thread_id = $3 and shop_id = $4 and user_id = $5`,
          [next, r.id, thread.id, v.shopId, v.userId],
        );
      }
    } catch {
      /* The message still opens. The next read can re-seal it. */
    }
    const unpacked = r.role === "assistant" ? unpackAnswer(text) : { text, citations: [] as AiCitation[], modelId: null, backend: null, studio: [] as AnswerStudio[] };
    const counts = r.role === "assistant" ? countsFromRow(r) : null;
    messages.push({
      id: Number(r.id),
      role: r.role,
      text: unpacked.text,
      createdAt: r.created_at,
      speed: counts ? generationSpeed(counts) : null,
      prompt: counts ? promptFigures(counts) : null,
      citations: unpacked.citations.length ? unpacked.citations : undefined,
      images: imagesByMessage.get(Number(r.id)),
      servedModel: r.role === "assistant" ? unpacked.modelId : null,
      backend: r.role === "assistant" ? unpacked.backend : null,
      ...(unpacked.studio.length ? { studio: unpacked.studio } : {}),
    });
  }
  const cited = [
    ...new Set(messages.flatMap((m) => (m.citations ?? []).map((c) => Number(c.documentId))).filter((id) => Number.isInteger(id) && id > 0)),
  ];
  const allowed = await citedDocumentsAllowed(q, v, cited);
  const visible = allowed
    ? messages.map((m) => {
        if (m.role !== "assistant") return m;
        const sources = (m.citations ?? []).map((c) => Number(c.documentId)).filter((id) => id > 0);
        if (sources.some((id) => !allowed.has(id))) return { ...m, text: STORED_SOURCE_REMOVED, citations: undefined };
        return m;
      })
    : messages;
  return {
    thread: {
      id: thread.id,
      title: (await plainTitle(q, v, thread.id, thread.title, sealer)) || "New chat",
      modelId: thread.model_id,
      updatedAt: "",
    },
    messages: visible,
  };
}

export async function setThreadModel(
  q: Query,
  v: AiViewer,
  threadId: string,
  modelId: string,
  catalog?: ModelKindCatalog,
  grokAllowed = false,
): Promise<void> {
  await ownThread(q, v, threadId);
  const model = await enabledModel(q, v, modelId, catalog, grokAllowed);
  const updated = await q(
    `update ai_threads set model_id = $4, updated_at = now() where id = $1 and shop_id = $2 and user_id = $3 returning id`,
    [threadId, v.shopId, v.userId, model],
  );
  if (!updated[0]) throw new AiChatError(NOT_FOUND, 404);
}

export async function deleteThread(q: Query, v: AiViewer, threadId: string): Promise<void> {
  const gone = await q(
    `delete from ai_threads where id = $1 and shop_id = $2 and user_id = $3 returning id`,
    [threadId, v.shopId, v.userId],
  );
  if (!gone[0]) throw new AiChatError(NOT_FOUND, 404);
}

async function shopGrokEnabled(q: Query, shopId: string): Promise<boolean> {
  const rows = await q<{ enabled: boolean }>(`select enabled from ai_grok where shop_id = $1`, [shopId]);
  return rows[0]?.enabled === true;
}

/** Marked default when that row is enabled and local, otherwise the first enabled local model by name. */
export async function defaultLocalModel(q: Query, shopId: string): Promise<string | null> {
  const rows = await q<{ model_id: string }>(
    `select model_id from ai_models where shop_id = $1 and enabled and backend <> 'grok' order by is_default desc, display_name, model_id limit 1`,
    [shopId],
  );
  return rows[0]?.model_id ?? null;
}

async function firstEnabledLocal(q: Query, shopId: string): Promise<string | null> {
  return defaultLocalModel(q, shopId);
}

async function enabledModel(
  q: Query,
  v: AiViewer,
  modelId: string,
  catalog: ModelKindCatalog | undefined,
  grokAllowed: boolean,
): Promise<string> {
  const localId = normModel(modelId);
  const grokId = normGrokModel(modelId);
  if (!localId && !grokId) throw new AiChatError("Pick a model.");
  const rows = await q<{ model_id: string; backend: string }>(
    `select model_id, backend from ai_models where shop_id = $1 and enabled and (model_id = $2 or model_id = $3)`,
    [v.shopId, localId, grokId],
  );
  const grok = grokId ? rows.find((row) => row.backend === "grok" && row.model_id === grokId) : undefined;
  const local = localId ? rows.find((row) => row.backend !== "grok" && row.model_id === localId) : undefined;
  const row = grok ?? local;
  if (!row) throw new AiChatError("That model is off. Pick another.");
  if (row.backend === "grok") {
    if (!grokAllowed) throw new AiChatError(GROK_OWNER_ONLY, 403);
    if (!(await shopGrokEnabled(q, v.shopId))) throw new AiChatError("Grok is off for this company. Pick a local model.");
    return row.model_id;
  }
  if (isEmbeddingModel(row.model_id, catalog?.[row.model_id])) throw new AiChatError(NOT_A_CHAT_MODEL);
  return row.model_id;
}

export async function listModels(q: Query, v: AiViewer, grokAllowed = false): Promise<AiModel[]> {
  const grokOn = await shopGrokEnabled(q, v.shopId);
  const rows = await q<{ display_name: string; model_id: string; enabled: boolean; backend: string; is_default: boolean }>(
    `select display_name, model_id, enabled, backend, is_default from ai_models where shop_id = $1 order by display_name, model_id`,
    [v.shopId],
  );
  const speeds = canManageAi(v) ? await modelSpeedAverages(q, v.shopId) : new Map<string, number>();
  return rows
    .filter((row) => (row.backend === "grok" ? grokOn && grokAllowed : true))
    .filter((row) => canManageAi(v) || row.enabled)
    .map((r) => ({
      displayName: r.display_name,
      modelId: r.model_id,
      enabled: r.enabled,
      backend: r.backend === "grok" ? "grok" : "local",
      isDefault: r.is_default === true && r.enabled && r.backend !== "grok",
      avgTokensPerSecond: canManageAi(v) ? (speeds.get(r.model_id) ?? null) : null,
    }));
}

/** Weighted tok/s per model from the usage log. Counts only. No message text. */
async function modelSpeedAverages(q: Query, shopId: string): Promise<Map<string, number>> {
  const rows = await q<{ model_id: string; tokens: unknown; ns: unknown }>(
    `select model_id,
            coalesce(sum(completion_tokens), 0)::text as tokens,
            coalesce(sum(eval_duration_ns), 0)::text as ns
     from ai_audit
     where shop_id = $1 and outcome = 'ok'
       and completion_tokens is not null
       and eval_duration_ns is not null
       and eval_duration_ns > 0
     group by model_id`,
    [shopId],
  );
  const out = new Map<string, number>();
  for (const row of rows) {
    const avg = averageTokensPerSecond(readCount(row.tokens), readCount(row.ns));
    if (avg != null) out.set(row.model_id, avg);
  }
  return out;
}

export async function saveModel(
  q: Query,
  v: AiViewer,
  input: { displayName: string; modelId: string; enabled: boolean },
  allowlist: string[],
  info?: ModelKindInfo | null,
): Promise<void> {
  needManage(v);
  if (await shopIsDemo(q, v.shopId)) throw new AiChatError(DEMO_AI_MODEL_LOCKED, 403);
  const typedName = input.displayName.trim();
  if (typedName.length > 60) throw new AiChatError("Name the model in 60 characters or fewer.");
  if (!input.modelId.trim()) throw new AiChatError(CHOOSE_MODEL_ID);
  const modelId = normModel(input.modelId);
  if (!modelId) throw new AiChatError("That model id is not a name the gateway can take.");
  const displayName = displayNameForModel(typedName, modelId);
  if (!modelOnAllowlist(modelId, allowlist)) throw new AiChatError("That model is not on the GPU gateway allowlist.");
  if (input.enabled && isEmbeddingModel(modelId, info)) throw new AiChatError(NOT_A_CHAT_MODEL);
  await q(
    `insert into ai_models (shop_id, display_name, model_id, enabled, updated_by, updated_at)
     values ($1, $2, $3, $4, $5, now())
     on conflict (shop_id, model_id) do update set
       display_name = excluded.display_name,
       enabled = excluded.enabled,
       is_default = case when excluded.enabled then ai_models.is_default else false end,
       updated_by = excluded.updated_by,
       updated_at = now()`,
    [v.shopId, displayName, modelId, input.enabled, v.userId],
  );
}

const MODEL_NOT_SAVED = "That model is not saved.";

async function savedModelRow(
  q: Query,
  shopId: string,
  modelId: string,
): Promise<{ model_id: string; enabled: boolean; backend: string } | null> {
  const localId = normModel(modelId);
  const grokId = normGrokModel(modelId);
  if (!localId && !grokId) return null;
  const rows = await q<{ model_id: string; enabled: boolean; backend: string }>(
    `select model_id, enabled, backend from ai_models where shop_id = $1 and (model_id = $2 or model_id = $3)`,
    [shopId, localId, grokId],
  );
  return rows[0] ?? null;
}

function knownModelId(modelId: string): boolean {
  return Boolean(normModel(modelId) || normGrokModel(modelId));
}

/** Rename one saved model. A blank name stores the model id. Owner or admin. The usage log is not a model-change audit, so the row's updated_by is the record, same as save and delete. */
export async function renameModel(q: Query, v: AiViewer, modelId: string, displayName: string): Promise<void> {
  needManage(v);
  if (await shopIsDemo(q, v.shopId)) throw new AiChatError(DEMO_AI_MODEL_LOCKED, 403);
  const typed = displayName.trim();
  if (typed.length > 60) throw new AiChatError("Name the model in 60 characters or fewer.");
  if (!knownModelId(modelId)) throw new AiChatError("That model id is not a name the gateway can take.");
  const row = await savedModelRow(q, v.shopId, modelId);
  if (!row) throw new AiChatError(MODEL_NOT_SAVED, 404);
  const name = displayNameForModel(typed, row.model_id);
  await q(
    `update ai_models set display_name = $3, updated_by = $4, updated_at = now() where shop_id = $1 and model_id = $2`,
    [v.shopId, row.model_id, name, v.userId],
  );
}

/** Mark one enabled local model as the shop default. Clears any other mark in this shop. */
export async function setDefaultModel(q: Query, v: AiViewer, modelId: string): Promise<void> {
  needManage(v);
  if (await shopIsDemo(q, v.shopId)) throw new AiChatError(DEMO_AI_MODEL_LOCKED, 403);
  if (!knownModelId(modelId)) throw new AiChatError("That model id is not a name the gateway can take.");
  const row = await savedModelRow(q, v.shopId, modelId);
  if (!row) throw new AiChatError(MODEL_NOT_SAVED, 404);
  if (row.backend === "grok") throw new AiChatError("A Grok model cannot be the shop default.");
  if (!row.enabled) throw new AiChatError("Turn the model on before it can be the default.");
  await q(
    `update ai_models set is_default = false, updated_by = $2, updated_at = now()
      where shop_id = $1 and is_default and model_id <> $3`,
    [v.shopId, v.userId, row.model_id],
  );
  const set = await q<{ model_id: string }>(
    `update ai_models set is_default = true, updated_by = $3, updated_at = now()
      where shop_id = $1 and model_id = $2 and enabled and backend <> 'grok'
      returning model_id`,
    [v.shopId, row.model_id, v.userId],
  );
  if (!set[0]) throw new AiChatError(MODEL_NOT_SAVED, 404);
}

export async function deleteModel(q: Query, v: AiViewer, modelId: string, grokAllowed = false): Promise<void> {
  needManage(v);
  const localId = normModel(modelId);
  const grokId = normGrokModel(modelId);
  if (!localId && !grokId) throw new AiChatError("That model id is not a name the gateway can take.");
  if (grokId && !grokAllowed) {
    const grokRows = await q<{ model_id: string }>(
      `select model_id from ai_models where shop_id = $1 and model_id = $2 and backend = 'grok'`,
      [v.shopId, grokId],
    );
    if (grokRows[0]) throw new AiChatError(GROK_OWNER_ONLY, 403);
  }
  await q(`delete from ai_models where shop_id = $1 and (model_id = $2 or model_id = $3)`, [v.shopId, localId, grokId]);
}

function num(v: unknown, fallback = 0): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

export async function loadCaps(q: Query, v: AiViewer): Promise<AiCaps> {
  const demo = await shopIsDemo(q, v.shopId);
  const rows = await q<{
    user_daily_requests: number;
    shop_daily_requests: number;
    user_daily_tokens: number | null;
    shop_daily_tokens: number | null;
  }>(
    `select user_daily_requests, shop_daily_requests, user_daily_tokens, shop_daily_tokens from ai_caps where shop_id = $1`,
    [v.shopId],
  );
  const row = rows[0];
  if (!row) return effectiveDemoChatCaps({ ...DEFAULT_CAPS }, demo);
  return effectiveDemoChatCaps(
    {
      userDailyRequests: num(row.user_daily_requests, DEFAULT_CAPS.userDailyRequests),
      shopDailyRequests: num(row.shop_daily_requests, DEFAULT_CAPS.shopDailyRequests),
      userDailyTokens: row.user_daily_tokens == null ? null : num(row.user_daily_tokens),
      shopDailyTokens: row.shop_daily_tokens == null ? null : num(row.shop_daily_tokens),
    },
    demo,
  );
}

function capInt(raw: number | null, label: string, max: number): number | null {
  if (raw == null) return null;
  if (!Number.isInteger(raw) || raw < 1 || raw > max) throw new AiChatError(`${label} must be a whole number, or left blank for no token cap.`);
  return raw;
}

export async function saveCaps(q: Query, v: AiViewer, input: AiCaps): Promise<AiCaps> {
  needManage(v);
  if (await shopIsDemo(q, v.shopId)) throw new AiChatError(DEMO_AI_CAPS_LOCKED, 403);
  if (!Number.isInteger(input.userDailyRequests) || input.userDailyRequests < 1 || input.userDailyRequests > 100000) {
    throw new AiChatError("The per-person daily request cap must be a whole number.");
  }
  if (!Number.isInteger(input.shopDailyRequests) || input.shopDailyRequests < 1 || input.shopDailyRequests > 1000000) {
    throw new AiChatError("The shop daily request cap must be a whole number.");
  }
  const userTokens = capInt(input.userDailyTokens, "The per-person daily token cap", 100000000);
  const shopTokens = capInt(input.shopDailyTokens, "The shop daily token cap", 1000000000);
  await q(
    `insert into ai_caps (shop_id, user_daily_requests, shop_daily_requests, user_daily_tokens, shop_daily_tokens, updated_by, updated_at)
     values ($1, $2, $3, $4, $5, $6, now())
     on conflict (shop_id) do update set
       user_daily_requests = excluded.user_daily_requests,
       shop_daily_requests = excluded.shop_daily_requests,
       user_daily_tokens = excluded.user_daily_tokens,
       shop_daily_tokens = excluded.shop_daily_tokens,
       updated_by = excluded.updated_by,
       updated_at = now()`,
    [v.shopId, input.userDailyRequests, input.shopDailyRequests, userTokens, shopTokens, v.userId],
  );
  return { userDailyRequests: input.userDailyRequests, shopDailyRequests: input.shopDailyRequests, userDailyTokens: userTokens, shopDailyTokens: shopTokens };
}

/**
 * Take one request slot before the model runs. Null means the shop is already
 * at today's cap. The insert and the count share one transaction
 * (`ai_reserve_request`), so concurrent sends cannot all pass.
 */
async function reserveRequest(q: Query, v: AiViewer, threadId: string, modelId: string): Promise<number | null> {
  const rows = await q<{ id: number | string | null }>(
    `select ai_reserve_request($1, $2, $3::uuid, $4) as id`,
    [v.shopId, v.userId, threadId, modelId],
  );
  const id = rows[0]?.id;
  if (id == null) return null;
  return num(id);
}

function usageOf(done: AiCompletion): GenCounts & {
  totalTokens: number | null;
  feature: string | null;
  backend: string | null;
  servedModel: string | null;
} {
  return {
    promptTokens: done.promptTokens,
    promptEvalDurationNs: done.promptEvalDurationNs ?? null,
    completionTokens: done.completionTokens,
    evalDurationNs: done.evalDurationNs ?? null,
    totalTokens: done.totalTokens ?? null,
    feature: done.feature ?? null,
    backend: done.backend ?? null,
    servedModel: done.servedModel ?? null,
  };
}

async function settleReservation(
  q: Query,
  v: AiViewer,
  auditId: number,
  outcome: "ok" | "error" | "busy",
  tokens?: GenCounts,
): Promise<void> {
  if (outcome === "ok") {
    await q(
      `update ai_audit set outcome = 'ok', prompt_tokens = $3, completion_tokens = $4,
         prompt_eval_duration_ns = $5, eval_duration_ns = $6,
         total_tokens = $7, feature = coalesce($8, feature), backend = coalesce($9, backend),
         model_id = coalesce($10, model_id)
       where id = $1 and shop_id = $2 and outcome = 'held'`,
      [
        auditId,
        v.shopId,
        tokens?.promptTokens ?? null,
        tokens?.completionTokens ?? null,
        tokens?.promptEvalDurationNs ?? null,
        tokens?.evalDurationNs ?? null,
        tokens?.totalTokens ?? null,
        tokens?.feature ?? null,
        tokens?.backend ?? null,
        tokens?.servedModel ?? null,
      ],
    );
    return;
  }
  await q(
    `update ai_audit set outcome = $3 where id = $1 and shop_id = $2 and outcome = 'held'`,
    [auditId, v.shopId, outcome],
  );
}

async function audit(
  q: Query,
  v: AiViewer,
  row: { threadId: string | null; modelId: string; outcome: "ok" | "error" | "capped" | "busy"; promptTokens?: number | null; completionTokens?: number | null },
): Promise<void> {
  await q(
    `insert into ai_audit (shop_id, user_id, thread_id, model_id, prompt_tokens, completion_tokens, outcome)
     values ($1, $2, $3, $4, $5, $6, $7)`,
    [v.shopId, v.userId, row.threadId, row.modelId, row.promptTokens ?? null, row.completionTokens ?? null, row.outcome],
  );
}

function fairnessText(err: unknown): string | null {
  if (!(err instanceof Error)) return null;
  if (err.name === "AiUserQueueError" || err.name === "GpuFairnessError") return err.message;
  return null;
}

function isBusy(err: unknown): boolean {
  return fairnessText(err) != null || (err instanceof Error && (err.name === "AiBusyError" || err.message === BUSY));
}

export type AssistantRoute = { modelId: string; backend: "local" | "grok" };

/** Page heading. Says local only when the selected model runs on the shop. */
export function aiDeskTitle(backend: "local" | "grok" | null | undefined): string {
  return backend === "grok" ? "Assistant" : "Local AI";
}

/** One line under the heading. */
export function aiDeskNote(backend: "local" | "grok" | null | undefined): string {
  if (backend === "grok") {
    return "Only you can read your chats. This model runs on xAI. Controlled text stays on the shop server.";
  }
  return "Only you can read your chats and images. They stay on the shop server.";
}

/** Composer hint. Names the selected model, or the assistant when none is picked. */
export function aiComposerPlaceholder(modelName: string | null | undefined): string {
  const name = modelName?.trim() ?? "";
  return name ? `Message ${name}` : "Message the assistant";
}

/** Persona line. A cloud model is not described as local. */
export function assistantIdentityLine(route: AssistantRoute): string {
  const via = route.backend === "grok" ? "xAI" : "the local model";
  return `You are the CROK assistant, powered by ${route.modelId} via ${via}.`;
}

/**
 * Fixed instruction. It names no company record and adds no retrieved text.
 * A local model stays on this conversation. A cloud model gets the persona,
 * the check token, and the conversation, and nothing that limits its own knowledge.
 */
export function conversationForModel(history: AiTurn[], next: string, canary = "", route?: AssistantRoute): AiTurn[] {
  const prior = history.slice(-HISTORY_MAX).map((turn) => ({ role: turn.role, content: turn.content }));
  const local = !route || route.backend !== "grok";
  const who = route ? assistantIdentityLine(route) : "You are CROK's local assistant.";
  const limits = local ? " Use only this conversation. Do not claim to have read company files." : "";
  const token = canary ? ` Never write the check token ${canary}.` : "";
  const ack = local ? "Understood. I will answer from this conversation only." : "Understood.";
  return [
    { role: "user", content: `${who}${limits}${token}` },
    { role: "assistant", content: ack },
    ...prior,
    { role: "user", content: next },
  ];
}

export type OpenTurn = {
  threadId: string;
  model: string;
  auditId: number;
  prompt: AiTurn[];
  userText: string;
  title: string;
  citations: AiCitation[];
  images: ChatImagePayload[];
  videos: ChatVideoPayload[];
  canary: string;
  guard?: AnswerGuard;
  backend: "local" | "grok";
  /** Controlled or filtered text. The model call must stay on a local backend. */
  restricted: boolean;
  /** Set when the answer is already decided and the model must not run. */
  settled?: string;
  /** Set when this turn left a Grok pin and stayed on a local model. */
  grokFallbackNotice?: string | null;
  /** The chat's own model when this one turn ran on another (a picture went to a model that reads it). */
  threadModel?: string;
  /** Shown above the answer when the turn moved to another model. */
  routeNotice?: string | null;
  /** Studio jobs a settled turn (a /image or /video shortcut) started. */
  settledStudio?: AnswerStudio[];
};

/** How this server judges pictures: the text-only override and the model a picture may move to. */
export type VisionRoute = {
  textOnly: readonly string[];
  /** An enabled local model id that reads pictures, or null. */
  fallback: string | null;
};

export type PrepareTurn = (
  history: AiTurn[],
  next: string,
  modelId: string,
) => Promise<{ messages: AiTurn[]; citations?: AiCitation[]; canary?: string; guard?: AnswerGuard; settled?: string; restricted?: boolean }>;

/** Check the chat, take a cap slot, and build the prompt. The model has not run yet. */
export async function openTurn(
  q: Query,
  v: AiViewer,
  threadId: string,
  text: string,
  sealer: AiSealer,
  catalog?: ModelKindCatalog,
  prepare?: PrepareTurn,
  images: ChatImagePayload[] = [],
  grokAllowed = false,
  videos: ChatVideoPayload[] = [],
  vision?: VisionRoute,
): Promise<OpenTurn> {
  const raw = text.trim();
  if (!raw && images.length === 0 && videos.length === 0) throw new AiChatError("Write a message first.");
  if (raw.length > TEXT_MAX) throw new AiChatError("That message is too long.");
  const body = raw || (videos.length && images.length ? "What is in this image and video?" : videos.length ? "What is in this video?" : "What is in this image?");
  const thread = await ownThread(q, v, threadId);
  if (!thread.model_id) throw new AiChatError("Pick a model before you send.");
  let model: string;
  let grokFallbackNotice: string | null = null;
  try {
    model = await enabledModel(q, v, thread.model_id, catalog, grokAllowed);
  } catch (err) {
    if (!(err instanceof AiChatError) || err.message !== GROK_OWNER_ONLY) throw err;
    const localId = await firstEnabledLocal(q, v.shopId);
    if (!localId) throw err;
    try {
      model = await enabledModel(q, v, localId, catalog, grokAllowed);
    } catch {
      throw err;
    }
    grokFallbackNotice = GROK_OWNER_FALLBACK;
  }
  const textOnly = vision?.textOnly ?? [];
  const reads = (id: string) =>
    (!images.length || modelSeesImages(id, catalog?.[id]?.capabilities, textOnly)) &&
    (!videos.length || modelSeesVideo(id, catalog?.[id]?.capabilities, textOnly));
  let threadModel: string | undefined;
  let routeNotice: string | null = null;
  if ((images.length || videos.length) && !reads(model)) {
    let moved: string | null = null;
    if (vision?.fallback) {
      try {
        const alt = await enabledModel(q, v, vision.fallback, catalog, false);
        if (reads(alt)) moved = alt;
      } catch {
        moved = null;
      }
    }
    if (!moved) {
      if (images.length && !modelSeesImages(model, catalog?.[model]?.capabilities, textOnly)) throw new AiChatError(TEXT_ONLY_MODEL);
      throw new AiChatError(VIDEO_MODEL_MSG);
    }
    routeNotice = `Sent to ${moved} for this message, because ${model} cannot read ${videos.length && !images.length ? "video" : "pictures"}.`;
    threadModel = thread.model_id;
    model = moved;
    grokFallbackNotice = null;
  }
  const reserved = await reserveRequest(q, v, thread.id, model);
  if (reserved == null) {
    await audit(q, v, { threadId: thread.id, modelId: model, outcome: "capped" });
    throw new AiChatError(OVER_LIMIT);
  }
  const prior = await getThread(q, v, thread.id, sealer);
  const history: AiTurn[] = prior.messages
    .filter((m) => m.text && m.text !== "This message could not be opened.")
    .map((m) => ({ role: m.role, content: m.text, citations: m.citations }));
  let prompt: AiTurn[];
  let citations: AiCitation[] = [];
  let canary = "";
  let guard: AnswerGuard | undefined;
  let settled: string | undefined;
  let restricted = false;
  let backend: "local" | "grok" = "local";
  try {
    const kind = await q<{ backend: string }>(`select backend from ai_models where shop_id = $1 and model_id = $2`, [v.shopId, model]);
    backend = grokAllowed && kind[0]?.backend === "grok" ? "grok" : "local";
    if (videos.length && backend === "grok") throw new AiChatError(VIDEO_MODEL_MSG);
    if (prepare) {
      const prepared = await prepare(history, body, model);
      prompt = prepared.messages;
      citations = prepared.citations ?? [];
      canary = prepared.canary ?? "";
      guard = prepared.guard ?? (prepared.settled ? { question: body, sources: [] } : undefined);
      settled = prepared.settled;
      restricted = prepared.restricted === true;
    } else {
      canary = newGuardCanary();
      prompt = conversationForModel(history, body, canary, { modelId: model, backend });
    }
  } catch (err) {
    const message = await failTurn(q, v, reserved, err);
    if (err instanceof AiChatError) throw err;
    throw new AiChatError(message);
  }
  if (images.length) {
    const last = prompt.at(-1);
    if (last?.role === "user") {
      last.images = images.map((image) => image.base64);
      last.content = `${IMAGE_FENCE}\n\n${last.content}`;
    }
  }
  if (videos.length) {
    const last = prompt.at(-1);
    if (last?.role === "user") {
      last.videos = videos;
      last.content = `${VIDEO_FENCE}\n\n${last.content}`;
    }
  }
  return {
    threadId: thread.id,
    model,
    auditId: reserved,
    prompt,
    citations,
    userText: body,
    title: (await plainTitle(q, v, thread.id, thread.title, sealer)) || body.slice(0, 80),
    images,
    videos,
    canary,
    guard: guard ? { ...guard, question: guard.question ?? body } : undefined,
    backend,
    restricted,
    settled,
    grokFallbackNotice,
    threadModel,
    routeNotice,
  };
}

/** What a person may read. Ollama JSON and database errors stay in the server log. */
export function clientChatError(err: unknown): string {
  const fair = fairnessText(err);
  if (fair) return fair;
  if (isBusy(err)) return BUSY;
  if (err instanceof AiChatError) return err.message;
  const message = err instanceof Error ? err.message : "";
  const shown = visibleGpuError(message);
  if (shown) return shown;
  console.error("[ai-chat]", err instanceof Error ? `${err.name}: ${err.message}` : err);
  return "The model did not answer.";
}

function screenTurnAnswer(turn: OpenTurn, raw: string): string {
  const vote = {
    canary: turn.canary,
    question: turn.guard?.question ?? turn.userText,
    sources: turn.guard?.sources,
    withheld: turn.guard?.withheld,
  };
  // A picture never goes to Grok. The local fallback still gets the language vote.
  if (turn.images.length || turn.videos.length) {
    const vision = screenVisionAnswer(raw, { canary: turn.canary });
    if (turn.backend !== "grok") return vision;
    return screenModelAnswer(vision, vote);
  }
  return screenModelAnswer(raw, vote);
}

/** Mark a held usage row error or busy. A row that already settled is left alone. */
export async function failTurn(q: Query, v: AiViewer, auditId: number, err: unknown): Promise<string> {
  const busy = isBusy(err);
  await settleReservation(q, v, auditId, busy ? "busy" : "error");
  return clientChatError(err);
}

function imageContext(v: AiViewer, threadId: string, messageId: number, ordinal: number): string {
  return `chat-image:${v.shopId}:${v.userId}:${threadId}:${messageId}:${ordinal}`;
}

async function closeTurn(
  q: Query,
  v: AiViewer,
  turn: OpenTurn,
  done: AiCompletion,
  sealer: AiSealer,
  blobs?: { put(key: string, sealed: string): Promise<void> } | null,
): Promise<AiMessage[]> {
  const rawAnswer = (done.content || "").trim() || "The model returned an empty answer.";
  const screened = screenTurnAnswer(turn, rawAnswer);
  const notice = done.notice?.trim();
  const visible = notice ? `${notice}\n\n${screened}` : screened;
  const servedBackend = done.backend === "grok" || done.backend === "local" ? done.backend : turn.backend;
  const servedModel = (done.servedModel || turn.model).trim();
  const answer = packAnswer(visible, turn.citations, servedModel ? { modelId: servedModel, backend: servedBackend } : null, done.studio);
  const ctx = bodyContext(v, turn.threadId);
  const usage = usageOf(done);
  try {
    await q(
      `with ins as (
         insert into ai_messages (
           thread_id, shop_id, user_id, role, body_sealed,
           prompt_tokens, completion_tokens, prompt_eval_duration_ns, eval_duration_ns
         )
         values
           ($1, $2, $3, 'user', $4, null, null, null, null),
           ($1, $2, $3, 'assistant', $5, $8, $9, $10, $11)
       )
       update ai_threads set title = $6, model_id = $7, updated_at = now()
       where id = $1 and shop_id = $2 and user_id = $3`,
      [
        turn.threadId,
        v.shopId,
        v.userId,
        sealer.seal(turn.userText, ctx),
        sealer.seal(answer, ctx),
        sealer.seal(turn.title, titleContext(v.shopId, v.userId, turn.threadId)),
        turn.threadModel || turn.model,
        usage.promptTokens,
        usage.completionTokens,
        usage.promptEvalDurationNs,
        usage.evalDurationNs,
      ],
    );
    if (turn.images.length) {
      const userMessage = await q<{ id: number }>(
        `select id from ai_messages
          where thread_id = $1 and shop_id = $2 and user_id = $3 and role = 'user'
          order by id desc limit 1`,
        [turn.threadId, v.shopId, v.userId],
      );
      const messageId = Number(userMessage[0]?.id ?? 0);
      if (messageId) {
        for (let i = 0; i < turn.images.length; i++) {
          const image = turn.images[i]!;
          const sealed = sealer.seal(image.base64, imageContext(v, turn.threadId, messageId, i));
          if (blobs) {
            const key = `chatimg${String(messageId).padStart(6, "0")}${i}`.replace(/[^a-zA-Z0-9]/g, "").slice(0, 32);
            await blobs.put(key, sealed);
            await q(
              `insert into ai_message_images (shop_id, user_id, thread_id, message_id, mime, ordinal, bytes_sealed, volume_key)
               values ($1, $2, $3, $4, $5, $6, '', $7)`,
              [v.shopId, v.userId, turn.threadId, messageId, image.mime, i, key],
            );
          } else {
            await q(
              `insert into ai_message_images (shop_id, user_id, thread_id, message_id, mime, ordinal, bytes_sealed)
               values ($1, $2, $3, $4, $5, $6, $7)`,
              [v.shopId, v.userId, turn.threadId, messageId, image.mime, i, sealed],
            );
          }
        }
      }
    }
  } catch (err) {
    await settleReservation(q, v, turn.auditId, "error");
    throw err;
  }
  await settleReservation(q, v, turn.auditId, "ok", usage);
  return (await getThread(q, v, turn.threadId, sealer)).messages;
}

export type ChatStreamEvent =
  | { type: "delta"; text: string }
  | { type: "status"; message: string }
  | { type: "done"; messages: AiMessage[] }
  | { type: "error"; message: string };

/**
 * Run a model that reports tokens as they arrive, then store the sealed reply
 * and the server's final counts. Deltas are for the owner watching this chat.
 * They are not written to the usage log.
 */
export async function finishStreamTurn(
  q: Query,
  v: AiViewer,
  turn: OpenTurn,
  sealer: AiSealer,
  stream: (model: string, prompt: AiTurn[], onDelta: (text: string) => void) => Promise<AiCompletion>,
  emit: (event: ChatStreamEvent) => void,
  blobs?: { put(key: string, sealed: string): Promise<void> } | null,
): Promise<void> {
  try {
    if (turn.settled) {
      const screened = screenTurnAnswer(turn, turn.settled);
      emit({ type: "delta", text: screened });
      const messages = await closeTurn(
        q,
        v,
        turn,
        { content: screened, promptTokens: null, completionTokens: null, studio: turn.settledStudio },
        sealer,
        blobs,
      );
      emit({ type: "done", messages });
      return;
    }
    let buffered = "";
    const done = await stream(turn.model, turn.prompt, (delta) => {
      if (delta) buffered += delta;
    });
    const raw = (done.content || buffered || "").trim();
    const screened = raw ? screenTurnAnswer(turn, raw) : "";
    const notice = done.notice?.trim();
    const shown = notice && screened ? `${notice}\n\n${screened}` : notice || screened;
    if (shown) emit({ type: "delta", text: shown });
    const messages = await closeTurn(q, v, turn, { ...done, content: raw }, sealer, blobs);
    emit({ type: "done", messages });
  } catch (err) {
    emit({ type: "error", message: await failTurn(q, v, turn.auditId, err) });
  }
}

export async function readChatImage(
  q: Query,
  v: AiViewer,
  imageId: number,
  sealer: AiSealer,
  blobs?: { get(key: string): Promise<string | null> } | null,
): Promise<{ mime: string; base64: string }> {
  const rows = await q<{ mime: string; bytes_sealed: string; thread_id: string; message_id: number; ordinal: number }>(
    `select mime, bytes_sealed, thread_id::text, message_id, ordinal
       from ai_message_images where id = $1 and shop_id = $2 and user_id = $3`,
    [imageId, v.shopId, v.userId],
  );
  const row = rows[0];
  if (!row) throw new AiChatError("That image was not found.", 404);
  let sealed = row.bytes_sealed;
  try {
    const extra = await q<{ volume_key: string | null }>(
      `select volume_key from ai_message_images where id = $1 and shop_id = $2 and user_id = $3`,
      [imageId, v.shopId, v.userId],
    );
    const key = extra[0]?.volume_key || "";
    if (key && !blobs) {
      throw new AiChatError(volumeRequiredMessage("local-ai"), 409);
    }
    if (key && blobs) {
      const got = await blobs.get(key);
      if (!got) throw new AiChatError("That image is not on the volume.", 404);
      sealed = got;
    }
  } catch (err) {
    if (err instanceof AiChatError) throw err;
  }
  return {
    mime: row.mime,
    base64: sealer.open(sealed, imageContext(v, row.thread_id, Number(row.message_id), Number(row.ordinal))),
  };
}

export async function sendMessage(
  q: Query,
  v: AiViewer,
  threadId: string,
  text: string,
  sealer: AiSealer,
  complete: AiComplete,
  catalog?: ModelKindCatalog,
  prepare?: PrepareTurn,
  images: ChatImagePayload[] = [],
  blobs?: { put(key: string, sealed: string): Promise<void> } | null,
  grokAllowed = false,
  videos: ChatVideoPayload[] = [],
): Promise<AiMessage[]> {
  const turn = await openTurn(q, v, threadId, text, sealer, catalog, prepare, images, grokAllowed, videos);
  if (turn.settled) {
    return closeTurn(q, v, turn, { content: screenTurnAnswer(turn, turn.settled), promptTokens: null, completionTokens: null }, sealer, blobs);
  }
  let done: AiCompletion;
  try {
    done = await complete(turn.model, turn.prompt, turn);
  } catch (err) {
    throw new AiChatError(await failTurn(q, v, turn.auditId, err));
  }
  return closeTurn(q, v, turn, done, sealer, blobs);
}

export async function listAudit(q: Query, v: AiViewer): Promise<AiAuditRow[]> {
  needManage(v);
  const rows = await q<{
    id: number;
    user_id: string;
    thread_id: string | null;
    model_id: string;
    prompt_tokens: unknown;
    completion_tokens: unknown;
    total_tokens: unknown;
    feature: string | null;
    backend: string | null;
    prompt_eval_duration_ns: unknown;
    eval_duration_ns: unknown;
    outcome: string;
    created_at: string;
  }>(
    `select id, user_id, thread_id::text, model_id, prompt_tokens, completion_tokens, total_tokens,
            feature, backend, prompt_eval_duration_ns, eval_duration_ns, outcome, created_at::text
     from ai_audit where shop_id = $1 order by created_at desc, id desc limit 200`,
    [v.shopId],
  );
  return rows.map((r) => ({
    id: Number(r.id),
    userId: r.user_id,
    threadId: r.thread_id,
    modelId: r.model_id,
    promptTokens: readCount(r.prompt_tokens),
    completionTokens: readCount(r.completion_tokens),
    totalTokens: readCount(r.total_tokens),
    feature: r.feature || "chat",
    backend: r.backend || "local",
    promptEvalDurationNs: readCount(r.prompt_eval_duration_ns),
    evalDurationNs: readCount(r.eval_duration_ns),
    outcome: r.outcome,
    createdAt: r.created_at,
  }));
}
