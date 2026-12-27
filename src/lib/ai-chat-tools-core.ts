/**
 * Chat can start a Studio picture or video (experimental, per company, off by default).
 * Pure rules: which models get the tools, the tool schemas, argument checks,
 * the /image and /video shortcuts, and the words on the chat line.
 * The job itself is a normal Studio job on the shop GPU. Nothing here calls a model.
 */
import { normModel } from "./ai-chat-core.ts";
import { STUDIO_MODELS, STUDIO_PROMPT_MAX, STUDIO_VIDEO_LENGTHS, STUDIO_VIDEO_SIZES, type StudioKind } from "./ai-studio-core.ts";
import { KNOWN_TEXT_ONLY_MODELS, sameModelId } from "./ai-vision-check.ts";
import type { OllamaToolCall } from "./ai-speed.ts";

export const CHAT_STUDIO_LABEL = "Let chat make images and video (experimental)";
export const CHAT_STUDIO_HINT =
  "Chat models marked Can make images/video may start a Studio picture or short video when someone asks. Anyone can also type /image or /video. Files land in My Files under AI Studio. A render holds the GPU, and the chat model reloads afterwards (about 15 s).";
export const CHAT_STUDIO_OFF = "Making images and video from chat is off. An owner can turn it on in Local AI, Models.";
export const CHAT_STUDIO_OWNER_ONLY = "Only the business owner can change this.";
export const CHAT_STUDIO_RESTRICTED = "Pictures and video cannot be made from an answer that uses controlled or cited documents.";
export const MAKES_MEDIA_LABEL = "Can make images/video";

/** Tool-capable chat ids checked on the shop GPU (Ollama tools, llama-server --jinja). CROK_CHAT_STUDIO_MODELS replaces the list. */
export const KNOWN_TOOL_MODELS: readonly string[] = ["qwen4:35b-a3b", "qwen4-code", "qwen4-vision"];

/** The picture-reading model a turn with an attachment moves to. CROK_AI_VISION_FALLBACK replaces it; "off" turns it off. */
export const DEFAULT_VISION_FALLBACK = "qwen4-vision";

/** Studio jobs one person may start from chat per day. CROK_CHAT_STUDIO_DAILY_IMAGES and CROK_CHAT_STUDIO_DAILY_VIDEOS. */
export const DEFAULT_DAILY = { image: 30, video: 6 } as const;

type Env = Record<string, string | undefined>;

function idList(raw: string | undefined): string[] | null {
  if (raw == null || !raw.trim()) return null;
  return raw
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item && normModel(item));
}

export function toolModels(env: Env): string[] {
  return idList(env.CROK_CHAT_STUDIO_MODELS) ?? [...KNOWN_TOOL_MODELS];
}

export function textOnlyModels(env: Env): string[] {
  return idList(env.CROK_AI_TEXT_ONLY_MODELS) ?? [...KNOWN_TEXT_ONLY_MODELS];
}

export function visionFallbackModel(env: Env): string | null {
  const raw = (env.CROK_AI_VISION_FALLBACK ?? "").trim();
  if (/^(off|none|0|false)$/i.test(raw)) return null;
  const id = raw || DEFAULT_VISION_FALLBACK;
  return normModel(id) ? id : null;
}

export function dailyStudioCaps(env: Env): { image: number; video: number } {
  const read = (raw: string | undefined, fallback: number) => {
    const n = Number(raw);
    return Number.isInteger(n) && n >= 0 && n <= 10_000 ? n : fallback;
  };
  return { image: read(env.CROK_CHAT_STUDIO_DAILY_IMAGES, DEFAULT_DAILY.image), video: read(env.CROK_CHAT_STUDIO_DAILY_VIDEOS, DEFAULT_DAILY.video) };
}

export function dailyCapMessage(kind: StudioKind, cap: number): string {
  return `You have made ${cap} ${kind === "video" ? "videos" : "pictures"} from chat today. Try again tomorrow, or use the Studio tab.`;
}

export function modelMakesMedia(modelId: string, list: readonly string[]): boolean {
  return list.some((id) => sameModelId(id, modelId));
}

/** Business owner role, or the software owner (isOwner covers both). A developer or admin may not. */
export function canChangeChatStudio(v: { role: string; isOwner: boolean }): boolean {
  return v.isOwner || (v.role || "").trim().toLowerCase() === "owner";
}

/** Tools are offered only on a local turn, on a listed model, with nothing controlled or cited in the prompt. */
export function chatStudioOffered(input: {
  enabled: boolean;
  backend: string;
  restricted: boolean;
  citations: number;
  demo: boolean;
  settled: boolean;
  modelId: string;
  models: readonly string[];
}): boolean {
  if (!input.enabled || input.demo || input.settled) return false;
  if (input.backend !== "local" || input.restricted || input.citations > 0) return false;
  return modelMakesMedia(input.modelId, input.models);
}

