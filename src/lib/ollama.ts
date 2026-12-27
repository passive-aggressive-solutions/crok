/**
 * The only Node path that talks to Ollama. Every call takes a slot on the
 * in-process queue and sets keep_alive from CROK_AI_KEEP_ALIVE (default 10m)
 * so a request cannot pin a model until the server restarts.
 *
 * Calls that do not need an answer in this request belong on the `ollama`
 * job (deferOllama in job-queue.ts). crok-worker runs that job through this function.
 * Chat can stream. The final object still carries eval_count and eval_duration.
 */
import { normModel, type ModelKindInfo } from "./ai-chat-core.ts";
import { acquireAiSlot } from "./ai-lock.ts";
import { aiLimitConfig, aiLimiter, aiSnapshot, type AiLimiter, type AiSnapshot } from "./ai-limit.ts";
import type { GpuPrepare } from "./gpu-fairness.ts";
import { AI_TIMEOUT_MESSAGE, foldOllamaPieces, gpuStatusText, parseOllamaChatLine, pushOllamaNdjson, type OllamaFold, type OllamaPiece } from "./ai-speed.ts";
import { labGpuPausesPath } from "./lab-gpu-core.ts";

export { AiBusyError, aiSnapshot } from "./ai-limit.ts";
export type { AiSnapshot };

const PATHS = new Set([
  "/api/chat",
  "/api/generate",
  "/api/embed",
  "/api/embeddings",
  "/v1/chat/completions",
  "/v1/completions",
  "/v1/embeddings",
]);

