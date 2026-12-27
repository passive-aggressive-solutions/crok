/**
 * Coder model tiers. No Node imports, so the Developer tab can use this file.
 * The server maps a tier to one llama-swap id. The client never sends a model id.
 */

/** Tiers control which local model profile the runner uses. */
export const CODER_TIERS = ["fast", "heavy", "big", "qwen4-code", "strata-qwen38-flash-125b", "strata-qwen4-35b"] as const;
export type CoderTier = (typeof CODER_TIERS)[number];

export const CODER_TIER_MODELS = {
  fast: "qwen3-coder-30b-q4",
  heavy: "glm-4.5-air-q4",
  big: "qwen3-coder-480b-udq2",
  "qwen4-code": "qwen4-code",
  "strata-qwen38-flash-125b": "strata-qwen38-flash-125b",
  "strata-qwen4-35b": "strata-qwen4-35b",
} as const;

/** Default tier. A missing or unknown tier is this one. Opt-in tiers are never the default. */
export const CODER_DEFAULT_TIER: CoderTier = "fast";

/** Tiers a person picks on purpose. They are never chosen by a missing or unknown value. */
export const CODER_OPT_IN_TIERS = ["qwen4-code", "strata-qwen38-flash-125b", "strata-qwen4-35b"] as const satisfies readonly CoderTier[];

/**
 * Model ids the runner may send to the GPU gateway. The gateway already
 * translates these llama-swap ids.
 * qwen3-coder-30b-q5 is the other full-GPU 30B quant. gpt-oss-120b-mxfp4 is
 * the other heavy id. The desk maps each tier to one id so one model loads.
 */
export const CODER_MODEL_ALLOWLIST = [
  "qwen3-coder-30b-q4",
  "qwen3-coder-30b-q5",
  "glm-4.5-air-q4",
  "gpt-oss-120b-mxfp4",
  "qwen3-coder-480b-udq2",
  "qwen4-code",
  "strata-qwen38-flash-125b",
  "strata-qwen4-35b",
] as const;

/**
 * Context the llama-swap models are started with (`--ctx-size 65536`).
 * Output is smaller so the prompt plus the completion still fits in that window.
 * A request that asks for 65536 output tokens overflows as soon as the desk prompt is attached.
 */
export const CODER_CONTEXT_TOKENS = 65_536;
export const CODER_OUTPUT_TOKENS = 16_384;

/**
 * Context the qwen4-code llama-swap model is started with (`--ctx-size 98304`).
 * Output matches the other models, so the prompt keeps the extra room.
 */
export const CODER_QWEN4_CODE_CONTEXT_TOKENS = 98_304;

/**
 * Context the strata-qwen38-flash-125b llama-swap model is started with (131,072).
 * Output matches the other models, so the prompt keeps the extra room.
 */
export const CODER_STRATA_FLASH_CONTEXT_TOKENS = 131_072;

/**
 * Context the strata-qwen4-35b llama-swap model is started with (65,536), the same as the default window.
 */
export const CODER_STRATA_QWEN4_CONTEXT_TOKENS = 65_536;

export const CODER_MODEL_LIMITS: Record<
  (typeof CODER_MODEL_ALLOWLIST)[number],
  { context: number; output: number }
> = {
  "qwen3-coder-30b-q4": { context: CODER_CONTEXT_TOKENS, output: CODER_OUTPUT_TOKENS },
  "qwen3-coder-30b-q5": { context: CODER_CONTEXT_TOKENS, output: CODER_OUTPUT_TOKENS },
  "glm-4.5-air-q4": { context: CODER_CONTEXT_TOKENS, output: CODER_OUTPUT_TOKENS },
  "gpt-oss-120b-mxfp4": { context: CODER_CONTEXT_TOKENS, output: CODER_OUTPUT_TOKENS },
  "qwen3-coder-480b-udq2": { context: CODER_CONTEXT_TOKENS, output: CODER_OUTPUT_TOKENS },
  "qwen4-code": { context: CODER_QWEN4_CODE_CONTEXT_TOKENS, output: CODER_OUTPUT_TOKENS },
  "strata-qwen38-flash-125b": { context: CODER_STRATA_FLASH_CONTEXT_TOKENS, output: CODER_OUTPUT_TOKENS },
  "strata-qwen4-35b": { context: CODER_STRATA_QWEN4_CONTEXT_TOKENS, output: CODER_OUTPUT_TOKENS },
};

/**
 * Edit format Aider must use. It is passed on the command line and written in
 * the model settings file. Every tier uses diff. GLM Heavy was on whole after
 * a run that only had diff in the settings file guessed a format when
 * `/api/show` 404'd. The gateway now answers `/api/show` and the format is on
 * the command line. Whole made Heavy rewrite every file it touched: about 10k
 * output tokens and 40 minutes for one 895-line file on the GPU container.
 */
export const AIDER_EDIT_FORMAT = {
  "qwen3-coder-30b-q4": "diff",
  "qwen3-coder-30b-q5": "diff",
  "glm-4.5-air-q4": "diff",
  "gpt-oss-120b-mxfp4": "diff",
  "qwen3-coder-480b-udq2": "diff",
  "qwen4-code": "diff",
  "strata-qwen38-flash-125b": "diff",
  "strata-qwen4-35b": "diff",
} as const satisfies Record<(typeof CODER_MODEL_ALLOWLIST)[number], "diff" | "whole">;

export const CODER_QWEN4_CODE_TIER_NOTE =
  "Qwen4 code is an opt-in tier on the local model host. It runs with a larger context window than the other tiers. Fast stays the default.";

export const CODER_STRATA_FLASH_TIER_NOTE =
  "Strata Qwen3.8 Flash 125B is an opt-in tier on the local model host. It is a mixture-of-experts model with a 131,072-token context window. Fast stays the default.";

export const CODER_STRATA_QWEN4_TIER_NOTE =
  "Strata Qwen4 35B is an opt-in tier on the local model host. It is a mixture-of-experts model with a 65,536-token context window. Fast stays the default.";

export const CODER_BIG_TIER_NOTE =
  "Big loads the largest local coder model. Loading takes minutes. Only one model is loaded at a time, so use Big for a scheduled or overnight job.";

export function cleanTier(value: unknown): CoderTier {
  const text = String(value ?? "").trim().toLowerCase();
  if ((CODER_TIERS as readonly string[]).includes(text) && text !== CODER_DEFAULT_TIER) return text as CoderTier;
  return CODER_DEFAULT_TIER;
}

export function coderModelAllowed(modelId: string): boolean {
  return (CODER_MODEL_ALLOWLIST as readonly string[]).includes(modelId.trim());
}

/** Llama-swap id for a tier. The result is always on the allowlist. */
export function modelForTier(value: unknown): string {
  const id = CODER_TIER_MODELS[cleanTier(value)];
  if (!coderModelAllowed(id)) throw new Error("Coder tier is not on the model allowlist.");
  return id;
}
