/**
 * Server-only xAI chat call. The API key is read here and nowhere else.
 * Tests pass fetchImpl. A test run without that mock does not call xAI.
 */
import { canUseGrok, type GrokAccessQuery } from "./grok-access.ts";
import {
  grokCatalog,
  grokBackoffMs,
  grokChatMessages,
  parseXaiUsage,
  textIsRestricted,
  isRestrictedLabel,
  GROK_OWNER_ONLY,
  GROK_RESTRICTED_NOTE,
  type GrokCatalog,
  type GrokUsageCounts,
} from "./grok-core.ts";

export type GrokFetch = (
  url: string,
  init: { method: string; headers: Record<string, string>; body: string; signal?: AbortSignal },
) => Promise<{ status: number; headers: { get(name: string): string | null }; text(): Promise<string> }>;

export type GrokPublicConfig = GrokCatalog & { keyConfigured: boolean };

function serverEnv(env?: Record<string, string | undefined>): Record<string, string | undefined> {
  return env ?? process.env;
}

function apiKey(env: Record<string, string | undefined>): string {
  return (env.XAI_API_KEY || "").trim();
}

/** Catalog and a boolean. The key itself is not returned. */
export function grokServerConfig(env?: Record<string, string | undefined>): GrokPublicConfig {
  const source = serverEnv(env);
  return {
    ...grokCatalog({
      XAI_API_BASE: source.XAI_API_BASE,
      XAI_MODEL: source.XAI_MODEL,
      XAI_MODELS: source.XAI_MODELS,
    }),
    keyConfigured: apiKey(source).length > 0,
  };
}

export function grokRuntimeConfig(): GrokPublicConfig {
  return grokServerConfig(process.env);
}

function scrub(text: string, key: string): string {
  if (!key || !text.includes(key)) return text;
  return text.split(key).join("[redacted]");
}

/**
 * POST /v1/chat/completions. Honors 429 Retry-After, then a short backoff.
 * Restricted text is refused before the request is built.
 */
export async function xaiChatCompletion(opts: {
  model: string;
  messages: readonly { role?: unknown; content?: unknown }[];
  labels?: readonly string[];
  signal?: AbortSignal;
  env?: Record<string, string | undefined>;
  fetchImpl?: GrokFetch;
  sleep?: (ms: number) => Promise<void>;
  /** Signed-in user. The email is loaded from the user table. */
  actor: { q: GrokAccessQuery; userId: string };
}): Promise<GrokUsageCounts & { content: string }> {
  if (!opts.fetchImpl && process.env.NODE_TEST_CONTEXT) {
    throw new Error("Grok tests must pass a mock fetch.");
  }
  if (!(await canUseGrok(opts.actor.q, opts.actor.userId))) throw new Error(GROK_OWNER_ONLY);
  const env = serverEnv(opts.env);
  const key = apiKey(env);
  const messages = grokChatMessages(opts.messages);
  const blob = messages.map((message) => message.content).join("\n");
  if (textIsRestricted(blob) || (opts.labels ?? []).some(isRestrictedLabel)) {
    throw new Error(GROK_RESTRICTED_NOTE);
  }
  if (!key) throw new Error("Grok is not configured on this server.");
  const catalog = grokCatalog({
    XAI_API_BASE: env.XAI_API_BASE,
    XAI_MODEL: env.XAI_MODEL,
    XAI_MODELS: env.XAI_MODELS,
  });
  const fetchImpl = opts.fetchImpl ?? fetch;
  const sleep = opts.sleep ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)));
  const body = JSON.stringify({ model: opts.model, messages, stream: false });
  const url = `${catalog.baseUrl}/chat/completions`;
  let attempt = 0;
  for (;;) {
    const res = await fetchImpl(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${key}`,
      },
      body,
      signal: opts.signal,
    });
    if (res.status === 429 && attempt < 3) {
      const wait = grokBackoffMs(attempt, res.headers.get("retry-after"));
      attempt += 1;
      await res.text().catch(() => "");
      await sleep(wait);
      continue;
    }
    if (res.status >= 500 && res.status < 600 && attempt < 1) {
      attempt += 1;
      await res.text().catch(() => "");
      await sleep(grokBackoffMs(attempt, null));
      continue;
    }
    const raw = await res.text().catch(() => "");
    if (res.status < 200 || res.status >= 300) {
      throw new Error(res.status === 401 || res.status === 403 ? "Grok refused the server credential." : "Grok did not answer.");
    }
    let parsed: { choices?: { message?: { content?: unknown } }[]; usage?: unknown };
    try {
      parsed = JSON.parse(raw) as { choices?: { message?: { content?: unknown } }[]; usage?: unknown };
    } catch {
      throw new Error("Grok did not answer.");
    }
    const content = scrub(messageText(parsed.choices?.[0]?.message?.content), key);
    return { content, ...parseXaiUsage(parsed.usage) };
  }
}

function messageText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part) => (part && typeof part === "object" && "text" in part && typeof part.text === "string" ? part.text : ""))
    .join("");
}
