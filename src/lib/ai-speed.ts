/**
 * Generation speed for Local AI.
 *
 * Ollama reports eval_count and eval_duration (nanoseconds) on the finished
 * reply, plus prompt_eval_count and prompt_eval_duration. Those are counts
 * and durations, never the words. A live tok/s while tokens are still
 * arriving is only a stand-in. The finished line uses the server figures.
 */

export type GenCounts = {
  promptTokens: number | null;
  promptEvalDurationNs: number | null;
  completionTokens: number | null;
  evalDurationNs: number | null;
  totalTokens?: number | null;
  feature?: string | null;
  backend?: string | null;
  servedModel?: string | null;
};

export type SpeedFigures = {
  tokensPerSecond: number;
  tokens: number;
  seconds: number;
};

export type PromptFigures = {
  tokens: number;
  seconds: number;
};

export const EMPTY_COUNTS: GenCounts = {
  promptTokens: null,
  promptEvalDurationNs: null,
  completionTokens: null,
  evalDurationNs: null,
};

/** A non-negative integer from Ollama or from Postgres (which may return bigint as text). */
export function readCount(value: unknown): number | null {
  if (typeof value === "bigint") {
    if (value < 0n || value > BigInt(Number.MAX_SAFE_INTEGER)) return null;
    return Number(value);
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value) || value < 0) return null;
    const n = Math.round(value);
    return Number.isSafeInteger(n) ? n : null;
  }
  if (typeof value === "string" && /^\d+$/.test(value)) {
    const n = Number(value);
    return Number.isSafeInteger(n) ? n : null;
  }
  return null;
}

/** Pull prompt_eval_* and eval_* off one Ollama chat object. Missing fields stay null. */
export function usageFromOllama(data: unknown): GenCounts {
  const row = data && typeof data === "object" ? (data as Record<string, unknown>) : {};
  return {
    promptTokens: readCount(row.prompt_eval_count),
    promptEvalDurationNs: readCount(row.prompt_eval_duration),
    completionTokens: readCount(row.eval_count),
    evalDurationNs: readCount(row.eval_duration),
  };
}

/**
 * Tokens per second from a count and a nanosecond duration.
 * Zero or missing duration does not invent a rate.
 */
export function speedFromCounts(tokens: number | null, durationNs: number | null): SpeedFigures | null {
  if (tokens == null || durationNs == null) return null;
  if (!Number.isFinite(tokens) || !Number.isFinite(durationNs) || durationNs <= 0 || tokens < 0) return null;
  const seconds = durationNs / 1e9;
  const tokensPerSecond = tokens / seconds;
  if (!Number.isFinite(tokensPerSecond) || !Number.isFinite(seconds)) return null;
  return { tokensPerSecond, tokens, seconds };
}

/** Generation speed from eval_count and eval_duration. Prompt eval is separate. */
export function generationSpeed(usage: GenCounts): SpeedFigures | null {
  return speedFromCounts(usage.completionTokens, usage.evalDurationNs);
}

export function promptFigures(usage: GenCounts): PromptFigures | null {
  const speed = speedFromCounts(usage.promptTokens, usage.promptEvalDurationNs);
  if (!speed) return null;
  return { tokens: speed.tokens, seconds: speed.seconds };
}

/** "42.3 tok/s · 512 tokens · 12.1 s" */
export function formatSpeedLine(speed: SpeedFigures): string {
  return `${speed.tokensPerSecond.toFixed(1)} tok/s · ${speed.tokens} tokens · ${speed.seconds.toFixed(1)} s`;
}

/** Word shown for the backend that actually answered. */
export function answerBackendLabel(backend: string | null | undefined): string | null {
  if (backend === "grok") return "xAI";
  if (backend === "local") return "local";
  const text = backend?.trim() ?? "";
  return text || null;
}

/**
 * Speed, then the model and backend recorded for that answer.
 * A Grok reply often has no eval duration, so the model line still shows.
 */
export function formatAnswerMeta(
  speed: SpeedFigures | null | undefined,
  modelId: string | null | undefined,
  backend: string | null | undefined,
): string | null {
  const parts: string[] = [];
  if (speed) parts.push(formatSpeedLine(speed));
  const model = modelId?.trim() ?? "";
  if (model) parts.push(model);
  const label = answerBackendLabel(backend);
  if (label) parts.push(label);
  return parts.length ? parts.join(" · ") : null;
}

export function formatPromptNote(prompt: PromptFigures | null): string | null {
  if (!prompt) return null;
  return `Prompt ${prompt.tokens} tokens · ${prompt.seconds.toFixed(1)} s`;
}

