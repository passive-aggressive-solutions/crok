/**
 * Grok policy that does not read the server environment and does not call xAI.
 * The API key stays in grok.server.ts.
 */
import { normGrokModel } from "./ai-chat-core.ts";
import { readCount } from "./ai-speed.ts";
import { GROK_OWNER_FALLBACK, GROK_OWNER_ONLY } from "./grok-owner.ts";

export { GROK_OWNER_FALLBACK, GROK_OWNER_ONLY };

export { normGrokModel };

/** Documented chat-completions base. Override with XAI_API_BASE. */
export const XAI_API_BASE_DEFAULT = "https://api.x.ai/v1";

/**
 * Default chat model from the current xAI model page.
 * https://docs.x.ai/developers/models names grok-4.7 for chat and code.
 * XAI_MODEL replaces it. XAI_MODELS is the allowlist when set.
 */
export const XAI_MODEL_DEFAULT = "grok-4.7";

export const XAI_TERMS_URL = "https://x.ai/legal/terms-of-service-enterprise";
export const XAI_AUP_URL = "https://x.ai/legal/acceptable-use-policy";

/** Same thresholds as the local AI disk warning. */
export const GROK_WARN = 0.7;
export const GROK_BLOCK = 0.9;

export const GROK_RESTRICTED_NOTE =
  "This request stayed on the local model. CUI, ITAR, and export-controlled text are not sent to xAI.";
export const GROK_IMAGE_NOTE = "Pictures stay on the local model. They are not sent to xAI.";
export const GROK_OFF_STOP = "Grok is off for this company. Pick a local model.";
export const GROK_UNCONFIGURED_STOP = "Grok is not configured on this server.";
export const GROK_FAILED_STOP = "Grok did not answer.";
export const GROK_NOT_ALLOWED = "That Grok model is not allowed for this company.";
export const GROK_CAP_BLOCK =
  "Grok is blocked at 90% of this company's monthly token cap. Pick a local model, or ask an owner to raise the cap.";

const RESTRICTED_LABELS = ["cui", "cui_sp_expt", "ear", "itar"] as const;

const RESTRICTED_TEXT: readonly RegExp[] = [
  /\bCUI\b/,
  /\bITAR\b/,
  /\bNOFORN\b/,
  /\bECCN\b/,
  /\bEAR99\b/,
  /\bEAR\b/,
  /\bSP-EXPT\b/i,
  /export[-\s]controlled/i,
  /controlled unclassified/i,
];

export type GrokLevel = "ok" | "warn" | "block";

export type GrokUsageCounts = {
  promptTokens: number | null;
  completionTokens: number | null;
  totalTokens: number | null;
};

export type GrokTurnMessage = { role: string; content: string };

export type GrokCatalog = {
  baseUrl: string;
  defaultModelId: string;
  allowedModelIds: string[];
};

export class GrokStop extends Error {
  readonly capped: boolean;
  constructor(message: string, capped = false) {
    super(message);
    this.name = "GrokStop";
    this.capped = capped;
  }
}

export function grokCatalog(env: { XAI_API_BASE?: string; XAI_MODEL?: string; XAI_MODELS?: string }): GrokCatalog {
  const baseUrl = httpsBase(env.XAI_API_BASE || "") || XAI_API_BASE_DEFAULT;
  const named = normGrokModel(env.XAI_MODEL || "") || XAI_MODEL_DEFAULT;
  const listed = (env.XAI_MODELS || "")
    .split(",")
    .map((part) => normGrokModel(part))
    .filter(Boolean);
  const allowedModelIds = unique(listed.length ? listed : [named]);
  const defaultModelId = allowedModelIds.includes(named) ? named : allowedModelIds[0] || XAI_MODEL_DEFAULT;
  return { baseUrl, defaultModelId, allowedModelIds };
}

export function isRestrictedLabel(label: string): boolean {
  return (RESTRICTED_LABELS as readonly string[]).includes(label.trim().toLowerCase());
}

export function textIsRestricted(text: string): boolean {
  return RESTRICTED_TEXT.some((re) => re.test(text));
}

/** Warn at 70% of the cap. Block at 90%. A blank cap does not limit. */
export function grokCapLevel(used: number, cap: number | null): GrokLevel {
  if (cap == null || cap < 1 || !Number.isFinite(used) || used < 0) return "ok";
  const ratio = used / cap;
  if (ratio >= GROK_BLOCK) return "block";
  if (ratio >= GROK_WARN) return "warn";
  return "ok";
}

export function grokCapPercent(used: number, cap: number | null): number | null {
  if (cap == null || cap < 1 || !Number.isFinite(used) || used < 0) return null;
  return Math.floor((used / cap) * 100);
}

export function grokWarnNote(used: number, cap: number): string {
  const pct = grokCapPercent(used, cap) ?? 70;
  return `Grok has used ${pct}% of this company's monthly token cap. A warning starts at 70%.`;
}

/**
 * Chat completions report prompt_tokens, completion_tokens, and total_tokens.
 * The cost-tracking shape uses input_tokens and output_tokens. Prefer the
 * chat-completions names when both are present.
 */
export function parseXaiUsage(usage: unknown): GrokUsageCounts {
  const row = usage && typeof usage === "object" ? (usage as Record<string, unknown>) : {};
  const promptTokens = readCount(row.prompt_tokens) ?? readCount(row.input_tokens);
  const completionTokens = readCount(row.completion_tokens) ?? readCount(row.output_tokens);
  let totalTokens = readCount(row.total_tokens);
  if (totalTokens == null && promptTokens != null && completionTokens != null) totalTokens = promptTokens + completionTokens;
  return { promptTokens, completionTokens, totalTokens };
}