export function ollamaBaseUrl(env: Record<string, string | undefined>): string | null {
  const raw = (env.OLLAMA_URL || env.LOCAL_AI_URL || "").trim().replace(/\/+$/, "");
  if (!/^https?:\/\//i.test(raw)) return null;
  return raw;
}

export type OllamaFetch = (input: string, init?: RequestInit) => Promise<Response>;

/** Bearer for the GPU gateway. Empty when the app is talking to a local Ollama with no token. */
export function gatewayToken(env: Record<string, string | undefined>): string {
  return (env.LOCAL_AI_GATEWAY_TOKEN || "").trim();
}

function gatewayHeaders(env: Record<string, string | undefined>, json: boolean): Record<string, string> {
  const headers: Record<string, string> = { accept: "application/json" };
  if (json) headers["content-type"] = "application/json";
  const token = gatewayToken(env);
  if (token) headers.authorization = `Bearer ${token}`;
  return headers;
}

/** Models the gateway will run. Empty means the gateway has no allowlist. */
export async function gatewayAllowlist(
  opts: { fetchImpl?: OllamaFetch; env?: Record<string, string | undefined> } = {},
): Promise<string[]> {
  const env = opts.env ?? process.env;
  const base = ollamaBaseUrl(env);
  if (!base) throw new Error("Ollama is not configured (set OLLAMA_URL).");
  const fetchImpl = opts.fetchImpl ?? fetch;
  let res: Response;
  try {
    res = await fetchImpl(`${base}/allowlist`, { method: "GET", headers: gatewayHeaders(env, false) });
  } catch (err) {
    throw new Error(`The GPU gateway is not answering. ${err instanceof Error ? err.message : err}`);
  }
  const data = (await res.json().catch(() => ({}))) as { models?: unknown; error?: unknown };
  if (!res.ok) throw new Error(typeof data.error === "string" ? data.error : `The GPU gateway answered ${res.status}`);
  if (!Array.isArray(data.models)) throw new Error("The GPU gateway did not share its model list.");
  return data.models.map((m) => String(m));
}

/**
 * What to tell someone whose chat is waiting on a picture.
 * Null when the card is free, or when this gateway does not publish /gpu.
 */
export async function gpuImageNote(
  opts: { fetchImpl?: OllamaFetch; env?: Record<string, string | undefined>; signal?: AbortSignal } = {},
): Promise<string | null> {
  const env = opts.env ?? process.env;
  const base = ollamaBaseUrl(env);
  if (!base) return null;
  const fetchImpl = opts.fetchImpl ?? fetch;
  try {
    const res = await fetchImpl(`${base}/gpu`, { method: "GET", headers: gatewayHeaders(env, false), signal: opts.signal });
    if (!res.ok) return null;
    const data = (await res.json().catch(() => ({}))) as { busy?: unknown; message?: unknown };
    if (data.busy !== true || typeof data.message !== "string") return null;
    return gpuStatusText(data.message);
  } catch {
    return null;
  }
}

function kindList(value: unknown): string[] {
  if (typeof value === "string" && value.trim()) return [value.trim().toLowerCase()];
  if (!Array.isArray(value)) return [];
  return value.map((item) => String(item).trim().toLowerCase()).filter(Boolean);
}

/** One Ollama tag row: capabilities and families, from the model or its details. */
export function modelKindFromTag(tag: unknown): ModelKindInfo {
  const row = tag && typeof tag === "object" ? (tag as Record<string, unknown>) : {};
  const details = row.details && typeof row.details === "object" ? (row.details as Record<string, unknown>) : {};
  const families = kindList(details.families);
  const family = String(details.family ?? "").trim().toLowerCase();
  if (family && !families.includes(family)) families.push(family);
  const capabilities = [...new Set([...kindList(row.capabilities), ...kindList(details.capabilities)])];
  return { families, capabilities };
}

/** Map of normalized model id -> kind, from an `/api/tags` or `/api/show` payload. */
export function modelCatalogFromTags(payload: unknown): Record<string, ModelKindInfo> {
  const models = payload && typeof payload === "object" ? (payload as { models?: unknown }).models : undefined;
  const out: Record<string, ModelKindInfo> = {};
  if (!Array.isArray(models)) return out;
  for (const tag of models) {
    const row = tag && typeof tag === "object" ? (tag as { name?: unknown; model?: unknown }) : {};
    const id = normModel(String(row.name || row.model || ""));
    if (!id) continue;
    out[id] = modelKindFromTag(tag);
  }
  return out;
}

/** Capabilities from one `/api/show` answer. Empty when the answer has none. */
export function capabilitiesFromShow(payload: unknown): string[] {
  const row = payload && typeof payload === "object" ? (payload as { capabilities?: unknown }) : {};
  return kindList(row.capabilities);
}

const SHOW_LIMIT = 16;
const CATALOG_TTL_MS = 60_000;
let catalogCache: { at: number; base: string; value: Record<string, ModelKindInfo> } | null = null;

/** Tests reset the one-minute catalog cache. */
export function clearModelCatalogCache(): void {
  catalogCache = null;
}

/**
 * Model details from Ollama `/api/tags`, through the gateway when that is the base URL.
 * Ollama's tag list may omit capabilities. A row with none is asked once on
 * `/api/show` (a read path on the gateway), so a model with a vision projector is
 * not judged by its name. Cached for a minute.
 * Empty when Ollama is not configured or the tags call fails. Callers then use the model name.
 */
export async function ollamaModelCatalog(
  opts: { fetchImpl?: OllamaFetch; env?: Record<string, string | undefined>; fresh?: boolean } = {},
): Promise<Record<string, ModelKindInfo>> {
  const env = opts.env ?? process.env;
  const base = ollamaBaseUrl(env);
  if (!base) return {};
  const useCache = !opts.fetchImpl && !opts.fresh;
  if (useCache && catalogCache && catalogCache.base === base && Date.now() - catalogCache.at < CATALOG_TTL_MS) return catalogCache.value;
  const fetchImpl = opts.fetchImpl ?? fetch;
  let catalog: Record<string, ModelKindInfo>;
  try {
    const res = await fetchImpl(`${base}/api/tags`, { method: "GET", headers: gatewayHeaders(env, false) });
    if (!res.ok) return {};
    catalog = modelCatalogFromTags(await res.json().catch(() => ({})));
  } catch {
    return {};
  }
  const missing = Object.keys(catalog)
    .filter((id) => !(catalog[id]?.capabilities?.length))
    .slice(0, SHOW_LIMIT);
  await Promise.all(
    missing.map(async (id) => {
      try {
        const res = await fetchImpl(`${base}/api/show`, {
          method: "POST",
          headers: gatewayHeaders(env, true),
          body: JSON.stringify({ model: id }),
        });
        if (!res.ok) return;
        const caps = capabilitiesFromShow(await res.json().catch(() => ({})));
        if (caps.length) catalog[id] = { ...catalog[id], capabilities: caps };
      } catch {
        /* The name rule still applies to this model. */
      }
    }),
  );
  if (useCache) catalogCache = { at: Date.now(), base, value: catalog };
  return catalog;
}

type OllamaCallOpts = {
  fetchImpl?: OllamaFetch;
  env?: Record<string, string | undefined>;
  limiter?: AiLimiter;
  /** Caller abort, combined with the queue timeout. */
  signal?: AbortSignal;
  /** Gateway progress. Not model text. */
  onStatus?: (message: string) => void;
  /** Whose waiting slot this is. Empty skips the per-person queue cap. */
  userId?: string;
  /** Shop lane. Demo calls run after shop calls that are already waiting. */
  lane?: "prod" | "demo";
  /**
   * Reserve a database slot before this call joins the in-process queue.
   * A refusal here never starts the model.
   */
  prepare?: () => Promise<GpuPrepare>;
};

/**
 * The app and the worker register this. It stays empty until they do, so this
 * file does not import the database. The packaged worker cannot carry that graph.
 */
let labGpuReader: (() => Promise<string | null>) | null = null;

export function setLabGpuReader(fn: (() => Promise<string | null>) | null): void {
  labGpuReader = fn;
}

/** Chat and vision pause while Lab GPU mode is on. Embeddings do not. */
async function labGpuChatPause(): Promise<string | null> {
  if (typeof window !== "undefined" || !labGpuReader) return null;
  return labGpuReader();
}

async function withOllama<T>(
  path: string,
  body: Record<string, unknown>,
  opts: OllamaCallOpts,
  read: (res: Response) => Promise<T>,
): Promise<T> {
  if (!PATHS.has(path)) throw new Error("That Ollama path is not allowed.");
  if (labGpuPausesPath(path)) {
    const paused = await labGpuChatPause();
    if (paused) throw new Error(paused);
  }
  const env = opts.env ?? process.env;
  const base = ollamaBaseUrl(env);
  if (!base) throw new Error("Ollama is not configured (set OLLAMA_URL).");
  const fetchImpl = opts.fetchImpl ?? fetch;
  const keepAlive = aiLimitConfig(env).keepAlive;
  const slots = aiLimitConfig(env).maxConcurrent;
  const limiter = opts.limiter ?? aiLimiter();
  const gpuPurpose = path.includes("embed") ? "document embeddings" : "local chat";
  const prep = opts.prepare ? await opts.prepare() : null;
  const lane = prep?.lane ?? opts.lane ?? "prod";
  let started = false;
  try {
    const result = await limiter.run(
      async (limitSignal) => {
        started = true;
        await prep?.onStart?.();
        const signal = opts.signal ? AbortSignal.any([limitSignal, opts.signal]) : limitSignal;
        const releaseGpu = await holdSharedGpu(gpuPurpose, signal);
        const release = await acquireAiSlot(slots, signal);
        try {
          const payload = { ...body, keep_alive: keepAlive };
          let res: Response;
          try {
            res = await fetchImpl(`${base}${path}`, {
              method: "POST",
              headers: gatewayHeaders(env, true),
              body: JSON.stringify(payload),
              signal,
            });
          } catch (err) {
            if (signal.aborted) {
              // The original call is done. Do not look up the card and try again.
              if (!opts.signal?.aborted) throw new Error(AI_TIMEOUT_MESSAGE);
              throw new Error("AI request timed out");
            }
            throw new Error(`Ollama is not answering. ${err instanceof Error ? err.message : err}`);
          }
          if (!res.ok) {
            const data = (await res.json().catch(() => ({}))) as { error?: unknown };
            if (typeof data.error === "string" && data.error) throw new Error(data.error);
            if (res.status === 429) {
              const note = await gpuImageNote({ fetchImpl, env, signal: opts.signal });
              if (note) throw new Error(note);
            }
            throw new Error(`Ollama answered ${res.status}`);
          }
          return await read(res);
        } finally {
          await release();
          await releaseGpu();
        }
      },
      { userId: opts.userId, lane },
    );
    await prep?.release();
    return result;
  } catch (err) {
    if (prep) {
      if (!started) await prep.refund();
      else await prep.release();
    }
    throw err;
  }
}

/**
 * The app registers this so a chat call takes the GPU lease. The worker
 * package does not: its Ollama task still goes through the gateway card lock.
 */
type GpuHold = (purpose: string, signal: AbortSignal) => Promise<() => Promise<void>>;
let gpuHold: GpuHold | null = null;

export function setOllamaGpuHold(fn: GpuHold): void {
  gpuHold = fn;
}

async function holdSharedGpu(purpose: string, signal: AbortSignal): Promise<() => Promise<void>> {
  if (!gpuHold || !process.env.DATABASE_URL?.trim()) return async () => {};
  return gpuHold(purpose, signal);
}

export async function ollamaRequest(
  path: string,
  body: Record<string, unknown>,
  opts: OllamaCallOpts = {},
): Promise<unknown> {
  return withOllama(path, body, opts, async (res) => (await res.json().catch(() => ({}))) as unknown);
}

function takePiece(
  piece: OllamaPiece,
  pieces: OllamaPiece[],
  onDelta: (text: string) => void,
  onStatus?: (message: string) => void,
): void {
  if (piece.status) {
    onStatus?.(piece.status);
    return;
  }
  if (piece.error) throw new Error(piece.error);
  if (piece.delta) onDelta(piece.delta);
  pieces.push(piece);
}

async function readOllamaChat(res: Response, onDelta: (text: string) => void, onStatus?: (message: string) => void): Promise<OllamaFold> {
  if (!res.body) throw new Error("The model did not answer.");
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let rest = "";
  const pieces: OllamaPiece[] = [];
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      const pushed = pushOllamaNdjson(rest, decoder.decode(value, { stream: true }));
      rest = pushed.rest;
      for (const piece of pushed.pieces) takePiece(piece, pieces, onDelta, onStatus);
    }
    const tail = parseOllamaChatLine(rest + decoder.decode());
    if (tail) takePiece(tail, pieces, onDelta, onStatus);
  } finally {
    reader.releaseLock();
  }
  const folded = foldOllamaPieces(pieces);
  if (!folded.sawDone && !folded.content) throw new Error("The model did not answer.");
  return folded;
}

/**
 * Stream `/api/chat`. Each delta is a piece of the reply. The returned counts
 * are whatever Ollama put on the final object (eval_count, eval_duration, and
 * the prompt_eval pair). Nothing here is logged.
 */
export async function ollamaChatStream(
  path: string,
  body: Record<string, unknown>,
  onDelta: (text: string) => void,
  opts: OllamaCallOpts = {},
): Promise<OllamaFold> {
  return withOllama(path, { ...body, stream: true }, opts, (res) => readOllamaChat(res, onDelta, opts.onStatus));
}