/**
 * Weighted average: total completion tokens divided by total eval time.
 * A mean of the per-reply rates would over-weight short replies.
 */
export function averageTokensPerSecond(tokens: number | null, durationNs: number | null): number | null {
  return speedFromCounts(tokens, durationNs)?.tokensPerSecond ?? null;
}

const CHARS_PER_TOKEN = 4;
/**
 * Four characters per token ran about 45% high next to Ollama's finished
 * eval_count / eval_duration on the same reply. The live figure is only a
 * stand-in and is not stored.
 */
const LIVE_RATE_BIAS = 1.45;
const LIVE_MIN_MS = 250;

/**
 * Stand-in rate while the reply is still streaming and Ollama has not sent
 * eval_count yet. Not stored.
 */
export function liveSpeed(chars: number, elapsedMs: number): SpeedFigures | null {
  if (!Number.isFinite(chars) || !Number.isFinite(elapsedMs) || chars < 1 || elapsedMs < LIVE_MIN_MS) return null;
  const tokens = Math.max(1, Math.round(chars / CHARS_PER_TOKEN / LIVE_RATE_BIAS));
  const seconds = elapsedMs / 1000;
  const tokensPerSecond = tokens / seconds;
  if (!Number.isFinite(tokensPerSecond)) return null;
  return { tokensPerSecond, tokens, seconds };
}

export type OllamaPiece = {
  delta: string;
  done: boolean;
  usage: GenCounts | null;
  error: string | null;
  /** Progress from the gateway. Not model text, so it is not part of the answer. */
  status: string | null;
  /** Ollama message.tool_calls on this line, when the model asked for a tool. */
  toolCalls?: OllamaToolCall[];
};

/** One tool request from the model. Arguments are an object (Ollama) or a JSON string (OpenAI). */
export type OllamaToolCall = { name: string; arguments: Record<string, unknown> };

function toolArgs(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) return raw as Record<string, unknown>;
  if (typeof raw === "string" && raw.trim()) {
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
    } catch {
      return {};
    }
  }
  return {};
}

/** Tool calls from an Ollama message. Rows without a function name are dropped. */
export function toolCallsFrom(message: unknown): OllamaToolCall[] {
  const calls = message && typeof message === "object" ? (message as { tool_calls?: unknown }).tool_calls : undefined;
  if (!Array.isArray(calls)) return [];
  const out: OllamaToolCall[] = [];
  for (const call of calls) {
    const fn = call && typeof call === "object" ? (call as { function?: unknown }).function : undefined;
    if (!fn || typeof fn !== "object") continue;
    const name = (fn as { name?: unknown }).name;
    if (typeof name !== "string" || !name.trim()) continue;
    out.push({ name: name.trim(), arguments: toolArgs((fn as { arguments?: unknown }).arguments) });
  }
  return out;
}

/** One NDJSON line from Ollama `/api/chat`. Null when the line is blank or not JSON. */
export function parseOllamaChatLine(line: string): OllamaPiece | null {
  const trimmed = line.trim();
  if (!trimmed) return null;
  let row: unknown;
  try {
    row = JSON.parse(trimmed);
  } catch {
    return null;
  }
  if (!row || typeof row !== "object") return null;
  const rec = row as Record<string, unknown>;
  if (typeof rec.status === "string" && rec.status.trim()) {
    const note = typeof rec.message === "string" && rec.message.trim() ? rec.message.trim() : rec.status.trim();
    return { delta: "", done: false, usage: null, error: null, status: note };
  }
  if (typeof rec.error === "string" && rec.error) {
    return { delta: "", done: true, usage: null, error: rec.error, status: null };
  }
  const message = rec.message && typeof rec.message === "object" ? (rec.message as Record<string, unknown>) : {};
  const delta = typeof message.content === "string" ? message.content : "";
  const done = rec.done === true || (rec.done == null && (rec.eval_count != null || rec.eval_duration != null));
  const toolCalls = toolCallsFrom(message);
  const piece: OllamaPiece = { delta, done, usage: done ? usageFromOllama(rec) : null, error: null, status: null };
  if (toolCalls.length) piece.toolCalls = toolCalls;
  return piece;
}

export function pushOllamaNdjson(buffer: string, chunk: string): { pieces: OllamaPiece[]; rest: string } {
  const parts = (buffer + chunk).split(/\r?\n/);
  const rest = parts.pop() ?? "";
  const pieces: OllamaPiece[] = [];
  for (const part of parts) {
    const piece = parseOllamaChatLine(part);
    if (piece) pieces.push(piece);
  }
  return { pieces, rest };
}