/** Only role and content leave the server. Names, mail, and ids stay here. */
export function grokChatMessages(
  messages: readonly { role?: unknown; content?: unknown }[],
): { role: "system" | "user" | "assistant"; content: string }[] {
  const out: { role: "system" | "user" | "assistant"; content: string }[] = [];
  for (const message of messages) {
    const role = message.role === "system" || message.role === "assistant" || message.role === "user" ? message.role : null;
    if (!role) continue;
    out.push({ role, content: typeof message.content === "string" ? message.content : "" });
  }
  return out;
}

/** Retry-After seconds when it is a number. Otherwise a short exponential wait, capped. */
export function grokBackoffMs(attempt: number, retryAfter: string | null): number {
  const header = (retryAfter || "").trim();
  if (/^\d+(\.\d+)?$/.test(header)) {
    const seconds = Number(header);
    if (Number.isFinite(seconds) && seconds >= 0) return Math.min(Math.round(seconds * 1000), 20_000);
  }
  const step = Number.isInteger(attempt) && attempt > 0 ? attempt : 0;
  return Math.min(8_000, 400 * 2 ** step);
}

export type GrokRouteInput = {
  backend: "local" | "grok";
  modelId: string;
  messages: readonly GrokTurnMessage[];
  labels: readonly string[];
  restricted: boolean;
  hasImages: boolean;
  grokEnabled: boolean;
  keyConfigured: boolean;
  allowedModelIds: readonly string[];
  monthTokens: number;
  monthlyCap: number | null;
  localModelId: string | null;
  /** Result of canUseGrok for the signed-in user. Anything else stays off xAI. */
  callerMayUseGrok: boolean;
};

export type GrokRoutePlan =
  | { action: "local-direct"; modelId: string }
  | { action: "local-instead"; modelId: string; notice: string }
  | { action: "grok"; modelId: string; notice: string | null }
  | { action: "stop"; message: string; capped: boolean };

export function planChatRoute(input: GrokRouteInput): GrokRoutePlan {
  if (input.backend !== "grok") return { action: "local-direct", modelId: input.modelId };
  if (input.callerMayUseGrok !== true) {
    if (!input.localModelId) return { action: "stop", message: GROK_OWNER_ONLY, capped: false };
    return { action: "local-instead", modelId: input.localModelId, notice: GROK_OWNER_FALLBACK };
  }
  const blob = input.messages.map((message) => message.content).join("\n");
  const marked = input.restricted || input.labels.some(isRestrictedLabel) || textIsRestricted(blob);
  if (marked || input.hasImages) {
    const notice = marked ? GROK_RESTRICTED_NOTE : GROK_IMAGE_NOTE;
    if (!input.localModelId) return { action: "stop", message: notice, capped: false };
    return { action: "local-instead", modelId: input.localModelId, notice };
  }
  if (!input.grokEnabled) return { action: "stop", message: GROK_OFF_STOP, capped: false };
  if (!input.keyConfigured) return { action: "stop", message: GROK_UNCONFIGURED_STOP, capped: false };
  if (!input.allowedModelIds.includes(input.modelId)) return { action: "stop", message: GROK_NOT_ALLOWED, capped: false };
  const level = grokCapLevel(input.monthTokens, input.monthlyCap);
  if (level === "block") return { action: "stop", message: GROK_CAP_BLOCK, capped: true };
  const notice = level === "warn" && input.monthlyCap != null ? grokWarnNote(input.monthTokens, input.monthlyCap) : null;
  return { action: "grok", modelId: input.modelId, notice };
}

export type GrokRouteResult = {
  backend: "local" | "grok";
  modelId: string;
  notice: string | null;
  completion: GrokUsageCounts & { content: string };
};

export async function executeChatRoute(
  input: GrokRouteInput,
  io: {
    callGrok: (modelId: string, messages: readonly { role: string; content: string }[]) => Promise<GrokUsageCounts & { content: string }>;
    callLocal: (modelId: string, messages: readonly GrokTurnMessage[]) => Promise<GrokUsageCounts & { content: string }>;
  },
): Promise<GrokRouteResult> {
  const plan = planChatRoute(input);
  if (plan.action === "stop") throw new GrokStop(plan.message, plan.capped);
  if (plan.action === "local-direct" || plan.action === "local-instead") {
    const completion = await io.callLocal(plan.modelId, input.messages);
    return {
      backend: "local",
      modelId: plan.modelId,
      notice: plan.action === "local-instead" ? plan.notice : null,
      completion,
    };
  }
  const outbound = grokChatMessages(input.messages);
  try {
    const completion = await io.callGrok(plan.modelId, outbound);
    return { backend: "grok", modelId: plan.modelId, notice: plan.notice, completion };
  } catch (err) {
    if (err instanceof GrokStop) throw err;
    if (err instanceof Error && (err.message === GROK_RESTRICTED_NOTE || err.message === GROK_OWNER_ONLY)) {
      throw new GrokStop(err.message);
    }
    throw new GrokStop(GROK_FAILED_STOP);
  }
}

function httpsBase(raw: string): string {
  const text = raw.trim().replace(/\/+$/, "");
  if (!text) return "";
  try {
    const url = new URL(text);
    if (url.protocol !== "https:") return "";
    return url.toString().replace(/\/+$/, "");
  } catch {
    return "";
  }
}

function unique(ids: string[]): string[] {
  const out: string[] = [];
  for (const id of ids) if (id && !out.includes(id)) out.push(id);
  return out;
}