const IMAGE_MODELS = STUDIO_MODELS.filter((m) => m.kind === "image").map((m) => m.id);
const VIDEO_MODELS = STUDIO_MODELS.filter((m) => m.kind === "video").map((m) => m.id);
const VIDEO_SIZE_WORDS = STUDIO_VIDEO_SIZES.map((s) => `${s.width}x${s.height}`);

export const CHAT_STUDIO_SYSTEM =
  "You can make a picture with generate_image or a short video with generate_video. Use one only when the person asks you to make, draw, or render a picture or video. Write a clear, detailed prompt in English. Do not describe the result; it appears in the chat when it is ready.";

/** Ollama / OpenAI function tools. Model keys come from the Studio allowlist. */
export const STUDIO_TOOLS = [
  {
    type: "function",
    function: {
      name: "generate_image",
      description: "Make one 1024x1024 picture on the shop GPU. It is saved to the person's My Files under AI Studio.",
      parameters: {
        type: "object",
        properties: {
          prompt: { type: "string", description: "What the picture shows, in detail." },
          model: { type: "string", enum: IMAGE_MODELS, description: "z-image is fast. ming is a design style." },
        },
        required: ["prompt"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "generate_video",
      description: "Make one short video clip on the shop GPU. It takes minutes and holds the GPU. Use only when a video is asked for.",
      parameters: {
        type: "object",
        properties: {
          prompt: { type: "string", description: "What happens in the clip, in detail." },
          model: { type: "string", enum: VIDEO_MODELS, description: "wan-5b is faster. wan-14b looks better." },
          size: { type: "string", enum: VIDEO_SIZE_WORDS },
          seconds: { type: "integer", enum: [...STUDIO_VIDEO_LENGTHS] },
          use_attached_image: { type: "boolean", description: "Start the clip from the picture attached to this message." },
        },
        required: ["prompt"],
      },
    },
  },
] as const;

/** The Studio request a chat tool call or shortcut becomes. Checked again by parseStudioRequest. */
export type ChatStudioInput = {
  kind: StudioKind;
  modelId: string;
  prompt: string;
  width: number;
  height: number;
  seconds?: number;
  imageBase64?: string;
};

export type ToolPick = { ok: true; input: ChatStudioInput } | { ok: false; message: string };

function promptFrom(raw: unknown): string {
  return typeof raw === "string" ? raw.replace(/\s+/g, " ").trim().slice(0, STUDIO_PROMPT_MAX) : "";
}

export function studioInput(
  kind: StudioKind,
  args: { prompt?: unknown; model?: unknown; size?: unknown; seconds?: unknown; use_attached_image?: unknown },
  attachedImage?: string | null,
): ToolPick {
  const prompt = promptFrom(args.prompt);
  if (!prompt) return { ok: false, message: "The model did not say what to make." };
  const choices = STUDIO_MODELS.filter((m) => m.kind === kind);
  const model = choices.find((m) => m.id === args.model) ?? choices[0]!;
  if (kind === "image") {
    return { ok: true, input: { kind, modelId: model.id, prompt, width: model.width, height: model.height } };
  }
  const size = STUDIO_VIDEO_SIZES.find((s) => `${s.width}x${s.height}` === args.size) ?? { width: model.width, height: model.height };
  const seconds = (STUDIO_VIDEO_LENGTHS as readonly number[]).includes(Number(args.seconds)) ? Number(args.seconds) : 3;
  const input: ChatStudioInput = { kind, modelId: model.id, prompt, width: size.width, height: size.height, seconds };
  if (args.use_attached_image === true) {
    if (!attachedImage) return { ok: false, message: "There is no picture on this message to start the video from." };
    input.imageBase64 = attachedImage;
  }
  return { ok: true, input };
}

/** The first generate_image or generate_video call. Others in the same turn are ignored. */
export function pickStudioCall(calls: readonly OllamaToolCall[], attachedImage?: string | null): ToolPick | null {
  for (const call of calls) {
    if (call.name === "generate_image") return studioInput("image", call.arguments, attachedImage);
    if (call.name === "generate_video") return studioInput("video", call.arguments, attachedImage);
  }
  return null;
}

/** `/image a red pump` or `/video a pump spinning`. Null when the message is not a shortcut. */
export function parseStudioSlash(text: string): { kind: StudioKind; prompt: string } | null {
  const match = /^\/(image|picture|video)\b\s*([\s\S]*)$/i.exec(text.trim());
  if (!match) return null;
  const kind: StudioKind = match[1]!.toLowerCase() === "video" ? "video" : "image";
  return { kind, prompt: promptFrom(match[2]) };
}

export function studioStartedText(kind: StudioKind, prompt: string): string {
  return `Making your ${kind === "video" ? "video" : "picture"}: ${prompt}`;
}

export function studioFailedText(kind: StudioKind, message: string): string {
  return `I could not start that ${kind === "video" ? "video" : "picture"}. ${message}`.trim();
}

/** Shown on the card once the file is saved: a render takes the chat model off the GPU. */
export const RELOAD_NOTE = "The chat model reloads on your next message (about 15 s).";
export const RELOADING_STATUS = "Loading the model… (a picture or video render used the GPU, about 15 s)";