export type OllamaFold = GenCounts & { content: string; sawDone: boolean; toolCalls?: OllamaToolCall[] };

export function foldOllamaPieces(pieces: OllamaPiece[]): OllamaFold {
  let content = "";
  const toolCalls: OllamaToolCall[] = [];
  let usage: GenCounts = { ...EMPTY_COUNTS };
  let sawDone = false;
  for (const piece of pieces) {
    if (piece.status) continue;
    if (piece.error) throw new Error(piece.error);
    content += piece.delta;
    if (piece.toolCalls?.length) toolCalls.push(...piece.toolCalls);
    if (piece.done) {
      sawDone = true;
      if (piece.usage) usage = piece.usage;
    }
  }
  return toolCalls.length ? { content, ...usage, sawDone, toolCalls } : { content, ...usage, sawDone };
}

export type AiStreamEvent =
  | { type: "delta"; text: string }
  | { type: "status"; message: string }
  | { type: "done"; messages: unknown[] }
  | { type: "error"; message: string };

/** Seconds left on a picture. Null when the text is some other holder or a failure. */
export function gpuImageWaitSeconds(message: string): number | null {
  const text = message.trim();
  const legacy = /^GPU busy making an image, about (\d+) s$/.exec(text);
  const named = /^GPU busy with image(?:, \d+:\d{2} elapsed)?, about (\d+) s left$/.exec(text);
  const match = legacy?.[1] ?? named?.[1];
  if (!match) return null;
  const n = Number(match);
  return Number.isInteger(n) && n >= 1 && n <= 600 ? n : null;
}

/** Wire text while a llama-swap model is still loading. */
export const LOADING_MODEL = "loading model";

/** The server stopped the call. A Retry button sends it again. Nothing is sent by itself. */
export const AI_TIMEOUT_MESSAGE = "The model took too long and the request stopped. Nothing else was sent.";

const LOADING_LINE = /^Loading \S.*\.\.\. \(\d+:\d{2}\)$/;
const HOLDER_LINE = /^GPU busy with (?:chat \([^()\n]+\)|image|vision|studio)(?:, \d+:\d{2} elapsed)?(?:, about \d+ s left)?$/;
const PLAIN_BUSY = /^GPU busy(?: \(\d+:\d{2}\))?$/;
const QUEUE_PLACE = /, you are (\d+) in line$/;
const RENDER_WAIT = /^Waiting for the GPU \((?:video|image) render running\)(?:, \d+:\d{2} elapsed)?(?:, about \d+ s left)?$/;

function withoutQueuePlace(text: string): { head: string; place: string } {
  const match = QUEUE_PLACE.exec(text);
  if (!match || match.index < 1) return { head: text, place: "" };
  return { head: text.slice(0, match.index), place: match[0] };
}

/** A gateway sentence about the card. Null when the text is some other failure. */
export function gpuStatusText(message: string): string | null {
  const text = message.trim();
  if (!text) return null;
  if (text === LOADING_MODEL || text === "Waiting for GPU..." || text === "waiting for GPU") return text;
  const split = withoutQueuePlace(text);
  if (LOADING_LINE.test(split.head) || HOLDER_LINE.test(split.head) || PLAIN_BUSY.test(split.head) || RENDER_WAIT.test(split.head)) return text;
  if (gpuImageWaitSeconds(split.head) != null) return text;
  return null;
}

/**
 * Move a status clock forward by the seconds since the gateway wrote it.
 * The ETA clause shrinks only when the sentence already has one.
 */
export function tickGpuStatus(message: string, advancedSec: number): string {
  const raw = message.trim();
  const step = Number.isFinite(advancedSec) ? Math.max(0, Math.floor(advancedSec)) : 0;
  if (!raw || step === 0) return raw;
  const split = withoutQueuePlace(raw);
  const text = split.head;
  const clock = (min: number, sec: number) => {
    const total = min * 60 + sec + step;
    return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
  };
  const finish = (next: string) => `${next}${split.place}`;
  const renderWait = /^(Waiting for the GPU \((?:video|image) render running\))(?:, (\d+):(\d{2}) elapsed)?(?:, about (\d+) s left)?$/.exec(text);
  if (renderWait) {
    const clockPart = renderWait[2] ? `, ${clock(Number(renderWait[2]), Number(renderWait[3]))} elapsed` : "";
    let next = `${renderWait[1]}${clockPart}`;
    if (renderWait[4]) {
      const left = Number(renderWait[4]) - step;
      if (left >= 1) next += `, about ${left} s left`;
    }
    return finish(next);
  }
  const loading = /^(Loading \S.*\.\.\.) \((\d+):(\d{2})\)$/.exec(text);
  if (loading) return finish(`${loading[1]} (${clock(Number(loading[2]), Number(loading[3]))})`);
  const held = /^(GPU busy with .+?), (\d+):(\d{2}) elapsed(?:, about (\d+) s left)?$/.exec(text);
  if (held) {
    const next = `${held[1]}, ${clock(Number(held[2]), Number(held[3]))} elapsed`;
    if (!held[4]) return finish(next);
    const left = Number(held[4]) - step;
    return finish(left >= 1 ? `${next}, about ${left} s left` : next);
  }
  const onlyEta = /^(GPU busy with (?:chat \([^()\n]+\)|image|vision|studio)), about (\d+) s left$/.exec(text);
  if (onlyEta) {
    const left = Number(onlyEta[2]) - step;
    return finish(left >= 1 ? `${onlyEta[1]}, about ${left} s left` : onlyEta[1]);
  }
  const legacy = /^(GPU busy making an image, about )(\d+)( s)$/.exec(text);
  if (legacy) {
    const left = Number(legacy[2]) - step;
    return finish(left >= 1 ? `${legacy[1]}${left}${legacy[3]}` : "GPU busy with image");
  }
  return raw;
}

/** What the chat screen should do with a model error. A stop is a failure with a Retry button. */
export function modelWaitKind(message: string): "image" | "loading" | "gpu" | "stop" {
  const text = message.trim();
  if (text === LOADING_MODEL || text.startsWith("Loading ")) return "loading";
  if (text === "Waiting for GPU..." || text === "waiting for GPU") return "gpu";
  if (gpuImageWaitSeconds(text) != null) return "image";
  if (gpuStatusText(text)) return text.startsWith("Loading ") ? "loading" : "gpu";
  return "stop";
}

/**
 * A gateway sentence a person can read. Other model failures stay "The model did not answer."
 * Counts and durations are not in these sentences.
 */
export function visibleGpuError(message: string): string | null {
  const text = message.trim();
  if (!text) return null;
  if (modelWaitKind(text) !== "stop") return text;
  if (text === AI_TIMEOUT_MESSAGE) return text;
  if (text === "That message is already running.") return text;
  if (text === "A model is loading on the GPU. Try again shortly.") return text;
  if (text.startsWith("The model did not finish loading")) return text;
  if (text.startsWith("Could not unload Ollama to free the GPU")) return text;
  if (text.startsWith("Could not unload llama-swap to free the GPU")) return text;
  if (text.startsWith("llama-swap is not answering")) return text;
  return null;
}

export function parseAiStreamLine(line: string): AiStreamEvent | null {
  const trimmed = line.trim();
  if (!trimmed) return null;
  let row: unknown;
  try {
    row = JSON.parse(trimmed);
  } catch {
    return null;
  }
  if (!row || typeof row !== "object") return null;
  const rec = row as Record<string, unknown>;
  if (rec.type === "delta" && typeof rec.text === "string") return { type: "delta", text: rec.text };
  if (rec.type === "status" && typeof rec.message === "string") return { type: "status", message: rec.message };
  if (rec.type === "error" && typeof rec.message === "string") return { type: "error", message: rec.message };
  if (rec.type === "done" && Array.isArray(rec.messages)) return { type: "done", messages: rec.messages };
  return null;
}

/** Split a growing NDJSON buffer into whole events. The remainder may be a partial line. */
export function takeAiStreamEvents(buffer: string, chunk: string): { events: AiStreamEvent[]; rest: string } {
  const parts = (buffer + chunk).split(/\r?\n/);
  const rest = parts.pop() ?? "";
  const events: AiStreamEvent[] = [];
  for (const part of parts) {
    const event = parseAiStreamLine(part);
    if (event) events.push(event);
  }
  return { events, rest };
}

/** Read an NDJSON body. The callback may throw to stop the read. */
export async function readAiNdjson(stream: ReadableStream<Uint8Array>, onEvent: (event: AiStreamEvent) => void): Promise<void> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let rest = "";
  const emit = (events: AiStreamEvent[]) => {
    for (const event of events) onEvent(event);
  };
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      const taken = takeAiStreamEvents(rest, decoder.decode(value, { stream: true }));
      rest = taken.rest;
      emit(taken.events);
    }
    const tail = takeAiStreamEvents(rest, decoder.decode());
    emit(tail.events);
    const last = parseAiStreamLine(tail.rest);
    if (last) onEvent(last);
  } finally {
    reader.releaseLock();
  }
}
